import { useEffect, useMemo, useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useApp } from "../state/AppState";
import { Card, CardHeader, Pill, TickerCell, cx } from "../components/ui";
import { fmtDec, fmtPct } from "../lib/format";
import type { CalibrationResponse, ReliabilityBin } from "../lib/types";
import { ReliabilityChart } from "./calibration/ReliabilityChart";
import { LatencyEvalChart } from "./calibration/LatencyEvalChart";

function ReleaseGate({ cal }: { cal: CalibrationResponse }) {
  const pass = cal.release_gate_status === "PASS";
  return (
    <div
      data-testid="release-gate"
      data-gate={cal.release_gate_status}
      className={cx(
        "flex flex-col gap-3 rounded-l border px-4 py-3 sm:flex-row sm:items-center",
        pass ? "border-transparent bg-pass-bg" : "border-transparent bg-block-bg",
      )}
    >
      <div className={cx("flex shrink-0 items-center gap-2.5", pass ? "text-pass" : "text-block")}>
        {pass ? <ShieldCheck size={22} aria-hidden="true" /> : <ShieldAlert size={22} aria-hidden="true" />}
        <p className="font-head text-base font-semibold tracking-tight">
          Release Gate: <span className="tabular-nums">{cal.release_gate_status}</span>
        </p>
      </div>
      <p className="min-w-0 flex-1 text-sm text-ink tabular-nums sm:border-l sm:border-line sm:pl-4">{cal.release_gate_reason}</p>
      <p className="shrink-0 text-xs font-semibold tabular-nums text-ink-2">
        Rule: BSS ≥ 0.50 · schema ≥ 95%
      </p>
    </div>
  );
}

function BinInspector({ bin }: { bin: ReliabilityBin | undefined }) {
  if (!bin) return null;
  const gap = bin.observed_frequency - bin.mean_predicted;
  const within = bin.mean_predicted >= bin.wilson_low && bin.mean_predicted <= bin.wilson_high;
  const rows: Array<[string, string]> = [
    ["Samples (n)", String(bin.count)],
    ["Mean predicted", fmtDec(bin.mean_predicted, 4)],
    ["Observed frequency", fmtDec(bin.observed_frequency, 4)],
    ["Wilson 95% CI", `[${fmtDec(bin.wilson_low, 4)}, ${fmtDec(bin.wilson_high, 4)}]`],
    ["Calibration gap", `${gap >= 0 ? "+" : ""}${fmtDec(gap, 4)}`],
  ];
  return (
    <div data-testid="bin-inspector" aria-live="polite" className="rounded-m border border-line bg-inset p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="gp-label">Bin inspector</p>
        <Pill tone={within ? "pass" : "warn"} dot>
          {within ? "Prediction inside CI" : "Miscalibrated bin"}
        </Pill>
      </div>
      <p className="gp-readout mt-1 text-base font-medium text-ink">
        Bin {bin.bin_index + 1} · p ∈ [{bin.bin_label.replace("-", ", ")})
      </p>
      <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm min-[420px]:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-3 border-b border-line pb-1">
            <dt className="text-ink-2">{k}</dt>
            <dd className="font-semibold tabular-nums text-ink">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function LoadingCard() {
  return (
    <Card className="p-5" aria-busy="true">
      <p className="font-head text-sm font-semibold text-ink">Accuracy &amp; Cost</p>
      <p className="mt-1 text-sm text-ink-2">Loading calibration episodes…</p>
      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-16 rounded-m bg-inset" />
        ))}
      </div>
    </Card>
  );
}

