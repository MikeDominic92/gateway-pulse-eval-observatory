# Security policy

## Scope

GatewayPulse is a clean-room project. Every provider, tenant, request and outcome in it is synthetic, generated from seed `20261207`. No production system, customer record or employer data was used to build it, and nothing in the repo connects to a real LLM provider.

- **No secrets.** The backend runs in `APP_LLM_MODE=mock` and reads no API key. The browser build (`VITE_APP_MODE=browser`) makes no `/api/*` calls and its CSP allows `connect-src 'self'` only.
- **Synthetic data only.** Identities use RFC 2606 reserved domains (`.example`, `.invalid`). Provider names are the placeholders α, β, γ (`provider-alpha`, `provider-beta`, `provider-gamma`).
- **Repro scrubbing.** `POST /api/repro/export` and the browser repro panel replace `Authorization`, `X-API-Key`, `Cookie`, `Set-Cookie`, `Proxy-Authorization`, bearer tokens and `sk-...` style keys with `<REDACTED_API_KEY>`, then re-scan their own output. The golden suite holds the leak rate at `0.00%`.
- **Human gate.** Outage briefs stay drafts until a person approves them. Approval writes a SHA-256 hash-chained receipt; `external_send_blocked` is always `true`.
- **CI gates.** `scripts/check_confidentiality.py` blocks non-RFC 2606 emails, real token formats, personal profile URLs and local home paths. `scripts/check_slop.py` blocks rank strings and banned copy.

## Supported versions

Only the `main` branch is maintained.

## Reporting a vulnerability

Contact: `security@gatewaypulse.invalid`. The `.invalid` TLD never resolves, so in practice open a private security advisory at https://github.com/MikeDominic92/gateway-pulse-eval-observatory/security/advisories/new. Include the commit, the steps to reproduce and the impact. Please do not open a public issue for an unfixed problem. Expect an acknowledgement within 5 working days.
