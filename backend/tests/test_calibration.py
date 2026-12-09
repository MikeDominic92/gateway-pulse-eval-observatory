"""Exact Brier / BSS / Wilson 95% CI / pass@k math."""
from __future__ import annotations

import math
from fractions import Fraction

import pytest
from conftest import PROFILES

from app.db import connect
from app.services.eval_calibrator import (
    Z_95, brier_reference, brier_score, brier_skill_score, pass_at_k, pass_pow_k, percentile, reliability_bins,
    wilson_interval,
)


def test_z_constant():
    # Phi^-1(0.975)
    assert Z_95 == 1.959963984540054
    assert abs(0.5 * math.erfc(-Z_95 / math.sqrt(2)) - 0.975) < 1e-12


def test_brier_hand_computed():
    p, y = [0.9, 0.8, 0.3, 0.2, 0.7, 0.1], [1, 1, 0, 0, 1, 0]
    bs = (0.01 + 0.04 + 0.09 + 0.04 + 0.09 + 0.01) / 6
    assert brier_score(p, y) == pytest.approx(bs, abs=1e-12)
    assert brier_reference(y) == pytest.approx(0.25, abs=1e-12)
    assert brier_skill_score(p, y) == pytest.approx(1 - bs / 0.25, abs=1e-12)


def test_bss_matches_fraction_arithmetic():
    p, y = [0.95, 0.85, 0.75, 0.15, 0.05, 0.9, 0.2, 0.6, 0.4, 0.8], [1, 1, 1, 0, 0, 1, 0, 0, 1, 1]
    fp = [Fraction(str(v)) for v in p]
    bs = sum((a - b) ** 2 for a, b in zip(fp, y)) / len(y)
    ybar = Fraction(sum(y), len(y))
    ref = sum((ybar - b) ** 2 for b in y) / len(y)
    assert brier_skill_score(p, y) == pytest.approx(float(1 - bs / ref), abs=1e-12)


def test_bss_reference_zero_guard():
    assert brier_reference([1, 1, 1]) == 0.0
    assert brier_skill_score([1.0, 1.0, 1.0], [1, 1, 1]) == 0.0
    assert brier_skill_score([0.9, 0.9, 0.9], [1, 1, 1]) == -1.0


def test_bss_rejects_bad_input():
    with pytest.raises(ValueError):
        brier_score([], [])
    with pytest.raises(ValueError):
        brier_score([1.2], [1])
    with pytest.raises(ValueError):
        brier_score([0.5], [2])


@pytest.mark.parametrize("k,n,lo,hi", [(38, 40, 0.835, 0.9862), (50, 50, 0.9287, 1.0), (15, 15, 0.7961, 1.0),
                                       (10, 10, 0.7225, 1.0), (1, 8, 0.0224, 0.4709)])
def test_wilson_reference_values(k, n, lo, hi):
    a, b = wilson_interval(k, n)
    assert round(a, 4) == pytest.approx(lo, abs=1e-4) and round(b, 4) == pytest.approx(hi, abs=1e-4)


def test_wilson_closed_form_equivalence():
    for n in (1, 7, 40, 120):
        for k in range(n + 1):
            disc = Z_95 * math.sqrt(Z_95 ** 2 + 4 * k * (n - k) / n)
            lo = (2 * k + Z_95 ** 2 - disc) / (2 * (n + Z_95 ** 2))
            hi = (2 * k + Z_95 ** 2 + disc) / (2 * (n + Z_95 ** 2))
            a, b = wilson_interval(k, n)
            assert abs(a - max(0.0, lo)) < 1e-12 and abs(b - min(1.0, hi)) < 1e-12


def test_wilson_edge_cases():
    assert wilson_interval(0, 0) == (0.0, 1.0)
    with pytest.raises(ValueError):
        wilson_interval(5, 3)


def test_pass_at_k():
    assert pass_at_k(0.95, 3) == pytest.approx(0.999875)
    assert pass_pow_k(0.95, 3) == pytest.approx(0.857375)


def test_percentile_linear():
    vals = list(range(1, 101))
    assert percentile(vals, 50) == 50.5
    assert percentile(vals, 95) == pytest.approx(95.05)
    assert percentile(vals, 99) == pytest.approx(99.01)
    assert percentile([], 50) == 0.0


def test_reliability_bins_with_ci():
    bins = reliability_bins([0.1, 0.15, 0.5, 0.9, 1.0], [0, 1, 1, 1, 1])
    assert [b["count"] for b in bins] == [2, 0, 1, 0, 2]
    assert bins[0]["observed_frequency"] == 0.5 and bins[0]["mean_predicted"] == 0.125
    lo, hi = wilson_interval(1, 2)
    assert bins[0]["wilson_low"] == round(lo, 4) and bins[0]["wilson_high"] == round(hi, 4)


def test_api_calibration_targets(fresh, db_url):
    expected = {"openrouter-multi-provider": (0.708, "PASS"), "deepgram-realtime-voice": (0.68, "PASS"),
                "talkdesk-agent-eval-gate": (0.44, "BLOCK")}
    for profile in PROFILES:
        body = fresh.get("/api/calibration", params={"profile": profile}).json()
        bss, gate = expected[profile]
        assert body["brier_skill_score"] == pytest.approx(bss, abs=0.005)
        assert body["release_gate_status"] == gate
        with connect(db_url) as db:
            eps = db.query("SELECT predicted_prob, outcome FROM eval_episodes WHERE profile = ?", (profile,))
        p = [Fraction(str(e["predicted_prob"])) for e in eps]
        y = [int(e["outcome"]) for e in eps]
        bs = sum((a - b) ** 2 for a, b in zip(p, y)) / len(y)
        ybar = Fraction(sum(y), len(y))
        ref = ybar * (1 - ybar)
        assert body["brier_score"] == round(float(bs), 4)
        assert body["brier_reference"] == round(float(ref), 4)
        assert body["brier_skill_score"] == round(float(1 - bs / ref), 4)
        k, n = body["wilson_ci_95"]["k"], body["wilson_ci_95"]["n"]
        assert body["accuracy"] == round(k / n, 4)
        assert body["pass_pow_3"] == round((k / n) ** 3, 4)
    td = fresh.get("/api/calibration", params={"profile": "talkdesk-agent-eval-gate"}).json()
    assert "Release blocked" in td["release_gate_reason"]


def test_openrouter_contract_figures(client):
    body = client.get("/api/calibration", params={"profile": "openrouter-multi-provider"}).json()
    assert body["accuracy"] == 0.95 and body["wilson_ci_95"] == {"low": 0.835, "high": 0.9862, "n": 40, "k": 38}
    assert body["pass_at_3"] == 0.9999 and body["pass_pow_3"] == 0.8574
    assert body["schema_adherence_rate"] == 0.975 and body["brier_reference"] == 0.2344
