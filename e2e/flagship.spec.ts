import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect, type Page } from "@playwright/test";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, "screenshots");
fs.mkdirSync(SHOTS, { recursive: true });

const PROFILES = ["openrouter-multi-provider", "deepgram-realtime-voice", "talkdesk-agent-eval-gate"] as const;
const PROFILE_LABELS: Record<(typeof PROFILES)[number], string> = {
  "openrouter-multi-provider": "OpenRouter Router",
  "deepgram-realtime-voice": "Deepgram Voice",
  "talkdesk-agent-eval-gate": "Talkdesk Eval Gate",
};
const TABS = ["matrix", "traces", "calibration", "repro", "architecture"] as const;
const VIEWPORTS = [
  { width: 320, height: 728 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
] as const;
const THEMES = ["light", "dark"] as const;

/** Every test fails on any console error or uncaught page error. */
const test = base.extend<{ consoleGuard: void }>({
  consoleGuard: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") problems.push(`console.error: ${msg.text()}`);
      });
      page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
      await use();
      expect(problems, "zero console errors and zero uncaught page errors").toEqual([]);
    },
    { auto: true },
  ],
});

async function ready(page: Page, profile: string = PROFILES[0]) {
  await expect(page.getByTestId("runtime-badge")).not.toHaveAttribute("data-mode", "probing");
  await expect(page.getByTestId("profile-context")).toHaveAttribute("data-active-profile", profile);
}

async function openTab(page: Page, tab: (typeof TABS)[number]) {
  await page.getByTestId(`tab-${tab}`).click();
  await expect(page.getByTestId(`tab-${tab}`)).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(new RegExp(`tab=${tab}`));
}

async function openLab(page: Page) {
  await page.getByTestId("lab-open").click();
  await expect(page.getByTestId("lab-popover")).toBeVisible();
}

async function chainLength(page: Page): Promise<number> {
  const text = (await page.getByTestId("chain-status").textContent()) ?? "";
  const m = text.match(/(\d+)\s+receipts/);
  return m ? Number(m[1]) : -1;
}

