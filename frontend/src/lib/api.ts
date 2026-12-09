// Live-first API client with transparent fallback to the deterministic in-browser mock.
// Never logs to the console: every network / parse failure is caught and the app
// switches to Standalone Preview mode.
import type {
  ApproveRequest,
  ApproveResponse,
  CalibrationResponse,
  EvalsResponse,
  HealthResponse,
  IsolationVerdict,
  MatrixResponse,
  OutagesResponse,
  ProfileId,
  ProfilesResponse,
  ReproRequest,
  ReproResponse,
  ResetResponse,
  RuntimeMode,
  SimulateRequest,
  SimulateResponse,
  TracesResponse,
  VerifyResponse,
} from "./types";
import { mockRequest } from "./mockApi";

type Listener = (mode: RuntimeMode) => void;

let mode: RuntimeMode = "probing";
let probe: Promise<RuntimeMode> | null = null;
const listeners = new Set<Listener>();

function setMode(next: RuntimeMode) {
  if (mode === next) return;
  mode = next;
  for (const l of listeners) l(next);
}

export function getMode(): RuntimeMode {
  return mode;
}

export function onModeChange(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

function forcedMock(): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get("api");
    if (q === "mock") return true;
  } catch {
    /* non-browser */
  }
  return import.meta.env.VITE_STANDALONE === "1";
}

async function liveFetch<T>(method: string, path: string, body?: unknown, timeoutMs = 6000): Promise<T> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // Default Accept (*/*) on purpose: static hosts answer unknown paths with the SPA
    // shell (HTTP 200 text/html) instead of a 404, keeping the console clean.
    const res = await fetch(path, {
      method,
      signal: ctrl.signal,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !type.includes("application/json")) throw new Error(`non-json ${res.status}`);
    return (await res.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

/** Detect whether a live GatewayPulse backend is reachable (once per page load). */
export function detectMode(): Promise<RuntimeMode> {
  if (probe) return probe;
  probe = (async () => {
    if (forcedMock()) {
      setMode("mock");
      return "mock" as const;
    }
    try {
      const h = await liveFetch<HealthResponse>("GET", "/api/health", undefined, 2500);
      if (h && h.app === "GatewayPulse" && h.status === "ok") {
        setMode("live");
        return "live" as const;
      }
    } catch {
      /* fall through to mock */
    }
    setMode("mock");
    return "mock" as const;
  })();
  return probe;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const m = await detectMode();
  if (m === "live") {
    try {
      return await liveFetch<T>(method, path, body);
    } catch {
      // Backend went away mid-session: continue seamlessly on the mock engine.
      setMode("mock");
    }
  }
  return (await mockRequest(method, path, body)) as T;
}

const q = (profile: ProfileId) => `profile=${encodeURIComponent(profile)}`;

export const api = {
  health: () => call<HealthResponse>("GET", "/api/health"),
  profiles: () => call<ProfilesResponse>("GET", "/api/profiles"),
  reset: () => call<ResetResponse>("POST", "/api/demo/reset", {}),
  matrix: (p: ProfileId) => call<MatrixResponse>("GET", `/api/providers/matrix?${q(p)}`),
  simulate: (req: SimulateRequest) => call<SimulateResponse>("POST", "/api/gateway/simulate", req),
  traces: (p: ProfileId, limit = 50) => call<TracesResponse>("GET", `/api/traces?${q(p)}&limit=${limit}`),
  isolate: (traceId: string) => call<IsolationVerdict>("POST", "/api/traces/isolate", { trace_id: traceId }),
  repro: (req: ReproRequest) => call<ReproResponse>("POST", "/api/repro/export", req),
  calibration: (p: ProfileId) => call<CalibrationResponse>("GET", `/api/calibration?${q(p)}`),
  outages: (p: ProfileId) => call<OutagesResponse>("GET", `/api/outages?${q(p)}`),
  approve: (req: ApproveRequest) => call<ApproveResponse>("POST", "/api/outage/approve", req),
  verify: () => call<VerifyResponse>("GET", "/api/receipts/verify"),
  evals: () => call<EvalsResponse>("GET", "/api/evals/latest"),
};
