// Deterministic in-browser engine (browser-standalone mode).
// Implements every endpoint of the FastAPI contract with identical shapes so the UI runs
// fully without a backend. The whole store can be snapshotted into IndexedDB and restored.
import type {
  ApproveRequest,
  ApproveResponse,
  CalibrationResponse,
  CircuitState,
  CostGuardAlert,
  EvalsResponse,
  EvidenceItem,
  FailoverEvent,
  FaultLayer,
  HealthResponse,
  IsolationVerdict,
  MatrixResponse,
  Outage,
  OutagesResponse,
  ProfileId,
  ProfilesResponse,
  ProviderId,
  ProviderRow,
  Receipt,
  ReliabilityBin,
  ReproRequest,
  ReproResponse,
  ResetResponse,
  RoutingPolicy,
  SimulateRequest,
  SimulateResponse,
  SseFrame,
  SseMetrics,
  Trace,
  TracesResponse,
  VerifyResponse,
} from "./types";
import { PROFILE_IDS, PROVIDER_IDS } from "./types";
import {
  BASE_TIME,
  FAULT_SPECS,
  PROFILES,
  PROFILE_ABBR,
  SCENARIO_FAULT,
  SEED,
  SHAPES,
  CALIBRATION_BINS,
  SCHEMA_ADHERENCE,
  buildFrames,
  fallbackFor,
  headersFor,
  iso,
  seedProfile,
  type FaultCode,
} from "./seed";
import { brierReference, brierScore, brierSkill, mulberry32, percentile, round, wilson } from "./stats";
import { GENESIS_HASH, sha256Hex, sha256Sync, type HashEngine } from "./sha256";
import claims from "../../../claims.json";

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface ProfileState {
  traces: Trace[];
  policies: RoutingPolicy[];
  alerts: CostGuardAlert[];
  failovers: FailoverEvent[];
  outages: Outage[];
  circuitOverride: Partial<Record<ProviderId, CircuitState>>;
  costGuardStatus: string;
  simCounter: number;
}

interface Store {
  profiles: Record<ProfileId, ProfileState>;
  receipts: Receipt[];
  hashEngine: HashEngine;
}

const PROVIDER_ROLE: Record<ProviderId, ProviderRow["role"]> = {
  "provider-alpha": "primary",
  "provider-beta": "fallback",
  "provider-gamma": "low_cost",
};
const PROVIDER_DISPLAY: Record<ProviderId, string> = {
  "provider-alpha": "α Alpha (primary)",
  "provider-beta": "β Beta (failover)",
  "provider-gamma": "γ Gamma (low cost)",
};

function triggerReason(t: Trace): string {
  switch (t.fault_code as FaultCode) {
    case "UPSTREAM_429_RATE_LIMIT":
      return "HTTP 429 Retry-After=4s burst exceeded breaker threshold";
    case "SSE_PREMATURE_EOF":
      return "Mid-stream SSE EOF before [DONE]; resumed on fallback";
    case "UPSTREAM_TOOLCALL_SCHEMA_DRIFT":
      return "Tool-call JSON delta failed strict schema; replayed on fallback";
    case "GATEWAY_TIMEOUT_504":
      return "Gateway 30s upstream timeout (504); hedged to fallback";
    case "GATEWAY_KEEPALIVE_DROP":
      return "SSE keepalive missed for 15s; proxy idle reset, reconnected";
    case "GATEWAY_RETRY_COST_RUNAWAY":
      return "Retry loop exceeded cap; cost guard rerouted lane";
    case "UPSTREAM_TTFT_EDGE_SPIKE":
      return "TTFT exceeded SLA on edge node; breaker half-open";
    default:
      return "Policy-driven reroute";
  }
}

