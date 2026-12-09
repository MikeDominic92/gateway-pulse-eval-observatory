# GatewayPulse design system

## Read

A precision signal oscilloscope for LLM traffic. Obsidian bezel, one phosphor emerald trace colour, amber for faults, rose for dropped streams and open circuits. Readouts line up in tabular mono columns with explicit units (`ms`, `tok/s`, `$/1M`). Dark is the default; light is a daylight bench mode. Source of truth for every value below: [`tokens.json`](./tokens.json) (W3C DTCG 2025.10).

## Type

| Role | Family | Setting |
| :--- | :--- | :--- |
| Display: readout titles, panel and view titles | Archivo (variable) | weight 600, `font-variation-settings: "wdth" 110`, tracking `-0.01em` |
| Body: controls and explanations | Public Sans (variable) | 13px to 13.5px, line height 1.45 |
| Mono: SSE frames, percentiles, Brier and Wilson math, repros | Roboto Mono (variable) | 12px, `font-variant-numeric: tabular-nums`, always with a unit label |

All three are self-hosted from `@fontsource-variable` (latin WOFF2, `font-display: swap`). No CDN requests. Headlines use one family; emphasis comes from size and weight. No uppercase letter-spaced mono kickers above headings.

## Colour

| Token | Dark (default) | Light |
| :--- | :--- | :--- |
| `--bg` | `#070B12` | `#F1F5F9` |
| `--bezel` | `#0E1522` | `#E2E8F0` |
| `--panel` | `#162033` | `#FFFFFF` |
| `--panel-hi` | `#1D2A42` | `#F8FAFC` |
| `--line` (hairline) | `#2B3A55` | `#CBD5E1` |
| `--ink` | `#E8EFFA` (17.04:1 on bg) | `#0F172A` (16.30:1) |
| `--muted` | `#93A3BC` (7.70:1) | `#475569` (6.92:1) |
| `--accent` | `#34D399` (10.25:1), button text `#070B12` | `#047857` (5.01:1), button text `#FFFFFF` (5.48:1) |
| `--warn` | `#F59E0B` (9.18:1) | `#B45309` (4.58:1) |
| `--crit` | `#FB7185` (7.32:1) | `#BE123C` (5.74:1) |
| `--grid` | `rgba(52, 211, 153, 0.14)` | `rgba(4, 120, 87, 0.12)` |

Ratios are WCAG 2.x against `--bg`. In light mode `--accent` and `--warn` drop below 4.5:1 on `--bezel`, so coloured text in the bezel bar uses `--ink` with a coloured status lamp beside it. Colour is never the only signal: every lamp has a text label.

One accent. No gradients, no purple or indigo, no glow, no blurred orbs. The `--grid` graticule (50px) sits only inside chart canvases.

## Surfaces

- **Bevel.** 3px radius everywhere. Elevated panels carry `inset 0 1px 0 oklch(1 0 0 / 0.08)` as a top specular edge. Dark mode has no drop shadows; depth comes from the `bg → bezel → panel → panel-hi` ladder.
- **Glass.** Only on the 44px bezel bar, the SSE dock header and popovers. Never behind tables, frames, traces or prose. `prefers-reduced-transparency: reduce` swaps it for opaque `--bezel`.
- **Hairlines.** Groups separate with 1px `--line` rules and whitespace, not nested cards.

## Layout

1. **44px bezel bar.** Provider health dots, preset selector, `Simulate 429 Failover (Ctrl+Enter)` as the single accent button, mode pills (`Telemetry Matrix`, `Attempt Waterfall`, `Wilson & BSS Lab`, `Repro & Supply-Chain`) and one `Lab & Evals` popover.
2. **Full-bleed deck.** Telemetry Matrix pairs the latency density heatmap (with BubbleUp selection vs baseline bars) with the provider health and cost-guard matrix (`TTFT`, `P50/P95/P99`, `429%`, `Circuit`, `$/1M`).
3. **Bottom SSE dock.** Resizable. Raw `text/event-stream` bytes, inter-frame gap timers, five fault knobs, and the `CLIENT | GATEWAY | UPSTREAM` verdict with `aria-live="polite"`.
4. **Honest footer text** in the DOM: runs locally in your browser, synthetic seed 20261207, state persists in this browser profile until reset or evicted, full FastAPI + PostgreSQL 16 stack in the repo.

## Motion

- Mode switches are instant (`0ms`).
- Interactive transitions are `150ms cubic-bezier(0.23, 1, 0.32, 1)` on opacity, colour and translate only; never `transition: all`.
- `:active` sinks 1px; no `scale()` on wide buttons.
- Status lamps animate only for live, changing states. A static state never blinks.
- The heatmap crosshair is a crisp 1px line under a fine pointer only; touch never hijacks scroll.
- `prefers-reduced-motion: reduce` freezes the trace sweep to a single static frame and removes every transition.

## Accessibility floor

- axe (`wcag2a`, `wcag2aa`, `wcag22aa`) reports zero violations at 360, 390 and 1440 px widths.
- Targets at least 24 by 24 px (44 by 44 on touch). `100svh`, never `100vh`. `scroll-margin-top` clears the bezel bar.
- Every parser and calculator input binds `onInput`, with `spellcheck={false}` and `autoComplete="off"`.
