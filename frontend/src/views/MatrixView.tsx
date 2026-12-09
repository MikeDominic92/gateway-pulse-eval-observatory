import { useEffect, useState } from "react";
import { ArrowRight, Bolt, CircleDollarSign, Repeat2, Zap } from "lucide-react";
import { useApp } from "../state/AppState";
import { api } from "../lib/api";
import { useToast } from "../components/Toast";
import { Button, Card, CardHeader, EmptyState, Kpi, Pill, UiSelect, UiSwitch, cx, type Tone } from "../components/ui";
import { fmtMs, fmtNum, fmtPct, fmtTime, fmtUsd, titleCase } from "../lib/format";
import { PROVIDER_LABELS, SCENARIO_LABELS } from "../lib/seed";
import type { CircuitState, ProviderId, ProviderRow, ProviderStatus, ScenarioId } from "../lib/types";
import { PROVIDER_IDS, SCENARIO_IDS } from "../lib/types";

export const STATUS_TONE: Record<ProviderStatus, Tone> = { healthy: "pass", degraded: "warn", down: "block" };
export const CIRCUIT_TONE: Record<CircuitState, Tone> = { closed: "pass", half_open: "warn", open: "block" };
export const LAYER_LABEL: Record<string, string> = { client: "Client", gateway: "Gateway", upstream_provider: "Upstream Provider" };

function PercentileBar({ row, max }: { row: ProviderRow; max: number }) {
  const pct = (v: number) => `${Math.min(100, (v / max) * 100).toFixed(2)}%`;
  return (
    <div className="w-full min-w-28" aria-hidden="true">
      <div className="relative h-2.5 rounded-full bg-inset">
        <div className="absolute inset-y-0 left-0 rounded-full bg-accent-soft" style={{ width: pct(row.p95_ms) }} />
        <div className="absolute inset-y-0 left-0 rounded-full bg-action" style={{ width: pct(row.p50_ms) }} />
        <div className="absolute -inset-y-0.5 w-0.5 rounded-full bg-ink-2" style={{ left: pct(row.p99_ms) }} />
      </div>
    </div>
  );
}

