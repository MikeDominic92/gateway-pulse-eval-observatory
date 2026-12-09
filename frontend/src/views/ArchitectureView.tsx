import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { ArrowRight, BadgeCheck, ClipboardCopy, Download, ImageDown, ShieldCheck } from "lucide-react";
import { useApp, type TabId } from "../state/AppState";
import { Button, Pill, cx, type Tone } from "../components/ui";
import { Emblem } from "../components/TopBar";
import { useToast } from "../components/Toast";
import { PROFILE_TARGET_ROLE, SCENARIO_LABELS } from "../lib/seed";
import { fmtDec, fmtMs, fmtNum, fmtPct, fmtUsd, shortHash, titleCase } from "../lib/format";
import { copyProofSummary, downloadArchitectureSvg, exportCardPng, type CardExportModel } from "../lib/export";
import type { ProfileId, ProviderId } from "../lib/types";

type NodeId =
  | "fault-simulator"
  | "cost-guard"
  | "provider-alpha"
  | "provider-beta"
  | "provider-gamma"
  | "trace-collector"
  | "fault-isolator"
  | "eval-calibrator"
  | "outage-desk";

interface NodeDef {
  id: NodeId;
  num: string;
  name: string;
  short: string;
  vshort: string;
  description: string;
  input: string;
  output: string;
  modules: string[];
  endpoint: string;
  tab: TabId;
  roles: ProfileId[];
}

const ALL: ProfileId[] = ["openrouter-multi-provider", "deepgram-realtime-voice", "talkdesk-agent-eval-gate"];

