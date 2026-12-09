// Deterministic three-way fault isolation for pasted raw SSE bodies, HTTP status lines
// and gateway error payloads, plus a scrubbed curl / stdlib Python repro generator.
import { parseAll } from "./sseParser";
import { countReplacement } from "./sseSimulator";

export type Verdict = "CLIENT" | "GATEWAY" | "UPSTREAM" | "NONE";

export interface Finding {
  sev: "ok" | "warn" | "crit";
  text: string;
}

export interface Diagnosis {
  verdict: Verdict;
  code: string;
  summary: string;
  findings: Finding[];
  events: number;
  comments: number;
  discarded: boolean;
  empty: boolean;
}

const MAX_INPUT = 20000;

export const RAW_SAMPLES: Record<string, { label: string; text: string }> = {
  midStream: {
    label: "HTTP 200 mid-stream error",
    text: [
      "HTTP/1.1 200 OK",
      "content-type: text/event-stream",
      "",
      'data: {"choices":[{"index":0,"delta":{"content":"Checking"},"finish_reason":null}]}',
      "",
      'data: {"choices":[{"index":0,"delta":{"content":" provider"},"finish_reason":null}]}',
      "",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"error"}],"error":{"code":502,"message":"upstream provider reset the stream"}}',
      "",
    ].join("\n"),
  },
  zdr: {
    label: "503 zdr + only",
    text: [
      "HTTP/1.1 503 Service Unavailable",
      "",
      '{"error":{"code":503,"message":"no provider meets routing requirements"}}',
      "",
      "# request body",
      '{"model":"router-fast-v2","stream":true,"provider":{"zdr":true,"only":["provider-gamma"]},"messages":[{"role":"user","content":"ping"}]}',
    ].join("\n"),
  },
  burst429: {
    label: "429 Retry-After",
    text: ["HTTP/1.1 429 Too Many Requests", "retry-after: 4", "x-upstream-provider: provider-beta", "authorization: Bearer sk-demo-4f9a8c7d6e5b4a3c2d1e", "", '{"error":{"code":429,"type":"rate_limited"}}'].join("\n"),
  },
  noSpace: {
    label: "data:[DONE] no space",
    text: ['data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}', "", 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}', "", "data:[DONE]", ""].join("\n"),
  },
  truncated: {
    label: "Truncated EOF",
    text: [": ping", "", 'data: {"choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}', "", 'data: {"choices":[{"index":0,"delta":{"content":" tail"'].join("\n"),
  },
};

function statusOf(text: string): number | null {
  const m = /HTTP\/\d(?:\.\d)?\s+(\d{3})/i.exec(text) ?? /"(?:code|status)"\s*:\s*(\d{3})\b/.exec(text) ?? /^status:\s*(\d{3})\b/im.exec(text);
  return m ? Number(m[1]) : null;
}

function dx(verdict: Verdict, code: string, summary: string, findings: Finding[], base: Pick<Diagnosis, "events" | "comments" | "discarded">): Diagnosis {
  return { verdict, code, summary, findings, ...base, empty: false };
}

