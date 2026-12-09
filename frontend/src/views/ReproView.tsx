import { useEffect, useId, useMemo, useState } from "react";
import { BadgeCheck, FileCode2, Fingerprint, Lock, PenLine, ShieldCheck, ShieldOff } from "lucide-react";
import { useApp } from "../state/AppState";
import { api } from "../lib/api";
import { useToast } from "../components/Toast";
import { Button, Card, CardHeader, CodeBlock, CopyButton, EmptyState, Pill, UiSelect, UiSwitch, cx } from "../components/ui";
import { ReproKit } from "../components/ReproKit";
import { fmtTime, shortHash } from "../lib/format";
import type { IsolationVerdict, Outage, ReproResponse } from "../lib/types";
import type { ReproContext } from "../lib/repro";

// Obviously fake demo credentials used only to prove live redaction. Never real secrets.
const TEST_SECRET_HEADERS: Record<string, string> = {
  Authorization: "Bearer demo-token-1234567890",
  "X-API-Key": "sk-demo-key-0000",
  Cookie: "session=demo-cookie-4242",
};

const DEFAULT_APPROVER = "On-Call SRE (sre.lead@observatory.example)";
const SAFE_EMAIL = /^[^@\s()]+@[^@\s()]+\.(example|invalid)$/i;

function validateApprover(name: string): string | null {
  const v = name.trim();
  if (v.length < 3) return "Approver name is required.";
  const emails = v.match(/[^\s()<>]+@[^\s()<>]+/g) ?? [];
  if (emails.some((e) => !SAFE_EMAIL.test(e))) return "Only RFC 2606 .example or .invalid email domains are allowed.";
  return null;
}

