import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, it } from "vitest";
import { AREAS, SPECS } from "../../e2e/areas.ts";
import { planFor } from "./plan.ts";

const ROOT = join(import.meta.dirname, "../..");
const specs = (...changed: string[]) => planFor(changed).specs;

it("places every spec file, and names no spec or source that is gone", () => {
  const onDisk = readdirSync(join(ROOT, "e2e")).filter((name) => name.endsWith(".spec.ts"));
  expect(SPECS).toEqual(onDisk.sort());
  // A prefix names a folder, a file, or the start of file names in a folder.
  const gone = Object.values(AREAS)
    .flatMap(({ source }): readonly string[] => source)
    .filter(
      (prefix) =>
        !existsSync(join(ROOT, prefix)) &&
        !readdirSync(join(ROOT, dirname(prefix))).some((name) => name.startsWith(basename(prefix))),
    );
  expect(gone).toEqual([]);
});

it("runs the specs of the areas that own a change, and only those", () => {
  expect(specs("apps/web/src/events/rule.ts")).toEqual(AREAS.events.specs);
  expect(specs("apps/web/src/chat/cast-slice.ts")).toEqual(
    [...AREAS.cast.specs, ...AREAS.chat.specs].sort(),
  );
  // The route of a rework lives with the creator's.
  expect(specs("apps/server/src/creator.ts")).toEqual(
    expect.arrayContaining([...AREAS.creator.specs, ...AREAS.rework.specs]),
  );
  expect(specs("e2e/chat.spec.ts")).toEqual(["chat.spec.ts"]);
});

it("runs no browser for prose, unit tests and tooling", () => {
  expect(
    specs("docs/PRODUCT.md", "packages/core/src/chat.test.ts", "scripts/cards/check.ts"),
  ).toEqual([]);
});

it("runs every spec for shared code, the mock servers and dependencies", () => {
  for (const path of [
    "apps/web/src/api.ts",
    // It empties the chat before the back/forward cache keeps the page.
    "apps/web/src/lib/pagehide.ts",
    "apps/server/src/persistence/store.ts",
    "apps/server/test/fake-upstream.ts",
    "e2e/support/env.ts",
    "bun.lock",
  ]) {
    expect(specs(path), path).toBe("all");
  }
});

it("runs the slow figure tests only for the figure and for dependencies", () => {
  expect(planFor(["apps/web/src/figure/sim/engine.test.ts"])).toEqual({ figure: true, specs: [] });
  expect(planFor(["vitest.config.ts"])).toEqual({ figure: true, specs: [] });
  expect(planFor(["apps/web/package.json"]).figure).toBe(true);
  expect(planFor(["apps/web/src/api.ts"]).figure).toBe(false);
});
