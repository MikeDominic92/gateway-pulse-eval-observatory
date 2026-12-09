# 90-second walkthrough

| Time | Action | What to point at |
| :--- | :--- | :--- |
| 0 to 15s | Open the demo on the default preset `openrouter-multi-provider`. | The 44px bezel bar, provider health dots, and the Telemetry Matrix: latency density heatmap beside the health and cost-guard matrix (TTFT, P50/P95/P99 ms, 429 %, circuit, `$/1M`). |
| 15 to 30s | Press `Ctrl+Enter` (`Simulate 429 Failover`). | Breaker opens on α; β takes over before the first token; a row lands in the event log. Switch to `Attempt Waterfall` to see both attempts on one time axis. |
| 30 to 45s | Click a slow band in the heatmap. | BubbleUp bars compare the selection with the baseline by provider, status code, model and region. |
| 45 to 60s | In the SSE dock, flip `OpenRouter HTTP 200 Mid-Stream Error`, then `Mid-UTF-8 Split`. | Verdict `FAILOVER BLOCKED (POST-FIRST-TOKEN)`; zero `U+FFFD` in the decoded transcript; inter-frame gap timer. |
| 60 to 75s | Open `Wilson & BSS Lab`, enter `0.9, 0.1` and `1, 0`, then load the 1,170-run reference cohort. | `BSS 0.9600`, then `BSS 0.708` with the reliability diagram and Wilson whiskers. |
| 75 to 90s | Open `Repro & Supply-Chain`, paste `litellm==1.82.8`. Press F5, then `Lab & Evals` → `Reset Demo`. | Compromised version flagged with the `<= 1.106.2` pin and key rotation; state survives reload; reset returns to seed 20261207. |

Closing line: 50/50 golden evals, 0.00% secret leak rate, 100% failover policy compliance, all quoted from `claims.json`.
