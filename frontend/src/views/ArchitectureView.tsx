import claims from "../../../claims.json";
import { BROWSER_MODE } from "../lib/api";

const REPO = "https://github.com/MikeDominic92/gateway-pulse-eval-observatory";

interface Node {
  x: number;
  y: number;
  w: number;
  title: string;
  sub: string;
  tone?: "warn" | "crit";
}

const NODES: Node[] = [
  { x: 10, y: 100, w: 120, title: "Client", sub: "POST stream:true" },
  { x: 160, y: 100, w: 170, title: "Gateway cost guard", sub: "$/1M ceiling · retry cap" },
  { x: 360, y: 20, w: 170, title: "α attempt 1", sub: "429 · Retry-After: 2", tone: "crit" },
  { x: 360, y: 180, w: 170, title: "Circuit breaker", sub: "open α · pre-first-token", tone: "warn" },
  { x: 560, y: 100, w: 170, title: "Failover attempt 2", sub: "next healthy lane · 200" },
  { x: 760, y: 20, w: 190, title: "WHATWG §9.2 parser", sub: "TextDecoder stream:true" },
  { x: 760, y: 180, w: 190, title: "Telemetry + receipts", sub: "heatmap · BSS · SHA-256" },
];

const EDGES: Array<[number, number, string?]> = [
  [0, 1],
  [1, 2],
  [2, 3, "429"],
  [3, 4, "failover"],
  [4, 5],
  [5, 6],
];

function mid(n: Node, side: "l" | "r") {
  return { x: side === "l" ? n.x : n.x + n.w, y: n.y + 22 };
}

export function ArchitectureView() {
  return (
    <div>
      <div className="context">
        <div className="context-lead">
          <h1>Architecture &amp; proof</h1>
          <p>One request path, drawn the way the gateway walks it, and the numbers CI holds this repo to.</p>
        </div>
        <a className="btn" href={REPO} rel="noreferrer">
          Source on GitHub
        </a>
      </div>
      <section aria-labelledby="flow-title" style={{ marginTop: 14 }}>
        <div className="section-head">
          <h2 id="flow-title">Request path with pre-first-token failover</h2>
          <p>{BROWSER_MODE ? "browser engine build" : "dev build with FastAPI probe"}</p>
        </div>
        <div className="arch panel" style={{ padding: 12 }}>
          <svg viewBox="0 0 960 244" style={{ maxWidth: 1100, margin: "0 auto" }} role="img" aria-label="Client to gateway cost guard, attempt 1 on provider alpha returns 429, breaker opens, failover attempt on the next healthy lane streams to the WHATWG parser, which feeds telemetry, calibration and the SHA-256 receipt chain.">
            <defs>
              <marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                <path d="M0 0L8 4L0 8z" fill="var(--muted)" />
              </marker>
            </defs>
            {EDGES.map(([a, b, label]) => {
              const s = mid(NODES[a], "r");
              const e = mid(NODES[b], "l");
              const vertical = NODES[a].x === NODES[b].x;
              const d = vertical
                ? `M${NODES[a].x + NODES[a].w / 2} ${NODES[a].y + 44} V${NODES[b].y}`
                : `M${s.x} ${s.y} C${s.x + 18} ${s.y} ${e.x - 18} ${e.y} ${e.x - 2} ${e.y}`;
              return (
                <g key={`${a}-${b}`}>
                  <path d={d} fill="none" stroke="var(--muted)" strokeWidth="1.2" markerEnd="url(#arr)" strokeDasharray={label === "429" ? "4 3" : undefined} />
                  {label && (
                    <text className="sub" x={vertical ? NODES[a].x + NODES[a].w / 2 + 8 : (s.x + e.x) / 2 + 6} y={vertical ? (NODES[a].y + 44 + NODES[b].y) / 2 + 4 : (s.y + e.y) / 2 - 8}>
                      {label}
                    </text>
                  )}
                </g>
              );
            })}
            {NODES.map((n) => (
              <g key={n.title}>
                <rect x={n.x} y={n.y} width={n.w} height="44" rx="3" fill="var(--panel)" stroke={n.tone === "crit" ? "var(--crit)" : n.tone === "warn" ? "var(--warn)" : "var(--line)"} />
                <text x={n.x + 10} y={n.y + 19}>
                  {n.title}
                </text>
                <text className="sub" x={n.x + 10} y={n.y + 34}>
                  {n.sub}
                </text>
              </g>
            ))}
          </svg>
        </div>
      </section>
      <dl className="proof">
        <div>
          <dt>Golden evals</dt>
          <dd className="readout" data-claim="eval_pass">
            {claims.display.eval_pass}
          </dd>
        </div>
        <div>
          <dt>Wilson 95% CI</dt>
          <dd className="mono" data-claim="wilson_ci_95">
            {claims.display.wilson_ci_95}
          </dd>
        </div>
        <div>
          <dt>Secret header leak rate</dt>
          <dd className="readout" data-claim="secret_leak_rate">
            {claims.display.secret_leak_rate}
          </dd>
        </div>
        <div>
          <dt>Failover policy compliance</dt>
          <dd className="readout" data-claim="policy_compliance">
            {claims.display.policy_compliance}
          </dd>
        </div>
        <div>
          <dt>Reference cohort BSS</dt>
          <dd className="readout" data-claim="reference_bss">
            {claims.display.reference_bss} <span className="muted mono">over {claims.display.reference_runs} runs</span>
          </dd>
        </div>
        <div>
          <dt>Sanity vector BSS</dt>
          <dd className="readout" data-claim="sanity_bss">
            {claims.display.sanity_bss}
          </dd>
        </div>
      </dl>
      <section aria-labelledby="bound-title" style={{ marginTop: 16 }}>
        <h2 id="bound-title">What runs where</h2>
        <ul style={{ paddingLeft: 18, maxWidth: "80ch" }}>
          <li>This page: the in-browser engine with the same response shapes as the FastAPI contract, zero network calls (CSP connect-src 'self').</li>
          <li>SSE stream: a real ReadableStream through TextDecoder and a WHATWG §9.2 parser, cross-checked against eventsource-parser 4.1.3.</li>
          <li>State: localStorage gatewaypulse:v1:state for preferences, IndexedDB gatewaypulse-observatory-v1 for runs, engine snapshot and receipts.</li>
          <li>Repo: FastAPI, SQLite and PostgreSQL 16, pytest, the 50-case golden suite and the claims parity test that pins every number above.</li>
        </ul>
      </section>
    </div>
  );
}