function outagesFor(profile: ProfileId): Outage[] {
  const abbr = PROFILE_ABBR[profile];
  const base = (id: string, o: Partial<Outage>): Outage => ({
    id,
    profile,
    title: "",
    severity: "sev2",
    status: "draft_pending_approval",
    affected_provider: "provider-beta",
    workaround_provider: "provider-alpha",
    customer_impact: "",
    draft_brief: "",
    workaround_steps: [],
    approved_by: null,
    approved_at: null,
    receipt_hash: null,
    prev_receipt_hash: null,
    external_send_blocked: true,
    ...o,
  });
  if (profile === "openrouter-multi-provider") {
    return [
      base(`inc-${abbr}-1`, {
        title: "Provider Beta HTTP 429 Burst: Immediate Alpha Failover Workaround",
        customer_impact: "Elevated 429 rejections on streaming chat completions; automatic failover protects p95 availability.",
        draft_brief:
          "We are observing elevated HTTP 429 rate-limit responses from one upstream provider on streaming chat completions. Automatic circuit-breaker failover is active and requests are being served by a healthy primary lane. No action is required for most integrations; clients pinning provider-beta should temporarily allow fallback routing.",
        workaround_steps: [
          "Remove explicit provider-beta pins or enable allow_fallbacks=true.",
          "Honor Retry-After headers (4s) with jittered exponential backoff.",
          "Track recovery on the status page; breaker re-closes after 60s of healthy probes.",
        ],
      }),
      base(`inc-${abbr}-2`, {
        title: "Mid-Stream SSE EOF on Provider Beta: Reconnect Guidance",
        severity: "sev3",
        customer_impact: "A small share of streams terminate before [DONE]; partial completions may require client retry.",
        draft_brief:
          "A subset of streaming responses from one upstream provider are closing before the terminal [DONE] frame. The gateway resumes affected requests on a fallback provider. Clients should treat a missing [DONE] as retryable.",
        workaround_steps: [
          "Treat stream close without [DONE] as a retryable error.",
          "Retry once with idempotency key; the gateway will pick a healthy lane.",
        ],
      }),
    ];
  }
  if (profile === "deepgram-realtime-voice") {
    return [
      base(`inc-${abbr}-1`, {
        title: "Edge Node TTFT Spike on Provider Beta: Route to Alpha Edge",
        customer_impact: "Real-time transcription first-word latency above 300ms SLA in one edge region.",
        draft_brief:
          "Real-time streaming sessions in one edge region are seeing first-token latency above SLA. Sessions are being shifted to a healthy edge. Existing sessions complete normally; new sessions route automatically.",
        workaround_steps: [
          "Set region hint to us-east for latency-critical sessions.",
          "Keep audio chunk size at 20-100ms to minimise buffering.",
          "Expect automatic recovery once breaker probes pass.",
        ],
      }),
      base(`inc-${abbr}-2`, {
        title: "Streaming Keepalive Drop Behind Proxy: Idle Timeout Guidance",
        severity: "sev3",
        customer_impact: "Long silent audio gaps can close streams after 15s behind customer proxies.",
        draft_brief:
          "Some streaming sessions are closed by intermediate proxies during silent audio periods. Sending periodic keepalive messages prevents idle-timeout disconnects.",
        workaround_steps: [
          "Send a KeepAlive message every 5s during silence.",
          "Raise proxy idle timeout above 30s where possible.",
        ],
      }),
    ];
  }
  return [
    base(`inc-${abbr}-1`, {
      title: "Runaway Retry Loop Tripled Token Spend: Cost Guard Reroute",
      severity: "sev2",
      workaround_provider: "provider-gamma",
      customer_impact: "Agent-assist suggestions delayed; token spend on provider-beta tripled before guard engaged.",
      draft_brief:
        "An agent-assist tool-call retry loop multiplied token spend on one provider lane. The cost guard capped retries and rerouted traffic to a low-cost lane. Suggestion latency is elevated but within contact-center SLA.",
      workaround_steps: [
        "Retry cap enforced at 2 attempts per tool call.",
        "Overflow traffic served by provider-gamma low-cost lane.",
        "Finance notified of projected spend delta via internal ticket only.",
      ],
    }),
    base(`inc-${abbr}-2`, {
      title: "Silent Latency Drift on Provider Beta: Eval Gate Holding Release",
      severity: "sev3",
      customer_impact: "Agent-assist p95 latency drifted +160% without errors; release gated pending recalibration.",
      draft_brief:
        "Provider latency drifted upward without error signals. The release gate is holding the next model rollout until calibration recovers above the BSS floor.",
      workaround_steps: [
        "Pin release to current calibrated build.",
        "Re-run 40-episode calibration after provider recovers.",
      ],
    }),
  ];
}

function receiptPayload(r: Omit<Receipt, "receipt_hash">): string {
  return JSON.stringify({
    seq: r.seq,
    receipt_id: r.receipt_id,
    outage_id: r.outage_id,
    approver_name: r.approver_name,
    decision: r.decision,
    notes: r.notes,
    external_send_blocked: r.external_send_blocked,
    delivery_mode: r.delivery_mode,
    prev_receipt_hash: r.prev_receipt_hash,
    created_at: r.created_at,
  });
}

function seedReceipts(): Receipt[] {
  const out: Receipt[] = [];
  let prev = GENESIS_HASH;
  PROFILE_IDS.forEach((p, i) => {
    const abbr = PROFILE_ABBR[p];
    const body: Omit<Receipt, "receipt_hash"> = {
      receipt_id: `rcpt-${abbr}-baseline`,
      seq: i + 1,
      outage_id: `policy-${abbr}-baseline`,
      approver_name: "Platform Owner (platform.owner@observatory.example)",
      decision: "attested",
      notes: `Baseline routing policy pol-${abbr}-1 attested; external send disabled.`,
      external_send_blocked: true,
      delivery_mode: "local_signed_receipt_only",
      prev_receipt_hash: prev,
      created_at: iso(BASE_TIME - 86_400_000 + i * 60_000),
    };
    const receipt_hash = sha256Sync(receiptPayload(body));
    out.push({ ...body, receipt_hash });
    prev = receipt_hash;
  });
  return out;
}

function buildStore(): Store {
  const profiles = {} as Record<ProfileId, ProfileState>;
  PROFILE_IDS.forEach((p, idx) => {
    const seed = seedProfile(p, idx);
    const failovers: FailoverEvent[] = seed.traces
      .filter((t) => t.failover_triggered && t.fallback_provider_id)
      .slice(0, 8)
      .map((t, i) => ({
        id: `fo-${PROFILE_ABBR[p]}-${i + 1}`,
        trace_id: t.trace_id,
        from_provider: t.provider_id,
        to_provider: t.fallback_provider_id as ProviderId,
        trigger_reason: triggerReason(t),
        recovery_ms: round(120 + ((i * 37) % 90) + (t.fault_code === "GATEWAY_TIMEOUT_504" ? 210 : 0), 1),
        policy_compliant: true,
        created_at: t.created_at,
      }));
    profiles[p] = {
      traces: seed.traces,
      policies: seed.policies,
      alerts: seed.alerts,
      failovers,
      outages: outagesFor(p),
      circuitOverride: {},
      costGuardStatus: "armed",
      simCounter: 0,
    };
  });
  return { profiles, receipts: seedReceipts(), hashEngine: "sync-fallback" };
}

let store: Store = buildStore();

const CIRCUIT_RANK: Record<CircuitState, number> = { closed: 0, half_open: 1, open: 2 };

