import { useState } from "react";
import { Moon, RotateCcw, Sun } from "lucide-react";
import { useApp } from "../state/AppState";
import { Button, Pill, UiSelect, cx } from "./ui";
import { useToast } from "./Toast";
import { GuidedTour } from "./GuidedTour";
import { EvalDrawer } from "./EvalDrawer";
import type { ProfileId } from "../lib/types";

export function Emblem({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 34 34" aria-hidden="true" className="shrink-0">
      <rect x="0.5" y="0.5" width="33" height="33" rx="9" style={{ fill: "var(--gp-action-bg)", stroke: "var(--border-subtle)" }} />
      <path
        d="M6 18.5h5.2l2.6-7.5 4.4 13 2.9-7.2H28"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--ink-on-accent)" }}
      />
      <circle cx="28" cy="16.8" r="2.1" style={{ fill: "var(--ink-on-accent)" }} />
    </svg>
  );
}

function RuntimeBadge() {
  const { mode } = useApp();
  const live = mode === "live";
  const probing = mode === "probing";
  return (
    <Pill
      tone={live ? "pass" : probing ? "neutral" : "accent"}
      dot
      data-testid="runtime-badge"
      data-mode={mode}
      title={live ? "Connected to the live GatewayPulse API" : "No backend detected: deterministic in-browser mock engine"}
      className="shrink-0"
    >
      <span className="sm:hidden">{live ? "Live" : probing ? "…" : "Preview"}</span>
      <span className="hidden sm:inline">{live ? "Live API" : probing ? "Connecting…" : "Standalone Preview"}</span>
    </Pill>
  );
}

function ResetButton() {
  const { resetDemo } = useApp();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      compact
      variant="secondary"
      data-testid="reset-demo"
      aria-label="Reset Demo Data"
      disabled={busy}
      icon={<RotateCcw size={16} aria-hidden="true" className={busy ? "animate-spin" : undefined} />}
      onClick={async () => {
        setBusy(true);
        try {
          await resetDemo();
          toast.push("Demo data reset to deterministic seed 20261207", "pass");
        } finally {
          setBusy(false);
        }
      }}
    >
      <span className="hidden sm:inline">Reset Demo Data</span>
    </Button>
  );
}

function ThemeToggle({ className }: { className?: string }) {
  const { theme, setTheme } = useApp();
  const dark = theme === "dark";
  return (
    <Button
      compact
      variant="secondary"
      className={cx("w-11 px-0", className)}
      data-testid="theme-toggle"
      aria-label={dark ? "Switch to Day Light mode" : "Switch to Night Dark mode"}
      aria-pressed={dark}
      title={dark ? "Day Light" : "Night Dark"}
      onClick={() => setTheme(dark ? "light" : "dark")}
      icon={dark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
    />
  );
}

export function TopBar() {
  const { profiles, profile, setProfile } = useApp();
  return (
    <header className="surface-chrome sticky top-0 z-40" data-testid="top-bar">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 sm:px-6">
        <div className="flex min-w-0 flex-1 items-center gap-2.5 xl:flex-none">
          <Emblem />
          <div className="min-w-0">
            <p className="truncate text-[1.0625rem] font-semibold leading-tight tracking-tight text-ink">GatewayPulse</p>
            <p className="hidden truncate text-xs text-ink-3 md:block">LLM Gateway Eval Observatory</p>
          </div>
          <RuntimeBadge />
        </div>
        <ThemeToggle className="order-2 xl:order-3" />
        <div
          className="order-3 flex w-full min-w-0 items-center gap-2 xl:order-2 xl:w-auto xl:flex-1 xl:justify-end"
          data-testid="header-actions"
        >
          <UiSelect<ProfileId>
            label="Scenario profile"
            hideLabel
            testId="profile-switcher"
            className="min-w-0 flex-1 xl:w-64 xl:flex-none"
            value={profile}
            onChange={setProfile}
            options={profiles.map((p) => ({ value: p.id, label: p.short_label, hint: p.domain_archetype }))}
          />
          <GuidedTour />
          <EvalDrawer />
          <ResetButton />
        </div>
      </div>
    </header>
  );
}
