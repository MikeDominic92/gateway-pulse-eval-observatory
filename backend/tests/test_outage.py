"""Human approval gate, SHA-256 receipt chain verification, tamper detection."""
from __future__ import annotations

import hashlib
import json

from app.db import connect

APPROVER = "On-Call SRE (sre.lead@observatory.example)"


def _approve(client, outage_id="inc-or-1", **kw):
    payload = {"outage_id": outage_id, "approver_name": APPROVER, "decision": "approved",
               "notes": "Verified provider-alpha headroom and approved enterprise workaround brief."}
    payload.update(kw)
    return client.post("/api/outage/approve", json=payload)


def test_initial_chain_verified(fresh):
    body = fresh.get("/api/receipts/verify").json()
    assert body["verified"] is True and body["chain_length"] == 6 and body["broken_links"] == []
    assert body["genesis_hash"] == "0" * 64
    assert body["receipts"][0]["prev_receipt_hash"] == "0" * 64
    assert body["head_hash"] == body["receipts"][-1]["receipt_hash"]
    for prev, cur in zip(body["receipts"], body["receipts"][1:]):
        assert cur["prev_receipt_hash"] == prev["receipt_hash"]


def test_approval_appends_signed_receipt(fresh):
    head = fresh.get("/api/receipts/verify").json()["head_hash"]
    r = _approve(fresh)
    assert r.status_code == 200
    body = r.json()
    rc, out = body["receipt"], body["outage"]
    assert body["ok"] is True and rc["seq"] == 7 and rc["receipt_id"].startswith("rcpt-")
    assert rc["external_send_blocked"] is True and rc["delivery_mode"] == "local_signed_receipt_only"
    assert rc["prev_receipt_hash"] == head and len(rc["receipt_hash"]) == 64
    assert out["status"] == "approved" and out["approved_by"] == APPROVER
    assert out["receipt_hash"] == rc["receipt_hash"] and out["external_send_blocked"] is True
    # Recompute the hash independently over canonical JSON.
    fields = ["receipt_id", "seq", "outage_id", "approver_name", "decision", "notes", "external_send_blocked",
              "delivery_mode", "prev_receipt_hash", "created_at"]
    canon = json.dumps({k: rc[k] for k in fields}, sort_keys=True, separators=(",", ":"))
    assert hashlib.sha256(canon.encode()).hexdigest() == rc["receipt_hash"]
    v = fresh.get("/api/receipts/verify").json()
    assert v["verified"] is True and v["chain_length"] == 7 and v["head_hash"] == rc["receipt_hash"]
    listed = fresh.get("/api/outages").json()["outages"][0]
    assert listed["status"] == "approved"


def test_rejection_also_recorded(fresh):
    body = _approve(fresh, "inc-td-1", decision="rejected").json()
    assert body["outage"]["status"] == "rejected" and body["receipt"]["decision"] == "rejected"
    assert fresh.get("/api/receipts/verify").json()["verified"] is True


def test_gate_validation(fresh):
    assert _approve(fresh, "inc-nope").status_code == 404
    assert _approve(fresh, decision="auto_send").status_code == 422
    assert _approve(fresh, approver_name="   ").status_code == 422
    assert _approve(fresh, approver_name="Real Person (someone" + "@" + "mail.test.com)").status_code == 422
    assert _approve(fresh, notes="cc ops" + "@" + "corp.com").status_code == 422
    assert fresh.get("/api/receipts/verify").json()["chain_length"] == 6


def test_tampered_row_detected(fresh, db_url):
    _approve(fresh)
    with connect(db_url) as db:
        db.execute("UPDATE audit_receipts SET notes = ? WHERE seq = 3", ("edited after the fact",))
    body = fresh.get("/api/receipts/verify").json()
    assert body["verified"] is False
    assert any(b["seq"] == 3 and b["reason"] == "content_hash_mismatch" for b in body["broken_links"])


def test_broken_link_detected(fresh, db_url):
    with connect(db_url) as db:
        db.execute("UPDATE audit_receipts SET prev_receipt_hash = ? WHERE seq = 4", ("f" * 64,))
    reasons = {b["reason"] for b in fresh.get("/api/receipts/verify").json()["broken_links"]}
    assert "prev_hash_mismatch" in reasons


def test_deleted_receipt_detected(fresh, db_url):
    with connect(db_url) as db:
        db.execute("DELETE FROM audit_receipts WHERE seq = 2")
    body = fresh.get("/api/receipts/verify").json()
    assert body["verified"] is False and body["chain_length"] == 5


def test_external_send_guard_tamper_detected(fresh, db_url):
    with connect(db_url) as db:
        db.execute("UPDATE audit_receipts SET delivery_mode = 'email_blast' WHERE seq = 1")
    reasons = {b["reason"] for b in fresh.get("/api/receipts/verify").json()["broken_links"]}
    assert "external_send_guard_violated" in reasons
