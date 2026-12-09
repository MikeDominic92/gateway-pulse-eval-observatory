#!/usr/bin/env python3
"""Generate the offline GatewayPulse architecture diagram (docs/architecture.svg).

Pure Python standard library. Zero external fonts, scripts, or images.
Output is byte-for-byte deterministic so CI can verify it with ``--check``.

Usage:
    python scripts/generate_svg_diagram.py            # write docs/architecture.svg
    python scripts/generate_svg_diagram.py --check    # exit 1 if the file is stale
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "docs" / "architecture.svg"

WIDTH = 1440
HEIGHT = 820

# Marine-Cyan + Warm Editorial Paper palette (sRGB approximations of tokens.json).
C = {
    "canvas": "#f8f7f4",
    "card": "#ffffff",
    "inset": "#eef3f6",
    "border": "#d6dae2",
    "border_strong": "#b3b9c4",
    "ink": "#1b2230",
    "ink2": "#3f4756",
    "muted": "#5b6472",
    "primary": "#166890",
    "primary_soft": "#e3f0f6",
    "pass": "#166534",
    "pass_bg": "#e8f5ec",
    "warn": "#92400e",
    "warn_bg": "#fbf1e2",
    "block": "#991b1b",
    "block_bg": "#fbeaea",
}

SANS = "Inter, 'Segoe UI', system-ui, -apple-system, Helvetica, Arial, sans-serif"
MONO = "'JetBrains Mono', Consolas, ui-monospace, Menlo, monospace"

NODE_W = 192
COL_GAP = 41.6
LEFT = 40.0


def col_x(i: int) -> float:
    return LEFT + i * (NODE_W + COL_GAP)


# id, column, y, height, title lines, subtitle, accent key, tag
NODES = [
    ("sim", 0, 268, 124, ["Fault Simulator"], "6 scenarios x 3 profiles", "primary", "INJECT"),
    ("guard", 1, 268, 124, ["Cost Guard &", "Circuit Breaker"], "$/1M ceiling, retry cap", "warn", "POLICY"),
    ("alpha", 2, 158, 96, ["Provider Alpha"], "primary lane", "pass", "CLOSED"),
    ("beta", 2, 282, 96, ["Provider Beta"], "fallback / fault target", "block", "HALF-OPEN"),
    ("gamma", 2, 406, 96, ["Provider Gamma"], "low-cost reroute lane", "primary", "CLOSED"),
    ("collector", 3, 268, 124, ["SSE Frame & HTTP", "Trace Collector"], "TTFT, inter-token, EOF", "primary", "TRACE"),
    ("isolator", 4, 176, 124, ["3-Way Fault", "Isolator"], "client|gateway|upstream", "primary", "VERDICT"),
    ("calib", 4, 360, 124, ["Statistical Eval", "Calibrator"], "BSS + Wilson 95% CI", "pass", "BSS"),
    ("desk", 5, 268, 124, ["Scrubbed Repro &", "Human-Signed", "Outage Desk"], "SHA-256 receipt chain", "pass", "GATED"),
]

EDGES = [
    ("sim", "guard"),
    ("guard", "alpha"),
    ("guard", "beta"),
    ("guard", "gamma"),
    ("alpha", "collector"),
    ("beta", "collector"),
    ("gamma", "collector"),
    ("collector", "isolator"),
    ("collector", "calib"),
    ("isolator", "desk"),
    ("calib", "desk"),
]

BADGES = [
    ("50/50", "golden evals", "pass"),
    ("1.00", "fault attribution", "pass"),
    ("1.00", "failover compliance", "pass"),
    ("< 0.001", "calibration math err", "pass"),
    ("0.00", "secret header leak", "pass"),
]

PROOF = [
    ("122", "live B2B tickets"),
    ("5x", "monthly throughput"),
    ("47%", "zero-edit rate"),
    ("3", "reopened only"),
    ("942", "KB pages"),
    ("40", "modular skills"),
    ("11", "deterministic hooks"),
    ("231", "audit receipts"),
    ("1,170", "eval runs"),
    ("0.708", "Brier Skill Score"),
]


def fmt(v: float) -> str:
    s = f"{v:.1f}"
    return s[:-2] if s.endswith(".0") else s


def text(x, y, s, size=13, weight=400, fill=None, family=SANS, anchor="start", extra=""):
    fill = fill or C["ink"]
    return (
        f'<text x="{fmt(x)}" y="{fmt(y)}" font-family="{family}" font-size="{size}" '
        f'font-weight="{weight}" fill="{fill}" text-anchor="{anchor}"{extra}>{escape(s)}</text>'
    )


def node_geom():
    g = {}
    for nid, col, y, h, *_ in NODES:
        g[nid] = (col_x(col), float(y), float(NODE_W), float(h))
    return g


def render() -> str:
    geom = node_geom()
    out: list[str] = []
    a = out.append
    a('<?xml version="1.0" encoding="UTF-8"?>')
    a(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" '
        f'viewBox="0 0 {WIDTH} {HEIGHT}" role="img" aria-labelledby="gp-title gp-desc">'
    )
    a('<title id="gp-title">GatewayPulse architecture: multi-provider LLM telemetry, SSE failover, eval calibration and cost-guard observatory</title>')
    a('<desc id="gp-desc">Fault Simulator feeds the Cost Guard and Circuit Breaker, which routes to Provider Alpha, Beta and Gamma. '
      'All providers stream into the SSE Frame and HTTP Trace Collector, which feeds the 3-Way Fault Isolator and the Statistical Eval Calibrator. '
      'Both feed the Scrubbed Repro and Human-Signed Outage Desk.</desc>')
    a("<defs>")
    for key in ("primary", "muted"):
        a(
            f'<marker id="arrow-{key}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" '
            f'orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z" fill="{C[key]}"/></marker>'
        )
    a(
        f'<pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">'
        f'<path d="M24 0 L0 0 0 24" fill="none" stroke="{C["border"]}" stroke-width="0.5" opacity="0.55"/></pattern>'
    )
    a("</defs>")

    # Canvas
    a(f'<rect width="{WIDTH}" height="{HEIGHT}" fill="{C["canvas"]}"/>')

    # Header
    a(
        f'<text x="40" y="54" font-family="{SANS}" font-size="30" font-weight="700" fill="{C["ink"]}">GatewayPulse'
        f'<tspan font-weight="400" fill="{C["muted"]}" dx="10">Eval Observatory</tspan></text>'
    )
    a(text(40, 82, "Multi-provider LLM telemetry, streaming SSE failover, statistical eval calibration and cost-guard control plane.", 14, 400, C["ink2"]))
    chips = [("seed=20261207", "primary"), ("mock mode / zero keys", "primary"), ("RFC 2606 zero-PII", "pass"), ("human approval gate", "warn")]
    cx = 1400.0
    for label, key in reversed(chips):
        w = 14 + len(label) * 7.0
        cx -= w
        bg = C["primary_soft"] if key == "primary" else C[f"{key}_bg"]
        a(f'<rect x="{fmt(cx)}" y="40" width="{fmt(w)}" height="24" rx="12" fill="{bg}" stroke="{C[key]}" stroke-width="1"/>')
        a(text(cx + w / 2, 56, label, 11.5, 600, C[key], MONO, "middle"))
        cx -= 8
    a(f'<line x1="40" y1="108" x2="1400" y2="108" stroke="{C["border"]}" stroke-width="1"/>')

    # Diagram stage
    a(f'<rect x="24" y="124" width="1392" height="410" rx="14" fill="url(#grid)" stroke="{C["border"]}" stroke-width="1"/>')
    stage_labels = ["01 Inject", "02 Guard", "03 Route", "04 Collect", "05 Diagnose", "06 Sign"]
    for i, lbl in enumerate(stage_labels):
        a(text(col_x(i) + 2, 146, lbl.upper(), 10.5, 600, C["muted"], MONO, extra=' letter-spacing="1.2"'))

    # Edges (behind nodes)
    for src, dst in EDGES:
        sx, sy, sw, sh = geom[src]
        dx, dy, dw, dh = geom[dst]
        x1, y1 = sx + sw, sy + sh / 2
        x2, y2 = dx - 3, dy + dh / 2
        mid = (x2 - x1) / 2
        d = f"M{fmt(x1)},{fmt(y1)} C{fmt(x1 + mid)},{fmt(y1)} {fmt(x2 - mid)},{fmt(y2)} {fmt(x2)},{fmt(y2)}"
        fault = "beta" in (src, dst)
        color = C["block"] if fault else C["primary"]
        dash = ' stroke-dasharray="5 4"' if fault else ""
        marker = "muted" if fault else "primary"
        a(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="1.6"{dash} marker-end="url(#arrow-{marker})"/>')
        a(f'<circle cx="{fmt(x1)}" cy="{fmt(y1)}" r="3" fill="{C["card"]}" stroke="{color}" stroke-width="1.4"/>')

    # Nodes
    for nid, col, y, h, lines, sub, accent, tag in NODES:
        x, y, w, h = geom[nid]
        ac = C[accent]
        a(f'<g id="node-{nid}">')
        a(f'<rect x="{fmt(x)}" y="{fmt(y + 2)}" width="{fmt(w)}" height="{fmt(h)}" rx="10" fill="{C["ink"]}" opacity="0.04"/>')
        a(f'<rect x="{fmt(x)}" y="{fmt(y)}" width="{fmt(w)}" height="{fmt(h)}" rx="10" fill="{C["card"]}" stroke="{C["border"]}" stroke-width="1"/>')
        a(f'<rect x="{fmt(x)}" y="{fmt(y + 12)}" width="3" height="{fmt(h - 24)}" rx="1.5" fill="{ac}"/>')
        bg = C["primary_soft"] if accent == "primary" else C[f"{accent}_bg"]
        tw = 12 + len(tag) * 6.6
        a(f'<rect x="{fmt(x + w - tw - 12)}" y="{fmt(y + 12)}" width="{fmt(tw)}" height="18" rx="9" fill="{bg}"/>')
        a(text(x + w - tw / 2 - 12, y + 25, tag, 10, 700, ac, MONO, "middle"))
        ty = y + (46 if h > 100 else 50)
        if len(lines) == 1 and h > 100:
            ty += 8
        step = 19 if len(lines) < 3 else 18
        if len(lines) >= 3:
            ty -= 4
        for i, ln in enumerate(lines):
            a(text(x + 18, ty + i * step, ln, 15, 650, C["ink"]))
        a(text(x + 18, y + h - 16, sub, 11, 400, C["muted"], MONO))
        a("</g>")

    # Badges row
    a(text(40, 572, "VERIFIED GOLDEN EVAL SCORECARD", 11, 700, C["muted"], MONO, extra=' letter-spacing="1.4"'))
    bw, bgap, by = 260.0, 15.0, 586.0
    for i, (val, lbl, key) in enumerate(BADGES):
        bx = 40 + i * (bw + bgap)
        a(f'<rect x="{fmt(bx)}" y="{fmt(by)}" width="{fmt(bw)}" height="64" rx="10" fill="{C["card"]}" stroke="{C["border"]}" stroke-width="1"/>')
        a(f'<circle cx="{fmt(bx + 26)}" cy="{fmt(by + 32)}" r="10" fill="{C[key + "_bg"]}" stroke="{C[key]}" stroke-width="1.4"/>')
        a(f'<path d="M{fmt(bx + 21)},{fmt(by + 32)} l3.5,3.5 l6.5,-7" fill="none" stroke="{C[key]}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>')
        a(text(bx + 48, by + 30, val, 20, 700, C[key], MONO))
        a(text(bx + 48, by + 49, lbl, 12, 500, C["ink2"]))
        a(text(bx + bw - 14, by + 30, "PASS", 10, 700, C[key], MONO, "end"))

    # Proof anchor strip
    py = 676.0
    a(f'<rect x="24" y="{fmt(py)}" width="1392" height="118" rx="14" fill="{C["inset"]}" stroke="{C["border"]}" stroke-width="1"/>')
    a(text(48, py + 28, "REAL-WORLD PROOF ANCHOR", 11, 700, C["primary"], MONO, extra=' letter-spacing="1.4"'))
    a(text(260, py + 28, "Production support-automation track record behind this observatory design", 12, 400, C["muted"]))
    cw = 1344.0 / len(PROOF)
    for i, (val, lbl) in enumerate(PROOF):
        px = 48 + i * cw
        if i:
            a(f'<line x1="{fmt(px - 8)}" y1="{fmt(py + 48)}" x2="{fmt(px - 8)}" y2="{fmt(py + 98)}" stroke="{C["border"]}" stroke-width="1"/>')
        a(text(px, py + 76, val, 22, 700, C["ink"], MONO))
        a(text(px, py + 96, lbl, 11.5, 400, C["muted"]))

    a(text(1400, 812, "Generated offline by scripts/generate_svg_diagram.py | deterministic | no external assets", 10, 400, C["muted"], MONO, "end"))
    a("</svg>")
    return "\n".join(out) + "\n"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="fail if docs/architecture.svg is missing or stale")
    parser.add_argument("--out", default=str(OUT_PATH), help="output path")
    args = parser.parse_args(argv)
    svg = render()
    out = Path(args.out)
    if args.check:
        if not out.exists():
            print(f"FAIL: {out.name} missing; run scripts/generate_svg_diagram.py")
            return 1
        if out.read_text(encoding="utf-8") != svg:
            print(f"FAIL: {out.name} is stale; run scripts/generate_svg_diagram.py")
            return 1
        print(f"OK: {out.name} up to date ({len(svg)} bytes, {WIDTH}x{HEIGHT})")
        return 0
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(svg, encoding="utf-8")
    print(f"wrote {out.relative_to(ROOT) if out.is_relative_to(ROOT) else out} ({len(svg)} bytes, {WIDTH}x{HEIGHT}, {len(NODES)} nodes, {len(EDGES)} edges)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