test.describe("GatewayPulse flagship", () => {
  test("boots cleanly in dark mode with runtime status, ticker strip and default profile", async ({ page }) => {
    await page.goto("/");
    await ready(page);
    expect(await page.evaluate(() => document.documentElement.dataset.theme), "dark is the first-load default").toBe("dark");
    const mode = await page.getByTestId("runtime-badge").getAttribute("data-mode");
    expect(["live", "mock"]).toContain(mode);
    const runtime = mode === "live" ? "Live API" : "Standalone Preview";
    await expect(page.getByTestId("runtime-badge")).toContainText(runtime);
    await expect(page.getByTestId("top-bar")).toBeVisible();
    await expect(page.getByTestId("top-bar")).not.toContainText("Target");
    await expect(page.getByTestId("top-bar")).not.toContainText("Reset Demo Data");
    const strip = page.getByTestId("kpi-strip");
    await expect(strip).toBeVisible();
    for (const id of ["kpi-p50", "kpi-p95", "kpi-p99", "kpi-429", "kpi-failover", "kpi-burn", "kpi-breakers"]) {
      await expect(strip.getByTestId(id)).toBeVisible();
    }
    await expect(page.getByTestId("provider-matrix")).toBeVisible();

    // Lab & Evals popover holds runtime, seed status and utilities; Escape closes it.
    await openLab(page);
    await expect(page.getByTestId("runtime-status")).toHaveText(runtime);
    await expect(page.getByTestId("lab-popover")).toContainText("20261207");
    await expect(page.getByTestId("eval-drawer-open")).toContainText("50/50");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("lab-popover")).toBeHidden();
  });

  test("operator workflow: guard controls, pre-flight verdict, repro kit, Cmd/Ctrl+Enter", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/?profile=openrouter-multi-provider&tab=matrix");
    await ready(page);

    // Pre-flight verdict adapts instantly to the cost ceiling and retry cap.
    const verdict = page.getByTestId("preflight-verdict");
    await expect(verdict).toHaveAttribute("data-cost-verdict", "within");
    await page.getByTestId("sim-ceiling").fill("5");
    await expect(verdict).toHaveAttribute("data-cost-verdict", "reroute");
    await expect(page.getByTestId("verdict-cost")).toContainText("provider-gamma");
    await page.getByTestId("sim-ceiling").fill("1");
    await expect(verdict).toHaveAttribute("data-cost-verdict", "block");
    await page.getByTestId("sim-cost-guard").click();
    await expect(verdict).toHaveAttribute("data-cost-verdict", "alert");
    await page.getByTestId("sim-cost-guard").click();
    await page.getByTestId("sim-ceiling").fill("12.5");
    await page.getByTestId("sim-retry-cap-3").click();
    await expect(page.getByTestId("sim-retry-cap-3")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("verdict-retry")).toContainText("3 retries");

    // Cmd/Ctrl+Enter injects and runs the active simulation from outside a form.
    await page.locator("body").click({ position: { x: 2, y: 2 }, force: true });
    await page.keyboard.press("ControlOrMeta+Enter");
    const summary = page.getByTestId("sim-summary");
    await expect(summary).toBeVisible();
    await expect(page.getByTestId("sim-retries")).toContainText("cap 3");

    // Repro kit: copy cURL / Python / status update with inline feedback, export trace JSON.
    await page.getByTestId("sim-kit-curl").click();
    await expect(page.getByTestId("sim-kit-curl")).toHaveText(/Copied/);
    const curl = await page.evaluate(() => navigator.clipboard.readText());
    expect(curl).toContain("curl -sS -N");
    expect(curl).toContain("X-GatewayPulse-Retry-Cap: 3");
    expect(curl).toContain("X-GatewayPulse-Fallbacks: provider-alpha,provider-gamma");
    expect(curl).toContain("$GATEWAY_API_KEY");
    await page.getByTestId("sim-kit-python").click();
    await expect(page.getByTestId("sim-kit-python")).toHaveText(/Copied/);
    const py = await page.evaluate(() => navigator.clipboard.readText());
    expect(py).toContain("RETRY_CAP = 3");
    expect(py).toContain("TIMEOUT_S = 30");
    await page.getByTestId("sim-kit-status").click();
    await expect(page.getByTestId("sim-kit-status")).toHaveText(/Copied/);
    const status = await page.evaluate(() => navigator.clipboard.readText());
    expect(status).toMatch(/^\[(Monitoring|Investigating|Identified)\]/);
    expect(status).toContain("retry cap 3");
    expect(status).not.toMatch(/[\u2013\u2014]| - /);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("sim-kit-json").click()]);
    expect(download.suggestedFilename()).toMatch(/\.trace\.json$/);
    const exported = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
    expect(exported.receipt.algorithm).toBe("SHA-256");
    expect(exported.receipt.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(exported.guard_config.retry_cap).toBe(3);
    await expect(page.getByTestId("sim-kit-json")).toHaveText(/Exported/);

    // The same kit lives in the Repro & Outage Desk for any selected trace.
    await openTab(page, "repro");
    await expect(page.getByTestId("desk-kit")).toBeVisible();
    await page.getByTestId("desk-kit-status").click();
    await expect(page.getByTestId("desk-kit-status")).toHaveText(/Copied/);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Next update");

    // Shortcut from another view jumps back to the matrix and runs again.
    await page.locator("body").click({ position: { x: 2, y: 2 }, force: true });
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.getByTestId("tab-matrix")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("sim-summary")).toBeVisible();
  });

  test("profile switching via ?profile= URL applies in under 1000ms", async ({ page }) => {
    for (const p of PROFILES) {
      await page.goto(`/?profile=${p}`, { waitUntil: "domcontentloaded" });
      const elapsed = await page.waitForFunction(
        (id) => {
          const el = document.querySelector('[data-testid="profile-context"]');
          if (!el || el.getAttribute("data-active-profile") !== id) return false;
          const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
          return performance.now() - (nav ? nav.domContentLoadedEventEnd : 0);
        },
        p,
        { timeout: 5_000 },
      );
      const ms = (await elapsed.jsonValue()) as number;
      expect(ms, `${p} data ready after DOMContentLoaded`).toBeLessThan(1000);
      await expect(page.getByTestId("profile-switcher")).toContainText(PROFILE_LABELS[p]);
    }
  });

  test("profile switching via the top-bar switcher syncs URL in under 1000ms", async ({ page }) => {
    await page.goto("/?profile=openrouter-multi-provider");
    await ready(page);
    for (const p of [PROFILES[1], PROFILES[2], PROFILES[0]]) {
      await page.getByTestId("profile-switcher").click();
      const option = page.getByRole("option", { name: new RegExp(PROFILE_LABELS[p]) });
      await expect(option).toBeVisible();
      const t0 = Date.now();
      await option.click();
      await expect(page.getByTestId("profile-context")).toHaveAttribute("data-active-profile", p, { timeout: 1000 });
      expect(Date.now() - t0).toBeLessThan(1000);
      await expect(page).toHaveURL(new RegExp(`profile=${p}`));
    }
  });

  test("end-to-end: simulate → SSE + isolate → calibration → repro → approve → tour → drawer → architecture → reset", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/?profile=openrouter-multi-provider&tab=matrix&theme=light");
    await ready(page);

    // 1. Fault simulation
    await expect(page.getByTestId("sim-scenario")).toContainText("Upstream 429 Burst");
    await page.getByTestId("simulate-btn").click();
    const summary = page.getByTestId("sim-summary");
    await expect(summary).toBeVisible();
    await expect(summary).toContainText(/tr-(sim-)?or-/);
    await expect(summary).toContainText("429");
    await expect(page.getByTestId("circuit-provider-beta")).toContainText("open");
    await expect(page.getByTestId("kpi-failover")).toContainText("100%");

    // 2. SSE frames + 3-way isolation
    await page.getByTestId("inspect-trace").click();
    await expect(page.getByTestId("tab-traces")).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/tab=traces/);
    await expect(page.getByTestId("sse-viewer")).toBeVisible();
    expect(await page.getByTestId("sse-frame").count()).toBeGreaterThanOrEqual(1);
    await page.getByTestId("isolate-btn").click();
    const result = page.getByTestId("isolation-result");
    await expect(result).toHaveAttribute("data-verdict", "upstream_provider");
    await expect(page.getByTestId("isolator-card-client")).toHaveAttribute("data-status", "cleared");
    await expect(page.getByTestId("isolator-card-gateway")).toHaveAttribute("data-status", "cleared");
    await expect(page.getByTestId("isolator-card-upstream_provider")).toHaveAttribute("data-status", "fault");
    await expect(page.getByTestId("isolator-card-upstream_provider")).toContainText("FAULT");

    // Filter: anomaly trace with premature EOF marker
    await page.getByTestId("trace-filter").click();
    await page.getByRole("option", { name: "SSE frames present" }).click();
    await page.locator('[data-testid^="trace-item-"]', { hasText: /SSE_PREMATURE_EOF/ }).first().click();
    expect(await page.getByTestId("sse-frame").count()).toBeGreaterThan(3);
    await expect(page.locator('[data-testid="sse-frame"][data-anomaly="premature_eof"]')).toBeVisible();

    // 3. Calibration lab: BSS + Wilson CI SVG chart
    await openTab(page, "calibration");
    await expect(page.getByTestId("release-gate")).toContainText("PASS");
    await expect(page.getByTestId("kpi-bss")).toContainText(/0\.\d{4}/);
    await expect(page.getByTestId("kpi-wilson")).toContainText(/\[0\.\d+,\s*[01]\.\d+\]/);
    const chart = page.getByTestId("reliability-chart");
    await expect(chart).toBeVisible();
    expect(await chart.locator("[data-testid^='reliability-bin-']").count()).toBe(5);
    await page.getByTestId("reliability-bin-4").click();
    await expect(page.getByTestId("bin-inspector")).toContainText("0.8");
    await expect(page.getByTestId("latency-eval-chart")).toBeVisible();

    // 4. Scrubbed repro with zero secret leaks
    await openTab(page, "traces");
    await page.getByTestId("isolate-btn").click();
    await expect(page.getByTestId("isolation-result")).toBeVisible();
    await page.getByTestId("send-to-repro").click();
    await expect(page.getByTestId("tab-repro")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("repro-secret-toggle")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("repro-generate").click();
    await expect(page.getByTestId("leak-check")).toContainText("Secret Header Leak Check: PASS (0 leaks)");
    const curl = (await page.getByTestId("repro-curl").textContent()) ?? "";
    const py = (await page.getByTestId("repro-python").textContent()) ?? "";
    for (const secret of ["demo-token-1234567890", "sk-demo-key-0000", "demo-cookie-4242"]) {
      expect(curl).not.toContain(secret);
      expect(py).not.toContain(secret);
    }
    expect(curl).toContain("<REDACTED_API_KEY>");
    expect(curl).toMatch(/^curl -v /);
    expect(py.trimEnd().split("\n")).toHaveLength(20);
    await expect(page.getByTestId("python-lines")).toContainText("20-line");

    // 5. Human-signed outage approval + SHA-256 chain verification
    await page.getByTestId("verify-chain").click();
    await expect(page.getByTestId("chain-status")).toHaveAttribute("data-verified", "true");
    const before = await chainLength(page);
    await expect(page.getByTestId("guardrail-banner")).toContainText("Zero Autonomous External Send");
    await expect(page.getByTestId("approver-input")).toHaveValue(/\.example\)?$/);
    await page.getByTestId("approve-btn").click();
    await expect(page.getByTestId("outage-status")).toContainText("Approved & signed");
    await expect(page.getByTestId("approval-receipt")).toContainText(/[0-9a-f]{64}/);
    await page.getByTestId("verify-chain").click();
    await expect(page.getByTestId("chain-status")).toHaveAttribute("data-verified", "true");
    await expect.poll(() => chainLength(page)).toBe(before + 1);

    // 6. 90s guided tour (inside Lab & Evals) with one-click step jumps
    await openLab(page);
    await page.getByTestId("tour-open").click();
    const tour = page.getByTestId("tour-dialog");
    await expect(tour).toBeVisible();
    await expect(tour).toContainText("0s to 20s");
    await page.getByTestId("tour-step-2").click();
    await expect(tour).toContainText("3-Way Fault Isolator");
    await page.getByTestId("tour-step-4").click();
    await page.getByTestId("tour-jump-architecture").click();
    await expect(tour).toBeHidden();
    await expect(page.getByTestId("tab-architecture")).toHaveAttribute("aria-selected", "true");

    // 7. Eval suite drawer (inside Lab & Evals)
    await openLab(page);
    await page.getByTestId("eval-drawer-open").click();
    const drawer = page.getByTestId("eval-drawer");
    await expect(drawer).toBeVisible();
    await expect(page.getByTestId("eval-scorecard")).toHaveText("50/50");
    await expect(drawer).toContainText("Secret Header Leak Rate");
    await expect(page.getByTestId("drawer-chain-status")).toContainText("VERIFIED");
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();

    // 8. Architecture graph nodes + SVG download
    const card = page.getByTestId("architecture-card");
    await expect(card).toBeVisible();
    await expect(card).toContainText("50/50 Golden Evals");
    await expect(page.getByTestId("proof-band")).toContainText("122");
    for (const node of ["provider-beta", "fault-isolator", "eval-calibrator"]) {
      const el = page.locator(`[data-testid="arch-node-${node}"]:visible`).first();
      await el.click();
      await expect(el).toHaveAttribute("aria-pressed", "true");
    }
    await expect(page.getByTestId("node-inspector")).toContainText(/Statistical Eval Calibrator/);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-arch-svg").click()]);
    expect(download.suggestedFilename()).toMatch(/\.svg$/);
    const svgPath = await download.path();
    const svg = fs.readFileSync(svgPath, "utf8");
    expect(svg).toContain("<svg");
    expect(svg).toContain("Fault Simulator");
    expect(svg).not.toContain("var(--");

    // 9. Reset workspace (inside Lab & Evals)
    await openLab(page);
    await page.getByTestId("reset-demo").click();
    await expect(page.getByTestId("toast").filter({ hasText: /reset/i })).toBeVisible();
    await openTab(page, "matrix");
    await expect(page.getByTestId("sim-summary")).toHaveCount(0);
    await openTab(page, "repro");
    await page.getByTestId("verify-chain").click();
    await expect.poll(() => chainLength(page)).toBe(before);
    await expect(page.getByTestId("outage-status")).toContainText("Draft pending approval");
  });

  test("talkdesk calibration release gate blocks", async ({ page }) => {
    await page.goto("/?profile=talkdesk-agent-eval-gate&tab=calibration");
    await ready(page, "talkdesk-agent-eval-gate");
    await expect(page.getByTestId("release-gate")).toContainText("BLOCK");
  });

  test("theme toggle and ?theme= param drive data-theme", async ({ page }) => {
    await page.goto("/");
    await ready(page);
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
    await page.goto("/?theme=dark");
    await ready(page);
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
    await page.getByTestId("theme-toggle").click();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");
    await expect(page).toHaveURL(/theme=light/);
    await page.goto("/?theme=light");
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");
  });

  test("1440x900 light architecture card capture", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/?profile=openrouter-multi-provider&tab=architecture&theme=light");
    await ready(page);
    const card = page.getByTestId("architecture-card");
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    const box = await card.boundingBox();
    expect(box, "architecture card has a layout box").not.toBeNull();
    expect(box!.height, "card fits inside a 900px-tall capture").toBeLessThanOrEqual(900);
    expect(box!.width).toBeLessThanOrEqual(1440);
    await page.evaluate(() => document.fonts.ready);
    const out = path.join(SHOTS, "architecture-card.png");
    await card.screenshot({ path: out, animations: "disabled" });
    if (process.env.ARCH_CARD_OUT) {
      fs.mkdirSync(path.dirname(path.resolve(process.env.ARCH_CARD_OUT)), { recursive: true });
      fs.copyFileSync(out, path.resolve(process.env.ARCH_CARD_OUT));
    }
    expect(errors).toEqual([]);
    await context.close();
  });
});

