// Two-layer versioned persistence.
// Layer one: localStorage key `gatewaypulse:v1:state` for small preferences (validated at
// runtime, any parse or schema failure falls back to a structuredClone of the seed).
// Layer two: IndexedDB `gatewaypulse-observatory-v1` via idb for simulated runs, the engine
// snapshot (circuit states, traces, alerts) and the SHA-256 receipt chain, written with
// { durability: "strict" }. Cross-tab changes and resets travel over BroadcastChannel.
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { DEFAULT_KNOBS, isKnobs, type Knobs, type RunResult } from "./sseSimulator";
import type { ProfileId, Receipt, ScenarioId } from "./types";
import { PROFILE_IDS, SCENARIO_IDS } from "./types";

export const SEED = 20261207;
export const LS_KEY = "gatewaypulse:v1:state";
export const DB_NAME = "gatewaypulse-observatory-v1";
export const CHANNEL = "gatewaypulse-sync";

export type TabId = "matrix" | "traces" | "calibration" | "repro" | "architecture";
export const TAB_IDS: readonly TabId[] = ["matrix", "traces", "calibration", "repro", "architecture"];
export type Theme = "light" | "dark";

export interface CohortRow {
  mean: string;
  count: string;
  positives: string;
}

export interface CalibDraft {
  k: string;
  n: string;
  preds: string;
  outs: string;
  cohort: CohortRow[];
  cohortLabel: string;
}

export interface Prefs {
  v: 1;
  seed: number;
  profile: ProfileId;
  tab: TabId;
  theme: Theme;
  ceilings: Record<ProfileId, number>;
  scenario: ScenarioId | null;
  knobs: Knobs;
  dockOpen: boolean | null;
  rawSse: string;
  lockfile: string;
  calib: CalibDraft;
  runCounter: number;
}

export function defaultPrefs(seedCohort: CohortRow[], ceilings: Record<ProfileId, number>): Prefs {
  return structuredClone({
    v: 1 as const,
    seed: SEED,
    profile: "openrouter-multi-provider" as ProfileId,
    tab: "matrix" as TabId,
    theme: "dark" as Theme,
    ceilings,
    scenario: null,
    knobs: DEFAULT_KNOBS,
    dockOpen: null,
    rawSse: "",
    lockfile: "",
    calib: { k: "50", n: "50", preds: "0.9, 0.1", outs: "1, 0", cohort: seedCohort, cohortLabel: "1,170-run reference cohort" },
    runCounter: 0,
  });
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length <= 250_000;

/** Runtime schema validation. Returns a sanitized Prefs or null. */
export function validatePrefs(raw: unknown, fallback: Prefs): Prefs | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || o.seed !== SEED) return null;
  const out = structuredClone(fallback);
  if (PROFILE_IDS.includes(o.profile as ProfileId)) out.profile = o.profile as ProfileId;
  if (TAB_IDS.includes(o.tab as TabId)) out.tab = o.tab as TabId;
  if (o.theme === "light" || o.theme === "dark") out.theme = o.theme;
  if (o.ceilings && typeof o.ceilings === "object") {
    for (const p of PROFILE_IDS) {
      const v = (o.ceilings as Record<string, unknown>)[p];
      if (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 1000) out.ceilings[p] = v;
    }
  }
  if (o.scenario === null || SCENARIO_IDS.includes(o.scenario as ScenarioId)) out.scenario = (o.scenario as ScenarioId | null) ?? null;
  if (isKnobs(o.knobs)) out.knobs = { ...o.knobs };
  if (typeof o.dockOpen === "boolean" || o.dockOpen === null) out.dockOpen = o.dockOpen as boolean | null;
  if (isStr(o.rawSse)) out.rawSse = o.rawSse;
  if (isStr(o.lockfile)) out.lockfile = o.lockfile;
  if (typeof o.runCounter === "number" && Number.isSafeInteger(o.runCounter) && o.runCounter >= 0) out.runCounter = o.runCounter;
  const c = o.calib as Record<string, unknown> | undefined;
  if (c && typeof c === "object") {
    for (const k of ["k", "n", "preds", "outs", "cohortLabel"] as const) if (isStr(c[k])) out.calib[k] = c[k] as string;
    if (Array.isArray(c.cohort) && c.cohort.length === 10 && c.cohort.every((r) => r && isStr(r.mean) && isStr(r.count) && isStr(r.positives))) {
      out.calib.cohort = (c.cohort as CohortRow[]).map((r) => ({ mean: r.mean, count: r.count, positives: r.positives }));
    }
  }
  return out;
}

export function loadPrefs(fallback: Prefs): { prefs: Prefs; restored: boolean } {
  try {
    const raw = window.localStorage.getItem(LS_KEY);
    if (!raw) return { prefs: structuredClone(fallback), restored: false };
    const v = validatePrefs(JSON.parse(raw), fallback);
    return v ? { prefs: v, restored: true } : { prefs: structuredClone(fallback), restored: false };
  } catch {
    return { prefs: structuredClone(fallback), restored: false };
  }
}

