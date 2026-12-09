#!/usr/bin/env python3
"""GatewayPulse 50-case golden eval harness.

Runs every case in evals/golden.jsonl against the real backend services on a
fresh, deterministically seeded temporary SQLite database (the demo DB is never
touched), checks the four release thresholds, and writes evals/results/latest.json
and golden/results.json (identical bytes; plus evals/results/baseline.json with
--save-baseline). Exit code 0 only when every threshold passes.

Output is deterministic: ``generated_at`` is the seed date (2026-12-07T00:00:00Z)
unless SOURCE_DATE_EPOCH is set, so re-running the gate never dirties the tree.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

EVALS_DIR = Path(__file__).resolve().parent
REPO_ROOT = EVALS_DIR.parent
_backend = REPO_ROOT / "backend"
if not (_backend / "app").is_dir():  # container layout: /app/app with /app/evals
    _backend = REPO_ROOT
sys.path.insert(0, str(_backend))

from app.db import connect  # noqa: E402
from app.profiles import get_profile, load_all  # noqa: E402
from app.seed import seed_database  # noqa: E402
from app.services import gateway_router, repro_generator, sse_debugger  # noqa: E402
from app.services.eval_calibrator import (  # noqa: E402
    brier_reference, brier_score, brier_skill, brier_skill_score, cohort_brier, pass_at_k, pass_pow_k, wilson_dict,
    wilson_interval,
)

SUITE_NAME = "GatewayPulse 50-Case Golden Eval Suite"
SEED = 20261207
DEFAULT_GENERATED_AT = "2026-12-07T00:00:00Z"
GOLDEN_DIR = REPO_ROOT / "golden"
REFERENCE_COHORT = GOLDEN_DIR / "reference_cohort.json"
SANITY_PREDICTIONS = [0.9, 0.1]
SANITY_OUTCOMES = [1, 0]
CATEGORY_NAMES = {
    "fault_isolation": "3-Way Fault Isolation",
    "header_diagnostics": "SSE/429/502 Header Diagnostics",
    "failover_policy": "Failover & Cost-Guard Policy",
    "calibration_math": "Exact BSS & Wilson CI Math",
}
THRESHOLDS = {
    "fault_attribution_accuracy": (">=", 0.96),
    "failover_policy_compliance": ("==", 1.0),
    "calibration_math_error": ("<", 0.001),
    "secret_header_leak_rate": ("==", 0.0),
}


def load_cases(path: Path | None = None) -> list[dict[str, Any]]:
    path = path or EVALS_DIR / "golden.jsonl"
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def _close(a: Any, b: Any, tol: float = 1e-9) -> bool:
    if isinstance(b, bool) or b is None or isinstance(b, str):
        return a == b
    return a is not None and abs(float(a) - float(b)) <= tol


def run_isolate(case: dict[str, Any]) -> dict[str, Any]:
    out = sse_debugger.isolate(case["input"])
    exp = case["expected"]
    checks = {"verdict": out["verdict"] == exp["verdict"], "fault_code": out["fault_code"] == exp["fault_code"]}
    for k, v in exp.get("sse_metrics", {}).items():
        checks[f"sse_metrics.{k}"] = _close(out["sse_metrics"].get(k), v, 0.05)
    if "summary_contains" in exp:
        checks["summary_contains"] = exp["summary_contains"] in out["summary"]
    return {"passed": all(checks.values()), "attribution_correct": checks["verdict"], "checks": checks,
            "actual": {"verdict": out["verdict"], "fault_code": out["fault_code"], "confidence": out["confidence"]}}


def run_repro(case: dict[str, Any], db_url: str) -> dict[str, Any]:
    with connect(db_url) as db:
        trace = gateway_router.get_trace(db, case["input"]["trace_id"])
    raw = case["input"]["raw_headers"]
    out = repro_generator.export_repro(trace, raw)
    blob = out["curl_command"] + "\n" + out["python_script"]
    raw_values = [v for k, v in raw.items() if k.lower() in repro_generator.SECRET_HEADERS
                  or repro_generator.scrub_value(v) != v]
    leaked = any(v in blob for v in raw_values) or out["secret_leak_check"] != "PASS"
    exp = case["expected"]
    try:
        compile(out["python_script"], "<probe>", "exec")
        compiles = True
    except SyntaxError:
        compiles = False
    checks = {
        "secret_leak_check": out["secret_leak_check"] == exp["secret_leak_check"],
        "independent_leak_scan": not leaked,
        "scrubbed_headers_count": out["scrubbed_headers_count"] == exp["scrubbed_headers_count"],
        "python_line_count": out["python_line_count"] <= exp["max_python_lines"],
        "python_compiles": compiles,
    }
    return {"passed": all(checks.values()), "leaked": leaked, "checks": checks,
            "actual": {"scrubbed_headers_count": out["scrubbed_headers_count"],
                       "secret_leak_check": out["secret_leak_check"], "python_line_count": out["python_line_count"]}}


def run_simulate(case: dict[str, Any], db_url: str) -> dict[str, Any]:
    inp, exp = case["input"], case["expected"]
    with connect(db_url) as db:
        out = gateway_router.simulate(db, get_profile(inp["profile"]), scenario=inp["scenario"],
                                      target_provider=inp["target_provider"], enforce_cost_guard=inp["enforce_cost_guard"],
                                      max_cost_per_1m_usd=inp["max_cost_per_1m_usd"])
        pols = gateway_router.policies(db, inp["profile"])
    fo, alert, trace = out["failover_event"], out["cost_guard_alert"], out["trace"]
    retry_cap = pols[0]["retry_cap"]
    compliant = (fo is None or fo["policy_compliant"]) and not (out["isolation_verdict"]["verdict"] == "client" and fo)
    if inp["enforce_cost_guard"]:
        compliant = compliant and trace["retry_count"] <= retry_cap
        if alert is not None:
            compliant = compliant and alert["observed_cost_per_1m"] > alert["ceiling_cost_per_1m"]
    checks = {
        "failover_to": (fo or {}).get("to_provider") == exp["failover_to"],
        "cost_action": (alert or {}).get("action_taken") == exp["cost_action"],
        "verdict": out["isolation_verdict"]["verdict"] == exp["verdict"],
        "policy_compliant": compliant == exp["policy_compliant"],
    }
    if "max_retry_count" in exp:
        checks["retry_cap_enforced"] = trace["retry_count"] <= exp["max_retry_count"]
    return {"passed": all(checks.values()), "checks": checks,
            "actual": {"failover_to": (fo or {}).get("to_provider"), "cost_action": (alert or {}).get("action_taken"),
                       "retry_count": trace["retry_count"], "verdict": out["isolation_verdict"]["verdict"]}}


def run_matrix(case: dict[str, Any], db_url: str) -> dict[str, Any]:
    exp = case["expected"]
    with connect(db_url) as db:
        m = gateway_router.provider_matrix(db, get_profile(case["input"]["profile"]))
    states = {p["provider_id"]: p["circuit_state"] for p in m["providers"]}
    checks = {f"circuit.{k}": states.get(k) == v for k, v in exp["circuit_state"].items()}
    checks["failover_success_rate"] = m["summary"]["failover_success_rate"] == exp["failover_success_rate"]
    checks["active_circuit_breakers"] = m["summary"]["active_circuit_breakers"] == exp["active_circuit_breakers"]
    return {"passed": all(checks.values()), "checks": checks, "actual": {"circuit_state": states}}


def run_math(case: dict[str, Any]) -> dict[str, Any]:
    inp, exp = case["input"], case["expected"]
    if case["type"] == "bss":
        actual = {"brier_score": brier_score(inp["probs"], inp["outcomes"]),
                  "brier_reference": brier_reference(inp["outcomes"]),
                  "brier_skill_score": brier_skill_score(inp["probs"], inp["outcomes"])}
    elif case["type"] == "wilson":
        lo, hi = wilson_interval(inp["k"], inp["n"])
        actual = {"low": lo, "high": hi}
    else:
        actual = {"pass_at_k": pass_at_k(inp["p1"], inp["k"]), "pass_pow_k": pass_pow_k(inp["p1"], inp["k"])}
    errors = {k: abs(actual[k] - exp[k]) for k in exp}
    max_err = max(errors.values())
    return {"passed": max_err < 0.001, "max_error": max_err, "checks": {k: e < 0.001 for k, e in errors.items()},
            "actual": actual}


def _threshold(name: str, actual: float) -> dict[str, Any]:
    op, target = THRESHOLDS[name]
    ok = {">=": actual >= target, "==": math.isclose(actual, target, abs_tol=1e-12), "<": actual < target}[op]
    return {"op": op, "target": target, "actual": round(actual, 6), "pass": bool(ok)}


def generated_at() -> str:
    """Seed-derived constant timestamp; honours SOURCE_DATE_EPOCH for reproducible builds."""
    epoch = os.environ.get("SOURCE_DATE_EPOCH", "").strip()
    if epoch.isdigit():
        return datetime.fromtimestamp(int(epoch), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return DEFAULT_GENERATED_AT


def reference_cohort(path: Path = REFERENCE_COHORT) -> dict[str, Any] | None:
    """Kahan-summed Brier / BSS over the 1,170-run synthetic reference cohort."""
    if not path.is_file():
        return None
    data = json.loads(path.read_text(encoding="utf-8"))
    r = cohort_brier(data["bins"])
    return {
        "source": "golden/reference_cohort.json",
        "runs": r["runs"],
        "bins": len(data["bins"]),
        "positives": r["positives"],
        "brier_score": round(r["brier_score"], 6),
        "brier_reference": round(r["brier_reference"], 6),
        "bss": round(r["bss"], 4),
    }


def sanity_vector() -> dict[str, Any]:
    r = brier_skill(SANITY_PREDICTIONS, SANITY_OUTCOMES)
    return {"predictions": SANITY_PREDICTIONS, "outcomes": SANITY_OUTCOMES,
            "brier_score": round(r["brier_score"], 6), "brier_reference": round(r["brier_reference"], 6),
            "bss": round(r["bss"], 4)}


def summary_lines(report: dict[str, Any]) -> list[str]:
    """Human-readable gate summary. README's metrics block quotes these lines verbatim."""
    m = report["metrics"]
    ci = m["overall_wilson_ci_95"]
    lines = [
        f"golden evals       {report['passed_cases']}/{report['total_cases']} pass "
        f"(Wilson 95% CI [{ci['low']:.4f}, {ci['high']:.4f}])",
        f"secret leak rate   {m['secret_header_leak_rate'] * 100:.2f}%",
        f"policy compliance  {m['failover_policy_compliance'] * 100:.0f}%",
        f"fault attribution  {m['fault_attribution_accuracy'] * 100:.0f}%",
        f"calibration error  {m['calibration_math_error']:.6f}",
        f"eval BSS           {m['brier_skill_score']:.4f} over {m['calibration_episodes']} episodes",
    ]
    ref = report.get("reference_cohort")
    if ref:
        lines.append(f"reference cohort   BSS {ref['bss']:.3f} over {ref['runs']:,} runs ({ref['bins']} bins)")
    sv = report["sanity_vector"]
    lines.append(f"sanity vector      BSS {sv['bss']:.4f} for {sv['predictions']} vs {sv['outcomes']}")
    return lines


