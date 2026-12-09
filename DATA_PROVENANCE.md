# Data provenance

Everything GatewayPulse displays or tests against is synthetic and reproducible from one seed.

| Source | Generator | Seed | Notes |
| :--- | :--- | :--- | :--- |
| Backend demo database | `backend/app/seed.py` via `scripts/seed_synthetic.py --reset` | `random.Random(20261207)` | 300 traces, 40 SSE frame logs, 24 failover events, 120 eval episodes, 9 cost-guard alerts, 6 outage drafts; identical rows and receipt hashes on every reset |
| Browser demo state | frontend seed module | `mulberry32(20261207)` | SSE runs replay byte for byte from `{ seed, scenario, knobs }` |
| Golden eval suite | `evals/build_golden.py` → `evals/golden.jsonl` | fixed | 50 hand-labelled cases; expectations are analytic, not recorded from a model |
| Reference cohort | `golden/reference_cohort.json` | `20261207` | 1,170 synthetic runs in 10 bins (`mean_predicted`, `count`, `positives`); Kahan-summed BSS is `0.7080` |
| Sanity fixture | `backend/tests/test_claims_parity.py` | none | predictions `[0.9, 0.1]` vs outcomes `[1, 0]` → `BSS 0.9600` |

## What is not real

- **Providers.** `provider-alpha`, `provider-beta` and `provider-gamma` (shown as α, β, γ) are simulated upstreams. Latencies, 429 bursts and prices are drawn from the seed.
- **People and tenants.** Every email and hostname uses RFC 2606 reserved names (`*.example`, `*.invalid`).
- **Cohorts.** The 120 calibration episodes and the 1,170-run reference cohort are generated, not collected from a deployed model.
- **Preset slugs.** `openrouter-multi-provider`, `deepgram-realtime-voice` and `talkdesk-agent-eval-gate` are public query presets (`?profile=<slug>`) named after the class of system they model. They carry no data from those systems.

## Public behaviours modelled

The fault knobs reproduce documented, public protocol behaviour: WHATWG HTML §9.2 event-stream parsing, HTTP 429 `Retry-After`, the rule that a gateway may only fail over before the first streamed token, proxy idle timeouts (Nginx `proxy_read_timeout` default 60s, 100s edge idle timeouts), and the publicly disclosed LiteLLM `1.82.7`, `1.82.8` and `1.107.0` supply-chain releases.
