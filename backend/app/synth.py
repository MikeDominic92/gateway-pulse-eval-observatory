"""Deterministic synthetic trace + SSE frame builders shared by the seeder and simulator.

Every value is derived from an explicit ``random.Random`` instance so output is
byte-for-byte reproducible for a given seed. Zero PII: request ids, hops and
payloads are synthetic.
"""
from __future__ import annotations

import json
import random
from datetime import datetime, timedelta, timezone
from typing import Any

from .profiles import provider_config

BASE_TIME = datetime(2026, 12, 7, 14, 0, 0, tzinfo=timezone.utc)

FAULT_LAYERS: dict[str, str] = {
    "UPSTREAM_429_RATE_LIMIT": "upstream_provider",
    "UPSTREAM_SSE_PREMATURE_EOF": "upstream_provider",
    "UPSTREAM_MALFORMED_JSON_DELTA": "upstream_provider",
    "UPSTREAM_TTFT_SPIKE": "upstream_provider",
    "UPSTREAM_LATENCY_DRIFT": "upstream_provider",
    "CLIENT_SCHEMA_400": "client",
    "CLIENT_AUDIO_PAYLOAD_400": "client",
    "CLIENT_PAYLOAD_422": "client",
    "GATEWAY_TIMEOUT_504": "gateway",
    "GATEWAY_KEEPALIVE_DROP": "gateway",
    "GATEWAY_RETRY_STORM_COST_GUARD": "gateway",
}

DELTA_WORDS = ["Checking", " provider", " health", " and", " routing", " the", " request", " now", "."]


def iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def ts(offset_seconds: float) -> str:
    return iso(BASE_TIME + timedelta(seconds=offset_seconds))


def now_iso() -> str:
    return iso(datetime.now(timezone.utc))


def r1(x: float) -> float:
    return round(float(x), 1)


def _lognormal_ms(rng: random.Random, median: float, sigma: float = 0.35) -> float:
    return median * rng.lognormvariate(0.0, sigma)


def build_trace(
    profile: dict[str, Any],
    *,
    trace_id: str,
    seq_no: int,
    provider_id: str,
    fault_code: str | None,
    rng: random.Random,
    created_at: str,
    retry_cap: int = 2,
    is_simulated: bool = False,
) -> dict[str, Any]:
    """Return a request trace row (headers as dict) for the given fault class."""
    prov = provider_config(profile, provider_id)
    slos = profile["slos"]
    sla_ttft = float(profile["sla_ttft_ms"])
    p95_slo = float(slos["p95_ms"])
    gw_slo = float(slos["gateway_overhead_ms"])
    code = profile["code"]
    hop = f"gw-edge-0{1 + (seq_no % 3)}"

    gw = rng.uniform(5.0, 0.44 * gw_slo)
    ttft = min(_lognormal_ms(rng, prov["baseline_ttft_ms"], 0.25), 0.85 * sla_ttft)
    upstream = min(max(_lognormal_ms(rng, prov["baseline_p50_ms"] * 1.6, 0.45), ttft + 40.0), 0.9 * p95_slo)
    prompt = rng.randint(420, 2400)
    completion = rng.randint(90, 620)
    retries = 0
    status = 200
    payload_valid = True
    schema_ok = True
    comparison = 200
    headers: dict[str, str] = {
        "x-request-id": f"req-{trace_id[3:]}",
        "x-gateway-hop": hop,
        "content-type": "text/event-stream",
    }
    layer = FAULT_LAYERS.get(fault_code) if fault_code else None

    if fault_code == "UPSTREAM_429_RATE_LIMIT":
        status = 429
        retry_after = rng.randint(2, 8)
        headers.update({"retry-after": str(retry_after), "x-ratelimit-remaining": "0"})
        retries = min(retry_cap, rng.randint(1, 2))
        completion = 0
        ttft = None
        upstream = rng.uniform(40.0, 140.0) + 220.0 * retries
    elif fault_code == "UPSTREAM_SSE_PREMATURE_EOF":
        completion = rng.randint(40, 180)
        headers["x-stream-termination"] = "eof_without_done"
        upstream = rng.uniform(600.0, 1400.0)
    elif fault_code == "UPSTREAM_MALFORMED_JSON_DELTA":
        headers["x-stream-anomaly"] = "malformed_json_delta"
        schema_ok = False
    elif fault_code == "UPSTREAM_TTFT_SPIKE":
        ttft = rng.uniform(4.5, 8.0) * sla_ttft
        upstream = ttft + rng.uniform(300.0, 900.0)
    elif fault_code == "UPSTREAM_LATENCY_DRIFT":
        ttft = rng.uniform(0.45, 0.8) * sla_ttft
        upstream = rng.uniform(1.2, 1.7) * p95_slo
    elif fault_code in ("CLIENT_SCHEMA_400", "CLIENT_AUDIO_PAYLOAD_400", "CLIENT_PAYLOAD_422"):
        status = 422 if fault_code == "CLIENT_PAYLOAD_422" else 400
        payload_valid = False
        schema_ok = False
        completion = 0
        ttft = None
        upstream = 0.0
        gw = rng.uniform(3.0, 9.0)
        if fault_code == "CLIENT_AUDIO_PAYLOAD_400":
            headers.update({
                "content-type": "audio/wav",
                "x-audio-declared-encoding": "linear16",
                "x-audio-detected-encoding": "mulaw",
                "x-gateway-validation": "reject: declared sample_rate=16000 but container reports 8000",
            })
        elif fault_code == "CLIENT_PAYLOAD_422":
            headers["x-gateway-validation"] = "reject: messages[2].tool_call_id missing for role=tool"
        else:
            headers["x-gateway-validation"] = "reject: tool_calls[0].function.arguments is not valid JSON"
    elif fault_code == "GATEWAY_TIMEOUT_504":
        status = 504
        upstream = rng.uniform(900.0, 1800.0)
        gw = 30000.0 - upstream + rng.uniform(0.0, 40.0)
        headers.update({"x-gateway-timeout-ms": "30000", "x-gateway-close-reason": "hop_read_timeout"})
        completion = 0
        ttft = None
    elif fault_code == "GATEWAY_KEEPALIVE_DROP":
        completion = rng.randint(30, 120)
        headers.update({"x-stream-termination": "eof_without_done", "x-gateway-close-reason": "idle_timeout"})
        upstream = 15000.0 + rng.uniform(100.0, 900.0)
    elif fault_code == "GATEWAY_RETRY_STORM_COST_GUARD":
        retries = rng.randint(retry_cap + 2, retry_cap + 4)
        headers.update({"x-retry-attempts": str(retries), "x-cost-guard": "tripped"})
        upstream = upstream * (1 + retries) * 0.6

    upstream_status = None if fault_code in ("CLIENT_SCHEMA_400", "CLIENT_AUDIO_PAYLOAD_400", "CLIENT_PAYLOAD_422") else (
        200 if fault_code == "GATEWAY_TIMEOUT_504" else status)
    if upstream_status is not None:
        headers["x-upstream-status"] = str(upstream_status)
    headers["x-route-provider"] = provider_id

    total_tokens = prompt + completion
    billed_tokens = 0 if status in (400, 422, 429) else prompt * (1 + retries) + completion
    cost_usd = billed_tokens / 1_000_000 * prov["cost_per_1m_usd"]
    observed_cost = (prov["cost_per_1m_usd"] * billed_tokens / total_tokens) if billed_tokens else 0.0

    return {
        "trace_id": trace_id,
        "profile": profile["id"],
        "seq_no": seq_no,
        "provider_id": provider_id,
        "fallback_provider_id": None,
        "endpoint": profile["endpoint"],
        "model_alias": prov["model_alias"],
        "http_status": status,
        "ttft_ms": None if ttft is None else r1(ttft),
        "total_latency_ms": r1(gw + upstream),
        "gateway_overhead_ms": r1(gw),
        "upstream_latency_ms": r1(upstream),
        "prompt_tokens": prompt,
        "completion_tokens": completion,
        "cost_usd": round(cost_usd, 6),
        "observed_cost_per_1m": round(observed_cost, 4),
        "retry_count": retries,
        "failover_triggered": False,
        "fault_layer": layer,
        "fault_code": fault_code,
        "headers": headers,
        "client_payload_valid": payload_valid,
        "schema_adherence": schema_ok,
        "comparison_provider_status": comparison,
        "is_simulated": is_simulated,
        "created_at": created_at,
        "_code": code,
    }