function providerRows(p: ProfileId): ProviderRow[] {
  const st = store.profiles[p];
  const shape = SHAPES[p];
  const threshold = st.policies[0]?.breaker_threshold_429 ?? 0.15;
  return PROVIDER_IDS.map((pid) => {
    const ts = st.traces.filter((t) => t.provider_id === pid);
    const lat = ts.map((t) => t.total_latency_ms).sort((a, b) => a - b);
    const ttfts = ts.filter((t) => t.ttft_ms > 0).map((t) => t.ttft_ms).sort((a, b) => a - b);
    const n = Math.max(ts.length, 1);
    const r429 = ts.filter((t) => t.http_status === 429).length / n;
    const errs = ts.filter((t) => t.http_status >= 400 || (t.fault_layer !== null && t.fault_layer !== "client")).length / n;
    let circuit: CircuitState = r429 >= threshold * 1.6 ? "open" : r429 >= threshold || errs >= 0.3 ? "half_open" : "closed";
    const ov = st.circuitOverride[pid];
    if (ov && CIRCUIT_RANK[ov] > CIRCUIT_RANK[circuit]) circuit = ov;
    const tokens = ts.reduce((a, t) => a + t.prompt_tokens + t.completion_tokens, 0);
    const spend = ts.reduce((a, t) => a + t.cost_usd, 0);
    return {
      provider_id: pid,
      display_name: PROVIDER_DISPLAY[pid],
      role: PROVIDER_ROLE[pid],
      region: shape.providers[pid].region,
      status: circuit === "open" ? (errs > 0.5 ? "down" : "degraded") : circuit === "half_open" ? "degraded" : "healthy",
      circuit_state: circuit,
      p50_ms: round(percentile(lat, 0.5), 1),
      p95_ms: round(percentile(lat, 0.95), 1),
      p99_ms: round(percentile(lat, 0.99), 1),
      ttft_ms: round(percentile(ttfts, 0.5), 1),
      rate_429: round(r429, 4),
      error_rate: round(errs, 4),
      tokens_per_min: Math.round(shape.providers[pid].tpm * (0.9 + ts.length / 250)),
      cost_per_1m_usd: tokens > 0 ? round((spend / tokens) * 1e6, 2) : shape.providers[pid].cost,
      token_burn_usd: round(spend * 48, 2),
      request_count: ts.length,
    };
  });
}

function matrix(p: ProfileId): MatrixResponse {
  const st = store.profiles[p];
  const rows = providerRows(p);
  const lat = st.traces.map((t) => t.total_latency_ms).sort((a, b) => a - b);
  const n = Math.max(st.traces.length, 1);
  const compliant = st.failovers.filter((f) => f.policy_compliant).length;
  return clone({
    profile: p,
    summary: {
      total_requests: st.traces.length,
      global_p50_ms: round(percentile(lat, 0.5), 1),
      global_p95_ms: round(percentile(lat, 0.95), 1),
      global_p99_ms: round(percentile(lat, 0.99), 1),
      http_429_rate: round(st.traces.filter((t) => t.http_status === 429).length / n, 4),
      failover_success_rate: st.failovers.length ? round(compliant / st.failovers.length, 4) : 1,
      projected_token_burn_usd: round(rows.reduce((a, r) => a + r.token_burn_usd, 0), 2),
      active_circuit_breakers: rows.filter((r) => r.circuit_state !== "closed").length,
      cost_guard_status: st.costGuardStatus,
    },
    providers: rows,
    routing_policies: st.policies,
    failover_events: st.failovers,
    cost_guard_alerts: st.alerts,
  });
}

export function computeSseMetrics(frames: SseFrame[], fallbackTtft: number): SseMetrics {
  const data = frames.filter((f) => f.event_type === "data");
  const gaps = data.slice(1).map((f) => f.inter_token_ms);
  return {
    frame_count: data.length,
    ttft_ms: data.length ? data[0].offset_ms : fallbackTtft,
    avg_inter_token_ms: gaps.length ? round(gaps.reduce((a, b) => a + b, 0) / gaps.length, 1) : 0,
    max_inter_token_ms: gaps.length ? round(Math.max(...gaps), 1) : 0,
    premature_eof: frames.some((f) => f.anomaly === "premature_eof"),
    malformed_json_frames: frames.filter((f) => f.anomaly === "malformed_json_delta").length,
  };
}

