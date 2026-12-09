// API client. In browser-standalone builds (VITE_APP_MODE=browser or VITE_STANDALONE=1)
// it returns the in-browser engine immediately and never issues a single /api/* request.
// In local dev it probes the FastAPI backend once and falls back to the engine.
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

export const BROWSER_MODE = import.meta.env.VITE_APP_MODE === "browser" || import.meta.env.VITE_STANDALONE === "1";

let mode: RuntimeMode = BROWSER_MODE ? "mock" : "probing";
let probe: Promise<RuntimeMode> | null = BROWSER_MODE ? Promise.resolve("mock") : null;

export function getMode(): RuntimeMode {
  return mode;
}

async function liveFetch<T>(method: string, path: string, body?: unknown, timeoutMs = 6000): Promise<T> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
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

export function detectMode(): Promise<RuntimeMode> {
  if (probe) return probe;
  probe = (async () => {
    if (new URLSearchParams(window.location.search).get("api") === "mock") {
      mode = "mock";
      return mode;
    }
    try {
      const h = await liveFetch<HealthResponse>("GET", "/api/health", undefined, 2500);
      mode = h && h.app === "GatewayPulse" && h.status === "ok" ? "live" : "mock";
    } catch {
      mode = "mock";
    }
    return mode;
  })();
  return probe;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (BROWSER_MODE) return (await mockRequest(method, path, body)) as T;
  if ((await detectMode()) === "live") {
    try {
      return await liveFetch<T>(method, path, body);
    } catch {
      mode = "mock";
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
  isolateRaw: (body: Record<string, unknown>) => call<IsolationVerdict>("POST", "/api/traces/isolate", body),
  repro: (req: ReproRequest) => call<ReproResponse>("POST", "/api/repro/export", req),
  calibration: (p: ProfileId) => call<CalibrationResponse>("GET", `/api/calibration?${q(p)}`),
  outages: (p: ProfileId) => call<OutagesResponse>("GET", `/api/outages?${q(p)}`),
  approve: (req: ApproveRequest) => call<ApproveResponse>("POST", "/api/outage/approve", req),
  verify: () => call<VerifyResponse>("GET", "/api/receipts/verify"),
  evals: () => call<EvalsResponse>("GET", "/api/evals/latest"),
};
