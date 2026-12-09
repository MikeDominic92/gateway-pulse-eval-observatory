// Calibration cohort presets for the Wilson & BSS lab. The reference cohort is read from
// golden/reference_cohort.json, the same file the Python parity test recomputes.
import reference from "../../../golden/reference_cohort.json";
import { CALIBRATION_BINS } from "./seed";
import type { CohortBin } from "./stats";
import type { CohortRow } from "./persistence";
import type { ProfileId } from "./types";

export const toRows = (bins: CohortBin[]): CohortRow[] =>
  bins.map((b) => ({ mean: String(b.mean), count: String(b.count), positives: String(b.positives) }));

export const REFERENCE_BINS: CohortBin[] = reference.bins.map((b) => ({ mean: b.mean_predicted, count: b.count, positives: b.positives }));
export const REFERENCE_RUNS = reference.runs;

/** Same 1,170 runs, forecasts pushed to the extremes while outcomes stay noisy. */
export const OVERCONFIDENT_BINS: CohortBin[] = [
  [0.01, 430, 60],
  [0.04, 60, 20],
  [0.06, 40, 15],
  [0.08, 30, 13],
  [0.3, 25, 12],
  [0.7, 25, 13],
  [0.92, 30, 17],
  [0.94, 40, 22],
  [0.96, 70, 40],
  [0.99, 420, 300],
].map(([mean, count, positives]) => ({ mean, count, positives }));

/** The active profile's 120 labeled episodes, placed into the 10-bin layout. */
export function profileBins(p: ProfileId): CohortBin[] {
  const bins: CohortBin[] = Array.from({ length: 10 }, (_, i) => ({ mean: Math.round((i + 0.5) * 10) / 100, count: 0, positives: 0 }));
  for (const [count, mean, positives] of CALIBRATION_BINS[p]) {
    const i = Math.min(9, Math.floor(mean * 10));
    bins[i] = { mean, count: bins[i].count + count, positives: bins[i].positives + positives };
  }
  return bins;
}

export const REFERENCE_ROWS = toRows(REFERENCE_BINS);
