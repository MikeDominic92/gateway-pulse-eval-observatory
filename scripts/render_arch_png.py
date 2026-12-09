#!/usr/bin/env python3
"""Rasterise docs/architecture{,-light}.svg to docs/arch-dark.png and docs/arch-light.png.

Renders in headless Chromium (Python Playwright) at 1.9x so each PNG is 1520px wide,
using the self-hosted Archivo / Public Sans / Roboto Mono variable WOFF2 files that the
frontend already installs from @fontsource-variable (run `npm ci` in frontend/ first).
No network access: fonts load from file:// URLs.

Usage:
    python scripts/generate_svg_diagram.py && python scripts/render_arch_png.py
    (if Chromium is missing: python3 -m playwright install chromium)
"""
from __future__ import annotations

import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
FONTS = ROOT / "frontend" / "node_modules" / "@fontsource-variable"
JOBS = [(DOCS / "architecture.svg", DOCS / "arch-dark.png"), (DOCS / "architecture-light.svg", DOCS / "arch-light.png")]
SCALE = 1.9
MAX_BYTES = 1_000_000

FACES = [
    ("Archivo", "archivo/files/archivo-latin-standard-normal.woff2", "font-stretch: 62% 125%;", None),
    ("Public Sans", "public-sans/files/public-sans-latin-wght-normal.woff2", "", None),
    ("Roboto Mono", "roboto-mono/files/roboto-mono-latin-wght-normal.woff2", "", None),
    ("Roboto Mono", "roboto-mono/files/roboto-mono-greek-wght-normal.woff2", "", "U+0370-03FF"),
]


def font_css() -> str:
    rules = []
    for family, rel, extra, urange in FACES:
        path = FONTS / rel
        if not path.is_file():
            raise SystemExit(f"missing font {path.relative_to(ROOT)}; run `npm ci` in frontend/ first")
        ur = f" unicode-range: {urange};" if urange else ""
        rules.append(f"@font-face {{ font-family: '{family}'; src: url('{path.as_uri()}') format('woff2'); "
                     f"font-weight: 100 900; {extra}{ur} }}")
    return "\n".join(rules)


def main() -> int:
    from playwright.sync_api import sync_playwright

    css = font_css()
    with sync_playwright() as pw, tempfile.TemporaryDirectory(prefix="gp-arch-") as tmp:
        browser = pw.chromium.launch()
        for svg_path, png_path in JOBS:
            svg = svg_path.read_text(encoding="utf-8").split("?>", 1)[1]
            html = Path(tmp) / f"{svg_path.stem}.html"
            html.write_text(f"<!doctype html><meta charset='utf-8'><style>{css}\n"
                            "html,body{margin:0;padding:0;background:transparent} svg{display:block}</style>"
                            f"{svg}", encoding="utf-8")
            page = browser.new_page(viewport={"width": 800, "height": 440}, device_scale_factor=SCALE)
            page.goto(html.as_uri())
            page.evaluate("document.fonts.ready")
            loaded = page.evaluate("[...document.fonts].filter(f => f.status === 'loaded').map(f => f.family)")
            for fam in ("Archivo", "Public Sans", "Roboto Mono"):
                if not any(fam in f for f in loaded):
                    raise SystemExit(f"font {fam} did not load; refusing to render a fallback face")
            page.locator("svg").screenshot(path=str(png_path), omit_background=False)
            page.close()
            size = png_path.stat().st_size
            print(f"wrote {png_path.relative_to(ROOT).as_posix()} ({size:,} bytes)")
            if size >= MAX_BYTES:
                print(f"FAIL: {png_path.name} is {size:,} bytes (limit {MAX_BYTES:,})")
                return 1
        browser.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
