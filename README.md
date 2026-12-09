# GatewayPulse

**Multi-provider LLM telemetry, streaming SSE failover, statistical eval calibration and cost-guard observatory.**

`gateway-pulse-eval-observatory` is a standalone control plane for teams that run LLM traffic across several upstream providers. It answers three questions an on-call engineer is asked during an incident:

1. **Who is at fault?** The client payload, the gateway hop, or the upstream provider. Every trace gets a deterministic 3-way verdict with confidence and an evidence trail.
2. **Is the gateway behaving?** The gateway's circuit breakers, retry caps, failover lanes and cost-per-million-token guards are checked for policy compliance.
3. **Can we trust the eval numbers?** Brier Skill Score, Wilson 95% confidence intervals and reliability bins are computed exactly, and they gate releases.

It boots with **zero login and zero paid API keys**, ships **deterministic zero-PII synthetic data** (`seed=20261207`), and puts every outage brief behind a **mandatory human approval gate**. Decisions are recorded as **SHA-256 hash-chained audit receipts**, and nothing is ever sent externally, even after approval.

![GatewayPulse architecture](docs/architecture.svg)

---

## Quickstart

### Option A: one command, SQLite, no keys

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r backend/requirements.txt
python run.py
```

Open **http://127.0.0.1:8000**. The API auto-creates `gatewaypulse_demo.db` and seeds it on first boot. If `frontend/dist/index.html` exists, the built SPA is served at `/` with SPA fallback. Build it once with:

```bash
cd frontend && npm install && npm run build
```

### Option B: Docker Compose (PostgreSQL 16 + pgvector)

```bash
docker compose up --build
```

| Service | Image / build | URL |
| :--- | :--- | :--- |
| `db` | `pgvector/pgvector:pg16` (`pg_isready` healthcheck) | internal `db:5432` |
| `api` | `./backend` (FastAPI + Uvicorn, `/api/health` healthcheck) | http://127.0.0.1:8000 |
| `web` | `./frontend` (static SPA, proxies `/api/` to `api`) | http://127.0.0.1:8080 |

### Environment variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `APP_HOST` | `127.0.0.1` | Bind host for `run.py` |
| `APP_PORT` | `8000` | Bind port for `run.py` |
| `DATABASE_URL` | `sqlite:///./gatewaypulse_demo.db` | `sqlite:///...` (stdlib) or `postgresql://...` (psycopg) |
| `APP_LLM_MODE` | `mock` | Deterministic provider simulator; no network calls |
| `APP_DEFAULT_PROFILE` | `openrouter-multi-provider` | Profile used when `?profile=` is omitted |

No API key is read or required in `mock` mode. See `.env.example`.

---

## Scenario profiles (declarative, zero code forks)

Profiles live in `profiles/*.json` and are selected with `?profile=<id>` on every read endpoint. Every profile runs the same three mock upstreams: `provider-alpha` (primary), `provider-beta` (fallback and active fault target), and `provider-gamma` (low-cost reroute lane).