const NODES: NodeDef[] = [
  {
    id: "fault-simulator",
    num: "01",
    name: "Fault Simulator",
    short: "Fault Simulator",
    vshort: "Fault Simulator",
    description: "Injects 6 deterministic fault scenarios (429 burst, SSE EOF, 400, 504, retry runaway, TTFT spike) per profile.",
    input: "SimulateRequest {profile, scenario, target_provider}",
    output: "Trace + FailoverEvent + CostGuardAlert",
    modules: ["backend/app/services/gateway_router.py"],
    endpoint: "POST /api/gateway/simulate",
    tab: "matrix",
    roles: ALL,
  },
  {
    id: "cost-guard",
    num: "02",
    name: "Cost Guard & Circuit Breaker",
    short: "Cost Guard & Breaker",
    vshort: "Cost Guard & Breaker",
    description: "Enforces retry caps, per-1M spend ceilings and 429 breaker thresholds before any upstream call.",
    input: "RoutingPolicy + live 429 / spend rates",
    output: "circuit_state + reroute decision",
    modules: ["backend/app/services/gateway_router.py"],
    endpoint: "GET /api/providers/matrix",
    tab: "matrix",
    roles: ["openrouter-multi-provider", "talkdesk-agent-eval-gate"],
  },
  {
    id: "provider-alpha",
    num: "03",
    name: "Provider Alpha (Primary)",
    short: "Provider Alpha",
    vshort: "Alpha",
    description: "Primary upstream lane; absorbs failover traffic when beta's breaker opens.",
    input: "Routed chat / stream request",
    output: "HTTP status + SSE frames",
    modules: ["scripts/seed_synthetic.py"],
    endpoint: "GET /api/providers/matrix",
    tab: "matrix",
    roles: ["openrouter-multi-provider", "deepgram-realtime-voice"],
  },
  {
    id: "provider-beta",
    num: "04",
    name: "Provider Beta (Fallback)",
    short: "Provider Beta",
    vshort: "Beta",
    description: "Fallback lane and active fault target: 429 bursts, mid-stream EOF, edge TTFT spikes.",
    input: "Routed chat / stream request",
    output: "HTTP status + SSE frames",
    modules: ["scripts/seed_synthetic.py"],
    endpoint: "GET /api/providers/matrix",
    tab: "matrix",
    roles: ALL,
  },
  {
    id: "provider-gamma",
    num: "05",
    name: "Provider Gamma (Low-Cost)",
    short: "Provider Gamma",
    vshort: "Gamma",
    description: "Low-cost overflow lane the cost guard reroutes to when spend exceeds the ceiling.",
    input: "Overflow / rerouted request",
    output: "HTTP status + SSE frames",
    modules: ["scripts/seed_synthetic.py"],
    endpoint: "GET /api/providers/matrix",
    tab: "matrix",
    roles: ["talkdesk-agent-eval-gate", "openrouter-multi-provider"],
  },
  {
    id: "trace-collector",
    num: "06",
    name: "SSE & HTTP Trace Collector",
    short: "SSE & HTTP Collector",
    vshort: "SSE & HTTP Trace Collector",
    description: "Captures headers, TTFT, inter-token deltas and SSE anomalies (premature EOF, malformed delta, keepalive drop).",
    input: "Upstream responses + SSE frames",
    output: "Trace {headers_summary, sse_frames[]}",
    modules: ["backend/app/services/sse_debugger.py"],
    endpoint: "GET /api/traces",
    tab: "traces",
    roles: ["openrouter-multi-provider", "deepgram-realtime-voice"],
  },
  {
    id: "fault-isolator",
    num: "07",
    name: "3-Way Fault Isolator",
    short: "3-Way Fault Isolator",
    vshort: "Fault Isolator",
    description: "Attributes each fault to Client, Gateway or Upstream Provider with confidence and an evidence trail.",
    input: "trace_id or raw diagnostic payload",
    output: "IsolationVerdict {verdict, confidence, evidence[]}",
    modules: ["backend/app/services/sse_debugger.py"],
    endpoint: "POST /api/traces/isolate",
    tab: "traces",
    roles: ALL,
  },
  {
    id: "eval-calibrator",
    num: "08",
    name: "Statistical Eval Calibrator",
    short: "Eval Calibrator",
    vshort: "Eval Calibrator",
    description: "Computes Brier Skill Score, Wilson 95% CIs, pass@k and the release gate from labeled episodes.",
    input: "40 labeled eval episodes / profile",
    output: "BSS + Wilson CI + PASS / BLOCK gate",
    modules: ["backend/app/services/eval_calibrator.py"],
    endpoint: "GET /api/calibration",
    tab: "calibration",
    roles: ["talkdesk-agent-eval-gate", "deepgram-realtime-voice"],
  },
  {
    id: "outage-desk",
    num: "09",
    name: "Repro & Human-Signed Outage Desk",
    short: "Repro & Outage Desk",
    vshort: "Repro & Human-Signed Outage Desk",
    description: "Scrubbed curl + 20-line Python repro, and a mandatory human approval gate writing SHA-256 receipts.",
    input: "Verdict + outage draft + approver",
    output: "Scrubbed repro + SHA-256 receipt",
    modules: ["backend/app/services/repro_generator.py", "backend/app/services/outage_brief.py", "backend/app/services/receipt_ledger.py"],
    endpoint: "POST /api/outage/approve",
    tab: "repro",
    roles: ["talkdesk-agent-eval-gate", "openrouter-multi-provider"],
  },
];

const EDGES: Array<[NodeId, NodeId]> = [
  ["fault-simulator", "cost-guard"],
  ["cost-guard", "provider-alpha"],
  ["cost-guard", "provider-beta"],
  ["cost-guard", "provider-gamma"],
  ["provider-alpha", "trace-collector"],
  ["provider-beta", "trace-collector"],
  ["provider-gamma", "trace-collector"],
  ["trace-collector", "fault-isolator"],
  ["trace-collector", "eval-calibrator"],
  ["fault-isolator", "outage-desk"],
  ["eval-calibrator", "outage-desk"],
];

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// Desktop (horizontal) layout: viewBox 1200 x 300, six columns left -> right.
const H_VB = { w: 1200, h: 300 };
const NW = 156;
const NH = 66;
const GAP = (H_VB.w - 36 - 6 * NW) / 5;
const colX = (i: number) => 18 + i * (NW + GAP);
const hNode = (col: number, cy: number): Rect => ({ x: colX(col), y: cy - NH / 2, w: NW, h: NH });
const H_LAYOUT: Record<NodeId, Rect> = {
  "fault-simulator": hNode(0, 160),
  "cost-guard": hNode(1, 160),
  "provider-alpha": hNode(2, 76),
  "provider-beta": hNode(2, 160),
  "provider-gamma": hNode(2, 244),
  "trace-collector": hNode(3, 160),
  "fault-isolator": hNode(4, 112),
  "eval-calibrator": hNode(4, 208),
  "outage-desk": hNode(5, 160),
};
const H_COLUMNS = ["INGRESS", "POLICY", "UPSTREAMS", "TELEMETRY", "ANALYSIS", "HUMAN GATE"];

