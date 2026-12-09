# DESIGN.md: GatewayPulse Visual, Interaction, and Accessibility Contract

## 1. Design Read: Dark-First Engineering Telemetry Observatory

GatewayPulse reads like a production gateway dashboard an on-call engineer keeps open all shift: graphite instrument panels, one marine cyan signal color, hairline rules, sharp corners, and monospace readouts that line up in columns. It is a working tool, not a showcase. **Dark Instrument Mode (`data-theme="dark"`) is the default on first load**; a WCAG 2.2 AA Light Mode is one click away in the top bar and persists via `localStorage` and `?theme=`.

**Explicit bans (`REFLEX = 0`):** no warm cream paper, no Inter, no soft consumer bubbles (`rounded-full` pills, 10px+ card radii), no floating KPI tiles, no glow or neon gradients, no glass behind reading text, no tracked uppercase eyebrows, no decorative round dots, no raw hex colors outside `tokens.json` and `tokens.css`, no punctuation dashes (em dash, en dash, spaced hyphen) in visible copy, and no demo-flavored chrome (target-company pills, seed eyebrows, "Live API" pills, tour buttons in the header).

## 2. Stack Lock

* React `19.3.1` + Vite `8.3.8` + TypeScript strict + Tailwind CSS `4.3.5`.
* Single headless primitive base: `@base-ui/react` (Tabs, Select, Popover, Dialog, Switch, RadioGroup). Never mix Radix or React Aria.
* Icons: `lucide-react`.
* Self-hosted variable fonts via `@fontsource-variable/*` (zero CDN requests), imported in `frontend/src/main.tsx`:
  * `--font-display: "Space Grotesk Variable", "Space Grotesk", system-ui, sans-serif;` brand, view titles, panel titles.
  * `--font-sans: "DM Sans Variable", "DM Sans", system-ui, sans-serif;` UI and prose.
  * `--font-mono: "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace;` every readout, latency, cost, trace id, hash, and code block.
* `tabular-nums` on every metric. `text-wrap: balance` on headings and `text-wrap: pretty` on prose.

## 3. Palette and Materiality (OKLCH, source of truth `tokens.json`)

| Role | Dark (default) | Light |
| :--- | :--- | :--- |
| Canvas | `oklch(0.132 0.010 248)` deep graphite | `oklch(0.980 0.003 235)` cool steel white |
| Panel | `oklch(0.168 0.011 248)` instrument panel | `oklch(1 0 0)` crisp white |
| Well (charts, traces, code) | `oklch(0.110 0.010 248)` | `oklch(0.962 0.004 235)` |
| Hairline border | `oklch(0.275 0.012 248)` | `oklch(0.870 0.008 235)` |
| Control border (>= 3:1) | `oklch(0.500 0.014 248)` | `oklch(0.600 0.012 240)` |
| Top rim | `oklch(1 0 0 / 0.07)` 1px inset | none |
| Accent | `oklch(0.665 0.140 218)` marine cyan | `oklch(0.455 0.135 222)` deep cyan |
| Text on accent | `oklch(0.135 0.012 248)` (7.0:1) | `oklch(0.995 0.002 235)` (6.5:1) |

Status colors (pass, warn, block) each ship a foreground and a tinted background that clear 4.5:1 together in both themes. Corners are sharp telemetry corners: `--radius-sm: 3px`, `--radius-md: 4px`, `--radius-lg: 6px`. Status markers are 6px squares with a text label beside them; color is never the only signal.

**Materials:** panels are matte and opaque with a 1px hairline and (dark only) a 1px top rim. The sticky chrome is the only translucent surface (8px blur, opaque under `prefers-reduced-transparency`). Popovers and drawers use `--shadow-pop`.

## 4. Layout Contract

1. **Single-bar chrome.** Left: brand mark and the Profile selector. Right: one quiet `Lab & Evals` utility popover (Eval Suite 50/50, 90s Guided Tour, Reset Workspace, runtime and seed status) and the theme toggle. Below it, a razor-thin underline tab strip: `Provider Matrix`, `SSE & Fault Isolator`, `Eval & Calibration`, `Repro & Outage Desk`, `Architecture`.
2. **Telemetry ticker.** One 1px-bordered instrument bar with hairline-separated cells (`Global P50`, `Global P95`, `Global P99`, `HTTP 429 Rate`, `Failover Policy`, `24h Token Burn`, `Active Breakers`), mono readouts, status color only on values that need action.
3. **No disclaimer footer.** Seed and synthetic-data notes live in the `Lab & Evals` popover.

## 5. Operator Workflow Contract

* **Fault simulator controls:** scenario, target provider, cost guard switch, **Cost Ceiling ($/1M tokens)**, and **Max Retry Cap (1 to 4)**. A pre-flight routing verdict (breaker, cost guard, retry policy) recomputes on every change before the fault is injected.
* **Copyable developer repros** in the simulator result and in the Repro & Outage Desk: `Copy cURL Repro`, `Copy Python SDK Snippet`, `Copy Status Update`, `Export Trace JSON` (trace plus SHA-256 digest receipt). Every button confirms inline with `Copied` or `Exported`.
* **Keyboard:** `Cmd/Ctrl+Enter` injects and runs the active fault simulation from anywhere outside a form; `Escape` closes popovers and drawers.

## 6. Accessibility Floor (`FLOOR = 0`)

WCAG 2.2 AA `>= 4.5:1` text and `>= 3:1` UI contrast in Dark and Light; `>= 44x44px` touch targets at mobile widths; zero horizontal overflow at `320x728`, `390x844`, `768x1024`, `1440x900`; zero clipped header controls; visible `:focus-visible` rings on every control; full `prefers-reduced-motion` support; zero console errors.
