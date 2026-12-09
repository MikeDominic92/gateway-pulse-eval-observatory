"""Every endpoint in the shared API contract, across all three profiles."""
from __future__ import annotations

import pytest
from conftest import EXPECTED_COUNTS, PROFILES

HEX64 = set("0123456789abcdef")


def test_health(fresh):
    r = fresh.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok" and body["app"] == "GatewayPulse"
    assert body["llm_mode"] == "mock" and body["db_dialect"] == "sqlite" and body["seed"] == 20261207
    assert body["default_profile"] == "openrouter-multi-provider"
    assert body["provider_simulator"] == "active"
    assert body["counts"] == EXPECTED_COUNTS


def test_profiles(client):
    body = client.get("/api/profiles").json()
    assert body["default_profile"] == "openrouter-multi-provider"
    assert [p["id"] for p in body["profiles"]] == PROFILES
    keys = {"id", "name", "short_label", "domain_archetype", "target_company", "summary", "primary_workflow",
            "default_fault_scenario", "budget_ceiling_usd_per_1m", "sla_ttft_ms", "providers"}
    for p in body["profiles"]:
        assert keys <= set(p)
        assert p["providers"] == ["provider-alpha", "provider-beta", "provider-gamma"]
    assert body["profiles"][0]["target_company"] == "Multi-Provider LLM Gateway"
    assert body["profiles"][0]["budget_ceiling_usd_per_1m"] == 12.5
    assert body["profiles"][0]["sla_ttft_ms"] == 420


def test_reset(client):
    client.post("/api/gateway/simulate", json={"scenario": "upstream_429_burst"})
    r = client.post("/api/demo/reset")
    body = r.json()
    assert r.status_code == 200 and body["ok"] is True and body["seed"] == 20261207
    assert body["counts"] == EXPECTED_COUNTS
    assert body["reset_at"].endswith("Z")


@pytest.mark.parametrize("profile", PROFILES)
def test_matrix(fresh, profile):
    body = fresh.get("/api/providers/matrix", params={"profile": profile}).json()
    assert body["profile"] == profile
    s = body["summary"]
    for k in ("total_requests", "global_p50_ms", "global_p95_ms", "global_p99_ms", "http_429_rate",
              "failover_success_rate", "projected_token_burn_usd", "active_circuit_breakers", "cost_guard_status"):
        assert k in s
    assert s["total_requests"] == 100
    assert s["global_p50_ms"] <= s["global_p95_ms"] <= s["global_p99_ms"]
    assert s["failover_success_rate"] == 1.0
    assert s["cost_guard_status"] == "armed"
    assert [p["provider_id"] for p in body["providers"]] == ["provider-alpha", "provider-beta", "provider-gamma"]
    for p in body["providers"]:
        assert p["circuit_state"] in ("closed", "half_open", "open")
        assert p["p50_ms"] <= p["p95_ms"] <= p["p99_ms"]
        assert 0 <= p["rate_429"] <= 1 and 0 <= p["error_rate"] <= 1
        for k in ("display_name", "role", "region", "status", "ttft_ms", "tokens_per_min", "cost_per_1m_usd",
                  "token_burn_usd", "request_count"):
            assert k in p
    beta = body["providers"][1]
    assert beta["circuit_state"] == "open" and s["active_circuit_breakers"] == 1
    assert len(body["routing_policies"]) == 3
    assert len(body["failover_events"]) == 8 and all(f["policy_compliant"] for f in body["failover_events"])
    assert len(body["cost_guard_alerts"]) == 3
    assert all(a["action_taken"] == "throttled_and_rerouted_to_provider_gamma" for a in body["cost_guard_alerts"])


def test_matrix_percentiles_exact(fresh, db_url):
    from app.db import connect
    from app.services.eval_calibrator import percentile

    body = fresh.get("/api/providers/matrix", params={"profile": "openrouter-multi-provider"}).json()
    with connect(db_url) as db:
        lats = sorted(r["total_latency_ms"] for r in db.query(
            "SELECT total_latency_ms FROM request_traces WHERE profile = 'openrouter-multi-provider'"))
    # numpy-style linear interpolation, computed by hand
    pos = 0.95 * (len(lats) - 1)
    lo = int(pos)
    expected = lats[lo] + (lats[lo + 1] - lats[lo]) * (pos - lo)
    assert body["summary"]["global_p95_ms"] == round(expected, 1)
    assert percentile([1, 2, 3, 4], 50) == 2.5


@pytest.mark.parametrize("profile", PROFILES)
def test_traces(fresh, profile):
    body = fresh.get("/api/traces", params={"profile": profile, "limit": 50}).json()
    assert body["profile"] == profile and body["total"] == 100 and len(body["traces"]) == 50
    t = body["traces"][0]
    for k in ("trace_id", "profile", "provider_id", "fallback_provider_id", "endpoint", "model_alias", "http_status",
              "ttft_ms", "total_latency_ms", "prompt_tokens", "completion_tokens", "cost_usd", "retry_count",
              "failover_triggered", "fault_layer", "fault_code", "headers_summary", "client_payload_valid",
              "schema_adherence", "created_at", "sse_frames"):
        assert k in t
    assert t["sse_frames"], "featured streaming traces are listed first"
    f = t["sse_frames"][0]
    assert set(f) == {"seq", "offset_ms", "inter_token_ms", "event_type", "status", "payload_excerpt", "anomaly"}


