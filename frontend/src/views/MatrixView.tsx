import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { useApp } from "../state/AppState";
import { SCENARIO_LABELS } from "../lib/seed";
import { SCENARIO_IDS, type ScenarioId } from "../lib/types";
import { COLS, DIMS, ROWS, GLYPH, PROVIDER_NAME, bubbleUp, buildGrid, buildPopulation, defaultBand, fmtMsShort, type Grid } from "../lib/telemetry";
import { fmtAction } from "../lib/format";
import claims from "../../../claims.json";

const VB_W = 640;
const VB_H = 330;
const PAD = { l: 58, r: 8, t: 8, b: 26 };
const PW = VB_W - PAD.l - PAD.r;
const PH = VB_H - PAD.t - PAD.b;
const CW = PW / COLS;
const RH = PH / ROWS;

function ContextHeader() {
  const { profileMeta, ceiling, setCeiling, scenario, setScenario, injectScenario, simBusy } = useApp();
  const [draft, setDraft] = useState(String(ceiling));
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setDraft(String(ceiling));
    setErr(null);
  }, [ceiling, profileMeta.id]);
  const onCeiling = (v: string) => {
    setDraft(v);
    const n = Number(v);
    if (v.trim() === "" || !/^\d*\.?\d+$/.test(v.trim()) || !Number.isFinite(n) || n <= 0 || n > 1000) {
      setErr("Cost ceiling must be a number above 0 and at most 1000 $/1M.");
      return;
    }
    setErr(null);
    setCeiling(Math.round(n * 100) / 100);
  };
  return (
    <div className="context" data-testid="profile-context" data-active-profile={profileMeta.id}>
      <div className="context-lead">
        <h1 data-testid="profile-name">{profileMeta.name}</h1>
        <p>{profileMeta.summary}</p>
      </div>
      <dl className="slo">
        <div>
          <dt>TTFT SLA</dt>
          <dd>{profileMeta.sla_ttft_ms} ms</dd>
        </div>
        <div>
          <dt>
            <label htmlFor="ceiling">Cost Ceiling $/1M</label>
          </dt>
          <dd>
            <input
              id="ceiling"
              className="input mono"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              value={draft}
              aria-invalid={err ? true : undefined}
              aria-describedby={err ? "ceiling-err" : undefined}
              onInput={(e) => onCeiling(e.currentTarget.value)}
              onChange={() => undefined}
              data-testid="ceiling-input"
            />
          </dd>
        </div>
        <div>
          <dt>50/50 Evals</dt>
          <dd data-claim="eval_pass">{claims.display.eval_pass} pass</dd>
        </div>
        <div>
          <dt>
            <label htmlFor="scenario">Fault scenario</label>
          </dt>
          <dd className="row" style={{ gap: 6 }}>
            <span className="select-wrap">
              <select id="scenario" className="select" value={scenario} onChange={(e) => setScenario(e.target.value as ScenarioId)} data-testid="scenario-select">
                {SCENARIO_IDS.map((s) => (
                  <option key={s} value={s}>
                    {SCENARIO_LABELS[s]}
                  </option>
                ))}
              </select>
            </span>
            <button type="button" className="btn" onClick={() => void injectScenario()} disabled={simBusy} data-testid="inject-scenario">
              Inject
            </button>
          </dd>
        </div>
      </dl>
      {err && (
        <p id="ceiling-err" className="alert" role="alert" style={{ flexBasis: "100%" }}>
          <strong>Invalid ceiling.</strong> {err}
        </p>
      )}
    </div>
  );
}

