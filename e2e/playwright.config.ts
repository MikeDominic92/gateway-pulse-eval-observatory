import { defineConfig, devices } from "@playwright/test";

// Serves frontend/dist (built with VITE_APP_MODE=browser) through `vite preview`.
// CI starts the preview itself and passes BASE_URL; locally the webServer below does it.
const port = Number(process.env.PREVIEW_PORT ?? 4173);
const baseURL = process.env.BASE_URL ?? `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: ".",
  testMatch: ["*.spec.ts"],
  outputDir: "test-results",
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  retries: 0,
  reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }], ["./qa-reporter.ts"]],
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: `npx vite preview --host 127.0.0.1 --port ${port} --strictPort`,
        cwd: "../frontend",
        url: baseURL,
        reuseExistingServer: true,
        timeout: 60_000,
      },
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    acceptDownloads: true,
    launchOptions: { args: ["--no-sandbox"] },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
});
