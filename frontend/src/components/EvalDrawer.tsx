import { useEffect, useRef } from "react";
import { useApp } from "../state/AppState";
import claims from "../../../claims.json";

const THRESHOLD_LABEL: Record<string, string> = {
  fault_attribution_accuracy: "Fault attribution accuracy",
  failover_policy_compliance: "Failover policy compliance",
  calibration_math_error: "Calibration math error",
  secret_header_leak_rate: "Secret header leak rate",
};

export function EvalDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { evals } = useApp();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="drawer" aria-labelledby="eval-title" onClose={onClose} data-testid="eval-drawer">
      <div className="drawer-head">
        <h2 id="eval-title">50/50 golden evals</h2>
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="drawer-body stack">
        <p className="muted">
          evals/golden.jsonl runs against the FastAPI services on a fresh seeded database. The numbers below come from claims.json, which CI
          checks against evals/results/latest.json and golden/results.json.
        </p>
        <p className="big" data-claim="eval_pass">
          {claims.display.eval_pass} <span className="muted" style={{ fontSize: 13 }}>cases pass</span>
        </p>
        {evals && (
          <>
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Release thresholds, scrollable">
              <table>
                <caption className="sr-only">Release thresholds</caption>
                <thead>
                  <tr>
                    <th scope="col">Threshold</th>
                    <th scope="col" className="n">Target</th>
                    <th scope="col" className="n">Actual</th>
                    <th scope="col">Gate</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(evals.thresholds).map(([k, t]) => (
                    <tr key={k}>
                      <td>{THRESHOLD_LABEL[k] ?? k}</td>
                      <td className="n">
                        {t.op} {t.target}
                      </td>
                      <td className="n">{t.actual}</td>
                      <td>
                        <span className={t.pass ? "tag tag-pass" : "tag tag-crit"}>{t.pass ? "PASS" : "FAIL"}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Eval categories, scrollable">
              <table>
                <caption className="sr-only">Eval categories with Wilson 95% intervals</caption>
                <thead>
                  <tr>
                    <th scope="col">Category</th>
                    <th scope="col" className="n">Passed</th>
                    <th scope="col" className="n">Wilson 95% CI</th>
                  </tr>
                </thead>
                <tbody>
                  {evals.categories.map((c) => (
                    <tr key={c.name}>
                      <td>{c.name}</td>
                      <td className="n">
                        {c.passed}/{c.total}
                      </td>
                      <td className="n">
                        [{c.wilson_low.toFixed(4)}, {c.wilson_high.toFixed(4)}]
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mono muted">
              overall Wilson 95% CI [{evals.metrics.overall_wilson_ci_95.low.toFixed(4)}, {evals.metrics.overall_wilson_ci_95.high.toFixed(4)}] · secret leak rate{" "}
              <span data-claim="secret_leak_rate">{claims.display.secret_leak_rate}</span> · failover policy compliance{" "}
              <span data-claim="policy_compliance">{claims.display.policy_compliance}</span>
            </p>
          </>
        )}
      </div>
    </dialog>
  );
}
