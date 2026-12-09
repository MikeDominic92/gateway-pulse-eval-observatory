// Developer repro kit builders: executable cURL, stdlib Python retry/fallback snippet,
// plain-text status update, and a SHA-256 receipted trace export. Pure functions, no I/O
// except the explicit download helper. Never embeds real credentials: auth always comes
// from the GATEWAY_API_KEY environment variable on the operator's machine.
import { fallbackFor, PROVIDER_LABELS } from "./seed";
import { sha256Hex, type HashEngine } from "./sha256";
import type {
  CostGuardAlert,
  FailoverEvent,
  GuardConfig,
  IsolationVerdict,
  Outage,
  Profile,
  ProviderId,
  Trace,
} from "./types";

export interface ReproContext {
  profile: Profile;
  trace: Trace;
  guard: GuardConfig;
  verdict?: IsolationVerdict | null;
  failover?: FailoverEvent | null;
  costAlert?: CostGuardAlert | null;
  outage?: Outage | null;
  chainHead?: string | null;
}

const GATEWAY_ORIGIN = "https://gateway.example";
const LOW_COST: ProviderId = "provider-gamma";
const SENSITIVE_HEADER = /authorization|cookie|api[-_]?key|token|secret|password/i;

const LAYER_COPY: Record<string, string> = {
  client: "Client",
  gateway: "Gateway",
  upstream_provider: "Upstream provider",
};

/** Ordered provider route: pinned provider first, then its fallback, then the low-cost lane. */
export function routeOrder(trace: Trace): ProviderId[] {
  const pinned = trace.provider_id;
  const fallback = trace.fallback_provider_id ?? fallbackFor(pinned);
  return Array.from(new Set<ProviderId>([pinned, fallback, LOW_COST]));
}

function endpointUrl(trace: Trace): string {
  const path = trace.endpoint.startsWith("/") ? trace.endpoint : `/${trace.endpoint}`;
  return `${GATEWAY_ORIGIN}${path}`;
}

