// Deterministic synthetic seed data (seed = 20261207). Zero PII, RFC 2606 domains only.
import type {
  CostGuardAlert,
  FaultLayer,
  Profile,
  ProfileId,
  ProviderId,
  RoutingPolicy,
  ScenarioId,
  SseFrame,
  Trace,
} from "./types";
import { mulberry32, round } from "./stats";

export const SEED = 20261207;
export const BASE_TIME = Date.parse("2026-12-07T14:00:00Z");

export const PROFILES: Profile[] = [
  {
    id: "openrouter-multi-provider",
    name: "Multi-provider router under 429 pressure",
    short_label: "Multi-provider router",
    domain_archetype: "Multi-Provider LLM Gateway",
    target_company: "Multi-Provider LLM Gateway",
    summary:
      "When the primary provider starts answering 429, the gateway opens its breaker and moves traffic to a healthy lane before the first token, without crossing the cost ceiling.",
    primary_workflow:
      "Upstream 429 burst with circuit-breaker fallback, mid-stream SSE EOF on provider-beta, strict JSON schema tool-call fault.",
    default_fault_scenario: "upstream_429_burst",
    budget_ceiling_usd_per_1m: 12.5,
    sla_ttft_ms: 420,
    providers: ["provider-alpha", "provider-beta", "provider-gamma"],
  },
  {
    id: "deepgram-realtime-voice",
    name: "Real-time voice API with an edge TTFT spike",
    short_label: "Real-time voice API",
    domain_archetype: "Real-Time Voice AI Platform",
    target_company: "Real-Time Voice AI Platform",
    summary:
      "One edge region is slow to the first word; the gateway flags the TTFT spike and shifts new sessions to a faster edge while live calls finish.",
    primary_workflow:
      "High TTFT latency spike on edge node, WebSocket/SSE keepalive drop, audio payload HTTP 400 mismatch.",
    default_fault_scenario: "ttft_edge_spike",
    budget_ceiling_usd_per_1m: 9.0,
    sla_ttft_ms: 300,
    providers: ["provider-alpha", "provider-beta", "provider-gamma"],
  },
  {
    id: "talkdesk-agent-eval-gate",
    name: "Contact-center agent assist behind an eval gate",
    short_label: "Agent-assist eval gate",
    domain_archetype: "Contact-Center AI Agent Assist",
    target_company: "Contact-Center AI Agent Assist",
    summary:
      "A tool-call retry loop is re-sending prompts and tripling spend; the cost guard caps retries and the eval gate holds the next release until calibration recovers.",
    primary_workflow:
      "Runaway retry loop tripling token spend, silent provider latency drift, calibrated eval release blocker.",
    default_fault_scenario: "runaway_retry_cost_guard",
    budget_ceiling_usd_per_1m: 15.0,
    sla_ttft_ms: 650,
    providers: ["provider-alpha", "provider-beta", "provider-gamma"],
  },
];

export const PROFILE_ABBR: Record<ProfileId, string> = {
  "openrouter-multi-provider": "or",
  "deepgram-realtime-voice": "dg",
  "talkdesk-agent-eval-gate": "td",
};

export const SCENARIO_LABELS: Record<ScenarioId, string> = {
  upstream_429_burst: "Upstream 429 Burst",
  mid_stream_sse_eof: "Mid-Stream SSE EOF",
  client_schema_400: "Client Schema 400",
  gateway_timeout_504: "Gateway Timeout 504",
  runaway_retry_cost_guard: "Runaway Retry Cost Guard",
  ttft_edge_spike: "TTFT Edge Spike",
};

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  "provider-alpha": "Provider Alpha",
  "provider-beta": "Provider Beta",
  "provider-gamma": "Provider Gamma",
};

interface ProfileShape {
  endpoint: string;
  model: string;
  phrase: string[];
  providers: Record<ProviderId, { base: number; ttft: number; cost: number; region: string; tpm: number }>;
  /** Seeded fault recipes: code, provider, count. The first entry is the showcase trace, number 001. */
  faults: Array<{ code: FaultCode; provider: ProviderId; count: number }>;
}

