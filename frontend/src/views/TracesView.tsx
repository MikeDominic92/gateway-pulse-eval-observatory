import { useEffect, useMemo, useState } from "react";
import { useApp } from "../state/AppState";
import { api } from "../lib/api";
import { GLYPH } from "../lib/telemetry";
import type { FaultLayer, IsolationVerdict, Trace } from "../lib/types";

const LAYER: Record<FaultLayer, string> = { client: "CLIENT", gateway: "GATEWAY", upstream_provider: "UPSTREAM" };

interface Span {
  label: string;
  detail: string;
  start: number;
  dur: number;
  kind: "ok" | "warn" | "crit" | "neutral";
}

function spansFor(t: Trace): { spans: Span[]; total: number; ttftAt: number | null } {
  const total = Math.max(t.total_latency_ms, 1);
  const gw = 4 + (t.trace_id.length % 7) + (t.retry_count > 2 ? 3 : 0);
  const spans: Span[] = [{ label: "client request", detail: `${t.endpoint} · ${t.model_alias}`, start: 0, dur: total, kind: "neutral" }];
  spans.push({ label: "gateway cost guard", detail: `ceiling ${t.headers_summary["x-cost-ceiling-usd-per-1m"] ?? "policy"} $/1M · retry cap ${t.headers_summary["x-retry-cap"] ?? "2"}`, start: 0, dur: gw, kind: "ok" });
  const failed = t.http_status >= 400 || t.fault_layer !== null;
  let ttftAt: number | null = null;
  if (t.failover_triggered && t.fallback_provider_id) {
    const a1 = t.http_status === 429 ? Math.min(total * 0.18, 40 + (total % 60)) : total * 0.38;
    spans.push({ label: `attempt 1 · ${GLYPH[t.provider_id]}`, detail: `HTTP ${t.http_status} · ${t.fault_code ?? "fault"}`, start: gw, dur: a1, kind: "crit" });
    spans.push({ label: "breaker decision", detail: t.http_status === 429 ? `Retry-After ${t.headers_summary["retry-after"] ?? "4"} s · open ${GLYPH[t.provider_id]}` : "pre-first-token check passed", start: gw + a1, dur: 2, kind: "warn" });
    const s2 = gw + a1 + 2;
    spans.push({ label: `failover attempt 2 · ${GLYPH[t.fallback_provider_id]}`, detail: "HTTP 200 · stream completed", start: s2, dur: Math.max(1, total - s2), kind: "ok" });
    ttftAt = Math.min(total, s2 + Math.max(20, t.ttft_ms * 0.4));
  } else {
    spans.push({
      label: `attempt 1 · ${GLYPH[t.provider_id]}`,
      detail: `HTTP ${t.http_status}${t.fault_code ? ` · ${t.fault_code}` : ""}${t.retry_count ? ` · ${t.retry_count} retries` : ""}`,
      start: gw,
      dur: Math.max(1, total - gw),
      kind: failed ? (t.fault_layer === "client" ? "warn" : "crit") : "ok",
    });
    ttftAt = t.ttft_ms > 0 ? Math.min(total, gw + t.ttft_ms) : null;
  }
  return { spans, total, ttftAt };
}

function VerdictGrid({ v }: { v: IsolationVerdict }) {
  return (
    <div className="stack" style={{ gap: 8 }} aria-live="polite">
      <p>
        <span className="tag tag-solid-warn" data-testid="isolation-verdict">
          {LAYER[v.verdict]}
        </span>{" "}
        <span className="mono">{v.fault_code}</span> <span className="muted">· confidence {(v.confidence * 100).toFixed(0)}%</span>
      </p>
      <p>{v.summary}</p>
      <div className="verdict">
        {v.evidence.map((e) => (
          <div key={e.layer} data-fault={e.status === "fault"}>
            <p className="mono" style={{ fontWeight: 600 }}>
              {LAYER[e.layer]} <span className={e.status === "fault" ? "crit" : "muted"}>{e.status}</span>
            </p>
            <p className="muted" style={{ fontSize: 12.5 }}>
              {e.detail}
            </p>
          </div>
        ))}
      </div>
      <p>
        <span className="muted">Next action:</span> {v.recommended_action}
      </p>
    </div>
  );
}

