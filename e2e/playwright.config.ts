import fs from "node:fs";
import { defineConfig, devices, chromium } from "@playwright/test";

const baseURL = process.env.BASE_URL ?? "http://127.0.0.1:8000";

/** Prefer an explicit executable, then the bundled Playwright Chromium, then system Chrome on Linux. */
function resolveExecutable(): string | undefined {
  const explicit = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (explicit) return explicit;
  let bundled = "";
  try {
    bundled = chromium.executablePath();
  } catch {
    bundled = "";
  }
  if (bundled && fs.existsSync(bundled)) return undefined;
  if (process.platform === "linux" && fs.existsSync("/usr/bin/google-chrome")) return "/usr/bin/google-chrome";
  return undefined;
}

const executablePath = resolveExecutable();

export default defineConfig({
  testDir: ".",
  testMatch: ["*.spec.ts"],
  outputDir: "test-results",
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  retries: 0,
  reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    acceptDownloads: true,
    reducedMotion: "reduce",
    launchOptions: executablePath ? { executablePath, args: ["--disable-gpu", "--no-sandbox"] } : { args: ["--no-sandbox"] },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
});