def test_trace_detail_and_404(client):
    assert client.get("/api/traces/tr-or-001").json()["trace_id"] == "tr-or-001"
    assert client.get("/api/traces/tr-nope-999").status_code == 404


def test_isolate_by_trace_and_raw(client):
    r = client.post("/api/traces/isolate", json={"trace_id": "tr-or-001"})
    assert r.status_code == 200
    body = r.json()
    assert body["verdict"] in ("client", "gateway", "upstream_provider")
    assert [e["layer"] for e in body["evidence"]] == ["client", "gateway", "upstream_provider"]
    for k in ("frame_count", "ttft_ms", "avg_inter_token_ms", "max_inter_token_ms", "premature_eof",
              "malformed_json_frames"):
        assert k in body["sse_metrics"]
    raw = {"http_status": 429, "headers": {"retry-after": "4", "x-upstream-status": "429"}, "sse_frames": [],
           "client_payload_valid": True, "gateway_overhead_ms": 14.0, "upstream_latency_ms": 1420.0,
           "provider_id": "provider-beta", "comparison_provider_status": 200}
    body = client.post("/api/traces/isolate", json=raw).json()
    assert body["verdict"] == "upstream_provider" and body["fault_code"] == "UPSTREAM_429_RATE_LIMIT"
    assert 0.9 <= body["confidence"] <= 0.99
    assert "Retry-After=4s" in body["summary"] and body["recommended_action"]


def test_isolate_errors(client):
    assert client.post("/api/traces/isolate", json={"trace_id": "tr-missing"}).status_code == 404
    assert client.post("/api/traces/isolate", json={}).status_code == 422
    assert client.post("/api/traces/isolate", json={"http_status": 9999}).status_code == 422


@pytest.mark.parametrize("profile", PROFILES)
def test_calibration_shape(client, profile):
    body = client.get("/api/calibration", params={"profile": profile}).json()
    assert body["profile"] == profile and body["episode_count"] == 40
    assert len(body["reliability_bins"]) == 5
    assert sum(b["count"] for b in body["reliability_bins"]) == 40
    assert all(b["count"] > 0 for b in body["reliability_bins"])
    w = body["wilson_ci_95"]
    assert w["low"] <= body["accuracy"] <= w["high"] and w["n"] == 40
    assert body["release_gate_status"] in ("PASS", "BLOCK")


@pytest.mark.parametrize("profile", PROFILES)
def test_outages_list(fresh, profile):
    body = fresh.get("/api/outages", params={"profile": profile}).json()
    assert body["profile"] == profile and len(body["outages"]) == 2
    for o in body["outages"]:
        assert o["status"] == "draft_pending_approval" and o["external_send_blocked"] is True
        assert o["approved_by"] is None and o["receipt_hash"] is None
        assert o["workaround_steps"] and "DRAFT" in o["draft_brief"]


def test_unknown_profile_404(client):
    for path in ("/api/providers/matrix", "/api/traces", "/api/calibration", "/api/outages"):
        assert client.get(path, params={"profile": "nope"}).status_code == 404
    assert client.post("/api/gateway/simulate", json={"profile": "nope", "scenario": "upstream_429_burst"}).status_code == 404


def test_bad_inputs_422(client):
    assert client.get("/api/traces", params={"limit": 0}).status_code == 422
    assert client.post("/api/gateway/simulate", json={"scenario": "meteor_strike"}).status_code == 422
    assert client.post("/api/gateway/simulate", json={"scenario": "upstream_429_burst",
                                                       "target_provider": "provider-zeta"}).status_code == 422
    assert client.post("/api/gateway/simulate", json={"scenario": "upstream_429_burst",
                                                       "max_cost_per_1m_usd": -1}).status_code == 422
    assert client.post("/api/repro/export", json={}).status_code == 422
    assert client.post("/api/outage/approve", json={"outage_id": "inc-or-1"}).status_code == 422


def test_unknown_api_route_is_json_404(client):
    r = client.get("/api/does-not-exist")
    assert r.status_code == 404 and "detail" in r.json()


def test_cors_headers(client):
    r = client.options("/api/health", headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"})
    assert r.status_code == 200
    assert r.headers.get("access-control-allow-origin") in ("*", "http://localhost:5173")


def test_spa_fallback_serves_built_frontend(client, tmp_path, monkeypatch):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>GatewayPulse</title>")
    (tmp_path / "assets" / "app.js").write_text("console.log('ok')")
    monkeypatch.setenv("GATEWAYPULSE_FRONTEND_DIST", str(tmp_path))
    assert "GatewayPulse" in client.get("/").text
    assert "GatewayPulse" in client.get("/calibration/lab?profile=deepgram-realtime-voice").text
    assert client.get("/assets/app.js").text == "console.log('ok')"
    assert client.get("/api/not-a-route").status_code == 404
    assert client.get("/api/health").json()["status"] == "ok"
