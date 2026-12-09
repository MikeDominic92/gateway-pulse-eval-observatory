"""Dual-dialect (SQLite default / PostgreSQL 16) connection manager and schema.

`DATABASE_URL` selects the backend:
  * ``sqlite:///./gatewaypulse_demo.db`` (default, stdlib ``sqlite3``)
  * ``postgresql://user:pass@host:5432/db`` (optional ``psycopg`` v3)

All SQL in this project is written with ``?`` placeholders and portable types;
the PostgreSQL adapter rewrites placeholders to ``%s``.
"""
from __future__ import annotations

import os
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

DEFAULT_DATABASE_URL = "sqlite:///./gatewaypulse_demo.db"

TABLES = [
    "provider_endpoints",
    "routing_policies",
    "request_traces",
    "sse_frame_logs",
    "failover_events",
    "eval_episodes",
    "cost_guard_alerts",
    "incident_updates",
    "audit_receipts",
]

COUNTED_TABLES = TABLES[:-1]

# "DOUBLE PRECISION" maps to REAL affinity in SQLite and float8 in PostgreSQL.
SCHEMA = [
    """CREATE TABLE IF NOT EXISTS provider_endpoints (
        id TEXT PRIMARY KEY,
        profile TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL,
        region TEXT NOT NULL,
        base_url TEXT NOT NULL,
        model_alias TEXT NOT NULL,
        cost_per_1m_usd DOUBLE PRECISION NOT NULL,
        baseline_p50_ms DOUBLE PRECISION NOT NULL,
        baseline_ttft_ms DOUBLE PRECISION NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS routing_policies (
        id TEXT PRIMARY KEY,
        profile TEXT NOT NULL,
        name TEXT NOT NULL,
        primary_provider TEXT NOT NULL,
        fallback_provider TEXT NOT NULL,
        low_cost_provider TEXT NOT NULL,
        max_cost_per_1m_usd DOUBLE PRECISION NOT NULL,
        retry_cap INTEGER NOT NULL,
        breaker_threshold_429 DOUBLE PRECISION NOT NULL,
        active INTEGER NOT NULL,
        sort_order INTEGER NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS request_traces (
        trace_id TEXT PRIMARY KEY,
        profile TEXT NOT NULL,
        seq_no INTEGER NOT NULL,
        provider_id TEXT NOT NULL,
        fallback_provider_id TEXT,
        endpoint TEXT NOT NULL,
        model_alias TEXT NOT NULL,
        http_status INTEGER NOT NULL,
        ttft_ms DOUBLE PRECISION,
        total_latency_ms DOUBLE PRECISION NOT NULL,
        gateway_overhead_ms DOUBLE PRECISION NOT NULL,
        upstream_latency_ms DOUBLE PRECISION NOT NULL,
        prompt_tokens INTEGER NOT NULL,
        completion_tokens INTEGER NOT NULL,
        cost_usd DOUBLE PRECISION NOT NULL,
        observed_cost_per_1m DOUBLE PRECISION NOT NULL,
        retry_count INTEGER NOT NULL,
        failover_triggered INTEGER NOT NULL,
        fault_layer TEXT,
        fault_code TEXT,
        headers_json TEXT NOT NULL,
        client_payload_valid INTEGER NOT NULL,
        schema_adherence INTEGER NOT NULL,
        comparison_provider_status INTEGER,
        is_simulated INTEGER NOT NULL,
        created_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS sse_frame_logs (
        id TEXT PRIMARY KEY,
        trace_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        offset_ms DOUBLE PRECISION NOT NULL,
        inter_token_ms DOUBLE PRECISION NOT NULL,
        event_type TEXT NOT NULL,
        status TEXT NOT NULL,
        payload_excerpt TEXT NOT NULL,
        anomaly TEXT
    )""",
    """CREATE TABLE IF NOT EXISTS failover_events (
        id TEXT PRIMARY KEY,
        profile TEXT NOT NULL,
        trace_id TEXT NOT NULL,
        from_provider TEXT NOT NULL,
        to_provider TEXT NOT NULL,
        trigger_reason TEXT NOT NULL,
        recovery_ms DOUBLE PRECISION NOT NULL,
        policy_compliant INTEGER NOT NULL,
        created_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS eval_episodes (
        id TEXT PRIMARY KEY,
        profile TEXT NOT NULL,
        episode_index INTEGER NOT NULL,
        task_label TEXT NOT NULL,
        predicted_prob DOUBLE PRECISION NOT NULL,
        outcome INTEGER NOT NULL,
        latency_ms DOUBLE PRECISION NOT NULL,
        schema_valid INTEGER NOT NULL,
        created_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS cost_guard_alerts (
        id TEXT PRIMARY KEY,
        profile TEXT NOT NULL,
        trace_id TEXT,
        severity TEXT NOT NULL,
        rule_name TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        observed_cost_per_1m DOUBLE PRECISION NOT NULL,
        ceiling_cost_per_1m DOUBLE PRECISION NOT NULL,
        action_taken TEXT NOT NULL,
        created_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS incident_updates (
        id TEXT PRIMARY KEY,
        profile TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        title TEXT NOT NULL,
        severity TEXT NOT NULL,
        status TEXT NOT NULL,
        affected_provider TEXT NOT NULL,
        workaround_provider TEXT NOT NULL,
        customer_impact TEXT NOT NULL,
        draft_brief TEXT NOT NULL,
        workaround_steps_json TEXT NOT NULL,
        approved_by TEXT,
        approved_at TEXT,
        decision_notes TEXT,
        receipt_hash TEXT,
        prev_receipt_hash TEXT,
        external_send_blocked INTEGER NOT NULL,
        created_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS audit_receipts (
        receipt_id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL UNIQUE,
        outage_id TEXT NOT NULL,
        approver_name TEXT NOT NULL,
        decision TEXT NOT NULL,
        notes TEXT NOT NULL,
        external_send_blocked INTEGER NOT NULL,
        delivery_mode TEXT NOT NULL,
        prev_receipt_hash TEXT NOT NULL,
        receipt_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
    )""",
]

