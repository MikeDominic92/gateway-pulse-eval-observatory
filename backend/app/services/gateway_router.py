"""Multi-provider health matrix aggregation and deterministic fault simulation.

Simulation applies routing policy in a fixed order:
  1. Client faults (4xx payload) never fail over and never retry.
  2. Gateway faults retry via an alternate hop; no provider failover.
  3. Upstream faults fail over to provider-alpha (or provider-beta when alpha is the suspect).
  4. Cost guard (when enforced): retries are capped at the policy retry cap and any request whose
     observed $/1M exceeds the ceiling is throttled and rerouted to provider-gamma (or blocked if
     the low-cost lane also exceeds the ceiling).
"""
from __future__ import annotations

import hashlib
import json
import random
from datetime import datetime
from typing import Any

from ..db import Database
from ..profiles import PROVIDERS, SEED, provider_config
from ..seed import frame_rows, trace_row
from ..synth import build_frames, build_trace, now_iso
from . import sse_debugger
from .eval_calibrator import percentile

SCENARIO_FAULTS = {
    "upstream_429_burst": "UPSTREAM_429_RATE_LIMIT",
    "mid_stream_sse_eof": "UPSTREAM_SSE_PREMATURE_EOF",
    "client_schema_400": "CLIENT_SCHEMA_400",
    "gateway_timeout_504": "GATEWAY_TIMEOUT_504",
    "runaway_retry_cost_guard": "GATEWAY_RETRY_STORM_COST_GUARD",
    "ttft_edge_spike": "UPSTREAM_TTFT_SPIKE",
}
LOW_COST = "provider-gamma"


# ----------------------------------------------------------------------------- serialization
def serialize_trace(row: dict[str, Any], frames: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "trace_id": row["trace_id"],
        "profile": row["profile"],
        "provider_id": row["provider_id"],
        "fallback_provider_id": row["fallback_provider_id"],
        "endpoint": row["endpoint"],
        "model_alias": row["model_alias"],
        "http_status": int(row["http_status"]),
        "ttft_ms": row["ttft_ms"],
        "total_latency_ms": row["total_latency_ms"],
        "gateway_overhead_ms": row["gateway_overhead_ms"],
        "upstream_latency_ms": row["upstream_latency_ms"],
        "prompt_tokens": int(row["prompt_tokens"]),
        "completion_tokens": int(row["completion_tokens"]),
        "cost_usd": row["cost_usd"],
        "observed_cost_per_1m": row["observed_cost_per_1m"],
        "retry_count": int(row["retry_count"]),
        "failover_triggered": bool(row["failover_triggered"]),
        "fault_layer": row["fault_layer"],
        "fault_code": row["fault_code"],
        "headers_summary": json.loads(row["headers_json"]),
        "client_payload_valid": bool(row["client_payload_valid"]),
        "schema_adherence": bool(row["schema_adherence"]),
        "comparison_provider_status": row["comparison_provider_status"],
        "is_simulated": bool(row["is_simulated"]),
        "created_at": row["created_at"],
        "sse_frames": [serialize_frame(f) for f in frames],
    }


def serialize_frame(f: dict[str, Any]) -> dict[str, Any]:
    return {k: f[k] for k in ("seq", "offset_ms", "inter_token_ms", "event_type", "status", "payload_excerpt", "anomaly")}


def _frames_by_trace(db: Database, trace_ids: list[str]) -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {t: [] for t in trace_ids}
    if not trace_ids:
        return out
    marks = ",".join("?" for _ in trace_ids)
    for f in db.query(f"SELECT * FROM sse_frame_logs WHERE trace_id IN ({marks}) ORDER BY trace_id, seq", trace_ids):
        out[f["trace_id"]].append(f)
    return out


