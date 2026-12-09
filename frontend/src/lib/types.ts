// Shared API contract types (Track 1 <-> Track 2). Mirrors shared-api-contract.md.

export type ProfileId =
  | "openrouter-multi-provider"
  | "deepgram-realtime-voice"
  | "talkdesk-agent-eval-gate";

export const PROFILE_IDS: readonly ProfileId[] = [
  "openrouter-multi-provider",
  "deepgram-realtime-voice",
  "talkdesk-agent-eval-gate",
] as const;

export type ProviderId = "provider-alpha" | "provider-beta" | "provider-gamma";
export const PROVIDER_IDS: readonly ProviderId[] = ["provider-alpha", "provider-beta", "provider-gamma"];

export type ScenarioId =
  | "upstream_429_burst"
  | "mid_stream_sse_eof"
  | "client_schema_400"
  | "gateway_timeout_504"
  | "runaway_retry_cost_guard"
  | "ttft_edge_spike";

export const SCENARIO_IDS: readonly ScenarioId[] = [
  "upstream_429_burst",
  "mid_stream_sse_eof",
  "client_schema_400",
  "gateway_timeout_504",
  "runaway_retry_cost_guard",
  "ttft_edge_spike",
];

export type FaultLayer = "client" | "gateway" | "upstream_provider";

export interface HealthResponse {
  status: string;
  app: string;
  llm_mode: string;
  db_dialect: string;
  seed: number;
  default_profile: ProfileId;
  provider_simulator: string;
  counts: Record<string, number>;
}

export interface Profile {
  id: ProfileId;
  name: string;
  short_label: string;
  domain_archetype: string;
  target_company: string;
  summary: string;
  primary_workflow: string;
  default_fault_scenario: ScenarioId;
  budget_ceiling_usd_per_1m: number;
  sla_ttft_ms: number;
  providers: ProviderId[];
}

export interface ProfilesResponse {
  default_profile: ProfileId;
  profiles: Profile[];
}

export interface ResetResponse {
  ok: boolean;
  seed: number;
  counts: Record<string, number>;
  reset_at: string;
}

export type CircuitState = "closed" | "half_open" | "open";
export type ProviderStatus = "healthy" | "degraded" | "down";

export interface ProviderRow {
  provider_id: ProviderId;
  display_name: string;
  role: "primary" | "fallback" | "low_cost";
  region: string;
  status: ProviderStatus;
  circuit_state: CircuitState;
  p50_ms: number;
  p95_ms: number;
  p99_ms: number;
  ttft_ms: number;
  rate_429: number;
  error_rate: number;
  tokens_per_min: number;
  cost_per_1m_usd: number;
  token_burn_usd: number;
  request_count: number;
}

export interface RoutingPolicy {
  id: string;
  name: string;
  primary_provider: ProviderId;
  fallback_provider: ProviderId;
  low_cost_provider: ProviderId;
  max_cost_per_1m_usd: number;
  retry_cap: number;
  breaker_threshold_429: number;
  active: boolean;
}

export interface FailoverEvent {
  id: string;
  trace_id: string;
  from_provider: ProviderId;
  to_provider: ProviderId;
  trigger_reason: string;
  recovery_ms: number;
  policy_compliant: boolean;
  created_at: string;
}

export interface CostGuardAlert {
  id: string;
  severity: "info" | "warn" | "critical";
  rule_name: string;
  provider_id: ProviderId;
  observed_cost_per_1m: number;
  ceiling_cost_per_1m: number;
  action_taken: string;
  created_at: string;
}

export interface MatrixSummary {
  total_requests: number;
  global_p50_ms: number;
  global_p95_ms: number;
  global_p99_ms: number;
  http_429_rate: number;
  failover_success_rate: number;
  projected_token_burn_usd: number;
  active_circuit_breakers: number;
  cost_guard_status: string;
}

export interface MatrixResponse {
  profile: ProfileId;
  summary: MatrixSummary;
  providers: ProviderRow[];
  routing_policies: RoutingPolicy[];
  failover_events: FailoverEvent[];
  cost_guard_alerts: CostGuardAlert[];
}

export type SseAnomaly = "premature_eof" | "malformed_json_delta" | "keepalive_drop" | "ttft_spike" | null;

export interface SseFrame {
  seq: number;
  offset_ms: number;
  inter_token_ms: number;
  event_type: string;
  status: "ok" | "warn" | "error";
  payload_excerpt: string;
  anomaly: SseAnomaly | string | null;
}

export interface Trace {
  trace_id: string;
  profile: ProfileId;
  provider_id: ProviderId;
  fallback_provider_id: ProviderId | null;
  endpoint: string;
  model_alias: string;
  http_status: number;
  ttft_ms: number;
  total_latency_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd: number;
  retry_count: number;
  failover_triggered: boolean;
  fault_layer: FaultLayer | null;
  fault_code: string | null;
  headers_summary: Record<string, string>;
  client_payload_valid: boolean;
  schema_adherence: boolean;
  created_at: string;
  sse_frames: SseFrame[];
}

