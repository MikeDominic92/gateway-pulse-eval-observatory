import type { ReliabilityBin } from "../../lib/types";
import { fmtDec } from "../../lib/format";
import { activateOnKey, useMeasuredWidth } from "./shared";

const PAD_L = 44;
const PAD_R = 14;
const PAD_T = 14;
const HIT = 48;

interface Props {
  bins: ReliabilityBin[];
  selected: number;
  onSelect: (index: number) => void;
  profileLabel: string;
}

export function ReliabilityChart({ bins, selected, onSelect, profileLabel }: Props) {
  const [ref, width] = useMeasuredWidth<HTMLDivElement>(420);
  const pw = Math.max(120, width - PAD_L - PAD_R);
  const ph = Math.round(Math.max(170, Math.min(pw * 0.74, 300)));
  const x = (v: number) => PAD_L + v * pw;
  const y = (v: number) => PAD_T + (1 - v) * ph;
  const plotBottom = PAD_T + ph;
  const histTop = plotBottom + 50;
  const histH = 46;
  const histBase = histTop + histH;
  const height = histBase + 10;
  const maxCount = Math.max(1, ...bins.map((b) => b.count));
  const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1];
  const fontSize = width < 360 ? 10.5 : 11.5;
  const binW = pw / Math.max(1, bins.length);
  /** HIT x HIT box per bin. Where two bins would overlap, the shared edge sits at their midpoint so neither covers the other. */
  const splitBox = (i: number, grow: boolean) => {
    const cx = x(bins[i].mean_predicted);
    const cy = y(bins[i].observed_frequency);
    const box = { x0: cx - HIT / 2, x1: cx + HIT / 2, y0: cy - HIT / 2, y1: cy + HIT / 2 };
    bins.forEach((o, j) => {
      if (j === i) return;
      const ox = x(o.mean_predicted);
      const oy = y(o.observed_frequency);
      const dx = ox - cx;
      const dy = oy - cy;
      if (Math.abs(dx) >= HIT || Math.abs(dy) >= HIT) return;
      if (Math.abs(dx) >= Math.abs(dy)) {
        if (dx > 0) box.x1 = Math.min(box.x1, cx + dx / 2);
        else box.x0 = Math.max(box.x0, cx + dx / 2);
      } else if (dy > 0) box.y1 = Math.min(box.y1, cy + dy / 2);
      else box.y0 = Math.max(box.y0, cy + dy / 2);
    });
    // Keep every target inside the SVG viewport (svg clips overflow), so its visible center is its own.
    if (box.y0 < 0) {
      box.y1 -= box.y0;
      box.y0 = 0;
    }
    if (box.x0 < 0) {
      box.x1 -= box.x0;
      box.x0 = 0;
    }
    if (!grow) return box;
    // Keep a full HIT target: grow away from the split edge so neighbors abut instead of overlapping.
    if (box.x1 - box.x0 < HIT) {
      if (box.x0 > cx - HIT / 2) box.x1 = box.x0 + HIT;
      else box.x0 = box.x1 - HIT;
    }
    if (box.y1 - box.y0 < HIT) {
      if (box.y0 > cy - HIT / 2) box.y1 = box.y0 + HIT;
      else box.y0 = box.y1 - HIT;
    }
    if (box.y0 < 0) {
      box.y1 -= box.y0;
      box.y0 = 0;
    }
    return box;
  };
  type Box = ReturnType<typeof splitBox>;
  const inside = (b: Box, px: number, py: number) => px > b.x0 && px < b.x1 && py > b.y0 && py < b.y1;
  // Grown boxes can cover a crowded neighbor's center; those pairs fall back to the abutting split boxes.
  const boxes: Box[] = bins.map((_, i) => splitBox(i, true));
  boxes.forEach((bi, i) => {
    boxes.forEach((bj, j) => {
      if (i === j) return;
      if (inside(bj, (bi.x0 + bi.x1) / 2, (bi.y0 + bi.y1) / 2)) {
        boxes[i] = splitBox(i, false);
        boxes[j] = splitBox(j, false);
      }
    });
  });
  const hitBox = (i: number) => boxes[i];

  return (
    <div ref={ref} className="w-full">
      <svg
        role="group"
        aria-labelledby="reliability-title reliability-desc"
        data-testid="reliability-chart"
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        className="block h-auto w-full"
        style={{ fontFamily: "inherit" }}
      >
        <title id="reliability-title">Reliability calibration chart · {profileLabel}</title>
        <desc id="reliability-desc">
          Observed frequency versus mean predicted probability for {bins.length} bins with Wilson 95% confidence interval error bars,
          a dashed perfect-calibration diagonal, and a per-bin sample count histogram.
        </desc>

        {/* plot background + grid */}
        <rect x={PAD_L} y={PAD_T} width={pw} height={ph} rx={4} style={{ fill: "var(--surface-inset)" }} />
        {ticks.map((t) => (
          <g key={`g-${t}`}>
            <line x1={x(t)} x2={x(t)} y1={PAD_T} y2={plotBottom} style={{ stroke: "var(--border-subtle)" }} strokeWidth={1} />
            <line x1={PAD_L} x2={PAD_L + pw} y1={y(t)} y2={y(t)} style={{ stroke: "var(--border-subtle)" }} strokeWidth={1} />
            <text
              x={PAD_L - 7}
              y={y(t)}
              dy="0.32em"
              textAnchor="end"
              fontSize={fontSize}
              className="tabular-nums"
              style={{ fill: "var(--ink-muted)" }}
            >
              {t.toFixed(1)}
            </text>
            <text
              x={x(t)}
              y={plotBottom + 16}
              textAnchor={t === 0 ? "start" : t === 1 ? "end" : "middle"}
              fontSize={fontSize}
              className="tabular-nums"
              style={{ fill: "var(--ink-muted)" }}
            >
              {t.toFixed(1)}
            </text>
          </g>
        ))}
        <text
          x={PAD_L + pw / 2}
          y={plotBottom + 33}
          textAnchor="middle"
          fontSize={fontSize}
          fontWeight={600}
          style={{ fill: "var(--ink-secondary)" }}
        >
          Mean predicted probability
        </text>
        <text
          transform={`translate(12 ${PAD_T + ph / 2}) rotate(-90)`}
          textAnchor="middle"
          fontSize={fontSize}
          fontWeight={600}
          style={{ fill: "var(--ink-secondary)" }}
        >
          Observed frequency
        </text>

        {/* perfect calibration diagonal */}
        <line
          x1={x(0)}
          y1={y(0)}
          x2={x(1)}
          y2={y(1)}
          strokeWidth={1.5}
          strokeDasharray="5 5"
          style={{ stroke: "var(--ink-muted)" }}
        />
        <text
          x={x(0.62)}
          y={y(0.62) - 8}
          fontSize={fontSize - 0.5}
          textAnchor="end"
          transform={`rotate(${(-Math.atan2(ph, pw) * 180) / Math.PI} ${x(0.62)} ${y(0.62) - 8})`}
          style={{ fill: "var(--ink-muted)" }}
        >
          perfect calibration
        </text>

        {/* observed path */}
        <polyline
          points={bins.map((b) => `${x(b.mean_predicted)},${y(b.observed_frequency)}`).join(" ")}
          fill="none"
          strokeWidth={1.5}
          strokeLinejoin="round"
          style={{ stroke: "var(--accent-primary)", opacity: 0.55 }}
        />

        {/* Wilson 95% CI error bars */}
        {bins.map((b) => {
          const cx = x(b.mean_predicted);
          return (
            <g key={`ci-${b.bin_index}`} aria-hidden="true">
              <line x1={cx} x2={cx} y1={y(b.wilson_low)} y2={y(b.wilson_high)} strokeWidth={1.75} style={{ stroke: "var(--ink-secondary)" }} />
              <line x1={cx - 6} x2={cx + 6} y1={y(b.wilson_low)} y2={y(b.wilson_low)} strokeWidth={1.75} style={{ stroke: "var(--ink-secondary)" }} />
              <line x1={cx - 6} x2={cx + 6} y1={y(b.wilson_high)} y2={y(b.wilson_high)} strokeWidth={1.75} style={{ stroke: "var(--ink-secondary)" }} />
            </g>
          );
        })}

        {/* histogram strip */}
        <text x={PAD_L} y={histTop - 6} fontSize={fontSize - 0.5} fontWeight={600} style={{ fill: "var(--ink-secondary)" }}>
          Samples per bin (n)
        </text>
        <line x1={PAD_L} x2={PAD_L + pw} y1={histBase} y2={histBase} style={{ stroke: "var(--border-strong)" }} strokeWidth={1} />
        {bins.map((b, i) => {
          const h = Math.max(2, (b.count / maxCount) * (histH - 14));
          const bw = Math.max(8, binW - 10);
          const bx = PAD_L + i * binW + (binW - bw) / 2;
          const active = i === selected;
          return (
            <g key={`h-${b.bin_index}`} aria-hidden="true">
              <rect
                x={bx}
                y={histBase - h}
                width={bw}
                height={h}
                rx={2}
                style={{ fill: active ? "var(--accent-primary)" : "var(--accent-primary-soft)", stroke: "var(--accent-primary)" }}
                strokeWidth={1}
              />
              <text
                x={bx + bw / 2}
                y={histBase - h - 3}
                textAnchor="middle"
                fontSize={fontSize - 0.5}
                className="tabular-nums"
                style={{ fill: "var(--ink-secondary)" }}
              >
                {b.count}
              </text>
            </g>
          );
        })}

        {/* interactive bin markers (rendered last so they sit on top) */}
        {bins.map((b, i) => {
          const cx = x(b.mean_predicted);
          const cy = y(b.observed_frequency);
          const active = i === selected;
          const hit = hitBox(i);
          const gap = b.observed_frequency - b.mean_predicted;
          const select = () => onSelect(i);
          return (
            <g
              key={`m-${b.bin_index}`}
              role="button"
              tabIndex={0}
              className="gp-node cursor-pointer"
              data-testid={`reliability-bin-${b.bin_index}`}
              aria-pressed={active}
              aria-label={`Bin ${b.bin_label}: n=${b.count}, mean predicted ${fmtDec(b.mean_predicted, 4)}, observed ${fmtDec(
                b.observed_frequency,
                4,
              )}, Wilson 95% CI ${fmtDec(b.wilson_low, 4)} to ${fmtDec(b.wilson_high, 4)}, gap ${gap >= 0 ? "+" : ""}${fmtDec(gap, 4)}`}
              onMouseEnter={select}
              onFocus={select}
              onClick={select}
              onKeyDown={(e) => activateOnKey(e, select)}
            >
              <rect x={hit.x0} y={hit.y0} width={hit.x1 - hit.x0} height={hit.y1 - hit.y0} rx={4} style={{ fill: "transparent" }} />
              <rect
                className="gp-node-ring"
                x={hit.x0 + 2}
                y={hit.y0 + 2}
                width={Math.max(0, hit.x1 - hit.x0 - 4)}
                height={Math.max(0, hit.y1 - hit.y0 - 4)}
                rx={4}
                fill="none"
                strokeWidth={2}
                style={{ stroke: "var(--accent-focus-ring)" }}
              />
              {active ? (
                <circle cx={cx} cy={cy} r={11} strokeWidth={1.5} style={{ fill: "var(--accent-primary-soft)", stroke: "var(--accent-primary)" }} />
              ) : null}
              <circle
                cx={cx}
                cy={cy}
                r={active ? 6.5 : 5.5}
                strokeWidth={2}
                style={{ fill: "var(--gp-accent-ink)", stroke: "var(--surface-card)" }}
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
