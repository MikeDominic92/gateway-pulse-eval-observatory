// Request population, log-scale latency density grid and BubbleUp attribute comparison.
// Every engine trace fans out into a seeded cluster of request samples that inherit its
// attributes, so faults injected by the simulator land as visible high-latency cells.
import { SHAPES } from "./seed";
import { mulberry32 } from "./stats";
import type { ProfileId, ProviderId, Trace } from "./types";

export const GLYPH: Record<ProviderId, string> = { "provider-alpha": "α", "provider-beta": "β", "provider-gamma": "γ" };
export const PROVIDER_NAME: Record<ProviderId, string> = { "provider-alpha": "α alpha", "provider-beta": "β beta", "provider-gamma": "γ gamma" };

export interface Sample {
  col: number;
  ms: number;
  failed: boolean;
  attrs: Record<Dim, string>;
}

export type Dim = "provider" | "http_status" | "model" | "region" | "fault_layer";
export const DIMS: Array<{ key: Dim; label: string }> = [
  { key: "provider", label: "provider" },
  { key: "http_status", label: "http_status" },
  { key: "model", label: "model" },
  { key: "region", label: "region" },
  { key: "fault_layer", label: "fault_layer" },
];

export const COLS = 24;
export const ROWS = 14;
const PER_TRACE = 12;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function gauss(rng: () => number): number {
  const u = Math.max(rng(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

export function buildPopulation(profile: ProfileId, traces: Trace[]): Sample[] {
  const shape = SHAPES[profile];
  const ordered = [...traces].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.trace_id.localeCompare(b.trace_id));
  const n = Math.max(ordered.length, 1);
  const out: Sample[] = [];
  ordered.forEach((t, i) => {
    const rng = mulberry32(hash(t.trace_id));
    const col = Math.min(COLS - 1, Math.floor((i / n) * COLS));
    const failed = t.http_status >= 400 || t.fault_layer !== null;
    const model = t.provider_id === "provider-alpha" ? shape.model : t.provider_id === "provider-beta" ? `${shape.model}-r2` : `${shape.model}-mini`;
    for (let k = 0; k < PER_TRACE; k += 1) {
      out.push({
        col,
        ms: Math.max(5, t.total_latency_ms * Math.exp(gauss(rng) * 0.16)),
        failed,
        attrs: {
          provider: PROVIDER_NAME[t.provider_id],
          http_status: String(t.http_status),
          model,
          region: shape.providers[t.provider_id].region,
          fault_layer: t.fault_layer ?? "none",
        },
      });
    }
  });
  return out;
}

export interface Grid {
  lo: number;
  hi: number;
  cells: Array<{ col: number; row: number; count: number; failed: number }>;
  rowOf: (ms: number) => number;
  rowRange: (row: number) => [number, number];
  maxCount: number;
  rowCounts: number[];
}

export function buildGrid(samples: Sample[]): Grid {
  const values = samples.map((s) => s.ms);
  const min = values.length ? Math.min(...values) : 50;
  const max = values.length ? Math.max(...values) : 5000;
  const lo = Math.log10(Math.max(1, min * 0.92));
  const hi = Math.log10(Math.max(min * 2, max * 1.08));
  const step = (hi - lo) / ROWS;
  const rowOf = (ms: number) => Math.min(ROWS - 1, Math.max(0, Math.floor((Math.log10(ms) - lo) / step)));
  const rowRange = (row: number): [number, number] => [10 ** (lo + row * step), 10 ** (lo + (row + 1) * step)];
  const map = new Map<number, { col: number; row: number; count: number; failed: number }>();
  const rowCounts = new Array<number>(ROWS).fill(0);
  for (const s of samples) {
    const row = rowOf(s.ms);
    rowCounts[row] += 1;
    const key = row * COLS + s.col;
    const c = map.get(key) ?? { col: s.col, row, count: 0, failed: 0 };
    c.count += 1;
    if (s.failed) c.failed += 1;
    map.set(key, c);
  }
  const cells = [...map.values()];
  return { lo: 10 ** lo, hi: 10 ** hi, cells, rowOf, rowRange, maxCount: Math.max(1, ...cells.map((c) => c.count)), rowCounts };
}

/** Default band: every row at or above the population p95. */
export function defaultBand(samples: Sample[], grid: Grid): [number, number] {
  if (!samples.length) return [ROWS - 1, ROWS - 1];
  const sorted = samples.map((s) => s.ms).sort((a, b) => a - b);
  const p95 = sorted[Math.floor(0.95 * (sorted.length - 1))];
  return [grid.rowOf(p95), ROWS - 1];
}

export interface BubbleRow {
  value: string;
  sel: number;
  base: number;
}

export function bubbleUp(samples: Sample[], grid: Grid, band: [number, number]): { selected: number; baseline: number; dims: Record<Dim, BubbleRow[]> } {
  const [a, b] = band[0] <= band[1] ? band : [band[1], band[0]];
  const sel: Sample[] = [];
  const base: Sample[] = [];
  for (const s of samples) {
    const r = grid.rowOf(s.ms);
    (r >= a && r <= b ? sel : base).push(s);
  }
  const dims = {} as Record<Dim, BubbleRow[]>;
  for (const { key } of DIMS) {
    const cs = new Map<string, number>();
    const cb = new Map<string, number>();
    for (const s of sel) cs.set(s.attrs[key], (cs.get(s.attrs[key]) ?? 0) + 1);
    for (const s of base) cb.set(s.attrs[key], (cb.get(s.attrs[key]) ?? 0) + 1);
    const values = new Set([...cs.keys(), ...cb.keys()]);
    dims[key] = [...values]
      .map((value) => ({ value, sel: sel.length ? (cs.get(value) ?? 0) / sel.length : 0, base: base.length ? (cb.get(value) ?? 0) / base.length : 0 }))
      .sort((x, y) => Math.abs(y.sel - y.base) - Math.abs(x.sel - x.base) || y.sel - x.sel)
      .slice(0, 4);
  }
  return { selected: sel.length, baseline: base.length, dims };
}

export function fmtMsShort(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(ms >= 10000 ? 0 : 1)} s`;
  return `${Math.round(ms)} ms`;
}
