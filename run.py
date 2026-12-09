#!/usr/bin/env python3
"""GatewayPulse one-command launcher.

    python run.py

Boots the FastAPI API plus the built frontend (frontend/dist, when present) on
http://127.0.0.1:8000 in deterministic mock mode. Zero login, zero API keys.
SQLite is auto-created and auto-seeded (seed=20261207) on first start.
Honors APP_HOST, APP_PORT, DATABASE_URL, APP_LLM_MODE and APP_DEFAULT_PROFILE.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "backend"))


def main() -> None:
    os.environ.setdefault("APP_LLM_MODE", "mock")
    os.environ.setdefault("DATABASE_URL", "sqlite:///./gatewaypulse_demo.db")
    host = os.environ.get("APP_HOST", "127.0.0.1")
    port = int(os.environ.get("APP_PORT", "8000"))

    from app.db import init_db

    counts = init_db()
    print(f"GatewayPulse: database ready ({counts.get('request_traces', 0)} traces, seed=20261207)")
    print(f"GatewayPulse: serving on http://{host}:{port}  (API: /api/health, docs: /docs)")

    import uvicorn

    uvicorn.run("app.main:app", host=host, port=port, log_level=os.environ.get("APP_LOG_LEVEL", "info"))


if __name__ == "__main__":
    main()