def list_traces(db: Database, profile_id: str, limit: int = 50, offset: int = 0) -> dict[str, Any]:
    total = int(db.scalar("SELECT COUNT(*) AS n FROM request_traces WHERE profile = ?", (profile_id,)) or 0)
    # Simulated traces first (newest first), then featured streaming traces, then by sequence.
    rows = db.query(
        "SELECT t.* FROM request_traces t WHERE t.profile = ? ORDER BY t.is_simulated DESC, "
        "CASE WHEN EXISTS (SELECT 1 FROM sse_frame_logs f WHERE f.trace_id = t.trace_id) THEN 0 ELSE 1 END, "
        "CASE WHEN t.is_simulated = 1 THEN -t.seq_no ELSE t.seq_no END LIMIT ? OFFSET ?",
        (profile_id, limit, offset),
    )
    frames = _frames_by_trace(db, [r["trace_id"] for r in rows])
    return {"profile": profile_id, "total": total, "limit": limit, "offset": offset,
            "traces": [serialize_trace(r, frames[r["trace_id"]]) for r in rows]}


def get_trace(db: Database, trace_id: str) -> dict[str, Any] | None:
    row = db.query_one("SELECT * FROM request_traces WHERE trace_id = ?", (trace_id,))
    if not row:
        return None
    return serialize_trace(row, _frames_by_trace(db, [trace_id])[trace_id])


def policies(db: Database, profile_id: str) -> list[dict[str, Any]]:
    rows = db.query("SELECT * FROM routing_policies WHERE profile = ? ORDER BY sort_order", (profile_id,))
    return [{
        "id": r["id"], "name": r["name"], "primary_provider": r["primary_provider"],
        "fallback_provider": r["fallback_provider"], "low_cost_provider": r["low_cost_provider"],
        "max_cost_per_1m_usd": r["max_cost_per_1m_usd"], "retry_cap": int(r["retry_cap"]),
        "breaker_threshold_429": r["breaker_threshold_429"], "active": bool(r["active"]),
    } for r in rows]


def diagnostic_from_trace(profile: dict[str, Any], trace: dict[str, Any], retry_cap: int) -> dict[str, Any]:
    return {
        "trace_id": trace["trace_id"],
        "http_status": trace["http_status"],
        "headers": trace["headers_summary"],
        "sse_frames": trace["sse_frames"],
        "client_payload_valid": trace["client_payload_valid"],
        "gateway_overhead_ms": trace["gateway_overhead_ms"],
        "upstream_latency_ms": trace["upstream_latency_ms"],
        "ttft_ms": trace["ttft_ms"],
        "provider_id": trace["provider_id"],
        "fallback_provider_id": trace["fallback_provider_id"] if trace["fallback_provider_id"] != LOW_COST else None,
        "comparison_provider_status": trace["comparison_provider_status"],
        "retry_count": trace["retry_count"],
        "retry_cap": retry_cap,
        "observed_cost_per_1m": trace["observed_cost_per_1m"],
        "ceiling_cost_per_1m": profile["budget_ceiling_usd_per_1m"],
        "sla_ttft_ms": profile["sla_ttft_ms"],
        "latency_slo_ms": profile["slos"]["p95_ms"],
        "gateway_slo_ms": profile["slos"]["gateway_overhead_ms"],
    }


def isolate_trace(db: Database, profile: dict[str, Any], trace: dict[str, Any]) -> dict[str, Any]:
    pols = policies(db, profile["id"])
    cap = pols[0]["retry_cap"] if pols else 2
    return sse_debugger.isolate(diagnostic_from_trace(profile, trace, cap))


# ----------------------------------------------------------------------------- matrix
def _failover_row(r: dict[str, Any]) -> dict[str, Any]:
    return {k: r[k] for k in ("id", "trace_id", "from_provider", "to_provider", "trigger_reason", "recovery_ms",
                              "created_at")} | {"policy_compliant": bool(r["policy_compliant"])}


def _alert_row(r: dict[str, Any]) -> dict[str, Any]:
    return {k: r[k] for k in ("id", "trace_id", "severity", "rule_name", "provider_id", "observed_cost_per_1m",
                              "ceiling_cost_per_1m", "action_taken", "created_at")}


