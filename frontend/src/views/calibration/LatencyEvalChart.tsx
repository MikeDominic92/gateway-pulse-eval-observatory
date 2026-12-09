import { useState } from "react";
import type { EvalCategory, ProviderRow } from "../../lib/types";
import { fmtDec, fmtMs, fmtPct } from "../../lib/format";
import { PROVIDER_LABELS } from "../../lib/seed";
import { activateOnKey, niceTicks, useMeasuredWidth } from "./shared";

const ROW = 54;
const PAD_X = 12;

type Focus = { kind: "provider"; id: string } | { kind: "category"; id: string } | null;

interface Props {
  providers: ProviderRow[];
  categories: EvalCategory[];
  slaTtftMs: number;
  gateThreshold?: number;
}

function Caption({ focus, providers, categories, slaTtftMs, gate }: { focus: Focus; providers: ProviderRow[]; categories: EvalCategory[]; slaTtftMs: number; gate: number }) {
  let body: string;
  if (focus?.kind === "provider") {
    const p = providers.find((r) => r.provider_id === focus.id);
    body = p
      ? `${p.display_name}: P50 ${fmtMs(p.p50_ms)} · P95 ${fmtMs(p.p95_ms)} · P99 ${fmtMs(p.p99_ms)} · TTFT ${fmtMs(p.ttft_ms)} (${
          p.ttft_ms <= slaTtftMs ? "within" : "above"
        } ${slaTtftMs} ms SLA) · n=${p.request_count}`
      : "";
  } else if (focus?.kind === "category") {
    const c = categories.find((r) => r.name === focus.id);
    body = c
      ? `${c.name}: ${c.passed}/${c.total} passed (${fmtPct(c.passed / c.total, 1)}) · Wilson 95% CI [${fmtDec(c.wilson_low, 4)}, ${fmtDec(
          c.wilson_high,
          4,
        )}] · gate ≥ ${gate.toFixed(2)} ${c.passed / c.total >= gate ? "PASS" : "FAIL"}`
      : "";
  } else {
    body = "Hover, focus, or tap a provider row or eval category to read exact values.";
  }
  return (
    <p
      aria-live="polite"
      data-testid="latency-eval-caption"
      className="min-h-11 rounded-m border border-line bg-inset px-3 py-2.5 text-sm text-ink-2 tabular-nums"
    >
      {body}
    </p>
  );
}