/* ------------------------------------------------------------------ */
/* Multi-viewport layout + accessibility matrix                         */
/* ------------------------------------------------------------------ */

interface LayoutReport {
  scrollWidth: number;
  innerWidth: number;
  clippedHeader: string[];
  smallTargets: string[];
  occluded: string[];
}

async function layoutAudit(page: Page, mobile: boolean): Promise<LayoutReport> {
  return page.evaluate((isMobile) => {
    const describe = (el: Element) => {
      const id = el.getAttribute("data-testid") || el.getAttribute("aria-label") || (el.textContent || "").trim().slice(0, 40);
      return `${el.tagName.toLowerCase()}[${id}]`;
    };
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      if (el.closest("[aria-hidden='true'], [inert]")) return false;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) return false;
      return (el as HTMLElement).checkVisibility ? (el as HTMLElement).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true;
    };
    const SEL =
      "button, a[href], input:not([type='hidden']), select, textarea, [role='button'], [role='tab'], [role='switch'], [role='combobox'], [role='checkbox'], [role='option'], [role='menuitem']";
    const controls = Array.from(document.querySelectorAll(SEL)).filter(visible);

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const header = document.querySelector("[data-testid='top-bar']");
    const clippedHeader = header
      ? Array.from(header.querySelectorAll(SEL))
          .filter(visible)
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.right > vw + 0.5 || r.left < -0.5;
          })
          .map(describe)
      : ["missing header"];

    const smallTargets: string[] = [];
    const occluded: string[] = [];
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      if (isMobile && (r.width < 43.5 || r.height < 43.5)) smallTargets.push(`${describe(el)} ${r.width.toFixed(1)}x${r.height.toFixed(1)}`);
      // Clip the control's rect by every scrolling/clipping ancestor: a control scrolled out of its own
      // scroll box (e.g. a long trace list) is not on screen, so its "center" must be the visible part.
      let left = r.left;
      let top = r.top;
      let right = r.right;
      let bottom = r.bottom;
      for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
        const acs = getComputedStyle(a);
        if (/(auto|scroll|hidden|clip)/.test(acs.overflowX + acs.overflowY)) {
          const ar = a.getBoundingClientRect();
          left = Math.max(left, ar.left);
          top = Math.max(top, ar.top);
          right = Math.min(right, ar.right);
          bottom = Math.min(bottom, ar.bottom);
        }
      }
      if (right - left < 1 || bottom - top < 1) continue;
      const cx = (left + right) / 2;
      const cy = (top + bottom) / 2;
      if (cx > 0 && cx < vw && cy > 0 && cy < vh) {
        const hit = document.elementFromPoint(cx, cy);
        if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) occluded.push(`${describe(el)} by ${describe(hit)}`);
      }
    }
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: vw,
      clippedHeader,
      smallTargets,
      occluded,
    };
  }, mobile);
}

