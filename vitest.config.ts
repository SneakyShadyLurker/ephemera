import { configDefaults, defineConfig } from "vitest/config";

const FIGURE = "src/figure/**/*.test.ts";

export default defineConfig({
  test: {
    // A focused test would leave the rest of the suite unrun and still pass.
    allowOnly: false,
    // Transformed modules persist across runs; dependency reinstalls invalidate them.
    fsModuleCache: true,
    // Core and server files share a worker's modules; the web app's keep state, so its files do not.
    projects: [
      { test: { name: "core", root: "packages/core", isolate: false } },
      { test: { name: "server", root: "apps/server", isolate: false } },
      {
        resolve: { tsconfigPaths: true },
        test: {
          name: "web",
          root: "apps/web",
          include: ["src/**/*.test.{ts,tsx}"],
          exclude: [...configDefaults.exclude, FIGURE],
          // The theme's source text, which a test reads to keep cn's type scale in step.
          css: { include: [/styles\.css\?raw$/] },
        },
      },
      {
        resolve: { tsconfigPaths: true },
        test: {
          name: "figure",
          root: "apps/web",
          include: [FIGURE],
          // Building a body works for seconds, several times that on a loaded machine.
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      { test: { name: "scripts", root: "scripts" } },
      { test: { name: "infra", root: "infra" } },
    ],
  },
});
