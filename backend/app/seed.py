"""Deterministic zero-PII synthetic seeder (seed=20261207).

Seeds exactly: 9 provider_endpoints, 9 routing_policies, 300 request_traces,
40 sse_frame_logs, 24 failover_events, 9 cost_guard_alerts, 120 eval_episodes,
6 incident_updates and 6 genesis-anchored SHA-256 audit_receipts.
"""
from __future__ import annotations

import json
import random
from typing import Any

from . import db as dbm
from .profiles import PROVIDERS, SEED, load_all
from .services import receipt_ledger
from .services.eval_calibrator import brier_skill_score
from .services.outage_brief import draft_brief
from .synth import FAULT_LAYERS, build_frames, build_trace, ts

TRACES_PER_PROFILE = 100
PROVIDER_TARGETS = {"provider-alpha": 46, "provider-beta": 34, "provider-gamma": 20}
FAILOVERS_PER_PROFILE = 8
COST_ALERTS_PER_PROFILE = 3
DRAFT_APPROVER = "GatewayPulse Draft Engine (drafts@observatory.example)"

TASK_LABELS = {
    "or": ["tool-call JSON routing", "429 failover answer", "SSE stream completion", "fallback summary"],
    "dg": ["streaming transcript TTFT", "keepalive reconnect", "audio payload validation", "diarized summary"],
    "td": ["agent-assist suggestion", "ticket summary", "retry-safe escalation", "knowledge answer"],
}

TRIGGER_REASONS = {
    "UPSTREAM_429_RATE_LIMIT": "HTTP 429 Retry-After={ra}s burst exceeded breaker threshold",
    "UPSTREAM_SSE_PREMATURE_EOF": "Mid-stream SSE EOF without [DONE]; resumed on fallback",
    "UPSTREAM_MALFORMED_JSON_DELTA": "Malformed JSON delta frame; stream replayed on fallback",
    "UPSTREAM_TTFT_SPIKE": "TTFT {ttft}ms exceeded {sla}ms SLA on edge node",
    "UPSTREAM_LATENCY_DRIFT": "Upstream latency {lat}ms drifted above p95 SLO {p95}ms",
}


def _insert(db: dbm.Database, table: str, row: dict[str, Any]) -> None:
    cols = list(row.keys())
    db.execute(f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join('?' for _ in cols)})",
               tuple(row[c] for c in cols))


def trace_row(t: dict[str, Any]) -> dict[str, Any]:
    row = {k: v for k, v in t.items() if not k.startswith("_") and k != "headers"}
    row["headers_json"] = json.dumps(t["headers"], sort_keys=True)
    for b in ("failover_triggered", "client_payload_valid", "schema_adherence", "is_simulated"):
        row[b] = 1 if row[b] else 0
    return row


def frame_rows(trace_id: str, frames: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"id": f"sf-{trace_id}-{f['seq']:02d}", "trace_id": trace_id, **f} for f in frames]


def _episodes(profile: dict[str, Any], rng: random.Random) -> list[dict[str, Any]]:
    ep = profile["eval_profile"]
    n, n_pos, n_wrong = ep["episodes"], ep["positives"], ep["wrong_predictions"]
    outcomes = [1] * n_pos + [0] * (n - n_pos)
    rng.shuffle(outcomes)
    order = list(range(n))
    rng.shuffle(order)
    wrong = set(order[:n_wrong])
    uncertain = set(order[n_wrong:n_wrong + 3])
    schema_fail = set(order[n_wrong + 3:n_wrong + 3 + ep["schema_failures"]])
    signs, mags = [], []
    for i, y in enumerate(outcomes):
        sign = 1.0 if y else -1.0
        if i in wrong:
            signs.append(-sign)
            mags.append(rng.uniform(0.10, 0.25))
        elif i in uncertain:
            signs.append(sign)
            mags.append(rng.uniform(0.02, 0.08))
        else:
            signs.append(sign)
            mags.append(rng.uniform(0.15, 0.49))

    def probs_for(scale: float) -> list[float]:
        out = []
        for i in range(n):
            m = mags[i] * (scale if i in wrong else 1.0)
            out.append(round(min(0.99, max(0.01, 0.5 + signs[i] * m)), 4))
        return out

    best_scale, best_err = 1.0, float("inf")
    for step in range(0, 2301):
        scale = 0.2 + step * 0.001
        err = abs(brier_skill_score(probs_for(scale), outcomes) - ep["target_bss"])
        if err < best_err - 1e-12:
            best_scale, best_err = scale, err
    probs = probs_for(best_scale)
    labels = TASK_LABELS[profile["code"]]
    rows = []
    for i in range(n):
        latency = ep["latency_center_ms"] * rng.lognormvariate(0.0, 0.42)
        rows.append({
            "id": f"ep-{profile['code']}-{i + 1:03d}",
            "profile": profile["id"],
            "episode_index": i + 1,
            "task_label": labels[i % len(labels)],
            "predicted_prob": probs[i],
            "outcome": outcomes[i],
            "latency_ms": round(latency, 1),
            "schema_valid": 0 if i in schema_fail else 1,
            "created_at": ts(7200 + i * 45),
        })
    return rows