function requestBody(ctx: ReproContext, stream: boolean) {
  const route = routeOrder(ctx.trace);
  return {
    model: ctx.trace.model_alias,
    stream,
    messages: [{ role: "user", content: "ping" }],
    route: {
      order: route,
      allow_fallbacks: true,
      max_retries: ctx.guard.retry_cap,
      max_cost_per_1m_usd: Number(ctx.guard.max_cost_per_1m_usd.toFixed(2)),
      enforce_cost_guard: ctx.guard.enforce_cost_guard,
    },
  };
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function buildCurlRepro(ctx: ReproContext): string {
  const { trace, guard, profile } = ctx;
  const route = routeOrder(trace);
  const requestId = trace.headers_summary["x-request-id"] ?? `req-${trace.trace_id}`;
  const lines = [
    `# GatewayPulse repro: ${trace.trace_id} (${trace.fault_code ?? "baseline"}, HTTP ${trace.http_status})`,
    `# export GATEWAY_API_KEY=... before running; no credential is embedded here.`,
    `curl -sS -N --max-time 30 -X POST ${endpointUrl(trace)} \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -H "Authorization: Bearer $GATEWAY_API_KEY" \\`,
    `  -H 'X-Request-Id: ${requestId}' \\`,
    `  -H 'X-GatewayPulse-Profile: ${profile.id}' \\`,
    `  -H 'X-GatewayPulse-Pin: ${trace.provider_id}' \\`,
    `  -H 'X-GatewayPulse-Fallbacks: ${route.slice(1).join(",")}' \\`,
    `  -H 'X-GatewayPulse-Retry-Cap: ${guard.retry_cap}' \\`,
    `  -H 'X-GatewayPulse-Cost-Ceiling-Usd-Per-1M: ${guard.max_cost_per_1m_usd.toFixed(2)}' \\`,
    `  -H 'X-GatewayPulse-Cost-Guard: ${guard.enforce_cost_guard ? "enforce" : "alert-only"}' \\`,
    `  --data ${shellQuote(JSON.stringify(requestBody(ctx, true)))}`,
  ];
  return lines.join("\n");
}

export function buildPythonSnippet(ctx: ReproContext): string {
  const { trace, guard } = ctx;
  const route = routeOrder(trace);
  const body = { model: trace.model_alias, stream: false, messages: [{ role: "user", content: "ping" }] };
  return [
    "#!/usr/bin/env python3",
    `"""Retry, fallback and timeout guard for ${trace.trace_id} (${trace.fault_code ?? "baseline"}). Stdlib only."""`,
    "import json, os, time, urllib.error, urllib.request",
    "",
    `URL = "${endpointUrl(trace)}"`,
    `ROUTE = [${route.map((p) => `"${p}"`).join(", ")}]`,
    `RETRY_CAP = ${guard.retry_cap}  # retries per provider after the first attempt`,
    "TIMEOUT_S = 30  # hard per-request timeout",
    `COST_CEILING = ${guard.max_cost_per_1m_usd.toFixed(2)}  # USD per 1M tokens`,
    `BODY = ${JSON.stringify(body).replace(/false/g, "False").replace(/true/g, "True")}`,
    "",
    "",
    "def call(provider):",
    "    req = urllib.request.Request(URL, data=json.dumps(BODY).encode(), method=\"POST\", headers={",
    '        "Content-Type": "application/json",',
    '        "Authorization": f"Bearer {os.environ[\'GATEWAY_API_KEY\']}",',
    '        "X-GatewayPulse-Pin": provider,',
    '        "X-GatewayPulse-Cost-Ceiling-Usd-Per-1M": f"{COST_CEILING:.2f}",',
    "    })",
    "    with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:",
    "        return json.load(resp)",
    "",
    "",
    "def complete():",
    "    for provider in ROUTE:",
    "        for attempt in range(RETRY_CAP + 1):",
    "            try:",
    "                return provider, call(provider)",
    "            except urllib.error.HTTPError as err:",
    "                if err.code != 429 and err.code < 500:",
    "                    raise  # client fault (4xx): fix the payload, never fail over",
    '                wait = float(err.headers.get("Retry-After") or 2 ** attempt)',
    "                time.sleep(min(wait, 8.0))",
    "            except (urllib.error.URLError, TimeoutError):",
    "                time.sleep(min(2 ** attempt, 8.0))",
    '        print(f"{provider}: retry cap {RETRY_CAP} reached, failing over")',
    '    raise RuntimeError("all providers exhausted within the retry cap")',
    "",
    "",
    'if __name__ == "__main__":',
    "    used, reply = complete()",
    '    print(used, json.dumps(reply)[:240])',
    "",
  ].join("\n");
}

/** Null-safe fixed formatting: live traces carry null TTFT on requests that never streamed. */
const fx = (v: number | null | undefined, digits = 0) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(digits) : "n/a");

const fmtUtc = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
};

