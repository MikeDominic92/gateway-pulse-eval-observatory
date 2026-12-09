#!/usr/bin/env python3
"""Regenerates evals/golden.jsonl (50 labeled cases).

Labels for isolation/diagnostic/policy cases are hand-authored expectations.
Ground truth for the 10 math cases is computed here *independently* of the
backend services: Brier terms with exact ``fractions.Fraction`` arithmetic and
Wilson bounds with the closed-form quadratic-root expression
(2k + z^2 +/- z*sqrt(z^2 + 4k(n-k)/n)) / (2(n + z^2)).
"""
from __future__ import annotations

import json
import math
from fractions import Fraction
from pathlib import Path

Z = 1.959963984540054
OUT = Path(__file__).resolve().parent / "golden.jsonl"


def frames(ttft, gaps, payloads, anomalies=None, event_types=None):
    out, offset = [], 0.0
    anomalies = anomalies or {}
    event_types = event_types or {}
    for i, payload in enumerate(payloads):
        gap = ttft if i == 0 else gaps[i - 1]
        offset += gap
        out.append({"seq": i + 1, "offset_ms": round(offset, 1), "inter_token_ms": gap,
                    "event_type": event_types.get(i, "done" if payload == "[DONE]" else "data"),
                    "status": "anomaly" if i in anomalies else "ok", "payload_excerpt": payload,
                    "anomaly": anomalies.get(i)})
    return out


D = lambda w: json.dumps({"delta": {"content": w}}, separators=(",", ":"))  # noqa: E731


def iso(cid, name, payload, verdict, code, extra=None):
    exp = {"verdict": verdict, "fault_code": code}
    exp.update(extra or {})
    return {"id": cid, "category": "fault_isolation" if cid.startswith("fi") else "header_diagnostics",
            "type": "isolate", "name": name, "input": payload, "expected": exp}


def bss_truth(probs, outcomes):
    p = [Fraction(str(x)) for x in probs]
    y = [Fraction(v) for v in outcomes]
    n = len(p)
    bs = sum((a - b) ** 2 for a, b in zip(p, y)) / n
    ybar = sum(y) / n
    ref = sum((ybar - b) ** 2 for b in y) / n
    return {"brier_score": float(bs), "brier_reference": float(ref), "brier_skill_score": float(1 - bs / ref)}


def wilson_truth(k, n):
    disc = Z * math.sqrt(Z * Z + 4.0 * k * (n - k) / n)
    lo = (2 * k + Z * Z - disc) / (2 * (n + Z * Z))
    hi = (2 * k + Z * Z + disc) / (2 * (n + Z * Z))
    return {"low": max(0.0, lo), "high": min(1.0, hi)}


