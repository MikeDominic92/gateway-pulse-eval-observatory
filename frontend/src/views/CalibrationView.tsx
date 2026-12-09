import { useMemo } from "react";
import { useApp } from "../state/AppState";
import { OVERCONFIDENT_BINS, REFERENCE_ROWS, REFERENCE_RUNS, profileBins, toRows } from "../lib/cohorts";
import { BSS_UNDEFINED, Z95, brierReport, fmt4, parseCount, parseOutcomes, parseProbabilities, scoreCohort, wilsonInterval, type CohortBin } from "../lib/stats";
import type { CohortRow } from "../lib/persistence";
import claims from "../../../claims.json";

const GATE_BSS = 0.5;
const GATE_MIN_RUNS = 30;
const MAX_BIN = 100_000;

function parseRows(rows: CohortRow[]): { bins: CohortBin[]; errors: string[] } {
  const bins: CohortBin[] = [];
  const errors: string[] = [];
  rows.forEach((r, i) => {
    const label = `Bin ${i + 1}`;
    const mean = parseProbabilities(r.mean, `${label} forecast`);
    const count = parseCount(r.count, `${label} runs`, MAX_BIN);
    const pos = parseCount(r.positives, `${label} positives`, MAX_BIN);
    if (!mean.ok) errors.push(mean.error);
    else if (mean.value.length !== 1) errors.push(`${label} forecast: enter a single probability.`);
    if (!count.ok) errors.push(count.error);
    if (!pos.ok) errors.push(pos.error);
    if (mean.ok && mean.value.length === 1 && count.ok && pos.ok) {
      if (pos.value > count.value) errors.push(`${label}: positives (${pos.value}) exceed runs (${count.value}).`);
      else bins.push({ mean: mean.value[0], count: count.value, positives: pos.value });
    }
  });
  return { bins, errors };
}

function Reliability({ report }: { report: ReturnType<typeof scoreCohort> }) {
  const X = (p: number) => 12 + Math.min(1, Math.max(0, p)) * 84;
  const Y = (o: number) => 88 - Math.min(1, Math.max(0, o)) * 84;
  const clamp = (v: number) => Math.min(99.5, Math.max(0.5, v));
  const maxCount = Math.max(1, ...report.bins.map((b) => b.count));
  return (
    <div className="reliability panel" style={{ padding: 8 }}>
      <svg viewBox="0 0 100 100" role="img" aria-label={`10-bin reliability diagram, ${report.bins.filter((b) => b.count).length} populated bins, Wilson 95% whiskers, dashed y = x diagonal.`} data-testid="reliability-svg">
        <rect x="12" y="4" width="84" height="84" fill="var(--bg)" />
        {[0.25, 0.5, 0.75].map((t) => (
          <g key={t}>
            <line x1={X(t)} x2={X(t)} y1="4" y2="88" stroke="var(--grid)" strokeWidth="0.3" />
            <line x1="12" x2="96" y1={Y(t)} y2={Y(t)} stroke="var(--grid)" strokeWidth="0.3" />
          </g>
        ))}
        <line x1={X(0)} y1={Y(0)} x2={X(1)} y2={Y(1)} stroke="var(--muted)" strokeWidth="0.4" strokeDasharray="1.6 1.2" data-testid="diagonal" />
        {report.bins.map((b, i) =>
          b.count && b.observed !== null && b.ci ? (
            <g key={i} data-testid="bin-marker">
              <line x1={X(b.mean)} x2={X(b.mean)} y1={clamp(Y(b.ci.high))} y2={clamp(Y(b.ci.low))} stroke="var(--ink)" strokeWidth="0.45" />
              <line x1={X(b.mean) - 1.2} x2={X(b.mean) + 1.2} y1={clamp(Y(b.ci.high))} y2={clamp(Y(b.ci.high))} stroke="var(--ink)" strokeWidth="0.45" />
              <line x1={X(b.mean) - 1.2} x2={X(b.mean) + 1.2} y1={clamp(Y(b.ci.low))} y2={clamp(Y(b.ci.low))} stroke="var(--ink)" strokeWidth="0.45" />
              <circle cx={X(b.mean)} cy={Y(b.observed)} r={1.1 + 1.6 * Math.sqrt(b.count / maxCount)} fill={Math.abs(b.observed - b.mean) > 0.15 ? "var(--warn)" : "var(--accent)"} stroke="var(--panel)" strokeWidth="0.5" />
            </g>
          ) : null,
        )}
        <text x="12" y="93" textAnchor="middle">0</text>
        <text x="54" y="93" textAnchor="middle">0.5</text>
        <text x="96" y="93" textAnchor="middle">1</text>
        <text x="54" y="98.5" textAnchor="middle">forecast probability</text>
        <text x="10" y="89" textAnchor="end">0</text>
        <text x="10" y="47" textAnchor="end">0.5</text>
        <text x="10" y="6" textAnchor="end">1</text>
        <text x="13" y="3">observed</text>
      </svg>
    </div>
  );
}

