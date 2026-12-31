import { blankCard, settingsResponseSchema, userWorkflowId } from "@ephemera/core";
import type { MiddlewareHandler } from "hono";
import { expect, it } from "vitest";
import { ownerHeaders, requestJson, TEST_USER, testApp } from "./helpers.ts";
import { storeUserWorkflow, TEST_WORKFLOWS } from "./test-workflows.ts";

function setup(deps: Parameters<typeof testApp>[0] = {}) {
  const { app, lines, instances } = testApp(deps);
  const patch = async (body: object) => {
    const response = await app.request("/api/settings", requestJson("PATCH", body));
    return { status: response.status, body: await response.json() };
  };
  return { app, lines, patch, stores: instances.instance(TEST_USER).stores };
}

it("saves choices, replaces a map as a whole and forgets a deleted entity", async () => {
  const { app, patch, stores } = setup();
  const characterId = stores.characters.create(blankCard("Mara"));
  const personaId = stores.personas.create({ name: "Aria", description: "" }, crypto.randomUUID());
  const saved = {
    theme: "dark",
    characterId,
    personaId,
    defaultPersonaId: personaId,
    contextWindows: { "no-window": 32_768 },
    contextLimits: { "kimi-k3": 16_384 },
  };
  expect(await patch(saved)).toMatchObject({ status: 200, body: { settings: saved } });
  expect(await patch({ contextWindows: {} })).toMatchObject({
    body: { settings: { ...saved, contextWindows: {} } },
  });
  stores.characters.remove(characterId);
  stores.personas.remove(personaId);
  const read = await app.request("/api/settings", { headers: ownerHeaders() });
  expect(await read.json()).toMatchObject({
    settings: { theme: "dark", characterId: null, personaId: null, defaultPersonaId: null },
  });
});

it("refuses unknown references, invalid values and chat content, and keeps what was saved", async () => {
  const { lines, patch, stores } = setup();
  const before = stores.settings.get();
  expect((await patch({ personaId: crypto.randomUUID() })).status).toBe(422);
  for (const body of [
    { theme: "sepia" },
    { contextWindows: { a: 12 } },
    { messages: [{ role: "user", content: "canary" }] },
    { draft: "canary" },
  ])
    expect((await patch(body)).status, JSON.stringify(body)).toBe(400);
  expect(stores.settings.get()).toEqual(before);
  expect(lines.join("\n")).not.toContain("canary");
});

it("takes a ComfyUI address only on an allowed origin, over http or https, without credentials", async () => {
  const { lines, patch, stores } = setup();
  const comfyuiBaseUrl = "https://comfy.test:8188/comfy";
  expect((await patch({ comfyuiBaseUrl })).status).toBe(200);
  expect(await patch({ comfyuiBaseUrl: "https://elsewhere.test:8188" })).toEqual({
    status: 422,
    body: { error: "comfyui_origin_not_allowed" },
  });
  for (const address of [
    "file:///etc/hosts",
    "comfy.test:8188",
    ["https://user", "placeholder@comfy.test"].join(":"),
    "https://comfy.test/?token=secret",
  ])
    expect((await patch({ comfyuiBaseUrl: address })).status, address).toBe(400);
  expect(stores.settings.get().comfyuiBaseUrl).toBe(comfyuiBaseUrl);
  expect(lines.join("\n")).not.toContain("elsewhere.test");
});

it("paints the saved theme onto the app shell before any script runs", async () => {
  const appShell: MiddlewareHandler = async (c) =>
    c.html('<!doctype html><html lang="en"><head></head><body></body></html>');
  const { app, stores } = setup({ appShell });
  const html = async () => (await app.request("/personas", { headers: ownerHeaders() })).text();
  expect(await html()).not.toContain("data-theme");
  stores.settings.update({ theme: "dark" });
  expect(await html()).toContain('data-theme="dark"');
});

it("saves a user's workflow, refuses an unknown one, and shows the default once it is deleted", async () => {
  const { app, instances } = testApp({ workflows: TEST_WORKFLOWS });
  const { workflows } = instances.instance(TEST_USER).stores;
  const { id, uuid } = storeUserWorkflow(workflows);
  const save = (comfyuiWorkflow: string) =>
    app.request("/api/settings", requestJson("PATCH", { comfyuiWorkflow }));
  const shown = async () => {
    const response = await app.request("/api/settings", { headers: ownerHeaders() });
    return settingsResponseSchema.parse(await response.json()).settings.comfyuiWorkflow;
  };
  expect((await save(id)).status).toBe(200);
  const refused = await save(userWorkflowId(crypto.randomUUID()));
  expect(refused.status).toBe(422);
  expect(await refused.json()).toEqual({ error: "unknown_reference" });
  expect(await shown()).toBe(id);
  workflows.remove(uuid);
  expect(await shown()).toBe(TEST_WORKFLOWS.defaultWorkflow);
});
