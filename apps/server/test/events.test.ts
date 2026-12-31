import {
  blankCard,
  EVENT_LIMITS,
  type EventFields,
  type EventsState,
  inspectedPromptSchema,
  storedEventSchema,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import {
  createMemoryPortraitFiles,
  createStores,
  openUserDatabase,
} from "../src/persistence/index.ts";
import { fakeUpstream } from "./fake-upstream.ts";
import {
  CLOCK,
  PICK_SEED,
  promptPart,
  requestJson,
  responseParts,
  sharedStores,
  testApp,
} from "./helpers.ts";

const CANARY = "event-canary-3b9e";

const fields = (overrides: Partial<EventFields> = {}): EventFields => ({
  text: `A gull steals {{char}}'s hat. ${CANARY}`,
  chance: 100,
  cooldown: 0,
  enabled: true,
  scope: { kind: "all" },
  ...overrides,
});

/** The app over one user's database, its random source always 0 and its draws counted. */
function setup() {
  const upstream = fakeUpstream({ chunks: ["Aye."] });
  const database = openUserDatabase(undefined);
  const stores = createStores(database.db, createMemoryPortraitFiles());
  const draws = { count: 0 };
  const random = () => {
    draws.count += 1;
    return 0;
  };
  const instances = sharedStores(stores);
  const { app, lines } = testApp({ fetch: upstream.fetch, random, instances });
  const send = (method: string, path: string, body?: unknown) =>
    Promise.resolve(app.request(path, requestJson(method, body)));
  return { database, draws, lines, send, stores, upstream };
}

describe("events", () => {
  it("are created once under an id, edited against their revision and deleted", async () => {
    const { send } = setup();
    const id = crypto.randomUUID();
    const path = `/api/events/${id}`;
    for (const _ of ["sent", "sent again"])
      expect((await send("POST", "/api/events", { id, ...fields() })).status).toBe(201);
    const edit = { chance: 2.5, revision: 0 };
    // Again when its answer was lost: saved.
    for (const _ of ["sent", "sent again"])
      expect(storedEventSchema.parse(await (await send("PATCH", path, edit)).json())).toMatchObject(
        {
          chance: 2.5,
          revision: 1,
        },
      );
    const stale = await send("PATCH", path, { cooldown: 4, revision: 0 });
    expect([stale.status, await stale.json()]).toEqual([409, { error: "conflict", revision: 1 }]);
    const list = (await (await send("GET", "/api/events")).json()) as { events: unknown[] };
    expect(list.events).toHaveLength(1);
    expect((await send("DELETE", path)).status).toBe(204);
    expect((await send("DELETE", path)).status).toBe(404);
  });

  it("refuse an invalid one, and one past the most a user keeps", async () => {
    const { send, stores } = setup();
    const create = async (event: EventFields) => {
      const response = await send("POST", "/api/events", { id: crypto.randomUUID(), ...event });
      return [response.status, await response.json()];
    };
    expect(await create(fields({ text: "One\nTwo" }))).toEqual([400, { error: "invalid_request" }]);
    for (let n = 0; n < EVENT_LIMITS.events; n += 1)
      stores.events.create(fields(), crypto.randomUUID());
    expect(await create(fields())).toEqual([409, { error: "too_many_events" }]);
  });

  it("left blank by an upgrade are switched on only together with a text", async () => {
    const { database, send, stores } = setup();
    const id = crypto.randomUUID();
    stores.events.create(fields(), id);
    database.client.query("UPDATE events SET text = '', enabled = 0 WHERE id = ?").run(id);
    const patch = async (edit: object) =>
      (await send("PATCH", `/api/events/${id}`, { ...edit, revision: 0 })).status;
    expect(await patch({ enabled: true })).toBe(400);
    expect(await patch({ enabled: true, text: "Fog." })).toBe(200);
  });
});

describe("events in a chat", () => {
  function playing(...events: EventFields[]) {
    const app = setup();
    const { send, stores } = app;
    const character = stores.characters.create({ ...blankCard("Maren"), tags: ["harbour"] });
    const ids = events.map((event) => {
      const id = crypto.randomUUID();
      stores.events.create(event, id);
      return id;
    });
    const body = (roles: string[], extra: object) => ({
      model: "fake-model",
      clock: CLOCK,
      pickSeed: PICK_SEED,
      characterId: character,
      messages: roles.map((role) => ({ role, content: "Onward." })),
      ...extra,
    });
    const reply = async (roles: string[], extra: object = {}) =>
      promptPart(await responseParts(await send("POST", "/api/chat", body(roles, extra))));
    const preview = async (roles: string[], extra: object = {}) => {
      const response = await send("POST", "/api/chat/preview", body(roles, extra));
      return inspectedPromptSchema.parse(((await response.json()) as { prompt: unknown }).prompt);
    };
    return { ...app, character, ids, reply, preview };
  }
  const ROLES = ["assistant", "user"];

  it("send one direction, last, record it for its cooldown and log none of it", async () => {
    const selected = (tags: string[]) => ({ kind: "selected" as const, characters: [], tags });
    const { character, ids, lines, reply, upstream } = playing(
      fields({ cooldown: 1, scope: selected(["harbour"]) }),
      fields({ scope: selected(["noir"]) }),
      fields({ enabled: false }),
    );
    const prompt = await reply(ROLES);
    expect(prompt.messages.at(-1)).toMatchObject({
      role: "system",
      content: expect.stringContaining(`A gull steals Maren's hat. ${CANARY}`),
      source: { kind: "event" },
    });
    const eventsState: EventsState = {
      characterId: character,
      fired: [{ id: ids[0] ?? "", start: 2 }],
    };
    expect(prompt.eventsState).toEqual(eventsState);
    const next = await reply([...ROLES, ...ROLES], { eventsState });
    expect(next.messages.at(-1)?.source.kind).toBe("history");
    expect(next.eventsState).toEqual(eventsState);
    expect(JSON.stringify(upstream.records[0]?.body)).toContain(CANARY);
    expect(JSON.stringify(upstream.records[1]?.body)).not.toContain(CANARY);
    expect(lines.join()).not.toContain(CANARY);
  });

  it("roll for a reply only, and keep their record through every other request", async () => {
    const { character, draws, ids, preview, reply } = playing(fields());
    const eventsState = { characterId: character, fired: [{ id: ids[0], start: 0 }] };
    for (const prompt of [
      await preview(ROLES, { eventsState }),
      await reply(ROLES, { mode: "impersonate", eventsState }),
      await reply([...ROLES, "assistant"], { mode: "continue", eventsState }),
    ]) {
      expect(prompt.messages.some(({ source }) => source.kind === "event")).toBe(false);
      expect(prompt.eventsState).toEqual(eventsState);
    }
    expect(draws.count).toBe(0);
  });
});
