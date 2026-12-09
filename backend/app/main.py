"""GatewayPulse FastAPI application (zero login, zero keys, deterministic mock mode)."""
from __future__ import annotations

import importlib.util
import json
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

from fastapi import Body, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from . import db as dbm
from .profiles import REPO_ROOT, SEED, SCENARIOS, default_profile_id, get_profile, load_all, public_profile
from .seed import seed_database
from .services import gateway_router, outage_brief, receipt_ledger, repro_generator, sse_debugger
from .services.eval_calibrator import calibration_report
from .synth import now_iso


@asynccontextmanager
async def lifespan(_: FastAPI):
    os.environ.setdefault("APP_LLM_MODE", "mock")
    dbm.init_db()
    yield


app = FastAPI(
    title="GatewayPulse API",
    version="1.0.0",
    description="Multi-provider LLM telemetry, SSE failover, eval calibration and cost-guard observatory.",
    lifespan=lifespan,
)

_origins = [o.strip() for o in os.environ.get("APP_CORS_ORIGINS", "*").split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


# ----------------------------------------------------------------------------- helpers
def _profile(profile_id: Optional[str]) -> dict[str, Any]:
    pid = profile_id or default_profile_id()
    prof = get_profile(pid)
    if prof is None:
        raise HTTPException(status_code=404, detail=f"Unknown profile '{pid}'.")
    return prof


def _evals_dir() -> Path:
    env = os.environ.get("GATEWAYPULSE_EVALS_DIR")
    return Path(env) if env else REPO_ROOT / "evals"


# ----------------------------------------------------------------------------- models
class SimulateRequest(BaseModel):
    profile: Optional[str] = None
    scenario: str
    target_provider: Optional[str] = "provider-beta"
    enforce_cost_guard: bool = True
    max_cost_per_1m_usd: Optional[float] = Field(default=None, gt=0, le=10000)
    retry_cap: Optional[int] = Field(default=None, ge=1, le=4)


class IsolateRequest(BaseModel):
    model_config = ConfigDict(extra="allow")
    trace_id: Optional[str] = None
    profile: Optional[str] = None
    http_status: Optional[int] = Field(default=None, ge=100, le=599)
    headers: Optional[dict[str, Any]] = None
    sse_frames: Optional[list[dict[str, Any]]] = None
    client_payload_valid: Optional[bool] = None
    gateway_overhead_ms: Optional[float] = Field(default=None, ge=0)
    upstream_latency_ms: Optional[float] = Field(default=None, ge=0)
    provider_id: Optional[str] = None
    comparison_provider_status: Optional[int] = Field(default=None, ge=100, le=599)


class ReproRequest(BaseModel):
    trace_id: str = Field(min_length=1, max_length=80)
    profile: Optional[str] = None
    raw_headers: Optional[dict[str, str]] = None


class ApproveRequest(BaseModel):
    outage_id: str = Field(min_length=1, max_length=80)
    approver_name: str = Field(min_length=1, max_length=160)
    decision: str = "approved"
    notes: str = Field(default="", max_length=2000)


# ----------------------------------------------------------------------------- endpoints
@app.get("/api/health")
def health() -> dict[str, Any]:
    with dbm.connect() as db:
        counts = dbm.table_counts(db)
        dialect = db.dialect
    return {
        "status": "ok",
        "app": "GatewayPulse",
        "llm_mode": os.environ.get("APP_LLM_MODE", "mock"),
        "db_dialect": dialect,
        "seed": SEED,
        "default_profile": default_profile_id(),
        "provider_simulator": "active",
        "counts": counts,
    }


@app.get("/api/profiles")
def profiles() -> dict[str, Any]:
    _, profs = load_all()
    return {"default_profile": default_profile_id(), "profiles": [public_profile(p) for p in profs.values()]}


@app.post("/api/demo/reset")
def demo_reset() -> dict[str, Any]:
    counts = seed_database(reset=True)
    return {"ok": True, "seed": SEED, "counts": counts, "reset_at": now_iso()}


@app.get("/api/providers/matrix")
def providers_matrix(profile: Optional[str] = Query(default=None)) -> dict[str, Any]:
    prof = _profile(profile)
    with dbm.connect() as db:
        return gateway_router.provider_matrix(db, prof)


@app.post("/api/gateway/simulate")
def gateway_simulate(req: SimulateRequest) -> dict[str, Any]:
    prof = _profile(req.profile)
    if req.scenario not in SCENARIOS:
        raise HTTPException(status_code=422, detail=f"Unsupported scenario '{req.scenario}'. Supported: {SCENARIOS}")
    try:
        with dbm.connect() as db:
            return gateway_router.simulate(
                db, prof, scenario=req.scenario, target_provider=req.target_provider,
                enforce_cost_guard=req.enforce_cost_guard, max_cost_per_1m_usd=req.max_cost_per_1m_usd,
                retry_cap=req.retry_cap)
    except gateway_router.SimulationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc


@app.get("/api/traces")
def traces(profile: Optional[str] = Query(default=None), limit: int = Query(default=50, ge=1, le=500),
           offset: int = Query(default=0, ge=0)) -> dict[str, Any]:
    prof = _profile(profile)
    with dbm.connect() as db:
        return gateway_router.list_traces(db, prof["id"], limit=limit, offset=offset)


@app.get("/api/traces/{trace_id}")
def trace_detail(trace_id: str) -> dict[str, Any]:
    with dbm.connect() as db:
        t = gateway_router.get_trace(db, trace_id)
    if t is None:
        raise HTTPException(status_code=404, detail=f"Trace '{trace_id}' not found.")
    return t


@app.post("/api/traces/isolate")
def traces_isolate(req: IsolateRequest) -> dict[str, Any]:
    if req.trace_id:
        with dbm.connect() as db:
            t = gateway_router.get_trace(db, req.trace_id)
            if t is None:
                raise HTTPException(status_code=404, detail=f"Trace '{req.trace_id}' not found.")
            prof = _profile(t["profile"])
            return gateway_router.isolate_trace(db, prof, t)
    if req.http_status is None:
        raise HTTPException(status_code=422, detail="Provide either trace_id or a raw diagnostic payload with http_status.")
    diag = req.model_dump()
    if req.profile:
        prof = _profile(req.profile)
        diag.setdefault("sla_ttft_ms", prof["sla_ttft_ms"])
        diag.setdefault("latency_slo_ms", prof["slos"]["p95_ms"])
        if diag.get("sla_ttft_ms") is None:
            diag["sla_ttft_ms"] = prof["sla_ttft_ms"]
        if diag.get("latency_slo_ms") is None:
            diag["latency_slo_ms"] = prof["slos"]["p95_ms"]
    try:
        return sse_debugger.isolate(diag)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=f"Invalid diagnostic payload: {exc}") from exc