interface ContrastFailure {
  text: string;
  ratio: number;
  fg: string;
  bg: string;
}

async function contrastAudit(page: Page): Promise<{ sampled: number; failures: ContrastFailure[] }> {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const cache = new Map<string, [number, number, number, number]>();
    const rgba = (c: string): [number, number, number, number] => {
      const hit = cache.get(c);
      if (hit) return hit;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "transparent";
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      const v: [number, number, number, number] = [d[0], d[1], d[2], d[3] / 255];
      cache.set(c, v);
      return v;
    };
    const over = (top: number[], bottom: number[]) => {
      const a = top[3];
      return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
    };
    const lum = (c: number[]) => {
      const ch = c.slice(0, 3).map((v) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const ratio = (a: number[], b: number[]) => {
      const l1 = lum(a);
      const l2 = lum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const effectiveBg = (el: Element | null): number[] => {
      const layers: number[][] = [];
      let node: Element | null = el;
      while (node) {
        const c = rgba(getComputedStyle(node).backgroundColor);
        if (c[3] > 0) {
          layers.push(c);
          if (c[3] >= 1) break;
        }
        node = node.parentElement;
      }
      let base = layers.length && layers[layers.length - 1][3] >= 1 ? layers.pop()! : rgba(getComputedStyle(document.documentElement).backgroundColor);
      if (base[3] < 1) base = over(base, [255, 255, 255, 1]);
      for (let i = layers.length - 1; i >= 0; i -= 1) base = over(layers[i], base);
      return base;
    };

    const failures: ContrastFailure[] = [];
    let sampled = 0;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set<Element>();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent || "").trim();
      if (!text) continue;
      const el = n.parentElement;
      if (!el || seen.has(el)) continue;
      seen.add(el);
      if (el.closest("svg, [aria-hidden='true'], [inert], button:disabled, [data-disabled]")) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const bg = effectiveBg(el);
      const fgRaw = rgba(cs.color);
      const fg = fgRaw[3] < 1 ? over(fgRaw, bg) : fgRaw;
      const cr = ratio(fg, bg);
      sampled += 1;
      if (cr < 4.5) failures.push({ text: text.slice(0, 50), ratio: Number(cr.toFixed(2)), fg: cs.color, bg: bg.map((v) => Math.round(v)).join(",") });
    }
    return { sampled, failures };
  });
}