def _seed_profile(db: dbm.Database, profile: dict[str, Any], rng: random.Random) -> None:
    code = profile["code"]
    pid = profile["id"]
    for pc in profile["provider_configs"]:
        _insert(db, "provider_endpoints", {
            "id": f"pe-{code}-{pc['provider_id'].split('-')[1]}", "profile": pid,
            "provider_id": pc["provider_id"], "display_name": pc["display_name"], "role": pc["role"],
            "region": pc["region"], "base_url": pc["base_url"], "model_alias": pc["model_alias"],
            "cost_per_1m_usd": pc["cost_per_1m_usd"], "baseline_p50_ms": pc["baseline_p50_ms"],
            "baseline_ttft_ms": pc["baseline_ttft_ms"],
        })
    for i, pol in enumerate(profile["routing_policies"]):
        _insert(db, "routing_policies", {
            "id": pol["id"], "profile": pid, "name": pol["name"], "primary_provider": "provider-alpha",
            "fallback_provider": "provider-beta", "low_cost_provider": "provider-gamma",
            "max_cost_per_1m_usd": profile["budget_ceiling_usd_per_1m"], "retry_cap": pol["retry_cap"],
            "breaker_threshold_429": pol["breaker_threshold_429"], "active": 1 if pol["active"] else 0,
            "sort_order": i,
        })
    retry_cap = profile["routing_policies"][0]["retry_cap"]

    # Fault plan: declarative mix from the profile, healthy remainder per provider.
    plan: list[tuple[str, str | None]] = []
    remaining = dict(PROVIDER_TARGETS)
    for mix in profile["seed_fault_mix"]:
        plan += [(mix["provider"], mix["fault_code"])] * mix["count"]
        remaining[mix["provider"]] -= mix["count"]
    for prov in PROVIDERS:
        plan += [(prov, None)] * remaining[prov]
    assert len(plan) == TRACES_PER_PROFILE
    rng.shuffle(plan)

    traces = []
    for i, (prov, fault) in enumerate(plan, start=1):
        traces.append(build_trace(profile, trace_id=f"tr-{code}-{i:03d}", seq_no=i, provider_id=prov,
                                  fault_code=fault, rng=rng, created_at=ts((i - 1) * 36), retry_cap=retry_cap))

    # Failover events for the first 8 provider-attributable faults.
    failovers = []
    for t in traces:
        if len(failovers) == FAILOVERS_PER_PROFILE:
            break
        if FAULT_LAYERS.get(t["fault_code"] or "") != "upstream_provider":
            continue
        to = "provider-alpha" if t["provider_id"] != "provider-alpha" else "provider-beta"
        t["failover_triggered"] = True
        t["fallback_provider_id"] = to
        reason = TRIGGER_REASONS[t["fault_code"]].format(
            ra=t["headers"].get("retry-after", "0"), ttft=t["ttft_ms"], sla=profile["sla_ttft_ms"],
            lat=t["upstream_latency_ms"], p95=profile["slos"]["p95_ms"])
        k = len(failovers) + 1
        failovers.append({
            "id": f"fo-{code}-{k}", "profile": pid, "trace_id": t["trace_id"], "from_provider": t["provider_id"],
            "to_provider": to, "trigger_reason": reason, "recovery_ms": round(rng.uniform(110.0, 260.0), 1),
            "policy_compliant": 1, "created_at": ts((t["seq_no"] - 1) * 36 + 2),
        })

    # Cost-guard alerts for the first 3 retry storms; every storm is rerouted to gamma.
    alerts = []
    ceiling = profile["budget_ceiling_usd_per_1m"]
    for t in traces:
        if t["fault_code"] != "GATEWAY_RETRY_STORM_COST_GUARD":
            continue
        t["fallback_provider_id"] = "provider-gamma"
        if len(alerts) < COST_ALERTS_PER_PROFILE:
            obs = t["observed_cost_per_1m"]
            alerts.append({
                "id": f"cg-{code}-{len(alerts) + 1}", "profile": pid, "trace_id": t["trace_id"],
                "severity": "critical" if obs > 1.5 * ceiling else "warn", "rule_name": "Retry Loop Spend Guard",
                "provider_id": t["provider_id"], "observed_cost_per_1m": obs, "ceiling_cost_per_1m": ceiling,
                "action_taken": "throttled_and_rerouted_to_provider_gamma",
                "created_at": ts((t["seq_no"] - 1) * 36 + 3),
            })

    for t in traces:
        _insert(db, "request_traces", trace_row(t))
    for f in failovers:
        _insert(db, "failover_events", f)
    for a in alerts:
        _insert(db, "cost_guard_alerts", a)

    # Featured frame-level SSE logs (5 frames each).
    used: set[str] = set()
    for kind in profile["featured_streams"]:
        want = None if kind == "healthy" else kind
        for t in traces:
            if t["trace_id"] in used or t["fault_code"] != want:
                continue
            if want is None and t["provider_id"] != "provider-alpha":
                continue
            used.add(t["trace_id"])
            for fr in frame_rows(t["trace_id"], build_frames(t, rng, 5)):
                _insert(db, "sse_frame_logs", fr)
            break

    for row in _episodes(profile, rng):
        _insert(db, "eval_episodes", row)

    for i, out in enumerate(profile["outages"]):
        _insert(db, "incident_updates", {
            "id": out["id"], "profile": pid, "sort_order": i, "title": out["title"], "severity": out["severity"],
            "status": "draft_pending_approval", "affected_provider": out["affected_provider"],
            "workaround_provider": out["workaround_provider"], "customer_impact": out["customer_impact"],
            "draft_brief": draft_brief(profile, out), "workaround_steps_json": json.dumps(out["workaround_steps"]),
            "approved_by": None, "approved_at": None, "decision_notes": None, "receipt_hash": None,
            "prev_receipt_hash": None, "external_send_blocked": 1, "created_at": ts(3600 + i * 60),
        })


def seed_database(db_url: str | None = None, reset: bool = True) -> dict[str, int]:
    """Deterministically (re)build every table from seed=20261207 in one atomic transaction."""
    _, profiles = load_all()
    rng = random.Random(SEED)
    with dbm._init_lock:
        with dbm.connect(db_url) as db:
            dbm.create_schema(db)
            if not reset and int(db.scalar("SELECT COUNT(*) AS n FROM request_traces") or 0) > 0:
                return dbm.table_counts(db)
            if reset:
                dbm.clear_all(db)
            for profile in profiles.values():
                _seed_profile(db, profile, rng)
            k = 0
            for profile in profiles.values():
                for out in profile["outages"]:
                    receipt_ledger.append_receipt(
                        db, outage_id=out["id"], approver_name=DRAFT_APPROVER, decision="draft_registered",
                        notes=f"Draft brief {out['id']} registered locally; awaiting human approval. External send blocked.",
                        created_at=ts(3600 + k * 60),
                    )
                    k += 1
            db.commit()
            return dbm.table_counts(db)
