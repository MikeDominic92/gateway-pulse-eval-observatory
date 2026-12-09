import fs from "node:fs";
import path from "node:path";
import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";

const HERE = import.meta.dirname;
const QA_DIR = path.join(HERE, "test-results", "qa-metrics");
const BUNDLE_DIR = path.resolve(process.env.BUNDLE_DIR ?? path.join(HERE, "test-results", "bundle"));
const REPO = path.resolve(HERE, "..");

/** Writes qa-report.json (observed gate metrics) and copies the architecture PNGs into the bundle. */
export default class QaReporter implements Reporter {
  private rows: Array<{ title: string; status: string; ms: number }> = [];
  private started = Date.now();

  onBegin() {
    fs.rmSync(QA_DIR, { recursive: true, force: true });
  }

  onTestEnd(test: TestCase, result: TestResult) {
    this.rows.push({ title: test.titlePath().slice(1).join(" > "), status: result.status, ms: result.duration });
  }

  onEnd(result: FullResult) {
    fs.mkdirSync(BUNDLE_DIR, { recursive: true });
    const metrics: Record<string, unknown> = {};
    if (fs.existsSync(QA_DIR)) {
      for (const f of fs.readdirSync(QA_DIR).sort()) {
        metrics[f.replace(/\.json$/, "")] = JSON.parse(fs.readFileSync(path.join(QA_DIR, f), "utf8"));
      }
    }
    const arch: Record<string, number> = {};
    for (const name of ["arch-light.png", "arch-dark.png"]) {
      const src = path.join(REPO, "docs", name);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(BUNDLE_DIR, name));
        arch[name] = fs.statSync(src).size;
      }
    }
    const shots: Record<string, number> = {};
    for (const f of fs.readdirSync(BUNDLE_DIR).filter((x) => x.endsWith(".png"))) shots[f] = fs.statSync(path.join(BUNDLE_DIR, f)).size;
    const count = (s: string) => this.rows.filter((r) => r.status === s).length;
    const report = {
      app: "GatewayPulse",
      repo: "gateway-pulse-eval-observatory",
      seed: 20261207,
      generated_at: new Date().toISOString(),
      overall: result.status,
      duration_ms: Date.now() - this.started,
      tests: { total: this.rows.length, passed: count("passed"), failed: count("failed") + count("timedOut") + count("interrupted"), skipped: count("skipped") },
      architecture_png_bytes: arch,
      screenshot_png_bytes: shots,
      gates: metrics,
      results: this.rows,
    };
    fs.writeFileSync(path.join(BUNDLE_DIR, "qa-report.json"), JSON.stringify(report, null, 2) + "\n");
  }
}
