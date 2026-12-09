# GatewayPulse architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./arch-dark.png">
  <img alt="GatewayPulse request path and evidence sinks" src="./arch-light.png" width="760">
</picture>

Source: `scripts/generate_svg_diagram.py` writes `docs/architecture.svg` (dark, default) and `docs/architecture-light.svg`; CI runs it with `--check`. `scripts/render_arch_png.py` rasterises both in headless Chromium to `arch-dark.png` and `arch-light.png` (1520px wide, self-hosted fonts, no network).

## Request path

```mermaid
flowchart LR
    C["Client (synthetic RFC 2606 tenant)"] --> G["Gateway cost guard ($/1M ceiling, retry cap)"]
    G --> A["Provider α attempt"]
    A -->|429 + Retry-After| B["Circuit breaker opens on α"]
    B -->|before first token only| F["Failover β attempt"]
    A -->|200 stream| S["SSE consumer (WHATWG §9.2 parser)"]
    F --> S
    S --> T["Telemetry Matrix"]
    S --> L["Wilson & BSS Lab"]
    S --> R["SHA-256 receipt chain"]
```

1. **Cost guard.** Every attempt is priced against the profile ceiling in `$/1M` tokens. A retry storm that would cross it is capped at the policy `retry_cap` and rerouted to the low-cost lane (`provider-gamma`), or raised as an alert when enforcement is off.
2. **Attempt α.** The primary route. A 429 with `Retry-After`, a 5xx, or a TTFT over the profile SLA counts against the breaker.
3. **Circuit breaker.** Opens on α when the 429 rate crosses the policy threshold. While open, new attempts skip α.
4. **Failover β, pre-first-token only.** The gateway may replay the same request body on β only if no token has reached the client. After the first token the only honest outcomes are "complete" or "fail"; replaying would duplicate tokens and bill twice. The browser shows this as `FAILOVER BLOCKED (POST-FIRST-TOKEN)`.
5. **SSE consumer.** One parser for live `fetch()` bodies and simulated streams: a single `TextDecoder` with `{ stream: true }`, CR / LF / CRLF line splitting, one optional space stripped after `data:`, comment lines (`: ping`) ignored, events dispatched only on a blank line, and an incomplete trailing event discarded at EOF.
6. **Sinks.** Frame timings feed the Telemetry Matrix (TTFT, inter-token gap, P50/P95/P99 in ms, 429 %, circuit state, `$/1M`). Labelled outcomes feed the calibration lab. Human-approved outage briefs are appended to a SHA-256 hash chain.

## 3-way fault isolation

`backend/app/services/sse_debugger.py` classifies each trace as `client`, `gateway` or `upstream_provider` from status codes, headers and frame timing. Examples: a 400 schema error is `client` and never fails over (retrying a bad payload elsewhere only burns spend); a 504 from the gateway hop is `gateway` and retries the hop, not the provider; a 503 "no provider meets routing requirements" caused by `zdr: true` plus an `only: [...]` list with no qualifying provider is a `client` routing config fault.

## Calibration math

`backend/app/services/eval_calibrator.py`, mirrored by the browser lab:

| Quantity | Definition |
| :--- | :--- |
| Brier score | `BS = mean((p_i - y_i)^2)`, Kahan-summed (`brier_score_kahan`) |
| Climatology reference | `BS_ref = mean((y_bar - y_i)^2)` |
| Brier Skill Score | `BSS = 1 - BS / BS_ref`; when `BS_ref == 0` the result is "undefined (no outcome variance)" |
| Wilson 95% CI | score interval for `(k, n)` with `z = 1.959963984540054`; `n = 0` has no interval |
| Pass@1 / Pass@3 / Pass^3 | single shot, at least one of 3, all 3 |
| Reliability diagram | per-bin mean predicted vs observed frequency with Wilson whiskers |

Fixtures pinned by `backend/tests/test_claims_parity.py`: predictions `[0.9, 0.1]` vs outcomes `[1, 0]` give `BS 0.01`, `BS_ref 0.25`, `BSS 0.9600`; the 1,170-run, 10-bin cohort in `golden/reference_cohort.json` gives `BSS 0.7080`.

## Browser-standalone mode

`VITE_APP_MODE=browser` builds a frontend that makes zero `/api/*` requests. The CSP in `netlify.toml` sets `connect-src 'self'`, so a stray backend call fails loudly in Playwright.

| Region | What it does |
| :--- | :--- |
| 44px bezel bar | provider health dots, profile selector, `Simulate 429 Failover (Ctrl+Enter)`, mode pills, `Lab & Evals` popover |
| Telemetry Matrix | latency density heatmap (time by `duration_ms`), BubbleUp selection vs baseline bars, provider health and cost-guard matrix |
| Attempt Waterfall | per-attempt timing: connect, TTFT, stream, breaker and failover decisions |
| Wilson & BSS Lab | editable cohort, reliability diagram, release gate, 1,170-run reference cohort loader |
| Repro & Supply-Chain | scrubbed `curl --no-buffer` and 20-line Python repro, lockfile check for compromised LiteLLM versions |
| SSE dock (bottom) | raw frames, inter-frame gaps and 5 fault knobs: `Mid-UTF-8 Split`, `OpenRouter HTTP 200 Mid-Stream Error`, `data:[DONE] No-Space`, `429 Retry-After`, `Truncated EOF` |

