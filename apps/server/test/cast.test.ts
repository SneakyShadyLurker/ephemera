import { createHash, randomUUID } from "node:crypto";
import {
  blankCard,
  blankLorebook,
  type CastEntry,
  type CastRegister,
  type CastSheetEntry,
  type CharacterCard,
  castFingerprintInput,
  castSheetResponseSchema,
  castUpdateResponseSchema,
  emptyCastAnchor,
  emptyCastState,
  KEEPER_OPENING,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import type { Stores } from "../src/persistence/index.ts";
import {
  type CatalogEntry,
  catalogEntry,
  FAKE_SHEET_ANSWER,
  type FakeTurn,
  fakeUpstream,
} from "./fake-upstream.ts";
import { ownerHeaders, postJson, TEST_USER, testApp } from "./helpers.ts";
import { until } from "./vitest-helpers.ts";

const TURN_CANARY = "turn-canary-3b91";
const CANON_CANARY = "canon-canary-c7d2";
const LORE_CANARY = "lore-canary-51fa";
const BODY_CANARY = "upstream-body-canary-9e04";

const card: CharacterCard = {
  ...blankCard("Maren"),
  description: `Maren Holt keeps the harbour bar. ${CANON_CANARY}`,
};
const fingerprintOf = (of: CharacterCard) =>
  createHash("sha256").update(castFingerprintInput(of)).digest("hex");

const answer = (value: unknown): FakeTurn => ({ chunks: [JSON.stringify(value)] });
/** An answer with no JSON object in it. */
const unusable: FakeTurn = { chunks: [`I cannot. ${BODY_CANARY}`] };
/** A busy provider that asks for no wait, so the AI SDK's retries run at once. */
const busy: FakeTurn = {
  failWith: { status: 503, body: BODY_CANARY, headers: { "Retry-After": "0" } },
};

/**
 * The app over a fake upstream: completions answer `turns` in order, then
 * the deterministic keeper and sheet answers. `before` holds a completion
 * until it settles.
 */
function setup(
  turns: FakeTurn[] = [],
  options: { before?: () => Promise<void>; catalog?: CatalogEntry[] } = {},
) {
  const upstream = fakeUpstream({
    turns,
    ...(options.catalog === undefined ? {} : { catalog: options.catalog }),
  });
  let calls = 0;
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/chat/completions")) {
      calls += 1;
      await options.before?.();
      // As a real fetch: a call aborted while held never reaches the provider.
      init?.signal?.throwIfAborted();
    }
    return upstream.fetch(input, init);
  };
  const { app, lines, instances } = testApp({ fetch });
  const stores: Stores = instances.instance(TEST_USER).stores;
  const characterId = stores.characters.create(card);
  return { app, lines, stores, upstream, characterId, calls: () => calls };
}

const entry = (index: number): CastEntry => ({
  id: crypto.randomUUID(),
  role: "minor",
  anchor: emptyCastAnchor(`Guest ${index}`, "male"),
  aka: [],
  state: emptyCastState(true),
});

/** A stored sheet's one person: a sheet entry is an entry without its state. */
const { state: _state, ...SHEET_PERSON }: CastEntry = entry(0);

const update = (characterId: string | undefined, extra: Record<string, unknown> = {}) => ({
  ...(characterId === undefined ? {} : { characterId }),
  model: "fake-model",
  mode: "update",
  sheetFingerprint: null,
  register: { entries: [entry(0)] } satisfies CastRegister,
  turns: [
    { role: "user", content: `Ilse walks in. ${TURN_CANARY}` },
    { role: "assistant", content: "Ilse orders a drink." },
  ],
  ...extra,
});

type App = ReturnType<typeof setup>["app"];
const postUpdate = (app: App, body: unknown) => app.request("/api/cast/update", postJson(body));
const postSheet = (app: App, characterId: string, extra: Record<string, unknown> = {}) =>
  app.request(`/api/cast/sheets/${characterId}`, postJson({ model: "fake-model", ...extra }));
const getSheet = (app: App, characterId: string) =>
  app.request(`/api/cast/sheets/${characterId}`, { headers: ownerHeaders() });

