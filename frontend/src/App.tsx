import type { ReactNode } from "react";
import { Tabs } from "@base-ui/react/tabs";
import { Activity, Gauge, Network, Radio, ShieldCheck } from "lucide-react";
import { ToastProvider } from "./components/Toast";
import { RuntimeBadge, TopBar, useIsSmUp } from "./components/TopBar";
import { AppStateProvider, TAB_IDS, useApp, type TabId } from "./state/AppState";
import { MatrixView } from "./views/MatrixView";
import { TracesView } from "./views/TracesView";
import { CalibrationView } from "./views/CalibrationView";
import { ReproView } from "./views/ReproView";
import { ArchitectureView } from "./views/ArchitectureView";
import { Pill } from "./components/ui";
import { PROFILE_TARGET_ROLE } from "./lib/seed";

const TABS: Array<{ id: TabId; label: string; short: string; icon: ReactNode }> = [
  { id: "matrix", label: "Provider Matrix", short: "Matrix", icon: <Activity size={16} aria-hidden="true" /> },
  { id: "traces", label: "SSE & Fault Isolator", short: "SSE & Isolator", icon: <Radio size={16} aria-hidden="true" /> },
  { id: "calibration", label: "Eval & Calibration Lab", short: "Calibration", icon: <Gauge size={16} aria-hidden="true" /> },
  { id: "repro", label: "Repro & Outage Desk", short: "Repro & Desk", icon: <ShieldCheck size={16} aria-hidden="true" /> },
  { id: "architecture", label: "Architecture & Proof Graph", short: "Architecture", icon: <Network size={16} aria-hidden="true" /> },
];

function ProfileContext() {
  const { profileMeta, data, profile } = useApp();
  const smUp = useIsSmUp();
  return (
    <div
      className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
      data-testid="profile-context"
      data-active-profile={data ? profile : ""}
    >
      <div className="min-w-0">
        <p className="gp-label">
          {profileMeta.domain_archetype} · seed 20261207
        </p>
        <h1 className="text-xl font-semibold tracking-tight text-ink sm:text-2xl" data-testid="profile-name">
          {profileMeta.name}
        </h1>
        <p className="mt-0.5 max-w-3xl text-sm text-ink-2">{profileMeta.summary}</p>
        {smUp ? null : <RuntimeBadge className="mt-2" />}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone="accent">Target · {PROFILE_TARGET_ROLE[profile]}</Pill>
        <Pill tone="neutral" className="tabular-nums">
          SLA TTFT {profileMeta.sla_ttft_ms} ms
        </Pill>
        <Pill tone="neutral" className="tabular-nums">
          Ceiling ${profileMeta.budget_ceiling_usd_per_1m.toFixed(2)}/1M
        </Pill>
      </div>
    </div>
  );
}

function Shell() {
  const { tab, setTab } = useApp();
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <a
        href="#workspace"
        className="gp-skip-link rounded-m bg-action font-semibold text-on-accent"
      >
        Skip to workspace
      </a>
      <TopBar />
      <main id="workspace" className="mx-auto w-full max-w-[1440px] px-3 pb-16 pt-4 sm:px-6 sm:pt-6">
        <ProfileContext />
        <Tabs.Root
          value={tab}
          onValueChange={(v) => {
            if (TAB_IDS.includes(v as TabId)) setTab(v as TabId);
          }}
          className="mt-4"
        >
          <div className="md:overflow-x-auto">
            <Tabs.List
              aria-label="Workspace views"
              className="relative flex w-full flex-wrap gap-1 rounded-l border border-line bg-inset p-1 md:inline-flex md:w-auto md:flex-nowrap"
            >
              {TABS.map((t) => (
                <Tabs.Tab
                  key={t.id}
                  value={t.id}
                  data-testid={`tab-${t.id}`}
                  className="gp-press inline-flex min-h-[44px] min-w-11 flex-auto cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-m border border-transparent px-2 text-sm md:flex-none md:shrink-0 md:px-3 font-semibold text-ink-2 hover:text-ink data-[active]:border-line data-[active]:bg-card data-[active]:text-ink data-[active]:shadow-raised"
                >
                  <span className="hidden md:contents">{t.icon}</span>
                  <span className="xl:hidden">{t.short}</span>
                  <span className="hidden xl:inline">{t.label}</span>
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </div>
          <Tabs.Panel value="matrix" className="mt-4 rounded-l" data-testid="panel-matrix">
            <MatrixView />
          </Tabs.Panel>
          <Tabs.Panel value="traces" className="mt-4 rounded-l" data-testid="panel-traces">
            <TracesView />
          </Tabs.Panel>
          <Tabs.Panel value="calibration" className="mt-4 rounded-l" data-testid="panel-calibration">
            <CalibrationView />
          </Tabs.Panel>
          <Tabs.Panel value="repro" className="mt-4 rounded-l" data-testid="panel-repro">
            <ReproView />
          </Tabs.Panel>
          <Tabs.Panel value="architecture" className="mt-4 rounded-l" data-testid="panel-architecture">
            <ArchitectureView />
          </Tabs.Panel>
        </Tabs.Root>
        <footer className="mt-10 border-t border-line pt-4 text-xs text-ink-3">
          <p>
            GatewayPulse · zero-key deterministic demo (seed 20261207) · synthetic data on RFC 2606 domains only · external sends
            blocked by design.
          </p>
        </footer>
      </main>
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <AppStateProvider>
        <Shell />
      </AppStateProvider>
    </ToastProvider>
  );
}
