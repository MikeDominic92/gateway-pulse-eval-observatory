"""Golden eval suite integrity and /api/evals/latest."""
from __future__ import annotations

import importlib.util
import json
from collections import Counter

from conftest import REPO_ROOT

GOLDEN = REPO_ROOT / "evals" / "golden.jsonl"


def _mod():
    spec = importlib.util.spec_from_file_location("run_eval_t", REPO_ROOT / "evals" / "run_eval.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_golden_composition():
    cases = [json.loads(line) for line in GOLDEN.read_text().splitlines() if line.strip()]
    assert len(cases) == 50 and len({c["id"] for c in cases}) == 50
    cats = Counter(c["category"] for c in cases)
    assert cats == {"fault_isolation": 15, "header_diagnostics": 15, "failover_policy": 10, "calibration_math": 10}
    verdicts = Counter(c["expected"]["verdict"] for c in cases if c["category"] == "fault_isolation")
    assert verdicts == {"client": 5, "gateway": 5, "upstream_provider": 5}
    assert sum(1 for c in cases if c["type"] == "repro_scrub") >= 5


def test_suite_passes_all_thresholds():
    report = _mod().run_suite()
    assert report["total_cases"] == 50 and report["passed_cases"] == 50 and report["overall_pass"] is True
    assert all(t["pass"] for t in report["thresholds"].values())
    assert report["metrics"]["secret_header_leak_rate"] == 0.0
    assert report["metrics"]["calibration_math_error"] < 0.001


def test_suite_detects_wrong_expectations(tmp_path):
    lines = GOLDEN.read_text().splitlines()
    bad = []
    for line in lines:
        c = json.loads(line)
        if c["id"] == "fi-01":
            c["expected"]["verdict"] = "gateway"
        if c["id"] == "cm-06":
            c["expected"]["low"] += 0.01
        if c["id"] == "fp-03":
            c["expected"]["failover_to"] = "provider-alpha"
        bad.append(json.dumps(c))
    path = tmp_path / "golden.jsonl"
    path.write_text("\n".join(bad) + "\n")
    report = _mod().run_suite(path)
    assert report["overall_pass"] is False and report["passed_cases"] == 47
    assert report["thresholds"]["calibration_math_error"]["pass"] is False
    assert report["thresholds"]["failover_policy_compliance"]["pass"] is False
    assert {f["id"] for f in report["failed_cases"]} == {"fi-01", "cm-06", "fp-03"}


def test_evals_latest_endpoint(client):
    body = client.get("/api/evals/latest").json()
    for k in ("suite_name", "total_cases", "passed_cases", "overall_pass", "generated_at", "metrics", "thresholds",
              "categories"):
        assert k in body
    assert body["total_cases"] == 50
    assert set(body["thresholds"]) == {"fault_attribution_accuracy", "failover_policy_compliance",
                                       "calibration_math_error", "secret_header_leak_rate"}
    for t in body["thresholds"].values():
        assert set(t) >= {"op", "target", "actual", "pass"}
    assert [c["name"] for c in body["categories"]] == [
        "3-Way Fault Isolation", "SSE/429/502 Header Diagnostics", "Failover & Cost-Guard Policy",
        "Exact BSS & Wilson CI Math"]
