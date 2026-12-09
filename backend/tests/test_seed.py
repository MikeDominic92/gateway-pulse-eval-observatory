"""Seed determinism, exact counts, zero-PII invariants."""
from __future__ import annotations

import hashlib
import json
import re
import subprocess
import sys

from conftest import EXPECTED_COUNTS, REPO_ROOT

from app.db import TABLES, connect
from app.seed import seed_database
from app.services.receipt_ledger import verify_db

EMAIL = re.compile(r"[\w.+-]+@([\w-]+(?:\.[\w-]+)+)")


def _fingerprint(url: str) -> str:
    h = hashlib.sha256()
    with connect(url) as db:
        for t in TABLES:
            rows = db.query(f"SELECT * FROM {t}")
            rows.sort(key=lambda r: json.dumps(r, sort_keys=True, default=str))
            h.update(json.dumps(rows, sort_keys=True, default=str).encode())
    return h.hexdigest()


def test_seed_counts_exact(tmp_path):
    url = f"sqlite:///{tmp_path / 'a.db'}"
    assert seed_database(db_url=url, reset=True) == EXPECTED_COUNTS


def test_two_resets_identical_counts_and_hashes(tmp_path):
    a, b = f"sqlite:///{tmp_path / 'a.db'}", f"sqlite:///{tmp_path / 'b.db'}"
    ca = seed_database(db_url=a, reset=True)
    cb = seed_database(db_url=b, reset=True)
    assert ca == cb == EXPECTED_COUNTS
    assert _fingerprint(a) == _fingerprint(b)
    # Re-seeding the same DB is also idempotent.
    seed_database(db_url=a, reset=True)
    assert _fingerprint(a) == _fingerprint(b)
    with connect(a) as da, connect(b) as dbb:
        va, vb = verify_db(da), verify_db(dbb)
    assert va["verified"] and vb["verified"]
    assert va["head_hash"] == vb["head_hash"]
    assert va["chain_length"] == 6
    assert va["receipts"][0]["prev_receipt_hash"] == "0" * 64


def test_seed_without_reset_is_noop_when_populated(tmp_path):
    url = f"sqlite:///{tmp_path / 'a.db'}"
    seed_database(db_url=url, reset=True)
    fp = _fingerprint(url)
    assert seed_database(db_url=url, reset=False) == EXPECTED_COUNTS
    assert _fingerprint(url) == fp


def test_seed_distribution_and_links(tmp_path):
    url = f"sqlite:///{tmp_path / 'a.db'}"
    seed_database(db_url=url, reset=True)
    with connect(url) as db:
        for code in ("or", "dg", "td"):
            rows = db.query("SELECT provider_id, COUNT(*) AS n FROM request_traces WHERE trace_id LIKE ? "
                            "GROUP BY provider_id", (f"tr-{code}-%",))
            assert {r["provider_id"]: r["n"] for r in rows} == {
                "provider-alpha": 46, "provider-beta": 34, "provider-gamma": 20}
        # Every failover event and cost alert links to an existing faulty trace.
        for tbl in ("failover_events", "cost_guard_alerts"):
            orphans = db.query(f"SELECT x.id FROM {tbl} x LEFT JOIN request_traces t ON t.trace_id = x.trace_id "
                               "WHERE t.trace_id IS NULL OR t.fault_code IS NULL")
            assert orphans == []
        # Frame logs belong to 8 featured streaming traces, 5 frames each.
        per = db.query("SELECT trace_id, COUNT(*) AS n FROM sse_frame_logs GROUP BY trace_id")
        assert len(per) == 8 and all(r["n"] == 5 for r in per)
        anomalies = {r["anomaly"] for r in db.query("SELECT DISTINCT anomaly FROM sse_frame_logs")}
        assert {"premature_eof", "malformed_json", "keepalive_drop"} <= anomalies
        assert db.scalar("SELECT COUNT(*) AS n FROM request_traces WHERE http_status = 429") > 0
        assert db.scalar("SELECT COUNT(*) AS n FROM request_traces WHERE http_status = 504") == 6


def test_zero_pii_rfc2606_only(tmp_path):
    url = f"sqlite:///{tmp_path / 'a.db'}"
    seed_database(db_url=url, reset=True)
    with connect(url) as db:
        blob = json.dumps({t: db.query(f"SELECT * FROM {t}") for t in TABLES}, default=str)
    domains = {m.group(1).lower() for m in EMAIL.finditer(blob)}
    assert domains, "expected at least one synthetic .example identity"
    assert all(d.endswith(".example") or d.endswith(".invalid") for d in domains), domains


def test_cli_entrypoint(tmp_path):
    url = f"sqlite:///{tmp_path / 'cli.db'}"
    out = subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "seed_synthetic.py"), "--reset", "--db-url", url],
                         capture_output=True, text=True, check=True)
    data = json.loads(out.stdout)
    assert data["counts"] == EXPECTED_COUNTS and data["receipt_chain_verified"] is True


def test_scripts_module_exposes_seed_database(tmp_path):
    import importlib.util

    spec = importlib.util.spec_from_file_location("seed_synthetic", REPO_ROOT / "scripts" / "seed_synthetic.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert mod.seed_database(db_url=f"sqlite:///{tmp_path / 'm.db'}", reset=True) == EXPECTED_COUNTS
