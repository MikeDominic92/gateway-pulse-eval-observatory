import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, detectMode, getMode, onModeChange } from "../lib/api";
import { PROFILES, SCENARIO_LABELS } from "../lib/seed";
import { useToast } from "../components/Toast";
import type {
  CalibrationResponse,
  EvalsResponse,
  MatrixResponse,
  OutagesResponse,
  Profile,
  ProfileId,
  ProviderId,
  RuntimeMode,
  ScenarioId,
  SimulateResponse,
  TracesResponse,
  VerifyResponse,
} from "../lib/types";
import { PROFILE_IDS } from "../lib/types";

export type TabId = "matrix" | "traces" | "calibration" | "repro" | "architecture";
export const TAB_IDS: readonly TabId[] = ["matrix", "traces", "calibration", "repro", "architecture"];
export type Theme = "light" | "dark";

/** Operator-tunable fault simulator configuration (shared so Cmd/Ctrl+Enter can run it from any view). */
export interface SimConfig {
  scenario: ScenarioId;
  target: ProviderId;
  guard: boolean;
  /** Cost ceiling in USD per 1M tokens. */
  ceiling: number;
  /** Max retry attempts before the gateway stops retrying (1 to 4). */
  retryCap: number;
}

export const RETRY_CAP_OPTIONS = [1, 2, 3, 4] as const;

function defaultSimConfig(meta: Profile): SimConfig {
  return {
    scenario: meta.default_fault_scenario,
    target: "provider-beta",
    guard: true,
    ceiling: meta.budget_ceiling_usd_per_1m,
    retryCap: 2,
  };
}

interface ProfileData {
  profile: ProfileId;
  matrix: MatrixResponse;
  traces: TracesResponse;
  calibration: CalibrationResponse;
  outages: OutagesResponse;
}

interface AppState {
  mode: RuntimeMode;
  profiles: Profile[];
  profile: ProfileId;
  profileMeta: Profile;
  setProfile: (p: ProfileId) => void;
  tab: TabId;
  setTab: (t: TabId) => void;
  theme: Theme;
  setTheme: (t: Theme) => void;
  data: ProfileData | null;
  loading: boolean;
  evals: EvalsResponse | null;
  chain: VerifyResponse | null;
  refreshProfile: () => Promise<void>;
  refreshChain: () => Promise<VerifyResponse>;
  selectedTraceId: string | null;
  setSelectedTraceId: (id: string | null) => void;
  lastSimulation: SimulateResponse | null;
  setLastSimulation: (s: SimulateResponse | null) => void;
  resetDemo: () => Promise<void>;
  resetNonce: number;
  simConfig: SimConfig;
  setSimConfig: (patch: Partial<SimConfig>) => void;
  simBusy: boolean;
  runSimulation: () => Promise<SimulateResponse | null>;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside provider");
  return v;
}

function readParams(): { profile: ProfileId; tab: TabId; theme: Theme } {
  const sp = new URLSearchParams(window.location.search);
  const p = sp.get("profile");
  const t = sp.get("tab");
  const th = document.documentElement.dataset.theme === "light" ? "light" : "dark";
  return {
    profile: PROFILE_IDS.includes(p as ProfileId) ? (p as ProfileId) : "openrouter-multi-provider",
    tab: TAB_IDS.includes(t as TabId) ? (t as TabId) : "matrix",
    theme: th,
  };
}