def run_suite(golden_path: Path | None = None) -> dict[str, Any]:
    cases = load_cases(golden_path)
    with tempfile.TemporaryDirectory(prefix="gp-eval-") as tmp:
        db_url = f"sqlite:///{Path(tmp) / 'eval.db'}"
        seed_database(db_url=db_url, reset=True)
        with connect(db_url) as db:
            episodes = db.query("SELECT predicted_prob, outcome FROM eval_episodes ORDER BY id")
        results = []
        for case in cases:
            t = case["type"]
            if t == "isolate":
                r = run_isolate(case)
            elif t == "repro_scrub":
                r = run_repro(case, db_url)
            elif t == "simulate":
                r = run_simulate(case, db_url)
            elif t == "matrix":
                r = run_matrix(case, db_url)
            else:
                r = run_math(case)
            results.append({"id": case["id"], "category": case["category"], "type": t, "name": case["name"], **r})

    attributions = [r["attribution_correct"] for r in results if r["type"] == "isolate"]
    policy = [r["passed"] for r in results if r["category"] == "failover_policy"]
    math_errs = [r["max_error"] for r in results if r["category"] == "calibration_math"]
    leaks = [r["leaked"] for r in results if r["type"] == "repro_scrub"]
    metrics_raw = {
        "fault_attribution_accuracy": sum(attributions) / len(attributions),
        "failover_policy_compliance": sum(policy) / len(policy),
        "calibration_math_error": max(math_errs),
        "secret_header_leak_rate": sum(leaks) / len(leaks),
    }
    thresholds = {k: _threshold(k, v) for k, v in metrics_raw.items()}
    passed = sum(1 for r in results if r["passed"])
    probs = [float(e["predicted_prob"]) for e in episodes]
    outs = [int(e["outcome"]) for e in episodes]
    categories = []
    for key, label in CATEGORY_NAMES.items():
        rs = [r for r in results if r["category"] == key]
        k = sum(1 for r in rs if r["passed"])
        lo, hi = wilson_interval(k, len(rs))
        categories.append({"name": label, "key": key, "passed": k, "total": len(rs),
                           "wilson_low": round(lo, 4), "wilson_high": round(hi, 4)})
    overall = all(t["pass"] for t in thresholds.values()) and passed == len(results)
    return {
        "suite_name": SUITE_NAME,
        "total_cases": len(results),
        "passed_cases": passed,
        "overall_pass": overall,
        "generated_at": generated_at(),
        "seed": SEED,
        "metrics": {
            **{k: round(v, 6) for k, v in metrics_raw.items()},
            "brier_skill_score": round(brier_skill_score(probs, outs), 4),
            "calibration_episodes": len(probs),
            "overall_wilson_ci_95": wilson_dict(passed, len(results)),
        },
        "thresholds": thresholds,
        "reference_cohort": reference_cohort(),
        "sanity_vector": sanity_vector(),
        "categories": categories,
        "failed_cases": [{"id": r["id"], "name": r["name"], "checks": r["checks"], "actual": r["actual"]}
                         for r in results if not r["passed"]],
        "cases": [{"id": r["id"], "category": r["category"], "name": r["name"], "passed": r["passed"]} for r in results],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run the GatewayPulse 50-case golden eval suite.")
    parser.add_argument("--save-baseline", action="store_true", help="also write evals/results/baseline.json")
    parser.add_argument("--golden", type=Path, default=None)
    args = parser.parse_args(argv)
    load_all()
    report = run_suite(args.golden)
    out_dir = EVALS_DIR / "results"
    out_dir.mkdir(parents=True, exist_ok=True)
    text = json.dumps(report, indent=2) + "\n"
    (out_dir / "latest.json").write_text(text, encoding="utf-8")
    GOLDEN_DIR.mkdir(parents=True, exist_ok=True)
    (GOLDEN_DIR / "results.json").write_text(text, encoding="utf-8")
    if args.save_baseline:
        (out_dir / "baseline.json").write_text(text, encoding="utf-8")
    summary = {k: report[k] for k in ("suite_name", "total_cases", "passed_cases", "overall_pass")}
    summary["metrics"] = report["metrics"]
    summary["thresholds"] = {k: v["pass"] for k, v in report["thresholds"].items()}
    summary["categories"] = {c["name"]: f"{c['passed']}/{c['total']}" for c in report["categories"]}
    if report["failed_cases"]:
        summary["failed_cases"] = report["failed_cases"]
    print(json.dumps(summary, indent=2))
    print("\n".join(summary_lines(report)))
    return 0 if report["overall_pass"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