export function buildStatusUpdate(ctx: ReproContext): string {
  const { trace, guard, verdict, failover, costAlert, outage, profile } = ctx;
  const provider = PROVIDER_LABELS[trace.provider_id] ?? trace.provider_id;
  const layer = verdict ? LAYER_COPY[verdict.verdict] ?? verdict.verdict : trace.fault_layer ? LAYER_COPY[trace.fault_layer] : null;
  const state = failover ? "Monitoring" : trace.fault_layer === "client" ? "Identified" : "Investigating";
  const title = outage?.title ?? `${provider} ${trace.fault_code ? trace.fault_code.replace(/_/g, " ").toLowerCase() : "degradation"} on ${trace.endpoint}`;
  const lines = [
    `[${state}] ${title}`,
    "",
    `Started: ${fmtUtc(trace.created_at)}`,
    `Scope: ${profile.name}, requests pinned to ${trace.provider_id} on ${trace.endpoint} (model alias ${trace.model_alias}).`,
    `Impact: HTTP ${trace.http_status}${trace.fault_code ? ` (${trace.fault_code})` : ""}; TTFT ${fx(trace.ttft_ms)} ms, total ${fx(trace.total_latency_ms)} ms, ${trace.retry_count} retries.`,
  ];
  if (outage?.customer_impact) lines.push(`Customer impact: ${outage.customer_impact}`);
  if (verdict && layer) {
    const cleared = verdict.evidence.filter((e) => e.status === "cleared").map((e) => LAYER_COPY[e.layer] ?? e.layer);
    lines.push(
      `Attribution: ${layer} layer (${fx(verdict.confidence * 100)}% confidence)${cleared.length ? `; ${cleared.join(" and ")} cleared` : ""}.`,
    );
  } else if (layer) {
    lines.push(`Attribution: ${layer} layer.`);
  }
  if (failover) {
    lines.push(`Mitigation: traffic failed over from ${failover.from_provider} to ${failover.to_provider} and recovered in ${fx(failover.recovery_ms)} ms.`);
  } else if (trace.fault_layer === "client") {
    lines.push("Mitigation: no failover; client payload faults do not trip the breaker. Fix the request payload and resend.");
  } else {
    lines.push(`Mitigation: retry with Retry-After backoff, then route to ${routeOrder(trace)[1]}.`);
  }
  lines.push(
    `Guardrails: retry cap ${guard.retry_cap} per provider; cost ceiling $${guard.max_cost_per_1m_usd.toFixed(2)} per 1M tokens (${guard.enforce_cost_guard ? "enforced" : "alert only"}).`,
  );
  if (costAlert) {
    lines.push(
      `Cost guard: ${costAlert.severity} at $${fx(costAlert.observed_cost_per_1m, 2)} vs $${fx(costAlert.ceiling_cost_per_1m, 2)} per 1M tokens.`,
    );
  }
  if (outage?.workaround_steps.length) {
    lines.push("", "Developer workaround:", ...outage.workaround_steps.map((s, i) => `${i + 1}. ${s}`));
  }
  lines.push("", `Reference: trace ${trace.trace_id}${trace.headers_summary["x-request-id"] ? `, request ${trace.headers_summary["x-request-id"]}` : ""}.`);
  lines.push("Next update: within 30 minutes, or sooner if the state changes.");
  return lines.join("\n");
}

export interface TraceExport {
  json: string;
  digest: string;
  engine: HashEngine;
  filename: string;
}

/** Trace + verdict + guard config, sealed with a SHA-256 digest over the canonical payload. */
export async function buildTraceExport(ctx: ReproContext): Promise<TraceExport> {
  const headers = Object.fromEntries(Object.entries(ctx.trace.headers_summary).filter(([k]) => !SENSITIVE_HEADER.test(k)));
  const payload = {
    kind: "gatewaypulse.trace_export",
    version: 1,
    profile: ctx.profile.id,
    guard_config: ctx.guard,
    route_order: routeOrder(ctx.trace),
    trace: { ...ctx.trace, headers_summary: headers },
    isolation_verdict: ctx.verdict ?? null,
    failover_event: ctx.failover ?? null,
    cost_guard_alert: ctx.costAlert ?? null,
  };
  const canonical = JSON.stringify(payload);
  const { hex, engine } = await sha256Hex(canonical);
  const doc = {
    ...payload,
    receipt: {
      algorithm: "SHA-256",
      digest: hex,
      engine,
      canonicalization: "JSON.stringify of every field above receipt, in key order",
      ledger_head: ctx.chainHead ?? null,
    },
  };
  return { json: `${JSON.stringify(doc, null, 2)}\n`, digest: hex, engine, filename: `${ctx.trace.trace_id}.trace.json` };
}

/** Trigger a browser download of a text payload. Returns false if the browser blocks it. */
export function downloadText(filename: string, text: string, type = "application/json"): boolean {
  try {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}