The simulator is seeded with `mulberry32(20261207)`, so `{ seed, scenario, knobs }` replays byte for byte. It wraps chunks in `new Response(new ReadableStream(...))` and hands them to the same consumer the live path uses.

### Persistence

| Store | Contents |
| :--- | :--- |
| `localStorage` key `gatewaypulse:v1:state` | versioned prefs, active scenario, knob positions, cost ceilings, custom cohorts; parse or schema failure falls back to the seed |
| IndexedDB `gatewaypulse-observatory-v1` (via `idb`) | simulated runs and SHA-256 receipts, written with `{ durability: "strict" }` |
| `BroadcastChannel("gatewaypulse-sync")` | cross-tab reset and import; connections close before `deleteDatabase()` so Reset never stalls |

`Lab & Evals` holds `Reset Demo`, `Export State (.json)` and `Import State (.json)`.

## Backend

FastAPI over SQLite (stdlib) or PostgreSQL 16 (psycopg). `python run.py` boots on SQLite, seeds on first start and serves `frontend/dist` with SPA fallback; `docker compose up --build --wait` runs PostgreSQL 16 + pgvector, the API on `:8000` and the static web build on `:8080`.

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/health` | liveness, DB dialect, seed, table counts |
| `GET` | `/api/profiles` | query presets and the default |
| `POST` | `/api/demo/reset` | deterministic re-seed from `20261207` |
| `GET` | `/api/providers/matrix?profile=` | P50/P95/P99, TTFT, 429 rate, error rate, circuit state, policies, failover log, cost-guard alerts |
| `POST` | `/api/gateway/simulate` | inject one of 6 faults; returns trace, failover event, cost-guard alert, verdict, SSE frames |
| `GET` | `/api/traces?profile=&limit=` | traces with header summary and frame logs |
| `POST` | `/api/traces/isolate` | 3-way verdict by `trace_id` or raw payload |
| `POST` | `/api/repro/export` | scrubbed `curl -v` plus 20-line stdlib Python probe, with `secret_leak_check` |
| `GET` | `/api/calibration?profile=` | Brier, BSS, Wilson CI, pass@k, percentiles, reliability bins, release gate |
| `GET` | `/api/outages?profile=` | draft outage briefs pending human approval |
| `POST` | `/api/outage/approve` | human decision; appends a SHA-256 receipt; external send stays blocked |
| `GET` | `/api/receipts/verify` | recomputes the chain and lists any broken link |
| `GET` | `/api/evals/latest` | latest golden eval scorecard |

### Fault scenarios

| Scenario | Layer | Expected gateway behaviour |
| :--- | :--- | :--- |
| `upstream_429_burst` | upstream | breaker opens on 429 rate, fails over to `provider-alpha` |
| `mid_stream_sse_eof` | upstream | stream ends without `[DONE]`; resumed on `provider-alpha` |
| `client_schema_400` | client | rejected, no failover, no retry |
| `gateway_timeout_504` | gateway | hop retried once; no provider failover |
| `runaway_retry_cost_guard` | gateway | retry cap enforced, spend over ceiling rerouted to `provider-gamma` |
| `ttft_edge_spike` | upstream | TTFT over SLA; fails over to `provider-alpha` (`provider-beta` when alpha is the suspect) |

### Query presets

| Slug | Domain archetype | What it exercises |
| :--- | :--- | :--- |
| `openrouter-multi-provider` (default) | Multi-Provider LLM Gateway | 429 burst failover, mid-stream SSE EOF, strict JSON tool-call fault |
| `deepgram-realtime-voice` | Real-Time Voice AI Platform | edge TTFT spike, keepalive drop, audio payload 400 |
| `talkdesk-agent-eval-gate` | Contact-Center AI Agent Assist | retry storm cost guard, latency drift, calibrated release gate |

### Synthetic seed

`python scripts/seed_synthetic.py --reset` rebuilds the database from `random.Random(20261207)`; two resets produce identical rows and receipt hashes.

| Table | Rows |
| :--- | ---: |
| `provider_endpoints` | 9 |
| `routing_policies` | 9 |
| `request_traces` | 300 |
| `sse_frame_logs` | 40 |
| `failover_events` | 24 |
| `cost_guard_alerts` | 9 |
| `eval_episodes` | 120 |
| `incident_updates` | 6 |
| `audit_receipts` | 6 |

## Gates

| Gate | Command |
| :--- | :--- |
| unit, API, golden and claims parity | `python -m pytest backend/tests -q -rs` |
| 50-case eval thresholds | `python evals/run_eval.py` |
| diagram freshness | `python scripts/generate_svg_diagram.py --check` |
| confidentiality | `python scripts/check_confidentiality.py` |
| copy and rank gate | `python scripts/check_slop.py` |
| browser build, no source maps | `VITE_APP_MODE=browser npm run build` then `find dist -name '*.map'` is empty |
| end to end | `npx playwright test` in `e2e/` |
