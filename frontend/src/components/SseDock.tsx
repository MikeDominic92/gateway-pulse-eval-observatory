import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { useApp } from "../state/AppState";
import { KNOB_META } from "../lib/sseSimulator";
import { RAW_SAMPLES, buildStreamRepro, diagnoseRaw } from "../lib/diagnose";
import { SHAPES } from "../lib/seed";
import { CopyButton } from "../views/ReproView";

const KIND_LABEL = { http: "http", gateway: "gateway", data: "data", comment: "comment", done: "done", error: "error", discarded: "discard" } as const;

function useDesktop(): boolean {
  const q = "(min-width: 768px)";
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const h = () => setM(mq.matches);
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, []);
  return m;
}

function DiagnosticPane() {
  const { prefs, setRawSse, profile } = useApp();
  const text = prefs.rawSse;
  const dx = useMemo(() => diagnoseRaw(text), [text]);
  const repro = useMemo(() => buildStreamRepro(text, SHAPES[profile].model), [text, profile]);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <h3>Raw SSE / diagnostic input</h3>
      <div className="row" role="group" aria-label="Diagnostic samples" style={{ gap: 6 }}>
        {Object.entries(RAW_SAMPLES).map(([k, s]) => (
          <button key={k} type="button" className="btn" onClick={() => setRawSse(s.text)} data-testid={`raw-sample-${k}`}>
            {s.label}
          </button>
        ))}
      </div>
      <label className="field" style={{ width: "100%" }}>
        <span>Paste a raw text/event-stream body, status line or error payload</span>
        <textarea
          className="textarea"
          rows={6}
          value={text}
          spellCheck={false}
          autoComplete="off"
          placeholder={'data: {"choices":[...]}\n\ndata: [DONE]'}
          onInput={(e) => setRawSse(e.currentTarget.value)}
          onChange={() => undefined}
          data-testid="raw-sse-input"
        />
      </label>
      <div aria-live="polite" className="stack" style={{ gap: 6 }} data-testid="raw-verdict-region">
        <p>
          <span className={`tag ${dx.verdict === "NONE" ? "" : "tag-solid-warn"}`} data-testid="raw-verdict">
            {dx.verdict === "NONE" ? "NO FAULT" : dx.verdict}
          </span>{" "}
          <span className="mono">{dx.code}</span>
        </p>
        <p>{dx.summary}</p>
        {dx.findings.map((f, i) => (
          <p key={i} className="finding" data-sev={f.sev} style={{ fontSize: 12.5 }}>
            {f.text}
          </p>
        ))}
        {!dx.empty && (
          <p className="mono muted">
            {dx.events} events · {dx.comments} comments{dx.discarded ? " · 1 trailing event discarded" : ""}
          </p>
        )}
      </div>
      <details>
        <summary className="btn btn-quiet" style={{ display: "inline-flex" }}>
          Scrubbed repro · secret_leak_check: "<span data-testid="raw-leak-check">{repro.secret_leak_check}</span>"
        </summary>
        <div className="stack" style={{ gap: 6, marginTop: 6 }}>
          <div className="row">
            <CopyButton text={repro.curl} label="Copy curl" />
            <CopyButton text={repro.python} label={`Copy Python (${repro.pythonLines} lines)`} />
          </div>
          <pre className="code" tabIndex={0} aria-label="curl repro" data-testid="raw-curl">
            {repro.curl}
          </pre>
          <pre className="code" tabIndex={0} aria-label="Python repro" data-testid="raw-python">
            {repro.python}
          </pre>
        </div>
      </details>
    </div>
  );
}