export type FaultCode =
  | "UPSTREAM_429_RATE_LIMIT"
  | "SSE_PREMATURE_EOF"
  | "UPSTREAM_TOOLCALL_SCHEMA_DRIFT"
  | "CLIENT_SCHEMA_400"
  | "CLIENT_AUDIO_PAYLOAD_400"
  | "GATEWAY_TIMEOUT_504"
  | "GATEWAY_KEEPALIVE_DROP"
  | "GATEWAY_RETRY_COST_RUNAWAY"
  | "UPSTREAM_TTFT_EDGE_SPIKE"
  | "UPSTREAM_LATENCY_DRIFT";

export const SHAPES: Record<ProfileId, ProfileShape> = {
  "openrouter-multi-provider": {
    endpoint: "/v1/chat/completions",
    model: "router-fast-v2",
    phrase: ["Checking", " provider", " health", " before", " routing", " your", " request", "."],
    providers: {
      "provider-alpha": { base: 150, ttft: 112, cost: 6.2, region: "us-east-edge-1", tpm: 148200 },
      "provider-beta": { base: 205, ttft: 168, cost: 8.4, region: "us-west-edge-2", tpm: 96400 },
      "provider-gamma": { base: 248, ttft: 196, cost: 2.9, region: "eu-central-edge-1", tpm: 61800 },
    },
    faults: [
      { code: "UPSTREAM_429_RATE_LIMIT", provider: "provider-beta", count: 13 },
      { code: "SSE_PREMATURE_EOF", provider: "provider-beta", count: 4 },
      { code: "UPSTREAM_TOOLCALL_SCHEMA_DRIFT", provider: "provider-gamma", count: 3 },
      { code: "GATEWAY_TIMEOUT_504", provider: "provider-gamma", count: 1 },
    ],
  },
  "deepgram-realtime-voice": {
    endpoint: "/v1/listen/stream",
    model: "voice-rt-edge-v3",
    phrase: ["the", " caller", " confirmed", " order", " number", " four", " two", " seven"],
    providers: {
      "provider-alpha": { base: 96, ttft: 74, cost: 4.8, region: "us-east-edge-1", tpm: 212400 },
      "provider-beta": { base: 138, ttft: 121, cost: 5.6, region: "ap-south-edge-3", tpm: 118900 },
      "provider-gamma": { base: 171, ttft: 142, cost: 2.1, region: "eu-west-edge-2", tpm: 74300 },
    },
    faults: [
      { code: "UPSTREAM_TTFT_EDGE_SPIKE", provider: "provider-beta", count: 9 },
      { code: "GATEWAY_KEEPALIVE_DROP", provider: "provider-beta", count: 4 },
      { code: "CLIENT_AUDIO_PAYLOAD_400", provider: "provider-alpha", count: 5 },
      { code: "UPSTREAM_429_RATE_LIMIT", provider: "provider-gamma", count: 3 },
    ],
  },
  "talkdesk-agent-eval-gate": {
    endpoint: "/v1/agent/assist",
    model: "agent-assist-v4",
    phrase: ["Suggested", " reply:", " I", " can", " reset", " that", " account", " now."],
    providers: {
      "provider-alpha": { base: 238, ttft: 186, cost: 7.4, region: "us-east-edge-1", tpm: 84200 },
      "provider-beta": { base: 312, ttft: 244, cost: 9.8, region: "us-central-edge-2", tpm: 66100 },
      "provider-gamma": { base: 356, ttft: 268, cost: 3.6, region: "eu-west-edge-1", tpm: 41800 },
    },
    faults: [
      { code: "GATEWAY_RETRY_COST_RUNAWAY", provider: "provider-beta", count: 6 },
      { code: "UPSTREAM_LATENCY_DRIFT", provider: "provider-beta", count: 7 },
      { code: "UPSTREAM_429_RATE_LIMIT", provider: "provider-beta", count: 4 },
      { code: "SSE_PREMATURE_EOF", provider: "provider-gamma", count: 2 },
    ],
  },
};

export interface FaultSpec {
  layer: FaultLayer;
  http: number;
  failover: boolean;
  retry: number;
  costMult: number;
  ttftMult: number;
  latencyMult: number;
  schemaOk: boolean;
  clientOk: boolean;
  confidence: number;
  frames: "http_error" | "premature_eof" | "malformed" | "keepalive_drop" | "ttft_spike" | "retry_loop" | "slow" | "none";
}

