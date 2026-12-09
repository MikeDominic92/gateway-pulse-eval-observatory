import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";

/*
 * Craft QA capture: writes qa-craft/<viewport>-<theme>-<view>.png plus qa-craft/audit.json and
 * fails on any console error, horizontal overflow, clipped header control, or sub-44px mobile target.
 * Set QA_CRAFT_DIR to redirect output (the static fallback run writes to a separate folder).
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(process.env.QA_CRAFT_DIR ?? path.join(HERE, "..", "qa-craft"));

interface Capture {
  file: string;
  width: number;
  height: number;
  theme: "dark" | "light";
  tab: "matrix" | "repro";
  prepare?: "simulate" | "repro";
}

const CAPTURES: Capture[] = [
  { file: "1440x900-dark-matrix.png", width: 1440, height: 900, theme: "dark", tab: "matrix", prepare: "simulate" },
  { file: "1440x900-light-matrix.png", width: 1440, height: 900, theme: "light", tab: "matrix", prepare: "simulate" },
  { file: "1440x900-dark-repro.png", width: 1440, height: 900, theme: "dark", tab: "repro", prepare: "repro" },
  { file: "390x844-dark-matrix.png", width: 390, height: 844, theme: "dark", tab: "matrix" },
  { file: "390x844-light-matrix.png", width: 390, height: 844, theme: "light", tab: "matrix" },
];

interface AuditRow {
  file: string;
  viewport: string;
  theme: string;
  tab: string;
  runtime: string;
  console_errors: string[];
  horizontal_overflow_px: number;
  clipped_header_controls: string[];
  small_touch_targets: string[];
}

async function audit(page: Page, mobile: boolean) {
  return page.evaluate((isMobile) => {
    const SEL =
      "button, a[href], input:not([type='hidden']), select, textarea, [role='button'], [role='tab'], [role='switch'], [role='radio'], [role='combobox']";
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      if (el.closest("[aria-hidden='true'], [inert]")) return false;
      return (el as HTMLElement).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    };
    const name = (el: Element) =>
      `${el.tagName.toLowerCase()}[${el.getAttribute("data-testid") || el.getAttribute("aria-label") || (el.textContent || "").trim().slice(0, 32)}]`;
    const vw = window.innerWidth;
    const header = document.querySelector("[data-testid='top-bar']");
    const clipped = header
      ? Array.from(header.querySelectorAll(SEL))
          .filter(visible)
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.right > vw + 0.5 || r.left < -0.5;
          })
          .map(name)
      : ["missing top-bar"];
    const small = isMobile
      ? Array.from(document.querySelectorAll(SEL))
          .filter(visible)
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width < 43.5 || r.height < 43.5;
          })
          .map((el) => {
            const r = el.getBoundingClientRect();
            return `${name(el)} ${r.width.toFixed(1)}x${r.height.toFixed(1)}`;
          })
      : [];
    return {
      overflow: Math.max(0, document.documentElement.scrollWidth - vw),
      clipped,
      small,
    };
  }, mobile);
}

test.describe.configure({ mode: "serial" });

test("craft QA capture: screenshots + audit.json", async ({ browser }) => {
  fs.mkdirSync(OUT, { recursive: true });
  const rows: AuditRow[] = [];

  for (const c of CAPTURES) {
    const context = await browser.newContext({ viewport: { width: c.width, height: c.height }, reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto(`/?profile=openrouter-multi-provider&tab=${c.tab}&theme=${c.theme}`);
    await expect(page.getByTestId("runtime-badge")).not.toHaveAttribute("data-mode", "probing");
    await expect(page.getByTestId("profile-context")).toHaveAttribute("data-active-profile", "openrouter-multi-provider");
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(c.theme);

    if (c.prepare === "simulate") {
      await page.getByTestId("simulate-btn").click();
      await expect(page.getByTestId("sim-summary")).toBeVisible();
      await expect(page.getByTestId("sim-kit")).toBeVisible();
    }
    if (c.prepare === "repro") {
      await expect(page.getByTestId("desk-kit")).toBeVisible();
      await page.getByTestId("repro-generate").click();
      await expect(page.getByTestId("leak-check")).toContainText("PASS");
    }
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      window.scrollTo(0, 0);
    });
    // Let toasts from the prepare step clear so they are not baked into the capture.
    await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 8_000 });

    const a = await audit(page, c.width <= 768);
    await page.screenshot({ path: path.join(OUT, c.file), fullPage: true, animations: "disabled" });
    rows.push({
      file: c.file,
      viewport: `${c.width}x${c.height}`,
      theme: c.theme,
      tab: c.tab,
      runtime: (await page.getByTestId("runtime-badge").getAttribute("data-mode")) ?? "unknown",
      console_errors: errors,
      horizontal_overflow_px: a.overflow,
      clipped_header_controls: a.clipped,
      small_touch_targets: a.small,
    });
    await context.close();
  }

  const totals = {
    captures: rows.length,
    console_errors: rows.reduce((n, r) => n + r.console_errors.length, 0),
    horizontal_overflow: rows.filter((r) => r.horizontal_overflow_px > 0).length,
    clipped_header_controls: rows.reduce((n, r) => n + r.clipped_header_controls.length, 0),
    small_touch_targets_mobile: rows.reduce((n, r) => n + r.small_touch_targets.length, 0),
  };
  fs.writeFileSync(path.join(OUT, "audit.json"), `${JSON.stringify({ seed: 20261207, totals, captures: rows }, null, 2)}\n`);

  expect(totals.console_errors, "zero console errors").toBe(0);
  expect(totals.horizontal_overflow, "zero horizontal overflow").toBe(0);
  expect(totals.clipped_header_controls, "zero right-edge clipped header controls").toBe(0);
  expect(totals.small_touch_targets_mobile, "zero mobile touch targets below 44px").toBe(0);
});
