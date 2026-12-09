import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { BUNDLE_DIR, boot, ensureDockOpen, expectClean, guard, openMode, recordMetric, runStream } from "./helpers";

const VIEWPORTS = [
  { w: 360, h: 800 },
  { w: 390, h: 844 },
  { w: 1440, h: 900 },
];
const THEMES = ["dark", "light"] as const;
const MODES = ["matrix", "traces", "calibration", "repro", "architecture"] as const;
const SHOTS = new Set(["1440x900-dark", "1440x900-light", "390x844-light", "390x844-dark"]);

const INTERACTIVE = "button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=switch], [role=tab], [role=menuitem], [role=separator][tabindex]";

async function layoutAudit(page: Page, mobile: boolean) {
  return page.evaluate(
    ({ sel, mobile }) => {
      const vw = window.innerWidth;
      const visible = (el: Element) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && !el.closest(".sr-only") && !el.closest("[hidden]");
      };
      const all = Array.from(document.querySelectorAll(sel)).filter(visible);
      const header = Array.from(document.querySelectorAll(`.bezel :is(${sel})`)).filter(visible);
      const clipped = header
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.right > vw + 0.5 || r.left < -0.5)
        .map(({ el }) => (el as HTMLElement).innerText || el.getAttribute("aria-label") || el.tagName);
      const small = mobile
        ? all
            .map((el) => ({ el, r: el.getBoundingClientRect() }))
            .filter(({ r }) => r.width < 44 - 0.5 || r.height < 44 - 0.5)
            .map(({ el, r }) => `${el.tagName.toLowerCase()}[${(el as HTMLElement).dataset.testid ?? (el as HTMLElement).innerText?.slice(0, 30) ?? ""}] ${Math.round(r.width)}x${Math.round(r.height)}`)
        : [];
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: vw,
        interactive: all.length,
        clipped,
        small,
      };
    },
    { sel: INTERACTIVE, mobile },
  );
}

for (const vp of VIEWPORTS) {
  for (const theme of THEMES) {
    const key = `${vp.w}x${vp.h}-${theme}`;
    test(`${key}: layout, touch targets, axe WCAG 2.2 AA across every view`, async ({ page, baseURL }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: vp.w, height: vp.h });
      const issues = guard(page, baseURL!);
      await boot(page);
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      if (theme === "light") {
        await page.getByTestId("theme-toggle").click();
        await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
        expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(241, 245, 249)");
      } else {
        expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(7, 11, 18)");
      }
      const mobile = vp.w < 768;
      const perView: Record<string, unknown> = {};
      let axeTotal = 0;
      for (const mode of MODES) {
        await openMode(page, mode);
        if (mobile && mode === "matrix") await ensureDockOpen(page);
        await page.waitForTimeout(150);
        const audit = await layoutAudit(page, mobile);
        expect(audit.scrollWidth, `${mode} horizontal overflow`).toBeLessThanOrEqual(audit.innerWidth);
        expect(audit.clipped, `${mode} clipped header controls`).toEqual([]);
        expect(audit.small, `${mode} touch targets under 44x44`).toEqual([]);
        const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag22aa"]).analyze();
        const v = axe.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).slice(0, 4).join(" | ")}`);
        expect(v, `${mode} axe violations`).toEqual([]);
        axeTotal += axe.violations.length;
        perView[mode] = { overflow_px: Math.max(0, audit.scrollWidth - audit.innerWidth), clipped_header_controls: audit.clipped.length, undersized_targets: audit.small.length, interactive_checked: audit.interactive, axe_violations: axe.violations.length, axe_passes: axe.passes.length };
      }
      if (SHOTS.has(key)) {
        await openMode(page, "matrix");
        if (!mobile) {
          await ensureDockOpen(page);
          await page.getByTestId("knob-midStreamError").click();
          await page.getByTestId("knob-utf8Split").click();
          await page.getByTestId("primary-action").click();
          await expect(page.getByTestId("stream-badges")).toContainText("FAILOVER BLOCKED", { timeout: 15_000 });
        } else {
          await page.getByTestId("dock-toggle").click();
          await page.getByTestId("primary-action").click();
          await expect(page.getByTestId("circuit-provider-alpha")).toHaveAttribute("data-state", "open");
        }
        await expect(page.getByTestId("toasts").locator(".toast")).toHaveCount(0, { timeout: 8000 });
        await page.mouse.move(0, vp.h - 1);
        await page.evaluate(() => window.scrollTo(0, 0));
        fs.mkdirSync(BUNDLE_DIR, { recursive: true });
        await page.screenshot({ path: path.join(BUNDLE_DIR, `${key}.png`) });
      }
      expectClean(issues);
      recordMetric(`viewport_${key}`, { viewport: `${vp.w}x${vp.h}`, theme, axe_violations_total: axeTotal, views: perView, ...{ console_errors: issues.console.length, page_errors: issues.pageErrors.length, external_requests: issues.external.length, http_4xx_5xx: issues.badResponses.length } });
    });
  }
}

test("mobile dock collapses by default and expands without blocking page scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  await expect(page.getByTestId("dock-toggle")).toHaveAttribute("aria-expanded", "false");
  await runStream(page);
  const dock = await page.getByTestId("sse-dock").boundingBox();
  expect(dock!.height).toBeLessThan(844 * 0.75);
  await page.getByTestId("dock-toggle").click();
  await page.mouse.wheel(0, 1200);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});