/** The system and user text of completion `index`. */
const sent = (upstream: ReturnType<typeof setup>["upstream"], index: number) => {
  const body = upstream.records[index]?.body as {
    max_tokens: number;
    messages: { role: string; content: string }[];
  };
  const text = (role: string) => body.messages.find((message) => message.role === role)?.content;
  return { body, system: text("system") ?? "", user: text("user") ?? "" };
};

const noCanary = (lines: string[]) => {
  for (const line of lines) {
    expect(line).not.toContain(TURN_CANARY);
    expect(line).not.toContain(CANON_CANARY);
    expect(line).not.toContain(LORE_CANARY);
    expect(line).not.toContain(BODY_CANARY);
    expect(line).not.toContain("Ilse");
  }
};

const events = (lines: string[]) => lines.map((line) => JSON.parse(line).event as string);

/** A keeper's or a sheet's answer, once it is whole. */
const changesOf = async (response: Response | Promise<Response>) =>
  castUpdateResponseSchema.parse(await (await response).json());
const sheetOf = async (response: Response | Promise<Response>) =>
  castSheetResponseSchema.parse(await (await response).json());

const loreEntry = (content: string, keys: string[]) => ({
  keys,
  content,
  enabled: true,
  insertionOrder: 1,
  useRegex: false,
});

describe("cast keeper", () => {
  it("answers the changes its turns ground, and logs no content", async () => {
    const quoted = { value: "short hair", evidence: "cut her hair" };
    const { app, lines, upstream, characterId } = setup([
      answer({
        cast: {
          Maren: { developments: { hair: quoted, age: { value: "31", evidence: CANON_CANARY } } },
        },
        absent: [],
      }),
    ]);
    const body = await changesOf(
      postUpdate(
        app,
        update(characterId, {
          turns: [{ role: "assistant", content: `Maren cut her hair. ${TURN_CANARY}` }],
        }),
      ),
    );
    expect(body.changes.cast.Maren?.developments).toEqual({ hair: quoted });
    expect(body.usage).toEqual({ inputTokens: 3, outputTokens: 5 });
    expect(body.accounting?.calls).toHaveLength(1);
    const { system, user } = sent(upstream, 0);
    expect(system.startsWith(KEEPER_OPENING)).toBe(true);
    expect(user).toContain(TURN_CANARY);
    expect(user).toContain("Guest 0");
    expect(upstream.records[0]?.affinity).not.toContain(characterId);
    expect(events(lines)).toContain("cast.update");
    noCanary(lines);
  });

  it("reads the card unless the chat's sheet is its current one and names someone", async () => {
    const { app, stores, upstream, characterId } = setup();
    const current = fingerprintOf(card);
    const old = "0".repeat(64);
    const readsCard = async (stored: string, entries: CastSheetEntry[], chat: string | null) => {
      stores.castSheets.put(characterId, { fingerprint: stored, entries });
      await changesOf(postUpdate(app, update(characterId, { sheetFingerprint: chat })));
      return sent(upstream, upstream.records.length - 1).user.includes(CANON_CANARY);
    };
    expect(await readsCard(current, [SHEET_PERSON], current)).toBe(false);
    expect(await readsCard(current, [], current)).toBe(true);
    expect(await readsCard(current, [SHEET_PERSON], null)).toBe(true);
    expect(await readsCard(old, [SHEET_PERSON], old)).toBe(true);
  });

  it("reads the lore its turns bring in, from the card's book and the linked ones", async () => {
    const { app, lines, stores, upstream } = setup();
    const book = (...entries: ReturnType<typeof loreEntry>[]) => ({ ...blankLorebook(), entries });
    const characterId = stores.characters.create({
      ...card,
      lorebook: book(loreEntry(LORE_CANARY, ["Ilse"]), loreEntry("Pavel mends nets.", ["Pavel"])),
    });
    const town = { name: "Town", book: book(loreEntry("{{char}} owes Ilse a favour.", ["drink"])) };
    const linked = stores.lorebooks.create(town, randomUUID());
    stores.lorebooks.link(linked, characterId);
    await changesOf(postUpdate(app, update(characterId)));
    const { user } = sent(upstream, 0);
    expect(user).toContain(LORE_CANARY);
    expect(user).toContain("Maren owes Ilse a favour.");
    expect(user).not.toContain("Pavel");
    noCanary(lines);
  });

  it("asks a Scenario's principal for the fields the owner did not clear", async () => {
    const { app, stores, upstream } = setup();
    const characterId = stores.characters.create({ ...card, tags: ["Scenario"] });
    const principal: CastEntry = { ...entry(0), role: "principal" };
    await changesOf(
      postUpdate(
        app,
        update(characterId, {
          register: { entries: [principal] },
          cleared: { [principal.id]: ["hair"] },
        }),
      ),
    );
    const asked = sent(upstream, 0).user.split("Also fill")[1];
    expect(asked).toContain('"eyes"');
    expect(asked).not.toContain('"hair"');
  });

  it("refuses before any call what it cannot read or fit", async () => {
    const { app, lines, characterId, calls } = setup([], {
      catalog: [{ ...catalogEntry("tiny"), context_window: 4096 }],
    });
    for (const [body, status] of [
      [update(characterId, { extra: true }), 400],
      [update(crypto.randomUUID()), 404],
      [update(characterId, { model: "unlisted" }), 409],
      [update(characterId, { model: "tiny" }), 422],
    ] as const) {
      const response = await postUpdate(app, body);
      expect(response.status).toBe(status);
      expect(await response.text()).not.toContain(TURN_CANARY);
    }
    expect(calls()).toBe(0);
    noCanary(lines);
  });

  it("asks once more after an unusable answer, then says it failed", async () => {
    const { app, lines, characterId, calls } = setup([unusable, unusable, answer({})]);
    const response = await postUpdate(app, update(characterId));
    expect(await response.json()).toMatchObject({
      error: "cast_failed",
      accounting: { calls: [{ status: "completed" }, { status: "completed" }] },
    });
    expect(calls()).toBe(2);
    noCanary(lines);
  });

  it("ends the call when the client goes", async () => {
    const gate = Promise.withResolvers<void>();
    const { app, lines, characterId, calls } = setup([], { before: () => gate.promise });
    const response = await postUpdate(app, update(characterId));
    await until(() => calls() > 0);
    await response.body?.cancel();
    gate.resolve();
    await until(() => events(lines).includes("cast.update.abort"));
    noCanary(lines);
  });
});