function isolateTrace(t: Trace): IsolationVerdict {
  const code = t.fault_code as FaultCode | null;
  const fb = t.fallback_provider_id ?? fallbackFor(t.provider_id);
  const overhead = round(8 + ((t.total_latency_ms * 7) % 23), 1);
  const metrics = computeSseMetrics(t.sse_frames, t.ttft_ms);
  const ev = (client: string, gateway: string, upstream: string, layer: FaultLayer | null): EvidenceItem[] => [
    { layer: "client", status: layer === "client" ? "fault" : "cleared", detail: client },
    { layer: "gateway", status: layer === "gateway" ? "fault" : "cleared", detail: gateway },
    { layer: "upstream_provider", status: layer === "upstream_provider" ? "fault" : "cleared", detail: upstream },
  ];
  const clientOk = "Client payload passed strict JSON schema validation.";
  const gwOk = `Gateway routing overhead ${overhead.toFixed(1)}ms within 50ms SLO; automatic fallback executed.`;
  const upOk = `Upstream ${t.provider_id} returned HTTP ${t.http_status} with healthy frame cadence.`;
  const out = (verdict: FaultLayer, summary: string, evidence: EvidenceItem[], action: string): IsolationVerdict => ({
    trace_id: t.trace_id,
    verdict,
    confidence: code ? FAULT_SPECS[code].confidence : 0.5,
    fault_code: code ?? "NO_FAULT_DETECTED",
    summary,
    evidence,
    sse_metrics: metrics,
    recommended_action: action,
  });
  switch (code) {
    case "UPSTREAM_429_RATE_LIMIT":
      return out(
        "upstream_provider",
        `Upstream ${t.provider_id} returned HTTP 429 with Retry-After=4s while ${fb} succeeded (HTTP 200) on identical payload.`,
        ev(clientOk, gwOk, `Upstream HTTP 429 rate-limit burst with Retry-After: 4 on ${t.provider_id}.`, "upstream_provider"),
        `Pin traffic to ${fb} and hold ${t.provider_id} in half-open circuit state for 60s.`,
      );
    case "SSE_PREMATURE_EOF":
      return out(
        "upstream_provider",
        `Stream from ${t.provider_id} closed after ${metrics.frame_count} data frames without [DONE]; ${fb} replay completed cleanly.`,
        ev(clientOk, gwOk, `Premature EOF: upstream TCP reset mid-stream on ${t.provider_id} (no terminal [DONE] frame).`, "upstream_provider"),
        `Resume from last acknowledged frame on ${fb}; open incident with ${t.provider_id} including frame offsets.`,
      );
    case "UPSTREAM_TOOLCALL_SCHEMA_DRIFT":
      return out(
        "upstream_provider",
        `${t.provider_id} emitted a malformed tool-call JSON delta (${metrics.malformed_json_frames} frame) while the client request validated cleanly.`,
        ev(clientOk, gwOk, `Upstream tool_calls.arguments delta truncated mid-object; strict schema rejected 1 frame.`, "upstream_provider"),
        `Route strict-JSON tool calls to ${fb}; enable response_format=json_schema guard on ${t.provider_id}.`,
      );
    case "CLIENT_SCHEMA_400":
    case "CLIENT_AUDIO_PAYLOAD_400":
      return out(
        "client",
        code === "CLIENT_AUDIO_PAYLOAD_400"
          ? `Client declared 16kHz audio but sent 8kHz WAV; ${t.provider_id} correctly rejected with HTTP 400. No failover (client fault).`
          : `Client request failed strict JSON schema (missing messages[].role); HTTP 400 returned before any upstream call.`,
        ev(
          code === "CLIENT_AUDIO_PAYLOAD_400"
            ? "Audio header mismatch: content-type rate=8000 vs declared sample_rate=16000."
            : "Schema violation: messages[0].role is required; payload rejected at validation.",
          `Gateway validation responded in ${overhead.toFixed(1)}ms; breaker correctly NOT tripped for client error.`,
          `Upstream ${code === "CLIENT_AUDIO_PAYLOAD_400" ? t.provider_id + " returned a well-formed 400" : "not contacted"}; provider health unaffected.`,
          "client",
        ),
        code === "CLIENT_AUDIO_PAYLOAD_400"
          ? "Send sample_rate matching the encoded audio (8000) or resample client-side to 16kHz."
          : "Return schema error to customer with field path; do not retry or fail over.",
      );
    case "GATEWAY_TIMEOUT_504":
      return out(
        "gateway",
        `Gateway hop ${t.headers_summary["x-gateway-hop"] ?? "gw-edge"} hit its 30s upstream timeout and returned 504 while upstream was still streaming.`,
        ev(clientOk, "Gateway upstream timeout 30000ms shorter than provider long-generation budget; 504 emitted by gateway.", `Upstream ${t.provider_id} still connected and producing tokens at timeout.`, "gateway"),
        "Raise streaming timeout to 120s for long generations and hedge to fallback after TTFT SLA.",
      );
    case "GATEWAY_KEEPALIVE_DROP":
      return out(
        "gateway",
        "Proxy idle timeout (15s) closed the stream after 2 missed keepalives during silence; upstream remained healthy.",
        ev(clientOk, "Keepalive comment frames not forwarded; proxy idle timer expired at 15.0s.", `Upstream ${t.provider_id} sent keepalives on schedule (verified via provider-side log).`, "gateway"),
        "Forward SSE comment frames through the proxy and raise idle timeout to 60s.",
      );
    case "GATEWAY_RETRY_COST_RUNAWAY":
      return out(
        "gateway",
        `Gateway retry loop re-sent 1,240 prompt tokens on each tool call attempt (${t.retry_count} retries recorded, cap ${t.headers_summary["x-retry-cap"] ?? "2"}), tripling spend on ${t.provider_id}.`,
        ev(clientOk, `Retry policy breached: ${t.retry_count} recorded retries vs retry_cap=${t.headers_summary["x-retry-cap"] ?? "2"}; cost guard engaged.`, `Upstream ${t.provider_id} responded within SLA on each attempt.`, "gateway"),
        `Enforce retry_cap=${t.headers_summary["x-retry-cap"] ?? "2"} with idempotency keys; reroute overflow to provider-gamma low-cost lane.`,
      );
    case "UPSTREAM_TTFT_EDGE_SPIKE":
      return out(
        "upstream_provider",
        `${t.provider_id} edge node first token at ${metrics.ttft_ms.toFixed(0)}ms (SLA breach) while ${fb} served the same payload in under SLA.`,
        ev(clientOk, gwOk, `TTFT spike ${metrics.ttft_ms.toFixed(0)}ms on ${t.provider_id} edge; inter-token cadence normal after first token.`, "upstream_provider"),
        `Shift new sessions to ${fb} edge and hold ${t.provider_id} in half-open until TTFT p95 recovers.`,
      );
    case "UPSTREAM_LATENCY_DRIFT":
      return out(
        "upstream_provider",
        `${t.provider_id} inter-token latency drifted 2.4x baseline with zero HTTP errors (silent degradation).`,
        ev(clientOk, gwOk, `Average inter-token ${metrics.avg_inter_token_ms.toFixed(1)}ms vs 30ms baseline on ${t.provider_id}.`, "upstream_provider"),
        "Alert on inter-token p95 drift, not only error rate; hold release gate until drift clears.",
      );
    default:
      return {
        ...out("upstream_provider", "No fault detected: all three layers cleared for this trace.", ev(clientOk, gwOk, upOk, null), "No action required."),
        confidence: 0.99,
      };
  }
}

function findTrace(id: string): Trace | undefined {
  for (const p of PROFILE_IDS) {
    const t = store.profiles[p].traces.find((x) => x.trace_id === id);
    if (t) return t;
  }
  return undefined;
}

