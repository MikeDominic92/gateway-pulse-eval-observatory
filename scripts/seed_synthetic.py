#!/usr/bin/env python3
"""Deterministic zero-PII synthetic seeder for GatewayPulse (seed=20261207).

Usage:
    python scripts/seed_synthetic.py [--reset] [--db-url sqlite:///./gatewaypulse_demo.db]

Exposes ``seed_database(db_url=None, reset=True)`` for programmatic use.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "backend"))

from app.db import connect, get_database_url  # noqa: E402
from app.seed import seed_database as _seed  # noqa: E402
from app.services.receipt_ledger import verify_db  # noqa: E402


def seed_database(db_url: str | None = None, reset: bool = True) -> dict[str, int]:
    return _seed(db_url=db_url, reset=reset)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--reset", action="store_true", help="drop and rebuild all tables")
    parser.add_argument("--db-url", default=None, help="override DATABASE_URL")
    args = parser.parse_args(argv)
    url = get_database_url(args.db_url)
    counts = seed_database(db_url=url, reset=args.reset)
    with connect(url) as db:
        chain = verify_db(db)
    print(json.dumps({"ok": True, "seed": 20261207, "reset": args.reset, "counts": counts,
                      "receipt_chain_verified": chain["verified"], "head_hash": chain["head_hash"]}, indent=2))
    return 0 if chain["verified"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
