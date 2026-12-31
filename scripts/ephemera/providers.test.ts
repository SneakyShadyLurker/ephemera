import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ROOT } from "./env.ts";
import { checkModels, PROVIDERS } from "./providers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("offers the providers README § Model providers lists, at the same addresses", () => {
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  const section = readme.slice(readme.indexOf("## Model providers"));
  const rows = [...section.matchAll(/^\| ([^|]+?) \| `([^`]+)` \|/gm)].map(([, name, url]) => ({
    name,
    baseUrl: url,
  }));
  expect(rows.length).toBeGreaterThan(0);
  expect(
    PROVIDERS.map(({ name, baseUrl }) => ({ name, baseUrl })).toSorted((a, b) =>
      a.name.localeCompare(b.name),
    ),
  ).toEqual(rows.toSorted((a, b) => (a.name ?? "").localeCompare(b.name ?? "")));
});

it("reads a standard model list and a rich catalog, and calls anything else unexpected", async () => {
  const models = async (answer: object) => {
    vi.stubGlobal("fetch", async () => Response.json(answer));
    return checkModels("https://api.example.com/v1", undefined);
  };
  const listed = { ok: true, models: ["vendor/chat-large", "vendor/chat-small"] };
  const ids = ["vendor/chat-small", "vendor/chat-large", "vendor/chat-small", "", 7];
  expect(await models({ data: ids.map((id) => ({ id })) })).toEqual(listed);
  const slugs = [{ slug: "vendor/chat-small" }, { slug: "vendor/chat-large" }];
  expect(await models({ models: [...slugs, { slug: "old", visibility: "hide" }] })).toEqual(listed);
  expect(await models({ result: [] })).toMatchObject({ ok: false, reason: "unexpected" });
});