| Profile ID | Domain archetype | Primary demo workflow | TTFT SLA | Budget ceiling |
| :--- | :--- | :--- | ---: | ---: |
| `openrouter-multi-provider` (default) | LLM Marketplace Router (OpenRouter #10) | Upstream 429 burst with circuit-breaker fallback, mid-stream SSE EOF on provider-beta, strict JSON schema tool-call fault | 420 ms | $12.50 / 1M tokens |
| `deepgram-realtime-voice` | Real-Time Voice AI API (Deepgram CSE #7) | High TTFT latency spike on an edge node, WebSocket/SSE keepalive drop, audio payload HTTP 400 mismatch | 300 ms | $9.00 / 1M tokens |
| `talkdesk-agent-eval-gate` | Applied AI Contact Center (Talkdesk #16) | Runaway retry loop tripling token spend, silent provider latency drift, calibrated eval release blocker | 900 ms | $7.50 / 1M tokens |

### Fault scenarios (`POST /api/gateway/simulate`)

| Scenario | Layer at fault | Expected gateway behavior |
| :--- | :--- | :--- |
| `upstream_429_burst` | upstream provider | Breaker opens on 429 rate over threshold, fails over to `provider-alpha` |
| `mid_stream_sse_eof` | upstream provider | Stream ends without `[DONE]`; resumed on `provider-alpha` |
| `client_schema_400` | client | Reject with no failover (retrying a bad payload elsewhere wastes spend) |
| `gateway_timeout_504` | gateway | Retried once via an alternate gateway hop; no provider failover (upstream cleared) |
| `runaway_retry_cost_guard` | gateway | Retry cap enforced, spend over ceiling rerouted to `provider-gamma` |
| `ttft_edge_spike` | upstream provider | TTFT over SLA; fails over to `provider-alpha` (`provider-beta` when alpha is the suspect) |

---

## API contract

All responses are JSON. Invalid input returns `400`, `404`, or `422` with a detail message.

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Liveness, DB dialect, seed, table counts |
| `GET` | `/api/profiles` | The three scenario profiles and the default |
| `POST` | `/api/demo/reset` | Deterministic re-seed from `seed=20261207` |
| `GET` | `/api/providers/matrix?profile=` | P50/P95/P99, TTFT, 429 rate, error rate, token burn, circuit state, policies, failover log, cost-guard alerts |
| `POST` | `/api/gateway/simulate` | Inject one of 6 faults; returns trace, failover event, cost-guard alert, isolation verdict, SSE frames |
| `GET` | `/api/traces?profile=&limit=` | Request traces with headers summary and frame-level SSE logs |
| `POST` | `/api/traces/isolate` | 3-way verdict (`client` / `gateway` / `upstream_provider`) by `trace_id` or raw diagnostic payload |
| `POST` | `/api/repro/export` | Scrubbed `curl -v` plus a ~20-line stdlib Python A/B probe, with `secret_leak_check` |
| `GET` | `/api/calibration?profile=` | Brier, BSS, Wilson 95% CI, pass@k, latency percentiles, schema adherence, reliability bins, release gate |
| `GET` | `/api/outages?profile=` | Draft outage briefs with fallback workarounds, pending human approval |
| `POST` | `/api/outage/approve` | Human decision; writes a SHA-256 hash-chained receipt; external send stays blocked |
| `GET` | `/api/receipts/verify` | Full chain integrity check; reports any tampered row or broken link |
| `GET` | `/api/evals/latest` | Latest 50-case golden eval scorecard |

---

## Deterministic synthetic seed

`python scripts/seed_synthetic.py --reset` (and `POST /api/demo/reset`) rebuild the database from `random.Random(20261207)`. Two resets produce identical rows and identical receipt hashes.

| Table | Rows | Contents |
| :--- | ---: | :--- |
| `provider_endpoints` | 9 | 3 upstreams x 3 profiles |
| `routing_policies` | 9 | 3 per profile: breaker thresholds, retry caps, cost ceilings |
| `request_traces` | 300 | 100 per profile: latency tails, 429 bursts, SSE drops, 400 payload faults, 504 timeouts, retry cost spikes |
| `sse_frame_logs` | 40 | Frame timestamps with TTFT, inter-token deltas, premature EOF, keepalive drop, malformed JSON deltas |
| `failover_events` | 24 | Linked to faulty traces, with recovery time and policy compliance |
| `cost_guard_alerts` | 9 | Observed vs ceiling $/1M and the action taken |
| `eval_episodes` | 120 | 40 per profile: predicted probability, binary outcome, latency, schema adherence |
| `incident_updates` | 6 | 2 outage scenarios per profile, drafted and pending approval |
| `audit_receipts` | 6 | Genesis-anchored SHA-256 chain (genesis = 64 zeros) |

All emails use RFC 2606 reserved domains (`.example`, `.invalid`). No personal data, no real customer data.

---

## Statistical method

| Quantity | Definition |
| :--- | :--- |
| Brier score | `BS = mean((p_i - y_i)^2)` |
| Reference (climatology) | `BS_ref = mean((y_bar - y_i)^2)`; guarded when `BS_ref == 0` |
| Brier Skill Score | `BSS = 1 - BS / BS_ref` |
| Wilson 95% CI | score interval for `(k, n)` with `z = 1.959963984540054` |
| Pass@1 / Pass@3 / Pass^3 | single-shot success, at-least-one-of-3, all-3 stability |
| Reliability diagram | 5 equal-width bins with mean predicted, observed frequency, count, and per-bin Wilson 95% CI |

The release gate passes when `BSS >= 0.50` and JSON schema adherence `>= 0.95`.

---

## 50-case golden eval gate

`evals/golden.jsonl` holds 50 labeled cases. `evals/run_eval.py` runs every case through the real backend services (no canned results), writes `evals/results/latest.json`, and exits non-zero if any threshold fails.

| Category | Cases |
| :--- | ---: |
| 3-way fault isolation (5 client, 5 gateway, 5 upstream) | 15 |
| SSE / 429 / 502 / 504 header and frame diagnostics, including repro secret scrubbing | 15 |
| Failover and cost-guard policy compliance | 10 |
| Exact BSS and Wilson 95% CI math against analytic ground truth | 10 |

| Threshold | Gate |
| :--- | :--- |
| `fault_attribution_accuracy` | `>= 0.96` |
| `failover_policy_compliance` | `== 1.00` |
| `calibration_math_error` | `< 0.001` |
| `secret_header_leak_rate` | `== 0.00` |

**Current scorecard (seed 20261207):** 50/50 cases pass (Wilson 95% CI 0.9287-1.0). Fault attribution 1.00, failover compliance 1.00, calibration math error 0.0, secret leak rate 0.00.

| Profile | Brier Skill Score | Accuracy (Wilson 95% CI) | Schema adherence | Release gate |
| :--- | ---: | :--- | ---: | :--- |
| `openrouter-multi-provider` | 0.708 | 0.950 (0.835-0.986) | 0.975 | PASS |
| `deepgram-realtime-voice` | 0.680 | 0.950 (0.835-0.986) | 0.975 | PASS |
| `talkdesk-agent-eval-gate` | 0.440 | 0.875 (0.739-0.945) | 0.925 | BLOCK (shows the gate stopping a release) |

---

## Developer commands

```bash
python scripts/seed_synthetic.py --reset      # deterministic re-seed
pytest backend/tests -v                       # unit + API tests
python evals/run_eval.py --save-baseline      # 50-case eval gate (+ baseline snapshot)
python scripts/generate_svg_diagram.py        # regenerate docs/architecture.svg (add --check in CI)
python scripts/check_confidentiality.py       # zero-PII / secret / personal-URL gate
```

CI (`.github/workflows/ci.yml`) runs the confidentiality gate, pytest, the eval gate, the SVG freshness check, the frontend build, and Playwright E2E against the live API.

---

## Security and zero-PII guarantees

- **Zero keys, zero login.** `APP_LLM_MODE=mock` simulates every upstream locally; nothing leaves the machine.
- **RFC 2606 only.** All synthetic identities use `.example` or `.invalid` domains.
- **Secret scrubbing.** Repro exports replace `Authorization`, `X-API-Key`, `Cookie`, `Set-Cookie`, `Proxy-Authorization`, `Bearer ...`, `sk-...` and `api_key=...` values with `<REDACTED_API_KEY>`, then re-scan their own output and report `secret_leak_check: "PASS"` only when nothing survives.
- **Human approval gate.** Outage briefs are drafts until a named human approves them. Every response carries `external_send_blocked: true` and `delivery_mode: "local_signed_receipt_only"`. There are no autonomous external sends.
- **Tamper-evident receipts.** Each decision is hashed as SHA-256 over canonical JSON (`sort_keys=True`, compact separators) plus `prev_receipt_hash`, starting from a 64-zero genesis hash. `GET /api/receipts/verify` recomputes the whole chain and lists any broken link.
- **Confidentiality CI gate.** `scripts/check_confidentiality.py` blocks non-RFC 2606 emails, real secret formats, banned vendor and internal-marker strings, personal profile URLs, and local home-directory paths.

---

## Repository layout

```
backend/app/            FastAPI app, DB layer (SQLite + PostgreSQL 16), services
backend/tests/          pytest suites
profiles/               declarative scenario profiles (JSON)
scripts/                seeder, SVG generator, confidentiality gate
evals/                  golden.jsonl, run_eval.py, results/
frontend/               React SPA (Vite build served by run.py or nginx)
e2e/                    Playwright multi-viewport suite
docs/                   architecture, blueprint, security, walkthrough, architecture.svg
run.py                  one-command local launcher
docker-compose.yml      db + api + web
```

## License

MIT. See `LICENSE`.
