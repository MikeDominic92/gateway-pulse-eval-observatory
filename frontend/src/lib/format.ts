// Number formatting helpers (always rendered with tabular-nums in the UI).
export const fmtMs = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || Number.isNaN(v) ? "n/a" : `${v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })} ms`;

export const fmtPct = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || Number.isNaN(v) ? "n/a" : `${(v * 100).toFixed(digits)}%`;

export const fmtUsd = (v: number | null | undefined, digits = 2) =>
  v === null || v === undefined || Number.isNaN(v) ? "n/a" : `$${v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

export const fmtNum = (v: number | null | undefined, digits = 0) =>
  v === null || v === undefined || Number.isNaN(v) ? "n/a" : v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const fmtDec = (v: number | null | undefined, digits = 4) =>
  v === null || v === undefined || Number.isNaN(v) ? "n/a" : v.toFixed(digits);

export const shortHash = (h: string | null | undefined, n = 10) => (h ? `${h.slice(0, n)}…${h.slice(-6)}` : "n/a");

export const fmtTime = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 19)}Z`;
};

export const titleCase = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

const ACTION_COPY: Record<string, string> = {
  throttled_and_rerouted_to_provider_gamma: "Throttled and rerouted to Provider Gamma",
  within_budget_no_action: "Within budget; no action required",
  retry_cap_enforced_and_rerouted_to_provider_gamma: "Retry cap enforced; rerouted to Provider Gamma",
  alert_only_guard_disabled: "Alert only; cost guard disabled",
  blocked_request_budget_ceiling: "Request blocked at budget ceiling",
};

/** Cost-guard `action_taken` snake_case token -> natural sentence-case copy. */
export const fmtAction = (token: string) => {
  const known = ACTION_COPY[token];
  if (known) return known;
  const words = token.replace(/_/g, " ").trim().toLowerCase();
  const sentence = words.charAt(0).toUpperCase() + words.slice(1);
  return sentence.replace(/\bprovider (alpha|beta|gamma)\b/g, (_m, p: string) => `Provider ${p.charAt(0).toUpperCase()}${p.slice(1)}`);
};
