import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, getMode } from "../lib/api";
import { PROFILES, SCENARIO_LABELS, SHAPES } from "../lib/seed";
import { restoreEngine, resetEngine, snapshotEngine } from "../lib/mockApi";
import { REFERENCE_ROWS } from "../lib/cohorts";
import { GLYPH } from "../lib/telemetry";
import {
  SEED,
  TAB_IDS,
  broadcast,
  defaultPrefs,
  getReceipts,
  getRuns,
  getSnapshot,
  loadPrefs,
  onSync,
  parseImport,
  putReceipts,
  putRun,
  putSnapshot,
  replaceRuns,
  savePrefs,
  wipeAll,
  type CalibDraft,
  type Prefs,
  type StateExport,
  type TabId,
  type Theme,
} from "../lib/persistence";
import { runStream, type FrameRow, type Knobs, type Lane, type RunResult } from "../lib/sseSimulator";
import { useToast } from "../components/Toast";
import type {
  ApproveRequest,
  CalibrationResponse,
  EvalsResponse,
  MatrixResponse,
  OutagesResponse,
  Profile,
  ProfileId,
  RuntimeMode,
  ScenarioId,
  SimulateResponse,
  TracesResponse,
  VerifyResponse,
} from "../lib/types";
import { PROFILE_IDS } from "../lib/types";

export type { TabId, Theme };
export { TAB_IDS };

export type StoredRun = RunResult & { profile: ProfileId };

interface ProfileData {
  profile: ProfileId;
  matrix: MatrixResponse;
  traces: TracesResponse;
  calibration: CalibrationResponse;
  outages: OutagesResponse;
}

export interface LiveRun {
  running: boolean;
  frames: FrameRow[];
  result: RunResult | null;
}

interface AppState {
  mode: RuntimeMode;
  hydrated: boolean;
  prefs: Prefs;
  profile: ProfileId;
  profileMeta: Profile;
  setProfile: (p: ProfileId) => void;
  tab: TabId;
  setTab: (t: TabId) => void;
  theme: Theme;
  setTheme: (t: Theme) => void;
  ceiling: number;
  setCeiling: (v: number) => void;
  scenario: ScenarioId;
  setScenario: (s: ScenarioId) => void;
  setKnob: (k: keyof Knobs, v: boolean) => void;
  setDockOpen: (v: boolean) => void;
  setRawSse: (v: string) => void;
  setLockfile: (v: string) => void;
  setCalib: (patch: Partial<CalibDraft>) => void;
  data: ProfileData | null;
  evals: EvalsResponse | null;
  chain: VerifyResponse | null;
  verifyChain: () => Promise<VerifyResponse>;
  approveOutage: (req: ApproveRequest) => Promise<boolean>;
  lastSimulation: SimulateResponse | null;
  simBusy: boolean;
  runPrimary: () => Promise<void>;
  injectScenario: () => Promise<void>;
  runs: StoredRun[];
  live: LiveRun;
  startStream: (override?: Partial<Knobs>) => Promise<RunResult | null>;
  resetDemo: () => Promise<void>;
  exportState: () => void;
  importState: (file: File) => Promise<boolean>;
  storageOk: boolean;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside provider");
  return v;
}

const SEED_CEILINGS = Object.fromEntries(PROFILES.map((p) => [p.id, p.budget_ceiling_usd_per_1m])) as Record<ProfileId, number>;
const SEED_PREFS = defaultPrefs(REFERENCE_ROWS, SEED_CEILINGS);

function initialPrefs(): { prefs: Prefs; restored: boolean } {
  const { prefs, restored } = loadPrefs(SEED_PREFS);
  const sp = new URLSearchParams(window.location.search);
  const p = sp.get("profile");
  const t = sp.get("tab");
  const th = sp.get("theme");
  if (PROFILE_IDS.includes(p as ProfileId)) prefs.profile = p as ProfileId;
  if (TAB_IDS.includes(t as TabId)) prefs.tab = t as TabId;
  if (th === "light" || th === "dark") prefs.theme = th;
  return { prefs, restored };
}

