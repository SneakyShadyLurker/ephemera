import {
  type CustomPaletteInput,
  PALETTE_ROLES,
  paletteResponseSchema,
  paletteSchemeSchema,
} from "@ephemera/core";
import type { MiddlewareHandler } from "hono";
import { expect, it } from "vitest";
import { ownerHeaders, requestJson, TEST_USER, testApp } from "./helpers.ts";

const scheme = (hex: string) =>
  paletteSchemeSchema.parse(Object.fromEntries(PALETTE_ROLES.map((role) => [role, hex])));
const [light, dark] = [scheme("#e5e9f0"), scheme("#2e3440")];
const palette: CustomPaletteInput = {
  ...{ name: "Dusk", base: "nord", light, dark },
  origin: { light, dark },
  handSet: { light: [], dark: ["ink"] },
};

function setup() {
  const shell: MiddlewareHandler = async (c) =>
    c.html("<!doctype html><html><head></head><body></body></html>");
  const { app, instances } = testApp({ appShell: shell });
  const { stores } = instances.instance(TEST_USER);
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api/palettes/${path}`, requestJson(method, body));
  const text = async (path: string) =>
    (await app.request(path, { headers: ownerHeaders() })).text();
  return { stores, send, text };
}

it("saves over the palette a tab has seen only, never over another tab's", async () => {
  const { stores, send } = setup();
  expect((await send("PUT", "2", { ...palette, updatedAt: 1 })).status).toBe(404);
  const created = paletteResponseSchema.parse(await (await send("POST", "2", palette)).json());
  const first = created.palette.updatedAt;
  expect((await send("POST", "2", { ...palette, name: "Dawn" })).status).toBe(409);
  const replaced = await send("PUT", "2", { ...palette, name: "Dawn", updatedAt: first });
  const second = paletteResponseSchema.parse(await replaced.json()).palette.updatedAt;
  for (const stale of [
    await send("PUT", "2", { ...palette, updatedAt: first }),
    await send("DELETE", `2?updatedAt=${first}`),
  ]) {
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "changed" });
  }
  expect(stores.palettes.list()).toMatchObject([{ slot: 2, name: "Dawn", updatedAt: second }]);
});

it("is chosen only while it exists; deleting it returns to the built-in it came from", async () => {
  const { stores, send } = setup();
  const choose = (choice: "custom-1" | "custom-2") => stores.settings.update({ palette: choice });
  expect(choose("custom-1")).toBeUndefined();
  for (const [slot, base, after] of [
    [1, "nord", "nord"],
    [2, "custom-1", "tokyo-night"],
  ] as const) {
    const saved = stores.palettes.create(slot, { ...palette, base });
    expect(choose(`custom-${slot}`)?.palette).toBe(`custom-${slot}`);
    const removed = await send("DELETE", `${slot}?updatedAt=${saved?.updatedAt}`);
    expect(await removed.json()).toMatchObject({ settings: { palette: after } });
  }
});

it("refuses a slot that is none and a colour that is not one", async () => {
  const { send } = setup();
  const injected = { ...palette, light: { ...light, ink: "red;}" } };
  for (const [slot, body] of [
    ["4", palette],
    ["01", palette],
    ["1", injected],
  ] as const) {
    const response = await send("POST", slot, body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_request" });
  }
});

it("links its stylesheet on the page, addressed by its last save", async () => {
  const { stores, text } = setup();
  expect(await text("/personas")).not.toContain("palettes.css");
  const saved = stores.palettes.create(3, palette);
  expect(await text("/personas")).toContain(
    `<link rel="stylesheet" href="/api/palettes.css?v=${saved?.updatedAt}"></head>`,
  );
  expect(await text("/api/palettes.css")).toContain(
    '[data-palette="custom-3"] {\n  --canvas-base: light-dark(#e5e9f0, #2e3440);',
  );
});