/** Returns false when storage is unavailable (quota, private mode, SecurityError). */
export function savePrefs(p: Prefs): boolean {
  try {
    window.localStorage.setItem(LS_KEY, JSON.stringify(p));
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ IndexedDB

interface GpDB extends DBSchema {
  runs: { key: string; value: RunResult & { profile: ProfileId } };
  snapshots: { key: string; value: { key: string; savedAt: string; data: unknown } };
  receipts: { key: string; value: Receipt };
}

let dbp: Promise<IDBPDatabase<GpDB>> | null = null;

function idbAvailable(): boolean {
  try {
    return typeof indexedDB !== "undefined";
  } catch {
    return false;
  }
}

export function db(): Promise<IDBPDatabase<GpDB>> | null {
  if (!idbAvailable()) return null;
  dbp ??= openDB<GpDB>(DB_NAME, 1, {
    upgrade(d) {
      d.createObjectStore("runs", { keyPath: "id" });
      d.createObjectStore("snapshots", { keyPath: "key" });
      d.createObjectStore("receipts", { keyPath: "receipt_id" });
    },
    blocking() {
      // Another tab wants to delete/upgrade: release our handle so it never stalls.
      void closeDb();
    },
  }).catch((e: unknown) => {
    dbp = null;
    throw e;
  });
  return dbp;
}

export async function closeDb(): Promise<void> {
  const p = dbp;
  dbp = null;
  if (!p) return;
  try {
    (await p).close();
  } catch {
    /* already closed */
  }
}

export async function putRun(run: RunResult & { profile: ProfileId }): Promise<void> {
  const d = await db();
  if (!d) return;
  const tx = d.transaction("runs", "readwrite", { durability: "strict" });
  await tx.store.put(run);
  const all = await tx.store.getAllKeys();
  // keep the newest 40 runs
  if (all.length > 40) {
    const rows = await tx.store.getAll();
    rows.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    for (const r of rows.slice(0, rows.length - 40)) await tx.store.delete(r.id);
  }
  await tx.done;
}

export async function getRuns(): Promise<Array<RunResult & { profile: ProfileId }>> {
  const d = await db();
  if (!d) return [];
  const rows = await d.getAll("runs");
  return rows.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function putSnapshot(key: string, data: unknown): Promise<void> {
  const d = await db();
  if (!d) return;
  const tx = d.transaction("snapshots", "readwrite", { durability: "strict" });
  await tx.store.put({ key, savedAt: new Date().toISOString(), data });
  await tx.done;
}

export async function getSnapshot(key: string): Promise<unknown> {
  const d = await db();
  if (!d) return null;
  return (await d.get("snapshots", key))?.data ?? null;
}

/** Mirror the SHA-256 receipt chain with strict durability. */
export async function putReceipts(receipts: Receipt[]): Promise<void> {
  const d = await db();
  if (!d) return;
  const tx = d.transaction("receipts", "readwrite", { durability: "strict" });
  await tx.store.clear();
  for (const r of receipts) await tx.store.put(r);
  await tx.done;
}

export async function getReceipts(): Promise<Receipt[]> {
  const d = await db();
  if (!d) return [];
  const rows = await d.getAll("receipts");
  return rows.sort((a, b) => a.seq - b.seq);
}

/** Close our handle first, then delete; resolves even if another tab blocks. */
export async function wipeAll(): Promise<void> {
  try {
    window.localStorage.removeItem(LS_KEY);
  } catch {
    /* storage disabled */
  }
  await closeDb();
  if (!idbAvailable()) return;
  await new Promise<void>((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => window.setTimeout(resolve, 400);
    } catch {
      resolve();
    }
  });
}

// ------------------------------------------------------------------ cross-tab sync

export type SyncMsg = { type: "changed" | "reset"; from: string };
export const TAB_ID = Math.random().toString(36).slice(2);

let channel: BroadcastChannel | null = null;
function ch(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  channel ??= new BroadcastChannel(CHANNEL);
  return channel;
}

export function broadcast(type: SyncMsg["type"]): void {
  try {
    ch()?.postMessage({ type, from: TAB_ID } satisfies SyncMsg);
  } catch {
    /* channel closed */
  }
}

export function onSync(fn: (m: SyncMsg) => void): () => void {
  const c = ch();
  if (!c) return () => undefined;
  const h = (e: MessageEvent<SyncMsg>) => {
    if (e.data && e.data.from !== TAB_ID) fn(e.data);
  };
  c.addEventListener("message", h);
  return () => c.removeEventListener("message", h);
}

// ------------------------------------------------------------------ export / import

export interface StateExport {
  kind: "gatewaypulse.state";
  v: 1;
  seed: number;
  exported_at: string;
  prefs: Prefs;
  engine: unknown;
  runs: Array<RunResult & { profile: ProfileId }>;
}

export function parseImport(text: string, fallback: Prefs): { ok: true; value: StateExport } | { ok: false; error: string } {
  if (text.length > 20_000_000) return { ok: false, error: "File is larger than 20 MB." };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "File is not valid JSON." };
  }
  const o = raw as Partial<StateExport>;
  if (!o || o.kind !== "gatewaypulse.state" || o.v !== 1) return { ok: false, error: "Not a GatewayPulse v1 state export." };
  if (o.seed !== SEED) return { ok: false, error: `Seed mismatch: expected ${SEED}.` };
  const prefs = validatePrefs(o.prefs, fallback);
  if (!prefs) return { ok: false, error: "Preferences block failed validation." };
  const runs = Array.isArray(o.runs) ? o.runs.filter((r) => r && typeof r.id === "string" && typeof r.startedAt === "string" && isKnobs(r.knobs)).slice(0, 40) : [];
  return { ok: true, value: { kind: "gatewaypulse.state", v: 1, seed: SEED, exported_at: String(o.exported_at ?? ""), prefs, engine: o.engine ?? null, runs } };
}

export async function replaceRuns(runs: Array<RunResult & { profile: ProfileId }>): Promise<void> {
  const d = await db();
  if (!d) return;
  const tx = d.transaction("runs", "readwrite", { durability: "strict" });
  await tx.store.clear();
  for (const r of runs) await tx.store.put(r);
  await tx.done;
}