function LiveIsolator() {
  const [status, setStatus] = useState("200");
  const [overhead, setOverhead] = useState("12");
  const [clientOk, setClientOk] = useState(true);
  const [eof, setEof] = useState(false);
  const [v, setV] = useState<IsolationVerdict | null>(null);
  const sOk = /^\d{3}$/.test(status.trim()) && Number(status) >= 100 && Number(status) <= 599;
  const oOk = /^\d{1,6}(\.\d+)?$/.test(overhead.trim());
  const err = !sOk ? "HTTP status must be a 3-digit code between 100 and 599." : !oOk ? "Gateway overhead must be a non-negative number of milliseconds." : null;
  useEffect(() => {
    if (err) return;
    let alive = true;
    void api
      .isolateRaw({
        http_status: Number(status),
        gateway_overhead_ms: Number(overhead),
        client_payload_valid: clientOk,
        provider_id: "provider-beta",
        sse_frames: eof ? [{ seq: 1, offset_ms: 0, inter_token_ms: 0, event_type: "eof", status: "error", payload_excerpt: "", anomaly: "premature_eof" }] : [],
      })
      .then((r) => alive && setV(r));
    return () => {
      alive = false;
    };
  }, [status, overhead, clientOk, eof, err]);
  return (
    <section aria-labelledby="iso-title" className="stack" style={{ gap: 10 }}>
      <div className="section-head">
        <h2 id="iso-title">Live 3-way fault isolator</h2>
        <p>Edit the signals; the verdict recomputes on every keystroke.</p>
      </div>
      <div className="row" style={{ alignItems: "flex-end", gap: 12 }}>
        <label className="field">
          <span>HTTP status</span>
          <input className="input mono" style={{ width: 90 }} value={status} onInput={(e) => setStatus(e.currentTarget.value)} onChange={() => undefined} autoComplete="off" spellCheck={false} inputMode="numeric" aria-invalid={!sOk || undefined} data-testid="iso-status" />
        </label>
        <label className="field">
          <span>Gateway overhead ms</span>
          <input className="input mono" style={{ width: 110 }} value={overhead} onInput={(e) => setOverhead(e.currentTarget.value)} onChange={() => undefined} autoComplete="off" spellCheck={false} inputMode="decimal" aria-invalid={!oOk || undefined} data-testid="iso-overhead" />
        </label>
        <button type="button" role="switch" aria-checked={clientOk} className="switch" style={{ width: "auto" }} onClick={() => setClientOk((x) => !x)}>
          <span className="switch-track" aria-hidden="true" />
          <span>Client payload valid</span>
        </button>
        <button type="button" role="switch" aria-checked={eof} className="switch" style={{ width: "auto" }} onClick={() => setEof((x) => !x)}>
          <span className="switch-track" aria-hidden="true" />
          <span>Premature EOF</span>
        </button>
      </div>
      {err ? (
        <p className="alert" role="alert">
          <strong>Invalid input.</strong> {err}
        </p>
      ) : (
        v && <VerdictGrid v={v} />
      )}
    </section>
  );
}

