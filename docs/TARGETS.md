# Query presets

Each preset is a public `?profile=<slug>` value. It selects thresholds, ceilings and the default fault; the code path is the same for all three.

| Domain archetype | Preset slug | What it exercises |
| :--- | :--- | :--- |
| Multi-Provider LLM Gateway | `openrouter-multi-provider` | 429 burst failover pre-first-token, mid-stream SSE EOF, strict JSON tool-call fault, scrubbed 20-line Python A/B repro |
| Real-Time Voice AI Platform | `deepgram-realtime-voice` | edge TTFT spike against a 300 ms SLA, keepalive drop on a quiet stream, audio payload 400 isolated as a client fault |
| Contact-Center AI Agent Assist | `talkdesk-agent-eval-gate` | retry storm capped by the `$/1M` cost guard, silent latency drift, BSS release gate that blocks (BSS 0.44 < 0.50) |
