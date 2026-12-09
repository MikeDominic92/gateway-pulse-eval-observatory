import { useEffect } from "react";
import { ToastProvider } from "./components/Toast";
import { TopBar } from "./components/TopBar";
import { SseDock } from "./components/SseDock";
import { AppStateProvider, useApp } from "./state/AppState";
import { MatrixView } from "./views/MatrixView";
import { TracesView } from "./views/TracesView";
import { CalibrationView } from "./views/CalibrationView";
import { ReproView } from "./views/ReproView";
import { ArchitectureView } from "./views/ArchitectureView";

/** Ctrl/Cmd+Enter fires the primary 429 failover simulation from anywhere outside a text field. */
function useRunShortcut() {
  const { runPrimary } = useApp();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.altKey || e.repeat) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el && (el.closest("textarea, input, select, [contenteditable='true']") || el.closest("dialog"))) return;
      e.preventDefault();
      void runPrimary();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [runPrimary]);
}

function Shell() {
  const { tab, hydrated, storageOk } = useApp();
  useRunShortcut();
  return (
    <>
      <a href="#workspace" className="skip">
        Skip to workspace
      </a>
      <TopBar />
      <main id="workspace" className="workspace" data-hydrated={hydrated ? "true" : "false"} data-testid="workspace">
        <div id="mode-panel" role="tabpanel" aria-labelledby={tab === "architecture" ? undefined : `mode-${tab}`} aria-label={tab === "architecture" ? "Architecture and proof" : undefined} data-testid={`panel-${tab}`}>
          {tab === "matrix" && <MatrixView />}
          {tab === "traces" && <TracesView />}
          {tab === "calibration" && <CalibrationView />}
          {tab === "repro" && <ReproView />}
          {tab === "architecture" && <ArchitectureView />}
        </div>
      </main>
      <footer className="footer" data-testid="mode-footer">
        <p>
          Runs locally in your browser. Synthetic seed 20261207. State persists in this browser profile until reset or evicted. Full FastAPI and PostgreSQL 16 stack in repo.
          {!storageOk && " Storage is unavailable in this browser session, so changes last until this tab closes."}
        </p>
      </footer>
      <SseDock />
    </>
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
