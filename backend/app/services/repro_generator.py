"""Scrubbed `curl -v` + ~20-line zero-dependency Python A/B isolation probe.

Every secret-bearing header (Authorization, X-API-Key, Cookie, Set-Cookie,
Proxy-Authorization, ...) and every token pattern (``Bearer ...``, ``sk-...``,
``api_key=...``) is replaced with ``<REDACTED_API_KEY>``. The exporter then
self-verifies that no original secret value or token pattern survives.
"""
from __future__ import annotations

import json
import re
import shlex
from typing import Any

REDACTED = "<REDACTED_API_KEY>"
GATEWAY_BASE = "https://gateway.example"
SECRET_HEADERS = {
    "authorization", "proxy-authorization", "x-api-key", "api-key", "x-auth-token", "cookie", "set-cookie",
    "x-goog-api-key", "x-amz-security-token", "x-session-token", "x-access-token", "x-csrf-token",
}
TOKEN_PATTERNS = [
    re.compile(r"(?i)\bbearer\s+(?!<REDACTED_API_KEY>)[A-Za-z0-9._~+/=\-]+"),
    re.compile(r"(?i)\bbasic\s+(?!<REDACTED_API_KEY>)[A-Za-z0-9+/=]{8,}"),
    re.compile(r"\bsk-[A-Za-z0-9_\-]{2,}"),
    re.compile(r"(?i)\b(api[_-]?key|access[_-]?token|token|secret|password)=(?!<REDACTED_API_KEY>)[^&\s'\"]+"),
    re.compile(r"\b(ghp|gho|ghs|xox[baprs])[_-][A-Za-z0-9_\-]{6,}"),
    re.compile(r"\bAKIA[0-9A-Z]{12,}"),
]


def scrub_value(value: str) -> str:
    out = str(value)
    out = TOKEN_PATTERNS[0].sub("Bearer " + REDACTED, out)
    out = TOKEN_PATTERNS[1].sub("Basic " + REDACTED, out)
    out = TOKEN_PATTERNS[2].sub(REDACTED, out)
    out = TOKEN_PATTERNS[3].sub(lambda m: f"{m.group(1)}={REDACTED}", out)
    out = TOKEN_PATTERNS[4].sub(REDACTED, out)
    out = TOKEN_PATTERNS[5].sub(REDACTED, out)
    return out


def scrub_headers(headers: dict[str, Any]) -> tuple[dict[str, str], int, list[str]]:
    """Return (scrubbed headers, number of headers redacted, original secret values)."""
    clean: dict[str, str] = {}
    count = 0
    secrets: list[str] = []
    for name, value in (headers or {}).items():
        sval = str(value)
        lname = str(name).lower()
        if REDACTED in sval and scrub_value(sval.replace(REDACTED, "")) == sval.replace(REDACTED, ""):
            clean[str(name)] = sval
            continue
        if lname in SECRET_HEADERS:
            scheme = sval.split(" ", 1)[0] if lname in ("authorization", "proxy-authorization") and " " in sval else ""
            clean[str(name)] = f"{scheme} {REDACTED}".strip()
            count += 1
            secrets.append(sval)
            if " " in sval:
                secrets.append(sval.split(" ", 1)[1])
            continue
        scrubbed = scrub_value(sval)
        if scrubbed != sval:
            count += 1
            secrets.append(sval)
        clean[str(name)] = scrubbed
    return clean, count, [s for s in secrets if len(s.strip()) >= 4]


def leak_check(texts: list[str], secrets: list[str]) -> tuple[str, list[str]]:
    leaks = []
    for text in texts:
        for s in secrets:
            if s and s in text:
                leaks.append("raw secret value present")
        probe = text.replace(REDACTED, "")
        for pat in TOKEN_PATTERNS:
            for m in pat.finditer(probe):
                leaks.append(f"token pattern: {m.group(0)[:6]}...")
    return ("PASS" if not leaks else "FAIL"), leaks


def _body(trace: dict[str, Any]) -> dict[str, Any]:
    return {
        "model": trace["model_alias"],
        "stream": True,
        "max_tokens": 256,
        "messages": [{"role": "user", "content": f"Synthetic repro for {trace['trace_id']}: summarize ticket SYN-0042."}],
    }