function writeUrl(prefs: Prefs) {
  const url = new URL(window.location.href);
  url.searchParams.set("profile", prefs.profile);
  if (prefs.tab === "matrix") url.searchParams.delete("tab");
  else url.searchParams.set("tab", prefs.tab);
  if (url.searchParams.has("theme")) url.searchParams.set("theme", prefs.theme);
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const init = useRef(initialPrefs());
  const [prefs, setPrefs] = useState<Prefs>(init.current.prefs);
  const [hydrated, setHydrated] = useState(false);
  const [data, setData] = useState<ProfileData | null>(null);
  const [evals, setEvals] = useState<EvalsResponse | null>(null);
  const [chain, setChain] = useState<VerifyResponse | null>(null);
  const [lastSimulation, setLastSimulation] = useState<SimulateResponse | null>(null);
  const [simBusy, setSimBusy] = useState(false);
  const [runs, setRuns] = useState<StoredRun[]>([]);
  const [live, setLive] = useState<LiveRun>({ running: false, frames: [], result: null });
  const [storageOk, setStorageOk] = useState(true);
  const streamAbort = useRef<AbortController | null>(null);
  const loadSeq = useRef(0);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const dataRef = useRef(data);
  dataRef.current = data;

  // ---------------------------------------------------------- persistence of prefs
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
    writeUrl(prefs);
    setStorageOk(savePrefs(prefs));
  }, [prefs]);

  const patch = useCallback((p: Partial<Prefs>) => setPrefs((cur) => ({ ...cur, ...p })), []);

  const load = useCallback(async (p: ProfileId) => {
    const seq = ++loadSeq.current;
    const [matrix, traces, calibration, outages] = await Promise.all([api.matrix(p), api.traces(p, 500), api.calibration(p), api.outages(p)]);
    if (seq === loadSeq.current) setData({ profile: p, matrix, traces, calibration, outages });
  }, []);

  const refreshMeta = useCallback(async () => {
    const [ev, ch] = await Promise.all([api.evals(), api.verify()]);
    setEvals(ev);
    setChain(ch);
  }, []);

  const persistEngine = useCallback(async () => {
    try {
      await putSnapshot("engine", snapshotEngine());
      const ch = await api.verify();
      await putReceipts(ch.receipts);
      broadcast("changed");
    } catch {
      setStorageOk(false);
    }
  }, []);

  // ---------------------------------------------------------- hydration from IndexedDB
  const hydrate = useCallback(async () => {
    try {
      const snap = await getSnapshot("engine");
      if (snap) {
        if (!restoreEngine(snap)) resetEngine();
      }
      setRuns((await getRuns()) as StoredRun[]);
      await getReceipts();
    } catch {
      setStorageOk(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      await hydrate();
      await Promise.all([load(prefsRef.current.profile), refreshMeta()]);
      if (alive) setHydrated(true);
    })();
    return () => {
      alive = false;
    };
  }, [hydrate, load, refreshMeta]);

  useEffect(() => {
    if (hydrated) void load(prefs.profile);
  }, [prefs.profile, hydrated, load]);

  // ---------------------------------------------------------- cross-tab sync
  useEffect(
    () =>
      onSync((m) => {
        void (async () => {
          if (m.type === "reset") {
            streamAbort.current?.abort();
            resetEngine();
            setRuns([]);
            setLive({ running: false, frames: [], result: null });
            setPrefs((cur) => ({ ...structuredClone(SEED_PREFS), profile: cur.profile, tab: cur.tab, theme: cur.theme }));
          } else {
            await hydrate();
            const lp = loadPrefs(SEED_PREFS);
            if (lp.restored) setPrefs((cur) => ({ ...lp.prefs, profile: cur.profile, tab: cur.tab, theme: cur.theme }));
          }
          await Promise.all([load(prefsRef.current.profile), refreshMeta()]);
        })();
      }),
    [hydrate, load, refreshMeta],
  );

  // ---------------------------------------------------------- setters
  const setProfile = useCallback((p: ProfileId) => {
    setLastSimulation(null);
    patch({ profile: p });
  }, [patch]);
  const setTab = useCallback((t: TabId) => patch({ tab: t }), [patch]);
  const setTheme = useCallback((t: Theme) => patch({ theme: t }), [patch]);
  const setCeiling = useCallback(
    (v: number) => setPrefs((cur) => ({ ...cur, ceilings: { ...cur.ceilings, [cur.profile]: v } })),
    [],
  );
  const setKnob = useCallback((k: keyof Knobs, v: boolean) => setPrefs((cur) => ({ ...cur, knobs: { ...cur.knobs, [k]: v } })), []);
  const setDockOpen = useCallback((v: boolean) => patch({ dockOpen: v }), [patch]);
  const setRawSse = useCallback((v: string) => patch({ rawSse: v }), [patch]);
  const setLockfile = useCallback((v: string) => patch({ lockfile: v }), [patch]);
  const setCalib = useCallback((c: Partial<CalibDraft>) => setPrefs((cur) => ({ ...cur, calib: { ...cur.calib, ...c } })), []);

  const profileMeta = useMemo(() => PROFILES.find((p) => p.id === prefs.profile) ?? PROFILES[0], [prefs.profile]);
  const scenario = prefs.scenario ?? profileMeta.default_fault_scenario;
  const setScenario = useCallback((s: ScenarioId) => patch({ scenario: s }), [patch]);
  const ceiling = prefs.ceilings[prefs.profile] ?? profileMeta.budget_ceiling_usd_per_1m;

  // ---------------------------------------------------------- live SSE stream
  const lanesNow = useCallback((): Lane[] => {
    const rows = dataRef.current?.matrix.providers ?? [];
    const shape = SHAPES[prefsRef.current.profile];
    return (["provider-alpha", "provider-beta", "provider-gamma"] as const).map((id) => {
      const r = rows.find((x) => x.provider_id === id);
      return { id, glyph: GLYPH[id], costPer1m: r?.cost_per_1m_usd ?? shape.providers[id].cost, circuit: r?.circuit_state ?? "closed" };
    });
  }, []);

  const startStream = useCallback(
    async (override?: Partial<Knobs>, lanes?: Lane[]): Promise<RunResult | null> => {
      streamAbort.current?.abort();
      const ctrl = new AbortController();
      streamAbort.current = ctrl;
      const cur = prefsRef.current;
      const counter = cur.runCounter + 1;
      setPrefs((p) => ({ ...p, runCounter: counter }));
      const shape = SHAPES[cur.profile];
      setLive({ running: true, frames: [], result: null });
      const frames: FrameRow[] = [];
      let raf = 0;
      const flush = () => {
        raf = 0;
        setLive((l) => ({ ...l, frames: [...frames] }));
      };
      try {
        const result = await runStream(
          {
            seed: SEED + counter,
            knobs: { ...cur.knobs, ...override },
            ceiling: cur.ceilings[cur.profile] ?? 10,
            lanes: lanes ?? lanesNow(),
            phrase: shape.phrase,
            model: shape.model,
          },
          (row) => {
            frames.push(row);
            if (!raf) raf = window.requestAnimationFrame(flush);
          },
          ctrl.signal,
        );
        if (raf) window.cancelAnimationFrame(raf);
        if (ctrl.signal.aborted) return null;
        const stored: StoredRun = { ...result, id: `run-${SEED}-${String(counter).padStart(4, "0")}`, profile: cur.profile };
        setLive({ running: false, frames: [...frames], result: stored });
        setRuns((rs) => [stored, ...rs.filter((r) => r.id !== stored.id)].slice(0, 40));
        try {
          await putRun(stored);
          broadcast("changed");
        } catch {
          setStorageOk(false);
        }
        return stored;
      } catch {
        setLive((l) => ({ ...l, running: false }));
        return null;
      }
    },
    [lanesNow],
  );

  const simulate = useCallback(
    async (scn: ScenarioId, target: "provider-alpha" | "provider-beta") => {
      if (simBusy) return;
      setSimBusy(true);
      const cur = prefsRef.current;
      const lanes = lanesNow();
      try {
        const res = await api.simulate({
          profile: cur.profile,
          scenario: scn,
          target_provider: target,
          enforce_cost_guard: true,
          max_cost_per_1m_usd: cur.ceilings[cur.profile],
          retry_cap: 2,
        });
        setLastSimulation(res);
        await persistEngine();
        await load(cur.profile);
        toast.push(`${SCENARIO_LABELS[scn]} injected on ${GLYPH[target]}: ${res.trace.trace_id}`, "pass");
        if (scn === "upstream_429_burst") void startStream({ upstream429: true }, lanes);
      } catch {
        toast.push("Simulation failed. Reload to restart the in-browser engine.", "warn");
      } finally {
        setSimBusy(false);
      }
    },
    [simBusy, lanesNow, persistEngine, load, toast, startStream],
  );

  const runPrimary = useCallback(() => simulate("upstream_429_burst", "provider-alpha"), [simulate]);
  const injectScenario = useCallback(
    () => simulate(prefsRef.current.scenario ?? profileMeta.default_fault_scenario, prefsRef.current.scenario === "upstream_429_burst" ? "provider-alpha" : "provider-beta"),
    [simulate, profileMeta],
  );

  // ---------------------------------------------------------- receipts
  const verifyChain = useCallback(async () => {
    const ch = await api.verify();
    setChain(ch);
    return ch;
  }, []);

  const approveOutage = useCallback(
    async (req: ApproveRequest) => {
      try {
        await api.approve(req);
        await persistEngine();
        await Promise.all([load(prefsRef.current.profile), refreshMeta()]);
        return true;
      } catch {
        toast.push("Approval failed: outage not found.", "warn");
        return false;
      }
    },
    [persistEngine, load, refreshMeta, toast],
  );

  // ---------------------------------------------------------- reset / export / import
  const resetDemo = useCallback(async () => {
    streamAbort.current?.abort();
    await api.reset();
    resetEngine();
    await wipeAll();
    const cur = prefsRef.current;
    const next: Prefs = { ...structuredClone(SEED_PREFS), profile: cur.profile, tab: cur.tab, theme: cur.theme };
    setPrefs(next);
    savePrefs(next);
    setRuns([]);
    setLive({ running: false, frames: [], result: null });
    setLastSimulation(null);
    await Promise.all([load(cur.profile), refreshMeta()]);
    broadcast("reset");
    toast.push(`Demo reset to synthetic seed ${SEED}.`, "pass");
  }, [load, refreshMeta, toast]);

  const exportState = useCallback(() => {
    const doc: StateExport = {
      kind: "gatewaypulse.state",
      v: 1,
      seed: SEED,
      exported_at: new Date().toISOString(),
      prefs: prefsRef.current,
      engine: snapshotEngine(),
      runs,
    };
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `gatewaypulse-state-${SEED}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.push(`Exported ${runs.length} stream run${runs.length === 1 ? "" : "s"} and the engine snapshot.`, "pass");
  }, [runs, toast]);

  const importState = useCallback(
    async (file: File) => {
      const text = await file.text();
      const parsed = parseImport(text, SEED_PREFS);
      if (!parsed.ok) {
        toast.push(`Import rejected: ${parsed.error}`, "warn");
        return false;
      }
      const doc = parsed.value;
      if (doc.engine && !restoreEngine(doc.engine)) {
        toast.push("Import rejected: engine snapshot failed validation.", "warn");
        return false;
      }
      setPrefs(doc.prefs);
      savePrefs(doc.prefs);
      setRuns(doc.runs as StoredRun[]);
      try {
        await replaceRuns(doc.runs as StoredRun[]);
        await persistEngine();
      } catch {
        setStorageOk(false);
      }
      await Promise.all([load(doc.prefs.profile), refreshMeta()]);
      toast.push(`Imported state with ${doc.runs.length} stream run${doc.runs.length === 1 ? "" : "s"}.`, "pass");
      return true;
    },
    [toast, persistEngine, load, refreshMeta],
  );

  const value: AppState = {
    mode: getMode(),
    hydrated,
    prefs,
    profile: prefs.profile,
    profileMeta,
    setProfile,
    tab: prefs.tab,
    setTab,
    theme: prefs.theme,
    setTheme,
    ceiling,
    setCeiling,
    scenario,
    setScenario,
    setKnob,
    setDockOpen,
    setRawSse,
    setLockfile,
    setCalib,
    data: data && data.profile === prefs.profile ? data : null,
    evals,
    chain,
    verifyChain,
    approveOutage,
    lastSimulation,
    simBusy,
    runPrimary,
    injectScenario,
    runs,
    live,
    startStream: (o) => startStream(o),
    resetDemo,
    exportState,
    importState,
    storageOk,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
