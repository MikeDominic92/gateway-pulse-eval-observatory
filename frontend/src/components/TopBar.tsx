import { useRef, useState, type ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import { Tabs } from "@base-ui/react/tabs";
import { ChevronDown, ClipboardCheck, FlaskConical, Moon, RotateCcw, Sun, Timer } from "lucide-react";
import { useApp, type TabId } from "../state/AppState";
import { Button, UiSelect, cx } from "./ui";
import { useToast } from "./Toast";
import { GuidedTour } from "./GuidedTour";
import { EvalDrawer } from "./EvalDrawer";
import { shortHash } from "../lib/format";
import type { ProfileId } from "../lib/types";

export function Emblem({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" className="shrink-0">
      <rect x="0.5" y="0.5" width="27" height="27" rx="4" style={{ fill: "var(--gp-action-bg)" }} />
      <path
        d="M4.5 15.2h4.3l2.2-6.2 3.7 10.8 2.4-6h6.4"
        fill="none"
        strokeWidth="2.1"
        strokeLinecap="square"
        strokeLinejoin="miter"
        style={{ stroke: "var(--ink-on-accent)" }}
      />
    </svg>
  );
}

export const VIEW_TABS: Array<{ id: TabId; label: string; short: string }> = [
  { id: "matrix", label: "Provider Matrix", short: "Matrix" },
  { id: "traces", label: "SSE & Fault Isolator", short: "SSE" },
  { id: "calibration", label: "Eval & Calibration", short: "Evals" },
  { id: "repro", label: "Repro & Outage Desk", short: "Repro" },
  { id: "architecture", label: "Architecture", short: "Arch" },
];

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const RUN_SHORTCUT = IS_MAC ? "⌘ Enter" : "Ctrl Enter";

/** Runtime marker inside the Lab trigger: a square status mark plus screen-reader text (never color alone). */
function RuntimeMark() {
  const { mode } = useApp();
  const live = mode === "live";
  const label = live ? "Live API" : mode === "probing" ? "Connecting" : "Standalone Preview";
  return (
    <span data-testid="runtime-badge" data-mode={mode} title={label} className="inline-flex items-center">
      <span
        aria-hidden="true"
        className={cx("size-1.5 rounded-[1px]", live ? "bg-pass" : mode === "probing" ? "bg-ink-3" : "bg-accent")}
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}

function LabRow({
  icon,
  title,
  detail,
  aside,
  onClick,
  testId,
  disabled,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  aside?: ReactNode;
  onClick: () => void;
  testId: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      className="gp-press grid min-h-11 w-full cursor-pointer grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-m px-2.5 py-2 text-left hover:bg-inset disabled:cursor-wait"
    >
      <span className="text-accent-ink">{icon}</span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-ink">{title}</span>
        <span className="block text-xs text-ink-3">{detail}</span>
      </span>
      {aside ? <span className="gp-readout text-xs text-ink-2">{aside}</span> : null}
    </button>
  );
}

function LabMenu() {
  const { evals, chain, mode, resetDemo } = useApp();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [evalOpen, setEvalOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const runtime = mode === "live" ? "Live API" : mode === "probing" ? "Connecting" : "Standalone Preview";

  return (
    <>
      <Popover.Root open={open} onOpenChange={(o) => setOpen(o)}>
        <Popover.Trigger
          ref={triggerRef}
          data-testid="lab-open"
          className="gp-press inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-m border border-control bg-card px-3 text-sm font-semibold text-ink hover:bg-inset data-[popup-open]:bg-inset lg:min-h-9"
        >
          <FlaskConical size={16} aria-hidden="true" className="text-accent-ink" />
          <span className="sm:hidden">Lab</span>
          <span className="hidden sm:inline">Lab &amp; Evals</span>
          <RuntimeMark />
          <ChevronDown size={14} aria-hidden="true" className="hidden text-ink-3 sm:block" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner sideOffset={6} align="end" collisionPadding={12} className="z-50">
            <Popover.Popup
              data-testid="lab-popover"
              className="gp-pop w-[min(22rem,calc(100vw-1.5rem))] origin-[var(--transform-origin)] rounded-l border border-line-strong bg-card text-ink shadow-popover outline-none focus-visible:outline-2 focus-visible:outline-ring"
            >
              <div className="border-b border-line px-3.5 py-2.5">
                <Popover.Title className="font-head text-sm font-semibold">Lab &amp; Evals</Popover.Title>
                <Popover.Description className="text-xs text-ink-3">Eval gate, walkthrough and workspace controls.</Popover.Description>
              </div>
              <div className="grid gap-0.5 p-1.5">
                <LabRow
                  testId="eval-drawer-open"
                  icon={<ClipboardCheck size={16} aria-hidden="true" />}
                  title="Eval Suite"
                  detail="Golden cases, thresholds, receipt chain"
                  aside={
                    evals ? (
                      <span className={evals.overall_pass ? "text-pass" : "text-block"}>
                        {evals.passed_cases}/{evals.total_cases}
                      </span>
                    ) : null
                  }
                  onClick={() => {
                    setOpen(false);
                    setEvalOpen(true);
                  }}
                />
                <LabRow
                  testId="tour-open"
                  icon={<Timer size={16} aria-hidden="true" />}
                  title="90s Guided Tour"
                  detail="Four timed beats across every view"
                  onClick={() => {
                    setOpen(false);
                    setTourOpen(true);
                  }}
                />
                <LabRow
                  testId="reset-demo"
                  icon={<RotateCcw size={16} aria-hidden="true" className={resetting ? "animate-spin motion-reduce:animate-none" : undefined} />}
                  title={resetting ? "Resetting workspace" : "Reset Workspace"}
                  detail="Restore seeded data, clear simulations and signatures"
                  disabled={resetting}
                  onClick={async () => {
                    setResetting(true);
                    try {
                      await resetDemo();
                      toast.push("Workspace reset to deterministic seed 20261207", "pass");
                      setOpen(false);
                    } finally {
                      setResetting(false);
                    }
                  }}
                />
              </div>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 border-t border-line px-3.5 py-2.5 text-xs">
                <dt className="text-ink-3">Runtime</dt>
                <dd className="text-right font-medium text-ink" data-testid="runtime-status">
                  {runtime}
                </dd>
                <dt className="text-ink-3">Seed</dt>
                <dd className="gp-readout text-right text-ink">20261207</dd>
                <dt className="text-ink-3">Data</dt>
                <dd className="text-right text-ink">Synthetic, RFC 2606 domains</dd>
                <dt className="text-ink-3">External sends</dt>
                <dd className="text-right text-ink">Blocked by design</dd>
                <dt className="text-ink-3">Receipt chain</dt>
                <dd className={cx("gp-readout truncate text-right", chain && !chain.verified ? "text-block" : "text-ink")}>
                  {chain ? `${chain.verified ? "verified" : "broken"} · ${shortHash(chain.head_hash, 6)}` : "checking"}
                </dd>
              </dl>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3.5 py-2 text-xs text-ink-3">
                <span>
                  <kbd className="gp-kbd">{RUN_SHORTCUT}</kbd> run fault
                </span>
                <span>
                  <kbd className="gp-kbd">Esc</kbd> close
                </span>
              </p>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <EvalDrawer open={evalOpen} onOpenChange={setEvalOpen} returnFocus={triggerRef} />
      <GuidedTour open={tourOpen} onOpenChange={setTourOpen} returnFocus={triggerRef} />
    </>
  );
}

function ThemeToggle() {
  const { theme, setTheme } = useApp();
  const dark = theme === "dark";
  return (
    <Button
      compact
      variant="secondary"
      className="w-11 shrink-0 px-0 lg:min-h-9"
      data-testid="theme-toggle"
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      aria-pressed={!dark}
      title={dark ? "Light mode" : "Dark mode"}
      onClick={() => setTheme(dark ? "light" : "dark")}
      icon={dark ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
    />
  );
}

export function TopBar() {
  const { profiles, profile, setProfile } = useApp();
  return (
    <header className="surface-chrome relative z-40 sm:sticky sm:top-0" data-testid="top-bar">
      <div className="mx-auto max-w-[1440px] px-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-2 pb-2 lg:pb-1.5">
          <div className="order-1 flex min-w-0 items-center gap-2">
            <Emblem />
            <span className="font-head text-base font-semibold tracking-tight whitespace-nowrap text-ink">GatewayPulse</span>
          </div>
          <span aria-hidden="true" className="order-2 hidden h-5 w-px bg-line sm:block" />
          <UiSelect<ProfileId>
            label="Scenario profile"
            hideLabel
            testId="profile-switcher"
            className="order-4 w-full sm:order-3 sm:w-60"
            triggerClassName="lg:min-h-9"
            value={profile}
            onChange={setProfile}
            options={profiles.map((p) => ({ value: p.id, label: p.short_label, hint: p.domain_archetype }))}
          />
          <div className="order-3 ml-auto flex items-center gap-2 sm:order-4" data-testid="header-utilities">
            <LabMenu />
            <ThemeToggle />
          </div>
        </div>
        <div className="flex items-end justify-between gap-4">
          <Tabs.List aria-label="Workspace views" className="relative -mb-px flex w-full min-w-0 lg:w-auto">
            {VIEW_TABS.map((t) => (
              <Tabs.Tab
                key={t.id}
                value={t.id}
                data-testid={`tab-${t.id}`}
                className="gp-press relative inline-flex min-h-11 min-w-0 flex-1 cursor-pointer items-center justify-center border-b-2 border-transparent px-1 text-[0.8125rem] font-medium whitespace-nowrap text-ink-2 hover:text-ink data-[active]:border-accent data-[active]:font-semibold data-[active]:text-ink lg:min-h-10 lg:flex-none lg:px-3 lg:text-sm"
              >
                <span className="lg:hidden">{t.short}</span>
                <span className="hidden lg:inline">{t.label}</span>
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <p className="hidden shrink-0 pb-2.5 text-xs text-ink-3 xl:block">
            <kbd className="gp-kbd">{RUN_SHORTCUT}</kbd> runs the active fault
          </p>
        </div>
      </div>
    </header>
  );
}
