# Technical specification

## 1. Schema (SQLite and PostgreSQL 16)

Created by `backend/app/db.py`, seeded by `scripts/seed_synthetic.py` (`seed=20261207`): `provider_endpoints`, `routing_policies`, `request_traces`, `sse_frame_logs`, `failover_events`, `eval_episodes`, `cost_guard_alerts`, `incident_updates`, `audit_receipts`.

## 2. Backend services

- `services/gateway_router.py`: simulates chat and SSE streaming across `provider-alpha`, `provider-beta` and `provider-gamma` with breakers, retry caps and `$/1M` cost guards.
- `services/sse_debugger.py`: reads frame timestamps (TTFT, inter-token gap, premature EOF, malformed JSON delta, 429 `Retry-After`, 502/504) and returns a `client`, `gateway` or `upstream_provider` verdict.
- `services/repro_generator.py`: scrubbed `curl -v` and a 20-line stdlib Python A/B probe; re-scans its own output for secrets.
- `services/eval_calibrator.py`: Brier, climatology reference, BSS (with Kahan-summed variants and an "undefined (no outcome variance)" guard), Wilson 95% CI, pass@k, percentiles, reliability bins.
- `services/outage_brief.py` and `services/receipt_ledger.py`: outage drafts behind a human sign-off, appended to a SHA-256 receipt chain.

## 3. Frontend (browser-standalone)

- 44px bezel bar; modes `Telemetry Matrix`, `Attempt Waterfall`, `Wilson & BSS Lab`, `Repro & Supply-Chain`; bottom SSE dock with 5 fault knobs.
- Seeded `mulberry32(20261207)` stream simulator feeding `new Response(new ReadableStream(...))` into the production consumer parser.
- Persistence: `localStorage` `gatewaypulse:v1:state`, IndexedDB `gatewaypulse-observatory-v1` via `idb` (strict durability for receipts), `BroadcastChannel("gatewaypulse-sync")`.
- `VITE_APP_MODE=browser` makes zero `/api/*` requests.

## 4. Evaluation harness

- `evals/golden.jsonl`, 50 cases: 15 fault isolation, 15 SSE/429/502 header diagnostics, 10 failover and cost-guard policy, 10 exact BSS and Wilson CI math.
- Thresholds: `fault_attribution_accuracy >= 0.96`, `failover_policy_compliance == 1.00`, `calibration_math_error < 0.001`, `secret_header_leak_rate == 0.00`.
- `evals/run_eval.py` writes `evals/results/latest.json` and `golden/results.json` (identical, deterministic). `backend/tests/test_claims_parity.py` ties them to `claims.json` and the README.
