# Engineering decisions

Each entry: what was chosen, what was rejected, and the failure that forced the choice.

## D1. `fetch()` + a WHATWG parser, not `EventSource`

**Chosen.** `fetch()` with a POST body, then a line parser over `response.body` that follows WHATWG HTML §9.2 (event stream interpretation).

**Rejected.** Native `EventSource`. It only issues GET, cannot send a JSON body or an `Authorization` header, and never exposes the HTTP status or response headers to script. It also reconnects on its own, which for a chat completion means a silent second request.

**Why it matters.** The failover rule depends on two facts `EventSource` hides: the status line (429, 503, or 200) and whether the first token has been delivered. Without both, post-first-token failover cannot be gated.

## D2. In-process `ReadableStream`, not MSW or a service worker

**Chosen.** The browser simulator builds `new Response(new ReadableStream(...))` from seeded chunks and passes it to the same consumer the live path uses.

**Rejected.** MSW or a hand-written service worker. Both intercept `fetch` from a second context with its own install, activate and scope lifecycle; a stale worker serves stale mocks after a deploy, and the parser under test would be fed by a different code path than production.

**Why it matters.** The fault knobs exist to prove the parser, so the parser must be the one that ships. Chunk boundaries are chosen by the simulator, which is how the mid-UTF-8 split is reproduced exactly.

## D3. `localStorage` for prefs, IndexedDB for receipts

**Chosen.** One versioned key `gatewaypulse:v1:state` for small state; IndexedDB `gatewaypulse-observatory-v1` through `idb` for runs and receipts, with `{ durability: "strict" }`. `BroadcastChannel("gatewaypulse-sync")` keeps tabs consistent on reset and import.

**Rejected.** Serialising everything into `localStorage`. It is synchronous on the main thread, string only, capped near 5 MB per origin, and a `QuotaExceededError` drops the write. Receipts are append-only evidence; losing the tail of a hash chain on a crash defeats the point.

**Guard rails.** Every `setItem` is wrapped; a quota or security error degrades to in-memory state with a visible notice. Parse or schema mismatch falls back to `structuredClone(SEED)`. Database connections close before `deleteDatabase()` so Reset never blocks on an open handle.

## D4. Kahan-summed Brier and an explicit "undefined" BSS

**Chosen.** Compensated summation for `BS` and `BS_ref`, climatology reference, and `BSS = 1 - BS / BS_ref` only when `BS_ref > 0`. Otherwise the lab prints "undefined (no outcome variance)".

**Rejected.** Naive left-to-right float sums, and returning `0` or `-inf` for zero variance. Naive sums over the 1,170-run cohort drift in the last digits between Python and the browser; a fabricated BSS for an all-pass cohort reads as a real score.

**Pinned values.** `[0.9, 0.1]` vs `[1, 0]` gives `BS 0.01`, `BS_ref 0.25`, `BSS 0.9600`. The reference cohort gives `BSS 0.7080`. Wilson uses `z = 1.959963984540054`; `n = 0` has no interval.

## D5. One `claims.json`, checked against the eval output

**Chosen.** Every published metric lives once in `claims.json`. `evals/run_eval.py` writes `evals/results/latest.json` and `golden/results.json` with identical bytes, and `backend/tests/test_claims_parity.py` asserts claims, results and the README metrics block agree.

**Rejected.** Hand-copied numbers in README, UI and diagram. They drift the first time a case is added.

**Determinism.** `generated_at` is the seed date unless `SOURCE_DATE_EPOCH` is set, so re-running the gate leaves `git status` clean.

## Failure modes handled

| Failure | Symptom | Handling |
| :--- | :--- | :--- |
| Multi-byte UTF-8 split across chunks | `U+FFFD` in the transcript | one `TextDecoder`, `decode(chunk, { stream: true })`, flush at EOF |
| HTTP 200, then `finish_reason: "error"` after the first token | retrying elsewhere duplicates tokens and bills twice | failover allowed only pre-first-token; verdict `FAILOVER BLOCKED (POST-FIRST-TOKEN)` |
| `data:[DONE]` with no space | stream completes, but `startsWith("data: ")` loggers drop the terminator | parser strips one optional space per §9.2; dock flags the log-pipeline trap |
| EOF with no trailing blank line | last event half-written | incomplete trailing event discarded, reported as upstream truncation |
| Quiet stream during a long tool call | proxy cuts it at Nginx 60s `proxy_read_timeout` or a 100s edge idle timeout | `: ping` keepalive comments every few seconds; gap timer in the dock shows the quiet window |
| 429 burst with `Retry-After` | retry storm, cost spike | honour `Retry-After`, open the breaker, fail over pre-first-token within the `$/1M` ceiling |
| 503 "no provider meets routing requirements" | looks like an outage | `zdr: true` plus an `only: [...]` list with no qualifying provider is a CLIENT config fault; no failover |
| 400 schema error | retry loop burns spend on every provider | classified `client`; no retry, no failover |
| Compromised LiteLLM `1.82.7`, `1.82.8`, `1.107.0` | `.pth` hook exfiltrates provider keys at interpreter start | lockfile check flags them; pin `<= 1.106.2` and rotate keys |
| Secrets in a shared repro | `Authorization`, `X-API-Key`, cookies pasted into a ticket | repro export scrubs them, re-scans its own output, reports `secret_leak_check: PASS` only when nothing survives |
