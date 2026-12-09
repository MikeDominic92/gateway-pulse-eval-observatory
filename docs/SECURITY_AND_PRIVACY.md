# Security and privacy contract

- **Synthetic data only.** Generated from seed `20261207` (`random.Random` in the backend, `mulberry32` in the browser). Identities use RFC 2606 `.example` and `.invalid` domains. See [DATA_PROVENANCE.md](../DATA_PROVENANCE.md).
- **No keys, no egress.** The backend runs in `mock` mode. The browser build makes no `/api/*` calls; CSP `connect-src 'self'` turns any stray request into a visible failure.
- **Local persistence only.** `localStorage` key `gatewaypulse:v1:state` and IndexedDB `gatewaypulse-observatory-v1` stay in the visitor's browser profile until `Reset Demo` or eviction. Nothing is uploaded.
- **Scrubbed repros.** Secret headers and token-shaped values are replaced before export, and the export is re-scanned. Golden suite leak rate: `0.00%`.
- **Human approval gate.** No autonomous external sends or production writes. Each decision appends a SHA-256 receipt; `GET /api/receipts/verify` recomputes the chain.
- **CI gates.** `scripts/check_confidentiality.py` (emails, secrets, personal URLs, home paths, vendor and attribution strings) and `scripts/check_slop.py` (rank strings, banned copy, font names, dashes in docs prose).

Disclosure: [SECURITY.md](../SECURITY.md).
