import { useEffect, useMemo, useState } from "react";
import { ArrowRight, CheckCircle2, ScanSearch, ShieldAlert, TriangleAlert } from "lucide-react";
import { useApp } from "../state/AppState";
import { api } from "../lib/api";
import { computeSseMetrics } from "../lib/mockApi";
import { useToast } from "../components/Toast";
import { Button, Card, CardHeader, EmptyState, Pill, UiSelect, cx, type Tone } from "../components/ui";
import { fmtMs, fmtPct, fmtUsd } from "../lib/format";
import type { FaultLayer, IsolationVerdict, SseFrame, Trace } from "../lib/types";
import { LAYER_LABEL } from "./MatrixView";

type Filter = "all" | "faults" | "client" | "gateway" | "upstream_provider" | "sse";

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: "all", label: "All traces" },
  { value: "faults", label: "Faults only" },
  { value: "sse", label: "SSE frames present" },
  { value: "client", label: "Client layer" },
  { value: "gateway", label: "Gateway layer" },
  { value: "upstream_provider", label: "Upstream provider layer" },
];

const ANOMALY_LABEL: Record<string, string> = {
  premature_eof: "Premature EOF",
  malformed_json_delta: "Malformed JSON delta",
  keepalive_drop: "Keepalive drop",
  ttft_spike: "TTFT spike",
};

export function statusTone(status: number): Tone {
  if (status >= 500) return "block";
  if (status >= 400) return status === 429 ? "warn" : "block";
  return "pass";
}

