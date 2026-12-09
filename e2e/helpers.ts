import fs from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

export const SEED = 20261207;
export const QA_DIR = path.resolve(import.meta.dirname, "test-results", "qa-metrics");
/** Where screenshots and qa-report.json land. Override with BUNDLE_DIR. */
export const BUNDLE_DIR = path.resolve(process.env.BUNDLE_DIR ?? path.join(import.meta.dirname, "test-results", "bundle"));

export interface Issues {
  console: string[];
  pageErrors: string[];
  external: string[];
  badResponses: string[];
  apiCalls: string[];
}

/** Attach listeners that collect console errors, page errors, egress and HTTP >= 400. */
export function guard(page: Page, baseURL: string): Issues {
  const origin = new URL(baseURL).origin;
  const issues: Issues = { console: [], pageErrors: [], external: [], badResponses: [], apiCalls: [] };
  page.on("console", (m) => {
    if (m.type() === "error") issues.console.push(m.text());
  });
  page.on("pageerror", (e) => issues.pageErrors.push(e.message));
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.protocol !== "http:" && u.protocol !== "https:") return;
    if (u.origin !== origin) issues.external.push(r.url());
    if (u.pathname.startsWith("/api/")) issues.apiCalls.push(r.url());
  });
  page.on("response", (r) => {
    if (r.status() >= 400) issues.badResponses.push(`${r.status()} ${r.url()}`);
  });
  return issues;
}

export function expectClean(issues: Issues) {
  expect(issues.pageErrors, "page errors").toEqual([]);
  expect(issues.console, "console errors").toEqual([]);
  expect(issues.external, "external requests").toEqual([]);
  expect(issues.badResponses, "HTTP >= 400").toEqual([]);
  expect(issues.apiCalls, "/api/* calls in browser mode").toEqual([]);
}

export async function boot(page: Page, url = "/") {
  await page.goto(url);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
}

export async function openMode(page: Page, mode: "matrix" | "traces" | "calibration" | "repro" | "architecture") {
  if (mode === "architecture") {
    await page.getByTestId("utility-trigger").click();
    await page.getByRole("menuitem", { name: "Architecture & Proof" }).click();
  } else {
    await page.getByTestId(`mode-${mode}`).click();
  }
  await expect(page.getByTestId(`panel-${mode}`)).toBeVisible();
}

export async function ensureDockOpen(page: Page) {
  const t = page.getByTestId("dock-toggle");
  if ((await t.getAttribute("aria-expanded")) !== "true") await t.click();
  await expect(t).toHaveAttribute("aria-expanded", "true");
}

export async function runStream(page: Page) {
  await ensureDockOpen(page);
  await page.getByTestId("run-stream").click();
  await expect(page.getByTestId("run-stream")).toBeEnabled({ timeout: 15_000 });
}

export function recordMetric(name: string, data: unknown) {
  fs.mkdirSync(QA_DIR, { recursive: true });
  fs.writeFileSync(path.join(QA_DIR, `${name.replace(/[^a-z0-9._-]+/gi, "_")}.json`), JSON.stringify(data, null, 2));
}

// Assembled from fragments so this file never matches the repo's own copy gate.
const j = (...parts: string[]) => parts.join("");
export const BANNED_TEXT: RegExp[] = [
  new RegExp(j("Ra", "nk\\s*#"), "i"),
  new RegExp(j("\\bTi", "er\\s*[123]\\b"), "i"),
  new RegExp(j("\\(#", "(?:7|10|16)\\)")),
  new RegExp(j("\\bdre", "am\\b"), "i"),
  new RegExp(j("\\bback", "up\\b"), "i"),
  new RegExp(j("At a gl", "ance"), "i"),
  new RegExp(j("Static pre", "view"), "i"),
  new RegExp(j("\\b(?:", ["sea" + "mless", "rob" + "ust", "cutting" + "-edge", "lever" + "age", "empo" + "wer", "unle" + "ash", "super" + "charge", "trans" + "form", "command " + "center"].join("|"), ")"), "i"),
  /[\u2013\u2014]/,
];
