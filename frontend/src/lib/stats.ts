// Exact statistical helpers shared by the in-browser engine and the calibration lab.
// Wilson score interval, Kahan-compensated Brier score, climatology reference and
// Brier Skill Score, plus strict parsers for user-typed vectors and counts.

export const Z95 = 1.959963984540054;

export interface WilsonResult {
  low: number;
  high: number;
  center: number;
  p: number;
}

/** Wilson score interval. Returns null when n = 0 (no trials, no interval). */
export function wilsonInterval(k: number, n: number, z = Z95): WilsonResult | null {
  if (!Number.isFinite(k) || !Number.isFinite(n) || n <= 0 || k < 0 || k > n) return null;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half), center, p };
}

/** Back-compat helper used by the seeded engine: zeros when n = 0. */
export function wilson(k: number, n: number, z = Z95): { low: number; high: number } {
  const w = wilsonInterval(k, n, z);
  return w ? { low: w.low, high: w.high } : { low: 0, high: 0 };
}

/** Kahan (compensated) summation. Keeps 1,170-term Brier sums exact to ~1e-16. */
export function kahanSum(values: Iterable<number>): number {
  let sum = 0;
  let c = 0;
  for (const v of values) {
    const y = v - c;
    const t = sum + y;
    c = t - sum - y;
    sum = t;
  }
  return sum;
}

/** Mean squared error between forecast probabilities and binary outcomes. */
export function brierScore(preds: readonly number[], outcomes: readonly number[]): number {
  if (preds.length === 0) return 0;
  return kahanSum(preds.map((p, i) => (p - outcomes[i]) ** 2)) / preds.length;
}

/** Climatology reference: always forecasting the base rate o gives o(1 - o). */
export function brierReference(outcomes: readonly number[]): number {
  if (outcomes.length === 0) return 0;
  const o = kahanSum(outcomes) / outcomes.length;
  return o * (1 - o);
}

/** Legacy numeric BSS (0 when the reference is degenerate). */
export function brierSkill(bs: number, ref: number): number {
  return ref === 0 ? 0 : 1 - bs / ref;
}

export interface BrierReport {
  n: number;
  bs: number;
  ref: number;
  /** null when BS_ref === 0 (all outcomes identical: skill is undefined). */
  bss: number | null;
}

export const BSS_UNDEFINED = "undefined (no outcome variance)";

export function brierReport(preds: readonly number[], outcomes: readonly number[]): BrierReport {
  const bs = brierScore(preds, outcomes);
  const ref = brierReference(outcomes);
  return { n: preds.length, bs, ref, bss: ref === 0 ? null : 1 - bs / ref };
}

export const fmt4 = (v: number | null): string => (v === null || !Number.isFinite(v) ? BSS_UNDEFINED : v.toFixed(4));

// ------------------------------------------------------------------ cohorts

export interface CohortBin {
  /** Mean forecast probability of every run in the bin, 0..1. */
  mean: number;
  count: number;
  positives: number;
}

export interface CohortReport extends BrierReport {
  bins: Array<CohortBin & { observed: number | null; ci: WilsonResult | null }>;
  ece: number;
}

/** Expand a binned cohort into run-level forecasts/outcomes and score it exactly. */
export function scoreCohort(bins: readonly CohortBin[]): CohortReport {
  const preds: number[] = [];
  const outs: number[] = [];
  for (const b of bins) {
    for (let i = 0; i < b.count; i += 1) {
      preds.push(b.mean);
      outs.push(i < b.positives ? 1 : 0);
    }
  }
  const base = brierReport(preds, outs);
  const total = Math.max(preds.length, 1);
  const ece = kahanSum(bins.map((b) => (b.count ? (b.count / total) * Math.abs(b.positives / b.count - b.mean) : 0)));
  return {
    ...base,
    ece,
    bins: bins.map((b) => ({ ...b, observed: b.count ? b.positives / b.count : null, ci: wilsonInterval(b.positives, b.count) })),
  };
}

// ------------------------------------------------------------------ parsing

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const MAX_VECTOR = 5000;

/** Parse a comma/space separated list of probabilities in [0, 1]. */
export function parseProbabilities(text: string, label = "Predictions"): Parsed<number[]> {
  if (text.length > 20000) return { ok: false, error: `${label}: input is longer than 20,000 characters.` };
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  if (parts.length === 0) return { ok: false, error: `${label}: enter at least one value.` };
  if (parts.length > MAX_VECTOR) return { ok: false, error: `${label}: at most ${MAX_VECTOR.toLocaleString("en-US")} values.` };
  const out: number[] = [];
  for (const raw of parts) {
    if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(raw)) return { ok: false, error: `${label}: "${raw.slice(0, 24)}" is not a number.` };
    const v = Number(raw);
    if (!Number.isFinite(v)) return { ok: false, error: `${label}: "${raw.slice(0, 24)}" overflows a finite number.` };
    if (v < 0 || v > 1) return { ok: false, error: `${label}: ${raw.slice(0, 24)} is outside [0, 1].` };
    out.push(v);
  }
  return { ok: true, value: out };
}

/** Parse binary outcomes (0 or 1). */
export function parseOutcomes(text: string): Parsed<number[]> {
  const r = parseProbabilities(text, "Outcomes");
  if (!r.ok) return r;
  const bad = r.value.find((v) => v !== 0 && v !== 1);
  if (bad !== undefined) return { ok: false, error: `Outcomes: ${bad} is not 0 or 1.` };
  return r;
}

/** Parse a non-negative integer count (k, n, bin counts). */
export function parseCount(text: string, label: string, max = 10_000_000): Parsed<number> {
  const t = text.trim();
  if (t === "") return { ok: false, error: `${label}: enter a whole number.` };
  if (!/^\d+$/.test(t)) return { ok: false, error: `${label}: "${t.slice(0, 24)}" is not a non-negative whole number.` };
  const v = Number(t);
  if (!Number.isSafeInteger(v) || v > max) return { ok: false, error: `${label}: must be at most ${max.toLocaleString("en-US")}.` };
  return { ok: true, value: v };
}

// ------------------------------------------------------------------ misc

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function round(v: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/** Deterministic mulberry32 PRNG. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