def _delta(word: str) -> str:
    return json.dumps({"delta": {"content": word}}, separators=(",", ":"))


def build_frames(trace: dict[str, Any], rng: random.Random, n: int = 5) -> list[dict[str, Any]]:
    """Frame-level SSE log for a trace (n frames), shaped by the trace's fault class."""
    code = trace.get("fault_code")
    status = trace["http_status"]
    if status >= 400:
        body = {"error": {"code": status, "type": code or "http_error"}}
        if "retry-after" in trace["headers"]:
            body["error"]["retry_after"] = int(trace["headers"]["retry-after"])
        offset = trace["total_latency_ms"]
        return [{
            "seq": 1, "offset_ms": r1(offset), "inter_token_ms": r1(offset), "event_type": "error",
            "status": "error", "payload_excerpt": json.dumps(body, separators=(",", ":")),
            "anomaly": f"http_{status}",
        }]

    ttft = float(trace["ttft_ms"] or 100.0)
    frames: list[dict[str, Any]] = []
    offset = ttft
    gaps = [ttft] + [rng.uniform(18.0, 52.0) for _ in range(n - 1)]
    for i in range(n):
        if i > 0:
            offset += gaps[i]
        frame = {
            "seq": i + 1, "offset_ms": r1(offset), "inter_token_ms": r1(gaps[i]), "event_type": "data",
            "status": "ok", "payload_excerpt": _delta(DELTA_WORDS[i % len(DELTA_WORDS)]), "anomaly": None,
        }
        frames.append(frame)

    last = frames[-1]
    if code == "UPSTREAM_SSE_PREMATURE_EOF":
        last.update({"status": "anomaly", "anomaly": "premature_eof"})
    elif code == "UPSTREAM_MALFORMED_JSON_DELTA":
        frames[2].update({"status": "anomaly", "anomaly": "malformed_json",
                          "payload_excerpt": '{"delta":{"content":" rout'})
        last.update({"event_type": "done", "payload_excerpt": "[DONE]"})
    elif code == "GATEWAY_KEEPALIVE_DROP":
        frames[2].update({"event_type": "keepalive", "payload_excerpt": ": keepalive"})
        gap = 15000.0 + rng.uniform(50.0, 400.0)
        prev = frames[-2]["offset_ms"]
        last.update({"offset_ms": r1(prev + gap), "inter_token_ms": r1(gap), "event_type": "close",
                     "status": "anomaly", "payload_excerpt": ": connection closed by gateway (idle_timeout)",
                     "anomaly": "keepalive_drop"})
    else:
        last.update({"event_type": "done", "payload_excerpt": "[DONE]"})
    return frames
