import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useApp, type TabId } from "../state/AppState";
import { PROFILES } from "../lib/seed";
import { GLYPH } from "../lib/telemetry";
import type { ProfileId, ProviderId } from "../lib/types";
import { EvalDrawer } from "./EvalDrawer";

export const MODES: Array<{ id: TabId; label: string }> = [
  { id: "matrix", label: "Telemetry Matrix" },
  { id: "traces", label: "Attempt Waterfall" },
  { id: "calibration", label: "Wilson & BSS Lab" },
  { id: "repro", label: "Repro & Supply-Chain" },
];

/** Bespoke oscilloscope trace mark: graticule frame, one phosphor sweep with a fault spike. */
export function TraceMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="22" height="22" rx="3" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.2" />
      <path d="M1 12h22M12 1v22" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1" />
      <path d="M3 14.5h4.2l1.6-3.4 1.8 6.4 2.6-12 2.2 9h5.6" fill="none" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M19.5 14.6A7.8 7.8 0 0 1 9.4 4.5a7.8 7.8 0 1 0 10.1 10.1Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}

const CIRCUIT_COPY = { closed: "closed", half_open: "half-open", open: "open" } as const;

export function TopBar() {
  const { data, profile, setProfile, tab, setTab, theme, setTheme, runPrimary, simBusy, resetDemo, exportState, importState } = useApp();
  const [menuOpen, setMenuOpen] = useState(false);
  const [evalsOpen, setEvalsOpen] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!menuOpen) return;
    const first = menuRef.current?.querySelector<HTMLElement>("[role='menuitem']");
    first?.focus();
    const onDoc = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node) && !menuBtn.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [menuOpen]);

  const closeMenu = () => {
    setMenuOpen(false);
    menuBtn.current?.focus();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      closeMenu();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(i + 1) % items.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(i - 1 + items.length) % items.length]?.focus();
    } else if (e.key === "Tab") {
      setMenuOpen(false);
    }
  };

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const n = MODES.length;
    const next = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (idx + (e.key === "ArrowRight" ? 1 : -1) + n) % n;
    setTab(MODES[next].id);
    tabRefs.current[next]?.focus();
  };

  const providers = data?.matrix.providers ?? [];
  const circuit = (id: ProviderId) => providers.find((p) => p.provider_id === id)?.circuit_state ?? "closed";
  const activeIdx = MODES.findIndex((m) => m.id === tab);

  return (
    <header className="bezel" data-testid="bezel">
      <div className="bezel-brand brand">
        <TraceMark />
        <span className="brand-title">GatewayPulse</span>
      </div>
      <div className="bezel-ctx">
        <div className="circuits" aria-label="Provider circuit breakers" role="group" data-testid="circuits">
          {(["provider-alpha", "provider-beta", "provider-gamma"] as const).map((id) => (
            <span key={id} data-testid={`circuit-${id}`} data-state={circuit(id)} title={`${GLYPH[id]} breaker ${CIRCUIT_COPY[circuit(id)]}`}>
              <i className="lamp" data-state={circuit(id)} aria-hidden="true" />
              <span aria-hidden="true">{GLYPH[id]}</span>
              <span className="sr-only">
                {id.replace("provider-", "")} breaker {CIRCUIT_COPY[circuit(id)]}
              </span>
            </span>
          ))}
        </div>
        <label className="profile">
          <span className="sr-only">Scenario profile</span>
          <span className="select-wrap">
            <select className="select" value={profile} onChange={(e) => setProfile(e.target.value as ProfileId)} data-testid="profile-select">
              {PROFILES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.short_label}
                </option>
              ))}
            </select>
          </span>
        </label>
      </div>
      <div className="modes" role="tablist" aria-label="Observatory mode">
        {MODES.map((m, i) => (
          <button
            key={m.id}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`mode-${m.id}`}
            className="mode"
            aria-selected={tab === m.id}
            aria-controls="mode-panel"
            tabIndex={tab === m.id || (activeIdx === -1 && i === 0) ? 0 : -1}
            onClick={() => setTab(m.id)}
            onKeyDown={(e) => onTabKey(e, i)}
            data-testid={`mode-${m.id}`}
          >
            {m.label}
          </button>
        ))}
      </div>
      <div className="bezel-act">
        <button
          type="button"
          className="btn btn-primary bezel-primary"
          onClick={() => void runPrimary()}
          disabled={simBusy}
          aria-keyshortcuts="Control+Enter"
          data-testid="primary-action"
        >
          Simulate 429 Failover <span className="kbd">(Ctrl+Enter)</span>
        </button>
        <div className="popover-wrap bezel-util">
          <button
            ref={menuBtn}
            type="button"
            className="btn"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls="lab-menu"
            onClick={() => setMenuOpen((o) => !o)}
            data-testid="utility-trigger"
          >
            Lab &amp; Evals
          </button>
          {menuOpen && (
            <div ref={menuRef} id="lab-menu" className="popover" role="menu" aria-label="Lab and evals" onKeyDown={onMenuKey} data-testid="utility-menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setTab("architecture");
                  closeMenu();
                }}
              >
                Architecture &amp; Proof
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setEvalsOpen(true);
                }}
              >
                50/50 Golden Evals
              </button>
              <hr aria-hidden="true" />
              <button
                type="button"
                role="menuitem"
                data-testid="reset-demo"
                onClick={() => {
                  closeMenu();
                  void resetDemo();
                }}
              >
                Reset Demo
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="export-state"
                onClick={() => {
                  closeMenu();
                  exportState();
                }}
              >
                Export State JSON
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="import-state"
                onClick={() => {
                  setMenuOpen(false);
                  fileRef.current?.click();
                }}
              >
                Import State JSON
              </button>
            </div>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            data-testid="import-file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void importState(f);
              e.target.value = "";
            }}
          />
        </div>
        <button
          type="button"
          className="btn btn-icon bezel-theme"
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          aria-label={theme === "dark" ? "Switch to light daylight bench" : "Switch to dark bench"}
          data-testid="theme-toggle"
        >
          {theme === "dark" ? <SunIcon /> : <MoonIcon />}
        </button>
      </div>
      <EvalDrawer open={evalsOpen} onClose={() => setEvalsOpen(false)} />
    </header>
  );
}
