// Exact statistical helpers used by the mock engine and the UI.

/** Wilson score interval (95% by default, z = 1.959963984540054). */
export function wilson(k: number, n: number, z = 1.959963984540054): { low: number; high: number } {
  if (n <= 0) return { low: 0, high: 0 };
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

/** Mean squared error between forecast probabilities and binary outcomes. */
export function brierScore(preds: number[], outcomes: number[]): number {
  if (preds.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < preds.length; i += 1) s += (preds[i] - outcomes[i]) ** 2;
  return s / preds.length;
}

/** Climatology reference Brier score: base rate o(1 - o). */
export function brierReference(outcomes: number[]): number {
  if (outcomes.length === 0) return 0;
  const o = outcomes.reduce((a, b) => a + b, 0) / outcomes.length;
  return o * (1 - o);
}

export function brierSkill(bs: number, ref: number): number {
  return ref === 0 ? 0 : 1 - bs / ref;
}

export function percentile(sorted: number[], p: number): number {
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