@app.post("/api/repro/export")
def repro_export(req: ReproRequest) -> dict[str, Any]:
    if req.profile:
        _profile(req.profile)
    with dbm.connect() as db:
        t = gateway_router.get_trace(db, req.trace_id)
    if t is None:
        raise HTTPException(status_code=404, detail=f"Trace '{req.trace_id}' not found.")
    if req.profile and t["profile"] != req.profile:
        raise HTTPException(status_code=400, detail=f"Trace '{req.trace_id}' does not belong to profile '{req.profile}'.")
    return repro_generator.export_repro(t, req.raw_headers)


@app.get("/api/calibration")
def calibration(profile: Optional[str] = Query(default=None)) -> dict[str, Any]:
    prof = _profile(profile)
    with dbm.connect() as db:
        eps = db.query("SELECT * FROM eval_episodes WHERE profile = ? ORDER BY episode_index", (prof["id"],))
    if not eps:
        raise HTTPException(status_code=404, detail="No eval episodes for profile.")
    return calibration_report(prof, eps)


@app.get("/api/outages")
def outages(profile: Optional[str] = Query(default=None)) -> dict[str, Any]:
    prof = _profile(profile)
    with dbm.connect() as db:
        return {"profile": prof["id"], "outages": outage_brief.list_outages(db, prof["id"])}


@app.post("/api/outage/approve")
def outage_approve(req: ApproveRequest) -> dict[str, Any]:
    try:
        with dbm.connect() as db:
            return outage_brief.approve(db, outage_id=req.outage_id, approver_name=req.approver_name,
                                        decision=req.decision, notes=req.notes, now=now_iso())
    except outage_brief.GateError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc


@app.get("/api/receipts/verify")
def receipts_verify() -> dict[str, Any]:
    with dbm.connect() as db:
        return receipt_ledger.verify_db(db)


def _run_eval_module():
    path = _evals_dir() / "run_eval.py"
    if not path.is_file():
        return None
    spec = importlib.util.spec_from_file_location("gatewaypulse_run_eval", path)
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(mod)
    return mod


@app.get("/api/evals/latest")
def evals_latest() -> dict[str, Any]:
    latest = _evals_dir() / "results" / "latest.json"
    if latest.is_file():
        return json.loads(latest.read_text(encoding="utf-8"))
    mod = _run_eval_module()
    if mod is None:
        raise HTTPException(status_code=404, detail="No eval results found; run evals/run_eval.py.")
    return mod.run_suite()


# ----------------------------------------------------------------------------- SPA
def _dist_dir() -> Path:
    env = os.environ.get("GATEWAYPULSE_FRONTEND_DIST")
    return Path(env) if env else REPO_ROOT / "frontend" / "dist"


@app.get("/api/{rest:path}", include_in_schema=False)
def api_not_found(rest: str) -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": f"Unknown API route '/api/{rest}'."})


@app.get("/{full_path:path}", include_in_schema=False)
def spa(full_path: str):
    dist = _dist_dir().resolve()
    index = dist / "index.html"
    if not index.is_file():
        if full_path in ("", "index.html"):
            return JSONResponse({"app": "GatewayPulse", "status": "ok", "frontend": "not_built",
                                 "hint": "Build the UI with: cd frontend && npm install && npm run build",
                                 "api": "/api/health", "docs": "/docs"})
        return JSONResponse(status_code=404, content={"detail": "Frontend not built."})
    if full_path:
        candidate = (dist / full_path).resolve()
        if candidate.is_file() and dist in candidate.parents:
            return FileResponse(candidate)
    return FileResponse(index)