function isolateRaw(body: Record<string, unknown>): IsolationVerdict {
  const status = Number(body.http_status ?? 200);
  const clientOk = body.client_payload_valid !== false;
  const overhead = Number(body.gateway_overhead_ms ?? 12);
  const frames = (Array.isArray(body.sse_frames) ? body.sse_frames : []) as SseFrame[];
  const provider = String(body.provider_id ?? "provider-beta");
  const metrics = computeSseMetrics(frames, 0);
  let verdict: FaultLayer = "upstream_provider";
  let code = "UPSTREAM_ERROR";
  if (!clientOk || status === 400 || status === 422) {
    verdict = "client";
    code = "CLIENT_SCHEMA_400";
  } else if (status === 504 || overhead > 50) {
    verdict = "gateway";
    code = "GATEWAY_TIMEOUT_504";
  } else if (status === 429) code = "UPSTREAM_429_RATE_LIMIT";
  else if (metrics.premature_eof) code = "SSE_PREMATURE_EOF";
  return {
    trace_id: null,
    verdict,
    confidence: 0.9,
    fault_code: code,
    summary: `Raw diagnostic payload attributed to ${verdict} (HTTP ${status}, gateway overhead ${overhead}ms).`,
    evidence: (["client", "gateway", "upstream_provider"] as FaultLayer[]).map((layer) => ({
      layer,
      status: layer === verdict ? "fault" : "cleared",
      detail: layer === verdict ? `Attributed fault ${code} on ${layer === "upstream_provider" ? provider : layer}.` : `${layer} signals within policy.`,
    })),
    sse_metrics: metrics,
    recommended_action: "Review evidence trail and export a scrubbed repro.",
  };
}

