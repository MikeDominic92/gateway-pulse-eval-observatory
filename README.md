# GatewayPulse

Tells you which layer broke an LLM stream (client, gateway or upstream provider) and proves the gateway only failed over before the first token, so a mid-stream error never turns into duplicate tokens or a double bill: <!-- claim:eval_pass -->50/50<!-- /claim --> golden evals, <!-- claim:secret_leak_rate -->0.00%<!-- /claim --> secret leak rate, <!-- claim:policy_compliance -->100%<!-- /claim --> failover policy compliance.

[![CI](https://img.shields.io/github/actions/workflow/status/MikeDominic92/gateway-pulse-eval-observatory/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/MikeDominic92/gateway-pulse-eval-observatory/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-047857?style=flat-square)](./LICENSE)
[![Golden evals 50/50](https://img.shields.io/badge/golden%20evals-50%2F50-047857?style=flat-square)](./golden/results.json)
[![Live demo](https://img.shields.io/badge/live%20demo-URL%20in%20About-0F172A?style=flat-square)](https://github.com/MikeDominic92/gateway-pulse-eval-observatory)

[Live Browser Demo](https://github.com/MikeDominic92/gateway-pulse-eval-observatory) · [30-Second Test](#30-second-browser-test) · [3-Minute Local Verify](#3-minute-local-verification) · [Architecture](./docs/ARCHITECTURE.md) · [Engineering Decisions](#engineering-decisions--tradeoffs)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/arch-dark.png">
  <img alt="Request path: client, gateway cost guard, provider alpha attempt, 429 and circuit breaker, failover to the next healthy provider before the first token, WHATWG SSE consumer, then telemetry, calibration lab and SHA-256 receipt chain" src="./docs/arch-light.png" width="760">
</picture>

> [!NOTE]
> Runs in your browser on synthetic RFC 2606 data, seed 20261207, no login, no API keys. The full FastAPI + SQLite/PostgreSQL 16 backend and test suite live in this repo. The live demo URL is in this repo's About field.

## 30-Second Browser Test

1. Open the live demo (URL in the repo About field). The dark telemetry deck paints already seeded from `20261207`; there is no login wall.
2. Click `Simulate 429 Failover (Ctrl+Enter)` in the top bar. The breaker opens on provider α, the gateway fails over before the first token to the next lane whose breaker is closed and whose $/1M sits under the ceiling, and a new row appears in the event log while the dock streams the attempt frame by frame.
3. In the bottom SSE dock, flip the `OpenRouter HTTP 200 Mid-Stream Error` knob and watch the verdict read `FAILOVER BLOCKED (POST-FIRST-TOKEN)`. Open `Wilson & BSS Lab`, type predictions `0.9, 0.1` and outcomes `1, 0`: the lab shows `BSS 0.9600`. Press F5 and the state is still there. Open `Lab & Evals` and click `Reset Demo` to return to seed 20261207.

## 3-Minute Local Verification

```bash
git clone https://github.com/MikeDominic92/gateway-pulse-eval-observatory.git && cd gateway-pulse-eval-observatory
python -m venv .venv && . .venv/bin/activate && pip install -r backend/requirements.txt
python -m pytest backend/tests -q -rs        # services, API, golden evals, claims parity
python evals/run_eval.py                     # 50-case gate; writes evals/results/latest.json and golden/results.json
python scripts/check_confidentiality.py      # no PII, secrets, personal URLs or home paths
(cd frontend && npm ci && VITE_APP_MODE=browser npm run build)
(cd e2e && npm ci && npx playwright test)
docker compose up --build --wait             # optional: PostgreSQL 16 + FastAPI + web
```

`make verify` runs the Python gates, the diagram freshness check and the browser build in one go. Expected output, quoted from `golden/results.json` and checked by `backend/tests/test_claims_parity.py`:

<!-- metrics:start -->
```text
$ python -m pytest backend/tests -q -rs
128 passed

$ python evals/run_eval.py | tail -8
golden evals       50/50 pass (Wilson 95% CI [0.9287, 1.0000])
secret leak rate   0.00%
policy compliance  100%
fault attribution  100%
calibration error  0.000000
eval BSS           0.6084 over 120 episodes
reference cohort   BSS 0.708 over 1,170 runs (10 bins)
sanity vector      BSS 0.9600 for [0.9, 0.1] vs [1, 0]
```
<!-- metrics:end -->

Every number above lives once in [`claims.json`](./claims.json). The README, the browser UI and the diagram footer read from it, and the parity test fails CI if any of them drifts from what `evals/run_eval.py` computes. Re-running the gate is byte-stable (`generated_at` is pinned to the seed date or `SOURCE_DATE_EPOCH`), so it never dirties the tree.

## Engineering Decisions & Tradeoffs

Rejected alternatives:

- **Native `EventSource`.** GET only, no request body, no custom headers, and it hides the HTTP status and response headers. A chat completion is a POST with a JSON body, and gating failover on "has the first token arrived" needs the status and every byte. The consumer is `fetch()` plus a WHATWG §9.2 line parser over `response.body`.
- **MSW or a service worker mock.** It would intercept `fetch` in a second execution context and need its own lifecycle and scope rules. The browser build instead feeds an in-process `new Response(new ReadableStream(...))` into the exact same consumer parser the live path uses, so the simulator cannot pass while the real parser fails.
- **Whole app state in `localStorage`.** Synchronous, string-only, about 5 MB, and a quota error loses the write. Small prefs and the active scenario go to one versioned `localStorage` key; SHA-256 receipts go to IndexedDB through `idb` with `{ durability: "strict" }` so an approved receipt survives a crash.

Production failure modes the simulator reproduces and the parser handles:

- **Multi-byte UTF-8 split across chunks.** A 3-byte character arrives as 2 bytes, then 1. Decoding each chunk alone yields `U+FFFD`. The consumer keeps one `TextDecoder` and calls it with `{ stream: true }`; the `Mid-UTF-8 Byte Split` knob shows zero replacement characters next to the count a per-chunk decoder would have produced.
- **HTTP 200, then `finish_reason: "error"` after the first token.** The status line already said success and tokens already reached the user. Failing over now replays the prompt on another provider: duplicate tokens and a second bill. Failover is allowed only before the first token; after it the verdict is `FAILOVER BLOCKED (POST-FIRST-TOKEN)`.
- **`data:[DONE]` with no space after the colon.** Valid per WHATWG §9.2 (one optional leading space is stripped), so the stream completes, but log pipelines that match `startsWith("data: ")` silently drop the terminator and record an unfinished stream.
- **Truncated EOF without a trailing blank line.** The last event was never dispatched. Per the spec the incomplete trailing event is discarded, not guessed at; the dock attributes it to the hop that closed the socket (GATEWAY) and shows the discarded bytes.
- **Idle proxies cutting quiet streams.** A long tool call can go silent longer than Nginx's default 60s `proxy_read_timeout` or a 100s edge idle timeout. `: ping` comment frames keep the connection warm and are ignored by the parser.
- **503 "no provider meets routing requirements".** Caused by contradictory routing such as `zdr: true` with an `only: [...]` list that contains no zero-data-retention provider. It is classified as a CLIENT config fault, not an upstream outage, so it never triggers failover.
- **Compromised LiteLLM releases.** The `Repro & Supply-Chain` lockfile check flags LiteLLM `1.82.7`, `1.82.8` and `1.107.0` (a `.pth` credential-theft hook) and recommends pinning `<= 1.106.2` and rotating every provider key the environment held.

Longer write-ups: [docs/DECISIONS.md](./docs/DECISIONS.md).

## Architecture

[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) covers the request path, the 3-way fault isolator, the calibration math (Kahan-summed Brier, climatology reference, Wilson 95% CI with `z = 1.959963984540054`), the API contract, the browser-standalone mode and persistence. Design tokens and the visual system: [DESIGN.md](./DESIGN.md) and [tokens.json](./tokens.json). Data sources: [DATA_PROVENANCE.md](./DATA_PROVENANCE.md).

## Repo layout

```
backend/app/        FastAPI app, SQLite + PostgreSQL 16 layer, gateway / SSE / calibration services
backend/tests/      pytest suites, including claims parity
evals/              golden.jsonl (50 cases), run_eval.py, results/latest.json
golden/             reference_cohort.json (1,170 runs), results.json (CI output)
profiles/           query presets selected with ?profile=<slug>
frontend/           React + Vite observatory; VITE_APP_MODE=browser runs with no backend
e2e/                Playwright suite
scripts/            seeder, diagram generator + PNG renderer, confidentiality and copy gates
docs/               architecture, decisions, walkthrough, diagrams
claims.json         single source of truth for every published metric
```

## License

MIT. See [LICENSE](./LICENSE). Security reports: [SECURITY.md](./SECURITY.md).