def build():
    cases = []
    # ---------------- 15 x 3-way fault isolation (5 client / 5 gateway / 5 upstream)
    cases += [
        iso("fi-01", "Tool-call arguments not valid JSON", {"http_status": 400, "client_payload_valid": False,
            "headers": {"x-gateway-validation": "reject: tool_calls[0].function.arguments is not valid JSON"},
            "gateway_overhead_ms": 6.0, "provider_id": "provider-beta", "comparison_provider_status": 400},
            "client", "CLIENT_SCHEMA_400"),
        iso("fi-02", "Missing tool_call_id (422)", {"http_status": 422, "client_payload_valid": False, "headers": {},
            "gateway_overhead_ms": 5.0, "provider_id": "provider-alpha"}, "client", "CLIENT_PAYLOAD_422"),
        iso("fi-03", "Audio encoding mismatch (400)", {"http_status": 400, "client_payload_valid": False,
            "headers": {"Content-Type": "audio/wav", "X-Audio-Detected-Encoding": "mulaw"},
            "gateway_overhead_ms": 4.0, "provider_id": "provider-alpha"}, "client", "CLIENT_AUDIO_PAYLOAD_400"),
        iso("fi-04", "Expired client credential (401)", {"http_status": 401, "headers": {},
            "gateway_overhead_ms": 3.0, "provider_id": "provider-alpha"}, "client", "CLIENT_AUTH_4XX"),
        iso("fi-05", "Oversized payload (413)", {"http_status": 413, "client_payload_valid": False, "headers": {},
            "gateway_overhead_ms": 3.0, "provider_id": "provider-gamma"}, "client", "CLIENT_SCHEMA_400"),
        iso("fi-06", "Gateway hop read timeout (504, upstream 200)", {"http_status": 504,
            "headers": {"x-upstream-status": "200", "x-gateway-hop": "gw-edge-02", "x-gateway-timeout-ms": "30000"},
            "gateway_overhead_ms": 28800.0, "upstream_latency_ms": 1200.0, "provider_id": "provider-gamma"},
            "gateway", "GATEWAY_TIMEOUT_504"),
        iso("fi-07", "Gateway 502 with no upstream status", {"http_status": 502, "headers": {"x-gateway-hop": "gw-edge-01"},
            "gateway_overhead_ms": 22.0, "provider_id": "provider-beta"}, "gateway", "GATEWAY_BAD_GATEWAY_502"),
        iso("fi-08", "Gateway-scoped tenant quota 429", {"http_status": 429,
            "headers": {"x-ratelimit-scope": "gateway", "retry-after": "1"}, "gateway_overhead_ms": 4.0,
            "provider_id": "provider-alpha"}, "gateway", "GATEWAY_RATE_LIMIT_429"),
        iso("fi-09", "Gateway routing overhead 180ms", {"http_status": 200, "headers": {"x-upstream-status": "200"},
            "gateway_overhead_ms": 180.0, "upstream_latency_ms": 240.0, "ttft_ms": 120.0, "provider_id": "provider-alpha"},
            "gateway", "GATEWAY_ROUTING_OVERHEAD"),
        iso("fi-10", "Runaway retry loop (5 retries, cap 2)", {"http_status": 200,
            "headers": {"x-upstream-status": "200", "x-retry-attempts": "5"}, "retry_count": 5, "retry_cap": 2,
            "gateway_overhead_ms": 12.0, "upstream_latency_ms": 900.0, "ttft_ms": 210.0, "provider_id": "provider-beta"},
            "gateway", "GATEWAY_RETRY_STORM_COST_GUARD"),
        iso("fi-11", "Upstream 429 burst with Retry-After", {"http_status": 429,
            "headers": {"retry-after": "4", "x-upstream-status": "429"}, "gateway_overhead_ms": 14.0,
            "upstream_latency_ms": 1420.0, "provider_id": "provider-beta", "comparison_provider_status": 200},
            "upstream_provider", "UPSTREAM_429_RATE_LIMIT"),
        iso("fi-12", "Upstream 503 relayed as 502", {"http_status": 502, "headers": {"x-upstream-status": "503"},
            "gateway_overhead_ms": 9.0, "provider_id": "provider-beta", "comparison_provider_status": 200},
            "upstream_provider", "UPSTREAM_502_BAD_GATEWAY"),
        iso("fi-13", "Upstream deadline exceeded (504)", {"http_status": 504, "headers": {"x-upstream-status": "504"},
            "gateway_overhead_ms": 12.0, "upstream_latency_ms": 30000.0, "provider_id": "provider-beta"},
            "upstream_provider", "UPSTREAM_TIMEOUT_504"),
        iso("fi-14", "Provider rejects schema-valid payload", {"http_status": 400, "client_payload_valid": True,
            "headers": {"x-upstream-status": "400"}, "gateway_overhead_ms": 8.0, "provider_id": "provider-beta",
            "comparison_provider_status": 200}, "upstream_provider", "UPSTREAM_REJECTED_VALID_PAYLOAD"),
        iso("fi-15", "Edge TTFT spike 2400ms vs 420ms SLA", {"http_status": 200, "headers": {"x-upstream-status": "200"},
            "gateway_overhead_ms": 11.0, "upstream_latency_ms": 2900.0, "ttft_ms": 2400.0, "sla_ttft_ms": 420,
            "provider_id": "provider-beta", "comparison_provider_status": 200}, "upstream_provider", "UPSTREAM_TTFT_SPIKE"),
    ]
    # ---------------- 15 x SSE / 429 / 502 / 504 header & frame diagnostics (10 isolate + 5 repro scrub)
    words = ["Checking", " provider", " health", " now", "."]
    cases += [
        iso("hd-01", "Mid-stream EOF without [DONE]", {"http_status": 200, "headers": {"x-upstream-status": "200"},
            "sse_frames": frames(118.0, [34.0, 40.0, 29.0, 48.0], [D(w) for w in words]),
            "gateway_overhead_ms": 12.0, "provider_id": "provider-beta", "comparison_provider_status": 200},
            "upstream_provider", "UPSTREAM_SSE_PREMATURE_EOF",
            {"sse_metrics": {"frame_count": 5, "premature_eof": True, "ttft_ms": 118.0, "max_inter_token_ms": 48.0}}),
        iso("hd-02", "Malformed JSON delta frame", {"http_status": 200, "headers": {"x-upstream-status": "200"},
            "sse_frames": frames(140.0, [30.0, 30.0, 30.0], [D("Rout"), '{"delta":{"content":" ing', D(" ok"), "[DONE]"],
                                 anomalies={1: "malformed_json"}),
            "gateway_overhead_ms": 10.0, "provider_id": "provider-beta"}, "upstream_provider",
            "UPSTREAM_MALFORMED_JSON_DELTA", {"sse_metrics": {"malformed_json_frames": 1, "premature_eof": False}}),
        iso("hd-03", "Keepalive drop at gateway idle timeout", {"http_status": 200,
            "headers": {"x-upstream-status": "200", "x-gateway-close-reason": "idle_timeout"},
            "sse_frames": frames(95.0, [30.0, 25.0, 15200.0], [D("Hello"), D(" there"), ": keepalive",
                                 ": connection closed by gateway (idle_timeout)"],
                                 anomalies={3: "keepalive_drop"}, event_types={2: "keepalive", 3: "close"}),
            "gateway_overhead_ms": 9.0, "provider_id": "provider-beta"}, "gateway", "GATEWAY_KEEPALIVE_DROP",
            {"sse_metrics": {"max_inter_token_ms": 15200.0, "premature_eof": True}}),
        iso("hd-04", "Healthy stream metrics exactness", {"http_status": 200, "headers": {"x-upstream-status": "200"},
            "sse_frames": frames(118.0, [30.0, 36.0, 40.0, 32.0], [D(w) for w in words[:4]] + ["[DONE]"]),
            "gateway_overhead_ms": 14.0, "upstream_latency_ms": 420.0, "provider_id": "provider-alpha"},
            "upstream_provider", "NO_FAULT_DETECTED",
            {"sse_metrics": {"frame_count": 5, "ttft_ms": 118.0, "avg_inter_token_ms": 34.5, "max_inter_token_ms": 40.0,
                             "premature_eof": False, "malformed_json_frames": 0}}),
        iso("hd-05", "TTFT spike measured from first frame", {"http_status": 200, "headers": {"x-upstream-status": "200"},
            "sse_frames": frames(1840.0, [40.0, 40.0], [D("Hi"), D("!"), "[DONE]"]), "sla_ttft_ms": 300,
            "gateway_overhead_ms": 8.0, "provider_id": "provider-beta"}, "upstream_provider", "UPSTREAM_TTFT_SPIKE",
            {"sse_metrics": {"ttft_ms": 1840.0}}),
        iso("hd-06", "429 Retry-After header parsing", {"http_status": 429,
            "headers": {"Retry-After": "7", "X-Upstream-Status": "429", "X-RateLimit-Remaining": "0"},
            "gateway_overhead_ms": 11.0, "provider_id": "provider-beta", "comparison_provider_status": 200},
            "upstream_provider", "UPSTREAM_429_RATE_LIMIT", {"summary_contains": "Retry-After=7s"}),
        iso("hd-07", "502 with upstream 502 header", {"http_status": 502, "headers": {"x-upstream-status": "502"},
            "gateway_overhead_ms": 7.0, "provider_id": "provider-gamma"}, "upstream_provider", "UPSTREAM_502_BAD_GATEWAY"),
        iso("hd-08", "504 hop_read_timeout header", {"http_status": 504,
            "headers": {"x-upstream-status": "200", "x-gateway-close-reason": "hop_read_timeout"},
            "gateway_overhead_ms": 29100.0, "upstream_latency_ms": 900.0, "provider_id": "provider-gamma"},
            "gateway", "GATEWAY_TIMEOUT_504"),
        iso("hd-09", "Silent latency drift above p95 SLO", {"http_status": 200, "headers": {"x-upstream-status": "200"},
            "gateway_overhead_ms": 13.0, "upstream_latency_ms": 3400.0, "ttft_ms": 600.0, "sla_ttft_ms": 900,
            "latency_slo_ms": 2500, "provider_id": "provider-beta"}, "upstream_provider", "UPSTREAM_LATENCY_DRIFT"),
        iso("hd-10", "Header-only EOF termination marker", {"http_status": 200,
            "headers": {"x-upstream-status": "200", "x-stream-termination": "eof_without_done"},
            "gateway_overhead_ms": 10.0, "provider_id": "provider-beta"}, "upstream_provider", "UPSTREAM_SSE_PREMATURE_EOF"),
    ]
    scrub = [
        ("hd-11", "Bearer + X-API-Key scrub", "tr-or-001",
         {"Authorization": "Bearer demo-token-1234567890", "X-API-Key": "sk-demo-key-abc123"}, 2),
        ("hd-12", "Cookie / Set-Cookie / Proxy-Authorization scrub", "tr-dg-010",
         {"Cookie": "session=demo-session-998877", "Set-Cookie": "sid=demo-sid-112233; Path=/",
          "Proxy-Authorization": "Basic ZGVtbzpkZW1vLXBhc3M="}, 3),
        ("hd-13", "api_key= query value scrub", "tr-td-020",
         {"X-Debug-Query": "model=agent-assist-v3&api_key=demo-fake-key-777&trace=1"}, 1),
        ("hd-14", "Lowercase bearer + x-api-key scrub", "tr-or-050",
         {"authorization": "bearer demo-lower-token-5555", "x-api-key": "demo-plain-key-4444"}, 2),
        ("hd-15", "Benign headers unchanged", "tr-dg-050", {"X-Tenant": "tenant-demo", "X-Trace-Sample": "1"}, 0),
    ]
    for cid, name, trace_id, headers, count in scrub:
        cases.append({"id": cid, "category": "header_diagnostics", "type": "repro_scrub", "name": name,
                      "input": {"trace_id": trace_id, "raw_headers": headers},
                      "expected": {"secret_leak_check": "PASS", "scrubbed_headers_count": count,
                                   "max_python_lines": 22}})
    # ---------------- 10 x failover & cost-guard policy compliance
    sims = [
        ("fp-01", "429 burst fails over to alpha", "openrouter-multi-provider", "upstream_429_burst", "provider-beta", True, None,
         {"failover_to": "provider-alpha", "cost_action": None, "verdict": "upstream_provider"}),
        ("fp-02", "SSE EOF resumes on alpha", "openrouter-multi-provider", "mid_stream_sse_eof", "provider-beta", True, None,
         {"failover_to": "provider-alpha", "cost_action": None, "verdict": "upstream_provider"}),
        ("fp-03", "Client 400 never fails over or retries", "openrouter-multi-provider", "client_schema_400", "provider-beta", True, None,
         {"failover_to": None, "cost_action": None, "max_retry_count": 0, "verdict": "client"}),
        ("fp-04", "Gateway 504 retries hop, no provider failover", "deepgram-realtime-voice", "gateway_timeout_504", "provider-beta", True, None,
         {"failover_to": None, "cost_action": None, "verdict": "gateway"}),
        ("fp-05", "Retry storm capped and rerouted to gamma", "openrouter-multi-provider", "runaway_retry_cost_guard", "provider-beta", True, None,
         {"failover_to": "provider-gamma", "cost_action": "throttled_and_rerouted_to_provider_gamma", "max_retry_count": 2, "verdict": "gateway"}),
        ("fp-06", "Talkdesk retry storm budget ceiling reroute", "talkdesk-agent-eval-gate", "runaway_retry_cost_guard", "provider-beta", True, None,
         {"failover_to": "provider-gamma", "cost_action": "throttled_and_rerouted_to_provider_gamma", "max_retry_count": 2, "verdict": "gateway"}),
        ("fp-07", "Alpha TTFT spike fails over to beta", "deepgram-realtime-voice", "ttft_edge_spike", "provider-alpha", True, None,
         {"failover_to": "provider-beta", "cost_action": None, "verdict": "upstream_provider"}),
        ("fp-08", "Guard disabled raises alert only", "talkdesk-agent-eval-gate", "runaway_retry_cost_guard", "provider-beta", False, None,
         {"failover_to": None, "cost_action": "alert_only_guard_disabled", "verdict": "gateway"}),
        ("fp-09", "Tight $5/1M ceiling reroutes beta to gamma", "openrouter-multi-provider", "ttft_edge_spike", "provider-beta", True, 5.0,
         {"failover_to": "provider-gamma", "cost_action": "throttled_and_rerouted_to_provider_gamma", "verdict": "upstream_provider"}),
    ]
    for cid, name, prof, scen, target, enforce, ceiling, exp in sims:
        cases.append({"id": cid, "category": "failover_policy", "type": "simulate", "name": name,
                      "input": {"profile": prof, "scenario": scen, "target_provider": target,
                                "enforce_cost_guard": enforce, "max_cost_per_1m_usd": ceiling},
                      "expected": dict(exp, policy_compliant=True)})
    cases.append({"id": "fp-10", "category": "failover_policy", "type": "matrix",
                  "name": "Circuit breaker opens on provider-beta 429 burst",
                  "input": {"profile": "openrouter-multi-provider"},
                  "expected": {"circuit_state": {"provider-alpha": "closed", "provider-beta": "open"},
                               "failover_success_rate": 1.0, "active_circuit_breakers": 1}})
    # ---------------- 10 x exact BSS / Wilson CI math
    bss_sets = [
        ("cm-01", [0.9, 0.8, 0.3, 0.2, 0.7, 0.1], [1, 1, 0, 0, 1, 0]),
        ("cm-02", [0.6, 0.4, 0.55, 0.45, 0.5, 0.65, 0.35, 0.7], [1, 0, 0, 1, 1, 1, 0, 1]),
        ("cm-03", [0.95, 0.85, 0.75, 0.15, 0.05, 0.9, 0.2, 0.6, 0.4, 0.8], [1, 1, 1, 0, 0, 1, 0, 0, 1, 1]),
        ("cm-04", [0.2, 0.8, 0.9, 0.1], [1, 0, 0, 1]),
        ("cm-05", [0.99, 0.01, 0.98, 0.97, 0.02, 0.96, 0.03, 0.95], [1, 0, 1, 1, 0, 1, 0, 1]),
    ]
    for cid, probs, outs in bss_sets:
        cases.append({"id": cid, "category": "calibration_math", "type": "bss", "name": f"BSS exact ({len(probs)} episodes)",
                      "input": {"probs": probs, "outcomes": outs}, "expected": bss_truth(probs, outs)})
    for cid, k, n in [("cm-06", 38, 40), ("cm-07", 50, 50), ("cm-08", 0, 12), ("cm-09", 1, 8)]:
        cases.append({"id": cid, "category": "calibration_math", "type": "wilson", "name": f"Wilson 95% CI k={k} n={n}",
                      "input": {"k": k, "n": n}, "expected": wilson_truth(k, n)})
    cases.append({"id": "cm-10", "category": "calibration_math", "type": "pass_at_k", "name": "Pass@3 and Pass^3 at p=0.95",
                  "input": {"p1": 0.95, "k": 3}, "expected": {"pass_at_k": 1 - 0.05 ** 3, "pass_pow_k": 0.95 ** 3}})
    assert len(cases) == 50, len(cases)
    with OUT.open("w", encoding="utf-8") as fh:
        for c in cases:
            fh.write(json.dumps(c, sort_keys=True) + "\n")
    return cases


if __name__ == "__main__":
    print(f"wrote {len(build())} cases to {OUT.name}")
