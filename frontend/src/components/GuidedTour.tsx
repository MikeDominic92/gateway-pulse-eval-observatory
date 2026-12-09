import { useEffect, useRef, useState, type RefObject } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { ArrowRight, Pause, Play, X } from "lucide-react";
import { useApp, type TabId } from "../state/AppState";
import { Button, cx } from "./ui";

interface Step {
  start: number;
  end: number;
  title: string;
  body: string;
  jumps: Array<{ tab: TabId; label: string }>;
}

export const TOUR_STEPS: Step[] = [
  {
    start: 0,
    end: 20,
    title: "Provider Matrix & HTTP 429 Burst",
    body: "Load the OpenRouter Router profile: global P50/P95/P99, an active HTTP 429 spike on provider-beta, the open circuit breaker, and 100% policy-compliant failover to provider-alpha.",
    jumps: [{ tab: "matrix", label: "Open Provider Matrix" }],
  },
  {
    start: 20,
    end: 45,
    title: "SSE Frame Stream & 3-Way Fault Isolator",
    body: "Inspect raw SSE frames with inter-token deltas and anomaly markers, then run the 3-way isolator: Client CLEARED, Gateway CLEARED, Upstream provider-beta FAULT while provider-alpha succeeds.",
    jumps: [{ tab: "traces", label: "Open SSE & Isolator" }],
  },
  {
    start: 45,
    end: 70,
    title: "Scrubbed Repro & Outage Approval Gate",
    body: "Export a scrubbed curl -v plus 20-line zero-dependency Python A/B probe (0 secret leaks), then human-sign the fallback outage brief. Zero autonomous external send; every decision lands in the SHA-256 receipt chain.",
    jumps: [{ tab: "repro", label: "Open Repro & Outage Desk" }],
  },
  {
    start: 70,
    end: 90,
    title: "BSS / Wilson CI Calibration & Architecture Proof Graph",
    body: "Show the Brier Skill Score with Wilson 95% CI reliability chart, the release gate, and the 9-node architecture graph: 50/50 golden evals, 100% failover policy, 0.00% secret leaks.",
    jumps: [
      { tab: "calibration", label: "Open Calibration Lab" },
      { tab: "architecture", label: "Open Architecture Graph" },
    ],
  },
];

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function GuidedTour({
  open,
  onOpenChange,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const { setTab } = useApp();
  const setOpen = onOpenChange;
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (!playing || !open) return;
    timer.current = window.setInterval(() => {
      setElapsed((e) => {
        const next = Math.min(90, e + 1);
        const idx = TOUR_STEPS.findIndex((s) => next >= s.start && next < s.end);
        setStep(idx === -1 ? TOUR_STEPS.length - 1 : idx);
        if (next >= 90) setPlaying(false);
        return next;
      });
    }, 1000);
    return () => {
      if (timer.current !== null) window.clearInterval(timer.current);
    };
  }, [playing, open]);

  const current = TOUR_STEPS[step];

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setPlaying(false);
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="gp-dialog-backdrop gp-fade fixed inset-0 z-50" />
        <Dialog.Popup
          data-testid="tour-dialog"
          finalFocus={returnFocus}
          className="gp-pop fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-1.5rem)] w-[calc(100vw-1.5rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-l border border-line-strong bg-card text-ink shadow-popover outline-none focus-visible:outline-2 focus-visible:outline-ring"
        >
          <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
            <div className="min-w-0">
              <p className="font-code text-[0.6875rem] text-ink-3">docs/WALKTHROUGH_90S.md</p>
              <Dialog.Title className="font-head text-lg font-semibold">90s Guided Tour</Dialog.Title>
              <Dialog.Description className="text-sm text-ink-2">
                Four timed beats. Jump to any step in one click.
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label="Close guided tour"
              className="gp-press inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-m text-ink-2 hover:bg-inset hover:text-ink"
            >
              <X size={18} aria-hidden="true" />
            </Dialog.Close>
          </div>

          <div className="overflow-y-auto px-4 py-4 sm:px-5">
            <div className="flex items-center gap-3">
              <Button
                compact
                variant="primary"
                data-testid="tour-play"
                onClick={() => {
                  if (elapsed >= 90) setElapsed(0);
                  setPlaying((p) => !p);
                }}
                icon={playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
              >
                {playing ? "Pause" : elapsed > 0 && elapsed < 90 ? "Resume" : "Play 90s"}
              </Button>
              <div className="min-w-0 flex-1">
                <div
                  className="relative h-1.5 overflow-hidden rounded-[1px] bg-inset"
                  role="progressbar"
                  aria-label="Tour progress"
                  aria-valuemin={0}
                  aria-valuemax={90}
                  aria-valuenow={elapsed}
                >
                  <div className="h-full bg-action" style={{ width: `${(elapsed / 90) * 100}%` }} />
                </div>
              </div>
              <span className="gp-readout w-24 text-right text-sm text-ink-2">
                {fmt(elapsed)} / 1:30
              </span>
            </div>

            <ol className="mt-4 grid gap-2 sm:grid-cols-4" aria-label="Tour steps">
              {TOUR_STEPS.map((s, i) => (
                <li key={s.title}>
                  <button
                    type="button"
                    data-testid={`tour-step-${i + 1}`}
                    aria-current={i === step ? "step" : undefined}
                    onClick={() => {
                      setStep(i);
                      setElapsed(s.start);
                    }}
                    className={cx(
                      "gp-press flex min-h-11 w-full cursor-pointer flex-col items-start rounded-m border px-3 py-2 text-left",
                      i === step ? "border-transparent bg-accent-soft text-ink" : "border-line bg-card text-ink-2 hover:bg-inset",
                    )}
                  >
                    <span className="text-xs font-semibold tabular-nums">
                      {s.start}s to {s.end}s
                    </span>
                    <span className="text-sm font-semibold leading-snug text-ink">Step {i + 1}</span>
                  </button>
                </li>
              ))}
            </ol>

            <article className="mt-4 rounded-l border border-line bg-inset p-4" aria-live="polite">
              <p className="gp-label tabular-nums">
                Step {step + 1} · {current.start}s to {current.end}s
              </p>
              <h3 className="mt-1 text-base font-semibold text-ink">{current.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-2">{current.body}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {current.jumps.map((j) => (
                  <Button
                    key={j.tab}
                    variant="primary"
                    compact
                    data-testid={`tour-jump-${j.tab}`}
                    icon={<ArrowRight size={16} aria-hidden="true" />}
                    onClick={() => {
                      setTab(j.tab);
                      setOpen(false);
                      setPlaying(false);
                    }}
                  >
                    {j.label}
                  </Button>
                ))}
              </div>
            </article>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
