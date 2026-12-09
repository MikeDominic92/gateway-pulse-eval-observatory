import { useEffect, useMemo, useState } from "react";
import { useApp } from "../state/AppState";
import { api } from "../lib/api";
import { LOCK_SAMPLES, scanLockfile } from "../lib/supplyChain";
import { GLYPH } from "../lib/telemetry";
import { shortHash } from "../lib/format";
import type { Outage, ReproResponse } from "../lib/types";

const DEFAULT_HEADERS = ["authorization: Bearer sk-demo-7e1c9a0b2d4f6e8a1c3b", "x-request-id: req-or-repro-001", "cookie: session=demo-a8f9c0d1e2"].join("\n");

export function CopyButton({ text, label, testId }: { text: string; label: string; testId?: string }) {
  const [done, setDone] = useState<"idle" | "ok" | "fail">("idle");
  return (
    <button
      type="button"
      className="btn"
      data-testid={testId}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone("ok");
        } catch {
          setDone("fail");
        }
        window.setTimeout(() => setDone("idle"), 1600);
      }}
    >
      {done === "ok" ? "Copied" : done === "fail" ? "Copy blocked" : label}
    </button>
  );
}

function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.slice(0, 20000).split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    if (!/^[a-z0-9-]{1,64}$/.test(k)) continue;
    out[k] = line.slice(i + 1).trim().slice(0, 500);
  }
  return out;
}