export function TracesView() {
  const { data, lastSimulation } = useApp();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<IsolationVerdict | null>(null);
  const traces = data?.traces.traces ?? [];
  const query = q.trim().toLowerCase().slice(0, 200);
  const filtered = useMemo(
    () =>
      traces
        .filter((t) => !query || [t.trace_id, t.provider_id, GLYPH[t.provider_id], String(t.http_status), t.fault_code ?? "healthy", t.fault_layer ?? ""].some((f) => f.toLowerCase().includes(query)))
        .slice(0, 80),
    [traces, query],
  );
  const fallbackPick = lastSimulation?.trace.trace_id ?? traces.find((t) => t.failover_triggered)?.trace_id ?? traces[0]?.trace_id ?? null;
  const selected = traces.find((t) => t.trace_id === (sel ?? fallbackPick)) ?? null;
  useEffect(() => {
    if (!selected) return;
    let alive = true;
    void api.isolate(selected.trace_id).then((v) => alive && setVerdict(v));
    return () => {
      alive = false;
    };
  }, [selected]);
  const wf = selected ? spansFor(selected) : null;
  return (
    <div>
      <div className="context">
        <div className="context-lead">
          <h1>Attempt waterfall</h1>
          <p>Every request as the gateway saw it: cost guard, first attempt, breaker decision, and the failover attempt that served the stream.</p>
        </div>
        <p className="mono muted">{traces.length} traces in window</p>
      </div>
      <div className="traces">
        <section aria-labelledby="tl-title">
          <div className="section-head">
            <h2 id="tl-title">Traces</h2>
            <p>{filtered.length} shown</p>
          </div>
          <label className="field" style={{ width: "100%", marginBottom: 8 }}>
            <span>Search id, lane, status or fault code</span>
            <input className="input" type="search" value={q} onInput={(e) => setQ(e.currentTarget.value)} onChange={() => undefined} autoComplete="off" spellCheck={false} data-testid="trace-search" />
          </label>
          <div className="trace-list" role="list">
            {filtered.length === 0 && <p className="muted" style={{ padding: 10 }}>No trace matches “{q.slice(0, 60)}”.</p>}
            {filtered.map((t) => (
              <div role="listitem" key={t.trace_id}>
                <button type="button" className="trace-pick" aria-pressed={selected?.trace_id === t.trace_id} onClick={() => setSel(t.trace_id)}>
                  <span className="mono">{t.trace_id}</span>
                  <span className={`mono ${t.http_status >= 400 ? "crit" : ""}`}>{t.http_status}</span>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {GLYPH[t.provider_id]}
                    {t.failover_triggered && t.fallback_provider_id ? ` → ${GLYPH[t.fallback_provider_id]}` : ""} · {t.fault_code ?? "healthy"}
                  </span>
                  <span className="mono muted">{Math.round(t.total_latency_ms)} ms</span>
                </button>
              </div>
            ))}
          </div>
        </section>
        <section aria-labelledby="wf-title" className="stack">
          <div>
            <div className="section-head">
              <h2 id="wf-title">{selected ? selected.trace_id : "No trace selected"}</h2>
              {wf && <p className="mono">total {wf.total.toFixed(0)} ms{wf.ttftAt !== null ? ` · first token ${wf.ttftAt.toFixed(0)} ms` : ""}</p>}
            </div>
            {wf && (
              <div className="wf panel" style={{ padding: 10 }} data-testid="waterfall">
                {wf.spans.map((s) => (
                  <div key={s.label} style={{ display: "contents" }}>
                    <span>
                      {s.label}
                      <span className="muted" style={{ display: "block", fontSize: 11.5 }}>
                        {s.detail}
                      </span>
                    </span>
                    <span className="wf-track" aria-hidden="true">
                      <span className="wf-span" data-kind={s.kind} style={{ left: `${(s.start / wf.total) * 100}%`, width: `${Math.max(0.4, (s.dur / wf.total) * 100)}%` }} />
                      {wf.ttftAt !== null && s.label.startsWith(selected?.failover_triggered ? "failover" : "attempt 1") && (
                        <span style={{ position: "absolute", top: -2, bottom: -2, width: 1, background: "var(--ink)", left: `${(wf.ttftAt / wf.total) * 100}%` }} />
                      )}
                    </span>
                    <span className="mono" style={{ textAlign: "right" }}>
                      {s.dur.toFixed(0)} ms
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
          {verdict && selected && verdict.trace_id === selected.trace_id && (
            <section aria-labelledby="tv-title">
              <div className="section-head">
                <h2 id="tv-title">Fault isolation for this trace</h2>
              </div>
              <VerdictGrid v={verdict} />
            </section>
          )}
          <LiveIsolator />
        </section>
      </div>
    </div>
  );
}
