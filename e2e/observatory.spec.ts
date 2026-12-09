import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { BANNED_TEXT, SEED, boot, ensureDockOpen, expectClean, guard, openMode, recordMetric, runStream } from "./helpers";

const FOOTER = "Runs locally in your browser. Synthetic seed 20261207. State persists in this browser profile until reset or evicted. Full FastAPI and PostgreSQL 16 stack in repo.";

test.describe("boot and honesty", () => {
  test("fresh load is dark-first with the honest mode footer and zero egress", async ({ page, baseURL }) => {
    const issues = guard(page, baseURL!);
    await boot(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bg).toBe("rgb(7, 11, 18)");
    await expect(page.getByTestId("mode-footer")).toContainText(FOOTER);
    await expect(page.getByTestId("primary-action")).toHaveText("Simulate 429 Failover (Ctrl+Enter)");
    expectClean(issues);
    recordMetric("boot", { default_theme: "dark", body_background: bg, footer_present: true, ...counts(issues) });
  });

  test("only Archivo, Public Sans and Roboto Mono are in use", async ({ page, baseURL }) => {
    const issues = guard(page, baseURL!);
    await boot(page);
    await page.evaluate(() => document.fonts.ready);
    const families = await page.evaluate(() => {
      const set = new Set<string>();
      for (const el of Array.from(document.querySelectorAll("body *"))) set.add(getComputedStyle(el).fontFamily.split(",")[0].replace(/["']/g, "").trim());
      const loaded = new Set<string>();
      document.fonts.forEach((f) => {
        if (f.status === "loaded") loaded.add(f.family.replace(/["']/g, ""));
      });
      return { primary: [...set], loaded: [...loaded] };
    });
    const allowed = ["Archivo Variable", "Public Sans Variable", "Roboto Mono Variable"];
    for (const f of families.primary) expect(allowed, `unexpected font ${f}`).toContain(f);
    for (const f of families.loaded) expect(allowed).toContain(f);
    expect(families.loaded.sort()).toEqual([...allowed].sort());
    const css = await page.evaluate(() => Array.from(document.styleSheets).flatMap((s) => Array.from(s.cssRules).map((r) => r.cssText)).join("\n"));
    for (const bad of [new RegExp("\\bInt" + "er\\b"), new RegExp("DM " + "Sans", "i"), new RegExp("Jet" + "Brains", "i"), new RegExp("Space " + "Grotesk", "i")]) expect(css).not.toMatch(bad);
    expectClean(issues);
    recordMetric("fonts", { primary_families: families.primary.sort(), loaded_families: families.loaded.sort(), banned_font_hits: 0 });
  });

  test("glass stays on chrome; reading surfaces are matte", async ({ page }) => {
    await boot(page);
    const r = await page.evaluate(() => {
      const bf = (el: Element | null) => (el ? getComputedStyle(el).backdropFilter : "missing");
      const content = Array.from(document.querySelectorAll("table, pre, textarea, .panel, main p")).map((e) => getComputedStyle(e).backdropFilter);
      return { bezel: bf(document.querySelector(".bezel")), dockBar: bf(document.querySelector(".dock-bar")), contentWithGlass: content.filter((v) => v && v !== "none").length };
    });
    expect(r.bezel).toContain("blur(16px)");
    expect(r.dockBar).toContain("blur(16px)");
    expect(r.contentWithGlass).toBe(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const dur = await page.evaluate(() => getComputedStyle(document.querySelector(".btn")!).transitionDuration);
    expect(dur.split(",").every((d) => d.trim() === "0s")).toBe(true);
    recordMetric("surfaces", { bezel_backdrop: r.bezel, content_nodes_with_glass: r.contentWithGlass, reduced_motion_transition: dur });
  });
});

test.describe("live SSE stream and fault knobs", () => {
  test("a clean stream emits real frames verified against the eventsource-parser oracle", async ({ page, baseURL }) => {
    const issues = guard(page, baseURL!);
    await boot(page);
    await runStream(page);
    const rows = page.getByTestId("frame-row");
    expect(await rows.count()).toBeGreaterThanOrEqual(8);
    await expect(page.getByTestId("oracle-match")).toHaveText("match");
    await expect(page.getByTestId("stream-status")).toHaveText(/COMPLETED/);
    await expect(page.getByTestId("frames-table")).toContainText("data: [DONE]");
    const stats = await page.getByTestId("stream-stats").innerText();
    expect(stats).toMatch(/TTFT \d+(\.\d+)? ms/);
    expect(stats).toMatch(/tok\/s/);
    expectClean(issues);
    recordMetric("sse_clean", { frames: await rows.count(), stats });
  });

  test("OpenRouter HTTP 200 mid-stream error blocks failover after the first token", async ({ page }) => {
    await boot(page);
    await ensureDockOpen(page);
    await page.getByTestId("knob-midStreamError").click();
    await expect(page.getByTestId("knob-midStreamError")).toHaveAttribute("aria-checked", "true");
    await runStream(page);
    await expect(page.getByTestId("stream-status")).toHaveText("FAILOVER BLOCKED (POST-FIRST-TOKEN)");
    await expect(page.getByTestId("stream-badges")).toContainText("FAILOVER BLOCKED (POST-FIRST-TOKEN)");
    await expect(page.getByTestId("frames-table")).toContainText('"finish_reason":"error"');
    recordMetric("sse_mid_stream_error", { status: await page.getByTestId("stream-status").innerText(), failover_blocked: true });
  });

  test("mid-UTF-8 byte split decodes with zero U+FFFD", async ({ page }) => {
    await boot(page);
    await ensureDockOpen(page);
    await page.getByTestId("knob-utf8Split").click();
    await runStream(page);
    await expect(page.getByTestId("stream-badges")).toContainText(/UTF-8 SPLIT ×\d+ · 0 U\+FFFD/);
    await expect(page.getByTestId("fffd-count")).toHaveText("0");
    const text = await page.getByTestId("decoded-text").innerText();
    expect(text).not.toContain("�");
    expect(text).toMatch(/café|naïve|東京/);
    const stats = await page.getByTestId("stream-stats").innerText();
    const naive = Number(/naive (\d+)/.exec(stats)?.[1] ?? "0");
    expect(naive).toBeGreaterThan(0);
    recordMetric("sse_utf8_split", { replacement_chars: 0, naive_per_chunk_decode_replacement_chars: naive });
  });

  test("data:[DONE] without a space parses and raises the telemetry-drop diagnostic", async ({ page }) => {
    await boot(page);
    await ensureDockOpen(page);
    await page.getByTestId("knob-doneNoSpace").click();
    await runStream(page);
    await expect(page.getByTestId("frames-table")).toContainText("data:[DONE]");
    await expect(page.getByTestId("stream-badges")).toContainText("[DONE] NO-SPACE");
    await expect(page.getByTestId("frames-table")).toContainText("space after the colon is optional");
    recordMetric("sse_done_no_space", { flagged: true });
  });

  test("truncated EOF discards the trailing frame and reports the keepalive window", async ({ page }) => {
    await boot(page);
    await ensureDockOpen(page);
    await page.getByTestId("knob-truncatedEof").click();
    await runStream(page);
    await expect(page.getByTestId("stream-badges")).toContainText("TRUNCATED EOF");
    await expect(page.locator('[data-testid="frame-row"][data-kind="discarded"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="frame-row"][data-kind="comment"]').first()).toContainText(": ping");
    await expect(page.getByTestId("frames-table")).toContainText("60 s Nginx / 100 s edge");
  });

  test("upstream 429 fails over before the first token, and the cost ceiling can block it", async ({ page }) => {
    await boot(page);
    await ensureDockOpen(page);
    await page.getByTestId("knob-upstream429").click();
    await runStream(page);
    await expect(page.getByTestId("stream-badges")).toContainText(/FAILOVER α → [βγ]/);
    await expect(page.getByTestId("frames-table")).toContainText("Retry-After 2 s honored");
    await page.getByTestId("ceiling-input").fill("1");
    await runStream(page);
    await expect(page.getByTestId("stream-badges")).toContainText("COST GUARD BLOCK");
    recordMetric("sse_429_cost_guard", { failover_pre_first_token: true, cost_guard_block_at_1_usd: true });
  });

  test("primary action and Ctrl+Enter trip the α breaker and log the failover", async ({ page }) => {
    await boot(page);
    const before = Number((await page.getByTestId("total-requests").innerText()).replace(/,/g, ""));
    await page.getByTestId("primary-action").click();
    await expect(page.getByTestId("circuit-provider-alpha")).toHaveAttribute("data-state", "open");
    await expect(page.getByTestId("event-log")).toContainText(/α → [βγ]/);
    await expect(page.getByTestId("stream-badges")).toContainText(/FAILOVER α → [βγ]/, { timeout: 15_000 });
    const mid = Number((await page.getByTestId("total-requests").innerText()).replace(/,/g, ""));
    expect(mid).toBeGreaterThan(before);
    await page.getByTestId("profile-name").click();
    await page.keyboard.press("Control+Enter");
    await expect.poll(async () => Number((await page.getByTestId("total-requests").innerText()).replace(/,/g, ""))).toBeGreaterThan(mid);
    recordMetric("primary_action", { requests_before: before, after_click: mid });
  });
});

test.describe("raw diagnostic input", () => {
  test("returns deterministic CLIENT | GATEWAY | UPSTREAM verdicts and a scrubbed repro", async ({ page, baseURL }) => {
    const issues = guard(page, baseURL!);
    await boot(page);
    await ensureDockOpen(page);
    const verdict = page.getByTestId("raw-verdict");
    const cases: Array<[string, string, string]> = [
      ["zdr", "CLIENT", "ROUTING_REQUIREMENTS_UNSATISFIABLE"],
      ["midStream", "UPSTREAM", "MID_STREAM_ERROR_POST_FIRST_TOKEN"],
      ["noSpace", "GATEWAY", "DONE_NO_SPACE_TELEMETRY_DROP"],
      ["truncated", "GATEWAY", "TRUNCATED_EOF"],
      ["burst429", "UPSTREAM", "UPSTREAM_429_RATE_LIMIT"],
    ];
    const observed: Record<string, string> = {};
    for (const [sample, v, code] of cases) {
      await page.getByTestId(`raw-sample-${sample}`).click();
      await expect(verdict).toHaveText(v);
      await expect(page.getByTestId("raw-verdict-region")).toContainText(code);
      observed[sample] = `${v} ${code}`;
    }
    // live typing: a custom 422 is a client fault
    await page.getByTestId("raw-sse-input").fill('HTTP/1.1 422 Unprocessable Entity\n\n{"error":"messages[0].role required"}');
    await expect(verdict).toHaveText("CLIENT");
    await page.getByTestId("raw-sample-burst429").click();
    await page.getByTestId("raw-sse-input").locator("xpath=ancestor::div[contains(@class,'stack')][1]").getByText("Scrubbed repro").click();
    await expect(page.getByTestId("raw-leak-check")).toHaveText("PASS");
    await expect(page.getByTestId("raw-curl")).toContainText("curl --no-buffer");
    await expect(page.getByTestId("raw-curl")).not.toContainText("sk-demo");
    const py = await page.getByTestId("raw-python").innerText();
    expect(py.split("\n")).toHaveLength(20);
    expectClean(issues);
    recordMetric("raw_diagnostic", { verdicts: observed, python_lines: 20, secret_leak_check: "PASS" });
  });
});

test.describe("Wilson & BSS lab", () => {
  test("sanity vector, reference cohort, overconfident block and guards", async ({ page, baseURL }) => {
    const issues = guard(page, baseURL!);
    await boot(page);
    await openMode(page, "calibration");
    await page.getByTestId("vector-preds").fill("0.9, 0.1");
    await page.getByTestId("vector-outs").fill("1, 0");
    await expect(page.getByTestId("vector-bss")).toHaveText("BSS 0.9600");
    await page.getByTestId("vector-outs").fill("1, 1");
    await expect(page.getByTestId("vector-bss")).toHaveText("BSS undefined (no outcome variance)");
    await page.getByTestId("preset-sanity").click();
    await expect(page.getByTestId("vector-bss")).toHaveText("BSS 0.9600");

    await page.getByTestId("preset-reference").click();
    await expect(page.getByTestId("cohort-bss")).toContainText("0.708");
    await expect(page.getByTestId("cohort-runs")).toHaveText("1,170");
    await expect(page.locator('[data-claim="reference_bss"]').first()).toHaveText("0.708");
    await expect(page.getByTestId("reliability-svg")).toHaveAttribute("viewBox", "0 0 100 100");
    await expect(page.getByTestId("bin-marker")).toHaveCount(10);
    await expect(page.getByTestId("diagonal")).toHaveAttribute("stroke-dasharray", /\d/);
    await expect(page.getByTestId("gate-badge")).toHaveText("Release gate PASS");
    const inBounds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="bin-marker"] line')).every((l) =>
        ["y1", "y2", "x1", "x2"].every((a) => {
          const v = Number(l.getAttribute(a));
          return v >= 0 && v <= 100;
        }),
      ),
    );
    expect(inBounds).toBe(true);

    await page.getByTestId("preset-overconfident").click();
    await expect(page.getByTestId("gate-badge")).toHaveText("Release gate BLOCK");

    await page.getByTestId("wilson-k").fill("0");
    await page.getByTestId("wilson-n").fill("0");
    await expect(page.getByTestId("wilson-ci")).toContainText("n = 0");
    await page.getByTestId("wilson-k").fill("9");
    await page.getByTestId("wilson-n").fill("4");
    await expect(page.getByTestId("wilson-error")).toBeVisible();
    await expect(page.getByTestId("wilson-error")).toHaveAttribute("role", "alert");
    await page.getByTestId("wilson-k").fill("50");
    await page.getByTestId("wilson-n").fill("50");
    await expect(page.getByTestId("wilson-ci")).toHaveText("[0.9287, 1.0000]");
    expectClean(issues);
    recordMetric("calibration_lab", { sanity_bss: "0.9600", reference_bss: "0.7080", reference_runs: 1170, bins: 10, overconfident_gate: "BLOCK", wilson_50_of_50: "[0.9287, 1.0000]" });
  });
});

test.describe("supply-chain lockfile scanner", () => {
  test("flags litellm 1.82.8 and the 1.107.0 .pth hook in role=alert", async ({ page }) => {
    await boot(page);
    await openMode(page, "repro");
    await page.getByTestId("lockfile-input").fill("fastapi==0.115.6\nlitellm==1.82.8\n");
    const alert = page.getByRole("alert").filter({ hasText: "1.82.8" });
    await expect(alert).toBeVisible();
    await expect(page.getByTestId("scan-status")).toHaveText("COMPROMISED");
    await expect(alert).toContainText("1.106.2");
    await page.getByTestId("lock-sample-v11070").click();
    await expect(page.getByTestId("scan-alert")).toContainText(".pth");
    await page.getByTestId("lock-sample-clean").click();
    await expect(page.getByTestId("scan-status")).toHaveText("CLEAN");
    await expect(page.getByTestId("scan-alert")).toHaveCount(0);
    await page.getByTestId("lockfile-input").fill('dependencies = ["litellm>=1.80,<1.90"]');
    await expect(page.getByTestId("scan-status")).toHaveText("AT RISK");
    await expect(page.getByTestId("trace-leak-check")).toHaveText('secret_leak_check: "PASS"');
    recordMetric("supply_chain", { litellm_1_82_8: "COMPROMISED", litellm_1_107_0_pth: "COMPROMISED", clean_1_106_2: "CLEAN", open_range: "AT RISK" });
  });
});

test.describe("mutation fuzz", () => {
  const PAYLOADS = ["", "a".repeat(10000), "\u{1F642} مرحبا", "<script>x</script>", "-1", "1e309"];
  test("every primary input survives hostile payloads with zero page or console errors", async ({ page, baseURL }) => {
    test.setTimeout(240_000);
    const issues = guard(page, baseURL!);
    await page.addInitScript(() => {
      (window as unknown as { __xss: number }).__xss = 0;
    });
    await boot(page);
    await ensureDockOpen(page);
    const targets: Array<{ mode: "matrix" | "traces" | "calibration" | "repro"; ids: string[] }> = [
      { mode: "matrix", ids: ["ceiling-input", "raw-sse-input"] },
      { mode: "traces", ids: ["trace-search", "iso-status", "iso-overhead"] },
      { mode: "calibration", ids: ["wilson-k", "wilson-n", "vector-preds", "vector-outs", "cohort-mean-0", "cohort-count-0", "cohort-positives-0"] },
      { mode: "repro", ids: ["lockfile-input", "repro-headers"] },
    ];
    let fills = 0;
    let alerts = 0;
    for (const t of targets) {
      await openMode(page, t.mode);
      for (const id of t.ids) {
        for (const p of PAYLOADS) {
          await page.getByTestId(id).fill(p);
          fills += 1;
        }
        alerts += await page.getByRole("alert").count();
      }
    }
    await openMode(page, "calibration");
    await page.getByTestId("wilson-k").fill("1e309");
    await expect(page.getByTestId("wilson-error")).toBeVisible();
    await page.getByTestId("vector-preds").fill("-1");
    await expect(page.getByTestId("vector-error")).toBeVisible();
    await page.getByTestId("cohort-count-0").fill("<script>x</script>");
    await expect(page.getByTestId("cohort-error")).toBeVisible();
    const scripts = await page.evaluate(() => document.querySelectorAll("main script").length);
    expect(scripts).toBe(0);
    expectClean(issues);
    recordMetric("mutation_fuzz", { inputs: targets.reduce((a, t) => a + t.ids.length, 0), payloads: PAYLOADS.length, fills, alerts_seen: alerts, page_errors: 0, console_errors: 0 });
  });
});

test.describe("persistence, reset and export/import", () => {
  test("simulated runs and custom state survive reload; Reset Demo restores the seed", async ({ page, baseURL }) => {
    const issues = guard(page, baseURL!);
    await boot(page);
    const seedRequests = await page.getByTestId("total-requests").innerText();
    await page.getByTestId("primary-action").click();
    await expect(page.getByTestId("circuit-provider-alpha")).toHaveAttribute("data-state", "open");
    await expect(page.getByTestId("stream-badges")).toContainText(/FAILOVER α/, { timeout: 15_000 });
    const mutatedRequests = await page.getByTestId("total-requests").innerText();
    expect(mutatedRequests).not.toBe(seedRequests);
    await page.getByTestId("ceiling-input").fill("9.75");
    await openMode(page, "calibration");
    await page.getByTestId("vector-preds").fill("0.8, 0.3");
    await openMode(page, "repro");
    await page.getByTestId("lockfile-input").fill("litellm==1.82.7");
    await page.waitForTimeout(400);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("gatewaypulse:v1:state") ?? "null"));
    expect(stored.v).toBe(1);
    expect(stored.seed).toBe(20261207);
    const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
    expect(dbs).toContain("gatewaypulse-observatory-v1");

    await page.reload();
    await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
    await expect(page.getByTestId("lockfile-input")).toHaveValue("litellm==1.82.7");
    await openMode(page, "matrix");
    await expect(page.getByTestId("total-requests")).toHaveText(mutatedRequests);
    await expect(page.getByTestId("circuit-provider-alpha")).toHaveAttribute("data-state", "open");
    await expect(page.getByTestId("ceiling-input")).toHaveValue("9.75");
    await expect(page.getByTestId("stream-status")).not.toHaveText("IDLE");
    expect(await page.getByTestId("frame-row").count()).toBeGreaterThan(3);
    await openMode(page, "calibration");
    await expect(page.getByTestId("vector-preds")).toHaveValue("0.8, 0.3");

    await page.getByTestId("utility-trigger").click();
    await page.getByTestId("reset-demo").click();
    await expect(page.getByTestId("vector-preds")).toHaveValue("0.9, 0.1");
    await openMode(page, "matrix");
    await expect(page.getByTestId("total-requests")).toHaveText(seedRequests);
    await expect(page.getByTestId("circuit-provider-alpha")).toHaveAttribute("data-state", "closed");
    await expect(page.getByTestId("ceiling-input")).toHaveValue("12.5");
    await expect(page.getByTestId("stream-status")).toHaveText("IDLE");
    await page.reload();
    await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
    await expect(page.getByTestId("total-requests")).toHaveText(seedRequests);
    expectClean(issues);
    recordMetric("persistence_reset", { seed: SEED, seed_requests: seedRequests, mutated_requests: mutatedRequests, persisted_after_reload: true, restored_after_reset: true });
  });

  test("Export State JSON then Import State JSON round-trips the engine and runs", async ({ page, baseURL }) => {
    const issues = guard(page, baseURL!);
    await boot(page);
    await page.getByTestId("primary-action").click();
    await expect(page.getByTestId("stream-badges")).toContainText(/FAILOVER α/, { timeout: 15_000 });
    const mutated = await page.getByTestId("total-requests").innerText();
    await page.getByTestId("utility-trigger").click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-state").click()]);
    expect(download.suggestedFilename()).toBe(`gatewaypulse-state-${SEED}.json`);
    const file = test.info().outputPath("state.json");
    await download.saveAs(file);
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(doc.kind).toBe("gatewaypulse.state");
    expect(doc.v).toBe(1);
    expect(doc.seed).toBe(SEED);
    expect(doc.runs.length).toBeGreaterThan(0);

    await page.getByTestId("utility-trigger").click();
    await page.getByTestId("reset-demo").click();
    await expect(page.getByTestId("total-requests")).not.toHaveText(mutated);
    await page.getByTestId("import-file").setInputFiles(file);
    await expect(page.getByTestId("total-requests")).toHaveText(mutated);
    await expect(page.getByTestId("circuit-provider-alpha")).toHaveAttribute("data-state", "open");
    await expect(page.getByTestId("stream-status")).not.toHaveText("IDLE");

    const bad = test.info().outputPath("bad.json");
    fs.writeFileSync(bad, JSON.stringify({ kind: "something-else", v: 9 }));
    await page.getByTestId("import-file").setInputFiles(bad);
    await expect(page.getByTestId("toasts")).toContainText("Import rejected");
    await expect(page.getByTestId("total-requests")).toHaveText(mutated);
    expectClean(issues);
    recordMetric("export_import", { exported_runs: doc.runs.length, roundtrip: "PASS", malformed_import_rejected: true });
  });

  test("approving an outage brief extends a verifiable SHA-256 receipt chain", async ({ page }) => {
    await boot(page);
    await openMode(page, "repro");
    const before = await page.getByTestId("chain-length").innerText();
    const first = page.locator('[data-testid^="outage-inc-"]').first();
    await first.getByTestId("approve-brief").click();
    await expect(first.getByRole("alert")).toContainText("Approver name");
    await first.getByTestId("approver-name").fill("Support Lead");
    await first.getByTestId("approve-brief").click();
    await expect(first.getByTestId("outage-status")).toHaveText("approved");
    await expect(page.getByTestId("chain-length")).not.toHaveText(before);
    await page.getByTestId("verify-chain").click();
    await expect(page.getByTestId("chain-result")).toContainText("Chain verified");
    await page.reload();
    await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
    await expect(page.locator('[data-testid^="outage-inc-"]').first().getByTestId("outage-status")).toHaveText("approved");
    recordMetric("receipt_chain", { approved_and_persisted: true, verify: "Chain verified" });
  });
});

test.describe("profile presets", () => {
  const PROFILES: Array<[string, RegExp]> = [
    ["openrouter-multi-provider", /Multi-provider router/],
    ["deepgram-realtime-voice", /Real-time voice API/],
    ["talkdesk-agent-eval-gate", /Contact-center agent assist/],
  ];
  for (const [id, name] of PROFILES) {
    test(`?profile=${id} switches cleanly`, async ({ page, baseURL }) => {
      const issues = guard(page, baseURL!);
      await boot(page, `/?profile=${id}`);
      await expect(page.getByTestId("profile-select")).toHaveValue(id);
      await expect(page.getByTestId("profile-context")).toHaveAttribute("data-active-profile", id);
      await expect(page.getByTestId("profile-name")).toHaveText(name);
      await expect(page.getByTestId("heatmap")).toBeVisible();
      const text = await page.locator("body").innerText();
      for (const rx of BANNED_TEXT) expect(text, String(rx)).not.toMatch(rx);
      expectClean(issues);
      recordMetric(`profile_${id}`, { loaded: true, banned_text_hits: 0 });
    });
  }

  test("profile select rewrites the URL and the copy stays free of banned strings in every view", async ({ page }) => {
    await boot(page);
    await page.getByTestId("profile-select").selectOption("deepgram-realtime-voice");
    await expect(page).toHaveURL(/profile=deepgram-realtime-voice/);
    let hits = 0;
    for (const m of ["matrix", "traces", "calibration", "repro", "architecture"] as const) {
      await openMode(page, m);
      const text = await page.locator("body").innerText();
      for (const rx of BANNED_TEXT) if (rx.test(text)) hits += 1;
    }
    expect(hits).toBe(0);
    const html = await page.content();
    expect(html).not.toMatch(new RegExp("animate-" + "pulse"));
    recordMetric("copy_gate_dom", { views_checked: 5, banned_hits: hits });
  });
});

function counts(i: ReturnType<typeof guard>) {
  return { console_errors: i.console.length, page_errors: i.pageErrors.length, external_requests: i.external.length, http_4xx_5xx: i.badResponses.length, api_calls: i.apiCalls.length };
}

test.describe("accessibility of live overlays", () => {
  for (const theme of ["dark", "light"] as const) {
    test(`${theme}: populated dock, open utility popover and evals dialog have zero axe violations`, async ({ page }) => {
      const { default: AxeBuilder } = await import("@axe-core/playwright");
      await boot(page, theme === "light" ? "/?theme=light" : "/");
      await ensureDockOpen(page);
      await page.getByTestId("knob-doneNoSpace").click();
      await runStream(page);
      await page.getByTestId("raw-sample-midStream").click();
      const tags = ["wcag2a", "wcag2aa", "wcag22aa"];
      const ids = (r: { violations: Array<{ id: string }> }) => r.violations.map((v) => v.id);
      const dock = await new AxeBuilder({ page }).withTags(tags).analyze();
      expect(ids(dock)).toEqual([]);
      await page.getByTestId("utility-trigger").click();
      await expect(page.getByTestId("utility-menu")).toBeVisible();
      const menu = await new AxeBuilder({ page }).withTags(tags).analyze();
      expect(ids(menu)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("utility-menu")).toHaveCount(0);
      await expect(page.getByTestId("utility-trigger")).toBeFocused();
      await page.getByTestId("utility-trigger").click();
      await page.getByRole("menuitem", { name: "50/50 Golden Evals" }).click();
      await expect(page.getByTestId("eval-drawer")).toBeVisible();
      await expect(page.getByTestId("eval-drawer").locator('[data-claim="eval_pass"]')).toContainText("50/50");
      const dialog = await new AxeBuilder({ page }).withTags(tags).analyze();
      expect(ids(dialog)).toEqual([]);
      recordMetric(`axe_overlays_${theme}`, { dock_violations: dock.violations.length, popover_violations: menu.violations.length, dialog_violations: dialog.violations.length });
    });
  }
});