function SupplyChain() {
  const { prefs, setLockfile } = useApp();
  const report = useMemo(() => scanLockfile(prefs.lockfile), [prefs.lockfile]);
  const tone = report.status === "COMPROMISED" ? "tag-solid-crit" : report.status === "AT RISK" ? "tag-solid-warn" : report.status === "CLEAN" ? "tag-solid-pass" : "";
  return (
    <section aria-labelledby="sc-title" className="stack" style={{ gap: 10 }}>
      <div className="section-head">
        <h2 id="sc-title">Supply-chain lockfile scanner</h2>
        <span className={`tag ${tone}`} data-testid="scan-status">
          {report.status}
        </span>
      </div>
      <p className="muted">
        Paste requirements.txt, uv.lock, poetry.lock or pyproject.toml. LiteLLM 1.82.7, 1.82.8 and 1.107.0 shipped a .pth startup hook that reads credentials on
        every Python start.
      </p>
      <div className="row" role="group" aria-label="Lockfile samples">
        {Object.entries(LOCK_SAMPLES).map(([k, s]) => (
          <button key={k} type="button" className="btn" onClick={() => setLockfile(s.text)} data-testid={`lock-sample-${k}`}>
            {s.label}
          </button>
        ))}
      </div>
      <label className="field" style={{ width: "100%" }}>
        <span>Lockfile or requirements</span>
        <textarea
          className="textarea"
          rows={7}
          value={prefs.lockfile}
          placeholder="litellm==1.82.8"
          spellCheck={false}
          autoComplete="off"
          onInput={(e) => setLockfile(e.currentTarget.value)}
          onChange={() => undefined}
          data-testid="lockfile-input"
        />
      </label>
      <div aria-live="polite" className="stack" style={{ gap: 8 }}>
        <p className="mono muted">
          {report.scannedLines} lines · {report.packagesSeen} package entries · {report.hits.length} litellm finding{report.hits.length === 1 ? "" : "s"}
        </p>
        {report.compromised || report.status === "AT RISK" ? (
          <div role="alert" className="stack" style={{ gap: 8 }} data-testid="scan-alert">
            {report.hits
              .filter((h) => h.severity !== "ok")
              .map((h, i) => (
                <div key={i} className="finding" data-sev={h.severity}>
                  <p>
                    <strong className={h.severity === "crit" ? "crit" : "over"}>{h.severity === "crit" ? "Compromised" : "At risk"}</strong> · line {h.line}:{" "}
                    <code>{h.source}</code>
                  </p>
                  <p className="muted">{h.message}</p>
                </div>
              ))}
            <ol style={{ margin: 0, paddingLeft: 18 }}>
              {report.advice.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ol>
          </div>
        ) : (
          report.hits.map((h, i) => (
            <div key={i} className="finding" data-sev="ok">
              <p>
                <strong className="ok">Clean</strong> · line {h.line}: <code>{h.source}</code>
              </p>
              <p className="muted">{h.message}</p>
            </div>
          ))
        )}
        {report.status === "NO LITELLM" && <p className="muted">No litellm entry found in the pasted text.</p>}
      </div>
    </section>
  );
}

function TraceRepro() {
  const { data, profile } = useApp();
  const traces = useMemo(() => (data?.traces.traces ?? []).filter((t) => t.fault_code).slice(0, 30), [data]);
  const [traceId, setTraceId] = useState<string>("");
  const [headers, setHeaders] = useState(DEFAULT_HEADERS);
  const [res, setRes] = useState<ReproResponse | null>(null);
  const id = traces.some((t) => t.trace_id === traceId) ? traceId : traces[0]?.trace_id ?? "";
  useEffect(() => {
    if (!id) return;
    let alive = true;
    void api.repro({ trace_id: id, profile, raw_headers: parseHeaders(headers) }).then((r) => alive && setRes(r));
    return () => {
      alive = false;
    };
  }, [id, profile, headers]);
  return (
    <section aria-labelledby="rp-title" className="stack" style={{ gap: 10 }}>
      <div className="section-head">
        <h2 id="rp-title">Scrubbed trace repro</h2>
        {res && (
          <span className={res.secret_leak_check === "PASS" ? "tag tag-pass" : "tag tag-crit"} data-testid="trace-leak-check">
            secret_leak_check: "{res.secret_leak_check}"
          </span>
        )}
      </div>
      <div className="row" style={{ alignItems: "flex-end" }}>
        <label className="field" style={{ flex: "1 1 220px" }}>
          <span>Faulted trace</span>
          <span className="select-wrap">
            <select className="select mono" value={id} onChange={(e) => setTraceId(e.target.value)} data-testid="repro-trace">
              {traces.map((t) => (
                <option key={t.trace_id} value={t.trace_id}>
                  {t.trace_id} · {GLYPH[t.provider_id]} · {t.fault_code}
                </option>
              ))}
            </select>
          </span>
        </label>
      </div>
      <label className="field" style={{ width: "100%" }}>
        <span>Raw headers to scrub (one per line)</span>
        <textarea className="textarea" rows={3} value={headers} spellCheck={false} autoComplete="off" onInput={(e) => setHeaders(e.currentTarget.value)} onChange={() => undefined} data-testid="repro-headers" />
      </label>
      {res && (
        <>
          <p className="mono muted">
            {res.scrubbed_headers_count} secret header{res.scrubbed_headers_count === 1 ? "" : "s"} scrubbed · suspect {GLYPH[res.suspect_provider]} vs control {GLYPH[res.primary_provider]} · python {res.python_line_count} lines
          </p>
          <div className="row">
            <CopyButton text={res.curl_command} label="Copy curl" />
            <CopyButton text={res.python_script} label="Copy Python" />
          </div>
          <pre className="code" tabIndex={0} aria-label="curl repro" data-testid="trace-curl">
            {res.curl_command}
          </pre>
          <pre className="code" tabIndex={0} aria-label="Python repro" data-testid="trace-python">
            {res.python_script}
          </pre>
        </>
      )}
    </section>
  );
}

function OutageCard({ o }: { o: Outage }) {
  const { approveOutage } = useApp();
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const decided = o.status === "approved" || o.status === "rejected";
  const decide = async (decision: "approved" | "rejected") => {
    const n = name.trim();
    if (n.length < 2 || n.length > 120) {
      setErr("Approver name must be 2 to 120 characters.");
      return;
    }
    setErr(null);
    setBusy(true);
    await approveOutage({ outage_id: o.id, approver_name: n, decision, notes: notes.slice(0, 600) });
    setBusy(false);
  };
  return (
    <article className="stack" style={{ gap: 8, padding: "12px 0", borderBottom: "1px solid var(--line-soft)" }} data-testid={`outage-${o.id}`}>
      <div className="section-head" style={{ marginBottom: 0 }}>
        <h3>{o.title}</h3>
        <span className="row" style={{ gap: 6 }}>
          <span className="tag">{o.severity}</span>
          <span className={decided ? (o.status === "approved" ? "tag tag-pass" : "tag tag-crit") : "tag tag-warn"} data-testid="outage-status">
            {o.status.replace(/_/g, " ")}
          </span>
          <span className="tag">external_send_blocked: {String(o.external_send_blocked)}</span>
        </span>
      </div>
      <p>{o.draft_brief}</p>
      <ul style={{ margin: 0, paddingLeft: 18 }} className="muted">
        {o.workaround_steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
      {decided ? (
        <p className="mono muted" data-testid="outage-receipt">
          {o.status} by {o.approved_by} · receipt {shortHash(o.receipt_hash)} · prev {shortHash(o.prev_receipt_hash)}
        </p>
      ) : (
        <div className="row" style={{ alignItems: "flex-end" }}>
          <label className="field" style={{ flex: "1 1 180px" }}>
            <span>Approver name</span>
            <input className="input" value={name} onInput={(e) => setName(e.currentTarget.value)} onChange={() => undefined} autoComplete="off" spellCheck={false} aria-invalid={err ? true : undefined} data-testid="approver-name" />
          </label>
          <label className="field" style={{ flex: "2 1 220px" }}>
            <span>Notes</span>
            <input className="input" value={notes} onInput={(e) => setNotes(e.currentTarget.value)} onChange={() => undefined} autoComplete="off" spellCheck={false} />
          </label>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide("approved")} data-testid="approve-brief">
            Sign &amp; approve
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void decide("rejected")}>
            Reject
          </button>
        </div>
      )}
      {err && (
        <p className="alert" role="alert">
          <strong>Cannot sign.</strong> {err}
        </p>
      )}
    </article>
  );
}

