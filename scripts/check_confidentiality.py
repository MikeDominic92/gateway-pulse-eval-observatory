#!/usr/bin/env python3
"""GatewayPulse confidentiality CI gate (stdlib only).

Scans every tracked-style text file in the repository and blocks:
  * emails outside RFC 2606 reserved domains (.example / .invalid)
  * real secret-token formats (cloud keys, VCS tokens, private keys)
  * banned employer / internal / AI-vendor strings and AI attribution footers
  * personal profile URLs
  * local OS home-directory paths

Banned literals are assembled via string concatenation so this file never
matches its own rules. Exit 0 when clean, 1 on any finding.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

SKIP_DIRS = {
    ".git",
    "node_modules",
    "venv",
    ".venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
}
SKIP_REL_DIRS = {
    "frontend/dist",
    "e2e/playwright-report",
    "e2e/test-results",
    "e2e/screenshots",
    "evals/results/tmp",
}
BINARY_EXT = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".woff", ".woff2",
    ".ttf", ".otf", ".eot", ".zip", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".db",
    ".sqlite", ".sqlite3", ".pyc", ".pyo", ".so", ".dylib", ".dll", ".exe",
    ".mp3", ".mp4", ".wav", ".webm", ".mov",
}
MAX_BYTES = 2_000_000

# ---------------------------------------------------------------- emails
EMAIL_RE = re.compile(r"(?<![\w.+-])([A-Za-z0-9][\w.+-]*)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)")
SAFE_EMAIL_SUFFIXES = (".example", ".invalid")

# ---------------------------------------------------------------- secrets
SECRET_RULES = [
    ("secret_openai_style_key", re.compile(r"\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}")),
    ("secret_github_pat", re.compile(r"\bghp_[A-Za-z0-9]{36}\b")),
    ("secret_github_fine_grained", re.compile(r"\bgithub_pat_\w{20,}")),
    ("secret_aws_access_key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("secret_slack_token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}")),
    ("secret_google_api_key", re.compile(r"\bAIza[0-9A-Za-z_-]{35}")),
    ("secret_private_key", re.compile("-----BEGIN (?:RSA |EC |OPENSSH |DSA )?" + "PRIVATE KEY-----")),
]
SECRET_ALLOW = re.compile(r"demo|test|fake|dummy|example|redacted|placeholder|x{6,}", re.I)

# ---------------------------------------------------------------- banned strings
_B = [
    # AI vendor / assistant names
    ("banned_vendor", r"\b" + "Open" + "AI" + r"\b", re.I),
    ("banned_vendor", r"\b" + "Anth" + "ropic" + r"\b", re.I),
    ("banned_vendor", r"\b" + "Chat" + "GPT" + r"\b", re.I),
    ("banned_vendor", r"\b" + "Clau" + "de" + r"\b", re.I),
    ("banned_vendor", r"\b" + "Gem" + "ini" + r"\b", 0),
    ("banned_vendor", r"\b" + "Co" + "pilot" + r"\b", 0),
    # AI attribution footers
    ("ai_attribution_footer", "Co-" + "Authored" + "-By", re.I),
    ("ai_attribution_footer", r"Generated " + "with" + r"\s+\[?\w", re.I),
    ("ai_attribution_footer", r"Generated " + "by " + r"(?:an? )?(?:AI|LLM|" + "Clau" + "de|" + "Chat" + "GPT|" + "Co" + "pilot)", re.I),
    ("ai_attribution_footer", "nore" + "ply@" + "anth", re.I),
    # internal / confidentiality markers
    ("banned_internal_marker", r"\b" + "internal" + r"[- ]only\b", re.I),
    ("banned_internal_marker", r"\bdo not " + "distri" + r"bute\b", re.I),
    ("banned_internal_marker", r"\b" + "company" + r"[- ]confidential\b", re.I),
    ("banned_internal_marker", r"\bNDA[- ]" + "protected" + r"\b", re.I),
]
BANNED_RULES = [(name, re.compile(pat, flags)) for name, pat, flags in _B]

# ---------------------------------------------------------------- personal urls
PERSONAL_URL_RULES = [
    ("personal_url_linkedin", re.compile(r"linkedin\.com/in/", re.I)),
    ("personal_url_github_profile", re.compile(r"https?://(?:www\.)?github\.com/[A-Za-z0-9-]+/?(?=[\s\"')\]>]|$)", re.I)),
    ("personal_url_social", re.compile(r"https?://(?:www\.)?(?:twitter\.com|x\.com|calendly\.com|about\.me)/", re.I)),
    ("personal_url_netlify", re.compile(r"\b[\w-]+\.netlify\.app\b", re.I)),
]

# ---------------------------------------------------------------- local paths
LOCAL_PATH_RULES = [
    ("local_home_path", re.compile(r"(?<![\w.])/" + "home" + r"/[a-z][\w.-]*")),
    ("local_home_path", re.compile(r"(?<![\w.])/" + "Users" + r"/[A-Za-z][\w.-]*")),
    ("local_home_path", re.compile(r"\b[A-Za-z]:(?:\\\\|\\|/)" + "Users" + r"(?:\\\\|\\|/)", re.I)),
]


def _rel(path: Path, root: Path) -> str:
    return path.relative_to(root).as_posix()


def iter_files(root: Path):
    for dirpath, dirnames, filenames in os.walk(root):
        d = Path(dirpath)
        rel_dir = "" if d == root else d.relative_to(root).as_posix()
        keep = []
        for name in sorted(dirnames):
            rel = f"{rel_dir}/{name}" if rel_dir else name
            if name in SKIP_DIRS or rel in SKIP_REL_DIRS:
                continue
            keep.append(name)
        dirnames[:] = keep
        for name in sorted(filenames):
            p = d / name
            if name == ".git":
                continue  # worktree pointer file
            if p.suffix.lower() in BINARY_EXT or name.endswith((".db-journal", ".db-wal", ".db-shm")):
                continue
            yield p


def read_text(path: Path):
    try:
        if path.stat().st_size > MAX_BYTES:
            return None
        raw = path.read_bytes()
    except OSError:
        return None
    if b"\x00" in raw:
        return None
    return raw.decode("utf-8", errors="replace")


def _excerpt(line: str, start: int, end: int) -> str:
    lo = max(0, start - 30)
    hi = min(len(line), end + 30)
    return line[lo:hi].strip()[:140]


def scan_line(line: str):
    hits = []
    for m in EMAIL_RE.finditer(line):
        domain = m.group(2).lower().rstrip(".")
        tld = domain.rsplit(".", 1)[-1]
        if not re.fullmatch(r"[a-z]{2,}", tld):
            continue  # e.g. version pins like pkg@1.2.3
        if domain.endswith(SAFE_EMAIL_SUFFIXES):
            continue
        hits.append(("non_rfc2606_email", m.start(), m.end()))
    for name, rx in SECRET_RULES:
        for m in rx.finditer(line):
            if SECRET_ALLOW.search(m.group(0)):
                continue
            hits.append((name, m.start(), m.end()))
    for name, rx in BANNED_RULES + PERSONAL_URL_RULES + LOCAL_PATH_RULES:
        for m in rx.finditer(line):
            hits.append((name, m.start(), m.end()))
    return hits


def scan(root: Path = ROOT):
    findings = []
    files = 0
    for path in iter_files(root):
        text = read_text(path)
        if text is None:
            continue
        files += 1
        rel = _rel(path, root)
        for lineno, line in enumerate(text.splitlines(), 1):
            for rule, s, e in scan_line(line):
                findings.append({"file": rel, "line": lineno, "rule": rule, "excerpt": _excerpt(line, s, e)})
    return files, findings


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="GatewayPulse confidentiality gate")
    ap.add_argument("--root", default=str(ROOT), help="repository root to scan")
    args = ap.parse_args(argv)
    root = Path(args.root).resolve()
    files, findings = scan(root)
    status = "PASS" if not findings else "FAIL"
    rules = sorted({f["rule"] for f in findings})
    print(json.dumps({"status": status, "files_scanned": files, "finding_count": len(findings),
                      "rules_triggered": rules, "findings": findings}, indent=2))
    if findings:
        for f in findings:
            print(f"{f['file']}:{f['line']}: {f['rule']}: {f['excerpt']}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
