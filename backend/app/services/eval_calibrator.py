"""Exact statistical eval math: Brier, BSS, Wilson 95% CI, pass@k, percentiles, reliability bins.

The ``*_kahan`` helpers use compensated (Kahan) summation so long cohorts such as the
1,170-run reference cohort in ``golden/reference_cohort.json`` reproduce the same digits
as the browser lab, which sums in the same order with the same compensation.
"""
from __future__ import annotations

import math
from typing import Any, Iterable, Mapping, Sequence

Z_95 = 1.959963984540054
UNDEFINED_BSS = "undefined (no outcome variance)"
UNDEFINED_WILSON = "undefined (n = 0)"
BIN_EDGES = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0]


def brier_score(probs: Sequence[float], outcomes: Sequence[int]) -> float:
    """BS = mean((p_i - y_i)^2)."""
    _check(probs, outcomes)
    return sum((float(p) - float(y)) ** 2 for p, y in zip(probs, outcomes)) / len(probs)


def brier_reference(outcomes: Sequence[int]) -> float:
    """Climatology reference BS_ref = mean((y_bar - y_i)^2) = y_bar * (1 - y_bar)."""
    if not outcomes:
        raise ValueError("outcomes must be non-empty")
    y_bar = sum(outcomes) / len(outcomes)
    return sum((y_bar - float(y)) ** 2 for y in outcomes) / len(outcomes)


def brier_skill_score(probs: Sequence[float], outcomes: Sequence[int]) -> float:
    """BSS = 1 - BS / BS_ref. When BS_ref == 0 (all outcomes identical) the reference is
    a perfect forecaster, so BSS is 0.0 for a perfect forecast and -inf-like otherwise;
    we return 0.0 if BS == 0 else -1.0 (bounded, documented guard)."""
    bs = brier_score(probs, outcomes)
    ref = brier_reference(outcomes)
    if ref == 0.0:
        return 0.0 if bs == 0.0 else -1.0
    return 1.0 - bs / ref


def wilson_interval(k: int, n: int, z: float = Z_95) -> tuple[float, float]:
    """Wilson score interval for a binomial proportion k/n."""
    if n < 0 or k < 0 or k > n:
        raise ValueError("require 0 <= k <= n")
    if n == 0:
        return 0.0, 1.0
    p = k / n
    z2 = z * z
    denom = 1.0 + z2 / n
    center = (p + z2 / (2 * n)) / denom
    half = (z / denom) * math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))
    return max(0.0, center - half), min(1.0, center + half)


def wilson_dict(k: int, n: int) -> dict[str, Any]:
    lo, hi = wilson_interval(k, n)
    return {"low": round(lo, 4), "high": round(hi, 4), "n": n, "k": k}


def percentile(values: Sequence[float], q: float) -> float:
    """Linear-interpolated percentile (q in [0, 100]), identical to numpy's default."""
    vals = sorted(float(v) for v in values)
    if not vals:
        return 0.0
    if len(vals) == 1:
        return vals[0]
    pos = (len(vals) - 1) * (q / 100.0)
    lo = math.floor(pos)
    hi = math.ceil(pos)
    if lo == hi:
        return vals[int(pos)]
    return vals[lo] + (vals[hi] - vals[lo]) * (pos - lo)


def pass_at_k(p1: float, k: int) -> float:
    """Probability at least one of k independent attempts succeeds."""
    return 1.0 - (1.0 - p1) ** k


def pass_pow_k(p1: float, k: int) -> float:
    """Pass^k stability: probability all k attempts succeed."""
    return p1 ** k


def kahan_sum(values: Iterable[float]) -> float:
    """Compensated summation: carries the low-order bits lost by each float add."""
    total = 0.0
    comp = 0.0
    for v in values:
        y = float(v) - comp
        t = total + y
        comp = (t - total) - y
        total = t
    return total


def brier_score_kahan(probs: Sequence[float], outcomes: Sequence[int]) -> float:
    """BS = mean((p_i - y_i)^2), Kahan-summed."""
    _check(probs, outcomes)
    return kahan_sum((float(p) - float(y)) ** 2 for p, y in zip(probs, outcomes)) / len(probs)


def brier_reference_kahan(outcomes: Sequence[int]) -> float:
    """Climatology BS_ref = mean((y_bar - y_i)^2), Kahan-summed."""
    if not outcomes:
        raise ValueError("outcomes must be non-empty")
    n = len(outcomes)
    y_bar = kahan_sum(float(y) for y in outcomes) / n
    return kahan_sum((y_bar - float(y)) ** 2 for y in outcomes) / n


def brier_skill(probs: Sequence[float], outcomes: Sequence[int]) -> dict[str, Any]:
    """Kahan-summed BS, BS_ref and BSS. BSS is None when BS_ref == 0 (every outcome
    identical), because the skill ratio has no denominator; ``bss_display`` then reads
    "undefined (no outcome variance)" instead of inventing a number."""
    bs = brier_score_kahan(probs, outcomes)
    ref = brier_reference_kahan(outcomes)
    bss = None if ref == 0.0 else 1.0 - bs / ref
    return {"brier_score": bs, "brier_reference": ref, "bss": bss, "bss_display": format_bss(bss)}