describe("cast sheets", () => {
  it("is read once for everyone who asks, and again for a changed card or on demand", async () => {
    const gate = Promise.withResolvers<void>();
    const { app, stores, upstream, characterId, calls } = setup([], { before: () => gate.promise });
    expect(await sheetOf(getSheet(app, characterId))).toEqual({ sheet: null, current: false });
    const asked = [await postSheet(app, characterId), await postSheet(app, characterId)];
    gate.resolve();
    const [first, second] = await Promise.all(asked.map(sheetOf));
    expect(second).toEqual(first);
    expect(first?.sheet?.entries.map(({ anchor }) => anchor.name)).toEqual(
      FAKE_SHEET_ANSWER.cast.map(({ name }) => name),
    );
    expect(first?.sheet).toEqual(stores.castSheets.get(characterId));
    expect(sent(upstream, 0).user).toContain(CANON_CANARY);
    expect((await sheetOf(postSheet(app, characterId))).accounting?.calls).toEqual([]);
    expect(calls()).toBe(1);

    stores.characters.update(characterId, { description: "Maren sails now." }, 0);
    expect((await sheetOf(getSheet(app, characterId))).current).toBe(false);
    expect((await sheetOf(postSheet(app, characterId))).current).toBe(true);
    await sheetOf(postSheet(app, characterId, { force: true }));
    expect(calls()).toBe(3);
  });

  it("refuses a missing character, and stores nothing when the provider stays busy", async () => {
    const { app, lines, stores, characterId } = setup([busy, busy, busy]);
    expect((await getSheet(app, crypto.randomUUID())).status).toBe(404);
    expect((await postSheet(app, crypto.randomUUID())).status).toBe(404);
    expect(await (await postSheet(app, characterId)).json()).toMatchObject({
      error: "upstream_busy",
      accounting: { calls: [{ status: "failed" }, { status: "failed" }, { status: "failed" }] },
    });
    expect(stores.castSheets.get(characterId)).toBeNull();
    noCanary(lines);
  });

  it("asks once more when the card promises more people, and keeps the first answer else", async () => {
    const people = (...names: string[]) =>
      answer({ cast: names.map((name) => ({ name, gender: "female", anchor: {} })) });
    for (const [second, names] of [
      [people("Maren", "Ilse"), ["Maren", "Ilse"]],
      [unusable, ["Maren"]],
      [{ ...people("Maren", "Ilse"), finishReason: "content_filter" }, ["Maren"]],
    ] as const) {
      const { app, stores, calls } = setup([people("Maren"), second]);
      const id = stores.characters.create({ ...card, tags: ["Multiple Subjects"] });
      const { sheet } = await sheetOf(postSheet(app, id));
      expect(sheet?.entries.map(({ anchor }) => anchor.name)).toEqual(names);
      expect(calls()).toBe(2);
    }
  });

  it("takes the measurements the card states over the ones the model read", async () => {
    const { app, stores } = setup([
      answer({ cast: [{ name: "Rae", gender: "female", anchor: { height: "170cm" } }] }),
    ]);
    const id = stores.characters.create({
      ...blankCard("Rae"),
      tags: ["Subject"],
      description: "<rae><appearance>32 years old. Height 168 cm.</appearance></rae>",
    });
    const { sheet } = await sheetOf(postSheet(app, id));
    expect(sheet?.entries[0]?.anchor.height).toBe("168cm");
  });

  it("is stored though everyone who asked left", async () => {
    const gate = Promise.withResolvers<void>();
    const { app, stores, characterId, calls } = setup([], { before: () => gate.promise });
    const only = await postSheet(app, characterId);
    await until(() => calls() > 0);
    await only.body?.cancel();
    gate.resolve();
    await until(() => stores.castSheets.get(characterId) !== null);
    expect((await sheetOf(postSheet(app, characterId))).current).toBe(true);
    expect(calls()).toBe(1);
  });

  it("is not replaced by a slower reading of the card as it was", async () => {
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    const { app, stores, lines, characterId } = setup([], {
      before: () => (calls++ === 0 ? gate.promise : Promise.resolve()),
    });
    const old = await postSheet(app, characterId);
    await until(() => calls === 1);
    await old.body?.cancel();
    stores.characters.update(characterId, { description: "" }, 0);
    await sheetOf(postSheet(app, characterId));
    gate.resolve();
    await until(() => events(lines).includes("cast.sheet"));
    expect(await sheetOf(getSheet(app, characterId))).toMatchObject({
      current: true,
      sheet: { entries: [] },
    });
  });
});