_init_lock = threading.RLock()


def get_database_url(db_url: str | None = None) -> str:
    return db_url or os.environ.get("DATABASE_URL") or DEFAULT_DATABASE_URL


def dialect_of(db_url: str | None = None) -> str:
    url = get_database_url(db_url)
    if url.startswith("sqlite:"):
        return "sqlite"
    if url.startswith(("postgresql:", "postgres:", "postgresql+psycopg:")):
        return "postgresql"
    raise ValueError("Unsupported DATABASE_URL scheme (expected sqlite: or postgresql:)")


def _sqlite_path(url: str) -> str:
    # sqlite:///relative.db -> relative.db ; sqlite:////abs/path.db -> /abs/path.db
    path = url[len("sqlite:"):]
    if path.startswith("///"):
        path = path[3:]
    elif path.startswith("//"):
        path = path[2:]
    if path in ("", ":memory:"):
        return ":memory:"
    parent = Path(path).expanduser().parent
    if str(parent) not in ("", "."):
        parent.mkdir(parents=True, exist_ok=True)
    return path


class Database:
    """Tiny portable wrapper returning rows as dicts."""

    def __init__(self, db_url: str | None = None):
        self.url = get_database_url(db_url)
        self.dialect = dialect_of(self.url)
        if self.dialect == "sqlite":
            self._conn = sqlite3.connect(_sqlite_path(self.url), timeout=30, check_same_thread=False)
            self._conn.row_factory = sqlite3.Row
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA busy_timeout=30000")
        else:  # pragma: no cover - exercised only with a live PostgreSQL 16
            import psycopg  # type: ignore
            from psycopg.rows import dict_row  # type: ignore

            url = self.url.replace("postgresql+psycopg:", "postgresql:")
            self._conn = psycopg.connect(url, row_factory=dict_row)

    def _sql(self, sql: str) -> str:
        return sql.replace("?", "%s") if self.dialect == "postgresql" else sql

    def execute(self, sql: str, params: tuple | list = ()) -> None:
        cur = self._conn.cursor()
        cur.execute(self._sql(sql), tuple(params))
        cur.close()

    def executemany(self, sql: str, rows: list[tuple]) -> None:
        if not rows:
            return
        cur = self._conn.cursor()
        cur.executemany(self._sql(sql), rows)
        cur.close()

    def query(self, sql: str, params: tuple | list = ()) -> list[dict[str, Any]]:
        cur = self._conn.cursor()
        cur.execute(self._sql(sql), tuple(params))
        rows = cur.fetchall()
        cur.close()
        return [dict(r) for r in rows]

    def query_one(self, sql: str, params: tuple | list = ()) -> dict[str, Any] | None:
        rows = self.query(sql, params)
        return rows[0] if rows else None

    def scalar(self, sql: str, params: tuple | list = ()) -> Any:
        row = self.query_one(sql, params)
        return None if row is None else next(iter(row.values()))

    def commit(self) -> None:
        self._conn.commit()

    def rollback(self) -> None:
        self._conn.rollback()

    def close(self) -> None:
        self._conn.close()


@contextmanager
def connect(db_url: str | None = None) -> Iterator[Database]:
    db = Database(db_url)
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def create_schema(db: Database) -> None:
    for ddl in SCHEMA:
        db.execute(ddl)
    db.commit()


def drop_all(db: Database) -> None:
    for table in reversed(TABLES):
        db.execute(f"DROP TABLE IF EXISTS {table}")
    db.commit()


def clear_all(db: Database) -> None:
    """Delete all rows without committing so callers can re-seed in one atomic transaction."""
    for table in reversed(TABLES):
        db.execute(f"DELETE FROM {table}")


def table_counts(db: Database) -> dict[str, int]:
    return {t: int(db.scalar(f"SELECT COUNT(*) AS n FROM {t}") or 0) for t in COUNTED_TABLES}


def init_db(db_url: str | None = None, seed_if_empty: bool = True) -> dict[str, int]:
    """Create schema and auto-seed deterministically when the database is empty."""
    with _init_lock:
        with connect(db_url) as db:
            create_schema(db)
            empty = int(db.scalar("SELECT COUNT(*) AS n FROM request_traces") or 0) == 0
        if empty and seed_if_empty:
            from .seed import seed_database

            return seed_database(db_url=db_url, reset=True)
        with connect(db_url) as db:
            return table_counts(db)