function Heatmap({ grid, band, setBand, failedShare }: { grid: Grid; band: [number, number]; setBand: (b: [number, number]) => void; failedShare: number }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [cross, setCross] = useState<{ x: number; y: number } | null>(null);
  const [lo, hi] = band[0] <= band[1] ? band : [band[1], band[0]];
  const cellAt = (x: number, y: number) => ({ col: Math.floor((x - PAD.l) / CW), row: ROWS - 1 - Math.floor((y - PAD.t) / RH) });
  const toSvg = (e: PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return null;
    // The SVG keeps its viewBox aspect ratio at width 100%, so a linear rescale is exact.
    const box = svg.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    const pt = { x: ((e.clientX - box.left) / box.width) * VB_W, y: ((e.clientY - box.top) / box.height) * VB_H };
    if (pt.x < PAD.l || pt.x > PAD.l + PW || pt.y < PAD.t || pt.y > PAD.t + PH) return null;
    return { x: pt.x, y: pt.y };
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (e.pointerType !== "mouse") return;
    setCross(toSvg(e));
  };
  const onClick = (e: PointerEvent<SVGSVGElement>) => {
    const p = toSvg(e);
    if (!p) return;
    const { row } = cellAt(p.x, p.y);
    if (e.shiftKey) setBand([Math.min(lo, row), Math.max(hi, row)]);
    else setBand([row, row]);
  };
  const hover = cross ? cellAt(cross.x, cross.y) : null;
  const hoverCell = hover ? grid.cells.find((c) => c.col === hover.col && c.row === hover.row) : null;
  const ticks = [0, 3, 6, 9, 12, ROWS].map((r) => ({ r, ms: grid.rowRange(Math.min(r, ROWS - 1))[r === ROWS ? 1 : 0] }));
  return (
    <div className="chart panel" data-testid="heatmap">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        role="img"
        aria-label={`Latency density heatmap: ${COLS} time buckets by ${ROWS} log-scale duration_ms bands from ${fmtMsShort(grid.lo)} to ${fmtMsShort(grid.hi)}. Selected band ${fmtMsShort(grid.rowRange(lo)[0])} to ${fmtMsShort(grid.rowRange(hi)[1])}. ${Math.round(failedShare * 100)}% of requests failed.`}
        onPointerMove={onMove}
        onPointerLeave={() => setCross(null)}
        onPointerUp={onClick}
        style={{ cursor: cross ? "crosshair" : "default" }}
      >
        <defs>
          <pattern id="graticule" width="50" height="50" patternUnits="userSpaceOnUse" x={PAD.l} y={PAD.t}>
            <path d="M50 0V50M0 50H50" fill="none" stroke="var(--grid)" strokeWidth="1" />
          </pattern>
          <clipPath id="plot-clip">
            <rect x={PAD.l} y={PAD.t} width={PW} height={PH} />
          </clipPath>
        </defs>
        <rect x={PAD.l} y={PAD.t} width={PW} height={PH} fill="var(--bg)" />
        <rect x={PAD.l} y={PAD.t} width={PW} height={PH} fill="url(#graticule)" />
        <g clipPath="url(#plot-clip)">
          {grid.cells.map((c) => {
            const failed = c.failed / c.count >= 0.5;
            const a = 0.16 + 0.84 * Math.sqrt(c.count / grid.maxCount);
            return (
              <rect
                key={`${c.col}-${c.row}`}
                className="heat-cell"
                x={PAD.l + c.col * CW + 1}
                y={PAD.t + (ROWS - 1 - c.row) * RH + 1}
                width={CW - 2}
                height={RH - 2}
                rx="1"
                fill={failed ? "var(--warn)" : "var(--heat-1)"}
                fillOpacity={a}
                data-failed={failed ? "true" : undefined}
              />
            );
          })}
          <rect className="heat-sel" x={PAD.l + 0.75} y={PAD.t + (ROWS - 1 - hi) * RH + 0.75} width={PW - 1.5} height={(hi - lo + 1) * RH - 1.5} rx="1" />
          {cross && (
            <g className="crosshair">
              <line x1={Math.round(cross.x) + 0.5} x2={Math.round(cross.x) + 0.5} y1={PAD.t} y2={PAD.t + PH} />
              <line x1={PAD.l} x2={PAD.l + PW} y1={Math.round(cross.y) + 0.5} y2={Math.round(cross.y) + 0.5} />
            </g>
          )}
        </g>
        {ticks.map((t) => (
          <text key={t.r} x={PAD.l - 6} y={PAD.t + (ROWS - t.r) * RH + 3.5} textAnchor="end">
            {fmtMsShort(t.ms)}
          </text>
        ))}
        <text x={PAD.l} y={VB_H - 8}>
          oldest
        </text>
        <text x={PAD.l + PW / 2} y={VB_H - 8} textAnchor="middle">
          request window, {COLS} buckets
        </text>
        <text x={PAD.l + PW} y={VB_H - 8} textAnchor="end">
          newest
        </text>
      </svg>
      {cross && hover && (
        <div
          className="tooltip"
          style={{
            left: `${Math.min(70, ((cross.x + 10) / VB_W) * 100)}%`,
            top: `${((cross.y + 10) / VB_H) * 100}%`,
          }}
        >
          bucket {hover.col + 1}/{COLS} · {fmtMsShort(grid.rowRange(hover.row)[0])} to {fmtMsShort(grid.rowRange(hover.row)[1])}
          <br />
          {hoverCell ? `${hoverCell.count} req · ${hoverCell.failed} failed` : "0 req"}
        </div>
      )}
    </div>
  );
}