describe("how a card's greeting opens", () => {
  const GREETING = "{{char}} waves {{user}} over. The bar is empty.";
  const shown = (text: string, player = "User") =>
    text.replaceAll("{{char}}", card.name).replaceAll("{{user}}", player);
  const turns = (text: string, player?: string) => [
    { role: "assistant", content: shown(text, player) },
  ];
  const waving = answer({
    cast: {
      "Maren Holt": {
        state: { present: true, activity: "waving {{user}} over" },
        introduce: { evidence: "waves {{user}} over" },
      },
    },
    absent: [],
  });

  /** A card whose sheet was read; `seed` asks how its greeting opens, `seeds` counts the calls for it. */
  async function opened(
    rest: FakeTurn[] = [],
    options: { before?: () => Promise<void>; ahead?: boolean } = {},
  ) {
    const made = setup([answer(FAKE_SHEET_ANSWER), ...rest], options);
    const { app, stores } = made;
    const characterId = stores.characters.create({ ...card, firstMessage: GREETING });
    const { sheet } = await sheetOf(
      postSheet(app, characterId, options.ahead ? { opening: true } : {}),
    );
    const seed = async (extra: Record<string, unknown> = {}) => {
      const request = update(characterId, {
        mode: "seed",
        greeting: { at: 0, sheetRevision: stores.castSheets.get(characterId)?.revision },
        sheetFingerprint: sheet?.fingerprint,
        turns: turns(GREETING),
        ...extra,
      });
      return (await postUpdate(app, request)).json();
    };
    const revise = (patch: Parameters<Stores["characters"]["update"]>[1]) =>
      stores.characters.update(
        characterId,
        patch,
        stores.characters.get(characterId)?.revision ?? 0,
      );
    return { ...made, characterId, seed, revise, seeds: () => made.calls() - 1 };
  }

  it("is read once from the card alone, then answers every chat and persona", async () => {
    const { stores, seed, seeds, upstream, lines } = await opened([waving]);
    const first = castUpdateResponseSchema.parse(await seed());
    expect(first.changes.cast["Maren Holt"]?.state?.activity).toBe("waving User over");
    // Neither the chat's register nor its persona goes out.
    const { user } = sent(upstream, 1);
    expect(user).toContain(shown(GREETING, "{{user}}"));
    expect(user).not.toContain("Guest 0");

    const personaId = randomUUID();
    stores.personas.create({ name: "Rae Fox", description: "A sailor." }, personaId);
    const again = await seed({ personaId, turns: turns(GREETING, "Rae Fox") });
    expect(again).toMatchObject({
      changes: { cast: { "Maren Holt": { introduce: { evidence: "waves Rae Fox over" } } } },
      accounting: { calls: [] },
    });
    expect(seeds()).toBe(1);
    noCanary(lines);
  });

  it("is read again once its text, its lore or the sheet changed", async () => {
    const { app, characterId, seed, seeds, revise } = await opened();
    await seed();
    revise({ firstMessage: "The bar is full." });
    const now = { turns: turns("The bar is full.") };
    await seed(now);
    expect(seeds()).toBe(2);
    revise({ lorebook: { ...blankLorebook(), entries: [loreEntry("Tove runs it.", ["bar"])] } });
    await seed(now);
    await seed(now);
    expect(seeds()).toBe(3);
    await sheetOf(postSheet(app, characterId, { force: true }));
    await seed(now);
    expect(seeds()).toBe(5);
  });

  it("never keeps what a chat has of its own", async () => {
    const { seed, seeds } = await opened();
    const own = [
      { turns: turns(`${GREETING} ${TURN_CANARY}`) },
      { greeting: undefined },
      { greeting: { at: 0, sheetRevision: 9 } },
      { sheetFingerprint: null },
      { mode: "update" },
    ];
    for (const extra of own) await seed(extra);
    expect(seeds()).toBe(own.length);
    await seed();
    expect(seeds()).toBe(own.length + 1);
  });

  it("is read again by the next chat after a failure", async () => {
    const { seed } = await opened([unusable, unusable, waving]);
    expect(await seed()).toMatchObject({ error: "cast_failed" });
    expect(await seed()).toHaveProperty("changes");
  });

  it("is read ahead with the sheet, so the first chat waits for no call", async () => {
    const { lines, seed, seeds } = await opened([waving], { ahead: true });
    await until(() => events(lines).includes("cast.update"));
    expect(await seed()).toMatchObject({ accounting: { calls: [] } });
    expect(seeds()).toBe(1);
  });

  it("is read once for chats that ask while it is being read", async () => {
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    const { seed, seeds } = await opened([waving, waving, waving], {
      ahead: true,
      before: () => (calls++ === 0 ? Promise.resolve() : gate.promise),
    });
    const asked = [seed(), seed()];
    await until(() => calls === 2);
    gate.resolve();
    for (const answered of await Promise.all(asked)) expect(answered).toHaveProperty("changes");
    expect(seeds()).toBe(1);
  });

  it("is never replaced by a slower reading over older lore", async () => {
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    const { lines, seed, seeds, revise } = await opened([waving, waving], {
      ahead: true,
      before: () => (calls++ === 1 ? gate.promise : Promise.resolve()),
    });
    await until(() => calls === 2);
    revise({ lorebook: { ...blankLorebook(), entries: [loreEntry("Tove runs it.", ["bar"])] } });
    await seed();
    gate.resolve();
    await until(() => events(lines).filter((event) => event === "cast.update").length === 2);
    await seed();
    expect(seeds()).toBe(2);
  });
});
