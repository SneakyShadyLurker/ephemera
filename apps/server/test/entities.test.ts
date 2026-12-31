import { blankCard, defaultPromptPreset, defaultSamplerPreset } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { ownerHeaders, requestJson, testApp } from "./helpers.ts";

/**
 * What characters, personas and both kinds of preset share: each saved under
 * the id the client chose, edited against a revision, copied and removed.
 */
const KINDS = [
  {
    path: "characters",
    list: "characters",
    create: { fields: blankCard("Mara") },
    edit: { description: "A keeper." },
    other: { description: "Another tab's." },
    read: (body: Body) => body.card,
  },
  {
    path: "personas",
    list: "personas",
    create: { fields: { name: "Mara", description: "" } },
    edit: { description: "A keeper." },
    other: { description: "Another tab's." },
    read: (body: Body) => body,
  },
  {
    path: "presets/prompt",
    list: "presets",
    create: { preset: defaultPromptPreset("Mara") },
    edit: { actions: { continue: "Go on.", writeForMe: "Write." } },
    other: { actions: { continue: "Another tab's.", writeForMe: "" } },
    read: (body: Body) => body.preset,
  },
  {
    path: "presets/sampler",
    list: "presets",
    create: { preset: defaultSamplerPreset("Mara") },
    edit: { values: { ...defaultSamplerPreset().values, temperature: 0.9 } },
    other: { values: { ...defaultSamplerPreset().values, temperature: 0.1 } },
    read: (body: Body) => body.preset,
  },
];
type Body = Record<string, unknown>;

describe.each(KINDS)("$path", ({ path, list, create, edit, other, read }) => {
  /** One saved entity and the requests a tab makes about it. */
  async function setup() {
    const { app, lines } = testApp();
    const id = crypto.randomUUID();
    const send = async (method: string, at: string, body?: unknown) => {
      const response = await app.request(`/api/${path}${at}`, requestJson(method, body));
      const text = await response.text();
      return { status: response.status, body: (text === "" ? {} : JSON.parse(text)) as Body };
    };
    const post = (body: object) => send("POST", "", { id, ...body });
    expect((await post(create)).status).toBe(201);
    const names = async () =>
      ((await send("GET", "")).body[list] as { name: string }[])
        .map(({ name }) => name)
        .filter((name) => name.startsWith("Mara"))
        .sort();
    return { app, lines, id, send, post, names };
  }

  it("is created once however often it is sent, read, listed, copied and deleted", async () => {
    const { id, send, post, names } = await setup();
    expect(await post(create)).toEqual({ status: 201, body: { id } });
    expect(await names()).toEqual(["Mara"]);
    const copy = await send("POST", `/${id}/duplicate`);
    expect(copy.status).toBe(201);
    expect(await names()).toEqual(["Mara", "Mara (copy)"]);
    expect((await send("DELETE", `/${id}`)).status).toBe(204);
    expect(await names()).toEqual(["Mara (copy)"]);
    for (const [method, at] of [
      ["GET", ""],
      ["DELETE", ""],
      ["POST", "/duplicate"],
    ] as const)
      expect((await send(method, `/${id}${at}`)).status, method).toBe(404);
  });

  it("takes an edit of the revision it was made on, refuses a stale one and forgives a repeat", async () => {
    const { id, send } = await setup();
    const patch = (body: object, revision: number) =>
      send("PATCH", `/${id}`, { ...body, revision });
    const current = async () => read((await send("GET", `/${id}`)).body);
    expect((await patch(edit, 0)).status).toBe(200);
    expect(await current()).toMatchObject(edit);
    expect(await patch(other, 0)).toEqual({
      status: 409,
      body: { error: "conflict", revision: 1 },
    });
    // The answer to the first save was lost: the same edit again is already saved.
    expect((await patch(edit, 0)).status).toBe(200);
    expect(await current()).toMatchObject(edit);
  });

  it("refuses chat content and invalid fields, storing and logging none of it", async () => {
    const { app, lines, id, send, post } = await setup();
    const messages = [{ role: "user", content: "canary" }];
    const [key, value] = Object.entries(create)[0] as [string, object];
    for (const body of [
      { [key]: { ...value, messages } },
      { [key]: { ...value, name: " " } },
      { ...create, id: "canary" },
      { messages },
    ])
      expect(await post(body)).toEqual({ status: 400, body: { error: "invalid_request" } });
    expect((await send("PATCH", `/${id}`, { messages, revision: 0 })).status).toBe(400);
    expect((await send("GET", "/canary")).status).toBe(400);
    const listed = await app.request(`/api/${path}`, { headers: ownerHeaders() });
    expect(await listed.text()).not.toContain("canary");
    expect(lines.join("\n")).not.toContain("canary");
  });
});
