import { createHash, randomUUID } from "node:crypto";
import {
  applyCastChanges,
  blankCard,
  blankLorebook,
  CAST_ANCHOR_FIELDS,
  CAST_LIMITS,
  type CastEntry,
  type CastRegister,
  type CharacterCard,
  castChangesSchema,
  castFieldLimit,
  castFingerprintInput,
  castSheetResponseSchema,
  castUpdateResponseSchema,
  emptyCastAnchor,
  emptyCastState,
  KEEPER_OPENING,
  SHEET_OPENING,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import type { Stores } from "../src/persistence/index.ts";
import { countMessage, PRIMING } from "../src/tokens.ts";
import {
  type CatalogEntry,
  catalogEntry,
  FAKE_KEEPER_CHANGES,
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
  options: { before?: () => Promise<void>; catalog?: CatalogEntry[]; withoutUsage?: boolean } = {},
) {
  const upstream = fakeUpstream({
    turns,
    ...(options.withoutUsage ? { withoutUsage: true } : {}),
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
const { state: _state, ...SHEET_PERSON } = entry(0);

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

describe("cast keeper", () => {
  it.each(["update", "seed"])(
    "fits a %s and repair inside a small model's real output limit",
    async (mode) => {
      const { app, upstream, characterId } = setup([unusable, answer(FAKE_KEEPER_CHANGES)], {
        catalog: [{ ...catalogEntry("small"), context_window: 4608, max_completion_tokens: 1024 }],
      });
      const response = await postUpdate(app, update(characterId, { model: "small", mode }));
      castUpdateResponseSchema.parse(await response.json());
      expect(upstream.records).toHaveLength(2);
      for (const index of [0, 1]) expect(sent(upstream, index).body.max_tokens).toBe(1024);
    },
  );

  it("admits a normal 8K update and reserves more space for a seed or a long catch-up", async () => {
    const { app, characterId, calls } = setup([answer(FAKE_KEEPER_CHANGES)], {
      catalog: [
        { ...catalogEntry("small"), context_window: 6144 },
        { ...catalogEntry("normal"), context_window: 8192 },
      ],
    });
    const small = update(characterId, { model: "small" });
    expect((await postUpdate(app, { ...small, mode: "seed" })).status).toBe(422);
    expect((await postUpdate(app, { ...small, turns: Array(6).fill(small.turns[0]) })).status).toBe(
      422,
    );
    expect(calls()).toBe(0);
    for (const model of ["small", "normal"]) {
      const response = await postUpdate(app, update(characterId, { model }));
      castUpdateResponseSchema.parse(await response.json());
    }
    expect(calls()).toBe(2);
  });

  it("requests sparse JSON and rejects a filtered keeper answer before validation", async () => {
    const model = "gpt-5";
    const { app, upstream, characterId, calls } = setup(
      [{ ...answer(FAKE_KEEPER_CHANGES), finishReason: "content_filter" }],
      { catalog: [catalogEntry(model)] },
    );
    const result = await postUpdate(app, update(characterId, { model }));
    expect(await result.json()).toMatchObject({ error: "upstream_refused" });
    expect(calls()).toBe(1);
    expect(upstream.records[0]?.body).toMatchObject({ response_format: { type: "json_object" } });
  });
  it("keeps a Scenario NPC when one discovery lacks its basis", async () => {
    const text = "Ilse Brandt sets a glass on the bar. Her cropped black hair catches the light.";
    const keeperAnswer = {
      cast: {
        "Ilse Brandt": {
          role: "minor",
          gender: "female",
          anchor: {
            age: "29",
            ethnicity: "German",
            skin: "fair skin",
            face: "oval face, straight nose, full lips",
            relationship: "single",
            height: "168cm",
            weight: "60kg",
            build: "slim build",
            hair: "cropped black hair",
            eyes: "grey almond-shaped eyes",
            personality: "observant, patient, direct",
          },
          state: { present: true, outfit: "white cotton shirt", activity: "serving a drink" },
          introduce: { evidence: "Ilse Brandt sets a glass on the bar." },
          discovered: {
            hair: { value: "cropped black hair", basis: "seen", evidence: "cropped black hair" },
            age: { value: "late twenties", evidence: "Ilse Brandt sets a glass" },
          },
        },
      },
      absent: [],
    };
    // Repeating a plausible answer must not lose the valid NPC to one malformed discovery.
    const { app, stores, upstream, calls } = setup([answer(keeperAnswer), answer(keeperAnswer)]);
    const scenario = { ...card, name: "Harbour", tags: ["Scenario"] };
    const characterId = stores.characters.create(scenario);
    const fingerprint = fingerprintOf(scenario);
    stores.castSheets.put(characterId, { fingerprint, entries: [] });
    const response = await postUpdate(
      app,
      update(characterId, {
        register: { entries: [] },
        sheetFingerprint: fingerprint,
        turns: [{ role: "assistant", content: text }],
      }),
    );
    const body = await response.json();
    expect(body).toHaveProperty("changes");
    const { changes } = castUpdateResponseSchema.parse(body);
    const register = applyCastChanges({ entries: [] }, changes, {
      player: null,
      newId: () => crypto.randomUUID(),
      shown: [text],
    });
    expect(register.entries).toHaveLength(1);
    expect(register.entries[0]).toMatchObject({
      introduced: true,
      anchor: { name: "Ilse Brandt", gender: "female", age: "29" },
      discovered: { hair: keeperAnswer.cast["Ilse Brandt"].discovered.hair },
    });
    expect(register.entries[0]?.discovered).not.toHaveProperty("age");
    expect(sent(upstream, 0).user).toContain(CANON_CANARY);
    expect(calls()).toBe(1);
  });

  it("negotiates every repair attempt at settlement and sizes the actual repair conversation", async () => {
    const { app, upstream, characterId } = setup([unusable, answer(FAKE_KEEPER_CHANGES)], {
      catalog: [{ ...catalogEntry("small"), context_window: 24_000 }],
    });
    const response = await app.request(
      "/api/cast/update",
      postJson(update(characterId, { model: "small" })),
    );
    const body = castUpdateResponseSchema.parse(await response.json());
    expect(body.accounting?.calls).toHaveLength(2);
    expect(new Set(body.accounting?.calls.map((call) => call.id)).size).toBe(2);
    expect(body.accounting?.calls.map((call) => call.status)).toEqual(["completed", "completed"]);
    const repair = sent(upstream, 1).body;
    expect(repair.messages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    const input =
      PRIMING +
      repair.messages.reduce(
        (n, message) => n + countMessage(message as Parameters<typeof countMessage>[0]),
        0,
      );
    expect(repair.max_tokens).toBe(24_000 - input);
  });

  it("retains SDK retry gaps without treating HTTP failures as reported zero", async () => {
    const { app, characterId } = setup([busy, busy, busy]);
    const response = await app.request("/api/cast/update", postJson(update(characterId)));
    const body = (await response.json()) as {
      error: string;
      accounting: { calls: { usage: unknown; status: string }[] };
    };
    expect(body.error).toBe("upstream_busy");
    expect(body.accounting.calls.map((call) => [call.status, call.usage])).toEqual([
      ["failed", {}],
      ["failed", {}],
      ["failed", {}],
    ]);
  });

  it("shares stable sheet job receipts and keeps metadata out of stored sheets", async () => {
    const gate = Promise.withResolvers<void>();
    const { app, stores, characterId, calls } = setup([], { before: () => gate.promise });
    const ask = () =>
      app.request(`/api/cast/sheets/${characterId}`, postJson({ model: "fake-model" }));
    const first = await ask();
    const second = await ask();
    gate.resolve();
    const a = castSheetResponseSchema.parse(await first.json());
    const b = castSheetResponseSchema.parse(await second.json());
    expect(calls()).toBe(1);
    expect(a.accounting?.calls).toHaveLength(1);
    expect(b.accounting).toEqual(a.accounting);
    expect(stores.castSheets.get(characterId)).not.toHaveProperty("accounting");
    const reused = castSheetResponseSchema.parse(await (await ask()).json());
    expect(reused.accounting).toEqual({ calls: [], truncated: false });
  });
  it("records developments and continuity grounded only in shown batch text", async () => {
    const extended = {
      cast: {
        Maren: {
          introduce: { evidence: "Maren cut her hair" },
          discovered: {
            hair: { value: "short hair", basis: "seen", evidence: "cut her hair" },
            age: { value: "31", basis: "told", evidence: "turned 31" },
          },
          developments: {
            hair: { value: "short hair", evidence: "cut her hair" },
            age: { value: "31", evidence: "turned 31" },
            relationship: { value: "married", evidence: CANON_CANARY },
          },
          continuity: { voice: { value: "calls Ilse captain", evidence: "Captain, come home." } },
        },
      },
      absent: [],
    };
    const { app, upstream, characterId } = setup([answer(extended)]);
    const response = await postUpdate(
      app,
      update(characterId, {
        turns: [
          {
            role: "assistant",
            content: "stale transformed content turned 31",
            macroEligible: true,
            scanText: "Maren cut her hair. Captain, come home.",
          },
        ],
      }),
    );
    const result = castUpdateResponseSchema.parse(await response.json());
    expect(response.status).toBe(200);
    const change = result.changes.cast.Maren;
    expect(change?.developments).toEqual({ hair: extended.cast.Maren.developments.hair });
    expect(change?.continuity).toEqual(extended.cast.Maren.continuity);
    expect(change?.introduce).toEqual(extended.cast.Maren.introduce);
    expect(change?.discovered).toEqual({ hair: extended.cast.Maren.discovered.hair });
    const { system, user } = sent(upstream, 0);
    expect(system).toContain('"developments"');
    expect(user).toContain("Maren cut her hair. Captain, come home.");
    expect(user).not.toContain("stale transformed content");
  });

  it("tells the keeper when the card is a Scenario", async () => {
    const { app, stores, upstream } = setup();
    const characterId = stores.characters.create({ ...card, tags: ["Scenario"] });
    const response = await postUpdate(app, update(characterId));
    expect(response.status).toBe(200);
    expect(await response.json()).toHaveProperty("changes");
    const { system, user } = sent(upstream, 0);
    expect(user).toContain("Kind: Scenario");
    expect(system).toContain("For a new NPC in a Scenario");
    expect(system).toContain("Invented canon is not player discovery");
  });

  it("asks for a Scenario principal's empty fields, the ones the owner cleared left out", async () => {
    const { app, stores, upstream } = setup();
    const characterId = stores.characters.create({ ...card, tags: ["Scenario"] });
    const principal: CastEntry = {
      ...entry(0),
      role: "principal",
      anchor: { ...emptyCastAnchor("Guest 0", "male"), age: "40" },
    };
    const fields = CAST_ANCHOR_FIELDS.filter((field) => field !== "age");
    const register = { entries: [principal] };
    const ask = async (extra: Record<string, unknown>) => {
      const response = await postUpdate(app, update(characterId, { register, ...extra }));
      expect(response.status).toBe(200);
      await response.json();
    };
    await ask({});
    expect(sent(upstream, 0).user).toContain("Also fill Guest 0's empty anchor fields");
    expect(sent(upstream, 0).user).toContain('"hair"');
    await ask({ cleared: { [principal.id]: ["hair", "genitals"] } });
    const asked = sent(upstream, 1).user.split("\n\n").at(-1) ?? "";
    expect(asked).toContain("Also fill Guest 0's empty anchor fields");
    expect(asked).not.toContain('"hair"');
    expect(asked).not.toContain('"genitals"');
    expect(asked).toContain('"eyes"');
    // Every empty field cleared: no line at all. A field that is no anchor field is refused.
    await ask({ cleared: { [principal.id]: fields } });
    expect(sent(upstream, 2).user).not.toContain("Also fill");
    const bad = { [principal.id]: ["outfit"] };
    expect((await postUpdate(app, update(characterId, { register, cleared: bad }))).status).toBe(
      400,
    );
  });

  it("clamps a large new Scenario anchor and extra keys before strict validation", async () => {
    const long = "a detailed canonical fact ".repeat(50);
    const anchor = Object.fromEntries(
      Object.keys(emptyCastAnchor("Ilse Brandt", "female"))
        .filter((key) => key !== "name" && key !== "gender")
        .map((key) => [key, long]),
    );
    const text = "Ilse Brandt greets you.";
    const reply = {
      cast: {
        "Ilse Brandt": {
          role: "minor",
          gender: "female",
          anchor: { ...anchor, extra: true },
          introduce: { evidence: text, extra: true },
          extra: true,
        },
      },
      absent: [],
      extra: true,
    };
    const { app, stores, upstream, calls } = setup([answer(reply)]);
    const characterId = stores.characters.create({ ...card, tags: ["Scenario"] });
    const response = await postUpdate(
      app,
      update(characterId, {
        register: { entries: [] },
        turns: [{ role: "assistant", content: text }],
      }),
    );
    const { changes } = castUpdateResponseSchema.parse(await response.json());
    expect(changes.cast["Ilse Brandt"]?.introduce).toEqual({ evidence: text });
    const values = Object.entries(changes.cast["Ilse Brandt"]?.anchor ?? {});
    expect(values.length).toBeGreaterThan(0);
    for (const [key, value] of values) {
      expect(value?.length).toBeLessThanOrEqual(castFieldLimit(key));
      expect(value).not.toBe("");
    }
    expect(changes.cast["Ilse Brandt"]).not.toHaveProperty("extra");
    expect(sent(upstream, 0).body.max_tokens).toBeGreaterThan(0);
    expect(calls()).toBe(1);
  });

  it("keeps the NPC but drops a boolean introduction, inventing no player evidence", async () => {
    const reply = { cast: { Ilse: { gender: "female", introduce: true } }, absent: [] };
    const { app, stores, calls } = setup([answer(reply)]);
    const characterId = stores.characters.create({ ...card, tags: ["Scenario"] });
    const response = await postUpdate(app, update(characterId, { register: { entries: [] } }));
    const { changes } = castUpdateResponseSchema.parse(await response.json());
    expect(changes.cast.Ilse).toEqual({ gender: "female" });
    expect(calls()).toBe(1);
  });

  it("answers the changes and the usage, unknown figures left out, logging no content", async () => {
    const { app, lines, upstream, characterId, calls } = setup();
    const response = await postUpdate(app, update(characterId));
    expect(response.status).toBe(200);
    const body = castUpdateResponseSchema.parse(await response.json());
    expect(body.changes).toEqual(castChangesSchema.parse(FAKE_KEEPER_CHANGES));
    // Normalized SDK defaults are not reports of cached or reasoning zero.
    expect(body.usage).toEqual({
      inputTokens: 3,
      outputTokens: 5,
    });
    expect(calls()).toBe(1);
    const { system, user } = sent(upstream, 0);
    expect(system.startsWith(KEEPER_OPENING)).toBe(true);
    expect(user).toContain(TURN_CANARY);
    expect(user).toContain("Guest 0");
    expect(user).not.toContain("The register is full");
    // One cache key per character in the instance, naming neither.
    expect(upstream.records[0]?.affinity).toBeTruthy();
    expect(upstream.records[0]?.affinity).not.toContain(characterId);
    const logged = lines.map((line) => JSON.parse(line));
    expect(logged.find((line) => line.event === "cast.update")).toMatchObject({
      model: "fake-model",
      attempt: 1,
    });
    noCanary(lines);
  });

  it("leaves every usage figure out when the provider reports none", async () => {
    const { app, characterId } = setup([], { withoutUsage: true });
    const response = await postUpdate(app, update(characterId));
    expect(castUpdateResponseSchema.parse(await response.json()).usage).toEqual({});
  });

  it("sends canon unless the chat acknowledged the stored sheet, it is the card's current one and names someone", async () => {
    const { app, stores, upstream, characterId } = setup();
    const current = fingerprintOf(card);
    const canonOf = async (sheetFingerprint: string | null) => {
      const index = upstream.records.length;
      const response = await postUpdate(app, update(characterId, { sheetFingerprint }));
      castUpdateResponseSchema.parse(await response.json());
      return sent(upstream, index).user.includes(CANON_CANARY);
    };
    // An empty sheet names no one: canon goes even when the chat acknowledged it.
    stores.castSheets.put(characterId, { fingerprint: current, entries: [] });
    expect(await canonOf(current)).toBe(true);
    stores.castSheets.put(characterId, { fingerprint: current, entries: [SHEET_PERSON] });
    // Match: the chat seeded from the current sheet, which names someone.
    expect(await canonOf(current)).toBe(false);
    // Null: the chat has no sheet.
    expect(await canonOf(null)).toBe(true);
    // Stale: the chat seeded from an older sheet, or the stored sheet is not the card's now.
    expect(await canonOf("0".repeat(64))).toBe(true);
    stores.castSheets.put(characterId, { fingerprint: "0".repeat(64), entries: [SHEET_PERSON] });
    expect(await canonOf("0".repeat(64))).toBe(true);
  });

  it("sends the lorebook entries the batch's turns bring in, with or without canon", async () => {
    const { app, lines, stores, upstream } = setup();
    const lore = (content: string, keys: string[], constant = false) => ({
      keys,
      content,
      enabled: true,
      insertionOrder: 100,
      useRegex: false,
      ...(constant ? { constant: true } : {}),
    });
    const withBook: CharacterCard = {
      ...card,
      lorebook: {
        ...blankLorebook("Harbour"),
        entries: [
          lore(`Ilse Brandt pilots the ferry. ${LORE_CANARY}`, ["Ilse"]),
          lore("Pavel Novak mends nets on the far quay.", ["Pavel"]),
          lore("The harbour freezes over every winter.", [], true),
        ],
      },
    };
    const characterId = stores.characters.create(withBook);
    const linked = stores.lorebooks.create(
      {
        name: "Town",
        book: {
          ...blankLorebook("Town"),
          entries: [lore("{{char}} owes Ilse a favour.", ["drink"])],
        },
      },
      randomUUID(),
    );
    expect(stores.lorebooks.link(linked, characterId)).toBe("linked");
    const userOf = async (sheetFingerprint: string | null, extra: Record<string, unknown> = {}) => {
      const index = upstream.records.length;
      const response = await postUpdate(app, update(characterId, { sheetFingerprint, ...extra }));
      castUpdateResponseSchema.parse(await response.json());
      return sent(upstream, index).user;
    };
    const block =
      `<lore>\nIlse Brandt pilots the ferry. ${LORE_CANARY}\n\n` +
      "The harbour freezes over every winter.\n\nMaren owes Ilse a favour.\n</lore>";
    // No sheet: canon first, then the lore, then the player.
    const open = await userOf(null);
    expect(open).toContain(block);
    expect(open).not.toContain("Pavel Novak");
    expect(open.indexOf("<canon>")).toBeLessThan(open.indexOf("<lore>"));
    expect(open.indexOf("</lore>")).toBeLessThan(open.indexOf("<player>"));
    // A current sheet that names someone stands in for the card's description, never the lore.
    const current = fingerprintOf(withBook);
    stores.castSheets.put(characterId, { fingerprint: current, entries: [SHEET_PERSON] });
    const covered = await userOf(current);
    expect(covered).not.toContain("<canon>");
    expect(covered).toContain(block);
    // Turns that key nothing leave the constant entry alone.
    const quiet = await userOf(current, { turns: [{ role: "user", content: "Rain again." }] });
    expect(quiet).toContain("<lore>\nThe harbour freezes over every winter.\n</lore>");
    noCanary(lines);
  });

  it("refuses a description whose filled names pass the macro bound, before any call", async () => {
    const { app, stores, calls } = setup();
    const characterId = stores.characters.create({
      ...blankCard("M".repeat(200)),
      description: "{{char}} ".repeat(8000),
    });
    const response = await postUpdate(app, update(characterId));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "prompt_too_long" });
    expect(calls()).toBe(0);
  });

  it("refuses to read a sheet from such a description, before any call and storing nothing", async () => {
    const { app, stores, calls } = setup();
    const characterId = stores.characters.create({
      ...blankCard("M".repeat(200)),
      description: "{{char}} ".repeat(8000),
    });
    const response = await postSheet(app, characterId);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "prompt_too_long" });
    expect(calls()).toBe(0);
    expect(stores.castSheets.get(characterId)).toBeNull();
  });

  it("runs without a character, and tells a full register to add no one", async () => {
    const { app, upstream } = setup();
    const full = { entries: Array.from({ length: CAST_LIMITS.entries }, (_, i) => entry(i)) };
    const response = await postUpdate(app, update(undefined, { register: full, mode: "seed" }));
    castUpdateResponseSchema.parse(await response.json());
    const { user } = sent(upstream, 0);
    expect(user).not.toContain("<canon>");
    expect(user).not.toContain("<lore>");
    expect(user).toContain("The register is full");
    expect(user).toContain("This is the opening");
    // A full register that holds an away minor has someone to retire for a newcomer.
    const away = {
      entries: full.entries.map((item, i) =>
        i === 3 ? { ...item, state: { ...item.state, present: false } } : item,
      ),
    };
    castUpdateResponseSchema.parse(
      await (await postUpdate(app, update(undefined, { register: away }))).json(),
    );
    expect(sent(upstream, 1).user).not.toContain("The register is full");
  });

  it("refuses malformed requests, a missing character, an unknown window and a prompt too long", async () => {
    const { app, lines, characterId, calls } = setup([], {
      catalog: [catalogEntry("fake-model"), { ...catalogEntry("tiny"), context_window: 4096 }],
    });
    for (const body of [
      update(characterId, { turns: [] }),
      update(characterId, { sheetFingerprint: "short" }),
      update(characterId, { extra: true }),
      { ...update(characterId), register: undefined },
    ]) {
      const response = await postUpdate(app, body);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain(TURN_CANARY);
    }
    const missing = await postUpdate(app, update(crypto.randomUUID()));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
    const unknown = await postUpdate(app, update(characterId, { model: "unlisted" }));
    expect(unknown.status).toBe(409);
    expect(await unknown.json()).toEqual({ error: "context_window_unknown" });
    const tiny = await postUpdate(app, update(characterId, { model: "tiny" }));
    expect(tiny.status).toBe(422);
    expect(await tiny.json()).toEqual({ error: "prompt_too_long" });
    expect(calls()).toBe(0);
    noCanary(lines);
  });

  it("counts framing and priming in the room the window leaves", async () => {
    const small = 24_000;
    const { app, upstream, characterId } = setup([], {
      catalog: [{ ...catalogEntry("small"), context_window: small }],
    });
    const response = await postUpdate(app, update(characterId, { model: "small" }));
    castUpdateResponseSchema.parse(await response.json());
    const { body } = sent(upstream, 0);
    const input =
      PRIMING +
      body.messages.reduce(
        (sum, message) => sum + countMessage(message as Parameters<typeof countMessage>[0]),
        0,
      );
    expect(body.max_tokens).toBe(small - input);
  });

  it("recovers a trailing comma in a keeper change but still retries missing values", async () => {
    const text = JSON.stringify(FAKE_KEEPER_CHANGES);
    for (const [ending, count] of [
      ['"tending the bar",}', 1],
      [",}", 2],
    ] as const) {
      const { app, characterId, calls, lines } = setup([
        { chunks: [text.replace('"tending the bar"}', ending)] },
        answer(FAKE_KEEPER_CHANGES),
      ]);
      const response = await postUpdate(app, update(characterId));
      const { changes } = castUpdateResponseSchema.parse(await response.json());
      expect(changes).toMatchObject(FAKE_KEEPER_CHANGES);
      expect(calls()).toBe(count);
      noCanary(lines);
    }
  });

  it("asks once more after an unusable answer, then answers cast_failed, logging class only", async () => {
    const retried = setup([unusable, answer(FAKE_KEEPER_CHANGES)]);
    const ok = await postUpdate(retried.app, update(retried.characterId));
    expect(castUpdateResponseSchema.parse(await ok.json()).changes.absent).toEqual([]);
    expect(retried.calls()).toBe(2);

    const { app, lines, characterId, calls } = setup([unusable, unusable, answer({})]);
    const response = await postUpdate(app, update(characterId));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ error: "cast_failed" });
    expect(calls()).toBe(2);
    const errors = lines
      .map((line) => JSON.parse(line))
      .filter((line) => line.event === "cast.update.error");
    expect(errors.map((line) => [line.errorClass, line.attempt])).toEqual([
      ["UnusableAnswer", 1],
      ["UnusableAnswer", 2],
    ]);
    noCanary(lines);
  });

  it("ends the call when the client goes", async () => {
    const gate = Promise.withResolvers<void>();
    const { app, lines, characterId, calls } = setup([], { before: () => gate.promise });
    const response = await postUpdate(app, update(characterId));
    await until(() => calls() > 0);
    await response.body?.cancel();
    gate.resolve();
    await until(() => lines.some((line) => JSON.parse(line).event === "cast.update.abort"));
    noCanary(lines);
  });
});

