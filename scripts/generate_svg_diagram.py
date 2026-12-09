#!/usr/bin/env python3
"""Generate the GatewayPulse architecture diagrams (docs/architecture.svg + docs/architecture-light.svg).

Pure Python standard library, no external assets. Output is byte-for-byte
deterministic so CI can verify it with ``--check``. Footer metrics are read from
claims.json, so the diagram can never quote a number the eval gate did not produce.

The dark file is the default (dark-first observatory); the light file backs the
README <picture> light source. scripts/render_arch_png.py rasterises both.

Usage:
    python scripts/generate_svg_diagram.py            # write both SVGs
    python scripts/generate_svg_diagram.py --check    # exit 1 if either file is stale
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
OUTPUTS = {"dark": DOCS / "architecture.svg", "light": DOCS / "architecture-light.svg"}

WIDTH = 800
HEIGHT = 440

PALETTES = {
    "dark": {
        "bg": "#070B12", "bezel": "#0E1522", "panel": "#162033", "panel_hi": "#1D2A42",
        "ink": "#E8EFFA", "muted": "#93A3BC", "line": "#2B3A55",
        "accent": "#34D399", "warn": "#F59E0B", "crit": "#FB7185",
        "grid": "rgba(52, 211, 153, 0.14)", "rim": "rgba(255, 255, 255, 0.08)",
        "zone_ok": "rgba(52, 211, 153, 0.08)", "zone_block": "rgba(251, 113, 133, 0.10)",
    },
    "light": {
        "bg": "#F1F5F9", "bezel": "#E2E8F0", "panel": "#FFFFFF", "panel_hi": "#F8FAFC",
        "ink": "#0F172A", "muted": "#475569", "line": "#CBD5E1",
        "accent": "#047857", "warn": "#B45309", "crit": "#BE123C",
        "grid": "rgba(4, 120, 87, 0.12)", "rim": "rgba(255, 255, 255, 0.9)",
        "zone_ok": "rgba(4, 120, 87, 0.07)", "zone_block": "rgba(190, 18, 60, 0.07)",
    },
}

DISPLAY = "Archivo, sans-serif"
BODY = "'Public Sans', sans-serif"
MONO = "'Roboto Mono', monospace"

RADIUS = 3
PAD_X = 32
COL_W = 166
COL_GAP = 24
ROW1_Y, ROW_H = 76, 72
ROW2_Y, ROW2_H = 180, 80
BUS_Y = 280
ROW3_Y = 298


def col_x(i: int) -> float:
    return PAD_X + i * (COL_W + COL_GAP)


def fmt(v: float) -> str:
    s = f"{v:.2f}".rstrip("0").rstrip(".")
    return s if s != "-0" else "0"


def load_claims() -> dict:
    return json.loads((ROOT / "claims.json").read_text(encoding="utf-8"))


def nodes(claims: dict) -> list[dict]:
    """id, box, title (may hold a Greek letter rendered in mono), body line, mono readout, tone."""
    sink_w = (WIDTH - 2 * PAD_X - 2 * COL_GAP) / 3
    ref_bss = claims["display"]["reference_bss"]
    return [
        dict(id="client", x=col_x(0), y=ROW1_Y, w=COL_W, h=ROW_H, title=["Client"],
             body="synthetic RFC 2606 tenant", mono="POST stream=true", tone="muted"),
        dict(id="guard", x=col_x(1), y=ROW1_Y, w=COL_W, h=ROW_H, title=["Gateway cost guard"],
             body="$/1M ceiling, retry cap", mono="ceiling $12.50/1M", tone="muted"),
        dict(id="alpha", x=col_x(2), y=ROW1_Y, w=COL_W, h=ROW_H, title=["Provider ", ("α", True), " attempt"],
             body="primary route", mono="attempt 1", tone="accent"),
        dict(id="breaker", x=col_x(3), y=ROW1_Y, w=COL_W, h=ROW_H, title=["429 / circuit breaker"],
             body="honours Retry-After", mono="breaker open on α", tone="crit"),
        dict(id="beta", x=col_x(3), y=ROW2_Y, w=COL_W, h=ROW2_H, title=["Failover ", ("β", True), " attempt"],
             body="pre-first-token only", mono="attempt 2, same body", tone="warn"),
        dict(id="consumer", x=col_x(2), y=ROW2_Y, w=COL_W, h=ROW2_H, title=["SSE consumer"],
             body="WHATWG §9.2 parser", mono="decode {stream:true}", tone="accent"),
        dict(id="telemetry", x=PAD_X, y=ROW3_Y, w=sink_w, h=ROW_H, title=["Telemetry Matrix"],
             body="latency density, health, cost guard", mono="TTFT P50/P95/P99 ms", tone="accent", hi=True),
        dict(id="lab", x=PAD_X + sink_w + COL_GAP, y=ROW3_Y, w=sink_w, h=ROW_H, title=["Wilson & BSS Lab"],
             body="Kahan Brier vs climatology", mono=f"cohort BSS {ref_bss}", tone="accent", hi=True),
        dict(id="receipts", x=PAD_X + 2 * (sink_w + COL_GAP), y=ROW3_Y, w=sink_w, h=ROW_H,
             title=["SHA-256 receipt chain"], body="IndexedDB, strict durability", mono="prev_hash → hash",
             tone="accent", hi=True),
    ]


def text(x, y, s, cls, fill, anchor="start") -> str:
    a = "" if anchor == "start" else f' text-anchor="{anchor}"'
    return f'<text x="{fmt(x)}" y="{fmt(y)}" class="{cls}" fill="{fill}"{a}>{escape(s)}</text>'


def title_text(x, y, parts, fill) -> str:
    out = []
    for p in parts:
        if isinstance(p, tuple):
            out.append(f'<tspan class="g">{escape(p[0])}</tspan>')
        else:
            out.append(escape(p))
    return f'<text x="{fmt(x)}" y="{fmt(y)}" class="d" fill="{fill}">{"".join(out)}</text>'


def arrow(d: str, color_key: str, c: dict, dash: bool = False) -> str:
    da = ' stroke-dasharray="4 3"' if dash else ""
    return (f'<path d="{d}" fill="none" stroke="{c[color_key]}" stroke-width="1.25"{da} '
            f'marker-end="url(#ah-{color_key})"/>')


def render(theme: str, claims: dict) -> str:
    c = PALETTES[theme]
    ns = {n["id"]: n for n in nodes(claims)}
    out: list[str] = []
    a = out.append
    a('<?xml version="1.0" encoding="UTF-8"?>')
    a(f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" viewBox="0 0 {WIDTH} {HEIGHT}" '
      f'role="img" aria-labelledby="gp-title gp-desc">')
    a('<title id="gp-title">GatewayPulse request path, failover window and evidence sinks</title>')
    a('<desc id="gp-desc">A client request passes the gateway cost guard, then a provider alpha attempt. A 429 '
      'opens the circuit breaker on alpha and the gateway fails over to provider beta, allowed only before the '
      'first token. Both attempts stream into one WHATWG SSE consumer, which feeds the Telemetry Matrix, the '
      'Wilson and BSS Lab, and a SHA-256 receipt chain.</desc>')
    a("<defs>")
    a("<style>"
      f".d{{font-family:{DISPLAY};font-weight:600;font-size:12.5px;font-variation-settings:'wdth' 110;"
      "letter-spacing:-0.01em}"
      f".h{{font-family:{DISPLAY};font-weight:600;font-size:19px;font-variation-settings:'wdth' 110;"
      "letter-spacing:-0.01em}"
      f".b{{font-family:{BODY};font-size:11px}}"
      f".m{{font-family:{MONO};font-size:10.5px;font-variant-numeric:tabular-nums}}"
      f".s{{font-family:{MONO};font-size:9.5px;font-variant-numeric:tabular-nums}}"
      f".g{{font-family:{MONO};font-weight:500}}"
      "</style>")
    for key in ("muted", "accent", "warn", "crit"):
        a(f'<marker id="ah-{key}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" '
          f'orient="auto-start-reverse"><path d="M0,0.8 L7,4 L0,7.2 z" fill="{c[key]}"/></marker>')
    a(f'<pattern id="graticule" width="20" height="20" patternUnits="userSpaceOnUse">'
      f'<path d="M20 0 L0 0 0 20" fill="none" stroke="{c["grid"]}" stroke-width="1"/></pattern>')
    a("</defs>")

    # canvas and header
    a(f'<rect width="{WIDTH}" height="{HEIGHT}" fill="{c["bg"]}"/>')
    a(text(PAD_X, 36, "GatewayPulse", "h", c["ink"]))
    a(text(PAD_X + 156, 36, "request path, failover window, evidence sinks", "b", c["muted"]))
    a(text(WIDTH - PAD_X, 36, "seed 20261207 · synthetic data · no keys", "s", c["muted"], "end"))

    # bezel panel
    px, py, pw, ph = 16, 56, WIDTH - 32, 330
    a(f'<rect x="{px}" y="{py}" width="{pw}" height="{ph}" rx="{RADIUS}" fill="{c["bezel"]}" '
      f'stroke="{c["line"]}" stroke-width="1"/>')
    a(f'<line x1="{px + RADIUS}" y1="{py + 0.5}" x2="{px + pw - RADIUS}" y2="{py + 0.5}" stroke="{c["rim"]}"/>')

    # failover window trace (oscilloscope inset)
    tx, ty, tw, th = PAD_X, ROW2_Y, col_x(2) - COL_GAP - PAD_X, ROW2_H
    first_token = tx + tw * 0.56
    a(f'<rect x="{fmt(tx)}" y="{ty}" width="{fmt(tw)}" height="{th}" rx="{RADIUS}" fill="{c["panel"]}" '
      f'stroke="{c["line"]}" stroke-width="1"/>')
    a(f'<rect x="{fmt(tx + 1)}" y="{ty + 1}" width="{fmt(first_token - tx - 1)}" height="{th - 2}" '
      f'fill="{c["zone_ok"]}"/>')
    a(f'<rect x="{fmt(first_token)}" y="{ty + 1}" width="{fmt(tx + tw - first_token - 1)}" height="{th - 2}" '
      f'fill="{c["zone_block"]}"/>')
    a(f'<rect x="{fmt(tx + 1)}" y="{ty + 1}" width="{fmt(tw - 2)}" height="{th - 2}" fill="url(#graticule)"/>')
    a(text(tx + 10, ty + 16, "failover window", "b", c["muted"]))
    a(text(first_token + 6, ty + 16, "first token", "s", c["ink"]))
    a(f'<line x1="{fmt(first_token)}" y1="{ty + 6}" x2="{fmt(first_token)}" y2="{ty + th - 6}" '
      f'stroke="{c["ink"]}" stroke-width="1" stroke-dasharray="3 3"/>')
    base = ty + th - 22
    # trace: 429 spike on alpha, quiet reconnect on beta, then a token pulse train
    pts = [(tx + 10, base), (tx + 34, base), (tx + 36, base - 26), (tx + 40, base - 26), (tx + 42, base),
           (first_token - 4, base)]
    a(f'<polyline points="{" ".join(f"{fmt(x)},{fmt(y)}" for x, y in pts)}" fill="none" '
      f'stroke="{c["crit"]}" stroke-width="1.5"/>')
    a(text(tx + 46, base - 18, "429 on α", "s", c["crit"]))
    a(text(tx + 92, base - 7, "reconnect on β", "s", c["warn"]))
    train = [(first_token - 4, base)]
    x = first_token
    while x + 8 < tx + tw - 10:
        train += [(x, base), (x + 1, base - 14), (x + 4, base - 14), (x + 5, base)]
        x += 9
    a(f'<polyline points="{" ".join(f"{fmt(px_)},{fmt(py_)}" for px_, py_ in train)}" fill="none" '
      f'stroke="{c["accent"]}" stroke-width="1.5"/>')
    a(text(tx + 10, ty + th - 8, "retry or fail over", "s", c["accent"]))
    a(text(tx + tw - 10, ty + th - 8, "failover blocked", "s", c["crit"], "end"))

    # edges
    def mid_y(n):
        return n["y"] + n["h"] / 2

    for src, dst in (("client", "guard"), ("guard", "alpha"), ("alpha", "breaker")):
        s, d = ns[src], ns[dst]
        tone = "crit" if dst == "breaker" else "muted"
        a(arrow(f"M{fmt(s['x'] + s['w'])},{fmt(mid_y(s))} H{fmt(d['x'] - 2)}", tone, c))
    br, be, co, al = ns["breaker"], ns["beta"], ns["consumer"], ns["alpha"]
    cx_b = br["x"] + br["w"] / 2
    a(arrow(f"M{fmt(cx_b)},{fmt(br['y'] + br['h'])} V{fmt(be['y'] - 2)}", "warn", c, dash=True))
    cx_a = al["x"] + al["w"] / 2
    a(arrow(f"M{fmt(cx_a)},{fmt(al['y'] + al['h'])} V{fmt(co['y'] - 2)}", "accent", c))
    a(text(cx_a + 6, al["y"] + al["h"] + 18, "200 stream", "s", c["muted"]))
    a(arrow(f"M{fmt(be['x'])},{fmt(mid_y(be))} H{fmt(co['x'] + co['w'] + 2)}", "warn", c))
    # fan-out bus
    a(f'<path d="M{fmt(cx_a)},{fmt(co["y"] + co["h"])} V{BUS_Y}" fill="none" stroke="{c["accent"]}" '
      f'stroke-width="1.25"/>')
    sinks = [ns["telemetry"], ns["lab"], ns["receipts"]]
    xs = [s["x"] + s["w"] / 2 for s in sinks]
    a(f'<path d="M{fmt(xs[0])},{BUS_Y} H{fmt(xs[-1])}" fill="none" stroke="{c["accent"]}" stroke-width="1.25"/>')
    for sx in xs:
        a(arrow(f"M{fmt(sx)},{BUS_Y} V{ROW3_Y - 2}", "accent", c))

    # nodes
    for n in ns.values():
        tone = c[n["tone"]]
        stroke = tone if n["tone"] in ("warn", "crit") else c["line"]
        fill = c["panel_hi"] if n.get("hi") else c["panel"]
        a(f'<g id="node-{n["id"]}">')
        a(f'<rect x="{fmt(n["x"])}" y="{n["y"]}" width="{fmt(n["w"])}" height="{n["h"]}" rx="{RADIUS}" '
          f'fill="{fill}" stroke="{stroke}" stroke-width="1"/>')
        a(f'<line x1="{fmt(n["x"] + RADIUS)}" y1="{n["y"] + 1.5}" x2="{fmt(n["x"] + n["w"] - RADIUS)}" '
          f'y2="{n["y"] + 1.5}" stroke="{c["rim"]}"/>')
        a(title_text(n["x"] + 12, n["y"] + 24, n["title"], c["ink"]))
        a(text(n["x"] + 12, n["y"] + 42, n["body"], "b", c["muted"]))
        a(text(n["x"] + 12, n["y"] + n["h"] - 13, n["mono"], "m",
               c["muted"] if n["tone"] == "muted" else tone))
        a("</g>")

    # footer: verified numbers straight from claims.json
    d = claims["display"]
    footer = (f"{d['eval_pass']} golden evals · {d['secret_leak_rate']} secret leak rate · "
              f"{d['policy_compliance']} policy compliance · cohort BSS {d['reference_bss']} "
              f"({d['reference_runs']} runs)")
    a(text(PAD_X, 412, footer, "m", c["ink"]))
    a("</svg>")
    return "\n".join(out) + "\n"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="fail if any committed SVG is missing or stale")
    args = parser.parse_args(argv)
    claims = load_claims()
    status = 0
    for theme, path in OUTPUTS.items():
        svg = render(theme, claims)
        rel = path.relative_to(ROOT).as_posix()
        if args.check:
            if not path.exists():
                print(f"FAIL: {rel} missing; run python scripts/generate_svg_diagram.py")
                status = 1
            elif path.read_text(encoding="utf-8") != svg:
                print(f"FAIL: {rel} is stale; run python scripts/generate_svg_diagram.py")
                status = 1
            else:
                print(f"OK: {rel} up to date ({len(svg)} bytes, {WIDTH}x{HEIGHT}, {theme})")
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(svg, encoding="utf-8")
        print(f"wrote {rel} ({len(svg)} bytes, {WIDTH}x{HEIGHT}, {theme})")
    return status


if __name__ == "__main__":
    sys.exit(main())