function ReproExporter() {
  const { data, profile, profileMeta, selectedTraceId, simConfig, lastSimulation, chain } = useApp();
  const toast = useToast();
  const traces = useMemo(() => data?.traces.traces ?? [], [data]);
  const options = useMemo(() => {
    const faulty = traces.filter((t) => t.fault_code !== null || t.trace_id === selectedTraceId).slice(0, 24);
    return faulty.map((t) => ({ value: t.trace_id, label: t.trace_id, hint: `${t.fault_code ?? "baseline"} · HTTP ${t.http_status}` }));
  }, [traces, selectedTraceId]);
  const [traceId, setTraceId] = useState<string>(selectedTraceId ?? options[0]?.value ?? "");
  const [inject, setInject] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReproResponse | null>(null);
  const [verdict, setVerdict] = useState<IsolationVerdict | null>(null);

  useEffect(() => {
    if (selectedTraceId) setTraceId(selectedTraceId);
  }, [selectedTraceId]);

  useEffect(() => {
    if (!options.some((o) => o.value === traceId) && options[0]) setTraceId(options[0].value);
    setResult((r) => (r && r.trace_id === traceId ? r : null));
  }, [options, traceId]);

  // Isolation verdict for the selected trace feeds the status update and trace export.
  useEffect(() => {
    let alive = true;
    setVerdict(null);
    if (!traceId) return;
    api
      .isolate(traceId)
      .then((v) => {
        if (alive) setVerdict(v);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [traceId]);

  const kitCtx = useMemo<ReproContext | null>(() => {
    const trace = traces.find((t) => t.trace_id === traceId);
    if (!trace || !data) return null;
    const sim = lastSimulation && lastSimulation.trace.trace_id === trace.trace_id ? lastSimulation : null;
    return {
      profile: profileMeta,
      trace,
      guard: sim?.guard_config ?? {
        enforce_cost_guard: simConfig.guard,
        max_cost_per_1m_usd: simConfig.ceiling,
        retry_cap: simConfig.retryCap,
      },
      verdict: sim?.isolation_verdict ?? verdict,
      failover: sim?.failover_event ?? data.matrix.failover_events.find((f) => f.trace_id === trace.trace_id) ?? null,
      costAlert: sim?.cost_guard_alert ?? null,
      outage: trace.fault_code ? data.outages.outages.find((o) => o.affected_provider === trace.provider_id) ?? null : null,
      chainHead: chain?.head_hash ?? null,
    };
  }, [traces, traceId, data, lastSimulation, profileMeta, simConfig, verdict, chain]);

  return (
    <Card aria-labelledby="repro-title" data-testid="repro-exporter">
      <CardHeader
        id="repro-title"
        eyebrow="POST /api/repro/export"
        title="Scrubbed Repro Exporter"
        description="One-click developer repros for a trace, plus a scrubbed curl -v and 20-line Python A/B probe."
      />
      <div className="grid gap-3 p-4 md:grid-cols-2">
        <UiSelect label="Trace to reproduce" testId="repro-trace" value={traceId} onChange={setTraceId} options={options} />
        <div className="flex min-w-0 flex-col gap-1">
          <span className="gp-label">Guard settings from Fault Simulator</span>
          <p className="gp-readout flex min-h-11 items-center rounded-m border border-line bg-inset px-3 text-[0.8125rem] text-ink-2 lg:min-h-10">
            cap {kitCtx?.guard.retry_cap ?? simConfig.retryCap} · ${(kitCtx?.guard.max_cost_per_1m_usd ?? simConfig.ceiling).toFixed(2)}/1M ·{" "}
            {(kitCtx?.guard.enforce_cost_guard ?? simConfig.guard) ? "enforced" : "alert only"}
          </p>
        </div>
        <ReproKit testIdPrefix="desk-kit" ctx={kitCtx} className="md:col-span-2" />
        <div className="border-t border-line pt-3 md:col-span-2">
          <p className="text-sm font-semibold text-ink">Scrubbed A/B probe</p>
          <p className="text-xs text-ink-3">Replays the trace with dummy secrets injected to prove header redaction.</p>
        </div>
        <UiSwitch
          checked={inject}
          onChange={setInject}
          testId="repro-secret-toggle"
          label="Inject test secret headers"
          description="Dummy Bearer / API key / cookie to prove redaction"
        />
        {inject ? (
          <div className="rounded-m border border-line bg-inset px-3 py-2 md:col-span-2">
            <p className="gp-label">Raw headers before scrubbing (dummy values)</p>
            <ul className="mt-1 space-y-0.5 font-code text-xs text-ink-2">
              {Object.entries(TEST_SECRET_HEADERS).map(([k, v]) => (
                <li key={k} className="break-all">
                  {k}: {v}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <Button
          variant="primary"
          className="md:col-span-2"
          data-testid="repro-generate"
          disabled={busy || !traceId}
          icon={<FileCode2 size={16} aria-hidden="true" />}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await api.repro({ trace_id: traceId, profile, raw_headers: inject ? TEST_SECRET_HEADERS : undefined });
              setResult(r);
              toast.push(`Scrubbed repro generated · ${r.scrubbed_headers_count} secrets redacted · leak check ${r.secret_leak_check}`, "pass");
            } finally {
              setBusy(false);
            }
          }}
        >
          Generate Scrubbed Repro
        </Button>
      </div>
      {result ? (
        <div className="space-y-4 border-t border-line p-4" data-testid="repro-result">
          <div className="flex flex-wrap gap-2">
            <Pill tone={result.secret_leak_check === "PASS" ? "pass" : "block"} dot data-testid="leak-check">
              Secret Header Leak Check: {result.secret_leak_check} ({result.secret_leak_check === "PASS" ? "0 leaks" : "leak detected"})
            </Pill>
            <Pill tone="accent">{result.scrubbed_headers_count} headers scrubbed</Pill>
            <Pill tone="neutral" data-testid="python-lines">
              {result.python_line_count}-line Python
            </Pill>
            <Pill tone="neutral">
              {result.primary_provider} vs {result.suspect_provider}
            </Pill>
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink">curl -v reproduction</h3>
              <CopyButton text={result.curl_command} label="Copy curl command" testId="copy-curl" />
            </div>
            <CodeBlock code={result.curl_command} label="Scrubbed curl command" testId="repro-curl" />
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink">20-Line Zero-Dependency Python A/B Probe</h3>
              <CopyButton text={result.python_script} label="Copy Python probe" testId="copy-python" />
            </div>
            <CodeBlock code={result.python_script} label="Scrubbed Python A/B probe" testId="repro-python" />
          </div>
        </div>
      ) : null}
    </Card>
  );
}

function OutageDesk() {
  const { data, refreshProfile, refreshChain } = useApp();
  const toast = useToast();
  const outages = data?.outages.outages ?? [];
  const [selectedId, setSelectedId] = useState<string>(outages[0]?.id ?? "");
  const [approver, setApprover] = useState(DEFAULT_APPROVER);
  const [notes, setNotes] = useState("Verified fallback headroom and approved the enterprise workaround brief. Internal publication only.");
  const [busy, setBusy] = useState(false);
  const approverId = useId();
  const notesId = useId();
  const errId = useId();

  useEffect(() => {
    if (!outages.some((o) => o.id === selectedId) && outages[0]) setSelectedId(outages[0].id);
  }, [outages, selectedId]);

  const outage: Outage | undefined = outages.find((o) => o.id === selectedId) ?? outages[0];
  const error = validateApprover(approver);
  if (!outage) return <EmptyState>No outage scenarios for this profile.</EmptyState>;
  const approved = outage.status === "approved";

  return (
    <Card aria-labelledby="outage-title" data-testid="outage-desk">
      <CardHeader
        id="outage-title"
        title="Enterprise Outage Approval Desk"
        description="Draft enterprise status brief with workaround; nothing leaves this machine without a signed receipt."
      />
      <div
        className="mx-4 mt-4 flex items-start gap-3 rounded-m border border-transparent bg-warn-bg px-3 py-2.5"
        data-testid="guardrail-banner"
        role="note"
      >
        <ShieldOff size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-warn" />
        <p className="text-sm text-warn">
          <span className="font-semibold">Zero Autonomous External Send.</span> Approval creates a local SHA-256 signed receipt only; customer
          delivery stays a human action outside GatewayPulse.
        </p>
      </div>
      <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
        <ul className="space-y-2" aria-label="Outage scenarios">
          {outages.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                aria-pressed={o.id === outage.id}
                data-testid={`outage-item-${o.id}`}
                onClick={() => setSelectedId(o.id)}
                className={cx(
                  "gp-press flex min-h-11 w-full cursor-pointer flex-col items-start gap-1 rounded-m border px-3 py-2 text-left",
                  o.id === outage.id ? "border-transparent bg-accent-soft" : "border-line bg-card hover:bg-inset",
                )}
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="font-code text-xs font-semibold text-ink">{o.id}</span>
                  <Pill tone={o.status === "approved" ? "pass" : "warn"}>{o.status === "approved" ? "approved" : "pending"}</Pill>
                </span>
                <span className="text-sm font-medium leading-snug text-ink">{o.title}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={outage.severity === "sev1" || outage.severity === "sev2" ? "block" : "warn"}>{outage.severity.toUpperCase()}</Pill>
            <Pill tone="neutral">
              {outage.affected_provider} → {outage.workaround_provider}
            </Pill>
            <Pill tone={approved ? "pass" : "warn"} dot data-testid="outage-status">
              {approved ? "Approved & signed" : "Draft pending approval"}
            </Pill>
          </div>
          <section aria-label="Customer impact">
            <p className="gp-label">Customer impact</p>
            <p className="mt-1 text-sm text-ink">{outage.customer_impact}</p>
          </section>
          <section aria-label="Draft enterprise status brief" className="rounded-m border border-line bg-inset p-3">
            <p className="gp-label">Draft enterprise status brief</p>
            <p className="mt-1 text-sm leading-relaxed text-ink">{outage.draft_brief}</p>
          </section>
          <section aria-label="Immediate fallback workaround">
            <p className="gp-label">Immediate fallback workaround</p>
            <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm text-ink">
              {outage.workaround_steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </section>

          {approved ? (
            <div className="rounded-m border border-line bg-pass-bg px-4 py-3" data-testid="approval-receipt">
              <p className="flex items-center gap-2 text-sm font-semibold text-pass">
                <BadgeCheck size={16} aria-hidden="true" /> Signed by {outage.approved_by}
              </p>
              <p className="mt-1 break-all font-code text-xs tabular-nums text-pass">receipt {outage.receipt_hash}</p>
              <p className="font-code text-xs tabular-nums text-pass">at {outage.approved_at ? fmtTime(outage.approved_at) : "n/a"}</p>
            </div>
          ) : (
            <form
              className="grid gap-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (error) return;
                setBusy(true);
                try {
                  const res = await api.approve({ outage_id: outage.id, approver_name: approver, decision: "approved", notes });
                  await Promise.all([refreshProfile(), refreshChain()]);
                  toast.push(`Outage brief signed · receipt #${res.receipt.seq} ${res.receipt.receipt_hash.slice(0, 12)}…`, "pass");
                } finally {
                  setBusy(false);
                }
              }}
            >
              <div className="grid gap-1">
                <label htmlFor={approverId} className="gp-label">
                  Approver name
                </label>
                <input
                  id={approverId}
                  data-testid="approver-input"
                  value={approver}
                  onChange={(e) => setApprover(e.target.value)}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errId : undefined}
                  autoComplete="off"
                  className="min-h-11 w-full rounded-m border border-control bg-card px-3 text-sm text-ink"
                />
                {error ? (
                  <p id={errId} className="text-xs font-medium text-block">
                    {error}
                  </p>
                ) : null}
              </div>
              <div className="grid gap-1">
                <label htmlFor={notesId} className="gp-label">
                  Decision notes
                </label>
                <textarea
                  id={notesId}
                  data-testid="approval-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={3}
                  className="min-h-11 w-full rounded-m border border-control bg-card px-3 py-2 text-sm text-ink"
                />
              </div>
              <Button type="submit" variant="primary" data-testid="approve-btn" disabled={busy || Boolean(error)} icon={<PenLine size={16} aria-hidden="true" />}>
                Sign & Approve Outage Brief
              </Button>
            </form>
          )}
        </div>
      </div>
    </Card>
  );
}

function ReceiptLedger() {
  const { chain, refreshChain } = useApp();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const receipts = chain?.receipts ?? [];
  return (
    <Card aria-labelledby="ledger-title" data-testid="receipt-ledger">
      <CardHeader
        id="ledger-title"
        eyebrow="GET /api/receipts/verify"
        title="Tamper-Evident SHA-256 Receipt Chain"
        actions={
          <>
            {chain ? (
              <Pill tone={chain.verified ? "pass" : "block"} dot data-testid="chain-status" data-verified={String(chain.verified)}>
                {chain.verified ? "VERIFIED" : "BROKEN"} · {chain.chain_length} receipts
              </Pill>
            ) : null}
            <Button
              variant="secondary"
              data-testid="verify-chain"
              disabled={busy}
              icon={<ShieldCheck size={16} aria-hidden="true" />}
              onClick={async () => {
                setBusy(true);
                try {
                  const v = await refreshChain();
                  toast.push(
                    v.verified ? `SHA-256 chain verified · ${v.chain_length} receipts · 0 broken links` : `Chain broken at ${v.broken_links.length} link(s)`,
                    v.verified ? "pass" : "warn",
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              Verify SHA-256 Chain
            </Button>
          </>
        }
      />
      <ol className="divide-y divide-line" aria-label="Receipt chain ledger">
        {receipts
          .slice()
          .reverse()
          .map((r) => (
            <li key={r.receipt_id} className="grid gap-1 px-4 py-2.5 sm:grid-cols-[3rem_minmax(0,1fr)_minmax(0,1.3fr)] sm:items-center sm:gap-3">
              <span className="font-code text-sm font-semibold tabular-nums text-ink">#{r.seq}</span>
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-code text-xs font-semibold text-ink">{r.outage_id}</span>
                  <Pill tone={r.decision === "approved" || r.decision === "attested" ? "pass" : "warn"}>{r.decision}</Pill>
                  <Lock size={12} aria-label="external send blocked" className="text-ink-3" />
                </span>
                <span className="block truncate text-xs text-ink-3">{r.approver_name}</span>
              </span>
              <span className="min-w-0 font-code text-xs tabular-nums text-ink-2">
                <span className="flex items-center gap-1.5">
                  <Fingerprint size={12} aria-hidden="true" className="shrink-0 text-accent-ink" />
                  <span className="truncate">
                    {shortHash(r.prev_receipt_hash, 8)} → <span className="font-semibold text-ink">{shortHash(r.receipt_hash, 12)}</span>
                  </span>
                </span>
              </span>
            </li>
          ))}
      </ol>
      {chain ? (
        <p className="border-t border-line px-4 py-2.5 font-code text-xs tabular-nums text-ink-3">
          genesis {shortHash(chain.genesis_hash, 8)} · head <span className="break-all text-ink-2">{chain.head_hash}</span>
        </p>
      ) : null}
    </Card>
  );
}

export function ReproView() {
  const { data } = useApp();
  if (!data) return <EmptyState>Loading repro & outage desk…</EmptyState>;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <div className="min-w-0 space-y-4">
        <ReproExporter />
        <ReceiptLedger />
      </div>
      <div className="min-w-0">
        <OutageDesk />
      </div>
    </div>
  );
}