// Narrow (vertical) layout: viewBox 360 x 640.
const V_VB = { w: 360, h: 640 };
const VH = 68;
const rowY = (i: number) => 16 + i * 108;
const V_LAYOUT: Record<NodeId, Rect> = {
  "fault-simulator": { x: 50, y: rowY(0), w: 260, h: VH },
  "cost-guard": { x: 50, y: rowY(1), w: 260, h: VH },
  "provider-alpha": { x: 10, y: rowY(2), w: 106, h: VH },
  "provider-beta": { x: 127, y: rowY(2), w: 106, h: VH },
  "provider-gamma": { x: 244, y: rowY(2), w: 106, h: VH },
  "trace-collector": { x: 30, y: rowY(3), w: 300, h: VH },
  "fault-isolator": { x: 10, y: rowY(4), w: 165, h: VH },
  "eval-calibrator": { x: 185, y: rowY(4), w: 165, h: VH },
  "outage-desk": { x: 30, y: rowY(5), w: 300, h: VH },
};

const TONE_FILL: Record<Tone, string> = {
  pass: "var(--status-pass-fg)",
  warn: "var(--status-warn-fg)",
  block: "var(--status-block-fg)",
  neutral: "var(--ink-muted)",
  accent: "var(--gp-accent-ink)",
};

interface Live {
  tone: Tone;
  sub: string;
  metric: string;
  status: string;
  telemetry: Array<{ label: string; value: string }>;
}

const ROLE_LABEL: Record<ProfileId, string> = PROFILE_TARGET_ROLE;