export interface TracesResponse {
  profile: ProfileId;
  total: number;
  traces: Trace[];
}

export interface EvidenceItem {
  layer: FaultLayer;
  status: "cleared" | "fault";
  detail: string;
}

export interface SseMetrics {
  frame_count: number;
  ttft_ms: number;
  avg_inter_token_ms: number;
  max_inter_token_ms: number;
  premature_eof: boolean;
  malformed_json_frames: number;
}

export interface IsolationVerdict {
  trace_id: string | null;
  verdict: FaultLayer;
  confidence: number;
  fault_code: string;
  summary: string;
  evidence: EvidenceItem[];
  sse_metrics: SseMetrics;
  recommended_action: string;
}

export interface SimulateRequest {
  profile: ProfileId;
  scenario: ScenarioId;
  target_provider: ProviderId;
  enforce_cost_guard: boolean;
  max_cost_per_1m_usd: number;
  /** Operator retry cap override (1 to 4). Omitted: the profile routing policy cap applies. */
  retry_cap?: number;
}

export interface GuardConfig {
  enforce_cost_guard: boolean;
  max_cost_per_1m_usd: number;
  retry_cap: number;
}

export interface SimulateResponse {
  ok: boolean;
  simulation_id: string;
  profile: ProfileId;
  scenario: ScenarioId;
  trace: Trace;
  failover_event: FailoverEvent | null;
  cost_guard_alert: CostGuardAlert | null;
  isolation_verdict: IsolationVerdict;
  sse_frames: SseFrame[];
  guard_config?: GuardConfig;
}

export interface ReproRequest {
  trace_id: string;
  profile: ProfileId;
  raw_headers?: Record<string, string>;
}

export interface ReproResponse {
  trace_id: string;
  primary_provider: ProviderId;
  suspect_provider: ProviderId;
  scrubbed_headers_count: number;
  secret_leak_check: "PASS" | "FAIL";
  curl_command: string;
  python_script: string;
  python_line_count: number;
}

export interface WilsonCI {
  low: number;
  high: number;
  n: number;
  k: number;
}

export interface ReliabilityBin {
  bin_index: number;
  bin_label: string;
  mean_predicted: number;
  observed_frequency: number;
  count: number;
  wilson_low: number;
  wilson_high: number;
}

export interface CalibrationResponse {
  profile: ProfileId;
  episode_count: number;
  brier_score: number;
  brier_reference: number;
  brier_skill_score: number;
  accuracy: number;
  wilson_ci_95: WilsonCI;
  pass_at_1: number;
  pass_at_3: number;
  pass_pow_3: number;
  p50_ms: number;
  p95_ms: number;
  p99_ms: number;
  schema_adherence_rate: number;
  release_gate_status: "PASS" | "BLOCK";
  release_gate_reason: string;
  reliability_bins: ReliabilityBin[];
}

export interface Outage {
  id: string;
  profile: ProfileId;
  title: string;
  severity: string;
  status: string;
  affected_provider: ProviderId;
  workaround_provider: ProviderId;
  customer_impact: string;
  draft_brief: string;
  workaround_steps: string[];
  approved_by: string | null;
  approved_at: string | null;
  receipt_hash: string | null;
  prev_receipt_hash: string | null;
  external_send_blocked: boolean;
}

export interface OutagesResponse {
  profile: ProfileId;
  outages: Outage[];
}

export interface ApproveRequest {
  outage_id: string;
  approver_name: string;
  decision: "approved" | "rejected";
  notes: string;
}

export interface Receipt {
  receipt_id: string;
  seq: number;
  outage_id: string;
  approver_name: string;
  decision: string;
  notes: string;
  external_send_blocked: boolean;
  delivery_mode: string;
  prev_receipt_hash: string;
  receipt_hash: string;
  created_at: string;
}

export interface ApproveResponse {
  ok: boolean;
  outage: Outage;
  receipt: Receipt;
}

export interface VerifyResponse {
  verified: boolean;
  chain_length: number;
  genesis_hash: string;
  head_hash: string;
  broken_links: Array<number | string | Record<string, unknown>>;
  receipts: Receipt[];
}

export interface ThresholdResult {
  op: string;
  target: number;
  actual: number;
  pass: boolean;
}

export interface EvalCategory {
  name: string;
  passed: number;
  total: number;
  wilson_low: number;
  wilson_high: number;
}

export interface EvalsResponse {
  suite_name: string;
  total_cases: number;
  passed_cases: number;
  overall_pass: boolean;
  generated_at: string;
  metrics: {
    fault_attribution_accuracy: number;
    failover_policy_compliance: number;
    calibration_math_error: number;
    secret_header_leak_rate: number;
    brier_skill_score: number;
    overall_wilson_ci_95: WilsonCI;
  };
  thresholds: Record<string, ThresholdResult>;
  categories: EvalCategory[];
}

export type RuntimeMode = "probing" | "live" | "mock";
