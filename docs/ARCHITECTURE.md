# ARCHITECTURE.md: GatewayPulse System Architecture

```mermaid
flowchart LR
    A["Fault Simulator (OpenRouter / Deepgram / Talkdesk)"] --> B["Gateway Cost Guard and Circuit Breaker"]
    B --> C["Provider Alpha (Primary)"]
    B --> D["Provider Beta (Fallback)"]
    B --> E["Provider Gamma (Low-Cost)"]
    C --> F["SSE Frame and HTTP Trace Collector"]
    D --> F
    E --> F
    F --> G["3-Way Fault Isolator (Client vs Gateway vs Upstream)"]
    F --> H["Statistical Eval Calibrator (BSS and Wilson 95% CI)"]
    G --> I["20-Line Python Repro and Human-Signed Outage Desk"]
    H --> I
```

## Offline SVG and HR Executive Showcase Card

* `scripts/generate_svg_diagram.py` generates crisp offline `docs/architecture.svg` (zero external CDN fonts or scripts).
* The frontend embeds an interactive **Architecture and Proof Graph** tab displaying live flow inspection, eval pass metrics, and a downloadable SVG/PNG architecture card (`docs/architecture-card.png`) ready for executive cover letters and HR direct messages.
