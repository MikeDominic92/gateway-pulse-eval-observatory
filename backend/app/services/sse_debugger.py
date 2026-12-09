"""Frame-by-frame SSE inspection and deterministic 3-way fault isolation.

Verdicts: ``client`` | ``gateway`` | ``upstream_provider``. The decision ladder
is ordered from the most to the least specific evidence; every verdict carries a
3-layer evidence list (client, gateway, upstream_provider) and a recommended action.
"""
from __future__ import annotations

import json
from typing import Any

DEFAULT_GATEWAY_SLO_MS = 50.0
DEFAULT_TTFT_SLA_MS = 800.0
DEFAULT_LATENCY_SLO_MS = 2500.0
DEFAULT_RETRY_CAP = 2
CLIENT_STATUSES = {400, 413, 415, 422}

RECOMMENDED_ACTIONS = {
    "UPSTREAM_429_RATE_LIMIT": "Pin traffic to {fallback} and hold {provider} in half-open circuit state for 60s; honor Retry-After with jittered backoff.",
    "UPSTREAM_SSE_PREMATURE_EOF": "Resume the stream on {fallback}, mark responses missing [DONE] as incomplete, and escalate the scrubbed repro to {provider}.",
    "UPSTREAM_MALFORMED_JSON_DELTA": "Replay on {fallback} with strict delta validation and open a provider ticket for {provider} with the malformed frame excerpt.",
    "UPSTREAM_TTFT_SPIKE": "Shift latency-sensitive sessions to {fallback} and lower the TTFT breaker for {provider} until edge latency recovers.",
    "UPSTREAM_LATENCY_DRIFT": "Shadow-failover 50% of traffic to {fallback} and alert on p95 drift rather than error rate alone.",
    "UPSTREAM_TIMEOUT_504": "Fail over to {fallback}; {provider} exceeded its upstream deadline while the gateway hop stayed within SLO.",
    "UPSTREAM_502_BAD_GATEWAY": "Fail over to {fallback} and attach the upstream 5xx headers to the {provider} escalation.",
    "UPSTREAM_5XX_ERROR": "Fail over to {fallback} and open the {provider} circuit until health probes pass.",
    "UPSTREAM_REJECTED_VALID_PAYLOAD": "Payload validated and succeeded on the comparison provider; escalate the 4xx regression to {provider}.",
    "GATEWAY_TIMEOUT_504": "Raise the gateway hop read timeout or route via an alternate hop; upstream completed but the hop timed out.",
    "GATEWAY_KEEPALIVE_DROP": "Emit SSE keepalive comments every 5s and raise the gateway idle timeout above 45s.",
    "GATEWAY_RETRY_STORM_COST_GUARD": "Enforce the retry cap, throttle {provider}, and reroute to provider-gamma under the cost ceiling.",
    "GATEWAY_ROUTING_OVERHEAD": "Profile gateway middleware; routing overhead exceeds the 50ms SLO while upstream is healthy.",
    "GATEWAY_RATE_LIMIT_429": "Raise the tenant's gateway quota or spread requests; the 429 was emitted by the gateway, not the provider.",
    "GATEWAY_BAD_GATEWAY_502": "Check gateway-to-upstream connectivity (DNS/TLS pool); no upstream status was received.",
    "GATEWAY_INTERNAL_5XX": "Inspect gateway logs for the hop; no upstream status was received.",
    "CLIENT_SCHEMA_400": "Fix the client request: validate tool-call arguments as strict JSON before sending. Do not fail over.",
    "CLIENT_AUDIO_PAYLOAD_400": "Fix the client audio payload: declared encoding/sample rate must match the container. Do not fail over.",
    "CLIENT_PAYLOAD_422": "Fix the client payload schema (missing/invalid fields). Do not fail over.",
    "CLIENT_AUTH_4XX": "Rotate or correct the client credential; the request was rejected before routing.",
    "NO_FAULT_DETECTED": "No action required; keep current routing.",
}

BASE_CONFIDENCE = {
    "client": 0.95, "gateway": 0.93, "upstream_provider": 0.94,
}


def _lower(headers: dict[str, Any] | None) -> dict[str, str]:
    return {str(k).lower(): str(v) for k, v in (headers or {}).items()}


def _is_valid_json(text: str) -> bool:
    try:
        json.loads(text)
        return True
    except (ValueError, TypeError):
        return False


def sse_metrics(frames: list[dict[str, Any]] | None, fallback_ttft: float | None = None) -> dict[str, Any]:
    frames = sorted(frames or [], key=lambda f: f.get("seq", 0))
    data = [f for f in frames if f.get("event_type", "data") in ("data", "done")]
    content = [f for f in data if str(f.get("payload_excerpt", "")).strip() != "[DONE]"]
    malformed = sum(
        1 for f in content
        if f.get("anomaly") == "malformed_json" or not _is_valid_json(str(f.get("payload_excerpt", "")))
    )
    has_done = any(str(f.get("payload_excerpt", "")).strip() == "[DONE]" for f in frames)
    has_error = any(f.get("event_type") == "error" for f in frames)
    premature = bool(frames) and not has_done and not has_error
    keepalive_drop = any(f.get("anomaly") == "keepalive_drop" for f in frames)
    ttft = float(content[0]["offset_ms"]) if content else fallback_ttft
    gaps = [float(f.get("inter_token_ms", 0.0)) for f in frames[1:]]
    return {
        "frame_count": len(frames),
        "ttft_ms": None if ttft is None else round(float(ttft), 1),
        "avg_inter_token_ms": round(sum(gaps) / len(gaps), 1) if gaps else 0.0,
        "max_inter_token_ms": round(max(gaps), 1) if gaps else 0.0,
        "premature_eof": premature,
        "malformed_json_frames": malformed,
        "keepalive_drop": keepalive_drop,
        "done_sentinel": has_done,
    }