def _py_literal(obj: Any) -> str:
    """Python-source literal (True/False/None, not JSON true/false/null), keys sorted."""
    if isinstance(obj, dict):
        return "{" + ", ".join(f"{k!r}: {_py_literal(obj[k])}" for k in sorted(obj)) + "}"
    if isinstance(obj, list):
        return "[" + ", ".join(_py_literal(v) for v in obj) + "]"
    return repr(obj)


def build_python_probe(url: str, headers: dict[str, str], body: dict[str, Any], primary: str, suspect: str,
                       trace_id: str) -> str:
    lines = [
        "#!/usr/bin/env python3",
        f'"""GatewayPulse A/B isolation probe for {trace_id}: {primary} vs {suspect} (stdlib only)."""',
        "import json, time, urllib.error, urllib.request",
        f"URL = {url!r}",
        f"HEADERS = {json.dumps(headers, sort_keys=True)}",
        f"BODY = json.dumps({_py_literal(body)}).encode()",
        "def probe(provider):",
        '    req = urllib.request.Request(URL, data=BODY, method="POST", headers={**HEADERS, "X-Route-Provider": provider})',
        "    t0 = time.perf_counter()",
        "    try:",
        "        with urllib.request.urlopen(req, timeout=30) as resp:",
        "            status, first = resp.status, resp.readline()[:80].decode(errors='replace')",
        "    except urllib.error.HTTPError as err:",
        "        status, first = err.code, err.headers.get('Retry-After', '')",
        "    except (urllib.error.URLError, TimeoutError) as err:",
        "        status, first = None, str(err)",
        "    return {'provider': provider, 'status': status, 'ttft_ms': round((time.perf_counter() - t0) * 1000, 1), 'first': first}",
        f"a, b = probe({primary!r}), probe({suspect!r})",
        "print(json.dumps([a, b], indent=2))",
        "print('VERDICT:', 'upstream_provider' if a['status'] == 200 and b['status'] != 200 else 'client_or_gateway')",
    ]
    return "\n".join(lines) + "\n"


def build_curl(url: str, headers: dict[str, str], body: dict[str, Any], suspect: str) -> str:
    parts = [f"curl -v -N -X POST {shlex.quote(url)}"]
    for k, v in sorted(headers.items()):
        parts.append(f"-H {shlex.quote(f'{k}: {v}')}")
    parts.append(f"-H {shlex.quote('X-Route-Provider: ' + suspect)}")
    parts.append(f"--data-raw {shlex.quote(json.dumps(body, sort_keys=True))}")
    return " \\\n  ".join(parts)


def export_repro(trace: dict[str, Any], raw_headers: dict[str, Any] | None = None) -> dict[str, Any]:
    suspect = trace["provider_id"]
    primary = "provider-alpha" if suspect != "provider-alpha" else "provider-beta"
    # Diagnostic response headers are not replayed; only request headers are.
    base = {"Content-Type": "application/json", "Accept": "text/event-stream",
            "X-Request-Id": trace["headers_summary"].get("x-request-id", trace["trace_id"])}
    merged = dict(base)
    for k, v in (raw_headers or {}).items():
        merged[str(k)] = v
    if not any(k.lower() == "authorization" for k in merged):
        merged["Authorization"] = f"Bearer {REDACTED}"
    clean, count, secrets = scrub_headers(merged)
    url = GATEWAY_BASE + trace["endpoint"]
    body = _body(trace)
    curl = build_curl(url, clean, body, suspect)
    script = build_python_probe(url, clean, body, primary, suspect, trace["trace_id"])
    compile(script, "<repro>", "exec")
    status, leaks = leak_check([curl, script, json.dumps(clean)], secrets)
    return {
        "trace_id": trace["trace_id"],
        "primary_provider": primary,
        "suspect_provider": suspect,
        "scrubbed_headers_count": count,
        "secret_leak_check": status,
        "leak_findings": leaks,
        "scrubbed_headers": clean,
        "curl_command": curl,
        "python_script": script,
        "python_line_count": len(script.rstrip("\n").split("\n")),
    }