export const FAULT_SPECS: Record<FaultCode, FaultSpec> = {
  UPSTREAM_429_RATE_LIMIT: { layer: "upstream_provider", http: 429, failover: true, retry: 2, costMult: 1.1, ttftMult: 3.6, latencyMult: 4.6, schemaOk: true, clientOk: true, confidence: 0.98, frames: "http_error" },
  SSE_PREMATURE_EOF: { layer: "upstream_provider", http: 200, failover: true, retry: 1, costMult: 1.4, ttftMult: 1.1, latencyMult: 3.2, schemaOk: true, clientOk: true, confidence: 0.94, frames: "premature_eof" },
  UPSTREAM_TOOLCALL_SCHEMA_DRIFT: { layer: "upstream_provider", http: 200, failover: true, retry: 1, costMult: 1.3, ttftMult: 1.2, latencyMult: 2.1, schemaOk: false, clientOk: true, confidence: 0.92, frames: "malformed" },
  CLIENT_SCHEMA_400: { layer: "client", http: 400, failover: false, retry: 0, costMult: 0.05, ttftMult: 0, latencyMult: 0.35, schemaOk: false, clientOk: false, confidence: 0.97, frames: "none" },
  CLIENT_AUDIO_PAYLOAD_400: { layer: "client", http: 400, failover: false, retry: 0, costMult: 0.05, ttftMult: 0, latencyMult: 0.3, schemaOk: false, clientOk: false, confidence: 0.96, frames: "none" },
  GATEWAY_TIMEOUT_504: { layer: "gateway", http: 504, failover: true, retry: 1, costMult: 0.6, ttftMult: 0, latencyMult: 9.5, schemaOk: true, clientOk: true, confidence: 0.91, frames: "none" },
  GATEWAY_KEEPALIVE_DROP: { layer: "gateway", http: 200, failover: true, retry: 1, costMult: 1.2, ttftMult: 1.0, latencyMult: 6.8, schemaOk: true, clientOk: true, confidence: 0.9, frames: "keepalive_drop" },
  GATEWAY_RETRY_COST_RUNAWAY: { layer: "gateway", http: 200, failover: true, retry: 6, costMult: 3.2, ttftMult: 1.4, latencyMult: 5.4, schemaOk: true, clientOk: true, confidence: 0.93, frames: "retry_loop" },
  UPSTREAM_TTFT_EDGE_SPIKE: { layer: "upstream_provider", http: 200, failover: true, retry: 0, costMult: 1.0, ttftMult: 11.5, latencyMult: 3.1, schemaOk: true, clientOk: true, confidence: 0.9, frames: "ttft_spike" },
  UPSTREAM_LATENCY_DRIFT: { layer: "upstream_provider", http: 200, failover: false, retry: 0, costMult: 1.05, ttftMult: 2.2, latencyMult: 2.6, schemaOk: true, clientOk: true, confidence: 0.86, frames: "slow" },
};

export const SCENARIO_FAULT: Record<ScenarioId, (p: ProfileId) => FaultCode> = {
  upstream_429_burst: () => "UPSTREAM_429_RATE_LIMIT",
  mid_stream_sse_eof: () => "SSE_PREMATURE_EOF",
  client_schema_400: (p) => (p === "deepgram-realtime-voice" ? "CLIENT_AUDIO_PAYLOAD_400" : "CLIENT_SCHEMA_400"),
  gateway_timeout_504: () => "GATEWAY_TIMEOUT_504",
  runaway_retry_cost_guard: () => "GATEWAY_RETRY_COST_RUNAWAY",
  ttft_edge_spike: () => "UPSTREAM_TTFT_EDGE_SPIKE",
};

export function fallbackFor(p: ProviderId): ProviderId {
  return p === "provider-alpha" ? "provider-beta" : "provider-alpha";
}

