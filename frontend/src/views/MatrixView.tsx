import { useEffect, useId, useState } from "react";
import { ArrowRight, Bolt, CircleDollarSign, Repeat2, Zap } from "lucide-react";
import { RETRY_CAP_OPTIONS, useApp, type SimConfig } from "../state/AppState";
import { Button, Card, CardHeader, EmptyState, Pill, Segmented, StatusDot, TickerCell, UiSelect, UiSwitch, cx, type Tone } from "../components/ui";
import { ReproKit } from "../components/ReproKit";
import { RUN_SHORTCUT } from "../components/TopBar";
import { fmtAction, fmtMs, fmtNum, fmtPct, fmtTime, fmtUsd } from "../lib/format";
import { fallbackFor, PROVIDER_LABELS, SCENARIO_LABELS } from "../lib/seed";
import type { CircuitState, ProviderId, ProviderRow, ProviderStatus, RoutingPolicy, ScenarioId } from "../lib/types";
import { PROVIDER_IDS, SCENARIO_IDS } from "../lib/types";

export const STATUS_TONE: Record<ProviderStatus, Tone> = { healthy: "pass", degraded: "warn", down: "block" };
export const CIRCUIT_TONE: Record<CircuitState, Tone> = { closed: "pass", half_open: "warn", open: "block" };
export const LAYER_LABEL: Record<string, string> = { client: "Client", gateway: "Gateway", upstream_provider: "Upstream Provider" };

function PercentileBar({ row, max }: { row: ProviderRow; max: number }) {
  const pct = (v: number) => `${Math.min(100, (v / max) * 100).toFixed(2)}%`;
  return (
    <div className="w-full min-w-28" aria-hidden="true">
      <div className="relative h-2 rounded-[1px] bg-inset">
        <div className="absolute inset-y-0 left-0 bg-p95" style={{ width: pct(row.p95_ms) }} />
        <div className="absolute inset-y-0 left-0 bg-action" style={{ width: pct(row.p50_ms) }} />
        <div className="absolute -inset-y-1 w-0.5 bg-ink" style={{ left: pct(row.p99_ms) }} />
      </div>
    </div>
  );
}

function LatencyTriplet({ row }: { row: ProviderRow }) {
  return (
    <span className="gp-readout whitespace-nowrap text-xs text-ink-2">
      <span className="font-semibold text-ink">{row.p50_ms.toFixed(1)}</span> / {row.p95_ms.toFixed(1)} / {row.p99_ms.toFixed(1)} ms
    </span>
  );
}

