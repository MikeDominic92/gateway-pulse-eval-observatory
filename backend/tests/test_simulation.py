"""Live fault simulation, automatic failover and cost-guard enforcement."""
from __future__ import annotations

import pytest
from conftest import PROFILES

EXPECT = {
    "upstream_429_burst": ("upstream_provider", "provider-alpha", None),
    "mid_stream_sse_eof": ("upstream_provider", "provider-alpha", None),
    "client_schema_400": ("client", None, None),
    "gateway_timeout_504": ("gateway", None, None),
    "runaway_retry_cost_guard": ("gateway", "provider-gamma", "throttled_and_rerouted_to_provider_gamma"),
    "ttft_edge_spike": ("upstream_provider", "provider-alpha", None),
}


@pytest.mark.parametrize("profile", PROFILES)
@pytest.mark.parametrize("scenario", list(EXPECT))
def test_every_scenario_every_profile(fresh, profile, scenario):
    r = fresh.post("/api/gateway/simulate", json={"profile": profile, "scenario": scenario,
                                                  "target_provider": "provider-beta", "enforce_cost_guard": True})
    assert r.status_code == 200, r.text
    body = r.json()
    verdict, to, action = EXPECT[scenario]
    assert body["ok"] is True and body["simulation_id"].startswith("sim-")
    assert body["profile"] == profile and body["scenario"] == scenario
    assert body["isolation_verdict"]["verdict"] == verdict
    assert (body["failover_event"] or {}).get("to_provider") == to
    assert (body["cost_guard_alert"] or {}).get("action_taken") == action
    assert body["trace"]["trace_id"].startswith("tr-sim-")
    assert body["sse_frames"] == body["trace"]["sse_frames"] and body["sse_frames"]
    if body["failover_event"]:
        assert body["failover_event"]["policy_compliant"] is True
        assert body["trace"]["failover_triggered"] is True
    if verdict == "client":
        assert body["trace"]["retry_count"] == 0 and body["failover_event"] is None


def test_simulation_updates_matrix_live(fresh):
    before = fresh.get("/api/providers/matrix").json()
    fresh.post("/api/gateway/simulate", json={"scenario": "runaway_retry_cost_guard"})
    after = fresh.get("/api/providers/matrix").json()
    assert after["summary"]["total_requests"] == before["summary"]["total_requests"] + 1
    assert len(after["failover_events"]) == len(before["failover_events"]) + 1
    assert len(after["cost_guard_alerts"]) == len(before["cost_guard_alerts"]) + 1
    assert after["failover_events"][0]["to_provider"] == "provider-gamma"
    traces = fresh.get("/api/traces", params={"limit": 1}).json()["traces"]
    assert traces[0]["trace_id"].startswith("tr-sim-")


def test_simulation_is_deterministic(fresh):
    a = fresh.post("/api/gateway/simulate", json={"scenario": "ttft_edge_spike"}).json()
    fresh.post("/api/demo/reset")
    b = fresh.post("/api/gateway/simulate", json={"scenario": "ttft_edge_spike"}).json()
    assert a["simulation_id"] == b["simulation_id"]
    for k in ("ttft_ms", "total_latency_ms", "http_status", "headers_summary"):
        assert a["trace"][k] == b["trace"][k]


def test_retry_cap_enforced_when_guard_on(fresh):
    body = fresh.post("/api/gateway/simulate", json={"profile": "talkdesk-agent-eval-gate",
                                                     "scenario": "runaway_retry_cost_guard"}).json()
    alert = body["cost_guard_alert"]
    assert body["trace"]["retry_count"] <= 2
    assert alert["observed_cost_per_1m"] > alert["ceiling_cost_per_1m"] == 7.5
    assert alert["severity"] in ("warn", "critical")


def test_guard_disabled_alert_only_and_breach_status(fresh):
    body = fresh.post("/api/gateway/simulate", json={"scenario": "runaway_retry_cost_guard",
                                                     "enforce_cost_guard": False}).json()
    assert body["failover_event"] is None
    assert body["cost_guard_alert"]["action_taken"] == "alert_only_guard_disabled"
    assert body["trace"]["retry_count"] > 2
    m = fresh.get("/api/providers/matrix").json()
    assert m["summary"]["cost_guard_status"] == "breached"


def test_budget_ceiling_reroutes_to_gamma(fresh):
    body = fresh.post("/api/gateway/simulate", json={"scenario": "ttft_edge_spike", "target_provider": "provider-beta",
                                                     "max_cost_per_1m_usd": 5.0}).json()
    assert body["failover_event"]["to_provider"] == "provider-gamma"
    assert body["cost_guard_alert"]["ceiling_cost_per_1m"] == 5.0


def test_budget_ceiling_blocks_when_gamma_too_expensive(fresh):
    body = fresh.post("/api/gateway/simulate", json={"scenario": "ttft_edge_spike", "target_provider": "provider-beta",
                                                     "max_cost_per_1m_usd": 1.0}).json()
    assert body["failover_event"] is None
    assert body["cost_guard_alert"]["action_taken"] == "blocked_request_budget_ceiling"


def test_alpha_target_fails_over_to_beta(fresh):
    body = fresh.post("/api/gateway/simulate", json={"scenario": "upstream_429_burst",
                                                     "target_provider": "provider-alpha"}).json()
    assert body["failover_event"]["from_provider"] == "provider-alpha"
    assert body["failover_event"]["to_provider"] == "provider-beta"


def test_deepgram_client_fault_is_audio_payload(fresh):
    body = fresh.post("/api/gateway/simulate", json={"profile": "deepgram-realtime-voice",
                                                     "scenario": "client_schema_400"}).json()
    assert body["isolation_verdict"]["fault_code"] == "CLIENT_AUDIO_PAYLOAD_400"