export function diagnoseRaw(input: string): Diagnosis {
  const findings: Finding[] = [];
  if (input.trim() === "") {
    return { verdict: "NONE", code: "EMPTY", summary: "Paste a raw SSE body, an HTTP status line or a gateway error payload.", findings, events: 0, comments: 0, discarded: false, empty: true };
  }
  let text = input;
  if (text.length > MAX_INPUT) {
    text = text.slice(0, MAX_INPUT);
    findings.push({ sev: "warn", text: `Input truncated to the first ${MAX_INPUT.toLocaleString("en-US")} characters for analysis.` });
  }
  const fffd = countReplacement(text);
  if (fffd) findings.push({ sev: "warn", text: `${fffd} U+FFFD replacement character${fffd === 1 ? "" : "s"} already present: something upstream decoded chunks without { stream: true }.` });

  let body = text.replace(/^HTTP\/\d(?:\.\d)?\s+\d{3}[^\n]*\n(?:[A-Za-z0-9-]+:[^\n]*\n)*\n?/i, "");
  // Pasted logs usually lose the final blank line; a body that still ends on a line
  // terminator is treated as complete. No terminator at all is a real truncated EOF.
  if (/[^\r\n](?:\r\n|\n|\r)$/.test(body)) body += "\n";
  const { events, comments, discarded } = parseAll(body);
  const base = { events: events.length, comments: comments.length, discarded: discarded !== null };
  const status = statusOf(text);
  const lower = text.toLowerCase();

  // 1. Client-side contradictions and request faults.
  const zdr = /"zdr"\s*:\s*true|zdr\s*[:=]\s*true/i.test(text);
  const only = /"only"\s*:\s*\[([^\]]*)\]/i.exec(text);
  if (lower.includes("no provider meets routing requirements") || (status === 503 && zdr && only)) {
    findings.push({ sev: "crit", text: "Routing constraints are unsatisfiable: zdr: true plus provider.only leaves zero eligible endpoints." });
    if (only) findings.push({ sev: "warn", text: `provider.only = [${only[1].trim()}]; none of these lanes offers zero data retention.` });
    findings.push({ sev: "ok", text: "Gateway answered correctly with 503 before contacting any upstream. Fix the request, not the provider." });
    return dx("CLIENT", "ROUTING_REQUIREMENTS_UNSATISFIABLE", "503 \"no provider meets routing requirements\" is caused by the request's own zdr + only combination.", findings, base);
  }
  if (status !== null && [400, 401, 403, 404, 413, 415, 422].includes(status)) {
    findings.push({ sev: "crit", text: `HTTP ${status} is a request-side rejection; retries and failover will fail identically.` });
    return dx("CLIENT", `CLIENT_HTTP_${status}`, `HTTP ${status}: the request is malformed or unauthorized. Do not fail over.`, findings, base);
  }

  // 2. Explicit gateway and upstream status codes.
  const gatewayMarker = /x-gateway|gateway timeout|idle timeout|proxy_read_timeout|upstream timed out/i.test(text);
  if (status === 504 || (status === 502 && gatewayMarker)) {
    findings.push({ sev: "crit", text: `HTTP ${status} emitted by the gateway hop while the upstream was still connected or never answered within its timeout.` });
    return dx("GATEWAY", `GATEWAY_HTTP_${status}`, `HTTP ${status} originated at the gateway: raise the streaming timeout or hedge earlier.`, findings, base);
  }
  if (status === 429) {
    const ra = /retry-after:\s*(\d+)/i.exec(text);
    findings.push({ sev: "crit", text: `Upstream rate limit (429)${ra ? ` with Retry-After: ${ra[1]} s` : " without Retry-After"}.` });
    findings.push({ sev: "ok", text: "Pre-first-token: failover to a lane under the cost ceiling is safe; honor Retry-After before re-probing." });
    return dx("UPSTREAM", "UPSTREAM_429_RATE_LIMIT", "Upstream provider is shedding load. Trip the breaker and fail over before the first token.", findings, base);
  }

  // 3. Stream-content faults.
  let tokens = 0;
  let midError: string | null = null;
  let malformed = 0;
  let done = false;
  let noSpace = false;
  for (const e of events) {
    if (e.data === "[DONE]") {
      done = true;
      if (e.noSpace) noSpace = true;
      continue;
    }
    try {
      const j = JSON.parse(e.data) as { choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>; error?: { message?: string } };
      const c = j.choices?.[0];
      if (c?.finish_reason === "error" || (j.error && !c?.delta?.content)) {
        midError = j.error?.message ?? "finish_reason error";
        break;
      }
      if (c?.delta?.content) tokens += 1;
    } catch {
      malformed += 1;
    }
  }
  if (midError !== null) {
    if (tokens > 0) {
      findings.push({ sev: "crit", text: `finish_reason "error" after ${tokens} token${tokens === 1 ? "" : "s"} on an HTTP 200 stream (${midError}).` });
      findings.push({ sev: "warn", text: "FAILOVER BLOCKED (POST-FIRST-TOKEN): replaying on another lane would duplicate text and double-bill." });
      return dx("UPSTREAM", "MID_STREAM_ERROR_POST_FIRST_TOKEN", "Upstream failed mid-stream after the first token. Surface the error to the client; do not fail over.", findings, base);
    }
    findings.push({ sev: "crit", text: `Error frame before any token (${midError}).` });
    findings.push({ sev: "ok", text: "Pre-first-token: failover is still safe." });
    return dx("UPSTREAM", "UPSTREAM_ERROR_PRE_FIRST_TOKEN", "Upstream errored before the first token; fail over.", findings, base);
  }
  if (malformed) {
    findings.push({ sev: "crit", text: `${malformed} data frame${malformed === 1 ? "" : "s"} carried JSON that does not parse.` });
    return dx("UPSTREAM", "UPSTREAM_MALFORMED_DELTA", "Upstream emitted malformed JSON deltas.", findings, base);
  }
  if (discarded !== null) {
    findings.push({ sev: "crit", text: "Body ended without a terminating blank line: the incomplete trailing event is discarded per WHATWG §9.2." });
    findings.push({
      sev: comments.length ? "ok" : "warn",
      text: comments.length
        ? `${comments.length} ": ping" keepalive comment${comments.length === 1 ? "" : "s"} seen: quiet windows stay under 60 s Nginx / 100 s edge idle timeouts.`
        : 'No ": ping" keepalives: a silent stream longer than 60 s (Nginx) or 100 s (edge) gets cut.',
    });
    return dx("GATEWAY", "TRUNCATED_EOF", "Stream truncated mid-event by an intermediary closing the socket.", findings, base);
  }
  if (done && noSpace) {
    findings.push({ sev: "warn", text: "data:[DONE] has no space after the colon. Valid per §9.2 and parsed here, but startsWith(\"data: \") loggers drop it." });
    return dx("GATEWAY", "DONE_NO_SPACE_TELEMETRY_DROP", "Client completed, telemetry did not: an edge rewrite removed the space in the terminal frame.", findings, base);
  }
  if (done) {
    findings.push({ sev: "ok", text: `${events.length} events parsed, terminal [DONE] present, ${tokens} content token${tokens === 1 ? "" : "s"}.` });
    return dx("NONE", "CLEAN_STREAM", "Clean stream. No fault on any layer.", findings, base);
  }
  if (status !== null && status >= 500) {
    findings.push({ sev: "crit", text: `HTTP ${status} without gateway markers: attributed to the upstream provider.` });
    return dx("UPSTREAM", `UPSTREAM_HTTP_${status}`, `Upstream returned HTTP ${status}.`, findings, base);
  }
  if (events.length === 0) {
    findings.push({ sev: "warn", text: "No SSE events and no recognised status line in the input." });
    return dx("NONE", "UNRECOGNISED_INPUT", "Nothing to attribute yet: paste raw `data:` frames or an HTTP status line.", findings, base);
  }
  findings.push({ sev: "warn", text: "Stream has events but no terminal [DONE]; it may still be open." });
  return dx("NONE", "STREAM_OPEN", "Stream incomplete but not faulted.", findings, base);
}