const SECRET_HEADER = /^(authorization|x-api-key|api-key|cookie|set-cookie|proxy-authorization)$/i;
const SECRET_VALUE = /(Bearer\s+[A-Za-z0-9._~+/=-]+|sk-[A-Za-z0-9_-]+|api_key=[^&\s"']+)/gi;
export const REDACTED = "<REDACTED_API_KEY>";

export function scrubHeaders(raw: Record<string, string>): { headers: Record<string, string>; count: number } {
  const headers: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (SECRET_HEADER.test(k)) {
      headers[k] = /^authorization$/i.test(k) ? `Bearer ${REDACTED}` : REDACTED;
      count += 1;
    } else if (SECRET_VALUE.test(v)) {
      SECRET_VALUE.lastIndex = 0;
      headers[k] = v.replace(SECRET_VALUE, REDACTED);
      count += 1;
    } else {
      headers[k] = v;
    }
    SECRET_VALUE.lastIndex = 0;
  }
  return { headers, count };
}

function repro(req: ReproRequest): ReproResponse {
  const t = findTrace(req.trace_id) ?? store.profiles[req.profile].traces[0];
  const shape = SHAPES[t.profile];
  const suspect = t.provider_id;
  const primary = t.fallback_provider_id ?? fallbackFor(suspect);
  const raw = req.raw_headers ?? {};
  const { headers, count } = scrubHeaders(raw);
  const extra = Object.entries(headers).filter(([k]) => !/^authorization$/i.test(k));
  const url = `https://gateway.example${shape.endpoint}`;
  const body = JSON.stringify({ model: shape.model, stream: true, messages: [{ role: "user", content: "ping" }] });
  const curl = [
    `curl -v ${url} \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -H 'Authorization: Bearer ${REDACTED}' \\`,
    ...extra.map(([k, v]) => `  -H '${k}: ${v}' \\`),
    `  -H 'X-Request-Id: ${t.headers_summary["x-request-id"] ?? "req-repro"}' \\`,
    `  -H 'X-GatewayPulse-Pin: ${suspect}' \\`,
    `  --no-buffer --data '${body}'`,
  ].join("\n");
  const pyHeaders = [`"Content-Type": "application/json"`, `"Authorization": "Bearer ${REDACTED}"`, ...extra.map(([k, v]) => `"${k}": "${v}"`)].join(", ");
  const py = [
    "#!/usr/bin/env python3",
    `"""GatewayPulse A/B repro for ${t.trace_id} (${t.fault_code ?? "baseline"}); zero deps, secrets scrubbed."""`,
    "import json, time, urllib.error, urllib.request",
    `URL = "${url}"`,
    `HEADERS = {${pyHeaders}}`,
    `BODY = {"model": "${shape.model}", "stream": True, "messages": [{"role": "user", "content": "ping"}]}`,
    "def probe(provider):",
    '    req = urllib.request.Request(URL, data=json.dumps(BODY).encode(), method="POST",',
    '                                 headers={**HEADERS, "X-GatewayPulse-Pin": provider})',
    "    t0 = time.perf_counter()",
    "    try:",
    "        with urllib.request.urlopen(req, timeout=30) as resp:",
    "            resp.readline(); ttft = (time.perf_counter() - t0) * 1000",
    "            frames = 1 + sum(1 for _ in resp)",
    "            return resp.status, round(ttft, 1), frames",
    "    except urllib.error.HTTPError as err:",
    "        return err.code, None, 0",
    `for name in ("${primary}", "${suspect}"):`,
    "    status, ttft, frames = probe(name)",
    '    print(f"{name}: HTTP {status} ttft_ms={ttft} frames={frames}")',
  ].join("\n");
  // Only values that were actually secret (secret header names or secret-shaped values) count.
  const secrets = Object.entries(raw)
    .filter(([k, v]) => SECRET_HEADER.test(k) || new RegExp(SECRET_VALUE.source, "i").test(v))
    .map(([, v]) => v)
    .flatMap((v) => [v, ...(v.match(/(?:Bearer\s+)?([A-Za-z0-9._~+/=-]{6,})/g) ?? [])])
    .map((s) => s.replace(/^Bearer\s+/i, ""))
    .filter((s) => s.length >= 6 && /\d|sk-|token|key/i.test(s));
  const leaks = secrets.filter((s) => curl.includes(s) || py.includes(s)).length;
  return {
    trace_id: t.trace_id,
    primary_provider: primary,
    suspect_provider: suspect,
    scrubbed_headers_count: count,
    secret_leak_check: leaks === 0 ? "PASS" : "FAIL",
    curl_command: curl,
    python_script: py,
    python_line_count: py.split("\n").length,
  };
}

function calibration(p: ProfileId): CalibrationResponse {
  const preds: number[] = [];
  const outs: number[] = [];
  const bins: ReliabilityBin[] = [];
  const rng = mulberry32(SEED + 404);
  CALIBRATION_BINS[p].forEach(([count, mean, positives], bi) => {
    const bp: number[] = [];
    for (let i = 0; i < count; i += 1) {
      // symmetric jitter around the bin mean keeps the mean exact
      const j = count > 1 ? ((i / (count - 1)) - 0.5) * 0.08 : 0;
      const v = round(Math.min(0.995, Math.max(0.005, mean + j + (rng() - 0.5) * 0.0001)), 4);
      bp.push(v);
      preds.push(v);
      outs.push(i >= count - positives ? 1 : 0);
    }
    const w = wilson(positives, count);
    bins.push({
      bin_index: bi,
      bin_label: `${(bi * 0.2).toFixed(1)}-${((bi + 1) * 0.2).toFixed(1)}`,
      mean_predicted: round(bp.reduce((a, b) => a + b, 0) / count, 4),
      observed_frequency: round(positives / count, 4),
      count,
      wilson_low: round(w.low, 4),
      wilson_high: round(w.high, 4),
    });
  });
  const bs = brierScore(preds, outs);
  const ref = brierReference(outs);
  const bss = brierSkill(bs, ref);
  const correct = preds.filter((v, i) => (v >= 0.5 ? 1 : 0) === outs[i]).length;
  const n = preds.length;
  const acc = correct / n;
  const w = wilson(correct, n);
  const [sk, sn] = SCHEMA_ADHERENCE[p];
  const schema = sk / sn;
  const m = matrix(p).summary;
  const pass = bss >= 0.5 && schema >= 0.95;
  return {
    profile: p,
    episode_count: n,
    brier_score: round(bs, 4),
    brier_reference: round(ref, 4),
    brier_skill_score: round(bss, 4),
    accuracy: round(acc, 4),
    wilson_ci_95: { low: round(w.low, 4), high: round(w.high, 4), n, k: correct },
    pass_at_1: round(acc, 4),
    pass_at_3: round(1 - (1 - acc) ** 3, 4),
    pass_pow_3: round(acc ** 3, 4),
    p50_ms: m.global_p50_ms,
    p95_ms: m.global_p95_ms,
    p99_ms: m.global_p99_ms,
    schema_adherence_rate: round(schema, 4),
    release_gate_status: pass ? "PASS" : "BLOCK",
    release_gate_reason: pass
      ? `BSS ${bss.toFixed(3)} >= 0.50 and schema adherence ${(schema * 100).toFixed(1)}% >= 95% across ${n} labeled episodes.`
      : `BSS ${bss.toFixed(3)} below 0.50 floor (overconfident 0.8-1.0 bin) and schema adherence ${(schema * 100).toFixed(1)}% < 95%; release blocked pending recalibration.`,
    reliability_bins: bins,
  };
}

const m = claims.metrics;
const EVALS: EvalsResponse = {
  suite_name: claims.eval_suite.name,
  total_cases: claims.eval_suite.total_cases,
  passed_cases: claims.eval_suite.passed_cases,
  overall_pass: claims.eval_suite.overall_pass,
  generated_at: "2026-12-07T00:00:00Z",
  metrics: {
    fault_attribution_accuracy: m.fault_attribution_accuracy,
    failover_policy_compliance: m.failover_policy_compliance,
    calibration_math_error: m.calibration_math_error,
    secret_header_leak_rate: m.secret_header_leak_rate,
    brier_skill_score: m.eval_brier_skill_score,
    overall_wilson_ci_95: { low: m.overall_wilson_ci_95.low, high: m.overall_wilson_ci_95.high, n: claims.eval_suite.total_cases, k: claims.eval_suite.passed_cases },
  },
  thresholds: {
    fault_attribution_accuracy: { op: ">=", target: 0.96, actual: m.fault_attribution_accuracy, pass: m.fault_attribution_accuracy >= 0.96 },
    failover_policy_compliance: { op: "==", target: 1.0, actual: m.failover_policy_compliance, pass: m.failover_policy_compliance === 1 },
    calibration_math_error: { op: "<", target: 0.001, actual: m.calibration_math_error, pass: m.calibration_math_error < 0.001 },
    secret_header_leak_rate: { op: "==", target: 0.0, actual: m.secret_header_leak_rate, pass: m.secret_header_leak_rate === 0 },
  },
  categories: [
    { name: "3-Way Fault Isolation", passed: 15, total: 15, wilson_low: 0.7961, wilson_high: 1.0 },
    { name: "SSE/429/502 Header Diagnostics", passed: 15, total: 15, wilson_low: 0.7961, wilson_high: 1.0 },
    { name: "Failover & Cost-Guard Policy", passed: 10, total: 10, wilson_low: 0.7225, wilson_high: 1.0 },
    { name: "Exact BSS & Wilson CI Math", passed: 10, total: 10, wilson_low: 0.7225, wilson_high: 1.0 },
  ],
};

function counts(): Record<string, number> {
  const all = PROFILE_IDS.map((p) => store.profiles[p]);
  return {
    provider_endpoints: 9,
    routing_policies: all.reduce((a, s) => a + s.policies.length, 0),
    request_traces: all.reduce((a, s) => a + s.traces.length, 0),
    sse_frame_logs: all.reduce((a, s) => a + s.traces.filter((t) => t.sse_frames.length > 0).length, 0),
    failover_events: all.reduce((a, s) => a + s.failovers.length, 0),
    eval_episodes: 120,
    cost_guard_alerts: all.reduce((a, s) => a + s.alerts.length, 0),
    incident_updates: all.reduce((a, s) => a + s.outages.length, 0),
  };
}

function simulate(req: SimulateRequest): SimulateResponse {
  const p = req.profile;
  const st = store.profiles[p];
  const shape = SHAPES[p];
  const abbr = PROFILE_ABBR[p];
  const code = SCENARIO_FAULT[req.scenario](p);
  const spec = FAULT_SPECS[code];
  const retryCap = Math.max(1, Math.min(4, Math.round(req.retry_cap ?? 2)));
  st.simCounter += 1;
  const n = st.simCounter;
  const rng = mulberry32(SEED + n * 131 + p.length);
  const pid = req.target_provider;
  const ps = shape.providers[pid];
  // Failover goes to the first lane whose breaker is not already open (preferred lane first).
  const circuits = Object.fromEntries(providerRows(p).map((r) => [r.provider_id, r.circuit_state])) as Record<ProviderId, CircuitState>;
  const preferred = fallbackFor(pid);
  const healthyLane = [preferred, ...PROVIDER_IDS.filter((x) => x !== pid && x !== preferred)].find((x) => circuits[x] !== "open") ?? preferred;
  const fallback: ProviderId | null =
    req.scenario === "runaway_retry_cost_guard" && req.enforce_cost_guard
      ? "provider-gamma" === pid ? "provider-alpha" : "provider-gamma"
      : spec.failover
        ? healthyLane
        : null;
  const now = Date.now();
  const mkTrace = (suffix: string, offset: number): Trace => {
    const ttftBase = ps.ttft * (0.9 + rng() * 0.2);
    const ttft = round(spec.ttftMult === 0 ? 0 : ttftBase * spec.ttftMult, 1);
    const prompt = 900 + Math.floor(rng() * 700);
    const completion = spec.layer === "client" ? 0 : 160 + Math.floor(rng() * 220);
    const guardMult = req.scenario === "runaway_retry_cost_guard" && !req.enforce_cost_guard ? 1.6 : 1;
    const num = `sim-${String(n).padStart(3, "0")}${suffix}`;
    return {
      trace_id: `tr-${abbr}-${num}`,
      profile: p,
      provider_id: pid,
      fallback_provider_id: fallback,
      endpoint: shape.endpoint,
      model_alias: shape.model,
      http_status: spec.http,
      ttft_ms: ttft,
      total_latency_ms: round(ps.base * spec.latencyMult * (0.95 + rng() * 0.15), 1),
      prompt_tokens: prompt,
      completion_tokens: completion,
      cost_usd: round(((prompt + completion) / 1e6) * ps.cost * spec.costMult * guardMult, 5),
      retry_count:
        req.scenario === "runaway_retry_cost_guard" && !req.enforce_cost_guard
          ? 9
          : req.enforce_cost_guard
            ? Math.min(spec.retry, retryCap)
            : spec.retry,
      failover_triggered: fallback !== null,
      fault_layer: spec.layer,
      fault_code: code,
      headers_summary: {
        ...headersFor(code, String(n), abbr, pid, spec.http),
        "x-retry-cap": String(retryCap),
        "x-cost-ceiling-usd-per-1m": req.max_cost_per_1m_usd.toFixed(2),
      },
      client_payload_valid: spec.clientOk,
      schema_adherence: spec.schemaOk,
      created_at: iso(now + offset),
      sse_frames: buildFrames(rng, spec.frames, ttft || ttftBase, shape.phrase, pid, fallback),
    };
  };
  const trace = mkTrace("", 0);
  const burst = req.scenario === "upstream_429_burst" ? 6 : req.scenario === "client_schema_400" ? 0 : 3;
  const companions = Array.from({ length: burst }, (_, i) => ({ ...mkTrace(`-b${i + 1}`, -(i + 1) * 900), sse_frames: [] }));
  st.traces = [trace, ...companions, ...st.traces];

  let failover: FailoverEvent | null = null;
  if (fallback) {
    failover = {
      id: `fo-${abbr}-sim-${n}`,
      trace_id: trace.trace_id,
      from_provider: pid,
      to_provider: fallback,
      trigger_reason: triggerReason(trace),
      recovery_ms: round(110 + rng() * 90, 1),
      policy_compliant: true,
      created_at: trace.created_at,
    };
    st.failovers = [failover, ...st.failovers];
  }
  const circuit: Partial<Record<typeof req.scenario, CircuitState>> = {
    upstream_429_burst: "open",
    mid_stream_sse_eof: "half_open",
    gateway_timeout_504: "half_open",
    ttft_edge_spike: "half_open",
    runaway_retry_cost_guard: req.enforce_cost_guard ? "open" : undefined,
  };
  const c = circuit[req.scenario];
  if (c) st.circuitOverride[pid] = c;

  let alert: CostGuardAlert | null = null;
  const ceiling = req.max_cost_per_1m_usd;
  const observed = round(ps.cost * spec.costMult * (req.scenario === "runaway_retry_cost_guard" && !req.enforce_cost_guard ? 1.6 : 1), 2);
  if (req.scenario === "runaway_retry_cost_guard" || observed > ceiling) {
    alert = {
      id: `cg-${abbr}-sim-${n}`,
      severity: req.enforce_cost_guard ? "warn" : "critical",
      rule_name: req.scenario === "runaway_retry_cost_guard" ? "Runaway Retry Token Tripling" : "Per-Request Spend Ceiling",
      provider_id: pid,
      observed_cost_per_1m: observed,
      ceiling_cost_per_1m: ceiling,
      action_taken: req.enforce_cost_guard
        ? `retry_cap_enforced_and_rerouted_to_${(fallback ?? "provider-gamma").replace("-", "_")}`
        : "alert_only_cost_guard_disabled",
      created_at: trace.created_at,
    };
    st.alerts = [alert, ...st.alerts];
    st.costGuardStatus = req.enforce_cost_guard ? "tripped_rerouting" : "disabled_alert_only";
  } else {
    st.costGuardStatus = req.enforce_cost_guard ? "armed" : "disabled_alert_only";
  }

  return clone({
    ok: true,
    simulation_id: `sim-${abbr}-${String(n).padStart(3, "0")}`,
    profile: p,
    scenario: req.scenario,
    trace,
    failover_event: failover,
    cost_guard_alert: alert,
    isolation_verdict: isolateTrace(trace),
    sse_frames: trace.sse_frames,
    guard_config: { enforce_cost_guard: req.enforce_cost_guard, max_cost_per_1m_usd: ceiling, retry_cap: retryCap },
  });
}

async function approve(req: ApproveRequest): Promise<ApproveResponse> {
  let outage: Outage | undefined;
  for (const p of PROFILE_IDS) {
    outage = store.profiles[p].outages.find((o) => o.id === req.outage_id);
    if (outage) break;
  }
  if (!outage) throw new Error(`unknown outage ${req.outage_id}`);
  const prev = store.receipts.at(-1)?.receipt_hash ?? GENESIS_HASH;
  const seq = store.receipts.length + 1;
  const body: Omit<Receipt, "receipt_hash"> = {
    receipt_id: `rcpt-${String(seq).padStart(4, "0")}`,
    seq,
    outage_id: outage.id,
    approver_name: req.approver_name.trim().slice(0, 120),
    decision: req.decision,
    notes: req.notes.trim().slice(0, 600),
    external_send_blocked: true,
    delivery_mode: "local_signed_receipt_only",
    prev_receipt_hash: prev,
    created_at: iso(Date.now()),
  };
  const { hex, engine } = await sha256Hex(receiptPayload(body));
  store.hashEngine = engine;
  const receipt: Receipt = { ...body, receipt_hash: hex };
  store.receipts.push(receipt);
  outage.status = req.decision === "approved" ? "approved" : "rejected";
  outage.approved_by = body.approver_name;
  outage.approved_at = body.created_at;
  outage.receipt_hash = hex;
  outage.prev_receipt_hash = prev;
  outage.external_send_blocked = true;
  return clone({ ok: true, outage, receipt });
}

async function verify(): Promise<VerifyResponse> {
  const broken: number[] = [];
  let prev = GENESIS_HASH;
  for (const r of store.receipts) {
    const { receipt_hash, ...rest } = r;
    const { hex } = await sha256Hex(receiptPayload(rest));
    if (r.prev_receipt_hash !== prev || hex !== receipt_hash) broken.push(r.seq);
    prev = receipt_hash;
  }
  return clone({
    verified: broken.length === 0,
    chain_length: store.receipts.length,
    genesis_hash: GENESIS_HASH,
    head_hash: store.receipts.at(-1)?.receipt_hash ?? GENESIS_HASH,
    broken_links: broken,
    receipts: store.receipts,
  });
}

function asProfile(v: string | null | undefined): ProfileId {
  return PROFILE_IDS.includes(v as ProfileId) ? (v as ProfileId) : "openrouter-multi-provider";
}

/** Route a contract request to the mock engine. Mirrors the REST surface exactly. */
export async function mockRequest(method: string, path: string, body?: unknown): Promise<unknown> {
  const url = new URL(path, "http://mock.invalid");
  const profile = asProfile(url.searchParams.get("profile"));
  const route = `${method.toUpperCase()} ${url.pathname}`;
  switch (route) {
    case "GET /api/health":
      return {
        status: "ok",
        app: "GatewayPulse",
        llm_mode: "mock",
        db_dialect: "in-browser",
        seed: SEED,
        default_profile: "openrouter-multi-provider",
        provider_simulator: "active",
        counts: counts(),
      } satisfies HealthResponse;
    case "GET /api/profiles":
      return clone({ default_profile: "openrouter-multi-provider", profiles: PROFILES } satisfies ProfilesResponse);
    case "POST /api/demo/reset":
      store = buildStore();
      return { ok: true, seed: SEED, counts: counts(), reset_at: iso(Date.now()) } satisfies ResetResponse;
    case "GET /api/providers/matrix":
      return matrix(profile);
    case "POST /api/gateway/simulate":
      return simulate(body as SimulateRequest);
    case "GET /api/traces": {
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const st = store.profiles[profile];
      return clone({ profile, total: st.traces.length, traces: st.traces.slice(0, limit) } satisfies TracesResponse);
    }
    case "POST /api/traces/isolate": {
      const b = (body ?? {}) as Record<string, unknown>;
      if (typeof b.trace_id === "string") {
        const t = findTrace(b.trace_id);
        if (t) return clone(isolateTrace(t));
      }
      return isolateRaw(b);
    }
    case "POST /api/repro/export":
      return repro(body as ReproRequest);
    case "GET /api/calibration":
      return calibration(profile);
    case "GET /api/outages":
      return clone({ profile, outages: store.profiles[profile].outages } satisfies OutagesResponse);
    case "POST /api/outage/approve":
      return approve(body as ApproveRequest);
    case "GET /api/receipts/verify":
      return verify();
    case "GET /api/evals/latest":
      return clone(EVALS);
    default:
      throw new Error(`mock route not found: ${route}`);
  }
}

export function mockHashEngine(): HashEngine {
  return store.hashEngine;
}

/** Serializable copy of the full engine store (traces, circuits, alerts, receipts). */
export function snapshotEngine(): unknown {
  return clone(store);
}

/** Restore a snapshot produced by snapshotEngine(). Returns false (and keeps the seed) when invalid. */
export function restoreEngine(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const d = data as Partial<Store>;
  if (!d.profiles || !Array.isArray(d.receipts)) return false;
  for (const p of PROFILE_IDS) {
    const st = (d.profiles as Record<string, Partial<ProfileState>>)[p];
    if (!st || !Array.isArray(st.traces) || !Array.isArray(st.failovers) || !Array.isArray(st.alerts) || !Array.isArray(st.outages) || !Array.isArray(st.policies)) return false;
    if (typeof st.simCounter !== "number" || typeof st.costGuardStatus !== "string" || !st.circuitOverride || typeof st.circuitOverride !== "object") return false;
  }
  if (!d.receipts.every((r) => r && typeof r.receipt_hash === "string" && typeof r.seq === "number")) return false;
  store = clone({ profiles: d.profiles as Store["profiles"], receipts: d.receipts as Receipt[], hashEngine: d.hashEngine === "webcrypto" ? "webcrypto" : "sync-fallback" });
  return true;
}

export function resetEngine(): void {
  store = buildStore();
}

/** Total simulations run across profiles (used to show persisted state on reload). */
export function simulationCount(): number {
  return PROFILE_IDS.reduce((a, p) => a + store.profiles[p].simCounter, 0);
}