export function LatencyEvalChart({ providers, categories, slaTtftMs, gateThreshold = 0.96 }: Props) {
  const [ref, width] = useMeasuredWidth<HTMLDivElement>(420);
  const [focus, setFocus] = useState<Focus>(null);
  const narrow = width < 380;
  const fontSize = narrow ? 10.5 : 11.5;
  const pw = Math.max(120, width - PAD_X * 2);

  // ---- latency whiskers ----
  const maxMs = Math.max(slaTtftMs, ...providers.map((p) => p.p99_ms), 1) * 1.04;
  const { top, ticks } = niceTicks(maxMs, narrow ? 3 : 4);
  const lx = (v: number) => PAD_X + (v / top) * pw;
  const latTop = 26;
  const latBottom = latTop + providers.length * ROW;
  const latHeight = latBottom + 26;

  // ---- golden eval bars ----
  const ex = (v: number) => PAD_X + v * pw;
  const evTop = 26;
  const evBottom = evTop + categories.length * ROW;
  const evHeight = evBottom + 24;

  return (
    <div ref={ref} className="flex w-full flex-col gap-4">
      <figure className="m-0">
        <figcaption className="gp-label mb-1.5">Latency percentiles · P50 / P95 / P99 whiskers + TTFT</figcaption>
        <svg
          role="group"
          aria-labelledby="latency-title"
          data-testid="latency-chart"
          viewBox={`0 0 ${width} ${latHeight}`}
          width="100%"
          className="block h-auto w-full"
          style={{ fontFamily: "inherit" }}
        >
          <title id="latency-title">Latency percentile whiskers per provider with TTFT SLA reference line</title>
          {ticks.map((t) => (
            <g key={`lt-${t}`} aria-hidden="true">
              <line x1={lx(t)} x2={lx(t)} y1={latTop - 4} y2={latBottom} strokeWidth={1} style={{ stroke: "var(--border-subtle)" }} />
              <text
                x={lx(t)}
                y={latBottom + 16}
                textAnchor={t === 0 ? "start" : t === top ? "end" : "middle"}
                fontSize={fontSize}
                className="tabular-nums"
                style={{ fill: "var(--ink-muted)" }}
              >
                {t >= 1000 ? `${(t / 1000).toFixed(t % 1000 === 0 ? 0 : 1)}s` : `${t}ms`}
              </text>
            </g>
          ))}
          {/* SLA line */}
          <line
            x1={lx(slaTtftMs)}
            x2={lx(slaTtftMs)}
            y1={latTop - 10}
            y2={latBottom}
            strokeWidth={1.5}
            strokeDasharray="4 4"
            style={{ stroke: "var(--status-warn-fg)" }}
          />
          <text
            x={lx(slaTtftMs) + (lx(slaTtftMs) > width * 0.6 ? -5 : 5)}
            y={latTop - 12}
            textAnchor={lx(slaTtftMs) > width * 0.6 ? "end" : "start"}
            fontSize={fontSize}
            fontWeight={600}
            className="tabular-nums"
            style={{ fill: "var(--status-warn-fg)" }}
          >
            TTFT SLA {slaTtftMs} ms
          </text>

          {providers.map((p, i) => {
            const y0 = latTop + i * ROW;
            const wy = y0 + 36;
            const active = focus?.kind === "provider" && focus.id === p.provider_id;
            const label = narrow ? PROVIDER_LABELS[p.provider_id] : p.display_name;
            const select = () => setFocus({ kind: "provider", id: p.provider_id });
            const tone =
              p.circuit_state === "open" ? "var(--status-block-fg)" : p.circuit_state === "half_open" ? "var(--status-warn-fg)" : "var(--accent-primary)";
            return (
              <g
                key={p.provider_id}
                role="button"
                tabIndex={0}
                className="gp-node cursor-pointer"
                data-testid={`latency-row-${p.provider_id}`}
                aria-pressed={active}
                aria-label={`${p.display_name}: P50 ${p.p50_ms} ms, P95 ${p.p95_ms} ms, P99 ${p.p99_ms} ms, TTFT ${p.ttft_ms} ms`}
                onMouseEnter={select}
                onFocus={select}
                onClick={select}
                onKeyDown={(e) => activateOnKey(e, select)}
              >
                <rect
                  x={2}
                  y={y0 + 2}
                  width={width - 4}
                  height={ROW - 4}
                  rx={4}
                  style={{ fill: active ? "var(--accent-primary-soft)" : "transparent" }}
                />
                <rect
                  className="gp-node-ring"
                  x={3}
                  y={y0 + 3}
                  width={width - 6}
                  height={ROW - 6}
                  rx={4}
                  fill="none"
                  strokeWidth={2}
                  style={{ stroke: "var(--accent-focus-ring)" }}
                />
                <text x={PAD_X} y={y0 + 18} fontSize={fontSize + 0.5} fontWeight={600} style={{ fill: "var(--ink-primary)" }}>
                  {label}
                </text>
                <text
                  x={width - PAD_X}
                  y={y0 + 18}
                  textAnchor="end"
                  fontSize={fontSize}
                  className="tabular-nums"
                  style={{ fill: "var(--ink-secondary)" }}
                >
                  P99 {p.p99_ms.toFixed(0)} ms
                </text>
                {/* whisker P50 -> P99 */}
                <line x1={lx(p.p50_ms)} x2={lx(p.p99_ms)} y1={wy} y2={wy} strokeWidth={1.75} style={{ stroke: "var(--ink-secondary)" }} />
                <line x1={lx(p.p99_ms)} x2={lx(p.p99_ms)} y1={wy - 6} y2={wy + 6} strokeWidth={1.75} style={{ stroke: "var(--ink-secondary)" }} />
                {/* P50 -> P95 box */}
                <rect
                  x={lx(p.p50_ms)}
                  y={wy - 6}
                  width={Math.max(3, lx(p.p95_ms) - lx(p.p50_ms))}
                  height={12}
                  rx={3}
                  strokeWidth={1.25}
                  style={{ fill: "var(--accent-primary-soft)", stroke: tone }}
                />
                <line x1={lx(p.p50_ms)} x2={lx(p.p50_ms)} y1={wy - 8} y2={wy + 8} strokeWidth={2.5} style={{ stroke: tone }} />
                {/* TTFT diamond */}
                {p.ttft_ms > 0 ? (
                  <path
                    d={`M ${lx(p.ttft_ms)} ${wy - 5} l 5 5 l -5 5 l -5 -5 z`}
                    strokeWidth={1.25}
                    style={{ fill: "var(--surface-card)", stroke: "var(--ink-primary)" }}
                  />
                ) : null}
              </g>
            );
          })}
        </svg>
        <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
          <span>▮ P50 to P95 box</span>
          <span>┄ whisker to P99 cap</span>
          <span>◇ median TTFT</span>
          <span className="text-warn">┆ TTFT SLA</span>
        </p>
      </figure>

      <figure className="m-0">
        <figcaption className="gp-label mb-1.5">Golden eval breakdown · 50 labeled cases</figcaption>
        <svg
          role="group"
          aria-labelledby="golden-title"
          data-testid="golden-eval-chart"
          viewBox={`0 0 ${width} ${evHeight}`}
          width="100%"
          className="block h-auto w-full"
          style={{ fontFamily: "inherit" }}
        >
          <title id="golden-title">Golden eval category pass rates with Wilson 95% CI and {gateThreshold} release threshold</title>
          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <g key={`et-${t}`} aria-hidden="true">
              <line x1={ex(t)} x2={ex(t)} y1={evTop - 4} y2={evBottom} strokeWidth={1} style={{ stroke: "var(--border-subtle)" }} />
              <text
                x={ex(t)}
                y={evBottom + 15}
                textAnchor={t === 0 ? "start" : t === 1 ? "end" : "middle"}
                fontSize={fontSize}
                className="tabular-nums"
                style={{ fill: "var(--ink-muted)" }}
              >
                {(t * 100).toFixed(0)}%
              </text>
            </g>
          ))}
          <line
            x1={ex(gateThreshold)}
            x2={ex(gateThreshold)}
            y1={evTop - 10}
            y2={evBottom}
            strokeWidth={1.5}
            strokeDasharray="4 4"
            style={{ stroke: "var(--ink-primary)" }}
          />
          <text
            x={ex(gateThreshold) - 5}
            y={evTop - 12}
            textAnchor="end"
            fontSize={fontSize}
            fontWeight={600}
            className="tabular-nums"
            style={{ fill: "var(--ink-primary)" }}
          >
            gate ≥ {gateThreshold.toFixed(2)}
          </text>
          {categories.map((c, i) => {
            const y0 = evTop + i * ROW;
            const by = y0 + 28;
            const rate = c.total ? c.passed / c.total : 0;
            const pass = rate >= gateThreshold;
            const active = focus?.kind === "category" && focus.id === c.name;
            const select = () => setFocus({ kind: "category", id: c.name });
            const ciY = by + 16;
            return (
              <g
                key={c.name}
                role="button"
                tabIndex={0}
                className="gp-node cursor-pointer"
                data-testid={`eval-category-${i}`}
                aria-pressed={active}
                aria-label={`${c.name}: ${c.passed} of ${c.total} passed, Wilson 95% CI ${fmtDec(c.wilson_low, 4)} to ${fmtDec(c.wilson_high, 4)}`}
                onMouseEnter={select}
                onFocus={select}
                onClick={select}
                onKeyDown={(e) => activateOnKey(e, select)}
              >
                <rect
                  x={2}
                  y={y0 + 2}
                  width={width - 4}
                  height={ROW - 4}
                  rx={4}
                  style={{ fill: active ? "var(--accent-primary-soft)" : "transparent" }}
                />
                <rect
                  className="gp-node-ring"
                  x={3}
                  y={y0 + 3}
                  width={width - 6}
                  height={ROW - 6}
                  rx={4}
                  fill="none"
                  strokeWidth={2}
                  style={{ stroke: "var(--accent-focus-ring)" }}
                />
                <text x={PAD_X} y={y0 + 18} fontSize={fontSize + 0.5} fontWeight={600} style={{ fill: "var(--ink-primary)" }}>
                  {c.name}
                </text>
                <text
                  x={width - PAD_X}
                  y={y0 + 18}
                  textAnchor="end"
                  fontSize={fontSize + 0.5}
                  fontWeight={700}
                  className="tabular-nums"
                  style={{ fill: pass ? "var(--status-pass-fg)" : "var(--status-block-fg)" }}
                >
                  {c.passed}/{c.total}
                </text>
                <rect x={ex(0)} y={by - 5} width={pw} height={10} rx={1} style={{ fill: "var(--surface-inset)" }} />
                <rect
                  x={ex(0)}
                  y={by - 5}
                  width={Math.max(4, ex(rate) - ex(0))}
                  height={10}
                  rx={1}
                  style={{ fill: pass ? "var(--status-pass-fg)" : "var(--status-block-fg)" }}
                />
                {/* Wilson CI ticks */}
                <line x1={ex(c.wilson_low)} x2={ex(c.wilson_high)} y1={ciY} y2={ciY} strokeWidth={1.5} style={{ stroke: "var(--ink-secondary)" }} />
                <line x1={ex(c.wilson_low)} x2={ex(c.wilson_low)} y1={ciY - 4} y2={ciY + 4} strokeWidth={1.5} style={{ stroke: "var(--ink-secondary)" }} />
                <line x1={ex(c.wilson_high)} x2={ex(c.wilson_high)} y1={ciY - 4} y2={ciY + 4} strokeWidth={1.5} style={{ stroke: "var(--ink-secondary)" }} />
              </g>
            );
          })}
        </svg>
        <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
          <span className="text-pass">▬ pass rate</span>
          <span>├┤ Wilson 95% CI</span>
          <span>┆ release threshold</span>
        </p>
      </figure>

      <Caption focus={focus} providers={providers} categories={categories} slaTtftMs={slaTtftMs} gate={gateThreshold} />
    </div>
  );
}