async function focusVisibleAudit(page: Page): Promise<string[]> {
  const issues: string[] = [];
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.locator("body").click({ position: { x: 2, y: 2 }, force: true });
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press("Tab");
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const ring = el.querySelector(".gp-node-ring");
      return {
        name: el.getAttribute("data-testid") || el.getAttribute("aria-label") || el.tagName,
        focusVisible: el.matches(":focus-visible"),
        outline: cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 1,
        ring: ring ? getComputedStyle(ring).opacity !== "0" : false,
      };
    });
    if (!info) continue;
    if (!info.focusVisible || !(info.outline || info.ring)) issues.push(`${info.name} (focus-visible=${info.focusVisible}, outline=${info.outline})`);
  }
  return issues;
}

for (const theme of THEMES) {
  for (const vp of VIEWPORTS) {
    test(`layout + a11y matrix · ${theme} · ${vp.width}x${vp.height}`, async ({ page }) => {
      const mobile = vp.width <= 768;
      await page.setViewportSize(vp);
      for (const tab of TABS) {
        await page.goto(`/?profile=openrouter-multi-provider&tab=${tab}&theme=${theme}`);
        await ready(page);
        expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
        await expect(page.getByTestId(`panel-${tab}`)).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        // Measured charts re-render on the next animation frame; audit the settled layout.
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));

        const layout = await layoutAudit(page, mobile);
        expect(layout.scrollWidth, `${tab}: zero horizontal overflow`).toBeLessThanOrEqual(layout.innerWidth);
        expect(layout.clippedHeader, `${tab}: zero right-edge clipped header controls`).toEqual([]);
        expect(layout.smallTargets, `${tab}: >=44x44 mobile hit targets`).toEqual([]);
        expect(layout.occluded, `${tab}: zero center-occluded controls`).toEqual([]);

        const contrast = await contrastAudit(page);
        expect(contrast.sampled, `${tab}: sampled text nodes`).toBeGreaterThan(20);
        expect(contrast.failures, `${tab}: WCAG 2.2 AA text contrast >= 4.5:1 (${theme})`).toEqual([]);

        if (tab === "matrix") {
          const focusIssues = await focusVisibleAudit(page);
          expect(focusIssues, "visible :focus-visible indicator on keyboard focus").toEqual([]);
          await page.evaluate(() => {
            (document.activeElement as HTMLElement | null)?.blur();
            window.scrollTo(0, 0);
          });
          await page.screenshot({ path: path.join(SHOTS, `${theme}-${vp.width}x${vp.height}.png`), fullPage: true, animations: "disabled" });
        }
      }
    });
  }
}
