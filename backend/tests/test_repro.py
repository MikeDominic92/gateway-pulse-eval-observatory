"""Scrubbed repro export: zero secret leaks, runnable stdlib probe."""
from __future__ import annotations

import urllib.error
import urllib.request

import pytest

from app.services.repro_generator import REDACTED, export_repro, scrub_headers, scrub_value

SECRETS = {
    "Authorization": "Bearer demo-token-1234567890",
    "X-API-Key": "sk-demo-key-abc123",
    "Cookie": "session=demo-cookie-value-42",
    "Set-Cookie": "sid=demo-sid-77; HttpOnly",
    "Proxy-Authorization": "Basic ZGVtbzpwYXNzd29yZA==",
    "X-Debug": "url=https://gateway.example/v1?api_key=demo-qs-key-31&x=1",
}


def test_contract_example(client):
    r = client.post("/api/repro/export", json={
        "trace_id": "tr-or-001", "profile": "openrouter-multi-provider",
        "raw_headers": {"Authorization": "Bearer demo-token-1234567890", "X-API-Key": "sk-demo-key"}})
    assert r.status_code == 200
    body = r.json()
    assert body["trace_id"] == "tr-or-001"
    assert body["scrubbed_headers_count"] == 2 and body["secret_leak_check"] == "PASS"
    assert body["curl_command"].startswith("curl -v")
    assert body["python_script"].startswith("#!/usr/bin/env python3")
    assert body["python_line_count"] == 20
    for blob in (body["curl_command"], body["python_script"]):
        assert "demo-token-1234567890" not in blob and "sk-demo-key" not in blob
        assert REDACTED in blob


def test_all_secret_kinds_scrubbed(client):
    body = client.post("/api/repro/export", json={"trace_id": "tr-dg-010", "raw_headers": SECRETS}).json()
    assert body["secret_leak_check"] == "PASS"
    assert body["scrubbed_headers_count"] == len(SECRETS)
    blob = body["curl_command"] + body["python_script"]
    for v in SECRETS.values():
        assert v not in blob
    for token in ("demo-token-1234567890", "sk-demo", "demo-cookie-value-42", "demo-sid-77", "ZGVtbzpwYXNzd29yZA",
                  "demo-qs-key-31"):
        assert token not in blob


@pytest.mark.parametrize("value", ["Bearer abc.def-ghi", "sk-anything-goes-here", "api_key=hunter2xyz",
                                   "token=abcdef123", "bearer lowercase-token-1"])
def test_scrub_value_patterns(value):
    out = scrub_value(value)
    assert REDACTED in out and value.split()[-1].split("=")[-1] not in out


def test_scrub_headers_case_insensitive():
    clean, count, _ = scrub_headers({"authorization": "Bearer x-demo-1234", "X-Api-Key": "k-demo-5678",
                                     "X-Tenant": "tenant-demo"})
    assert count == 2 and clean["X-Tenant"] == "tenant-demo"
    assert clean["authorization"] == f"Bearer {REDACTED}" and clean["X-Api-Key"] == REDACTED


def test_probe_script_runs_offline(client, monkeypatch, capsys):
    body = client.post("/api/repro/export", json={"trace_id": "tr-or-002"}).json()

    def fake_urlopen(req, timeout=30):
        raise urllib.error.URLError("offline test")

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    exec(compile(body["python_script"], "<probe>", "exec"), {"__name__": "__main__"})
    out = capsys.readouterr().out
    assert "VERDICT:" in out and "provider-alpha" in out


def test_repro_errors(client):
    assert client.post("/api/repro/export", json={"trace_id": "tr-missing"}).status_code == 404
    assert client.post("/api/repro/export", json={"trace_id": "tr-or-001", "profile": "nope"}).status_code == 404
    assert client.post("/api/repro/export", json={"trace_id": "tr-or-001",
                                                  "profile": "deepgram-realtime-voice"}).status_code == 400


def test_export_function_leak_check_detects_failures():
    from app.services.repro_generator import leak_check

    status, leaks = leak_check(["Authorization: Bearer live-token-123"], [])
    assert status == "FAIL" and leaks
    status, _ = leak_check(["curl -H 'X: demo-raw-secret'"], ["demo-raw-secret"])
    assert status == "FAIL"


def test_export_repro_suspect_and_primary():
    trace = {"trace_id": "tr-x", "provider_id": "provider-alpha", "endpoint": "/v1/chat/completions",
             "model_alias": "m", "headers_summary": {}}
    out = export_repro(trace)
    assert out["primary_provider"] == "provider-beta" and out["suspect_provider"] == "provider-alpha"