function writeParams(next: Partial<{ profile: ProfileId; tab: TabId; theme: Theme }>) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(next)) if (v) url.searchParams.set(k, v);
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const initial = useRef(readParams());
  const [mode, setMode] = useState<RuntimeMode>(getMode());
  const [profiles, setProfiles] = useState<Profile[]>(PROFILES);
  const [profile, setProfileState] = useState<ProfileId>(initial.current.profile);
  const [tab, setTabState] = useState<TabId>(initial.current.tab);
  const [theme, setThemeState] = useState<Theme>(initial.current.theme);
  const [data, setData] = useState<ProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [evals, setEvals] = useState<EvalsResponse | null>(null);
  const [chain, setChain] = useState<VerifyResponse | null>(null);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [lastSimulation, setLastSimulation] = useState<SimulateResponse | null>(null);
  const [resetNonce, setResetNonce] = useState(0);
  const [simConfig, setSimConfigState] = useState<SimConfig>(() =>
    defaultSimConfig(PROFILES.find((p) => p.id === initial.current.profile) ?? PROFILES[0]),
  );
  const [simBusy, setSimBusy] = useState(false);
  const simBusyRef = useRef(false);
  const toast = useToast();
  const loadSeq = useRef(0);

  useEffect(() => onModeChange(setMode), []);

  useEffect(() => {
    void detectMode().then(async (m) => {
      setMode(m);
      try {
        const [pr, ev, ch] = await Promise.all([api.profiles(), api.evals(), api.verify()]);
        if (pr.profiles?.length) setProfiles(pr.profiles);
        setEvals(ev);
        setChain(ch);
      } catch {
        /* mock engine never throws for these routes */
      }
    });
  }, []);

  const load = useCallback(async (p: ProfileId) => {
    loadSeq.current += 1;
    const seq = loadSeq.current;
    setLoading(true);
    try {
      const [matrix, traces, calibration, outages] = await Promise.all([
        api.matrix(p),
        api.traces(p, 60),
        api.calibration(p),
        api.outages(p),
      ]);
      if (seq === loadSeq.current) setData({ profile: p, matrix, traces, calibration, outages });
    } catch {
      /* keep previous data; api layer already fell back to mock */
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(profile);
  }, [profile, load, resetNonce]);

  useEffect(() => {
    const onPop = () => {
      const r = readParams();
      setProfileState(r.profile);
      setTabState(r.tab);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const setProfile = useCallback((p: ProfileId) => {
    setProfileState(p);
    setSelectedTraceId(null);
    setLastSimulation(null);
    writeParams({ profile: p });
  }, []);

  const setTab = useCallback((t: TabId) => {
    setTabState(t);
    writeParams({ tab: t });
  }, []);

  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    document.documentElement.dataset.theme = t;
    try {
      window.localStorage.setItem("gp-theme", t);
    } catch {
      /* storage disabled */
    }
    writeParams({ theme: t });
  }, []);

  const refreshProfile = useCallback(() => load(profile), [load, profile]);

  const refreshChain = useCallback(async () => {
    const ch = await api.verify();
    setChain(ch);
    return ch;
  }, []);

  const resetDemo = useCallback(async () => {
    await api.reset();
    setSelectedTraceId(null);
    setLastSimulation(null);
    const [ev, ch] = await Promise.all([api.evals(), api.verify()]);
    setEvals(ev);
    setChain(ch);
    setResetNonce((n) => n + 1);
  }, []);

  const profileMeta = useMemo(() => profiles.find((p) => p.id === profile) ?? PROFILES[0], [profiles, profile]);

  useEffect(() => {
    setSimConfigState(defaultSimConfig(profileMeta));
  }, [profileMeta]);

  const setSimConfig = useCallback((patch: Partial<SimConfig>) => setSimConfigState((c) => ({ ...c, ...patch })), []);

  const runSimulation = useCallback(async (): Promise<SimulateResponse | null> => {
    if (simBusyRef.current) return null;
    simBusyRef.current = true;
    setSimBusy(true);
    const cfg = simConfig;
    try {
      const res = await api.simulate({
        profile,
        scenario: cfg.scenario,
        target_provider: cfg.target,
        enforce_cost_guard: cfg.guard,
        max_cost_per_1m_usd: cfg.ceiling,
        retry_cap: cfg.retryCap,
      });
      setLastSimulation(res);
      await load(profile);
      toast.push(`${SCENARIO_LABELS[cfg.scenario]} injected on ${cfg.target}: ${res.trace.trace_id}`, "pass");
      return res;
    } catch {
      toast.push("Simulation failed: the simulator did not respond. Retry, or reload to fall back to the in-browser engine.", "warn");
      return null;
    } finally {
      simBusyRef.current = false;
      setSimBusy(false);
    }
  }, [simConfig, profile, load, toast]);

  const value: AppState = {
    mode,
    profiles,
    profile,
    profileMeta,
    setProfile,
    tab,
    setTab,
    theme,
    setTheme,
    data: data && data.profile === profile ? data : null,
    loading,
    evals,
    chain,
    refreshProfile,
    refreshChain,
    selectedTraceId,
    setSelectedTraceId,
    lastSimulation,
    setLastSimulation,
    resetDemo,
    resetNonce,
    simConfig,
    setSimConfig,
    simBusy,
    runSimulation,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