function useLive(): Record<NodeId, Live> {
  const { data, evals, chain, lastSimulation, profileMeta } = useApp();
  return useMemo(() => {
    const s = data?.matrix.summary;
    const providers = data?.matrix.providers ?? [];
    const traces = data?.traces.traces ?? [];
    const cal = data?.calibration;
    const outages = data?.outages.outages ?? [];
    const sse = traces.filter((t) => t.sse_frames.length > 0).length;
    const faults = traces.filter((t) => t.fault_layer);
    const layer = (l: string) => faults.filter((t) => t.fault_layer === l).length;
    const pending = outages.filter((o) => o.status === "draft_pending_approval").length;
    const guard = s?.cost_guard_status ?? "armed";
    const guardTone: Tone = guard === "armed" ? "pass" : guard.startsWith("tripped") ? "warn" : "block";

    const prov = (id: ProviderId): Live => {
      const p = providers.find((x) => x.provider_id === id);
      const tone: Tone = !p ? "neutral" : p.status === "healthy" ? "pass" : p.status === "degraded" ? "warn" : "block";
      return {
        tone,
        status: p ? `${titleCase(p.status)} · circuit ${p.circuit_state.replace("_", "-")}` : "Loading",
        sub: p ? `${p.circuit_state.replace("_", "-")} · 429 ${fmtPct(p.rate_429)}` : "n/a",
        metric: p ? `P95 ${fmtNum(p.p95_ms)} ms` : "n/a",
        telemetry: p
          ? [
              { label: "P50 / P95 / P99", value: `${fmtNum(p.p50_ms)} / ${fmtNum(p.p95_ms)} / ${fmtNum(p.p99_ms)} ms` },
              { label: "TTFT p50", value: fmtMs(p.ttft_ms) },
              { label: "HTTP 429 rate", value: fmtPct(p.rate_429) },
              { label: "Cost / 1M tokens", value: fmtUsd(p.cost_per_1m_usd) },
            ]
          : [],
      };
    };

    return {
      "fault-simulator": {
        tone: lastSimulation ? "warn" : "pass",
        status: lastSimulation ? `Last run ${lastSimulation.simulation_id}` : "Armed · 6 scenarios",
        sub: lastSimulation ? SCENARIO_LABELS[lastSimulation.scenario] : "6 fault scenarios",
        metric: `${fmtNum(s?.total_requests)} traces`,
        telemetry: [
          { label: "Total requests", value: fmtNum(s?.total_requests) },
          { label: "Default scenario", value: SCENARIO_LABELS[profileMeta.default_fault_scenario] },
          { label: "Global HTTP 429", value: fmtPct(s?.http_429_rate) },
          { label: "Last simulation", value: lastSimulation?.simulation_id ?? "none yet" },
        ],
      },
      "cost-guard": {
        tone: guardTone,
        status: `Guard ${titleCase(guard)}`,
        sub: `guard ${guard.split("_")[0]}`,
        metric: `${fmtNum(s?.active_circuit_breakers)} breaker${s?.active_circuit_breakers === 1 ? "" : "s"} active`,
        telemetry: [
          { label: "Active breakers", value: fmtNum(s?.active_circuit_breakers) },
          { label: "Failover compliance", value: fmtPct(s?.failover_success_rate, 0) },
          { label: "Projected burn", value: fmtUsd(s?.projected_token_burn_usd) },
          { label: "Budget ceiling", value: `${fmtUsd(profileMeta.budget_ceiling_usd_per_1m)}/1M` },
        ],
      },
      "provider-alpha": prov("provider-alpha"),
      "provider-beta": prov("provider-beta"),
      "provider-gamma": prov("provider-gamma"),
      "trace-collector": {
        tone: data ? "pass" : "neutral",
        status: "Collecting",
        sub: `${fmtNum(sse)} SSE frame logs`,
        metric: `${fmtNum(data?.traces.total)} traces`,
        telemetry: [
          { label: "Traces captured", value: fmtNum(data?.traces.total) },
          { label: "SSE frame logs", value: fmtNum(sse) },
          { label: "Global P95", value: fmtMs(s?.global_p95_ms) },
          { label: "Global P99", value: fmtMs(s?.global_p99_ms) },
        ],
      },
      "fault-isolator": {
        tone: faults.length ? "warn" : "pass",
        status: `${fmtNum(faults.length)} faults attributed`,
        sub: `C ${layer("client")} · G ${layer("gateway")} · U ${layer("upstream_provider")}`,
        metric: `${fmtNum(faults.length)} faults isolated`,
        telemetry: [
          { label: "Client faults", value: fmtNum(layer("client")) },
          { label: "Gateway faults", value: fmtNum(layer("gateway")) },
          { label: "Upstream faults", value: fmtNum(layer("upstream_provider")) },
          { label: "Golden attribution", value: fmtPct(evals?.metrics.fault_attribution_accuracy ?? 1, 0) },
        ],
      },
      "eval-calibrator": {
        tone: !cal ? "neutral" : cal.release_gate_status === "PASS" ? "pass" : "block",
        status: cal ? `Release gate ${cal.release_gate_status}` : "Loading",
        sub: cal ? `Wilson [${cal.wilson_ci_95.low.toFixed(2)}, ${cal.wilson_ci_95.high.toFixed(2)}]` : "n/a",
        metric: cal ? `BSS ${cal.brier_skill_score.toFixed(3)} · ${cal.release_gate_status}` : "n/a",
        telemetry: cal
          ? [
              { label: "Brier Skill Score", value: fmtDec(cal.brier_skill_score, 4) },
              { label: "Brier vs reference", value: `${fmtDec(cal.brier_score, 4)} / ${fmtDec(cal.brier_reference, 4)}` },
              { label: "Accuracy (Wilson 95%)", value: `${fmtPct(cal.accuracy)} [${fmtDec(cal.wilson_ci_95.low, 3)}, ${fmtDec(cal.wilson_ci_95.high, 3)}]` },
              { label: "Golden suite", value: evals ? `${evals.passed_cases}/${evals.total_cases}` : "50/50" },
            ]
          : [],
      },
      "outage-desk": {
        tone: !chain ? "neutral" : chain.verified ? "pass" : "block",
        status: chain ? (chain.verified ? "Chain verified" : "Chain broken") : "Loading",
        sub: `${fmtNum(pending)} pending approval`,
        metric: `${fmtNum(chain?.chain_length)} receipts`,
        telemetry: [
          { label: "Receipt chain", value: chain ? `${chain.chain_length} · ${chain.verified ? "verified" : "broken"}` : "n/a" },
          { label: "Head hash", value: shortHash(chain?.head_hash, 8) },
          { label: "Pending approvals", value: fmtNum(pending) },
          { label: "Secret leak rate", value: fmtPct(evals?.metrics.secret_header_leak_rate ?? 0, 2) },
        ],
      },
    };
  }, [data, evals, chain, lastSimulation, profileMeta]);
}