def _window_minutes(rows: list[dict[str, Any]]) -> float:
    stamps = sorted(datetime.strptime(r["created_at"], "%Y-%m-%dT%H:%M:%SZ") for r in rows if not r["is_simulated"])
    if len(stamps) < 2:
        return 60.0
    return max(1.0, (stamps[-1] - stamps[0]).total_seconds() / 60.0)


def provider_matrix(db: Database, profile: dict[str, Any]) -> dict[str, Any]:
    pid = profile["id"]
    rows = db.query("SELECT * FROM request_traces WHERE profile = ? ORDER BY seq_no", (pid,))
    endpoints = {r["provider_id"]: r for r in db.query("SELECT * FROM provider_endpoints WHERE profile = ?", (pid,))}
    pols = policies(db, pid)
    threshold = pols[0]["breaker_threshold_429"] if pols else 0.15
    window = _window_minutes(rows)
    providers = []
    for prov in PROVIDERS:
        ep = endpoints[prov]
        mine = [r for r in rows if r["provider_id"] == prov]
        n = len(mine)
        lats = [r["total_latency_ms"] for r in mine]
        ttfts = [r["ttft_ms"] for r in mine if r["ttft_ms"] is not None]
        n429 = sum(1 for r in mine if int(r["http_status"]) == 429)
        n_err = sum(1 for r in mine if r["fault_layer"] == "upstream_provider")
        rate_429 = n429 / n if n else 0.0
        err = n_err / n if n else 0.0
        if rate_429 >= threshold or err >= 0.30:
            circuit, status = "open", "down"
        elif rate_429 >= threshold / 2 or err > 0.10:
            circuit, status = "half_open", "degraded"
        else:
            circuit, status = "closed", "healthy"
        tokens = sum(int(r["prompt_tokens"]) + int(r["completion_tokens"]) for r in mine)
        providers.append({
            "provider_id": prov,
            "display_name": ep["display_name"],
            "role": ep["role"],
            "region": ep["region"],
            "model_alias": ep["model_alias"],
            "status": status,
            "circuit_state": circuit,
            "p50_ms": round(percentile(lats, 50), 1),
            "p95_ms": round(percentile(lats, 95), 1),
            "p99_ms": round(percentile(lats, 99), 1),
            "ttft_ms": round(sum(ttfts) / len(ttfts), 1) if ttfts else None,
            "rate_429": round(rate_429, 4),
            "error_rate": round(err, 4),
            "tokens_per_min": int(round(tokens / window)),
            "cost_per_1m_usd": ep["cost_per_1m_usd"],
            "token_burn_usd": round(sum(r["cost_usd"] for r in mine), 4),
            "request_count": n,
        })
    fo = [_failover_row(r) for r in db.query(
        "SELECT * FROM failover_events WHERE profile = ? ORDER BY created_at DESC, id DESC", (pid,))]
    alerts = [_alert_row(r) for r in db.query(
        "SELECT * FROM cost_guard_alerts WHERE profile = ? ORDER BY created_at DESC, id DESC", (pid,))]
    all_lat = [r["total_latency_ms"] for r in rows]
    total_cost = sum(r["cost_usd"] for r in rows)
    breached = any(a["action_taken"] == "alert_only_guard_disabled" for a in alerts)
    summary = {
        "total_requests": len(rows),
        "global_p50_ms": round(percentile(all_lat, 50), 1),
        "global_p95_ms": round(percentile(all_lat, 95), 1),
        "global_p99_ms": round(percentile(all_lat, 99), 1),
        "http_429_rate": round(sum(1 for r in rows if int(r["http_status"]) == 429) / len(rows), 4) if rows else 0.0,
        "failover_success_rate": round(sum(1 for f in fo if f["policy_compliant"]) / len(fo), 4) if fo else 1.0,
        "projected_token_burn_usd": round(total_cost * (1440.0 / window), 2),
        "active_circuit_breakers": sum(1 for p in providers if p["circuit_state"] != "closed"),
        "cost_guard_status": "breached" if breached else "armed",
        "window_minutes": round(window, 1),
    }
    return {"profile": pid, "summary": summary, "providers": providers, "routing_policies": pols,
            "failover_events": fo, "cost_guard_alerts": alerts}