function BubbleUp({ data }: { data: ReturnType<typeof bubbleUp> }) {
  return (
    <div data-testid="bubbleup">
      <div className="legend" style={{ marginTop: 10 }}>
        <span>
          <i className="swatch" style={{ background: "var(--sel)" }} />
          Selected band · <span className="num">{data.selected.toLocaleString("en-US")}</span> req
        </span>
        <span>
          <i className="swatch" style={{ background: "var(--base)" }} />
          Baseline · <span className="num">{data.baseline.toLocaleString("en-US")}</span> req
        </span>
      </div>
      <div className="bubble">
        {DIMS.map((d) => (
          <div key={d.key} className="bubble-dim" data-dim={d.key}>
            <h3 className="mono">{d.label}</h3>
            {data.dims[d.key].map((r) => (
              <div key={r.value} className="bubble-row" title={`${r.value}: selected ${(r.sel * 100).toFixed(1)}%, baseline ${(r.base * 100).toFixed(1)}%`}>
                <span>{r.value}</span>
                <span className="bars" aria-hidden="true">
                  <span className="bar bar-sel" style={{ width: `${r.sel * 100}%` }} />
                  <span className="bar bar-base" style={{ width: `${r.base * 100}%` }} />
                </span>
                <span>
                  {(r.sel * 100).toFixed(0)}% <span className="muted">/ {(r.base * 100).toFixed(0)}%</span>
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function HealthMatrix() {
  const { data, ceiling, runs, profile } = useApp();
  if (!data) return <p className="muted">Loading provider matrix…</p>;
  const { providers, summary, failover_events, cost_guard_alerts } = data.matrix;
  const events = [
    ...runs
      .filter((r) => r.profile === profile)
      .slice(0, 4)
      .map((r) => ({
        at: r.startedAt,
        tone: r.outcome === "failover_blocked" || r.outcome === "cost_blocked" ? "crit" : r.outcome === "completed" ? "pass" : "warn",
        tag: r.outcome === "failover_blocked" ? "BLOCKED" : r.outcome === "cost_blocked" ? "COST" : r.outcome === "truncated" ? "EOF" : r.attempts > 1 ? "FAILOVER" : "STREAM",
        text: `SSE ${r.id}: ${r.badges[r.badges.length - 1] ?? r.outcome} · ${r.tokens} tok${r.ttftMs !== null ? ` · TTFT ${r.ttftMs} ms` : ""}`,
      })),
    ...failover_events.slice(0, 5).map((f) => ({
      at: f.created_at,
      tone: "warn",
      tag: "FAILOVER",
      text: `${GLYPH[f.from_provider]} → ${GLYPH[f.to_provider]} · ${f.trigger_reason} · recovered in ${f.recovery_ms} ms`,
    })),
    ...cost_guard_alerts.slice(0, 4).map((c) => ({
      at: c.created_at,
      tone: c.severity === "critical" ? "crit" : "warn",
      tag: "COST",
      text: `${c.rule_name}: ${GLYPH[c.provider_id]} $${c.observed_cost_per_1m.toFixed(2)}/1M vs ceiling $${c.ceiling_cost_per_1m.toFixed(2)}/1M · ${fmtAction(c.action_taken)}`,
    })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 9);
  return (
    <div className="stack">
      <div className="table-wrap panel" tabIndex={0} role="region" aria-label="Provider health matrix, scrollable">
        <table data-testid="health-matrix">
          <caption className="sr-only">Multi-provider health and cost-guard matrix</caption>
          <thead>
            <tr>
              <th scope="col">Lane</th>
              <th scope="col">Circuit</th>
              <th scope="col" className="n">TTFT</th>
              <th scope="col" className="n">P50 / P95 / P99</th>
              <th scope="col" className="n">429%</th>
              <th scope="col" className="n">$/1M</th>
            </tr>
          </thead>
          <tbody>
            {providers.map((p) => (
              <tr key={p.provider_id} data-testid={`matrix-row-${p.provider_id}`}>
                <th scope="row" style={{ border: 0, borderBottom: "1px solid var(--line-soft)", color: "var(--ink)", fontWeight: 500 }}>
                  {PROVIDER_NAME[p.provider_id]}
                  <span className="muted" style={{ display: "block", fontWeight: 400, fontSize: 11.5 }}>
                    {p.region}
                  </span>
                </th>
                <td>
                  <span className="row" style={{ gap: 6, flexWrap: "nowrap" }} data-testid={`circuit-cell-${p.provider_id}`}>
                    <i className="lamp" data-state={p.circuit_state} aria-hidden="true" />
                    <span className="mono">{p.circuit_state.replace("_", "-")}</span>
                  </span>
                </td>
                <td className="n">{p.ttft_ms.toFixed(0)} ms</td>
                <td className="n">
                  {p.p50_ms.toFixed(0)} / {p.p95_ms.toFixed(0)} / {p.p99_ms.toFixed(0)} ms
                </td>
                <td className={`n ${p.rate_429 >= 0.1 ? "crit" : ""}`}>{(p.rate_429 * 100).toFixed(1)}%</td>
                <td className={`n ${p.cost_per_1m_usd > ceiling ? "over" : ""}`}>
                  ${p.cost_per_1m_usd.toFixed(2)}
                  {p.cost_per_1m_usd > ceiling && <span className="sr-only"> over ceiling</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="slo" style={{ justifyContent: "flex-start" }}>
        <div>
          <dt>Requests</dt>
          <dd data-testid="total-requests">{summary.total_requests.toLocaleString("en-US")}</dd>
        </div>
        <div>
          <dt>Global P95</dt>
          <dd>{summary.global_p95_ms.toFixed(0)} ms</dd>
        </div>
        <div>
          <dt>429 rate</dt>
          <dd>{(summary.http_429_rate * 100).toFixed(1)}%</dd>
        </div>
        <div>
          <dt>Breakers tripped</dt>
          <dd data-testid="breakers-active">{summary.active_circuit_breakers}</dd>
        </div>
        <div>
          <dt>Cost guard</dt>
          <dd>{summary.cost_guard_status.replace(/_/g, " ")}</dd>
        </div>
      </dl>
      <section aria-labelledby="log-title">
        <div className="section-head">
          <h2 id="log-title">Failover &amp; cost-guard event log</h2>
          <p>Ceiling ${ceiling.toFixed(2)}/1M</p>
        </div>
        <ul className="log" data-testid="event-log">
          {events.map((e, i) => (
            <li key={`${e.at}-${i}`}>
              <span className={`tag ${e.tone === "crit" ? "tag-crit" : e.tone === "pass" ? "tag-pass" : "tag-warn"}`}>{e.tag}</span>
              <span>
                {e.text}
                <span className="muted mono" style={{ display: "block", fontSize: 11 }}>
                  {e.at.replace("T", " ").replace(/\.\d+Z$/, "Z")}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function MatrixView() {
  const { data, profile, lastSimulation } = useApp();
  const samples = useMemo(() => (data ? buildPopulation(profile, data.traces.traces) : []), [data, profile]);
  const grid = useMemo(() => buildGrid(samples), [samples]);
  const [band, setBand] = useState<[number, number] | null>(null);
  useEffect(() => setBand(null), [profile, lastSimulation]);
  const active = band ?? defaultBand(samples, grid);
  const bu = useMemo(() => bubbleUp(samples, grid, active), [samples, grid, active]);
  const failedShare = samples.length ? samples.filter((s) => s.failed).length / samples.length : 0;
  const [lo, hi] = active[0] <= active[1] ? active : [active[1], active[0]];
  return (
    <div>
      <ContextHeader />
      <div className="split">
        <section aria-labelledby="heat-title">
          <div className="section-head">
            <h2 id="heat-title">Latency density · duration_ms (log)</h2>
            <label className="row" style={{ gap: 6 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                Band
              </span>
              <span className="select-wrap">
                <select
                  className="select mono"
                  value={`${lo}-${hi}`}
                  onChange={(e) => {
                    const [a, b] = e.target.value.split("-").map(Number);
                    setBand([a, b]);
                  }}
                  data-testid="band-select"
                >
                  {band === null || lo !== hi ? (
                    <option value={`${lo}-${hi}`}>
                      {fmtMsShort(grid.rowRange(lo)[0])} to {fmtMsShort(grid.rowRange(hi)[1])} ({band === null ? "p95 and slower" : "custom"})
                    </option>
                  ) : null}
                  {Array.from({ length: ROWS }, (_, r) => ROWS - 1 - r).map((r) => (
                    <option key={r} value={`${r}-${r}`}>
                      {fmtMsShort(grid.rowRange(r)[0])} to {fmtMsShort(grid.rowRange(r)[1])} · {grid.rowCounts[r]} req
                    </option>
                  ))}
                </select>
              </span>
            </label>
          </div>
          {data ? <Heatmap grid={grid} band={active} setBand={setBand} failedShare={failedShare} /> : <p className="muted">Loading telemetry…</p>}
          <div className="legend" style={{ marginTop: 8 }}>
            <span>
              <i className="swatch" style={{ background: "var(--heat-1)", opacity: 0.35 }} />
              <i className="swatch" style={{ background: "var(--heat-1)" }} />
              request density (sqrt)
            </span>
            <span>
              <i className="swatch" style={{ background: "var(--warn)" }} />
              cell where at least half failed
            </span>
            <span>Click a band, shift-click to extend · {samples.length.toLocaleString("en-US")} requests</span>
          </div>
          <BubbleUp data={bu} />
        </section>
        <section aria-labelledby="matrix-title">
          <div className="section-head">
            <h2 id="matrix-title">Multi-provider health &amp; cost guard</h2>
            <p>{lastSimulation ? `last injection ${lastSimulation.simulation_id}` : "seeded window"}</p>
          </div>
          <HealthMatrix />
        </section>
      </div>
    </div>
  );
}