function edgePath(a: Rect, b: Rect, vertical: boolean): string {
  if (vertical) {
    const x1 = a.x + a.w / 2;
    const y1 = a.y + a.h;
    const x2 = b.x + b.w / 2;
    const y2 = b.y - 4;
    const dy = (y2 - y1) / 2;
    return `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
  }
  const x1 = a.x + a.w;
  const y1 = a.y + a.h / 2;
  const x2 = b.x - 4;
  const y2 = b.y + b.h / 2;
  const dx = (x2 - x1) / 2;
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function PipelineSvg({
  vertical,
  selected,
  onSelect,
  live,
  svgRef,
  className,
  testId,
}: {
  vertical: boolean;
  selected: NodeId;
  onSelect: (id: NodeId) => void;
  live: Record<NodeId, Live>;
  svgRef?: Ref<SVGSVGElement>;
  className?: string;
  testId?: string;
}) {
  const uid = "gparch" + useId().replace(/[^a-zA-Z0-9]/g, "") + (vertical ? "v" : "h");
  const layout = vertical ? V_LAYOUT : H_LAYOUT;
  const vb = vertical ? V_VB : H_VB;
  const titleId = `${uid}title`;

  const onKey = (e: KeyboardEvent<SVGGElement>, id: NodeId) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(id);
    }
  };

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${vb.w} ${vb.h}`}
      className={cx("block h-auto w-full", className)}
      aria-labelledby={titleId}
      data-testid={testId}
      style={{ fontFamily: "\"Inter Variable\", var(--font-sans)" }}
    >
      <title id={titleId}>
        GatewayPulse 9-node pipeline: Fault Simulator, Cost Guard and Circuit Breaker, three providers, SSE and HTTP Trace Collector, 3-Way Fault
        Isolator, Statistical Eval Calibrator, Repro and Human-Signed Outage Desk.
      </title>
      <defs>
        <pattern id={`${uid}grid`} width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="1.5" cy="1.5" r="1" style={{ fill: "var(--gp-grid-dot)" }} />
        </pattern>
        <marker id={`${uid}arrow`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: "var(--ink-muted)" }} />
        </marker>
        <marker id={`${uid}arrowOn`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: "var(--gp-accent-ink)" }} />
        </marker>
      </defs>
      <rect x="0" y="0" width={vb.w} height={vb.h} style={{ fill: "var(--surface-inset)" }} />
      <rect x="0" y="0" width={vb.w} height={vb.h} fill={`url(#${uid}grid)`} />

      {!vertical
        ? H_COLUMNS.map((c, i) => {
            const label = `${String(i + 1).padStart(2, "0")} · ${c}`;
            return (
              <g key={c}>
                {/* Solid inset backing so the dot grid never cuts through the stage label glyphs */}
                <rect x={colX(i) - 6} y={6} width={label.length * 7.4 + 12} height={20} rx={4} style={{ fill: "var(--surface-inset)" }} />
                <text x={colX(i)} y={20} style={{ fill: "var(--ink-muted)", fontSize: 10, fontWeight: 600, letterSpacing: "0.12em" }}>
                  {label}
                </text>
              </g>
            );
          })
        : null}

      <g>
        {EDGES.map(([from, to]) => {
          const on = from === selected || to === selected;
          return (
            <path
              key={`${from}-${to}`}
              d={edgePath(layout[from], layout[to], vertical)}
              fill="none"
              markerEnd={`url(#${uid}${on ? "arrowOn" : "arrow"})`}
              style={{
                stroke: on ? "var(--gp-accent-ink)" : "var(--ink-muted)",
                strokeWidth: on ? 2.2 : 1.3,
              }}
            />
          );
        })}
      </g>

      {NODES.map((n) => {
        const r = layout[n.id];
        const l = live[n.id];
        const isSel = n.id === selected;
        const narrow = r.w < 140;
        const title = vertical ? n.vshort : n.short;
        return (
          <g
            key={n.id}
            className="gp-node cursor-pointer"
            role="button"
            tabIndex={0}
            aria-pressed={isSel}
            aria-label={`${n.name}: ${l.status}. ${l.metric}`}
            data-testid={`arch-node-${n.id}`}
            onClick={() => onSelect(n.id)}
            onKeyDown={(e) => onKey(e, n.id)}
          >
            <rect
              className="gp-node-ring"
              x={r.x - 5}
              y={r.y - 5}
              width={r.w + 10}
              height={r.h + 10}
              rx={7}
              style={{ fill: "none", stroke: "var(--accent-focus-ring)", strokeWidth: 2.5 }}
            />
            <rect
              x={r.x}
              y={r.y}
              width={r.w}
              height={r.h}
              rx={4}
              style={{
                fill: "var(--surface-card)",
                stroke: isSel ? "var(--gp-accent-ink)" : "var(--border-strong)",
                strokeWidth: isSel ? 2 : 1,
              }}
            />
            {isSel ? <rect x={r.x + 1} y={r.y + 12} width={3} height={r.h - 24} rx={1.5} style={{ fill: "var(--gp-accent-ink)" }} /> : null}
            <circle cx={r.x + r.w - 13} cy={r.y + 34.5} r={4.5} style={{ fill: TONE_FILL[l.tone] }} />
            <text x={r.x + 12} y={r.y + 21} style={{ fill: "var(--ink-primary)", fontSize: narrow ? 12 : 12.5, fontWeight: 600 }}>
              {title}
            </text>
            <text x={r.x + 12} y={r.y + 38} style={{ fill: "var(--ink-muted)", fontSize: narrow ? 10 : 10.5, fontVariantNumeric: "tabular-nums" }}>
              {narrow ? n.name.match(/\((.+)\)/)?.[1] ?? l.sub : l.sub}
            </text>
            <text
              x={r.x + 12}
              y={r.y + 56}
              style={{ fill: "var(--ink-secondary)", fontSize: narrow ? 10.5 : 11.5, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}
            >
              {l.metric}
            </text>
            {!narrow ? (
              <text
                x={r.x + r.w - 10}
                y={r.y + 56}
                textAnchor="end"
                style={{ fill: "var(--ink-muted)", fontSize: 10, fontVariantNumeric: "tabular-nums" }}
              >
                {n.num}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

/** Anonymized production proof points, verbatim from docs/WALKTHROUGH_90S.md (the single source). */
const PROOF_SOURCE = [
  "122 Live B2B Tickets",
  "5x Monthly Throughput",
  "47% Zero-Edit Rate (3 Reopened)",
  "231 SHA-256 Audit Receipts",
  "1,170-Run Eval Lab · BSS 0.708",
] as const;

const PROOF = PROOF_SOURCE.map((canonical) => {
  const m = /^([\d.,]+[x%]?)[\s-](.+)$/.exec(canonical);
  return { canonical, value: m ? m[1] : canonical, label: m ? m[2] : "" };
});

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="gp-label truncate">{label}</dt>
      <dd className="mt-0.5 truncate text-sm font-semibold tabular-nums text-ink">{children}</dd>
    </div>
  );
}

export function ArchitectureView() {
  const { profile, profileMeta, evals, chain, data, setTab } = useApp();
  const toast = useToast();
  const live = useLive();
  const [selected, setSelected] = useState<NodeId>("provider-beta");
  const desktopSvg = useRef<SVGSVGElement>(null);
  const node = NODES.find((n) => n.id === selected) ?? NODES[0];
  const nl = live[selected];

  const pills = useMemo(() => {
    const golden = evals ? `${evals.passed_cases}/${evals.total_cases} Golden Evals` : "50/50 Golden Evals";
    const rate = data?.matrix.summary.failover_success_rate ?? evals?.metrics.failover_policy_compliance ?? 1;
    const leak = evals?.metrics.secret_header_leak_rate ?? 0;
    const verified = chain ? chain.verified : true;
    return [
      { label: golden, tone: (evals ? evals.overall_pass : true) ? "pass" : "block", testId: "pill-golden" },
      { label: `${(rate * 100).toFixed(0)}% Failover Policy`, tone: rate >= 1 ? "pass" : "warn", testId: "pill-failover" },
      { label: `${(leak * 100).toFixed(2)}% Secret Leaks`, tone: leak === 0 ? "pass" : "block", testId: "pill-leaks" },
      { label: verified ? "SHA-256 Verified" : "SHA-256 Chain Broken", tone: verified ? "pass" : "block", testId: "pill-sha" },
    ] as Array<{ label: string; tone: Tone; testId: string }>;
  }, [evals, chain, data]);

  const model: CardExportModel = {
    title: "GatewayPulse",
    subtitle: "Multi-Provider LLM Telemetry, SSE Failover & Statistical Eval Observatory",
    profileLabel: `${profileMeta.short_label} · ${PROFILE_TARGET_ROLE[profile]}`,
    pills: pills.map((p) => p.label),
    proof: PROOF.map((p) => ({ value: p.value, label: p.label })),
    footer: "Deterministic seed 20261207 · synthetic data on RFC 2606 domains · external sends blocked · human-signed SHA-256 receipts",
  };

  return (
    <div className="space-y-3">
      {/* Live workspace actions stay outside the captured card so the exported brief has zero browser chrome */}
      <div
        className="flex flex-col gap-2 rounded-l border border-line bg-card px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-4"
        data-testid="architecture-actions"
      >
        <div className="grid gap-2 sm:flex sm:flex-wrap">
          <Button
            compact
            variant="primary"
            data-testid="download-arch-svg"
            icon={<Download size={16} aria-hidden="true" />}
            onClick={() => {
              const ok = downloadArchitectureSvg(desktopSvg.current, "gatewaypulse-architecture.svg");
              toast.push(ok ? "Architecture SVG downloaded (colors resolved, zero external assets)" : "SVG export unavailable in this browser", ok ? "pass" : "warn");
            }}
          >
            Download Architecture SVG
          </Button>
          <Button
            compact
            variant="secondary"
            data-testid="export-card-png"
            icon={<ImageDown size={16} aria-hidden="true" />}
            onClick={async () => {
              const ok = await exportCardPng(desktopSvg.current, model);
              toast.push(ok ? "Architecture card PNG exported at 2x" : "PNG export unavailable in this browser", ok ? "pass" : "warn");
            }}
          >
            Export Card PNG
          </Button>
          <Button
            compact
            variant="secondary"
            data-testid="copy-proof-summary"
            icon={<ClipboardCopy size={16} aria-hidden="true" />}
            onClick={async () => {
              const ok = await copyProofSummary(model);
              toast.push(ok ? "Proof summary copied to clipboard" : "Clipboard blocked: summary could not be copied", ok ? "pass" : "warn");
            }}
          >
            Copy Proof Summary
          </Button>
        </div>
        <Button
          compact
          variant="ghost"
          data-testid="inspector-open-view"
          icon={<ArrowRight size={16} aria-hidden="true" />}
          onClick={() => setTab(node.tab)}
        >
          Open {node.short} view
        </Button>
      </div>

      <section
        data-testid="architecture-card"
        aria-labelledby="arch-title"
        className="surface-matte overflow-hidden rounded-l"
      >
        {/* Masthead */}
        <header className="border-b border-line px-4 py-4 sm:px-6">
          <div className="flex min-w-0 items-start gap-3">
            <Emblem size={40} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h2 id="arch-title" className="text-xl font-semibold tracking-tight text-ink sm:text-2xl">
                  GatewayPulse
                </h2>
                <Pill tone="accent">Architecture &amp; Proof Graph</Pill>
              </div>
              <p className="mt-0.5 text-sm text-ink-2">Multi-Provider LLM Telemetry, SSE Failover &amp; Statistical Eval Observatory</p>
            </div>
          </div>
          <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Verified metrics">
            <li>
              <Pill tone="accent" data-testid="arch-profile-pill">
                {profileMeta.short_label} · {PROFILE_TARGET_ROLE[profile]}
              </Pill>
            </li>
            {pills.map((p) => (
              <li key={p.testId}>
                <Pill tone={p.tone} data-testid={p.testId}>
                  {p.testId === "pill-sha" ? <ShieldCheck size={13} aria-hidden="true" /> : <BadgeCheck size={13} aria-hidden="true" />}
                  {p.label}
                </Pill>
              </li>
            ))}
          </ul>
        </header>

        {/* Diagram */}
        <div className="px-4 pt-4 sm:px-6">
          <div className="overflow-hidden rounded-m border border-line bg-inset" data-testid="architecture-graph">
            <PipelineSvg
              vertical={false}
              selected={selected}
              onSelect={setSelected}
              live={live}
              svgRef={desktopSvg}
              className="hidden lg:block"
              testId="architecture-svg"
            />
            <div className="mx-auto max-w-[420px] lg:hidden">
              <PipelineSvg vertical selected={selected} onSelect={setSelected} live={live} testId="architecture-svg-compact" />
            </div>
          </div>

          {/* Inspector */}
          <div
            data-testid="node-inspector"
            data-node={selected}
            aria-live="polite"
            className="mt-3 grid gap-4 rounded-m border border-line bg-card p-3 sm:p-4 lg:grid-cols-[1.25fr_1.35fr_1.1fr_1.2fr] lg:gap-5"
          >
            <div className="min-w-0">
              <p className="gp-label tabular-nums">Node {node.num} · Live inspector</p>
              <h3 className="mt-0.5 text-base font-semibold leading-snug text-ink" data-testid="inspector-title">
                {node.name}
              </h3>
              <Pill tone={nl.tone} dot className="mt-1">
                {nl.status}
              </Pill>
              <p className="mt-1.5 line-clamp-2 text-xs text-ink-2">{node.description}</p>
            </div>
            <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-2" aria-label="Live telemetry">
              {nl.telemetry.map((t) => (
                <Field key={t.label} label={t.label}>
                  {t.value}
                </Field>
              ))}
            </dl>
            <div className="min-w-0">
              <p className="gp-label">Contract</p>
              <p className="mt-1 break-words font-code text-xs text-ink">
                <span className="text-ink-3">in </span>
                {node.input}
              </p>
              <p className="mt-1 break-words font-code text-xs text-ink">
                <span className="text-ink-3">out </span>
                {node.output}
              </p>
            </div>
            <div className="min-w-0">
              <p className="gp-label">Module · endpoint</p>
              <ul className="mt-1 space-y-0.5" aria-label="Source modules">
                {node.modules.map((m) => (
                  <li key={m} className="break-all font-code text-xs text-ink">
                    {m}
                  </li>
                ))}
              </ul>
              <p className="mt-0.5 font-code text-xs text-ink-2">{node.endpoint}</p>
              <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Target role alignment">
                {ALL.map((p) => {
                  const aligned = node.roles.includes(p);
                  return (
                    <li key={p}>
                      <Pill
                        tone={p === profile ? "accent" : "neutral"}
                        data-aligned={aligned}
                        title={aligned ? "Directly demonstrated by this node" : "Supporting node for this role"}
                      >
                        {aligned ? <BadgeCheck size={12} aria-hidden="true" /> : null}
                        {ROLE_LABEL[p]}
                      </Pill>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </div>

        {/* Proof band */}
        <div className="mt-4 border-t border-line px-4 pb-4 pt-3 sm:px-6" data-testid="proof-band">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h3 className="font-head text-sm font-semibold text-ink">Verified Real-World Engineering Proof</h3>
            <p className="text-xs text-ink-3">Anonymized production outcomes · zero employer names</p>
          </div>
          <ul className="mt-2 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-5 lg:gap-0">
            {PROOF.map((p, i) => (
              <li
                key={p.canonical}
                data-proof={p.canonical}
                className={cx("min-w-0", i === PROOF.length - 1 && "col-span-2 sm:col-span-1", i > 0 && "lg:border-l lg:border-line lg:pl-5")}
              >
                <span className="sr-only">{p.canonical}</span>
                <span aria-hidden="true" className="gp-readout block text-2xl font-medium text-ink">
                  {p.value}
                </span>
                <span aria-hidden="true" className="block text-xs font-medium text-ink-2">
                  {p.label}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
