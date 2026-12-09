import { useState } from "react";
import { ChevronDown, ChevronUp, Play } from "lucide-react";
import { useApp } from "../state/AppState";
import { Button, cx } from "./ui";
import { fmtMs, fmtUsd } from "../lib/format";
import { PROVIDER_LABELS } from "../lib/seed";
import type { ProfileId, SimulateResponse } from "../lib/types";

interface Glance {
  solves: string;
  proof: [string, string, string];
  action: string;
  takeaway: (res: SimulateResponse, ceiling: number) => string;
}

function backupTakeaway(res: SimulateResponse, problem: string, saves: string): string {
  const fo = res.failover_event;
  if (!fo) return `The problem was caught and traced to its source automatically. ${saves}`;
  return `${PROVIDER_LABELS[fo.from_provider]} ${problem}, so requests moved to ${PROVIDER_LABELS[fo.to_provider]} in ${fmtMs(
    fo.recovery_ms,
  )}. ${saves}`;
}

/** Plain-English role fit per workspace preset. Proof points use only verified career numbers. */
const GLANCE: Record<ProfileId, Glance> = {
  "openrouter-multi-provider": {
    solves:
      "When one model vendor gets overloaded, customer requests switch to a healthy backup in seconds instead of failing.",
    proof: [
      "1,170-run multi-provider AI evaluation lab, 0 unhandled errors",
      "10+ years B2B support, 99% CSAT, 100% SLA",
      "122 live AI-assisted tickets, 47% approved with zero edits",
    ],
    action: "Test Outage Backup",
    takeaway: (res) =>
      backupTakeaway(res, "was overloaded", "Customers kept getting answers, with no outage ticket and no engineer paged."),
  },
  "deepgram-realtime-voice": {
    solves:
      "When live voice replies start lagging, the app spots the slow server and moves callers to a faster one.",
    proof: [
      "Former AWS Cloud Support Engineer, 10 active certifications",
      "10+ years integration support, 35 to 50 weekly cases",
      "15,800+ agent runs, 480+ Python automation scripts",
    ],
    action: "Test Slow Voice Backup",
    takeaway: (res) =>
      backupTakeaway(res, "slowed down", "Callers stopped hearing dead air, and support has the evidence ready before anyone asks."),
  },
  "talkdesk-agent-eval-gate": {
    solves:
      "It stops runaway retries from burning budget and blocks assistant updates that fail accuracy tests before customers see them.",
    proof: [
      "Calibrated evaluation lab, Brier Skill Score 0.708",
      "11 safety gates, 231 immutable audit receipts",
      "122 AI-assisted tickets, only 3 reopened",
    ],
    action: "See Runaway Spend Stopped",
    takeaway: (res, ceiling) => {
      const alert = res.cost_guard_alert;
      if (alert) {
        return `Retries hit the cap and traffic was rerouted before spend passed the ${fmtUsd(
          alert.ceiling_cost_per_1m,
        )} budget line. That prevents a surprise bill without anyone watching a dashboard.`;
      }
      return `Retries were capped under the ${fmtUsd(ceiling)} budget line automatically. That prevents a surprise bill without anyone watching a dashboard.`;
    },
  },
};

const STORAGE_KEY = "gp-glance-collapsed";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function GlanceStrip() {
  const { profile, runSimulation, simBusy, setTab, simConfig } = useApp();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [result, setResult] = useState<{ profile: ProfileId; text: string } | null>(null);
  const g = GLANCE[profile];
  const takeaway = result && result.profile === profile ? result.text : null;

  const toggle = () => {
    setCollapsed((c) => {
      const next = !c;
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* storage unavailable: keep in-memory state only */
      }
      return next;
    });
  };

  const run = async () => {
    setTab("matrix");
    const res = await runSimulation();
    if (res) setResult({ profile, text: g.takeaway(res, simConfig.ceiling) });
  };

  return (
    <section
      aria-labelledby="glance-title"
      data-testid="glance-strip"
      data-collapsed={collapsed ? "true" : "false"}
      className="mt-3 rounded-l border border-line bg-card"
    >
      <div className="flex items-center justify-between gap-3 pl-4 pr-1">
        <h2 id="glance-title" className="gp-label">
          At a glance
        </h2>
        <button
          type="button"
          onClick={toggle}
          aria-expanded={!collapsed}
          aria-controls="glance-body"
          data-testid="glance-toggle"
          className="gp-press inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-m px-3 text-xs font-medium text-ink-2 hover:text-ink"
        >
          {collapsed ? "Show summary" : "Hide summary"}
          {collapsed ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronUp size={14} aria-hidden="true" />}
        </button>
      </div>
      <div id="glance-body" hidden={collapsed} className="border-t border-line">
        <div className="grid lg:grid-cols-[minmax(0,5fr)_minmax(0,4fr)_auto]">
          <div className="px-4 py-3">
            <p className="gp-label mb-1">What this solves</p>
            <p className="text-sm leading-snug text-ink" data-testid="glance-solves">
              {g.solves}
            </p>
          </div>
          <div className="border-t border-line px-4 py-3 lg:border-t-0 lg:border-l">
            <p className="gp-label mb-1">Why Michael Hoang fits this role</p>
            <ul className="space-y-0.5 text-sm leading-snug text-ink-2" data-testid="glance-proof">
              {g.proof.map((p) => (
                <li key={p} className="flex gap-2">
                  <span aria-hidden="true" className="mt-[0.45rem] size-1 shrink-0 rounded-[1px] bg-accent" />
                  <span>{p}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="flex items-center border-t border-line px-4 py-3 lg:border-t-0 lg:border-l">
            <Button
              variant="primary"
              className="w-full lg:w-auto"
              data-testid="glance-action"
              disabled={simBusy}
              onClick={() => void run()}
              icon={<Play size={16} aria-hidden="true" />}
            >
              {simBusy ? "Running" : g.action}
            </Button>
          </div>
        </div>
        <p
          aria-live="polite"
          data-testid="glance-takeaway"
          className={cx("text-sm leading-snug text-ink", takeaway && "border-t border-line px-4 py-2.5")}
        >
          {takeaway ? (
            <>
              <span className="font-semibold text-pass">What just happened: </span>
              {takeaway}
            </>
          ) : null}
        </p>
      </div>
    </section>
  );
}
