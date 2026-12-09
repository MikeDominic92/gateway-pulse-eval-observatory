"""Shared fixtures: isolated temp SQLite DB, FastAPI TestClient."""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND.parent
sys.path.insert(0, str(BACKEND))

_TMP = tempfile.mkdtemp(prefix="gp-test-")
TEST_DB_URL = f"sqlite:///{Path(_TMP) / 'test.db'}"
os.environ["DATABASE_URL"] = TEST_DB_URL
os.environ["APP_LLM_MODE"] = "mock"
os.environ.pop("APP_DEFAULT_PROFILE", None)

PROFILES = ["openrouter-multi-provider", "deepgram-realtime-voice", "talkdesk-agent-eval-gate"]
EXPECTED_COUNTS = {
    "provider_endpoints": 9, "routing_policies": 9, "request_traces": 300, "sse_frame_logs": 40,
    "failover_events": 24, "eval_episodes": 120, "cost_guard_alerts": 9, "incident_updates": 6,
}


@pytest.fixture(scope="session")
def client():
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        yield c


@pytest.fixture()
def fresh(client):
    """Reset the demo DB to the deterministic seed before the test."""
    r = client.post("/api/demo/reset")
    assert r.status_code == 200
    return client


@pytest.fixture()
def db_url():
    return TEST_DB_URL
