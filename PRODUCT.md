# GatewayPulse product brief

## Purpose

An observatory for teams running LLM traffic across several upstream providers. During an incident it answers three questions:

1. **Which layer failed?** Client payload, gateway hop or upstream provider, with a deterministic verdict and the evidence behind it.
2. **Did the gateway follow policy?** Breakers, retry caps, `$/1M` cost ceilings, and the rule that failover happens only before the first token.
3. **Can the eval numbers be trusted?** Kahan-summed Brier Skill Score, Wilson 95% intervals and reliability bins that gate a release.

## Surfaces

- **44px bezel bar.** Provider health dots, preset selector, `Simulate 429 Failover (Ctrl+Enter)`, mode pills, and the `Lab & Evals` popover (Reset Demo, Export State, Import State, golden eval summary).
- **Telemetry Matrix.** Latency density heatmap with BubbleUp selection, plus the multi-provider health and cost-guard matrix.
- **Attempt Waterfall.** Every attempt of a request on one time axis, with breaker and failover decisions marked.
- **Wilson & BSS Lab.** Editable cohorts, reliability diagram, release gate, 1,170-run reference cohort.
- **Repro & Supply-Chain.** Scrubbed `curl --no-buffer` and 20-line Python repro; lockfile check for compromised LiteLLM releases.
- **SSE dock.** Bottom dock with raw frames, gap timers and 5 fault knobs.

## Query presets

| Slug | Domain archetype |
| :--- | :--- |
| `openrouter-multi-provider` | Multi-Provider LLM Gateway |
| `deepgram-realtime-voice` | Real-Time Voice AI Platform |
| `talkdesk-agent-eval-gate` | Contact-Center AI Agent Assist |

## Invariants

- Boots with no login and no API keys, in the browser (`VITE_APP_MODE=browser`) or locally (`python run.py`, `docker compose up --build --wait`).
- Synthetic data only, seed `20261207`, RFC 2606 domains.
- Golden gate thresholds: `fault_attribution_accuracy >= 0.96`, `failover_policy_compliance == 1.00`, `calibration_math_error < 0.001`, `secret_header_leak_rate == 0.00`.
- Every published number comes from `claims.json` and is checked against the eval output in CI.