def isolate(diag: dict[str, Any]) -> dict[str, Any]:
    """Deterministic 3-way verdict from a raw diagnostic payload."""
    status = int(diag.get("http_status") or 200)
    h = _lower(diag.get("headers"))
    provider = diag.get("provider_id") or h.get("x-route-provider") or "the suspect provider"
    fallback = diag.get("fallback_provider_id") or (
        "provider-alpha" if provider != "provider-alpha" else "provider-beta")
    cmp_status = diag.get("comparison_provider_status")
    payload_valid = diag.get("client_payload_valid", True)
    gw = float(diag.get("gateway_overhead_ms") if diag.get("gateway_overhead_ms") is not None else 10.0)
    up = diag.get("upstream_latency_ms")
    up = None if up is None else float(up)
    gw_slo = float(diag.get("gateway_slo_ms") or DEFAULT_GATEWAY_SLO_MS)
    ttft_sla = float(diag.get("sla_ttft_ms") or DEFAULT_TTFT_SLA_MS)
    lat_slo = float(diag.get("latency_slo_ms") or DEFAULT_LATENCY_SLO_MS)
    retry_cap = int(diag.get("retry_cap") if diag.get("retry_cap") is not None else DEFAULT_RETRY_CAP)
    retries = int(diag.get("retry_count") or 0)
    obs_cost = diag.get("observed_cost_per_1m")
    ceiling = diag.get("ceiling_cost_per_1m")
    m = sse_metrics(diag.get("sse_frames"), diag.get("ttft_ms"))
    ttft = m["ttft_ms"]
    up_status = h.get("x-upstream-status")
    retry_after = h.get("retry-after")

    layer, code, why = "upstream_provider", "NO_FAULT_DETECTED", "No fault signals detected across client, gateway, and upstream layers."
    if status in CLIENT_STATUSES or payload_valid is False:
        if payload_valid is not False and cmp_status == 200 and up_status == str(status):
            layer, code = "upstream_provider", "UPSTREAM_REJECTED_VALID_PAYLOAD"
            why = f"{provider} rejected a schema-valid payload with HTTP {status} while the comparison provider returned 200."
        else:
            layer = "client"
            if status == 422:
                code = "CLIENT_PAYLOAD_422"
            elif h.get("content-type", "").startswith("audio/") or "x-audio-detected-encoding" in h:
                code = "CLIENT_AUDIO_PAYLOAD_400"
            else:
                code = "CLIENT_SCHEMA_400"
            detail = h.get("x-gateway-validation", "strict schema validation failed")
            why = f"Client payload failed validation (HTTP {status if status >= 400 else 400}): {detail}."
    elif status == 429:
        if h.get("x-ratelimit-scope") == "gateway":
            layer, code = "gateway", "GATEWAY_RATE_LIMIT_429"
            why = "HTTP 429 carried x-ratelimit-scope=gateway: the tenant quota at the gateway was exhausted."
        else:
            layer, code = "upstream_provider", "UPSTREAM_429_RATE_LIMIT"
            why = f"Upstream {provider} returned HTTP 429" + (f" with Retry-After={retry_after}s" if retry_after else "")
            why += f" while {fallback} succeeded (HTTP 200) on identical payload." if cmp_status == 200 else "."
    elif status == 504:
        if up_status in ("504", "timeout") and gw <= gw_slo:
            layer, code = "upstream_provider", "UPSTREAM_TIMEOUT_504"
            why = f"{provider} timed out (x-upstream-status={up_status}) while gateway overhead stayed {gw:.1f}ms."
        else:
            layer, code = "gateway", "GATEWAY_TIMEOUT_504"
            why = (f"Gateway hop {h.get('x-gateway-hop', 'unknown')} returned 504 after {gw:.1f}ms of gateway time"
                   + (f"; upstream reported {up_status}." if up_status else "."))
    elif status >= 500:
        if up_status and up_status.startswith("5"):
            layer = "upstream_provider"
            code = "UPSTREAM_502_BAD_GATEWAY" if status == 502 else "UPSTREAM_5XX_ERROR"
            why = f"{provider} returned upstream status {up_status}; gateway relayed HTTP {status}."
        else:
            layer = "gateway"
            code = "GATEWAY_BAD_GATEWAY_502" if status == 502 else "GATEWAY_INTERNAL_5XX"
            why = f"Gateway emitted HTTP {status} with no upstream status header: the request never reached {provider}."
    elif status >= 400:
        layer, code = "client", "CLIENT_AUTH_4XX"
        why = f"HTTP {status} rejected the client request before routing."
    else:
        eof = m["premature_eof"] or h.get("x-stream-termination") == "eof_without_done"
        if m["malformed_json_frames"] > 0 or h.get("x-stream-anomaly") == "malformed_json_delta":
            layer, code = "upstream_provider", "UPSTREAM_MALFORMED_JSON_DELTA"
            why = f"{max(1, m['malformed_json_frames'])} SSE delta frame(s) from {provider} were not valid JSON."
        elif eof and (m["keepalive_drop"] or h.get("x-gateway-close-reason") in ("idle_timeout", "keepalive_timeout")):
            layer, code = "gateway", "GATEWAY_KEEPALIVE_DROP"
            why = (f"Gateway closed the stream on idle timeout after a {m['max_inter_token_ms']:.0f}ms gap "
                   "without keepalive frames; upstream was still connected.")
        elif eof:
            layer, code = "upstream_provider", "UPSTREAM_SSE_PREMATURE_EOF"
            why = f"{provider} closed the SSE stream mid-response without a [DONE] sentinel."
        elif retries > retry_cap or (obs_cost is not None and ceiling is not None and float(obs_cost) > float(ceiling)):
            layer, code = "gateway", "GATEWAY_RETRY_STORM_COST_GUARD"
            why = f"Gateway retry loop executed {retries} retries (cap {retry_cap})"
            if obs_cost is not None and ceiling is not None:
                why += f"; observed ${float(obs_cost):.2f}/1M vs ceiling ${float(ceiling):.2f}/1M"
            why += "."
        elif gw > gw_slo:
            layer, code = "gateway", "GATEWAY_ROUTING_OVERHEAD"
            why = f"Gateway routing overhead {gw:.1f}ms exceeded the {gw_slo:.0f}ms SLO while upstream was healthy."
        elif ttft is not None and ttft > ttft_sla:
            layer, code = "upstream_provider", "UPSTREAM_TTFT_SPIKE"
            why = f"TTFT {ttft:.0f}ms on {provider} exceeded the {ttft_sla:.0f}ms SLA with gateway overhead {gw:.1f}ms."
        elif up is not None and up > lat_slo:
            layer, code = "upstream_provider", "UPSTREAM_LATENCY_DRIFT"
            why = f"Upstream latency {up:.0f}ms on {provider} drifted above the {lat_slo:.0f}ms p95 SLO without errors."

    healthy = code == "NO_FAULT_DETECTED"
    conf = 0.5 if healthy else BASE_CONFIDENCE[layer]
    if not healthy:
        if cmp_status == 200 and layer == "upstream_provider":
            conf += 0.03
        if code in ("UPSTREAM_429_RATE_LIMIT",) and retry_after:
            conf += 0.01
        if layer == "client" and payload_valid is False:
            conf += 0.03
        if layer == "gateway" and (h.get("x-gateway-close-reason") or h.get("x-cost-guard") or gw > gw_slo):
            conf += 0.03
        if m["frame_count"] > 0:
            conf += 0.01
    conf = round(min(conf, 0.99), 2)

    evidence = _evidence(layer, healthy, status, h, payload_valid, gw, gw_slo, up, provider, why, retries, retry_cap)
    action = RECOMMENDED_ACTIONS[code].format(provider=provider, fallback=fallback)
    return {
        "trace_id": diag.get("trace_id"),
        "verdict": layer,
        "confidence": conf,
        "fault_code": code,
        "summary": why,
        "evidence": evidence,
        "sse_metrics": m,
        "recommended_action": action,
        "healthy": healthy,
    }