// ------------------------------------------------------------------ repro export

const SECRET_PATTERNS = [/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, /\bsk-[A-Za-z0-9_-]{8,}/g, /(api[_-]?key["'\s:=]+)[A-Za-z0-9._-]{8,}/gi];
export const REDACTED = "<REDACTED_API_KEY>";

export function findSecrets(text: string): string[] {
  const out = new Set<string>();
  for (const rx of SECRET_PATTERNS) {
    for (const m of text.matchAll(rx)) {
      const v = m[0].replace(/^Bearer\s+/i, "").replace(/^api[_-]?key["'\s:=]+/i, "");
      if (v.length >= 6) out.add(v);
    }
  }
  return [...out];
}

export interface StreamRepro {
  curl: string;
  python: string;
  pythonLines: number;
  secretsFound: number;
  secret_leak_check: "PASS" | "FAIL";
}

export function buildStreamRepro(input: string, model: string, endpoint = "/v1/chat/completions"): StreamRepro {
  const only = /"only"\s*:\s*\[([^\]]*)\]/i.exec(input);
  const zdr = /"zdr"\s*:\s*true/i.test(input);
  const providers = only
    ? only[1]
        .split(",")
        .map((s) => s.replace(/["'\s]/g, ""))
        .filter((s) => /^[a-z0-9._-]{1,40}$/i.test(s))
    : [];
  const body: Record<string, unknown> = { model, stream: true, messages: [{ role: "user", content: "ping" }] };
  if (zdr || providers.length) body.provider = { ...(zdr ? { zdr: true } : {}), ...(providers.length ? { only: providers } : {}) };
  const json = JSON.stringify(body);
  const url = `https://gateway.example${endpoint}`;
  const curl = [
    `curl --no-buffer -sS ${url} \\`,
    "  -H 'Content-Type: application/json' \\",
    "  -H 'Accept: text/event-stream' \\",
    '  -H "Authorization: Bearer $GATEWAY_API_KEY" \\',
    `  --data '${json}'`,
  ].join("\n");
  const py = [
    "#!/usr/bin/env python3",
    '"""GatewayPulse stream repro, stdlib only. Secrets scrubbed: export GATEWAY_API_KEY first."""',
    "import json, os, time, urllib.request",
    `URL = "${url}"`,
    `BODY = json.loads(${JSON.stringify(json)})`,
    `HEADERS = {"Content-Type": "application/json", "Accept": "text/event-stream", "Authorization": "Bearer " + os.environ.get("GATEWAY_API_KEY", "${REDACTED}")}`,
    'req = urllib.request.Request(URL, data=json.dumps(BODY).encode(), method="POST", headers=HEADERS)',
    "t0, first, events = time.perf_counter(), None, 0",
    "with urllib.request.urlopen(req, timeout=120) as resp:",
    '    print("HTTP", resp.status, resp.headers.get("content-type"))',
    "    for raw in resp:",
    '        line = raw.decode("utf-8").rstrip("\\r\\n")',
    '        if not line.startswith("data:"):',
    "            continue",
    '        data, events = line[5:].removeprefix(" "), events + 1',
    "        first = first or (time.perf_counter() - t0) * 1000",
    '        if data == "[DONE]" or \'"finish_reason":"error"\' in data.replace(" ", ""):',
    '            kind = "done" if data == "[DONE]" else "mid-stream error: do not fail over"',
    "            print(f\"{kind} events={events} ttft_ms={first:.1f} space_after_colon={line.startswith('data: ')}\")",
    "            break",
  ].join("\n");
  const secrets = findSecrets(input);
  const leaked = secrets.some((s) => curl.includes(s) || py.includes(s));
  return { curl, python: py, pythonLines: py.split("\n").length, secretsFound: secrets.length, secret_leak_check: leaked ? "FAIL" : "PASS" };
}