function OutageDesk() {
  const { data, chain, verifyChain } = useApp();
  const [checked, setChecked] = useState<string | null>(null);
  return (
    <section aria-labelledby="od-title" style={{ marginTop: 20, borderTop: "1px solid var(--line)", paddingTop: 14 }}>
      <div className="section-head">
        <h2 id="od-title">Human-signed outage brief desk</h2>
        <div className="row">
          <span className="mono muted" data-testid="chain-length">
            chain {chain?.chain_length ?? 0} receipts · head {shortHash(chain?.head_hash)}
          </span>
          <button
            type="button"
            className="btn"
            data-testid="verify-chain"
            onClick={async () => {
              const r = await verifyChain();
              setChecked(r.verified ? `Chain verified: ${r.chain_length} SHA-256 links intact.` : `Chain BROKEN at ${r.broken_links.join(", ")}.`);
            }}
          >
            Verify Chain
          </button>
        </div>
      </div>
      <p className="muted">Drafts never leave the browser: approving writes a SHA-256 receipt linked to the previous one and stores it in IndexedDB with strict durability.</p>
      {checked && (
        <p className="mono" aria-live="polite" data-testid="chain-result">
          {checked}
        </p>
      )}
      {(data?.outages.outages ?? []).map((o) => (
        <OutageCard key={o.id} o={o} />
      ))}
    </section>
  );
}

export function ReproView() {
  return (
    <div>
      <div className="context">
        <div className="context-lead">
          <h1>Repro &amp; supply-chain desk</h1>
          <p>Hand support a curl and a 20-line stdlib Python repro with every secret scrubbed, check the gateway's own dependency lock, and sign the outage brief.</p>
        </div>
      </div>
      <div className="repro">
        <SupplyChain />
        <TraceRepro />
      </div>
      <OutageDesk />
    </div>
  );
}