function LatencyTriplet({ row }: { row: ProviderRow }) {
  return (
    <span className="whitespace-nowrap text-xs tabular-nums text-ink-2">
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
        eyebrow="Multi-provider health"
        title="Health & Latency Matrix"
        description="Live circuit state, TTFT, P50/P95/P99 percentile bars, 429 rate and token economics per upstream."
        actions={
          <span className="flex items-center gap-3 text-xs text-ink-3">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-4 rounded-full bg-action" aria-hidden="true" /> P50
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-4 rounded-full bg-accent-soft" aria-hidden="true" /> P95
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-3 w-0.5 rounded-full bg-ink-2" aria-hidden="true" /> P99
            </span>
          </span>
        }
      />
      {/* Stacked cards below 640px so 320px never gets cramped columns */}
      <ul className="divide-y divide-line sm:hidden" aria-label="Provider matrix (cards)">
        {rows.map((r) => (
          <li key={r.provider_id} className="space-y-2 px-4 py-3" data-testid={`provider-card-${r.provider_id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-ink">{r.display_name}</span>
              <span className="flex flex-wrap gap-1.5">
                <Pill tone={STATUS_TONE[r.status]} dot>
                  {r.status}
                </Pill>
                <Pill tone={CIRCUIT_TONE[r.circuit_state]}>{r.circuit_state.replace("_", "-")}</Pill>
              </span>
            </div>
            <PercentileBar row={r} max={max} />
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <dt className="col-span-2 text-ink-3">P50 / P95 / P99</dt>
              <dd className="col-span-2 mb-1">
                <LatencyTriplet row={r} />
              </dd>
              <dt className="text-ink-3">TTFT</dt>
              <dd className="text-right tabular-nums text-ink">{fmtMs(r.ttft_ms)}</dd>
              <dt className="text-ink-3">HTTP 429 rate</dt>
              <dd className={cx("text-right tabular-nums", r.rate_429 >= 0.15 ? "font-semibold text-block" : "text-ink")}>{fmtPct(r.rate_429)}</dd>
              <dt className="text-ink-3">Token burn</dt>
              <dd className="text-right tabular-nums text-ink">{fmtUsd(r.token_burn_usd)}</dd>
              <dt className="text-ink-3">Cost / 1M tokens</dt>
              <dd className="text-right tabular-nums text-ink">{fmtUsd(r.cost_per_1m_usd)}</dd>
            </dl>
          </li>
        ))}
      </ul>
      <div className="gp-scroll-x hidden sm:block">
        <table className="w-full min-w-[56rem] border-collapse text-sm" aria-label="Provider health and latency matrix">
          <thead>
            <tr className="border-b border-line text-left">
              {["Provider", "Status", "Circuit", "TTFT", "Latency P50 / P95 / P99", "429 rate", "Token burn", "Cost / 1M", "Requests"].map((h) => (
                <th key={h} scope="col" className="gp-label px-4 py-2.5 font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.provider_id} className="border-b border-line last:border-b-0" data-testid={`provider-row-${r.provider_id}`}>
                <th scope="row" className="px-4 py-3 text-left align-middle">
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
                <td className="px-4 py-3 tabular-nums text-ink">{fmtMs(r.ttft_ms)}</td>
                <td className="w-72 px-4 py-3">
                  <div className="flex flex-col gap-1.5">
                    <LatencyTriplet row={r} />
                    <PercentileBar row={r} max={max} />
                  </div>
                </td>
                <td className={cx("px-4 py-3 tabular-nums", r.rate_429 >= 0.15 ? "font-semibold text-block" : "text-ink")}>{fmtPct(r.rate_429)}</td>
                <td className="px-4 py-3 tabular-nums text-ink">{fmtUsd(r.token_burn_usd)}</td>
                <td className="px-4 py-3 tabular-nums text-ink">{fmtUsd(r.cost_per_1m_usd)}</td>
                <td className="px-4 py-3 tabular-nums text-ink">{fmtNum(r.request_count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function FaultSimulator() {
  const { profile, profileMeta, refreshProfile, setLastSimulation, lastSimulation, setSelectedTraceId, setTab } = useApp();
  const toast = useToast();
  const [scenario, setScenario] = useState<ScenarioId>(profileMeta.default_fault_scenario);
  const [target, setTarget] = useState<ProviderId>("provider-beta");
  const [guard, setGuard] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setScenario(profileMeta.default_fault_scenario);
    setTarget("provider-beta");
    setGuard(true);
  }, [profileMeta]);

  const sim = lastSimulation && lastSimulation.profile === profile ? lastSimulation : null;

  return (
    <Card aria-labelledby="sim-title" data-testid="fault-simulator">
      <CardHeader
        id="sim-title"
        eyebrow="Interactive fault simulator"
        title="Inject Fault & Run Failover"
        description="POST /api/gateway/simulate. Updates the matrix, failover log and cost-guard alerts live."
      />
      <div className="grid gap-3 p-4 sm:grid-cols-2 sm:p-5">
        <UiSelect<ScenarioId>
          label="Fault scenario"
          testId="sim-scenario"
          value={scenario}
          onChange={setScenario}
          options={SCENARIO_IDS.map((s) => ({ value: s, label: SCENARIO_LABELS[s], hint: s }))}
        />
        <UiSelect<ProviderId>
          label="Target provider"
          testId="sim-target"
          value={target}
          onChange={setTarget}
          options={PROVIDER_IDS.map((p) => ({ value: p, label: PROVIDER_LABELS[p], hint: p }))}
        />
        <div className="sm:col-span-2">
          <UiSwitch
            checked={guard}
            onChange={setGuard}
            testId="sim-cost-guard"
            label="Enforce cost guard"
            description={`Retry cap 2 · ceiling $${profileMeta.budget_ceiling_usd_per_1m.toFixed(2)} / 1M tokens`}
          />
        </div>
        <Button
          variant="primary"
          className="sm:col-span-2"
          data-testid="simulate-btn"
          disabled={busy}
          icon={<Zap size={16} aria-hidden="true" />}
          onClick={async () => {
            setBusy(true);
            try {
              const res = await api.simulate({
                profile,
                scenario,
                target_provider: target,
                enforce_cost_guard: guard,
                max_cost_per_1m_usd: profileMeta.budget_ceiling_usd_per_1m,
              });
              setLastSimulation(res);
              await refreshProfile();
              toast.push(`${SCENARIO_LABELS[scenario]} injected on ${target}: ${res.trace.trace_id}`, "pass");
            } catch {
              toast.push("Simulation failed; demo engine unavailable", "warn");
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Simulating…" : "Inject Fault & Simulate"}
        </Button>
      </div>

      <div className="border-t border-line p-4 sm:p-5" aria-live="polite">
        {sim ? (
          <div data-testid="sim-summary" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="gp-label">Simulation summary</p>
              <code className="text-xs tabular-nums text-ink-2">{sim.simulation_id}</code>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <div className="min-w-0">
                <dt className="text-xs text-ink-3">Trace</dt>
                <dd className="truncate font-code text-[0.8125rem] tabular-nums text-ink">{sim.trace.trace_id}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-3">HTTP status</dt>
                <dd className="tabular-nums font-semibold text-ink">{sim.trace.http_status}</dd>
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
              <div className="col-span-2">
                <dt className="text-xs text-ink-3">Failover</dt>
                <dd className="text-ink">
                  {sim.failover_event ? (
                    <span className="tabular-nums">
                      {sim.failover_event.from_provider} → {sim.failover_event.to_provider} in {fmtMs(sim.failover_event.recovery_ms)} ·{" "}
                      <span className="font-semibold text-pass">policy compliant</span>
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
                    {titleCase(sim.cost_guard_alert.action_taken)}
                  </dd>
                </div>
              ) : null}
            </dl>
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
            Pick a scenario and inject it. The summary, isolation verdict and failover outcome appear here instantly.
          </p>
        )}
      </div>
    </Card>
  );
}

export function MatrixView() {
  const { data } = useApp();
  if (!data) return <EmptyState>Loading provider telemetry…</EmptyState>;
  const { summary, providers, failover_events, cost_guard_alerts, routing_policies } = data.matrix;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-7" data-testid="kpi-strip">
        <Kpi label="Global P50" value={fmtMs(summary.global_p50_ms)} testId="kpi-p50" />
        <Kpi label="Global P95" value={fmtMs(summary.global_p95_ms)} testId="kpi-p95" />
        <Kpi label="Global P99" value={fmtMs(summary.global_p99_ms)} testId="kpi-p99" />
        <Kpi
          label="HTTP 429 rate"
          value={fmtPct(summary.http_429_rate)}
          tone={summary.http_429_rate >= 0.1 ? "warn" : undefined}
          testId="kpi-429"
        />
        <Kpi
          label="Failover compliance"
          value={fmtPct(summary.failover_success_rate, 0)}
          tone={summary.failover_success_rate >= 1 ? "pass" : "block"}
          hint={`${failover_events.length} events`}
          testId="kpi-failover"
        />
        <Kpi label="Projected token burn" value={fmtUsd(summary.projected_token_burn_usd)} hint="24h projection" testId="kpi-burn" />
        <Kpi
          label="Active breakers"
          value={fmtNum(summary.active_circuit_breakers)}
          tone={summary.active_circuit_breakers > 0 ? "warn" : "pass"}
          hint={`cost guard ${summary.cost_guard_status.replace(/_/g, " ")}`}
          testId="kpi-breakers"
        />
      </div>

      <ProviderMatrix rows={providers} />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <FaultSimulator />
        <div className="space-y-4">
          <Card aria-labelledby="fo-title" data-testid="failover-log">
            <CardHeader
              id="fo-title"
              eyebrow="Failover log"
              title="Recent Failover Events"
              actions={<Pill tone="pass">100% policy compliant</Pill>}
            />
            <ul className="divide-y divide-line">
              {failover_events.slice(0, 6).map((f) => (
                <li key={f.id} className="flex items-start gap-3 px-4 py-2.5 sm:px-5">
                  <Repeat2 size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-accent-ink" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-ink">
                      <span className="font-semibold tabular-nums">{f.from_provider}</span> →{" "}
                      <span className="font-semibold tabular-nums">{f.to_provider}</span>
                      <span className="text-ink-2"> · {f.trigger_reason}</span>
                    </p>
                    <p className="text-xs tabular-nums text-ink-3">
                      {f.trace_id} · recovered in {fmtMs(f.recovery_ms)} · {fmtTime(f.created_at)}
                    </p>
                  </div>
                  <Pill tone={f.policy_compliant ? "pass" : "block"}>{f.policy_compliant ? "compliant" : "violation"}</Pill>
                </li>
              ))}
            </ul>
          </Card>
          <Card aria-labelledby="cg-title" data-testid="cost-guard-alerts">
            <CardHeader id="cg-title" eyebrow="Cost guard" title="Cost-Guard Alerts" />
            <ul className="divide-y divide-line">
              {cost_guard_alerts.slice(0, 5).map((a) => (
                <li key={a.id} className="flex items-start gap-3 px-4 py-2.5 sm:px-5">
                  <CircleDollarSign
                    size={16}
                    aria-hidden="true"
                    className={cx("mt-0.5 shrink-0", a.severity === "critical" ? "text-block" : a.severity === "warn" ? "text-warn" : "text-ink-3")}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">
                      {a.rule_name} <span className="font-normal text-ink-2">· {a.provider_id}</span>
                    </p>
                    <p className="text-xs tabular-nums text-ink-3">
                      {fmtUsd(a.observed_cost_per_1m)} observed vs {fmtUsd(a.ceiling_cost_per_1m)} ceiling / 1M · {titleCase(a.action_taken)}
                    </p>
                  </div>
                  <Pill tone={a.severity === "critical" ? "block" : a.severity === "warn" ? "warn" : "neutral"}>{a.severity}</Pill>
                </li>
              ))}
            </ul>
          </Card>
          <Card aria-labelledby="pol-title">
            <CardHeader id="pol-title" eyebrow="Routing policies" title="Active Routing Policies" />
            <ul className="grid gap-2 p-4 sm:grid-cols-3 sm:p-5">
              {routing_policies.map((p) => (
                <li key={p.id} className="rounded-m border border-line bg-inset px-3 py-2">
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                    <Bolt size={14} aria-hidden="true" className="text-accent-ink" />
                    {p.name}
                  </p>
                  <p className="mt-0.5 text-xs tabular-nums text-ink-2">
                    {p.primary_provider} → {p.fallback_provider}
                  </p>
                  <p className="text-xs tabular-nums text-ink-3">
                    breaker {fmtPct(p.breaker_threshold_429, 0)} · retry cap {p.retry_cap} · {fmtUsd(p.max_cost_per_1m_usd)}/1M
                  </p>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
