"""3-way fault isolation across client / gateway / upstream_provider."""
from __future__ import annotations

import pytest
from conftest import PROFILES

from app.db import connect
from app.profiles import get_profile
from app.services import gateway_router
from app.services.sse_debugger import isolate, sse_metrics


@pytest.mark.parametrize("profile", PROFILES)
def test_isolator_matches_all_seeded_labels(fresh, db_url, profile):
    prof = get_profile(profile)
    with connect(db_url) as db:
        ids = [r["trace_id"] for r in db.query("SELECT trace_id FROM request_traces WHERE profile = ?", (profile,))]
        layers = set()
        for tid in ids:
            t = gateway_router.get_trace(db, tid)
            v = gateway_router.isolate_trace(db, prof, t)
            assert v["verdict"] == (t["fault_layer"] or "upstream_provider"), tid
            assert v["fault_code"] == (t["fault_code"] or "NO_FAULT_DETECTED"), tid
            layers.add(v["verdict"])
    assert layers == {"client", "gateway", "upstream_provider"}


CASES = [
    ({"http_status": 400, "client_payload_valid": False}, "client", "CLIENT_SCHEMA_400"),
    ({"http_status": 422, "client_payload_valid": False}, "client", "CLIENT_PAYLOAD_422"),
    ({"http_status": 400, "client_payload_valid": False, "headers": {"Content-Type": "audio/wav"}}, "client",
     "CLIENT_AUDIO_PAYLOAD_400"),
    ({"http_status": 504, "headers": {"x-upstream-status": "200"}, "gateway_overhead_ms": 29000}, "gateway",
     "GATEWAY_TIMEOUT_504"),
    ({"http_status": 502, "headers": {}}, "gateway", "GATEWAY_BAD_GATEWAY_502"),
    ({"http_status": 200, "gateway_overhead_ms": 120, "headers": {}}, "gateway", "GATEWAY_ROUTING_OVERHEAD"),
    ({"http_status": 429, "headers": {"retry-after": "4"}}, "upstream_provider", "UPSTREAM_429_RATE_LIMIT"),
    ({"http_status": 502, "headers": {"x-upstream-status": "502"}}, "upstream_provider", "UPSTREAM_502_BAD_GATEWAY"),
    ({"http_status": 504, "headers": {"x-upstream-status": "504"}, "gateway_overhead_ms": 10}, "upstream_provider",
     "UPSTREAM_TIMEOUT_504"),
    ({"http_status": 400, "client_payload_valid": True, "comparison_provider_status": 200,
      "headers": {"x-upstream-status": "400"}}, "upstream_provider", "UPSTREAM_REJECTED_VALID_PAYLOAD"),
]


@pytest.mark.parametrize("payload,verdict,code", CASES)
def test_raw_payload_verdicts(payload, verdict, code):
    out = isolate(payload)
    assert (out["verdict"], out["fault_code"]) == (verdict, code)
    faults = [e for e in out["evidence"] if e["status"] == "fault"]
    assert len(faults) == 1 and faults[0]["layer"] == verdict
    assert out["recommended_action"]


def _frames(payloads, gaps):
    out, off = [], 0.0
    for i, (p, g) in enumerate(zip(payloads, gaps)):
        off += g
        out.append({"seq": i + 1, "offset_ms": off, "inter_token_ms": g,
                    "event_type": "done" if p == "[DONE]" else "data", "status": "ok", "payload_excerpt": p,
                    "anomaly": None})
    return out


def test_sse_metrics_exact():
    fr = _frames(['{"delta":{"content":"a"}}', '{"delta":{"content":"b"}}', '{"delta":{"content":"c"}}', "[DONE]"],
                 [118.0, 30.0, 40.0, 20.0])
    m = sse_metrics(fr)
    assert m["frame_count"] == 4 and m["ttft_ms"] == 118.0
    assert m["avg_inter_token_ms"] == 30.0 and m["max_inter_token_ms"] == 40.0
    assert m["premature_eof"] is False and m["malformed_json_frames"] == 0


def test_premature_eof_and_malformed_detection():
    eof = _frames(['{"delta":{"content":"a"}}', '{"delta":{"content":"b"}}'], [100.0, 30.0])
    assert isolate({"http_status": 200, "sse_frames": eof})["fault_code"] == "UPSTREAM_SSE_PREMATURE_EOF"
    bad = _frames(['{"delta":{"content":"a"}}', '{"delta":{"con', "[DONE]"], [100.0, 30.0, 10.0])
    out = isolate({"http_status": 200, "sse_frames": bad})
    assert out["fault_code"] == "UPSTREAM_MALFORMED_JSON_DELTA" and out["sse_metrics"]["malformed_json_frames"] == 1


def test_healthy_trace_clears_all_layers():
    ok = _frames(['{"delta":{"content":"a"}}', "[DONE]"], [100.0, 30.0])
    out = isolate({"http_status": 200, "sse_frames": ok, "gateway_overhead_ms": 10})
    assert out["fault_code"] == "NO_FAULT_DETECTED" and out["healthy"] is True
    assert all(e["status"] == "cleared" for e in out["evidence"])