describe("cast sheets", () => {
  const expectedEntries = FAKE_SHEET_ANSWER.cast.map(({ name, gender, role, anchor }) => ({
    role,
    anchor: { ...emptyCastAnchor(name, gender), ...anchor },
    aka: [],
    id: expect.stringMatching(/^[0-9a-f-]{36}$/),
  }));

  it("reads no sheet as not current, and refuses a missing character", async () => {
    const { app, characterId, calls } = setup();
    expect(await (await getSheet(app, characterId)).json()).toEqual({
      sheet: null,
      current: false,
    });
    const missing = crypto.randomUUID();
    expect((await getSheet(app, missing)).status).toBe(404);
    const posted = await postSheet(app, missing);
    expect(posted.status).toBe(404);
    expect(await posted.json()).toEqual({ error: "not_found" });
    expect(calls()).toBe(0);
  });

  it("recovers stated Subject details after expanding player knowledge and keeps unrelated prose out", async () => {
    const { app, stores, calls } = setup([
      {
        chunks: [
          JSON.stringify({
            cast: [
              {
                name: "Rae",
                gender: "female",
                anchor: {
                  age: "32",
                  height: "170cm, barefoot",
                  weight: "60kg",
                  build: "slender, waist 71cm, three months pregnant",
                  breasts: "EU 80C, rounded, 350 mL per side",
                },
                known: { age: "early thirties", build: "slender" },
              },
            ],
          }),
        ],
      },
    ]);
    const id = stores.characters.create({
      ...blankCard("Rae"),
      tags: ["Subject"],
      description:
        "<rae><backgroundstory>Height 195 cm. Strong arms.</backgroundstory>" +
        "<appearance>32 years old. Height 168 cm, weight 58 kg. Shoulders narrow, lean thighs, long legs. " +
        "Used to weigh 90 kg and wear a 36DD. Now she wears UK 34DD with 350 cc silicone implants. " +
        "Waist 62 cm, hips 93 cm. High cheekbones and deep-set green eyes. Four months pregnant. " +
        CANON_CANARY +
        "</appearance></rae>",
    });
    const got = castSheetResponseSchema.parse(await (await postSheet(app, id)).json());
    const saved = stores.castSheets.get(id);
    expect(got.sheet).toEqual(saved);
    const entry = saved?.entries[0];
    expect(entry?.anchor).toMatchObject({
      age: "32",
      height: "168cm, barefoot",
      weight: "58kg",
      face: "high cheekbones",
      breasts: "EU 75E, rounded, 350 mL implants per side",
      eyes: "deep-set green eyes",
    });
    expect(entry?.anchor.build).toBe(
      "slender, waist 62cm, 4 months pregnant, hips 93cm, narrow shoulders, lean thighs, long legs",
    );
    expect(entry?.known).toEqual({ age: "early thirties", build: "slender" });
    expect(JSON.stringify(entry)).not.toContain(CANON_CANARY);
    expect(calls()).toBe(1);
  });

  it("generates once for concurrent callers, then answers a current sheet without a call", async () => {
    const gate = Promise.withResolvers<void>();
    const { app, stores, upstream, characterId, calls } = setup([], {
      before: () => gate.promise,
    });
    const first = await postSheet(app, characterId);
    const second = await postSheet(app, characterId);
    await until(() => calls() > 0);
    gate.resolve();
    const [a, b] = [
      castSheetResponseSchema.parse(await first.json()),
      castSheetResponseSchema.parse(await second.json()),
    ];
    expect(a).toEqual(b);
    expect(a.current).toBe(true);
    expect(a.sheet?.entries).toEqual(expectedEntries);
    expect(a.sheet?.fingerprint).toBe(fingerprintOf(card));
    expect(stores.castSheets.get(characterId)).toEqual(a.sheet);
    expect(calls()).toBe(1);
    expect(sent(upstream, 0).system.startsWith(SHEET_OPENING)).toBe(true);
    expect(sent(upstream, 0).user).toContain(CANON_CANARY);

    const { accounting: _accounting, ...view } = a;
    const again = await postSheet(app, characterId);
    expect(await again.json()).toEqual({ ...view, accounting: { calls: [], truncated: false } });
    expect(await (await getSheet(app, characterId)).json()).toEqual(view);
    expect(calls()).toBe(1);
  });

  it("regenerates for a changed card and on force", async () => {
    const { app, stores, characterId, calls } = setup();
    const first = castSheetResponseSchema.parse(await (await postSheet(app, characterId)).json());
    const revision = stores.characters.get(characterId)?.revision ?? 0;
    stores.characters.update(characterId, { description: "Maren sails now." }, revision);
    expect(await (await getSheet(app, characterId)).json()).toEqual({
      sheet: first.sheet,
      current: false,
    });
    const changed = castSheetResponseSchema.parse(await (await postSheet(app, characterId)).json());
    expect(changed.current).toBe(true);
    expect(changed.sheet?.revision).toBe((first.sheet?.revision ?? 0) + 1);
    expect(calls()).toBe(2);
    const forced = castSheetResponseSchema.parse(
      await (await postSheet(app, characterId, { force: true })).json(),
    );
    expect(forced.sheet?.revision).toBe((changed.sheet?.revision ?? 0) + 1);
    // New ids each time: a regenerated sheet is matched by name in the chat.
    expect(forced.sheet?.entries[0]?.id).not.toBe(changed.sheet?.entries[0]?.id);
    expect(calls()).toBe(3);
  });

  it("clamps and converts a malformed answer, and stores nothing after two unusable ones", async () => {
    const messy = {
      cast: [
        { name: "Ana Pires", gender: "female", anchor: { age: "31", wings: "none" }, extra: 1 },
        { name: "ana pires", gender: "female", role: "principal", anchor: {} },
        { name: "Teo", role: "principal", anchor: { age: "40" } },
      ],
    };
    const clamped = setup([answer(messy)]);
    const body = castSheetResponseSchema.parse(
      await (await postSheet(clamped.app, clamped.characterId)).json(),
    );
    expect(
      body.sheet?.entries.map(({ anchor }) => [anchor.name, anchor.gender, anchor.age]),
    ).toEqual([
      ["Ana Pires", "female", "31"],
      ["Teo", "other", "40"],
    ]);

    const { app, lines, stores, characterId, calls } = setup([unusable, unusable]);
    const response = await postSheet(app, characterId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ error: "cast_failed" });
    expect(calls()).toBe(2);
    expect(stores.castSheets.get(characterId)).toBeNull();
    noCanary(lines);
  });

  describe("a sheet short of its card's kind", () => {
    const person = (name: string) => ({ name, gender: "female", role: "principal", anchor: {} });
    const one = { cast: [person("Maren Holt")] };
    const two = { cast: [person("Maren Holt"), person("Ilse Brandt")] };
    const group = (turns: FakeTurn[]) => {
      const made = setup(turns);
      const characterId = made.stores.characters.create({ ...card, tags: ["Multiple Subjects"] });
      return { ...made, characterId };
    };
    const namesOf = async (response: Response) =>
      castSheetResponseSchema
        .parse(await response.json())
        .sheet?.entries.map((entry) => entry.anchor.name);

    it("is asked for once more, saying what is missing, and the fuller answer is stored", async () => {
      const { app, stores, upstream, characterId, calls } = group([answer(one), answer(two)]);
      expect(await namesOf(await postSheet(app, characterId))).toEqual([
        "Maren Holt",
        "Ilse Brandt",
      ]);
      expect(calls()).toBe(2);
      const again = upstream.records[1]?.body as { messages: { role: string; content: string }[] };
      expect(again.messages.at(-1)?.content).toContain(
        "The card's kind is Multiple Subjects, so it describes its two or three people, and this answer records one person.",
      );
      expect(stores.castSheets.get(characterId)?.entries).toHaveLength(2);
    });

    it("never stores filtered output from an otherwise valid second answer", async () => {
      const { app, characterId, calls } = group([
        answer(one),
        { ...answer(two), finishReason: "content_filter" },
      ]);
      expect(await namesOf(await postSheet(app, characterId))).toEqual(["Maren Holt"]);
      expect(calls()).toBe(2);
    });
    it("keeps the first answer when the second is unusable or says the same", async () => {
      const failed = group([answer(one), unusable]);
      expect(await namesOf(await postSheet(failed.app, failed.characterId))).toEqual([
        "Maren Holt",
      ]);
      const same = group([answer(one), answer(one)]);
      expect(await namesOf(await postSheet(same.app, same.characterId))).toEqual(["Maren Holt"]);
      expect(same.calls()).toBe(2);
    });

    it("is not asked again when the answer has the people its kind promises", async () => {
      const { app, characterId, calls } = group([answer(two)]);
      expect(await namesOf(await postSheet(app, characterId))).toHaveLength(2);
      expect(calls()).toBe(1);
    });
  });

  it("answers upstream_busy when the provider stays busy through every retry, storing nothing", async () => {
    const { app, lines, stores, characterId, calls } = setup([busy, busy, busy]);
    const response = await postSheet(app, characterId);
    expect(await response.json()).toMatchObject({ error: "upstream_busy", retryAfterS: 0 });
    // The first call and the AI SDK's two retries; no second attempt of the sheet's own.
    expect(calls()).toBe(3);
    expect(stores.castSheets.get(characterId)).toBeNull();
    expect(await (await getSheet(app, characterId)).json()).toEqual({
      sheet: null,
      current: false,
    });
    noCanary(lines);
  });

  for (const leaves of ["first", "second"] as const) {
    it(`outlives a caller: the ${leaves} goes and the other gets the stored sheet`, async () => {
      const gate = Promise.withResolvers<void>();
      const { app, stores, upstream, characterId, calls } = setup([], {
        before: () => gate.promise,
      });
      const first = await postSheet(app, characterId);
      await until(() => calls() > 0);
      const second = await postSheet(app, characterId);
      const [gone, staying] = leaves === "first" ? [first, second] : [second, first];
      await gone.body?.cancel();
      gate.resolve();
      const body = castSheetResponseSchema.parse(await staying.json());
      expect(body.sheet?.entries).toEqual(expectedEntries);
      expect(stores.castSheets.get(characterId)).toEqual(body.sheet);
      expect(calls()).toBe(1);
      expect(upstream.records[0]?.aborted).toBe(false);
    });
  }

  it("stores the sheet when every caller left", async () => {
    const gate = Promise.withResolvers<void>();
    const { app, stores, characterId, calls } = setup([], { before: () => gate.promise });
    const only = await postSheet(app, characterId);
    await until(() => calls() > 0);
    await only.body?.cancel();
    gate.resolve();
    await until(() => stores.castSheets.get(characterId) !== null);
    expect(stores.castSheets.get(characterId)?.entries).toEqual(expectedEntries);
    // The next caller finds it current, without a call.
    const next = castSheetResponseSchema.parse(await (await postSheet(app, characterId)).json());
    expect(next.current).toBe(true);
    expect(calls()).toBe(1);
  });
});