function TraceList({ traces, selected, onSelect }: { traces: Trace[]; selected: string | null; onSelect: (id: string) => void }) {
  const [filter, setFilter] = useState<Filter>("all");
  const shown = useMemo(
    () =>
      traces.filter((t) => {
        if (filter === "all") return true;
        if (filter === "faults") return t.fault_code !== null;
        if (filter === "sse") return t.sse_frames.length > 0;
        return t.fault_layer === filter;
      }),
    [traces, filter],
  );
  return (
    <Card aria-labelledby="trace-list-title" className="flex min-w-0 flex-col" data-testid="trace-list">
      <CardHeader id="trace-list-title" eyebrow="Request traces" title="Trace Selector" />
      <div className="border-b border-line p-3">
        <UiSelect<Filter> label="Filter traces" hideLabel testId="trace-filter" value={filter} onChange={setFilter} options={FILTERS} />
        <p className="mt-2 text-xs tabular-nums text-ink-3">
          {shown.length} of {traces.length} traces
        </p>
      </div>
      <ul className="max-h-[26rem] space-y-1 overflow-y-auto p-2 lg:max-h-[46rem]" aria-label="Traces">
        {shown.map((t) => {
          const active = t.trace_id === selected;
          return (
            <li key={t.trace_id}>
              <button
                type="button"
                data-testid={`trace-item-${t.trace_id}`}
                aria-pressed={active}
                onClick={() => onSelect(t.trace_id)}
                className={cx(
                  "gp-press flex min-h-11 w-full cursor-pointer flex-col gap-1 rounded-m border px-3 py-2 text-left",
                  active ? "border-transparent bg-accent-soft" : "border-transparent hover:border-line hover:bg-inset",
                )}
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="truncate font-code text-[0.8125rem] font-semibold tabular-nums text-ink">{t.trace_id}</span>
                  <Pill tone={statusTone(t.http_status)}>HTTP {t.http_status}</Pill>
                </span>
                <span className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-ink-2">
                  <span className="tabular-nums">
                    {t.provider_id}
                    {t.fallback_provider_id ? ` → ${t.fallback_provider_id}` : ""}
                  </span>
                  <span className="tabular-nums text-ink-3">
                    TTFT {t.ttft_ms ? t.ttft_ms.toFixed(0) : "—"} · {t.total_latency_ms.toFixed(0)} ms
                  </span>
                </span>
                {t.fault_code ? (
                  <span className="flex flex-wrap gap-1">
                    <Pill tone={t.fault_layer === "client" ? "warn" : "block"} className="max-w-full">
                      <span className="truncate">{t.fault_code}</span>
                    </Pill>
                    {t.sse_frames.length ? <Pill tone="neutral">{t.sse_frames.length} frames</Pill> : null}
                  </span>
                ) : t.sse_frames.length ? (
                  <Pill tone="neutral">{t.sse_frames.length} frames</Pill>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function FrameRow({ f, maxGap }: { f: SseFrame; maxGap: number }) {
  const tone: Tone = f.status === "error" ? "block" : f.status === "warn" ? "warn" : "pass";
  const width = Math.max(2, Math.min(100, (Math.log10(1 + f.inter_token_ms) / Math.log10(1 + maxGap)) * 100));
  return (
    <li
      className={cx("rounded-m border px-3 py-2", f.anomaly ? "border-block bg-block-bg" : "border-line bg-card")}
      data-testid="sse-frame"
      data-anomaly={f.anomaly ?? ""}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-code text-xs tabular-nums">
        <span className={cx("font-semibold", f.anomaly ? "text-block" : "text-ink")}>#{String(f.seq).padStart(2, "0")}</span>
        <span className={f.anomaly ? "text-ink" : "text-ink-2"}>+{f.offset_ms.toFixed(1)} ms</span>
        <span className="flex min-w-32 flex-1 items-center gap-2">
          <span className="h-1.5 flex-1 rounded-full bg-inset">
            <span
              className={cx("block h-full rounded-full", f.anomaly ? "bg-block" : f.inter_token_ms > 400 ? "bg-warn" : "bg-action")}
              style={{ width: `${width.toFixed(1)}%` }}
            />
          </span>
          <span className={f.anomaly ? "text-ink" : "text-ink-2"}>Δ {f.inter_token_ms.toFixed(1)}</span>
        </span>
        <Pill tone={tone}>{f.event_type}</Pill>
        {f.anomaly ? (
          <Pill tone="block" dot className="font-ui">
            {ANOMALY_LABEL[f.anomaly] ?? f.anomaly}
          </Pill>
        ) : null}
      </div>
      <p className={cx("mt-1 break-all font-code text-xs", f.anomaly ? "text-ink" : "text-ink-2")}>{f.payload_excerpt}</p>
    </li>
  );
}

function FrameStream({ trace }: { trace: Trace }) {
  const m = computeSseMetrics(trace.sse_frames, trace.ttft_ms);
  const maxGap = Math.max(...trace.sse_frames.map((f) => f.inter_token_ms), 50);
  return (
    <Card aria-labelledby="sse-title" data-testid="sse-viewer">
      <CardHeader
        id="sse-title"
        eyebrow={`${trace.endpoint} · ${trace.model_alias}`}
        title="Live SSE Frame Stream"
        description="Frame sequence, offsets, inter-token deltas and semantic anomaly markers."
        actions={<Pill tone={statusTone(trace.http_status)}>HTTP {trace.http_status}</Pill>}
      />
      <dl className="grid grid-cols-2 gap-px border-b border-line bg-line sm:grid-cols-3 xl:grid-cols-6">
        {[
          ["Data frames", String(m.frame_count)],
          ["TTFT", fmtMs(m.ttft_ms)],
          ["Avg inter-token", fmtMs(m.avg_inter_token_ms)],
          ["Max inter-token", fmtMs(m.max_inter_token_ms)],
          ["Premature EOF", m.premature_eof ? "Yes" : "No"],
          ["Malformed JSON", String(m.malformed_json_frames)],
        ].map(([k, v]) => (
          <div key={k} className="bg-card px-3 py-2">
            <dt className="gp-label">{k}</dt>
            <dd
              className={cx(
                "text-sm font-semibold tabular-nums",
                (k === "Premature EOF" && v === "Yes") || (k === "Malformed JSON" && v !== "0") ? "text-block" : "text-ink",
              )}
            >
              {v}
            </dd>
          </div>
        ))}
      </dl>
      <div className="p-3 sm:p-4">
        {trace.sse_frames.length ? (
          <ol className="space-y-1.5" aria-label={`SSE frames for ${trace.trace_id}`}>
            {trace.sse_frames.map((f) => (
              <FrameRow key={f.seq} f={f} maxGap={maxGap} />
            ))}
          </ol>
        ) : (
          <EmptyState>
            No SSE frames captured for this trace (HTTP {trace.http_status} returned before streaming began).
          </EmptyState>
        )}
        <dl className="mt-3 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
          {Object.entries(trace.headers_summary).map(([k, v]) => (
            <div key={k} className="flex min-w-0 justify-between gap-2 border-b border-line py-1">
              <dt className="font-code text-ink-3">{k}</dt>
              <dd className="min-w-0 truncate text-right font-code tabular-nums text-ink">{v}</dd>
            </div>
          ))}
          <div className="flex justify-between gap-2 border-b border-line py-1">
            <dt className="font-code text-ink-3">tokens (prompt / completion)</dt>
            <dd className="font-code tabular-nums text-ink">
              {trace.prompt_tokens} / {trace.completion_tokens}
            </dd>
          </div>
          <div className="flex justify-between gap-2 border-b border-line py-1">
            <dt className="font-code text-ink-3">cost · retries</dt>
            <dd className="font-code tabular-nums text-ink">
              {fmtUsd(trace.cost_usd, 5)} · {trace.retry_count}
            </dd>
          </div>
        </dl>
      </div>
    </Card>
  );
}

const LAYER_ORDER: FaultLayer[] = ["client", "gateway", "upstream_provider"];

function Isolator({ trace, preset }: { trace: Trace; preset: IsolationVerdict | null }) {
  const { setSelectedTraceId, setTab } = useApp();
  const toast = useToast();
  const [verdict, setVerdict] = useState<IsolationVerdict | null>(preset);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setVerdict(preset);
  }, [trace.trace_id, preset]);

  const noFault = verdict ? verdict.evidence.every((e) => e.status === "cleared") : false;

  return (
    <Card aria-labelledby="iso-title" data-testid="isolator">
      <CardHeader
        id="iso-title"
        eyebrow="POST /api/traces/isolate"
        title="3-Way Fault Isolator"
        description="Client vs Gateway vs Upstream Provider with evidence trail and confidence."
        actions={
          <Button
            variant="primary"
            data-testid="isolate-btn"
            disabled={busy}
            icon={<ScanSearch size={16} aria-hidden="true" />}
            onClick={async () => {
              setBusy(true);
              try {
                const v = await api.isolate(trace.trace_id);
                setVerdict(v);
                toast.push(`Isolated ${trace.trace_id}: ${LAYER_LABEL[v.verdict]} (${fmtPct(v.confidence, 0)})`, "pass");
              } finally {
                setBusy(false);
              }
            }}
          >
            Isolate 3-Way Fault
          </Button>
        }
      />
      <div className="p-4 sm:p-5" aria-live="polite">
        {verdict ? (
          <div className="space-y-4" data-testid="isolation-result" data-verdict={verdict.verdict}>
            <div className={cx("rounded-m border px-4 py-3", noFault ? "border-line bg-pass-bg" : "border-line bg-block-bg")}>
              <p className={cx("text-sm font-semibold", noFault ? "text-pass" : "text-block")}>
                {noFault ? "All layers cleared" : `Verdict: ${LAYER_LABEL[verdict.verdict]} fault`} ·{" "}
                <span className="tabular-nums">{fmtPct(verdict.confidence, 0)} confidence</span>
              </p>
              <p className="mt-1 text-sm text-ink">{verdict.summary}</p>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              {LAYER_ORDER.map((layer) => {
                const ev = verdict.evidence.find((e) => e.layer === layer);
                const fault = ev?.status === "fault";
                return (
                  <article
                    key={layer}
                    data-testid={`isolator-card-${layer}`}
                    data-status={fault ? "fault" : "cleared"}
                    className={cx("flex flex-col gap-2 rounded-m border p-3", fault ? "border-block bg-card" : "border-line bg-card")}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-ink">{LAYER_LABEL[layer]}</h3>
                      <Pill tone={fault ? "block" : "pass"} dot>
                        {fault ? "FAULT" : "CLEARED"}
                      </Pill>
                    </div>
                    {fault ? (
                      <p className="flex items-center gap-1.5 text-xs font-semibold tabular-nums text-block">
                        <ShieldAlert size={14} aria-hidden="true" /> {verdict.fault_code} · {fmtPct(verdict.confidence, 0)}
                      </p>
                    ) : (
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-pass">
                        <CheckCircle2 size={14} aria-hidden="true" /> within policy
                      </p>
                    )}
                    <p className="text-sm text-ink-2">{ev?.detail}</p>
                  </article>
                );
              })}
            </div>
            <div className="rounded-m border border-line bg-inset px-4 py-3">
              <p className="gp-label">Recommended mitigation</p>
              <p className="mt-1 text-sm text-ink">{verdict.recommended_action}</p>
            </div>
            <Button
              variant="soft"
              data-testid="send-to-repro"
              icon={<ArrowRight size={16} aria-hidden="true" />}
              onClick={() => {
                setSelectedTraceId(trace.trace_id);
                setTab("repro");
              }}
            >
              Send to Repro Exporter
            </Button>
          </div>
        ) : (
          <div className="flex items-start gap-3 text-sm text-ink-2">
            <TriangleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-warn" />
            <p>
              Run the isolator to attribute <span className="font-code font-semibold text-ink">{trace.trace_id}</span> to the client,
              gateway or upstream provider layer.
            </p>
          </div>
        )}
      </div>
    </Card>
  );
}

export function TracesView() {
  const { data, selectedTraceId, setSelectedTraceId, lastSimulation } = useApp();
  const traces = data?.traces.traces ?? [];
  const selected = traces.find((t) => t.trace_id === selectedTraceId) ?? traces.find((t) => t.sse_frames.length > 0) ?? traces[0];
  if (!data) return <EmptyState>Loading traces…</EmptyState>;
  if (!selected) return <EmptyState>No traces recorded for this profile yet.</EmptyState>;
  const preset = lastSimulation && lastSimulation.trace.trace_id === selected.trace_id ? lastSimulation.isolation_verdict : null;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <TraceList traces={traces} selected={selected.trace_id} onSelect={setSelectedTraceId} />
      <div className="min-w-0 space-y-4">
        <FrameStream trace={selected} />
        <Isolator key={selected.trace_id} trace={selected} preset={preset} />
      </div>
    </div>
  );
}