def _evidence(layer, healthy, status, h, payload_valid, gw, gw_slo, up, provider, why, retries, retry_cap):
    client_detail = ("Client payload passed strict JSON schema validation." if payload_valid is not False
                     else f"Client payload rejected: {h.get('x-gateway-validation', 'schema validation failed')}.")
    gw_detail = (f"Gateway routing overhead {gw:.1f}ms within {gw_slo:.0f}ms SLO; retries {retries}/{retry_cap}."
                 if gw <= gw_slo and retries <= retry_cap else
                 f"Gateway overhead {gw:.1f}ms (SLO {gw_slo:.0f}ms), retries {retries}/{retry_cap}, hop {h.get('x-gateway-hop', 'n/a')}.")
    up_bits = [f"x-upstream-status={h['x-upstream-status']}"] if "x-upstream-status" in h else ["no upstream status received"]
    if up is not None:
        up_bits.append(f"upstream latency {up:.1f}ms")
    up_detail = f"{provider}: " + ", ".join(up_bits) + "."
    details = {"client": client_detail, "gateway": gw_detail, "upstream_provider": up_detail}
    out = []
    for name in ("client", "gateway", "upstream_provider"):
        is_fault = (name == layer) and not healthy
        out.append({
            "layer": name,
            "status": "fault" if is_fault else "cleared",
            "detail": (why + " " + details[name]).strip() if is_fault else details[name],
        })
    return out
