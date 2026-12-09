import { useState, type RefObject } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Link2, ShieldCheck, X } from "lucide-react";
import { useApp } from "../state/AppState";
import { Button, Meter, Pill, cx } from "./ui";
import { fmtDec, fmtPct, shortHash, titleCase } from "../lib/format";

const THRESHOLD_LABEL: Record<string, string> = {
  fault_attribution_accuracy: "Fault Attribution Accuracy",
  failover_policy_compliance: "Failover Policy Compliance",
  calibration_math_error: "Calibration Math Error",
  secret_header_leak_rate: "Secret Header Leak Rate",
};

export function EvalDrawer({
  open,
  onOpenChange,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const { evals, chain, refreshChain } = useApp();
  const [verifying, setVerifying] = useState(false);

  return (
    <Dialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <Dialog.Portal>
        <Dialog.Backdrop className="gp-dialog-backdrop gp-fade fixed inset-0 z-50" />
        <Dialog.Popup
          data-testid="eval-drawer"
          finalFocus={returnFocus}
          className="gp-drawer fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-line-strong bg-card text-ink shadow-popover outline-none focus-visible:outline-2 focus-visible:outline-ring"
        >
          <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
            <div className="min-w-0">
              <p className="font-code text-[0.6875rem] text-ink-3">evals/golden.jsonl</p>
              <Dialog.Title className="font-head text-lg font-semibold">Eval Suite</Dialog.Title>
              <Dialog.Description className="text-sm text-ink-2">
                {evals?.suite_name ?? "GatewayPulse 50-Case Golden Eval Suite"}
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label="Close eval suite drawer"
              className="gp-press inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-m text-ink-2 hover:bg-inset hover:text-ink"
            >
              <X size={18} aria-hidden="true" />
            </Dialog.Close>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-5">
            {evals ? (
              <>
                <section aria-labelledby="eval-score" className="rounded-l border border-line bg-inset p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p id="eval-score" className="gp-label">
                        Golden scorecard
                      </p>
                      <p className="gp-readout text-3xl font-medium" data-testid="eval-scorecard">
                        {evals.passed_cases}/{evals.total_cases}
                      </p>
                    </div>
                    <Pill tone={evals.overall_pass ? "pass" : "block"} dot>
                      {evals.overall_pass ? "GATE PASS" : "GATE BLOCK"}
                    </Pill>
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                    <div>
                      <dt className="text-ink-3">Brier Skill Score</dt>
                      <dd className="font-semibold tabular-nums">{fmtDec(evals.metrics.brier_skill_score, 3)}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-3">Wilson 95% CI</dt>
                      <dd className="font-semibold tabular-nums">
                        [{fmtDec(evals.metrics.overall_wilson_ci_95.low, 4)}, {fmtDec(evals.metrics.overall_wilson_ci_95.high, 4)}]
                      </dd>
                    </div>
                  </dl>
                </section>

                <section aria-labelledby="eval-thresholds">
                  <h3 id="eval-thresholds" className="gp-label">
                    Threshold badges
                  </h3>
                  <ul className="mt-2 grid gap-2">
                    {Object.entries(evals.thresholds).map(([k, t]) => (
                      <li key={k} className="flex items-center justify-between gap-3 rounded-m border border-line px-3 py-2">
                        <span className="min-w-0">
                          <span className="block text-sm font-medium text-ink">{THRESHOLD_LABEL[k] ?? titleCase(k)}</span>
                          <span className="block text-xs tabular-nums text-ink-3">
                            actual {fmtDec(t.actual, 4)} {t.op} target {fmtDec(t.target, 4)}
                          </span>
                        </span>
                        <Pill tone={t.pass ? "pass" : "block"} dot>
                          {t.pass ? "PASS" : "FAIL"}
                        </Pill>
                      </li>
                    ))}
                  </ul>
                </section>

                <section aria-labelledby="eval-cats">
                  <h3 id="eval-cats" className="gp-label">
                    Category pass bars
                  </h3>
                  <ul className="mt-2 space-y-3">
                    {evals.categories.map((c) => (
                      <li key={c.name}>
                        <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
                          <span className="font-medium text-ink">{c.name}</span>
                          <span className="font-semibold tabular-nums text-pass">
                            {c.passed}/{c.total}
                          </span>
                        </div>
                        <Meter value={c.passed} max={c.total} tone="pass" label={`${c.name} pass rate`} />
                        <p className="mt-1 text-xs tabular-nums text-ink-3">
                          Wilson 95% CI [{fmtDec(c.wilson_low, 4)}, {fmtDec(c.wilson_high, 4)}] · {fmtPct(c.passed / c.total, 0)}
                        </p>
                      </li>
                    ))}
                  </ul>
                </section>
              </>
            ) : (
              <p className="text-sm text-ink-2">Loading eval results…</p>
            )}

            <section aria-labelledby="eval-chain" className="rounded-m border border-line p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 id="eval-chain" className="gp-label">
                  SHA-256 receipt chain
                </h3>
                {chain ? (
                  <Pill tone={chain.verified ? "pass" : "block"} dot data-testid="drawer-chain-status">
                    {chain.verified ? "VERIFIED" : "BROKEN"}
                  </Pill>
                ) : null}
              </div>
              <dl className="mt-2 space-y-1 text-sm">
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">Chain length</dt>
                  <dd className="font-semibold tabular-nums">{chain?.chain_length ?? "n/a"}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">Head hash</dt>
                  <dd className="font-code text-xs tabular-nums">{shortHash(chain?.head_hash)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">Broken links</dt>
                  <dd className={cx("font-semibold tabular-nums", chain && chain.broken_links.length ? "text-block" : "text-pass")}>
                    {chain?.broken_links.length ?? 0}
                  </dd>
                </div>
              </dl>
              <Button
                className="mt-3 w-full"
                variant="secondary"
                disabled={verifying}
                icon={verifying ? <Link2 size={16} aria-hidden="true" /> : <ShieldCheck size={16} aria-hidden="true" />}
                onClick={async () => {
                  setVerifying(true);
                  try {
                    await refreshChain();
                  } finally {
                    setVerifying(false);
                  }
                }}
              >
                Re-verify chain
              </Button>
            </section>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
