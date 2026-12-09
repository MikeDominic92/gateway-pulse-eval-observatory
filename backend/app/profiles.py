"""Declarative scenario profile loader (profiles/*.json)."""
from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
SEED = 20261207
PROVIDERS = ["provider-alpha", "provider-beta", "provider-gamma"]
SCENARIOS = [
    "upstream_429_burst",
    "mid_stream_sse_eof",
    "client_schema_400",
    "gateway_timeout_504",
    "runaway_retry_cost_guard",
    "ttft_edge_spike",
]
GENESIS_HASH = "0" * 64


def profiles_dir() -> Path:
    env = os.environ.get("GATEWAYPULSE_PROFILES_DIR")
    candidates = [Path(env)] if env else []
    candidates += [REPO_ROOT / "profiles", Path("/app/profiles"), Path.cwd() / "profiles"]
    for c in candidates:
        if (c / "default.json").is_file():
            return c
    raise FileNotFoundError("profiles/default.json not found; set GATEWAYPULSE_PROFILES_DIR")


@lru_cache(maxsize=1)
def load_all() -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    base = profiles_dir()
    default = json.loads((base / "default.json").read_text(encoding="utf-8"))
    profiles: dict[str, dict[str, Any]] = {}
    for pid in default["profile_order"]:
        profiles[pid] = json.loads((base / f"{pid}.json").read_text(encoding="utf-8"))
    return default, profiles


def default_config() -> dict[str, Any]:
    return load_all()[0]


def profile_ids() -> list[str]:
    return list(load_all()[1].keys())


def default_profile_id() -> str:
    env = os.environ.get("APP_DEFAULT_PROFILE")
    if env and env in load_all()[1]:
        return env
    return default_config()["default_profile"]


def get_profile(profile_id: str) -> dict[str, Any] | None:
    return load_all()[1].get(profile_id)


def provider_config(profile: dict[str, Any], provider_id: str) -> dict[str, Any]:
    for p in profile["provider_configs"]:
        if p["provider_id"] == provider_id:
            return p
    raise KeyError(provider_id)


def public_profile(profile: dict[str, Any]) -> dict[str, Any]:
    keys = [
        "id", "name", "short_label", "domain_archetype", "target_company", "summary",
        "primary_workflow", "default_fault_scenario", "budget_ceiling_usd_per_1m", "sla_ttft_ms",
    ]
    out = {k: profile[k] for k in keys}
    out["providers"] = [p["provider_id"] for p in profile["provider_configs"]]
    out["slos"] = profile["slos"]
    out["supported_scenarios"] = SCENARIOS
    out["release_gate"] = profile["release_gate"]
    return out