# ----------------------------------------------------------------------------- simulation
class SimulationError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def simulate(db: Database, profile: dict[str, Any], *, scenario: str, target_provider: str | None = None,
             enforce_cost_guard: bool = True, max_cost_per_1m_usd: float | None = None,
             retry_cap: int | None = None, created_at: str | None = None) -> dict[str, Any]:
    if scenario not in SCENARIO_FAULTS:
        raise SimulationError(422, f"Unsupported scenario '{scenario}'. Supported: {', '.join(SCENARIO_FAULTS)}")
    target = target_provider or "provider-beta"
    if target not in PROVIDERS:
        raise SimulationError(422, f"Unknown target_provider '{target}'. Supported: {', '.join(PROVIDERS)}")
    ceiling = float(max_cost_per_1m_usd) if max_cost_per_1m_usd is not None else float(profile["budget_ceiling_usd_per_1m"])
    if ceiling <= 0:
        raise SimulationError(422, "max_cost_per_1m_usd must be positive")
    if retry_cap is not None and not 1 <= int(retry_cap) <= 4:
        raise SimulationError(422, "retry_cap must be between 1 and 4")

    pid, code = profile["id"], profile["code"]
    pols = policies(db, pid)
    policy = pols[0]
    policy_cap = policy["retry_cap"]
    # Operator override from the simulator controls; the seeded policy cap keeps the trace shape deterministic.
    retry_cap = int(retry_cap) if retry_cap is not None else policy_cap
    n_sim = int(db.scalar("SELECT COUNT(*) AS n FROM request_traces WHERE profile = ? AND is_simulated = 1", (pid,)) or 0) + 1
    max_seq = int(db.scalar("SELECT MAX(seq_no) AS m FROM request_traces WHERE profile = ?", (pid,)) or 0)
    sim_key = f"{SEED}|{pid}|{scenario}|{target}|{n_sim}"
    rng = random.Random(int(hashlib.sha256(sim_key.encode()).hexdigest()[:16], 16))
    trace_id = f"tr-sim-{code}-{n_sim:03d}"
    simulation_id = f"sim-{code}-{n_sim:03d}-{hashlib.sha256(sim_key.encode()).hexdigest()[:8]}"
    created_at = created_at or now_iso()

    fault = SCENARIO_FAULTS[scenario]
    if fault == "CLIENT_SCHEMA_400" and code == "dg":
        fault = "CLIENT_AUDIO_PAYLOAD_400"
    t = build_trace(profile, trace_id=trace_id, seq_no=max_seq + 1, provider_id=target, fault_code=fault, rng=rng,
                    created_at=created_at, retry_cap=policy_cap, is_simulated=True)
    t["comparison_provider_status"] = 200
    layer = t["fault_layer"]
    fallback = "provider-alpha" if target != "provider-alpha" else "provider-beta"
    failover = None
    alert = None
    to_provider = None
    reason = None

    if layer == "upstream_provider":
        to_provider = fallback
        if fault == "UPSTREAM_429_RATE_LIMIT":
            reason = f"HTTP 429 Retry-After={t['headers']['retry-after']}s burst exceeded breaker threshold {policy['breaker_threshold_429']:.2f}"
        elif fault == "UPSTREAM_SSE_PREMATURE_EOF":
            reason = "Mid-stream SSE EOF without [DONE]; stream resumed on fallback"
        else:
            reason = f"TTFT {t['ttft_ms']:.0f}ms exceeded {profile['sla_ttft_ms']}ms SLA on edge node"
    elif fault == "GATEWAY_TIMEOUT_504":
        t["retry_count"] = min(1, retry_cap)
        t["headers"]["x-gateway-retry"] = "alternate_hop"

    # Cost guard: evaluate the observed $/1M against the ceiling.
    observed = float(t["observed_cost_per_1m"])
    if enforce_cost_guard:
        if t["retry_count"] > retry_cap:
            t["retry_count"] = retry_cap
            t["headers"]["x-retry-attempts"] = str(retry_cap)
        if observed > ceiling:
            gamma_cost = provider_config(profile, LOW_COST)["cost_per_1m_usd"]
            if gamma_cost <= ceiling and target != LOW_COST:
                to_provider = LOW_COST
                action = "throttled_and_rerouted_to_provider_gamma"
                reason = f"Cost guard: observed ${observed:.2f}/1M exceeded ceiling ${ceiling:.2f}/1M; rerouted to {LOW_COST}"
            else:
                to_provider = None
                action = "blocked_request_budget_ceiling"
            alert = {
                "id": f"cg-sim-{code}-{n_sim:03d}", "profile": pid, "trace_id": trace_id,
                "severity": "critical" if observed > 1.5 * ceiling else "warn",
                "rule_name": "Retry Loop Spend Guard" if fault == "GATEWAY_RETRY_STORM_COST_GUARD" else "Budget Ceiling Guard",
                "provider_id": target, "observed_cost_per_1m": round(observed, 4),
                "ceiling_cost_per_1m": round(ceiling, 4), "action_taken": action, "created_at": created_at,
            }
    elif observed > ceiling:
        alert = {
            "id": f"cg-sim-{code}-{n_sim:03d}", "profile": pid, "trace_id": trace_id, "severity": "critical",
            "rule_name": "Retry Loop Spend Guard" if fault == "GATEWAY_RETRY_STORM_COST_GUARD" else "Budget Ceiling Guard",
            "provider_id": target, "observed_cost_per_1m": round(observed, 4), "ceiling_cost_per_1m": round(ceiling, 4),
            "action_taken": "alert_only_guard_disabled", "created_at": created_at,
        }

    if to_provider:
        t["failover_triggered"] = True
        t["fallback_provider_id"] = to_provider
        compliant = layer != "client" and t["retry_count"] <= retry_cap if enforce_cost_guard else layer != "client"
        failover = {
            "id": f"fo-sim-{code}-{n_sim:03d}", "profile": pid, "trace_id": trace_id, "from_provider": target,
            "to_provider": to_provider, "trigger_reason": reason, "recovery_ms": round(rng.uniform(110.0, 260.0), 1),
            "policy_compliant": compliant, "created_at": created_at,
        }

    frames = build_frames(t, rng, 6)
    db.execute(
        "INSERT INTO request_traces ({}) VALUES ({})".format(
            ", ".join(trace_row(t).keys()), ", ".join("?" for _ in trace_row(t))),
        tuple(trace_row(t).values()),
    )
    for fr in frame_rows(trace_id, frames):
        db.execute("INSERT INTO sse_frame_logs ({}) VALUES ({})".format(", ".join(fr), ", ".join("?" for _ in fr)),
                   tuple(fr.values()))
    if failover:
        row = dict(failover, policy_compliant=1 if failover["policy_compliant"] else 0)
        db.execute("INSERT INTO failover_events ({}) VALUES ({})".format(", ".join(row), ", ".join("?" for _ in row)),
                   tuple(row.values()))
    if alert:
        db.execute("INSERT INTO cost_guard_alerts ({}) VALUES ({})".format(", ".join(alert), ", ".join("?" for _ in alert)),
                   tuple(alert.values()))

    trace = get_trace(db, trace_id)
    verdict = isolate_trace(db, profile, trace)
    return {
        "ok": True,
        "simulation_id": simulation_id,
        "profile": pid,
        "scenario": scenario,
        "target_provider": target,
        "enforce_cost_guard": enforce_cost_guard,
        "max_cost_per_1m_usd": ceiling,
        "guard_config": {"enforce_cost_guard": enforce_cost_guard, "max_cost_per_1m_usd": ceiling, "retry_cap": retry_cap},
        "trace": trace,
        "failover_event": _failover_row(dict(failover, policy_compliant=failover["policy_compliant"])) if failover else None,
        "cost_guard_alert": _alert_row(alert) if alert else None,
        "isolation_verdict": verdict,
        "sse_frames": trace["sse_frames"],
    }
