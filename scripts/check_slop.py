#!/usr/bin/env python3
"""GatewayPulse copy gate (stdlib only).

Scans tracked and unignored text files, plus frontend/dist when it exists, for:
  * rank / job-search strings (rank numbers, tier labels, bracketed list numbers)
  * stock marketing cliches (prose, UI strings and code comments)
  * banned font families (only Archivo, Public Sans and Roboto Mono are allowed)
  * emoji
  * em / en dashes and spaced-hyphen punctuation in README/docs markdown prose,
    and em / en dashes in UI copy (frontend .tsx/.html and the built bundle)

Skips node_modules, lockfiles, binaries and this file. Banned literals are
assembled from fragments so the source never matches its own rules.
Exit 0 when clean, 1 on any finding.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SELF = Path(__file__).resolve()

SKIP_PARTS = {"node_modules", ".git", "__pycache__", ".pytest_cache", ".venv", "venv", "playwright-report",
              "test-results"}
LOCKFILES = {"package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "uv.lock", "poetry.lock",
             "Pipfile.lock", "bun.lockb"}
BINARY_EXT = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".ico", ".pdf", ".woff", ".woff2", ".ttf", ".otf", ".eot",
    ".zip", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".db", ".sqlite", ".sqlite3", ".pyc", ".so", ".dylib", ".dll",
    ".exe", ".mp3", ".mp4", ".wav", ".webm", ".mov", ".wasm", ".map",
}
CODE_EXT = {".py", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", ".css", ".scss", ".html", ".svg", ".yml", ".yaml",
            ".toml", ".json", ".jsonl", ".sh", ".cfg", ".ini", ".conf", ""}
HASH_COMMENT_EXT = {".py", ".yml", ".yaml", ".toml", ".sh", ".cfg", ".ini", ".conf", ""}
MAX_BYTES = 3_000_000


def _w(*parts: str) -> str:
    return "".join(parts)


# (rule, compiled pattern) applied to every line of every scanned file
ALL_LINE_RULES = [
    ("rank_string", re.compile(_w("Ra", r"nk\s*#"), re.I)),
    ("rank_string", re.compile(_w(r"\bTi", r"er\s*[123]\b"), re.I)),
    ("rank_string", re.compile(_w(r"\(#", r"(?:7|10|16)\)"))),
    ("job_search_string", re.compile(_w(r"\bdre", "am"), re.I)),
    ("job_search_string", re.compile(_w(r"\bback", "up"), re.I)),
    ("banned_chrome", re.compile(_w("At a gl", "ance"), re.I)),
    ("banned_chrome", re.compile(_w("Static pre", "view"), re.I)),
    ("banned_chrome", re.compile(_w("animate-", "pulse"))),
    ("cliche", re.compile(r"\b(?:" + "|".join([
        _w("seam", "less"), _w("rob", "ust"), _w("cutting", "-edge"), _w("lever", "age[sd]?"),
        _w("lever", "aging"), _w("empo", "wer(?:s|ed|ing)?"), _w("unle", "ash(?:es|ed|ing)?"),
        _w("super", "charge[sd]?"), _w("command ", "cent(?:er|re)")]) + r")\b", re.I)),
    ("banned_font", re.compile(_w(r"\bInt", r"er\b(?![-'])"))),
    ("banned_font", re.compile(_w(r"\bDM ", "Sans"), re.I)),
    ("banned_font", re.compile(_w(r"\bJetBrains", r"[ _-]?Mono"), re.I)),
    ("banned_font", re.compile(_w(r"\bSpace ", "Grotesk"), re.I)),
    ("emoji", re.compile(
        "[\U0001F000-\U0001FAFF\U0001F1E6-\U0001F1FF\u2600-\u26FF\u2700-\u2712\u2718-\u27BF"
        "\u2B50\u2B55\u2B1B\u2B1C\u3030\u303D\u3297\u3299\uFE0F]")),
]
# "transform" is a CSS/SVG property, so it is only a cliche in prose and comments
TRANSFORM = re.compile(_w(r"\btrans", r"form(?:s|ed|ing|ative|ational)?\b"), re.I)
DASH = re.compile("[\u2013\u2014]")
SPACED_HYPHEN = re.compile(r"(?<=\S) - (?=\S)")


def list_files(root: Path) -> list[Path]:
    try:
        out = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=root,
                             capture_output=True, check=True).stdout.decode("utf-8")
        files = [root / p for p in out.split("\0") if p]
    except (OSError, subprocess.CalledProcessError):
        files = [Path(d) / f for d, _, fs in os.walk(root) for f in fs]
    dist = root / "frontend" / "dist"
    if dist.is_dir():
        files += [Path(d) / f for d, _, fs in os.walk(dist) for f in fs]
    keep = []
    seen = set()
    for p in files:
        rel = p.relative_to(root)
        if p.resolve() == SELF or rel in seen or not p.is_file():
            continue
        seen.add(rel)
        if SKIP_PARTS & set(rel.parts) or p.name in LOCKFILES or p.suffix.lower() in BINARY_EXT:
            continue
        keep.append(p)
    return sorted(keep)


def read_text(path: Path) -> str | None:
    try:
        if path.stat().st_size > MAX_BYTES:
            return None
        raw = path.read_bytes()
    except OSError:
        return None
    if b"\x00" in raw:
        return None
    return raw.decode("utf-8", errors="replace")


def comment_text(line: str, ext: str) -> str:
    """Best-effort comment portion of a code line."""
    s = line.strip()
    if s.startswith(("*", "/*", "<!--", "//")):
        return s
    if ext in HASH_COMMENT_EXT and s.startswith("#"):
        return s
    m = re.search(r"(?<![:\w])//\s", line) or re.search(r"/\*", line)
    if m:
        return line[m.start():]
    if ext in HASH_COMMENT_EXT:
        m = re.search(r"\s#\s", line)
        if m:
            return line[m.start():]
    return ""


def strip_comment(line: str, ext: str) -> str:
    c = comment_text(line, ext)
    return line[: len(line) - len(c)] if c and line.endswith(c) else (line if not c else "")


def is_docs_markdown(rel: str) -> bool:
    return rel.endswith(".md") and (rel.count("/") == 0 or rel.startswith("docs/"))


def is_ui_copy(rel: str) -> bool:
    return (rel.startswith("frontend/src/") and rel.endswith(".tsx")) or rel == "frontend/index.html" or (
        rel.startswith("frontend/dist/") and rel.endswith((".html", ".js")))


def scan_file(path: Path, root: Path):
    text = read_text(path)
    if text is None:
        return None
    rel = path.relative_to(root).as_posix()
    ext = path.suffix.lower()
    prose = ext in {".md", ".markdown", ".txt", ".rst"}
    minified = rel.startswith("frontend/dist/")
    hits = []
    in_fence = False
    for n, line in enumerate(text.splitlines(), 1):
        for rule, rx in ALL_LINE_RULES:
            for m in rx.finditer(line):
                hits.append((rel, n, rule, m.group(0), line))
        if prose:
            for m in TRANSFORM.finditer(line):
                hits.append((rel, n, "cliche", m.group(0), line))
        elif not minified and ext in CODE_EXT:
            for m in TRANSFORM.finditer(comment_text(line, ext)):
                hits.append((rel, n, "cliche", m.group(0), line))
        if is_docs_markdown(rel):
            if line.lstrip().startswith(("```", "~~~")):
                in_fence = not in_fence
                continue
            if in_fence:
                continue
            body = re.sub(r"`[^`]*`", "", line)
            body = re.sub(r"<!--.*?-->", "", body)
            body = re.sub(r"^\s*(?:[-*+]|\d+\.)\s+", "", body)
            for m in DASH.finditer(body):
                hits.append((rel, n, "dash_in_prose", m.group(0), line))
            for m in SPACED_HYPHEN.finditer(body):
                hits.append((rel, n, "spaced_hyphen_in_prose", m.group(0), line))
        elif is_ui_copy(rel):
            target = line if minified else strip_comment(line, ext)
            for m in DASH.finditer(target):
                hits.append((rel, n, "dash_in_ui_copy", m.group(0), line))
    return hits


def scan(root: Path):
    files = list_files(root)
    findings = []
    scanned = 0
    for p in files:
        hits = scan_file(p, root)
        if hits is None:
            continue
        scanned += 1
        for rel, n, rule, match, line in hits:
            i = line.find(match)
            excerpt = line[max(0, i - 40): i + len(match) + 40].strip()[:140]
            findings.append({"file": rel, "line": n, "rule": rule, "match": match, "excerpt": excerpt})
    return scanned, findings


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="GatewayPulse copy, rank and font gate")
    ap.add_argument("--root", default=str(ROOT))
    ap.add_argument("--quiet", action="store_true", help="print the summary only")
    args = ap.parse_args(argv)
    root = Path(args.root).resolve()
    scanned, findings = scan(root)
    by_area: dict[str, int] = {}
    for f in findings:
        area = f["file"].split("/", 1)[0] if "/" in f["file"] else "(root)"
        by_area[area] = by_area.get(area, 0) + 1
    print(json.dumps({"status": "PASS" if not findings else "FAIL", "files_scanned": scanned,
                      "finding_count": len(findings), "findings_by_top_dir": by_area,
                      "rules_triggered": sorted({f["rule"] for f in findings})}, indent=2))
    if findings and not args.quiet:
        for f in findings:
            print(f"{f['file']}:{f['line']}: {f['rule']}: {f['match']!r}: {f['excerpt']}", file=sys.stderr)
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