export function SseDock() {
  const { prefs, setKnob, setDockOpen, live, runs, startStream, ceiling } = useApp();
  const desktop = useDesktop();
  const open = prefs.dockOpen ?? desktop;
  const [height, setHeight] = useState(320);
  const drag = useRef<{ y: number; h: number } | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const shown = live.result ?? (live.running ? null : runs[0] ?? null);
  const frames = live.running || live.result ? live.frames : (runs[0]?.frames ?? []);

  useEffect(() => {
    const el = tableRef.current;
    if (el && live.running) el.scrollTop = el.scrollHeight;
  }, [frames.length, live.running]);

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = { y: e.clientY, h: height };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const max = Math.round(window.innerHeight * 0.7);
    setHeight(Math.min(max, Math.max(180, drag.current.h + (drag.current.y - e.clientY))));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowUp") setHeight((h) => Math.min(Math.round(window.innerHeight * 0.7), h + 24));
    if (e.key === "ArrowDown") setHeight((h) => Math.max(180, h - 24));
  };

  const status = live.running ? "STREAMING" : shown ? shown.badges.find((b) => b.startsWith("FAILOVER BLOCKED")) ?? shown.outcome.replace(/_/g, " ").toUpperCase() : "IDLE";
  return (
    <section className="dock" aria-labelledby="dock-title" data-testid="sse-dock" data-open={open}>
      {open && desktop && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize SSE dock"
          aria-valuenow={height}
          aria-valuemin={180}
          aria-valuemax={900}
          tabIndex={0}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={() => (drag.current = null)}
          onKeyDown={onKey}
          style={{ height: 6, marginTop: -3, cursor: "ns-resize", position: "relative", zIndex: 2 }}
        />
      )}
      <div className="dock-bar">
        <h2 id="dock-title">Live SSE frame stream</h2>
        <span className={`tag ${status.startsWith("FAILOVER BLOCKED") || status === "COST BLOCKED" ? "tag-solid-crit" : live.running ? "tag-warn" : "tag-pass"}`} data-testid="stream-status">
          {status}
        </span>
        {shown && (
          <span className="dock-stats" data-testid="stream-stats">
            <span>
              TTFT <b>{shown.ttftMs ?? "n/a"}</b> ms
            </span>
            <span>
              gap p50/p95 <b>{shown.gapP50Ms ?? "n/a"}</b>/<b>{shown.gapP95Ms ?? "n/a"}</b> ms
            </span>
            <span>
              <b>{shown.tokPerSec ?? "n/a"}</b> tok/s
            </span>
            <span>
              U+FFFD <b data-testid="fffd-count">{shown.replacementChars}</b> (naive {shown.naiveReplacementChars})
            </span>
            <span>
              oracle <b data-testid="oracle-match">{shown.oracleMatch ? "match" : "MISMATCH"}</b> {shown.parserEvents}/{shown.oracleEvents}
            </span>
          </span>
        )}
        <span className="row" style={{ marginLeft: "auto", gap: 6 }}>
          <button type="button" className="btn btn-primary" onClick={() => void startStream()} disabled={live.running} data-testid="run-stream">
            {live.running ? "Streaming…" : "Run stream"}
          </button>
          <button type="button" className="btn" aria-expanded={open} aria-controls="dock-body" onClick={() => setDockOpen(!open)} data-testid="dock-toggle">
            {open ? "Collapse" : "Expand"}
          </button>
        </span>
      </div>
      {open && (
        <div id="dock-body" className="dock-body" style={desktop ? ({ "--dock-h": `${height}px` } as CSSProperties) : undefined}>
          <div>
            <h3>Fault knobs</h3>
            <p className="muted" style={{ fontSize: 12, margin: "2px 0 6px" }}>
              Seeded mulberry32 · seed {20261207 + prefs.runCounter + 1} next · ceiling ${ceiling.toFixed(2)}/1M
            </p>
            <div role="group" aria-label="Fault knobs" className="stack" style={{ gap: 2 }}>
              {KNOB_META.map((k) => (
                <button key={k.key} type="button" role="switch" aria-checked={prefs.knobs[k.key]} className="switch" onClick={() => setKnob(k.key, !prefs.knobs[k.key])} data-testid={`knob-${k.key}`}>
                  <span className="switch-track" aria-hidden="true" />
                  <span className="switch-label">
                    <span>{k.label}</span>
                    <small>{k.hint}</small>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div ref={tableRef} tabIndex={0} role="region" aria-label="SSE frames, scrollable">
            {shown && shown.badges.length > 0 && (
              <p className="row" style={{ gap: 6, marginBottom: 6 }} data-testid="stream-badges">
                {shown.badges.map((b) => (
                  <span key={b} className={`tag ${b.startsWith("FAILOVER BLOCKED") || b.startsWith("COST") ? "tag-solid-crit" : b.startsWith("[DONE]") || b.startsWith("TRUNCATED") ? "tag-solid-warn" : "tag-warn"}`}>
                    {b}
                  </span>
                ))}
              </p>
            )}
            {shown && (
              <p style={{ fontSize: 12.5, marginBottom: 6 }} data-testid="stream-verdict">
                <span className="tag">{shown.verdict === "NONE" ? "NO FAULT" : shown.verdict}</span> {shown.verdictReason}
              </p>
            )}
            {frames.length === 0 ? (
              <p className="muted">
                No stream yet. Flip a knob and press Run stream, or press Simulate 429 Failover. Frames arrive over a real ReadableStream and are parsed per WHATWG §9.2.
              </p>
            ) : (
              <table className="frames" data-testid="frames-table">
                <caption className="sr-only">SSE frames in arrival order</caption>
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">t ms</th>
                    <th scope="col">gap</th>
                    <th scope="col">lane</th>
                    <th scope="col">type</th>
                    <th scope="col">frame</th>
                  </tr>
                </thead>
                <tbody>
                  {frames.map((f) => (
                    <tr key={f.seq} data-kind={f.kind} data-testid="frame-row">
                      <td>{f.seq}</td>
                      <td>{f.atMs.toFixed(1)}</td>
                      <td>{f.gapMs === null ? "" : f.gapMs.toFixed(1)}</td>
                      <td>{f.provider}</td>
                      <td>{KIND_LABEL[f.kind]}</td>
                      <td className="data" title={f.text}>
                        {f.text}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {shown && shown.text && (
              <p className="mono muted" style={{ marginTop: 6 }} data-testid="decoded-text">
                decoded: {shown.text}
              </p>
            )}
          </div>
          <div>
            <DiagnosticPane />
          </div>
        </div>
      )}
    </section>
  );
}
