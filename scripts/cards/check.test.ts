import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { cardChunk, pngWithText } from "../../apps/server/test/image-fixtures.ts";
import v2Full from "../../packages/core/test-fixtures/imports/v2-full.json" with { type: "json" };
import v3Full from "../../packages/core/test-fixtures/imports/v3-full.json" with { type: "json" };

/** Private cards go through this check, so nothing a card or its file name says may be printed. */
const MARK = ["zq", "cardmark", "9k"].join("");
const marked = <T extends { data: object }>(card: T) => ({
  ...card,
  data: { ...card.data, name: `${MARK} name`, description: `${MARK} text` },
});

const folder = await mkdtemp(join(tmpdir(), "ephemera-cards-"));
afterAll(() => rm(folder, { recursive: true, force: true }));

async function check() {
  const child = Bun.spawn(["bun", "scripts/cards/check.ts", folder], {
    cwd: new URL("../../", import.meta.url).pathname,
    stdout: "pipe",
    stderr: "pipe",
  });
  const output =
    (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
  return { output, code: await child.exited };
}

it("passes readable cards, fails for a broken one, and prints counts only", async () => {
  await writeFile(join(folder, `${MARK}-a.json`), JSON.stringify(marked(v2Full)));
  await writeFile(join(folder, `${MARK}-b.png`), pngWithText({ ccv3: cardChunk(marked(v3Full)) }));
  const good = await check();
  expect(good.code).toBe(0);
  await writeFile(join(folder, `${MARK}-c.json`), "{ not json");
  const bad = await check();
  expect(bad.code).toBe(1);
  for (const { output } of [good, bad]) expect(output).not.toContain(MARK);
}, 30_000);