function ProviderMatrix({ rows }: { rows: ProviderRow[] }) {
  const max = Math.max(...rows.map((r) => r.p99_ms), 1) * 1.05;
  return (
    <Card aria-labelledby="matrix-title" data-testid="provider-matrix">
      <CardHeader
        id="matrix-title"
        title="Health & Latency Matrix"
        description="Is each provider up, how fast it answers, how often it is overloaded, and what it costs. Technical: circuit state, TTFT, P50/P95/P99, HTTP 429 rate."
        actions={
          <span className="flex items-center gap-3 text-xs text-ink-2">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-4 rounded-[1px] bg-action" aria-hidden="true" /> P50
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-4 rounded-[1px] bg-p95" aria-hidden="true" /> P95
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-3 w-0.5 bg-ink" aria-hidden="true" /> P99
            </span>
          </span>
        }
      />
      {/* Full-info provider cards below 1024px so phones and tablets never get clipped table columns */}
      <ul className="divide-y divide-line lg:hidden" aria-label="Provider matrix">
        {rows.map((r) => (
          <li
            key={r.provider_id}
            className="grid gap-x-6 gap-y-2 px-4 py-3 md:grid-cols-2"
            data-testid={`provider-card-${r.provider_id}`}
          >
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <span className="min-w-0">
                  <span className="block font-semibold text-ink">{r.display_name}</span>
                  <span className="block text-xs text-ink-3">{r.region}</span>
                </span>
                <span className="flex flex-wrap gap-1.5">
                  <Pill tone={STATUS_TONE[r.status]} dot>
                    {r.status}
                  </Pill>
                  <Pill tone={CIRCUIT_TONE[r.circuit_state]}>{r.circuit_state.replace("_", "-")}</Pill>
                </span>
              </div>
              <div className="space-y-1.5">
                <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
                  <span className="text-ink-3">Typical / Slow / Worst speed</span>
                  <LatencyTriplet row={r} />
                </p>
                <PercentileBar row={r} max={max} />
              </div>
            </div>
            <dl className="grid grid-cols-2 content-start gap-x-3 gap-y-1 text-xs md:gap-y-1.5">
              <dt className="text-ink-3" title="Time to first token (TTFT)">First word</dt>
              <dd className="text-right tabular-nums text-ink">{fmtMs(r.ttft_ms)}</dd>
              <dt className="text-ink-3" title="HTTP 429 rate">Overload errors</dt>
              <dd className={cx("text-right tabular-nums", r.rate_429 >= 0.15 ? "font-semibold text-block" : "text-ink")}>{fmtPct(r.rate_429)}</dd>
              <dt className="text-ink-3">Token burn</dt>
              <dd className="text-right tabular-nums text-ink">{fmtUsd(r.token_burn_usd)}</dd>
              <dt className="text-ink-3">Cost / 1M tokens</dt>
              <dd className="text-right tabular-nums text-ink">{fmtUsd(r.cost_per_1m_usd)}</dd>
              <dt className="text-ink-3">Requests</dt>
              <dd className="text-right tabular-nums text-ink">{fmtNum(r.request_count)}</dd>
            </dl>
          </li>
        ))}
      </ul>
      <div className="gp-scroll-x hidden lg:block">
        <table className="w-full min-w-[56rem] border-collapse text-sm" aria-label="Provider health and latency matrix">
          <thead>
            <tr className="border-b border-line text-left">
              {["Provider", "Status", "Auto-backup", "First word", "Typical / Slow / Worst", "Overload errors", "Token burn", "Cost / 1M", "Requests"].map((h) => (
                <th key={h} scope="col" className="gp-label whitespace-nowrap px-4 py-2 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.provider_id} className="border-b border-line last:border-b-0" data-testid={`provider-row-${r.provider_id}`}>
                <th scope="row" className="whitespace-nowrap px-4 py-3 text-left align-middle">
                  <span className="block font-semibold text-ink">{r.display_name}</span>
                  <span className="block text-xs font-normal text-ink-3">{r.region}</span>
                </th>
                <td className="px-4 py-3">
                  <Pill tone={STATUS_TONE[r.status]} dot>
                    {r.status}
                  </Pill>
                </td>
                <td className="px-4 py-3">
                  <Pill tone={CIRCUIT_TONE[r.circuit_state]} data-testid={`circuit-${r.provider_id}`}>
                    {r.circuit_state.replace("_", "-")}
                  </Pill>
                </td>
                <td className="gp-readout whitespace-nowrap px-4 py-3 text-ink">{fmtMs(r.ttft_ms)}</td>
                <td className="w-72 px-4 py-3">
                  <div className="flex flex-col gap-1.5">
                    <LatencyTriplet row={r} />
                    <PercentileBar row={r} max={max} />
                  </div>
                </td>
                <td className={cx("gp-readout px-4 py-3", r.rate_429 >= 0.15 ? "font-semibold text-block" : "text-ink")}>{fmtPct(r.rate_429)}</td>
                <td className="gp-readout px-4 py-3 text-ink">{fmtUsd(r.token_burn_usd)}</td>
                <td className="gp-readout px-4 py-3 text-ink">{fmtUsd(r.cost_per_1m_usd)}</td>
                <td className="gp-readout px-4 py-3 text-ink">{fmtNum(r.request_count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

type Verdict = { key: string; label: string; tone: Tone; text: string };

const UPSTREAM_SCENARIOS: ReadonlySet<ScenarioId> = new Set(["upstream_429_burst", "mid_stream_sse_eof", "ttft_edge_spike"]);

/** Pre-flight routing verdict from current telemetry and the operator's guard settings (recomputed on every change). */
function preflight(cfg: SimConfig, providers: ProviderRow[]): { verdicts: Verdict[]; cost: "within" | "reroute" | "block" | "alert" } {
  const row = providers.find((p) => p.provider_id === cfg.target);
  const gamma = providers.find((p) => p.provider_id === "provider-gamma");
  const fallback = fallbackFor(cfg.target);
  const price = row?.cost_per_1m_usd ?? 0;

  let breaker: Verdict;
  if (cfg.scenario === "client_schema_400") {
    breaker = { key: "breaker", label: "Breaker", tone: "pass", text: "Stays closed: client payload faults never trip it, no failover." };
  } else if (UPSTREAM_SCENARIOS.has(cfg.scenario)) {
    breaker =
      row?.circuit_state === "open"
        ? { key: "breaker", label: "Breaker", tone: "warn", text: `${cfg.target} already open; traffic fails over to ${fallback}.` }
        : {
            key: "breaker",
            label: "Breaker",
            tone: "warn",
            text: `${cfg.target} ${row?.circuit_state === "half_open" ? "half open" : "closed"}; this fault trips it and fails over to ${fallback}.`,
          };
  } else if (cfg.scenario === "gateway_timeout_504") {
    breaker = { key: "breaker", label: "Breaker", tone: "warn", text: `Gateway retries an alternate hop once, inside cap ${cfg.retryCap}.` };
  } else {
    breaker = cfg.guard
      ? { key: "breaker", label: "Breaker", tone: "warn", text: `Retry storm opens it; overflow moves to provider-gamma.` }
      : { key: "breaker", label: "Breaker", tone: "block", text: "Guard off: the retry storm keeps hitting the same upstream." };
  }

  let cost: "within" | "reroute" | "block" | "alert";
  let costVerdict: Verdict;
  const vs = `${fmtUsd(price)} vs ${fmtUsd(cfg.ceiling)} /1M`;
  if (price <= cfg.ceiling) {
    cost = "within";
    costVerdict = { key: "cost", label: "Cost guard", tone: "pass", text: `Within ceiling: list ${vs}.` };
  } else if (!cfg.guard) {
    cost = "alert";
    costVerdict = { key: "cost", label: "Cost guard", tone: "block", text: `Over ceiling (${vs}); guard off, alert only.` };
  } else if (gamma && gamma.cost_per_1m_usd <= cfg.ceiling && cfg.target !== "provider-gamma") {
    cost = "reroute";
    costVerdict = { key: "cost", label: "Cost guard", tone: "warn", text: `Over ceiling (${vs}); reroutes to provider-gamma at ${fmtUsd(gamma.cost_per_1m_usd)}.` };
  } else {
    cost = "block";
    costVerdict = { key: "cost", label: "Cost guard", tone: "block", text: `Over ceiling (${vs}) with no compliant lane; request blocked.` };
  }

  const retry: Verdict =
    cfg.scenario === "runaway_retry_cost_guard" && !cfg.guard
      ? { key: "retry", label: "Retry cap", tone: "block", text: `Cap ${cfg.retryCap} not enforced while the guard is off.` }
      : {
          key: "retry",
          label: "Retry cap",
          tone: cfg.retryCap >= 4 ? "warn" : "pass",
          text: `${cfg.retryCap} ${cfg.retryCap === 1 ? "retry" : "retries"} per provider, then fail over${cfg.retryCap >= 4 ? "; high caps multiply token spend" : ""}.`,
        };
  return { verdicts: [breaker, costVerdict, retry], cost };
}

function CeilingInput({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const id = useId();
  const errId = useId();
  const [draft, setDraft] = useState(value.toFixed(2));
  useEffect(() => setDraft(value.toFixed(2)), [value]);
  const n = Number(draft);
  const error = draft.trim() === "" || !Number.isFinite(n) || n <= 0 || n > 1000 ? "Enter a ceiling between 0.01 and 1000." : null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="gp-label">
        Cost ceiling ($/1M tokens)
      </label>
      <div className="relative">
        <span aria-hidden="true" className="gp-readout pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-ink-3">
          $
        </span>
        <input
          id={id}
          data-testid="sim-ceiling"
          type="number"
          inputMode="decimal"
          min={0.01}
          max={1000}
          step={0.25}
          value={draft}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errId : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            const v = Number(e.target.value);
            if (e.target.value.trim() !== "" && Number.isFinite(v) && v > 0 && v <= 1000) onCommit(v);
          }}
          onBlur={() => {
            if (error) setDraft(value.toFixed(2));
          }}
          className="gp-readout min-h-11 w-full rounded-m border border-control bg-card py-2 pl-6 pr-3 text-sm text-ink hover:bg-inset aria-[invalid]:border-block lg:min-h-10"
        />
      </div>
      {error ? (
        <p id={errId} className="text-xs font-medium text-block">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function FaultSimulator({ providers }: { providers: ProviderRow[] }) {
  const { profile, profileMeta, lastSimulation, setSelectedTraceId, setTab, simConfig, setSimConfig, simBusy, runSimulation, chain } = useApp();
  const sim = lastSimulation && lastSimulation.profile === profile ? lastSimulation : null;
  const { verdicts, cost } = preflight(simConfig, providers);
  const guard = sim?.guard_config ?? {
    enforce_cost_guard: simConfig.guard,
    max_cost_per_1m_usd: simConfig.ceiling,
    retry_cap: simConfig.retryCap,
  };

  return (
    <Card aria-labelledby="sim-title" data-testid="fault-simulator">
      <CardHeader
        id="sim-title"
        title="Fault Simulator"
        description="Inject a fault with your guard settings; matrix, failover log and cost alerts update live."
      />
      <div className="grid gap-3 p-4 sm:grid-cols-2">
        <UiSelect<ScenarioId>
          label="Fault scenario"
          testId="sim-scenario"
          value={simConfig.scenario}
          onChange={(v) => setSimConfig({ scenario: v })}
          options={SCENARIO_IDS.map((s) => ({ value: s, label: SCENARIO_LABELS[s], hint: s }))}
        />
        <UiSelect<ProviderId>
          label="Target provider"
          testId="sim-target"
          value={simConfig.target}
          onChange={(v) => setSimConfig({ target: v })}
          options={PROVIDER_IDS.map((p) => ({ value: p, label: PROVIDER_LABELS[p], hint: p }))}
        />
        <CeilingInput value={simConfig.ceiling} onCommit={(v) => setSimConfig({ ceiling: v })} />
        <Segmented<number>
          label="Max retry cap"
          testId="sim-retry-cap"
          value={simConfig.retryCap}
          onChange={(v) => setSimConfig({ retryCap: v })}
          options={RETRY_CAP_OPTIONS.map((n) => ({ value: n, label: String(n) }))}
        />
        <div className="sm:col-span-2">
          <UiSwitch
            checked={simConfig.guard}
            onChange={(v) => setSimConfig({ guard: v })}
            testId="sim-cost-guard"
            label="Enforce cost guard"
            description={`Profile default ${fmtUsd(profileMeta.budget_ceiling_usd_per_1m)}/1M · reroute or block above the ceiling`}
          />
        </div>

        <section
          aria-label="Pre-flight routing verdict"
          data-testid="preflight-verdict"
          data-cost-verdict={cost}
          className="rounded-m border border-line bg-inset sm:col-span-2"
        >
          <p className="border-b border-line px-3 py-1.5 text-xs font-medium text-ink-3">Pre-flight verdict for {simConfig.target}</p>
          <ul className="divide-y divide-line">
            {verdicts.map((v) => (
              <li key={v.key} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-2 px-3 py-1.5 text-[0.8125rem]" data-testid={`verdict-${v.key}`}>
                <span className="flex items-center gap-1.5 text-xs text-ink-3">
                  <StatusDot tone={v.tone} className="size-1.5" />
                  {v.label}
                </span>
                <span className="text-ink">{v.text}</span>
              </li>
            ))}
          </ul>
        </section>

        <Button
          variant="primary"
          className="sm:col-span-2"
          data-testid="simulate-btn"
          disabled={simBusy}
          aria-keyshortcuts="Meta+Enter Control+Enter"
          icon={<Zap size={16} aria-hidden="true" />}
          onClick={() => void runSimulation()}
        >
          {simBusy ? "Injecting fault" : "Inject Fault & Simulate"}
          <kbd className="gp-kbd ml-1 hidden sm:inline">{RUN_SHORTCUT}</kbd>
        </Button>
      </div>

      <div className="border-t border-line p-4" aria-live="polite">
        {sim ? (
          <div data-testid="sim-summary" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-ink">Result</p>
              <code className="text-xs tabular-nums text-ink-3">{sim.simulation_id}</code>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <div className="min-w-0">
                <dt className="text-xs text-ink-3">Trace</dt>
                <dd className="truncate font-code text-[0.8125rem] tabular-nums text-ink">{sim.trace.trace_id}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-3">HTTP status</dt>
                <dd className="gp-readout font-semibold text-ink">{sim.trace.http_status}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-ink-3">Fault code</dt>
                <dd className="break-words font-code text-[0.8125rem] text-ink">{sim.trace.fault_code}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-3">Attributed layer</dt>
                <dd>
                  <Pill tone="block" dot>
                    {LAYER_LABEL[sim.isolation_verdict.verdict]} · {fmtPct(sim.isolation_verdict.confidence, 0)}
                  </Pill>
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-ink-3">Retries</dt>
                <dd className="gp-readout text-ink" data-testid="sim-retries">
                  {sim.trace.retry_count} of cap {guard.retry_cap}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-ink-3">Ceiling</dt>
                <dd className="gp-readout text-ink">
                  {fmtUsd(guard.max_cost_per_1m_usd)}/1M {guard.enforce_cost_guard ? "enforced" : "alert only"}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-xs text-ink-3">Failover</dt>
                <dd className="text-ink">
                  {sim.failover_event ? (
                    <span className="tabular-nums">
                      {sim.failover_event.from_provider} → {sim.failover_event.to_provider} in {fmtMs(sim.failover_event.recovery_ms)} ·{" "}
                      <span className={cx("font-semibold", sim.failover_event.policy_compliant ? "text-pass" : "text-block")}>
                        {sim.failover_event.policy_compliant ? "policy compliant" : "policy violation"}
                      </span>
                    </span>
                  ) : (
                    <span>No failover: client faults must not trip the breaker (policy compliant).</span>
                  )}
                </dd>
              </div>
              {sim.cost_guard_alert ? (
                <div className="col-span-2">
                  <dt className="text-xs text-ink-3">Cost guard</dt>
                  <dd className="text-ink tabular-nums">
                    <Pill tone={sim.cost_guard_alert.severity === "critical" ? "block" : "warn"}>{sim.cost_guard_alert.severity}</Pill>{" "}
                    {fmtUsd(sim.cost_guard_alert.observed_cost_per_1m)} vs {fmtUsd(sim.cost_guard_alert.ceiling_cost_per_1m)} / 1M ·{" "}
                    {fmtAction(sim.cost_guard_alert.action_taken)}
                  </dd>
                </div>
              ) : null}
            </dl>
            <ReproKit
              testIdPrefix="sim-kit"
              ctx={{
                profile: profileMeta,
                trace: sim.trace,
                guard,
                verdict: sim.isolation_verdict,
                failover: sim.failover_event,
                costAlert: sim.cost_guard_alert,
                chainHead: chain?.head_hash ?? null,
              }}
            />
            <Button
              variant="soft"
              className="w-full sm:w-auto"
              data-testid="inspect-trace"
              icon={<ArrowRight size={16} aria-hidden="true" />}
              onClick={() => {
                setSelectedTraceId(sim.trace.trace_id);
                setTab("traces");
              }}
            >
              Inspect Trace & SSE Frames
            </Button>
          </div>
        ) : (
          <p className="text-sm text-ink-2">
            Set the guard, then inject. The isolation verdict, failover outcome and copyable repros appear here.
          </p>
        )}
      </div>
    </Card>
  );
}

function RoutingPolicies({ policies }: { policies: RoutingPolicy[] }) {
  return (
    <Card aria-labelledby="pol-title" data-testid="routing-policies">
      <CardHeader id="pol-title" title="Active Routing Policies" />
      <ul className="divide-y divide-line">
        {policies.map((p) => (
          <li key={p.id} className="px-4 py-2.5">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <Bolt size={14} aria-hidden="true" className="shrink-0 text-accent-ink" />
              {p.name}
            </p>
            <p className="mt-0.5 font-code text-xs text-ink-2">
              {p.primary_provider} → {p.fallback_provider}
            </p>
            <p className="font-code text-xs text-ink-3">
              breaker {fmtPct(p.breaker_threshold_429, 0)} · retry cap {p.retry_cap} · {fmtUsd(p.max_cost_per_1m_usd)}/1M
            </p>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function MatrixView() {
  const { data } = useApp();
  if (!data) return <EmptyState>Loading provider telemetry…</EmptyState>;
  const { summary, providers, failover_events, cost_guard_alerts, routing_policies } = data.matrix;
  return (
    <div className="space-y-4">
      <div
        role="group"
        aria-label="Gateway telemetry"
        className="grid grid-cols-2 gap-px overflow-hidden rounded-l border border-line bg-line shadow-raised sm:grid-cols-4 xl:grid-cols-7"
        data-testid="kpi-strip"
      >
        <TickerCell label="Typical speed" value={fmtMs(summary.global_p50_ms)} hint="P50" testId="kpi-p50" />
        <TickerCell label="Slow speed" value={fmtMs(summary.global_p95_ms)} hint="P95" testId="kpi-p95" />
        <TickerCell label="Worst speed" value={fmtMs(summary.global_p99_ms)} hint="P99" testId="kpi-p99" />
        <TickerCell
          label="Overload errors"
          hint="HTTP 429"
          value={fmtPct(summary.http_429_rate)}
          tone={summary.http_429_rate >= 0.1 ? "warn" : undefined}
          testId="kpi-429"
        />
        <TickerCell
          label="Backup switches OK"
          value={fmtPct(summary.failover_success_rate, 0)}
          tone={summary.failover_success_rate >= 1 ? "pass" : "block"}
          hint={`${failover_events.length} events compliant`}
          testId="kpi-failover"
        />
        <TickerCell label="24h Token Burn" value={fmtUsd(summary.projected_token_burn_usd)} hint="projected" testId="kpi-burn" />
        <TickerCell
          label="Auto-backups active"
          value={fmtNum(summary.active_circuit_breakers)}
          tone={summary.active_circuit_breakers > 0 ? "warn" : "pass"}
          hint={`cost guard ${summary.cost_guard_status.replace(/_/g, " ")}`}
          testId="kpi-breakers"
          className="col-span-2 xl:col-span-1"
        />
      </div>

      <ProviderMatrix rows={providers} />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="space-y-4">
          <FaultSimulator providers={providers} />
          <RoutingPolicies policies={routing_policies} />
        </div>
        <div className="space-y-4">
          <Card aria-labelledby="fo-title" data-testid="failover-log">
            <CardHeader id="fo-title" title="Recent Failover Events" actions={<Pill tone="pass">100% policy compliant</Pill>} />
            <ul className="divide-y divide-line">
              {failover_events.slice(0, 6).map((f) => (
                <li key={f.id} className="flex items-start gap-3 px-4 py-2.5">
                  <Repeat2 size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-accent-ink" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="min-w-0 text-sm text-ink">
                        <span className="font-semibold tabular-nums">{f.from_provider}</span> →{" "}
                        <span className="font-semibold tabular-nums">{f.to_provider}</span>
                      </p>
                      <Pill tone={f.policy_compliant ? "pass" : "block"} className="shrink-0">
                        {f.policy_compliant ? "compliant" : "violation"}
                      </Pill>
                    </div>
                    <p className="mt-0.5 text-sm text-ink-2">{f.trigger_reason}</p>
                    <p className="mt-0.5 break-words font-code text-xs text-ink-3">
                      {f.trace_id} · recovered in {fmtMs(f.recovery_ms)} · {fmtTime(f.created_at)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
          <Card aria-labelledby="cg-title" data-testid="cost-guard-alerts">
            <CardHeader id="cg-title" title="Cost-Guard Alerts" />
            <ul className="divide-y divide-line">
              {cost_guard_alerts.slice(0, 5).map((a) => (
                <li key={a.id} className="flex items-start gap-3 px-4 py-2.5">
                  <CircleDollarSign
                    size={16}
                    aria-hidden="true"
                    className={cx("mt-0.5 shrink-0", a.severity === "critical" ? "text-block" : a.severity === "warn" ? "text-warn" : "text-ink-3")}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="min-w-0 text-sm font-medium text-ink">
                        {a.rule_name} <span className="font-normal text-ink-2">· {a.provider_id}</span>
                      </p>
                      <Pill tone={a.severity === "critical" ? "block" : a.severity === "warn" ? "warn" : "neutral"} className="shrink-0">
                        {a.severity}
                      </Pill>
                    </div>
                    <p className="mt-0.5 text-sm text-ink-2">{fmtAction(a.action_taken)}.</p>
                    <p className="mt-0.5 font-code text-xs text-ink-3">
                      {fmtUsd(a.observed_cost_per_1m)} observed vs {fmtUsd(a.ceiling_cost_per_1m)} ceiling / 1M
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
