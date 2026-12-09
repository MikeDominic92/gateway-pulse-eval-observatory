"""Enterprise outage brief drafting behind a mandatory human approval gate.

No code path in this module (or anywhere in GatewayPulse) sends anything
externally: every decision is recorded only as a locally signed, hash-chained
receipt (``delivery_mode = local_signed_receipt_only``).
"""
from __future__ import annotations

import json
import re
from typing import Any

from ..db import Database
from . import receipt_ledger

ALLOWED_DECISIONS = {"approved", "rejected"}
EMAIL_RE = re.compile(r"[\w.+-]+@([\w-]+(?:\.[\w-]+)+)")


class GateError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def draft_brief(profile: dict[str, Any], outage: dict[str, Any]) -> str:
    steps = " ".join(f"{i}) {s}" for i, s in enumerate(outage["workaround_steps"], start=1))
    return (
        f"[DRAFT - REQUIRES HUMAN APPROVAL] {outage['title']}. "
        f"Status: investigating ({outage['severity'].upper()}) on the {profile['name']} lane. "
        f"Customer impact: {outage['customer_impact']} "
        f"Immediate workaround: shift affected traffic from {outage['affected_provider']} to "
        f"{outage['workaround_provider']} under existing routing policy. Steps: {steps} "
        "Next update in 30 minutes. Nothing has been sent externally; this brief stays local "
        "until an on-call approver signs it and a SHA-256 receipt is recorded."
    )


def _row_to_outage(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "profile": row["profile"],
        "title": row["title"],
        "severity": row["severity"],
        "status": row["status"],
        "affected_provider": row["affected_provider"],
        "workaround_provider": row["workaround_provider"],
        "customer_impact": row["customer_impact"],
        "draft_brief": row["draft_brief"],
        "workaround_steps": json.loads(row["workaround_steps_json"]),
        "approved_by": row["approved_by"],
        "approved_at": row["approved_at"],
        "decision_notes": row["decision_notes"],
        "receipt_hash": row["receipt_hash"],
        "prev_receipt_hash": row["prev_receipt_hash"],
        "external_send_blocked": bool(row["external_send_blocked"]),
        "delivery_mode": receipt_ledger.DELIVERY_MODE,
        "created_at": row["created_at"],
    }


def list_outages(db: Database, profile_id: str) -> list[dict[str, Any]]:
    rows = db.query("SELECT * FROM incident_updates WHERE profile = ? ORDER BY sort_order ASC", (profile_id,))
    return [_row_to_outage(r) for r in rows]


def get_outage(db: Database, outage_id: str) -> dict[str, Any] | None:
    row = db.query_one("SELECT * FROM incident_updates WHERE id = ?", (outage_id,))
    return _row_to_outage(row) if row else None


def approve(db: Database, *, outage_id: str, approver_name: str, decision: str, notes: str,
            now: str) -> dict[str, Any]:
    """Human sign-off gate. Records a receipt; external sends remain blocked."""
    approver_name = (approver_name or "").strip()
    decision = (decision or "").strip().lower()
    notes = (notes or "").strip()
    if not approver_name:
        raise GateError(422, "approver_name is required: a named human must sign every outage decision.")
    if len(approver_name) > 160 or len(notes) > 2000:
        raise GateError(422, "approver_name or notes exceeds maximum length.")
    for m in EMAIL_RE.finditer(approver_name + " " + notes):
        domain = m.group(1).lower()
        if not (domain.endswith(".example") or domain.endswith(".invalid")):
            raise GateError(422, "Only RFC 2606 .example/.invalid identities are accepted (zero-PII invariant).")
    if decision not in ALLOWED_DECISIONS:
        raise GateError(422, "decision must be 'approved' or 'rejected'.")
    outage = get_outage(db, outage_id)
    if outage is None:
        raise GateError(404, f"Outage '{outage_id}' not found.")

    receipt = receipt_ledger.append_receipt(
        db, outage_id=outage_id, approver_name=approver_name, decision=decision,
        notes=notes or f"Outage brief {decision} by human approver.", created_at=now,
    )
    status = "approved" if decision == "approved" else "rejected"
    db.execute(
        "UPDATE incident_updates SET status = ?, approved_by = ?, approved_at = ?, decision_notes = ?, "
        "receipt_hash = ?, prev_receipt_hash = ?, external_send_blocked = 1 WHERE id = ?",
        (status, approver_name, now, receipt["notes"], receipt["receipt_hash"], receipt["prev_receipt_hash"],
         outage_id),
    )
    return {"ok": True, "outage": get_outage(db, outage_id), "receipt": receipt}