def format_bss(bss: float | None, places: int = 4) -> str:
    return UNDEFINED_BSS if bss is None else f"{bss:.{places}f}"


def expand_cohort(bins: Sequence[Mapping[str, Any]]) -> tuple[list[float], list[int]]:
    """Expand a binned cohort (mean_predicted, count, positives) into per-run vectors."""
    probs: list[float] = []
    outcomes: list[int] = []
    for b in bins:
        count, positives = int(b["count"]), int(b["positives"])
        if not 0 <= positives <= count:
            raise ValueError("bin positives must lie in [0, count]")
        probs.extend([float(b["mean_predicted"])] * count)
        outcomes.extend([1] * positives + [0] * (count - positives))
    return probs, outcomes


def cohort_brier(bins: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    probs, outcomes = expand_cohort(bins)
    return {"runs": len(probs), "positives": sum(outcomes), **brier_skill(probs, outcomes)}


def wilson_display(k: int, n: int, places: int = 4) -> str:
    """Wilson 95% CI as text; n == 0 has no interval, so it says so."""
    if n == 0:
        return UNDEFINED_WILSON
    lo, hi = wilson_interval(k, n)
    return f"[{lo:.{places}f}, {hi:.{places}f}]"


def _check(probs: Sequence[float], outcomes: Sequence[int]) -> None:
    if len(probs) == 0 or len(probs) != len(outcomes):
        raise ValueError("probs and outcomes must be equal-length and non-empty")
    for p in probs:
        if not 0.0 <= float(p) <= 1.0:
            raise ValueError("probabilities must lie in [0, 1]")
    for y in outcomes:
        if y not in (0, 1, True, False):
            raise ValueError("outcomes must be binary")


def reliability_bins(probs: Sequence[float], outcomes: Sequence[int]) -> list[dict[str, Any]]:
    bins = []
    for i in range(5):
        lo, hi = BIN_EDGES[i], BIN_EDGES[i + 1]
        members = [(p, y) for p, y in zip(probs, outcomes) if (lo <= p < hi) or (i == 4 and p == 1.0)]
        n = len(members)
        k = sum(int(y) for _, y in members)
        wl, wh = wilson_interval(k, n)
        bins.append({
            "bin_index": i,
            "bin_label": f"{lo:.1f}-{hi:.1f}",
            "mean_predicted": round(sum(p for p, _ in members) / n, 4) if n else round((lo + hi) / 2, 4),
            "observed_frequency": round(k / n, 4) if n else 0.0,
            "count": n,
            "positives": k,
            "wilson_low": round(wl, 4),
            "wilson_high": round(wh, 4),
        })
    return bins


def calibration_report(profile: dict[str, Any], episodes: list[dict[str, Any]]) -> dict[str, Any]:
    probs = [float(e["predicted_prob"]) for e in episodes]
    outcomes = [int(e["outcome"]) for e in episodes]
    n = len(episodes)
    if n == 0:
        raise ValueError("no episodes")
    bs = brier_score(probs, outcomes)
    ref = brier_reference(outcomes)
    bss = brier_skill_score(probs, outcomes)
    correct = sum(1 for p, y in zip(probs, outcomes) if (p >= 0.5) == bool(y))
    acc = correct / n
    latencies = [float(e["latency_ms"]) for e in episodes]
    schema_rate = sum(1 for e in episodes if e["schema_valid"]) / n
    gate = profile["release_gate"]
    passed = bss >= gate["min_bss"] and schema_rate >= gate["min_schema_adherence"]
    if passed:
        reason = (f"BSS >= {gate['min_bss']:.2f} and schema adherence >= {gate['min_schema_adherence']:.2f} "
                  f"across {n} labeled episodes.")
    else:
        fails = []
        if bss < gate["min_bss"]:
            fails.append(f"BSS {bss:.4f} < {gate['min_bss']:.2f} release floor")
        if schema_rate < gate["min_schema_adherence"]:
            fails.append(f"schema adherence {schema_rate:.3f} < {gate['min_schema_adherence']:.2f}")
        reason = "Release blocked: " + "; ".join(fails) + f" across {n} labeled episodes."
    return {
        "profile": profile["id"],
        "episode_count": n,
        "brier_score": round(bs, 4),
        "brier_reference": round(ref, 4),
        "brier_skill_score": round(bss, 4),
        "accuracy": round(acc, 4),
        "wilson_ci_95": wilson_dict(correct, n),
        "pass_at_1": round(acc, 4),
        "pass_at_3": round(pass_at_k(acc, 3), 4),
        "pass_pow_3": round(pass_pow_k(acc, 3), 4),
        "p50_ms": round(percentile(latencies, 50), 1),
        "p95_ms": round(percentile(latencies, 95), 1),
        "p99_ms": round(percentile(latencies, 99), 1),
        "schema_adherence_rate": round(schema_rate, 4),
        "release_gate_status": "PASS" if passed else "BLOCK",
        "release_gate_reason": reason,
        "reliability_bins": reliability_bins(probs, outcomes),
    }