export function CalibrationView() {
  const { data, evals, profileMeta, profile } = useApp();
  const cal = data?.calibration;
  const bins = useMemo(() => cal?.reliability_bins ?? [], [cal]);
  const defaultBin = useMemo(() => {
    let best = 0;
    let gap = -1;
    bins.forEach((b, i) => {
      const g = Math.abs(b.observed_frequency - b.mean_predicted);
      if (g > gap) {
        gap = g;
        best = i;
      }
    });
    return best;
  }, [bins]);
  const [selected, setSelected] = useState(defaultBin);
  useEffect(() => setSelected(defaultBin), [defaultBin, profile]);

  if (!data || !cal) return <LoadingCard />;

  const ci = cal.wilson_ci_95;
  const schemaPass = cal.schema_adherence_rate >= 0.95;
  const bssPass = cal.brier_skill_score >= 0.5;

  return (
    <div className="flex flex-col gap-4" data-testid="calibration-view">
      <ReleaseGate cal={cal} />

      <div
        role="group"
        aria-label="Calibration telemetry"
        className="grid grid-cols-2 gap-px overflow-hidden rounded-l border border-line bg-line shadow-raised md:grid-cols-4"
      >
        <TickerCell
          testId="kpi-bss"
          label="Brier Skill Score"
          value={fmtDec(cal.brier_skill_score, 4)}
          tone={bssPass ? "pass" : "block"}
          hint={`floor 0.5000 · ${bssPass ? "pass" : "below floor"}`}
        />
        <TickerCell
          testId="kpi-brier"
          label="Brier vs Reference"
          value={fmtDec(cal.brier_score, 4)}
          hint={`vs ${fmtDec(cal.brier_reference, 4)} climatology`}
        />
        <TickerCell
          testId="kpi-wilson"
          label="Accuracy · Wilson 95% CI"
          value={fmtDec(cal.accuracy, 4)}
          hint={`[${fmtDec(ci.low, 4)}, ${fmtDec(ci.high, 4)}] · k=${ci.k}/n=${ci.n}`}
        />
        <TickerCell
          testId="kpi-schema"
          label="JSON Schema Adherence"
          value={fmtPct(cal.schema_adherence_rate, 1)}
          tone={schemaPass ? "pass" : "block"}
          hint={`floor 95.0% · ${cal.episode_count} episodes`}
        />
        <TickerCell testId="kpi-pass1" label="Pass@1" value={fmtDec(cal.pass_at_1, 4)} hint="single-attempt success" />
        <TickerCell testId="kpi-pass3" label="Pass@3" value={fmtDec(cal.pass_at_3, 4)} hint="1 − (1 − p)³ any-of-3" />
        <TickerCell testId="kpi-passpow3" label="Pass^3 Stability" value={fmtDec(cal.pass_pow_3, 4)} hint="p³ all-of-3 consistency" />
        <TickerCell testId="kpi-episodes" label="Labeled Episodes" value={String(cal.episode_count)} hint={`${bins.length} reliability bins`} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card aria-labelledby="reliability-heading">
          <CardHeader
            id="reliability-heading"
            eyebrow="Brier skill · Wilson 95% CI"
            title="Reliability Calibration Chart"
            description="Observed frequency vs mean predicted probability. Select a bin to inspect its interval."
            actions={
              <Pill tone={bssPass ? "pass" : "block"} className="tabular-nums">
                BSS {fmtDec(cal.brier_skill_score, 3)}
              </Pill>
            }
          />
          <div className="flex flex-col gap-3 p-3 sm:p-4">
            <ReliabilityChart bins={bins} selected={selected} onSelect={setSelected} profileLabel={profileMeta.short_label} />
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
              <span className="text-accent-ink">● observed frequency</span>
              <span>┃ Wilson 95% CI</span>
              <span>╌ perfect calibration</span>
              <span>▮ samples per bin</span>
            </p>
            <BinInspector bin={bins[selected]} />
          </div>
        </Card>

        <Card aria-labelledby="latency-eval-heading">
          <CardHeader
            id="latency-eval-heading"
            title="Latency Percentiles & Golden Eval Breakdown"
            description="Per-provider latency whiskers against the profile TTFT SLA, plus 50-case golden eval pass bars."
            actions={
              evals ? (
                <Pill tone={evals.overall_pass ? "pass" : "block"} className="tabular-nums">
                  {evals.passed_cases}/{evals.total_cases} evals
                </Pill>
              ) : null
            }
          />
          <div className="p-3 sm:p-4" data-testid="latency-eval-chart">
            <LatencyEvalChart
              providers={data.matrix.providers}
              categories={evals?.categories ?? []}
              slaTtftMs={profileMeta.sla_ttft_ms}
              gateThreshold={evals?.thresholds.fault_attribution_accuracy?.target ?? 0.96}
            />
          </div>
        </Card>
      </div>
    </div>
  );
}
