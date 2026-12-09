# PRODUCT.md: GatewayPulse

## 1. Product Purpose

GatewayPulse (`gateway-pulse-eval-observatory`) is a standalone production control plane for Multi-Provider LLM Telemetry, Streaming SSE Failover, Eval Calibration, and Cost-Guard Observatory.
It runs with zero login and zero paid API keys, ships deterministic zero-PII synthetic data (`seed=20261207`), enforces mandatory human approval gates with SHA-256 audit receipts, and includes a live interactive Architecture and Proof Graph view plus an exportable high-resolution architecture card for executive and hiring-team sharing.

## 2. Declarative Scenario Profile Engine (Zero Code Forks)

A top-bar Profile Switcher and URL query parameter (`?profile=<preset-id>`) switch presets in under 1 second:

| Preset ID | Domain Archetype | Primary Demo Workflow |
| :--- | :--- | :--- |
| `openrouter-multi-provider` | LLM Marketplace Router (OpenRouter) | Upstream 429 burst with circuit-breaker fallback, mid-stream SSE EOF on provider-beta, strict JSON schema tool-call fault. |
| `deepgram-realtime-voice` | Real-Time Voice AI API (Deepgram CSE) | High TTFT latency spike on edge node, WebSocket/SSE keepalive drop, audio payload HTTP 400 mismatch. |
| `talkdesk-agent-eval-gate` | Applied AI Contact Center (Talkdesk) | Runaway retry loop tripling token spend, silent provider latency drift, calibrated eval release blocker. |

## 3. Non-Negotiable Product Invariants

* **Zero-Key Instant Boot:** Starts cleanly with `python run.py` (SQLite) or `docker compose up` (PostgreSQL 16 + `pgvector`) in deterministic `mock` mode.
* **Zero Confidential Leakage:** Uses RFC 2606 safe domains (`.invalid`, `.example`) only. Zero real employer data, zero employer AI vendor names, and zero hidden personal URLs.
* **Statistical Evaluation Gate:** `evals/golden.jsonl` contains 50 labeled cases enforcing `fault_attribution_accuracy >= 0.96`, `failover_policy_compliance == 1.00`, `calibration_math_error < 0.001`, `secret_header_leak_rate == 0.00`.