export function CalibrationView() {
  const { prefs, setCalib, profile, profileMeta } = useApp();
  const c = prefs.calib;

  // Wilson calculator
  const kp = parseCount(c.k, "k");
  const np = parseCount(c.n, "n");
  const wErr = !kp.ok ? kp.error : !np.ok ? np.error : kp.value > np.value ? `k (${kp.value}) cannot exceed n (${np.value}).` : null;
  const w = !wErr && kp.ok && np.ok ? wilsonInterval(kp.value, np.value) : null;

  // vector check
  const pp = parseProbabilities(c.preds, "Predictions");
  const op = parseOutcomes(c.outs);
  const vErr = !pp.ok ? pp.error : !op.ok ? op.error : pp.value.length !== op.value.length ? `Predictions (${pp.value.length}) and outcomes (${op.value.length}) must have the same length.` : null;
  const vr = !vErr && pp.ok && op.ok ? brierReport(pp.value, op.value) : null;

  // cohort
  const { bins, errors } = useMemo(() => parseRows(c.cohort), [c.cohort]);
  const report = useMemo(() => scoreCohort(bins), [bins]);
  const gate = errors.length ? "INVALID" : report.n < GATE_MIN_RUNS ? "BLOCK" : report.bss !== null && report.bss >= GATE_BSS ? "PASS" : "BLOCK";
  const gateReason =
    errors.length > 0
      ? "Fix the highlighted cohort inputs."
      : report.n < GATE_MIN_RUNS
        ? `Only ${report.n} runs: the gate needs at least ${GATE_MIN_RUNS}.`
        : report.bss === null
          ? `BSS is ${BSS_UNDEFINED}.`
          : report.bss >= GATE_BSS
            ? `BSS ${report.bss.toFixed(4)} ≥ ${GATE_BSS.toFixed(2)} floor across ${report.n.toLocaleString("en-US")} runs.`
            : `BSS ${report.bss.toFixed(4)} below the ${GATE_BSS.toFixed(2)} floor: forecasts are no better calibrated than the base rate.`;
  const isReference = c.cohortLabel.startsWith("1,170") && report.bss !== null && report.bss.toFixed(3) === claims.display.reference_bss;

  const setRow = (i: number, key: keyof CohortRow, v: string) => {
    const next = c.cohort.map((r, j) => (j === i ? { ...r, [key]: v } : r));
    setCalib({ cohort: next, cohortLabel: "custom cohort" });
  };

  return (
    <div>
      <div className="context">
        <div className="context-lead">
          <h1>Wilson &amp; BSS calibration lab</h1>
          <p>Type counts, forecasts or outcomes and every interval, Brier score and release gate recomputes exactly, with Kahan-compensated sums.</p>
        </div>
        <div className="row" role="group" aria-label="Calibration presets">
          <button type="button" className="btn" onClick={() => setCalib({ cohort: REFERENCE_ROWS, cohortLabel: "1,170-run reference cohort" })} data-testid="preset-reference">
            Load 1,170-Run Reference Cohort (BSS {claims.display.reference_bss})
          </button>
          <button type="button" className="btn" onClick={() => setCalib({ cohort: toRows(OVERCONFIDENT_BINS), cohortLabel: "overconfident model" })} data-testid="preset-overconfident">
            Inject Overconfident Model
          </button>
          <button type="button" className="btn" onClick={() => setCalib({ preds: "0.9, 0.1", outs: "1, 0" })} data-testid="preset-sanity">
            Load Sanity Vector ([0.9, 0.1] vs [1, 0])
          </button>
          <button type="button" className="btn" onClick={() => setCalib({ cohort: toRows(profileBins(profile)), cohortLabel: `${profileMeta.short_label} cohort` })} data-testid="preset-profile">
            Active Profile Cohort
          </button>
        </div>
      </div>
      <div className="lab">
        <section className="stack" aria-label="Interval and vector calculators">
          <section aria-labelledby="w-title">
            <div className="section-head">
              <h2 id="w-title">Wilson 95% interval</h2>
              <p className="mono">z = {Z95}</p>
            </div>
            <div className="row" style={{ alignItems: "flex-end" }}>
              <label className="field">
                <span>k successes</span>
                <input className="input mono" style={{ width: 110 }} value={c.k} inputMode="numeric" autoComplete="off" spellCheck={false} aria-invalid={!kp.ok || undefined} onInput={(e) => setCalib({ k: e.currentTarget.value })} onChange={() => undefined} data-testid="wilson-k" />
              </label>
              <label className="field">
                <span>n trials</span>
                <input className="input mono" style={{ width: 110 }} value={c.n} inputMode="numeric" autoComplete="off" spellCheck={false} aria-invalid={!np.ok || undefined} onInput={(e) => setCalib({ n: e.currentTarget.value })} onChange={() => undefined} data-testid="wilson-n" />
              </label>
            </div>
            <div aria-live="polite" style={{ marginTop: 8 }}>
              {wErr ? (
                <p className="alert" role="alert" data-testid="wilson-error">
                  <strong>Invalid input.</strong> {wErr}
                </p>
              ) : w ? (
                <dl className="math" data-testid="wilson-result">
                  <dt>p̂ = k / n</dt>
                  <dd>{w.p.toFixed(4)}</dd>
                  <dt>95% CI</dt>
                  <dd data-testid="wilson-ci">
                    [{w.low.toFixed(4)}, {w.high.toFixed(4)}]
                  </dd>
                  <dt>width</dt>
                  <dd>{(w.high - w.low).toFixed(4)}</dd>
                </dl>
              ) : (
                <p className="mono muted" data-testid="wilson-ci">
                  n = 0: no trials, no interval
                </p>
              )}
            </div>
          </section>
          <section aria-labelledby="v-title">
            <div className="section-head">
              <h2 id="v-title">Brier vector check</h2>
              <p>BS = mean (p − o)², BS_ref = ō(1 − ō)</p>
            </div>
            <label className="field" style={{ width: "100%" }}>
              <span>Predictions (probabilities, comma separated)</span>
              <textarea className="textarea" rows={2} value={c.preds} spellCheck={false} autoComplete="off" aria-invalid={!pp.ok || undefined} onInput={(e) => setCalib({ preds: e.currentTarget.value })} onChange={() => undefined} data-testid="vector-preds" />
            </label>
            <label className="field" style={{ width: "100%", marginTop: 8 }}>
              <span>Outcomes (0 or 1)</span>
              <textarea className="textarea" rows={2} value={c.outs} spellCheck={false} autoComplete="off" aria-invalid={!op.ok || undefined} onInput={(e) => setCalib({ outs: e.currentTarget.value })} onChange={() => undefined} data-testid="vector-outs" />
            </label>
            <div aria-live="polite" style={{ marginTop: 8 }}>
              {vErr ? (
                <p className="alert" role="alert" data-testid="vector-error">
                  <strong>Invalid input.</strong> {vErr}
                </p>
              ) : vr ? (
                <dl className="math">
                  <dt>n</dt>
                  <dd>{vr.n}</dd>
                  <dt>Brier score</dt>
                  <dd>{vr.bs.toFixed(4)}</dd>
                  <dt>BS_ref climatology</dt>
                  <dd>{vr.ref.toFixed(4)}</dd>
                  <dt>BSS</dt>
                  <dd data-testid="vector-bss" style={{ color: "var(--ink)", fontWeight: 600 }}>
                    BSS {fmt4(vr.bss)}
                  </dd>
                </dl>
              ) : null}
            </div>
          </section>
        </section>
        <section aria-labelledby="c-title" className="stack">
          <div className="section-head">
            <h2 id="c-title">10-bin cohort · {c.cohortLabel}</h2>
            <span className={gate === "PASS" ? "tag tag-solid-pass" : "tag tag-solid-crit"} data-testid="gate-badge" aria-live="polite">
              Release gate {gate}
            </span>
          </div>
          <div className="row" style={{ alignItems: "flex-start", gap: 20 }}>
            <div>
              <p className="big" data-testid="cohort-bss">
                {report.n ? fmt4(report.bss) : "n/a"}
              </p>
              <p className="muted">
                cohort BSS
                {isReference && (
                  <>
                    {" "}
                    · reference claim <span className="mono" data-claim="reference_bss">{claims.display.reference_bss}</span> over{" "}
                    <span className="mono">{REFERENCE_RUNS.toLocaleString("en-US")}</span> runs
                  </>
                )}
              </p>
            </div>
            <dl className="math" style={{ minWidth: 200 }}>
              <dt>runs</dt>
              <dd data-testid="cohort-runs">{report.n.toLocaleString("en-US")}</dd>
              <dt>Brier score</dt>
              <dd>{report.n ? report.bs.toFixed(4) : "n/a"}</dd>
              <dt>BS_ref</dt>
              <dd>{report.n ? report.ref.toFixed(4) : "n/a"}</dd>
              <dt>ECE</dt>
              <dd>{report.n ? report.ece.toFixed(4) : "n/a"}</dd>
            </dl>
          </div>
          <p className="muted" style={{ fontSize: 12.5 }}>
            {gateReason}
          </p>
          {errors.length > 0 && (
            <p className="alert" role="alert" data-testid="cohort-error">
              <strong>Invalid cohort.</strong> {errors[0]}
              {errors.length > 1 ? ` (+${errors.length - 1} more)` : ""}
            </p>
          )}
          <div className="row" style={{ alignItems: "flex-start", gap: 16 }}>
            <Reliability report={report} />
            <div className="table-wrap cohort" style={{ flex: "1 1 300px" }} tabIndex={0} role="region" aria-label="Cohort table, scrollable">
              <table data-testid="cohort-table">
                <caption className="sr-only">Editable 10-bin calibration cohort</caption>
                <thead>
                  <tr>
                    <th scope="col">Bin</th>
                    <th scope="col" className="n">Forecast</th>
                    <th scope="col" className="n">Runs</th>
                    <th scope="col" className="n">Positives</th>
                    <th scope="col" className="n">Wilson 95%</th>
                  </tr>
                </thead>
                <tbody>
                  {c.cohort.map((r, i) => {
                    const b = bins.length === 10 ? report.bins[i] : null;
                    return (
                      <tr key={i}>
                        <td className="mono" style={{ whiteSpace: "nowrap" }}>
                          {(i / 10).toFixed(1)} to {((i + 1) / 10).toFixed(1)}
                        </td>
                        {(["mean", "count", "positives"] as const).map((k) => (
                          <td key={k}>
                            <input
                              className="input"
                              aria-label={`Bin ${i + 1} ${k === "mean" ? "forecast" : k === "count" ? "runs" : "positives"}`}
                              value={r[k]}
                              inputMode="decimal"
                              autoComplete="off"
                              spellCheck={false}
                              onInput={(e) => setRow(i, k, e.currentTarget.value)}
                              onChange={() => undefined}
                              data-testid={`cohort-${k}-${i}`}
                            />
                          </td>
                        ))}
                        <td className="n">{b?.ci ? `[${b.ci.low.toFixed(3)}, ${b.ci.high.toFixed(3)}]` : "n = 0"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
