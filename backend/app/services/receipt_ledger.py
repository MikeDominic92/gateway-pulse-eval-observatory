"""Tamper-evident SHA-256 hash-chained audit receipts.

receipt_hash = sha256(canonical_json(body)) where body contains every receipt
field (including ``prev_receipt_hash``) except ``receipt_hash`` itself, and
canonical_json = json.dumps(body, sort_keys=True, separators=(",", ":")).
The first receipt links to the 64-zero genesis hash.
"""
from __future__ import annotations

import hashlib
import json
from typing import Any

from ..db import Database
from ..profiles import GENESIS_HASH

DELIVERY_MODE = "local_signed_receipt_only"
HASHED_FIELDS = [
    "receipt_id", "seq", "outage_id", "approver_name", "decision", "notes",
    "external_send_blocked", "delivery_mode", "prev_receipt_hash", "created_at",
]


def canonical_json(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def compute_receipt_hash(receipt: dict[str, Any]) -> str:
    body = {k: receipt[k] for k in HASHED_FIELDS}
    body["external_send_blocked"] = bool(body["external_send_blocked"])
    body["seq"] = int(body["seq"])
    return hashlib.sha256(canonical_json(body).encode("utf-8")).hexdigest()


def _row_to_receipt(row: dict[str, Any]) -> dict[str, Any]:
    out = dict(row)
    out["seq"] = int(out["seq"])
    out["external_send_blocked"] = bool(out["external_send_blocked"])
    return out


def list_receipts(db: Database) -> list[dict[str, Any]]:
    rows = db.query("SELECT * FROM audit_receipts ORDER BY seq ASC")
    return [_row_to_receipt(r) for r in rows]


def head(db: Database) -> tuple[int, str]:
    row = db.query_one("SELECT seq, receipt_hash FROM audit_receipts ORDER BY seq DESC LIMIT 1")
    if not row:
        return 0, GENESIS_HASH
    return int(row["seq"]), row["receipt_hash"]


def append_receipt(
    db: Database,
    *,
    outage_id: str,
    approver_name: str,
    decision: str,
    notes: str,
    created_at: str,
) -> dict[str, Any]:
    seq, prev_hash = head(db)
    seq += 1
    receipt = {
        "receipt_id": f"rcpt-{seq:04d}",
        "seq": seq,
        "outage_id": outage_id,
        "approver_name": approver_name,
        "decision": decision,
        "notes": notes,
        "external_send_blocked": True,
        "delivery_mode": DELIVERY_MODE,
        "prev_receipt_hash": prev_hash,
        "created_at": created_at,
    }
    receipt["receipt_hash"] = compute_receipt_hash(receipt)
    db.execute(
        "INSERT INTO audit_receipts (receipt_id, seq, outage_id, approver_name, decision, notes, "
        "external_send_blocked, delivery_mode, prev_receipt_hash, receipt_hash, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (receipt["receipt_id"], seq, outage_id, approver_name, decision, notes, 1, DELIVERY_MODE,
         prev_hash, receipt["receipt_hash"], created_at),
    )
    return receipt


def verify_chain(receipts: list[dict[str, Any]]) -> dict[str, Any]:
    """Recompute every hash and link; report any tampered row or broken link."""
    broken: list[dict[str, Any]] = []
    prev = GENESIS_HASH
    for idx, r in enumerate(receipts):
        expected_seq = idx + 1
        if int(r["seq"]) != expected_seq:
            broken.append({"seq": r["seq"], "receipt_id": r["receipt_id"], "reason": "sequence_gap",
                           "expected": expected_seq, "actual": r["seq"]})
        if r["prev_receipt_hash"] != prev:
            broken.append({"seq": r["seq"], "receipt_id": r["receipt_id"], "reason": "prev_hash_mismatch",
                           "expected": prev, "actual": r["prev_receipt_hash"]})
        recomputed = compute_receipt_hash(r)
        if recomputed != r["receipt_hash"]:
            broken.append({"seq": r["seq"], "receipt_id": r["receipt_id"], "reason": "content_hash_mismatch",
                           "expected": recomputed, "actual": r["receipt_hash"]})
        if not r.get("external_send_blocked", False) or r.get("delivery_mode") != DELIVERY_MODE:
            broken.append({"seq": r["seq"], "receipt_id": r["receipt_id"], "reason": "external_send_guard_violated",
                           "expected": DELIVERY_MODE, "actual": r.get("delivery_mode")})
        prev = r["receipt_hash"]
    return {
        "verified": not broken,
        "chain_length": len(receipts),
        "genesis_hash": GENESIS_HASH,
        "head_hash": receipts[-1]["receipt_hash"] if receipts else GENESIS_HASH,
        "broken_links": broken,
        "receipts": receipts,
    }


def verify_db(db: Database) -> dict[str, Any]:
    return verify_chain(list_receipts(db))