describe("how a card's greeting opens", () => {
  const GREETING = "{{char}} waves {{user}} over. The bar is empty.";
  const ALTERNATE = "Rain. {{char}} locks the door behind {{user}}.";
  const shown = (text: string, player = "User") =>
    text.replaceAll("{{char}}", card.name).replaceAll("{{user}}", player);
  const read = (waving = "waves {{user}} over"): FakeTurn =>
    answer({
      cast: {
        "Maren Holt": {
          state: { present: true, activity: "waving {{user}} over" },
          introduce: { evidence: waving },
        },
      },
      absent: [],
    });

  /** A card with greetings and its sheet read; each seed after that is counted on its own. */
  async function opened(turns: FakeTurn[] = [], change: Partial<CharacterCard> = {}) {
    const made = setup([answer(FAKE_SHEET_ANSWER), ...turns]);
    const characterId = made.stores.characters.create({
      ...card,
      firstMessage: GREETING,
      alternateGreetings: [ALTERNATE],
      ...change,
    });
    const { sheet } = castSheetResponseSchema.parse(
      await (await postSheet(made.app, characterId)).json(),
    );
    const before = made.calls();
    const seed = async (extra: Record<string, unknown> = {}) => {
      const response = await postUpdate(
        made.app,
        update(characterId, {
          mode: "seed",
          greeting: { at: 0, sheetRevision: made.stores.castSheets.get(characterId)?.revision },
          sheetFingerprint: sheet?.fingerprint ?? null,
          turns: [{ role: "assistant", content: shown(GREETING) }],
          ...extra,
        }),
      );
      expect(response.status).toBe(200);
      return response.json();
    };
    return { ...made, characterId, sheet, seed, seeds: () => made.calls() - before };
  }

  it("is read once from the card alone, then answers every chat and persona without a call", async () => {
    const { stores, seed, seeds, upstream, lines } = await opened([read()]);
    const first = castUpdateResponseSchema.parse(await seed());
    expect(first.changes.cast["Maren Holt"]?.state?.activity).toBe("waving User over");
    expect(first.accounting?.calls).toHaveLength(1);
    // What the chat holds is no part of it: neither the register nor the persona goes out.
    const { user } = sent(upstream, 1);
    expect(user).toContain(shown(GREETING, "{{user}}"));
    expect(user).toContain("The player is {{user}}: never an entry.");
    expect(user).not.toContain("Guest 0");

    const personaId = randomUUID();
    stores.personas.create({ name: "Rae Fox", description: "A sailor." }, personaId);
    const again = castUpdateResponseSchema.parse(
      await seed({
        personaId,
        turns: [{ role: "assistant", content: shown(GREETING, "Rae Fox") }],
      }),
    );
    expect(again.changes.cast["Maren Holt"]).toEqual({
      state: { present: true, activity: "waving Rae Fox over" },
      introduce: { evidence: "waves Rae Fox over" },
    });
    expect(again).toMatchObject({ usage: {}, accounting: { calls: [], truncated: false } });
    expect(seeds()).toBe(1);
    noCanary(lines);
  });

  it("is read by concurrent chats together, and kept when they all left", async () => {
    const gate = Promise.withResolvers<void>();
    let held = false;
    const made = setup([answer(FAKE_SHEET_ANSWER), read()], {
      before: () => (held ? gate.promise : Promise.resolve()),
    });
    const characterId = made.stores.characters.create({ ...card, firstMessage: GREETING });
    await (await postSheet(made.app, characterId)).json();
    held = true;
    const body = update(characterId, {
      mode: "seed",
      greeting: { at: 0, sheetRevision: 0 },
      sheetFingerprint: made.stores.castSheets.get(characterId)?.fingerprint,
      turns: [{ role: "assistant", content: shown(GREETING) }],
    });
    const [one, two] = [await postUpdate(made.app, body), await postUpdate(made.app, body)];
    await until(() => made.calls() === 2);
    await one.body?.cancel();
    await two.body?.cancel();
    gate.resolve();
    await until(() => made.lines.some((line) => JSON.parse(line).event === "cast.update"));
    const later = castUpdateResponseSchema.parse(await (await postUpdate(made.app, body)).json());
    expect(later.changes.cast["Maren Holt"]).toBeDefined();
    expect(made.calls()).toBe(2);
  });

  it("reads each greeting for itself, and again once its text, its lore or the sheet changed", async () => {
    const { app, stores, characterId, seed, seeds } = await opened();
    await seed();
    await seed({
      greeting: { at: 1, sheetRevision: 0 },
      turns: [{ role: "assistant", content: shown(ALTERNATE) }],
    });
    await seed();
    expect(seeds()).toBe(2);

    const revise = (patch: Parameters<Stores["characters"]["update"]>[1]) =>
      stores.characters.update(
        characterId,
        patch,
        stores.characters.get(characterId)?.revision ?? 0,
      );
    const NEXT = "{{char}} waves. The bar is full.";
    revise({ firstMessage: NEXT });
    const turns = [{ role: "assistant", content: shown(NEXT) }];
    await seed({ turns });
    expect(seeds()).toBe(3);
    const entry = { keys: ["bar"], content: LORE_CANARY, enabled: true };
    revise({
      lorebook: { ...blankLorebook(), entries: [{ ...entry, insertionOrder: 1, useRegex: false }] },
    });
    await seed({ turns });
    await seed({ turns });
    expect(seeds()).toBe(4);
    await (await postSheet(app, characterId, { force: true })).json();
    await seed({ turns });
    expect(seeds()).toBe(6);
  });

  it("is left alone by a chat whose opening is its own, which is read and never kept", async () => {
    const { characterId, seed, seeds } = await opened();
    const own = [
      { turns: [{ role: "assistant", content: `${shown(GREETING)} ${TURN_CANARY}` }] },
      { greeting: undefined },
      { greeting: { at: 7, sheetRevision: 0 } },
      // The sheet was read again since this chat took it.
      { greeting: { at: 0, sheetRevision: 9 } },
      { sheetFingerprint: null },
      { mode: "update" },
      { turns: [...update(characterId).turns] },
    ];
    for (const extra of own) await seed(extra);
    expect(seeds()).toBe(own.length);
    // None of them left a reading behind: the card's own is still to be made.
    await seed();
    expect(seeds()).toBe(own.length + 1);
  });

  it("answers a failed reading as any keeper call, and the next chat reads it again", async () => {
    const { seed, seeds } = await opened([unusable, unusable, read()]);
    expect(await seed()).toMatchObject({ error: "cast_failed" });
    expect(seeds()).toBe(2);
    const { changes } = castUpdateResponseSchema.parse(await seed());
    expect(changes.cast["Maren Holt"]).toBeDefined();
  });

  it("is read ahead after the sheet when asked, so the first chat makes no call", async () => {
    const made = setup([answer(FAKE_SHEET_ANSWER), read()]);
    const characterId = made.stores.characters.create({ ...card, firstMessage: GREETING });
    const { sheet } = castSheetResponseSchema.parse(
      await (await postSheet(made.app, characterId, { opening: true })).json(),
    );
    await until(() => made.lines.some((line) => JSON.parse(line).event === "cast.update"));
    const seeded = await postUpdate(
      made.app,
      update(characterId, {
        mode: "seed",
        greeting: { at: 0, sheetRevision: 0 },
        sheetFingerprint: sheet?.fingerprint,
        turns: [{ role: "assistant", content: shown(GREETING) }],
      }),
    );
    castUpdateResponseSchema.parse(await seeded.json());
    // Asked again for a card already read, nothing is.
    await (await postSheet(made.app, characterId, { opening: true })).json();
    expect(made.calls()).toBe(2);
  });

  it("takes a reading ahead that fails quietly, and no call for a card without a description", async () => {
    const failing = setup([answer(FAKE_SHEET_ANSWER), unusable, unusable]);
    const id = failing.stores.characters.create({ ...card, firstMessage: GREETING });
    const response = await postSheet(failing.app, id, { opening: true });
    expect(castSheetResponseSchema.parse(await response.json()).current).toBe(true);
    await until(() => failing.calls() === 3);

    const { app, stores, calls } = setup();
    const blank = stores.characters.create({ ...card, description: " " });
    const view = castSheetResponseSchema.parse(await (await postSheet(app, blank)).json());
    expect(view).toMatchObject({ current: true, sheet: { entries: [] } });
    expect(calls()).toBe(0);
  });

  it("is not read ahead for a greeting whose other macros give each chat its own text", async () => {
    const made = setup([answer(FAKE_SHEET_ANSWER)]);
    const firstMessage = "It is {{time}}. {{char}} waves {{user}} over.";
    const characterId = made.stores.characters.create({ ...card, firstMessage });
    await (await postSheet(made.app, characterId, { opening: true })).json();
    await (await postSheet(made.app, characterId, { opening: true })).json();
    expect(made.calls()).toBe(1);
  });

  it("stays with a greeting that changes places on the card", async () => {
    const { stores, characterId, seed, seeds } = await opened();
    await seed();
    stores.characters.update(
      characterId,
      { firstMessage: ALTERNATE, alternateGreetings: [GREETING] },
      0,
    );
    await seed({ turns: [{ role: "assistant", content: shown(ALTERNATE) }] });
    expect(seeds()).toBe(2);
    await seed({ greeting: { at: 1, sheetRevision: 0 } });
    await seed({ turns: [{ role: "assistant", content: shown(ALTERNATE) }] });
    expect(seeds()).toBe(2);
  });

  const entry = { keys: ["bar"], enabled: true, insertionOrder: 1, useRegex: false };
  const lorebook = { ...blankLorebook(), entries: [{ ...entry, content: "Tove runs the bar." }] };
  it.each([
    ["text", { firstMessage: ALTERNATE }, ALTERNATE],
    ["lore", { lorebook }, GREETING],
  ])("is never replaced by a slower reading of the %s it had before", async (_, patch, now) => {
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    // The second call, the first greeting's, is held until the edited one was read.
    const made = setup([answer(FAKE_SHEET_ANSWER), read(), read()], {
      before: () => (calls++ === 1 ? gate.promise : Promise.resolve()),
    });
    const { app, stores } = made;
    const characterId = stores.characters.create({ ...card, firstMessage: GREETING });
    const { sheet } = castSheetResponseSchema.parse(
      await (await postSheet(app, characterId, { opening: true })).json(),
    );
    await until(() => made.calls() === 2);
    stores.characters.update(characterId, patch, 0);
    const seed = async () =>
      castUpdateResponseSchema.parse(
        await (
          await postUpdate(
            app,
            update(characterId, {
              mode: "seed",
              greeting: { at: 0, sheetRevision: 0 },
              sheetFingerprint: sheet?.fingerprint,
              turns: [{ role: "assistant", content: shown(now) }],
            }),
          )
        ).json(),
      );
    await seed();
    const ended = () =>
      made.lines.filter((line) => JSON.parse(line).event === "cast.update").length;
    expect(ended()).toBe(1);
    gate.resolve();
    await until(() => ended() === 2);
    await seed();
    expect(made.calls()).toBe(3);
  });

  it("outlasts a slower reading of the card as it was", async () => {
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    // The first call, the old card's sheet, is held until the emptied card was read.
    const made = setup([read(), answer(FAKE_SHEET_ANSWER)], {
      before: () => (calls++ === 0 ? gate.promise : Promise.resolve()),
    });
    const { app, stores } = made;
    const characterId = stores.characters.create({ ...card, firstMessage: GREETING });
    const old = await postSheet(app, characterId);
    await until(() => made.calls() === 1);
    await old.body?.cancel();
    stores.characters.update(characterId, { description: "" }, 0);
    await (await postSheet(app, characterId, { opening: true })).json();
    const events = () => made.lines.map((line) => JSON.parse(line).event as string);
    await until(() => events().includes("cast.update"));
    const kept = stores.castSheets.get(characterId);
    gate.resolve();
    await until(() => events().includes("cast.sheet"));
    // The answer is stored, or not, before the next request is served.
    expect(await (await getSheet(app, characterId)).json()).toMatchObject({ current: true });
    expect(stores.castSheets.get(characterId)).toEqual(kept);
    expect(kept?.entries).toEqual([]);
  });
});
