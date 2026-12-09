"""Claims parity: claims.json, eval results, README metrics and the reference cohort agree.

Every number the README, the browser UI and the docs quote comes from claims.json. This
suite fails the build if any of them drifts from what evals/run_eval.py actually computes.
"""
from __future__ import annotations

import functools
import importlib.util
import json
import math
import operator
import re

import pytest

from app.services.eval_calibrator import (
    UNDEFINED_BSS, UNDEFINED_WILSON, Z_95, brier_skill, brier_skill_score, cohort_brier, expand_cohort, kahan_sum,
    wilson_display, wilson_interval,
)
from conftest import REPO_ROOT

CLAIMS = json.loads((REPO_ROOT / "claims.json").read_text(encoding="utf-8"))
LATEST_PATH = REPO_ROOT / "evals" / "results" / "latest.json"
GOLDEN_RESULTS_PATH = REPO_ROOT / "golden" / "results.json"
COHORT_PATH = REPO_ROOT / "golden" / "reference_cohort.json"
README = (REPO_ROOT / "README.md").read_text(encoding="utf-8")
THRESHOLD_METRICS = ("fault_attribution_accuracy", "failover_policy_compliance", "calibration_math_error",
                     "secret_header_leak_rate")


def _run_eval():
    spec = importlib.util.spec_from_file_location("run_eval_parity", REPO_ROOT / "evals" / "run_eval.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _metrics_block() -> str:
    m = re.search(r"<!-- metrics:start -->(.*?)<!-- metrics:end -->", README, re.S)
    assert m, "README.md is missing the <!-- metrics:start --> / <!-- metrics:end --> block"
    return m.group(1)


@pytest.fixture(scope="module")
def latest() -> dict:
    return json.loads(LATEST_PATH.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def golden_results() -> dict:
    return json.loads(GOLDEN_RESULTS_PATH.read_text(encoding="utf-8"))


# ----------------------------------------------------------------------------- results files


def test_latest_and_golden_results_are_identical():
    assert LATEST_PATH.read_bytes() == GOLDEN_RESULTS_PATH.read_bytes()


def test_committed_results_match_a_fresh_deterministic_run(monkeypatch):
    monkeypatch.delenv("SOURCE_DATE_EPOCH", raising=False)
    mod = _run_eval()
    mod.load_all()
    fresh = json.dumps(mod.run_suite(), indent=2) + "\n"
    assert fresh == LATEST_PATH.read_text(encoding="utf-8"), "run `python evals/run_eval.py` and commit the output"


def test_generated_at_is_seed_constant_or_source_date_epoch(monkeypatch):
    mod = _run_eval()
    monkeypatch.delenv("SOURCE_DATE_EPOCH", raising=False)
    assert mod.generated_at() == "2026-12-07T00:00:00Z"
    monkeypatch.setenv("SOURCE_DATE_EPOCH", "0")
    assert mod.generated_at() == "1970-01-01T00:00:00Z"


# ----------------------------------------------------------------------------- claims == results


@pytest.mark.parametrize("which", ["latest", "golden_results"])
def test_claims_match_eval_results(which, request):
    res = request.getfixturevalue(which)
    suite, metrics = CLAIMS["eval_suite"], CLAIMS["metrics"]
    assert res["suite_name"] == suite["name"]
    assert res["total_cases"] == suite["total_cases"] == 50
    assert res["passed_cases"] == suite["passed_cases"] == 50
    assert res["overall_pass"] is suite["overall_pass"] is True
    assert res["seed"] == CLAIMS["seed"] == 20261207
    for key in THRESHOLD_METRICS:
        assert res["metrics"][key] == metrics[key], key
        assert res["thresholds"][key]["pass"] is True, key
    assert res["metrics"]["brier_skill_score"] == metrics["eval_brier_skill_score"]
    assert res["metrics"]["calibration_episodes"] == metrics["calibration_episodes"]
    ci = res["metrics"]["overall_wilson_ci_95"]
    assert (ci["low"], ci["high"]) == (metrics["overall_wilson_ci_95"]["low"], metrics["overall_wilson_ci_95"]["high"])
    ref = res["reference_cohort"]
    assert ref["runs"] == CLAIMS["reference_cohort"]["runs"] and ref["bins"] == CLAIMS["reference_cohort"]["bins"]
    assert round(ref["bss"], 3) == CLAIMS["reference_cohort"]["bss"]
    sv = res["sanity_vector"]
    assert sv["predictions"] == CLAIMS["sanity_vector"]["predictions"]
    assert sv["outcomes"] == CLAIMS["sanity_vector"]["outcomes"]
    assert sv["bss"] == CLAIMS["sanity_vector"]["bss"]


def test_claims_display_strings_derive_from_numbers():
    d, m = CLAIMS["display"], CLAIMS["metrics"]
    suite = CLAIMS["eval_suite"]
    assert d["eval_pass"] == f"{suite['passed_cases']}/{suite['total_cases']}"
    assert d["secret_leak_rate"] == f"{m['secret_header_leak_rate'] * 100:.2f}%"
    assert d["policy_compliance"] == f"{m['failover_policy_compliance'] * 100:.0f}%"
    assert d["fault_attribution"] == f"{m['fault_attribution_accuracy'] * 100:.0f}%"
    assert d["eval_bss"] == f"{m['eval_brier_skill_score']:.4f}"
    ci = m["overall_wilson_ci_95"]
    assert d["wilson_ci_95"] == f"[{ci['low']:.4f}, {ci['high']:.4f}]"
    assert d["reference_bss"] == f"{CLAIMS['reference_cohort']['bss']:.3f}"
    assert d["reference_runs"] == f"{CLAIMS['reference_cohort']['runs']:,}"
    assert d["sanity_bss"] == f"{CLAIMS['sanity_vector']['bss']:.4f}"


# ----------------------------------------------------------------------------- README parity


def test_readme_metrics_block_quotes_claims_and_eval_stdout(latest):
    block = _metrics_block()
    for key, value in CLAIMS["display"].items():
        assert value in block, f"README metrics block lacks claims.display.{key} = {value!r}"
    for line in _run_eval().summary_lines(latest):
        assert line in block, f"README metrics block lacks eval stdout line {line!r}"


def test_readme_inline_claim_markers_match_claims():
    markers = re.findall(r"<!-- claim:(\w+) -->(.*?)<!-- /claim -->", README)
    assert markers, "README.md has no <!-- claim:... --> markers"
    for key, value in markers:
        assert key in CLAIMS["display"], f"unknown claim key {key}"
        assert value == CLAIMS["display"][key], f"claim {key}: README {value!r} != claims {CLAIMS['display'][key]!r}"


# ----------------------------------------------------------------------------- reference cohort


def _independent_kahan_bss(bins) -> float:
    """Recompute without the service helpers: binned Brier with explicit Kahan loops."""
    n = sum(b["count"] for b in bins)
    y_bar = sum(b["positives"] for b in bins) / n
    bs = ref = 0.0
    c_bs = c_ref = 0.0
    for b in bins:
        p, k, cnt = b["mean_predicted"], b["positives"], b["count"]
        for y in [1.0] * k + [0.0] * (cnt - k):
            t = (p - y) ** 2 - c_bs
            s = bs + t
            c_bs = (s - bs) - t
            bs = s
            t = (y_bar - y) ** 2 - c_ref
            s = ref + t
            c_ref = (s - ref) - t
            ref = s
    return 1.0 - (bs / n) / (ref / n)


def test_reference_cohort_bss_is_0_7080():
    cohort = json.loads(COHORT_PATH.read_text(encoding="utf-8"))
    bins = cohort["bins"]
    assert len(bins) == 10 and cohort["runs"] == 1170 and cohort["seed"] == 20261207
    r = cohort_brier(bins)
    assert r["runs"] == 1170 == sum(b["count"] for b in bins)
    assert f"{r['bss']:.4f}" == "0.7080"
    assert round(r["bss"], 3) == CLAIMS["reference_cohort"]["bss"]
    assert round(r["brier_score"], 3) == CLAIMS["reference_cohort"]["brier_score"]
    assert round(r["brier_reference"], 3) == CLAIMS["reference_cohort"]["brier_reference"]
    assert math.isclose(r["bss"], _independent_kahan_bss(bins), abs_tol=1e-12)
    probs, outs = expand_cohort(bins)
    exact = 1.0 - math.fsum((p - y) ** 2 for p, y in zip(probs, outs)) / math.fsum(
        (sum(outs) / len(outs) - y) ** 2 for y in outs)
    assert math.isclose(r["bss"], exact, abs_tol=1e-12)


def test_kahan_sum_recovers_lost_low_order_bits():
    # naive left fold (builtin sum() is already compensated on Python >= 3.12)
    assert functools.reduce(operator.add, [0.1] * 10, 0.0) != 1.0
    assert kahan_sum([0.1] * 10) == 1.0
    assert kahan_sum([]) == 0.0


# ----------------------------------------------------------------------------- Wilson CI


def test_wilson_ci_uses_exact_z_and_matches_claims():
    assert Z_95 == 1.959963984540054
    k = n = CLAIMS["eval_suite"]["passed_cases"]
    lo, hi = wilson_interval(k, n)
    z = 1.959963984540054
    p = k / n
    centre = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = (z / (1 + z * z / n)) * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    assert math.isclose(lo, centre - half, abs_tol=1e-15)
    assert (round(lo, 4), round(hi, 4)) == (CLAIMS["metrics"]["overall_wilson_ci_95"]["low"],
                                            CLAIMS["metrics"]["overall_wilson_ci_95"]["high"])
    assert wilson_display(k, n) == CLAIMS["display"]["wilson_ci_95"]


def test_wilson_ci_guards_n_zero():
    assert wilson_interval(0, 0) == (0.0, 1.0)
    assert wilson_display(0, 0) == UNDEFINED_WILSON == "undefined (n = 0)"


# ----------------------------------------------------------------------------- BSS fixtures


def test_sanity_fixture_bss_0_9600():
    r = brier_skill([0.9, 0.1], [1, 0])
    assert math.isclose(r["brier_score"], 0.01, abs_tol=1e-15)
    assert r["brier_reference"] == 0.25
    assert math.isclose(r["bss"], 0.96, abs_tol=1e-12)
    assert r["bss_display"] == "0.9600" == CLAIMS["display"]["sanity_bss"]
    sv = CLAIMS["sanity_vector"]
    assert (sv["brier_score"], sv["brier_reference"], sv["bss"]) == (0.01, 0.25, 0.96)


def test_zero_outcome_variance_is_undefined_not_a_number():
    for outcomes in ([1, 1, 1], [0, 0]):
        r = brier_skill([0.4] * len(outcomes), outcomes)
        assert r["brier_reference"] == 0.0
        assert r["bss"] is None
        assert r["bss_display"] == UNDEFINED_BSS == "undefined (no outcome variance)"
    # legacy bounded guard on the original API is unchanged
    assert brier_skill_score([1.0, 1.0], [1, 1]) == 0.0
    assert brier_skill_score([0.5, 0.5], [1, 1]) == -1.0
