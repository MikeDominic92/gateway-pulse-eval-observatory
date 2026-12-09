import { useEffect } from "react";
import { Tabs } from "@base-ui/react/tabs";
import { ToastProvider } from "./components/Toast";
import { TopBar } from "./components/TopBar";
import { AppStateProvider, TAB_IDS, useApp, type TabId } from "./state/AppState";
import { MatrixView } from "./views/MatrixView";
import { TracesView } from "./views/TracesView";
import { CalibrationView } from "./views/CalibrationView";
import { ReproView } from "./views/ReproView";
import { ArchitectureView } from "./views/ArchitectureView";
import { fmtUsd } from "./lib/format";
import { GlanceStrip } from "./components/GlanceStrip";

function ProfileContext() {
  const { profileMeta, data, profile } = useApp();
  return (
    <div
      className="flex flex-col gap-x-6 gap-y-1 md:flex-row md:items-end md:justify-between"
      data-testid="profile-context"
      data-active-profile={data ? profile : ""}
    >
      <div className="min-w-0">
        <h1 className="font-head text-lg font-semibold leading-tight tracking-tight text-ink sm:text-xl" data-testid="profile-name">
          {profileMeta.name}
        </h1>
        <p className="mt-0.5 max-w-3xl text-[0.8125rem] leading-snug text-ink-2">{profileMeta.summary}</p>
      </div>
      <dl className="flex shrink-0 flex-wrap gap-x-5 gap-y-1 text-xs">
        <div className="flex items-baseline gap-1.5">
          <dt className="text-ink-3" title="Time to first word (TTFT) target">First word target</dt>
          <dd className="gp-readout text-ink">{profileMeta.sla_ttft_ms} ms</dd>
        </div>
        <div className="flex items-baseline gap-1.5">
          <dt className="text-ink-3">Budget ceiling</dt>
          <dd className="gp-readout text-ink">{fmtUsd(profileMeta.budget_ceiling_usd_per_1m)}/1M</dd>
        </div>
        <div className="flex items-baseline gap-1.5">
          <dt className="text-ink-3">Providers</dt>
          <dd className="gp-readout text-ink">{profileMeta.providers.length}</dd>
        </div>
      </dl>
    </div>
  );
}

/** Cmd/Ctrl+Enter runs the active fault simulation from anywhere outside a form or text field. */
function useRunShortcut() {
  const { runSimulation, setTab, tab } = useApp();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.altKey || e.repeat) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el && (el.closest("form, textarea, [contenteditable='true']") || el.closest("[role='dialog']"))) return;
      e.preventDefault();
      if (tab !== "matrix") setTab("matrix");
      void runSimulation();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [runSimulation, setTab, tab]);
}

function Shell() {
  const { tab, setTab } = useApp();
  useRunShortcut();
  return (
    <Tabs.Root
      value={tab}
      onValueChange={(v) => {
        if (TAB_IDS.includes(v as TabId)) setTab(v as TabId);
      }}
      className="min-h-dvh bg-canvas text-ink"
    >
      <a href="#workspace" className="gp-skip-link rounded-m bg-action font-semibold text-on-accent">
        Skip to workspace
      </a>
      <TopBar />
      <main id="workspace" className="mx-auto w-full max-w-[1440px] px-3 pb-12 pt-4 sm:px-6 sm:pt-5">
        <ProfileContext />
        <GlanceStrip />
        <Tabs.Panel value="matrix" className="mt-4" data-testid="panel-matrix">
          <MatrixView />
        </Tabs.Panel>
        <Tabs.Panel value="traces" className="mt-4" data-testid="panel-traces">
          <TracesView />
        </Tabs.Panel>
        <Tabs.Panel value="calibration" className="mt-4" data-testid="panel-calibration">
          <CalibrationView />
        </Tabs.Panel>
        <Tabs.Panel value="repro" className="mt-4" data-testid="panel-repro">
          <ReproView />
        </Tabs.Panel>
        <Tabs.Panel value="architecture" className="mt-4" data-testid="panel-architecture">
          <ArchitectureView />
        </Tabs.Panel>
      </main>
    </Tabs.Root>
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