export function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function gauss(rng: () => number): number {
  const u = Math.max(rng(), 1e-9);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function buildFrames(
  rng: () => number,
  kind: FaultSpec["frames"] | "healthy",
  ttft: number,
  phrase: string[],
  provider: ProviderId,
  fallback: ProviderId | null,
): SseFrame[] {
  const frames: SseFrame[] = [];
  let offset = 0;
  let seq = 0;
  const push = (gap: number, f: Omit<SseFrame, "seq" | "offset_ms" | "inter_token_ms">) => {
    offset = round(offset + gap, 1);
    seq += 1;
    frames.push({ seq, offset_ms: offset, inter_token_ms: round(gap, 1), ...f });
  };
  const delta = (w: string) => `{"delta":{"content":"${w}"}}`;
  const stream = (count: number, first: number) => {
    for (let i = 0; i < count; i += 1) {
      const gap = i === 0 ? first : 22 + rng() * 26;
      push(gap, { event_type: "data", status: "ok", payload_excerpt: delta(phrase[i % phrase.length]), anomaly: null });
    }
  };
  switch (kind) {
    case "none":
      return [];
    case "healthy":
      stream(phrase.length, ttft);
      push(18, { event_type: "done", status: "ok", payload_excerpt: "[DONE]", anomaly: null });
      return frames;
    case "http_error":
      push(38 + rng() * 12, {
        event_type: "http_error",
        status: "error",
        payload_excerpt: `{"error":{"code":429,"type":"rate_limited","provider":"${provider}","retry_after":4}}`,
        anomaly: null,
      });
      push(14, { event_type: "failover", status: "warn", payload_excerpt: `{"gateway":"reroute","to":"${fallback ?? "provider-alpha"}"}`, anomaly: null });
      stream(5, Math.max(60, ttft * 0.32));
      push(16, { event_type: "done", status: "ok", payload_excerpt: "[DONE]", anomaly: null });
      return frames;
    case "premature_eof":
      stream(5, ttft);
      push(1240 + rng() * 300, {
        event_type: "eof",
        status: "error",
        payload_excerpt: "stream closed before [DONE] (upstream TCP reset, 0 bytes)",
        anomaly: "premature_eof",
      });
      return frames;
    case "malformed":
      stream(3, ttft);
      push(41, {
        event_type: "data",
        status: "error",
        payload_excerpt: '{"delta":{"tool_calls":[{"function":{"arguments":"{\\"order_id\\": 42,"',
        anomaly: "malformed_json_delta",
      });
      stream(2, 34);
      push(18, { event_type: "done", status: "ok", payload_excerpt: "[DONE]", anomaly: null });
      return frames;
    case "keepalive_drop":
      stream(3, ttft);
      push(15000, { event_type: "comment", status: "warn", payload_excerpt: ": keepalive (expected every 5000ms, missed 2)", anomaly: "keepalive_drop" });
      push(2, { event_type: "eof", status: "error", payload_excerpt: "gateway idle timeout closed stream at 15.0s", anomaly: "premature_eof" });
      return frames;
    case "ttft_spike":
      push(ttft, { event_type: "data", status: "warn", payload_excerpt: delta(phrase[0]), anomaly: "ttft_spike" });
      for (let i = 1; i < 6; i += 1) {
        push(24 + rng() * 20, { event_type: "data", status: "ok", payload_excerpt: delta(phrase[i % phrase.length]), anomaly: null });
      }
      push(16, { event_type: "done", status: "ok", payload_excerpt: "[DONE]", anomaly: null });
      return frames;
    case "retry_loop":
      for (let r = 1; r <= 3; r += 1) {
        push(r === 1 ? 210 : 420, {
          event_type: "retry",
          status: "warn",
          payload_excerpt: `{"gateway":"retry","attempt":${r},"reason":"tool_call_timeout","tokens_resent":1240}`,
          anomaly: null,
        });
      }
      stream(4, ttft);
      push(16, { event_type: "done", status: "ok", payload_excerpt: "[DONE]", anomaly: null });
      return frames;
    case "slow":
      stream(6, ttft);
      for (const f of frames.slice(1)) f.inter_token_ms = round(f.inter_token_ms * 2.4, 1);
      offset = 0;
      for (const f of frames) {
        offset = round(offset + f.inter_token_ms, 1);
        f.offset_ms = offset;
      }
      push(18, { event_type: "done", status: "ok", payload_excerpt: "[DONE]", anomaly: null });
      return frames;
    default:
      return frames;
  }
}

export function headersFor(code: FaultCode | null, traceNum: string, abbr: string, provider: ProviderId, http: number): Record<string, string> {
  const h: Record<string, string> = {
    "x-request-id": `req-${abbr}-${traceNum}`,
    "x-gateway-hop": `gw-edge-0${(Number.parseInt(traceNum.replace(/\D/g, "") || "1", 10) % 3) + 1}`,
    "x-upstream-status": String(http),
    "x-upstream-provider": provider,
  };
  if (code === "UPSTREAM_429_RATE_LIMIT") h["retry-after"] = "4";
  if (code === "GATEWAY_TIMEOUT_504") h["x-gateway-timeout-ms"] = "30000";
  if (code === "GATEWAY_RETRY_COST_RUNAWAY") h["x-retry-attempts"] = "6";
  if (code === "GATEWAY_KEEPALIVE_DROP") h["x-proxy-idle-timeout-ms"] = "15000";
  if (code === "CLIENT_AUDIO_PAYLOAD_400") h["content-type"] = "audio/wav; rate=8000 (declared 16000)";
  return h;
}

export interface SeedBundle {
  traces: Trace[];
  policies: RoutingPolicy[];
  alerts: CostGuardAlert[];
}

export function seedProfile(profile: ProfileId, profileIndex: number): SeedBundle {
  const shape = SHAPES[profile];
  const abbr = PROFILE_ABBR[profile];
  const rng = mulberry32(SEED + profileIndex * 7919);
  const total = 100;

  // Lay out fault codes deterministically: showcase faults first, remainder shuffled.
  const slots: Array<{ code: FaultCode | null; provider: ProviderId | null }> = [];
  for (const f of shape.faults) slots.push({ code: f.code, provider: f.provider });
  const rest: Array<{ code: FaultCode | null; provider: ProviderId | null }> = [];
  for (const f of shape.faults) for (let i = 1; i < f.count; i += 1) rest.push({ code: f.code, provider: f.provider });
  while (slots.length + rest.length < total) rest.push({ code: null, provider: null });
  for (let i = rest.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  const plan = [...slots, ...rest];

  const providerPick = (): ProviderId => {
    const r = rng();
    return r < 0.5 ? "provider-alpha" : r < 0.78 ? "provider-beta" : "provider-gamma";
  };

  let healthyWithFrames = 0;
  const traces: Trace[] = plan.map((slot, i) => {
    const num = String(i + 1).padStart(3, "0");
    const provider = slot.provider ?? providerPick();
    const ps = shape.providers[provider];
    const spec = slot.code ? FAULT_SPECS[slot.code] : null;
    const jitter = Math.exp(gauss(rng) * 0.32);
    const ttftBase = ps.ttft * (0.85 + rng() * 0.3);
    const ttft = round(spec ? (spec.ttftMult === 0 ? 0 : ttftBase * spec.ttftMult) : ttftBase, 1);
    const latency = round(ps.base * jitter * (spec ? spec.latencyMult : 1), 1);
    const promptTokens = 600 + Math.floor(rng() * 1100);
    const completionTokens = spec && spec.layer === "client" ? 0 : 120 + Math.floor(rng() * 340);
    const cost = round(((promptTokens + completionTokens) / 1e6) * ps.cost * (spec ? spec.costMult : 1), 5);
    const fallback = spec?.failover ? fallbackFor(provider) : null;
    let frameKind: FaultSpec["frames"] | "healthy" = spec ? spec.frames : "none";
    if (!spec && healthyWithFrames < 3 && i < 40) {
      frameKind = "healthy";
      healthyWithFrames += 1;
    }
    const frames = buildFrames(rng, frameKind, ttft || ttftBase, shape.phrase, provider, fallback);
    return {
      trace_id: `tr-${abbr}-${num}`,
      profile,
      provider_id: provider,
      fallback_provider_id: fallback,
      endpoint: shape.endpoint,
      model_alias: shape.model,
      http_status: spec ? spec.http : 200,
      ttft_ms: ttft,
      total_latency_ms: latency,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      cost_usd: cost,
      retry_count: spec ? spec.retry : 0,
      failover_triggered: Boolean(spec?.failover),
      fault_layer: spec ? spec.layer : null,
      fault_code: slot.code,
      headers_summary: headersFor(slot.code, num, abbr, provider, spec ? spec.http : 200),
      client_payload_valid: spec ? spec.clientOk : true,
      schema_adherence: spec ? spec.schemaOk : true,
      created_at: iso(BASE_TIME + i * 37_000 + profileIndex * 3_600_000),
      sse_frames: frames,
    };
  });

  const policies: RoutingPolicy[] = [
    {
      id: `pol-${abbr}-1`,
      name: profile === "deepgram-realtime-voice" ? "Edge TTFT Breaker Failover" : profile === "talkdesk-agent-eval-gate" ? "Retry Spend Ceiling Reroute" : "429 Burst Circuit Failover",
      primary_provider: "provider-alpha",
      fallback_provider: "provider-beta",
      low_cost_provider: "provider-gamma",
      max_cost_per_1m_usd: PROFILES[profileIndex].budget_ceiling_usd_per_1m,
      retry_cap: 2,
      breaker_threshold_429: 0.15,
      active: true,
    },
    {
      id: `pol-${abbr}-2`,
      name: "Mid-Stream SSE Reconnect",
      primary_provider: "provider-beta",
      fallback_provider: "provider-alpha",
      low_cost_provider: "provider-gamma",
      max_cost_per_1m_usd: PROFILES[profileIndex].budget_ceiling_usd_per_1m,
      retry_cap: 1,
      breaker_threshold_429: 0.2,
      active: true,
    },
    {
      id: `pol-${abbr}-3`,
      name: "Low-Cost Overflow Lane",
      primary_provider: "provider-gamma",
      fallback_provider: "provider-alpha",
      low_cost_provider: "provider-gamma",
      max_cost_per_1m_usd: round(PROFILES[profileIndex].budget_ceiling_usd_per_1m * 0.5, 2),
      retry_cap: 1,
      breaker_threshold_429: 0.25,
      active: true,
    },
  ];

  const ceiling = PROFILES[profileIndex].budget_ceiling_usd_per_1m;
  const alerts: CostGuardAlert[] = [
    {
      id: `cg-${abbr}-1`,
      severity: "warn",
      rule_name: "Retry Loop Spend Guard",
      provider_id: "provider-beta",
      observed_cost_per_1m: round(ceiling * 1.264, 2),
      ceiling_cost_per_1m: ceiling,
      action_taken: "throttled_and_rerouted_to_provider_gamma",
      created_at: iso(BASE_TIME + 120_000 + profileIndex * 3_600_000),
    },
    {
      id: `cg-${abbr}-2`,
      severity: "info",
      rule_name: "Token Burn Forecast",
      provider_id: "provider-alpha",
      observed_cost_per_1m: round(shape.providers["provider-alpha"].cost * 1.08, 2),
      ceiling_cost_per_1m: ceiling,
      action_taken: "within_budget_no_action",
      created_at: iso(BASE_TIME + 900_000 + profileIndex * 3_600_000),
    },
    {
      id: `cg-${abbr}-3`,
      severity: profile === "talkdesk-agent-eval-gate" ? "critical" : "warn",
      rule_name: profile === "talkdesk-agent-eval-gate" ? "Runaway Retry Token Tripling" : "Burst Retry Budget",
      provider_id: "provider-beta",
      observed_cost_per_1m: round(ceiling * (profile === "talkdesk-agent-eval-gate" ? 3.02 : 1.12), 2),
      ceiling_cost_per_1m: ceiling,
      action_taken: "retry_cap_enforced_and_rerouted_to_provider_gamma",
      created_at: iso(BASE_TIME + 1_800_000 + profileIndex * 3_600_000),
    },
  ];

  return { traces, policies, alerts };
}

/** Reliability episode recipe per profile: [count, mean predicted, positives]. */
export const CALIBRATION_BINS: Record<ProfileId, Array<[number, number, number]>> = {
  "openrouter-multi-provider": [
    [14, 0.06, 0],
    [4, 0.29, 1],
    [3, 0.5, 2],
    [4, 0.75, 3],
    [15, 0.94, 15],
  ],
  "deepgram-realtime-voice": [
    [13, 0.06, 1],
    [4, 0.3, 1],
    [3, 0.5, 2],
    [5, 0.74, 4],
    [15, 0.93, 14],
  ],
  "talkdesk-agent-eval-gate": [
    [11, 0.08, 1],
    [5, 0.3, 2],
    [4, 0.5, 2],
    [6, 0.75, 3],
    [14, 0.94, 11],
  ],
};

export const SCHEMA_ADHERENCE: Record<ProfileId, [number, number]> = {
  "openrouter-multi-provider": [39, 40],
  "deepgram-realtime-voice": [39, 40],
  "talkdesk-agent-eval-gate": [37, 40],
};
