# BLUEPRINT.md: GatewayPulse Technical Specification

## 1. Database Schema (SQLite + PostgreSQL 16 Compatible)

Tables created deterministically by `backend/app/db.py` and seeded by `scripts/seed_synthetic.py` (`seed=20261207`):
`provider_endpoints`, `routing_policies`, `request_traces`, `sse_frame_logs`, `failover_events`, `eval_episodes`, `cost_guard_alerts`, `incident_updates`.

## 2. Core Backend Services

* `services/gateway_router.py`: Simulates multi-provider chat and SSE streaming across `provider-alpha`, `provider-beta`, and `provider-gamma` with fallback policies, circuit breakers, and cost-per-million-token guards.
* `services/sse_debugger.py`: Inspects frame-by-frame SSE chunk timestamps (TTFT, inter-token latency, premature EOF, malformed JSON delta, HTTP 429 Retry-After, HTTP 502/504) and emits a deterministic 3-way verdict (`client`, `gateway`, or `upstream_provider`).
* `services/repro_generator.py`: Exports a scrubbed `curl -v` command and 20-line zero-dependency Python A/B probe proving upstream vs router isolation with zero secret headers leaked.
* `services/eval_calibrator.py`: Computes exact Brier Skill Score (BSS), Wilson 95% confidence intervals, pass-at-k stability, P50/P95/P99 latency, and JSON schema adherence.
* `services/outage_brief.py`: Drafts an enterprise outage status brief with an immediate fallback provider workaround behind a human sign-off gate.

## 3. Synthetic Seed and Statistical Evaluation Harness

* **Synthetic Seed:** 300 synthetic multi-provider request traces across 3 mock upstreams, 40 frame-level SSE logs, 120 labeled calibration episodes for exact Brier Skill Score math, and 6 outage scenarios (seed=20261207).
* **Golden Eval Suite (`evals/golden.jsonl`, 50 cases):** 15 3-way fault isolations (Client vs Gateway vs Upstream), 15 SSE/429/502 header diagnostics, 10 failover and cost-guard policy checks, 10 exact BSS and Wilson CI math verification cases.
* **Mandatory Thresholds:** `fault_attribution_accuracy >= 0.96`, `failover_policy_compliance == 1.00`, `calibration_math_error < 0.001`, `secret_header_leak_rate == 0.00`. Computes Brier Skill Score and Wilson 95% confidence intervals.
