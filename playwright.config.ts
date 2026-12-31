import { defineConfig, devices } from "@playwright/test";
import { APP_SERVER, COMFYUI_PORT, FOCUSED_SPECS, UPSTREAM_PORT } from "./e2e/support/env.ts";

/** The retention scans: they run once every spec is done, whether or not a test failed. */
const SCANS = "server-writes";

/** A coding agent reads the failures and the summary; a person watches the list. */
const agent = [process.env.AI_AGENT, process.env.CLAUDECODE, process.env.CODEX_THREAD_ID].some(
  (value) => value !== undefined && value !== "",
);

/**
 * Every spec file, or in a focused run those it names. The choice is made here
 * rather than by a command line filter, which the retention scans would not
 * know of: they are a teardown, which runs whole, and would take every row the
 * filter left out as one that did not run.
 */
const specs = FOCUSED_SPECS?.map((name) => new RegExp(`/${RegExp.escape(name)}$`)) ?? /\.spec\.ts$/;

export default defineConfig({
  testDir: "e2e",
  // Local runs are the only runs: a focused test would silently skip the retention matrix.
  forbidOnly: true,
  // Measured on 16 cores: 75% keeps per-test times flat; all cores add no speed, only load flakes.
  workers: "75%",
  /*
   * A failed test runs once more at the end, alone, when this suite's own
   * load is gone. Passing then, it is reported as flaky and still fails the
   * run: the second try only tells a failure that depends on load from one
   * that does not, and a retention row that failed once is never a pass.
   */
  retries: 1,
  retryStrategy: "isolated",
  failOnFlakyTests: true,
  /*
   * A wait guards against a hang, not speed: other work on the machine slows a
   * scan of a hostile book past the default five seconds. What must be quick
   * asserts its own time.
   */
  expect: { timeout: 15_000 },
  reporter: agent ? "failures" : "list",
  // Fails once, by name, when this Playwright's Chromium is not installed.
  globalSetup: "./e2e/support/preflight.ts",
  use: {
    baseURL: APP_SERVER.origin,
    // Retain initial-attempt failure traces with DOM snapshots and HAR network capture while
    // skipping per-action screenshots, so load-dependent flakes keep full diagnostic evidence.
    trace: { mode: "retain-on-first-failure", screenshots: false, snapshots: true },
  },
  projects: [
    /*
     * The supported browsers are Chromium-based (ARCHITECTURE.md § Browser
     * baseline). Every test signs in as a user of its own (e2e/support/test.ts),
     * so the tests within a spec run side by side too.
     */
    {
      name: "chromium",
      use: devices["Desktop Chrome"],
      fullyParallel: true,
      testMatch: specs,
      teardown: SCANS,
    },
    /*
     * Scans what the app server wrote. A teardown rather than a dependent:
     * a failed test elsewhere still leaves the scans of everything that ran.
     * A scan reads files, so a second try would find the same.
     */
    { name: SCANS, testMatch: /server-writes\.check\.ts$/, retries: 0 },
  ],
  webServer: [
    {
      command: "bun e2e/support/mock-upstream.ts",
      port: UPSTREAM_PORT,
      reuseExistingServer: false,
    },
    {
      command: "bun e2e/support/mock-comfyui.ts",
      port: COMFYUI_PORT,
      reuseExistingServer: false,
    },
    {
      command: "bun e2e/support/app-server.ts",
      wait: { stdout: /"event":"listening"/ },
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
  ],
});
