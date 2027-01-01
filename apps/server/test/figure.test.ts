import { createHash } from "node:crypto";
import {
  blankCard,
  type CastAnchor,
  type CastSheetEntry,
  type CharacterCard,
  castFingerprintInput,
  emptyCastAnchor,
  emptyNotebook,
  FIGURE_PORTRAIT_COEFFICIENTS,
  FIGURE_PROFILE_VERSION,
  figureAppearanceHash,
  figureProfileResponseSchema,
  resolveFigureSubject,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { type FakeTurn, fakeUpstream } from "./fake-upstream.ts";
import { ownerHeaders, postJson, sharedStores, TEST_USER, testApp } from "./helpers.ts";

const CARD_CANARY = "figure-canon-canary-8c21";
const ANSWER_CANARY = "figure-upstream-canary-4f09";
const MODEL = "fake-model";

const card: CharacterCard = {
  ...blankCard("Elin"),
  tags: ["Subject"],
  description: `Elin Varga is a tall harbour keeper. ${CARD_CANARY}`,
};
const fingerprintOf = (of: CharacterCard) =>
  createHash("sha256").update(castFingerprintInput(of)).digest("hex");
const FINGERPRINT = fingerprintOf(card);

const entryOf = (
  name: string,
  looks: Partial<CastAnchor> = {},
  visibleAge = "early thirties",
): CastSheetEntry => ({
  id: crypto.randomUUID(),
  role: "principal",
  anchor: { ...emptyCastAnchor(name, "female"), age: "30", ...looks },
  known: { age: visibleAge },
  aka: [],
});
const elin = (visibleAge?: string) =>
  entryOf("Elin Varga", { age: "29", height: "172cm", weight: "62kg", hair: "brown" }, visibleAge);
const portraitFace = { coefficients: Array<number>(FIGURE_PORTRAIT_COEFFICIENTS).fill(0.07) };

interface Reading {
  name: string;
  [measure: string]: unknown;
}
const answer = (...subjects: Reading[]): FakeTurn => ({
  chunks: [JSON.stringify({ subjects, extra: ANSWER_CANARY })],
});

/** An app with the card and its cast, whose model answers with `turns`. `held` delays each call. */
function setup(
  entries: CastSheetEntry[],
  turns: FakeTurn[] = [],
  held?: (call: number) => unknown,
) {
  const upstream = fakeUpstream({ turns });
  let calls = 0;
  const { app, lines, instances } = testApp({
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input instanceof Request ? input.url : input).endsWith("/chat/completions")) {
        calls++;
        await held?.(calls);
      }
      return upstream.fetch(input, init);
    },
  });
  const { stores } = instances.instance(TEST_USER);
  const id = stores.characters.create(card);
  const cast = (...people: CastSheetEntry[]) =>
    stores.castSheets.put(id, { fingerprint: FINGERPRINT, entries: people });
  if (entries.length > 0) cast(...entries);
  return { ...clientOf(app, id), id, stores, lines, upstream, cast, calls: () => calls };
}

/** The figure's three requests as the page makes them. */
function clientOf(app: ReturnType<typeof testApp>["app"], id: string) {
  const url = `/api/figure/${id}`;
  const parsed = async (response: Response) => {
    expect(response.status).toBe(200);
    return figureProfileResponseSchema.parse(await response.json());
  };
  const post = async (body: object) => app.request(`${url}/analyze`, postJson(body));
  const send = async (person: { id: string }, body: object) =>
    app.request(`${url}/subjects/${person.id}`, {
      method: "PATCH",
      headers: ownerHeaders(),
      body: JSON.stringify(body),
    });
  return {
    post,
    send,
    get: async () => parsed(await app.request(url, { headers: ownerHeaders() })),
    analyze: async (body: object = {}) => parsed(await post(body)),
    edit: async (person: { id: string }, body: object) => parsed(await send(person, body)),
  };
}

/** A gate that says when somebody waits at it. */
function gate() {
  const reached = Promise.withResolvers<void>();
  const open = Promise.withResolvers<void>();
  return {
    reached: reached.promise,
    open: open.resolve,
    pass: () => {
      reached.resolve();
      return open.promise;
    },
  };
}

describe("reading a card's figure", () => {
  it("needs a cast, works without a model and goes with its character", async () => {
    const person = elin();
    const { get, post, analyze, cast, stores, id, calls } = setup([]);
    expect(await get()).toEqual({ profile: null, current: false, appearanceHash: null });
    expect((await post({})).status).toBe(409);
    cast(person);
    expect(await analyze()).toMatchObject({
      current: true,
      profile: { subjects: [{ id: person.id, spec: { height: 172 } }] },
    });
    expect(calls()).toBe(0);
    stores.characters.remove(id);
    expect(stores.figureProfiles.get(id)).toBeNull();
  });

  it("asks the model once, for all who wait and all who come later, and logs nothing it read", async () => {
    const wait = gate();
    const reading = { name: "Elin Varga", age: 29, proportions: { shoulders: 1.1 } };
    const { post, analyze, calls, lines } = setup([elin()], [answer(reading)], wait.pass);
    const both = [post({ model: MODEL }), post({ model: MODEL })];
    await wait.reached;
    wait.open();
    for (const response of await Promise.all(both))
      expect(await response.json()).toMatchObject({
        profile: { subjects: [{ spec: { proportions: { shoulders: 1.1 } } }] },
      });
    await analyze({ model: MODEL });
    expect(calls()).toBe(1);
    expect(lines.join("\n")).not.toContain(CARD_CANARY);
    expect(lines.join("\n")).not.toContain(ANSWER_CANARY);
  });

  it("drops the answer for a card that changed meanwhile", async () => {
    const wait = gate();
    const { post, stores, id } = setup(
      [elin()],
      [answer({ name: "Elin Varga", age: 29 })],
      wait.pass,
    );
    const late = post({ model: MODEL });
    await wait.reached;
    const changed = { ...card, description: "Elin has short silver hair now." };
    const { revision } = stores.characters.get(id) ?? { revision: 0 };
    stores.characters.update(id, { description: changed.description }, revision);
    const person = entryOf("Elin Varga", { hair: "short silver hair" });
    stores.castSheets.put(id, { fingerprint: fingerprintOf(changed), entries: [person] });
    wait.open();
    expect(await (await late).json()).toMatchObject({ profile: null });
    expect(stores.figureProfiles.get(id)).toBeNull();
  });

  it("keeps the newer of two readings, whichever ends last", async () => {
    const wait = gate();
    const { post, analyze, stores, id, calls } = setup(
      [elin()],
      // The first call waits, so the second takes the first answer.
      [
        answer({ name: "Elin Varga", age: 29, heightCm: 188 }),
        answer({ name: "Elin Varga", age: 29, heightCm: 155 }),
      ],
      (call) => (call === 1 ? wait.pass() : undefined),
    );
    const older = post({ model: MODEL });
    await wait.reached;
    await analyze({ force: true });
    await analyze({ model: MODEL });
    wait.open();
    await (await older).json();
    expect(calls()).toBe(2);
    expect(stores.figureProfiles.get(id)?.subjects[0]?.spec.height).toBe(188);
  });

  it("refuses an answer that names somebody twice, and leaves what was saved", async () => {
    const twice = answer(
      { name: "Elin Varga", heightCm: 145 },
      { name: "Elin Varga", heightCm: 190 },
      { name: "Sera", heightCm: 185 },
    );
    const { analyze, post, stores, id } = setup([elin(), entryOf("Sera")], [twice, twice]);
    await analyze();
    const before = stores.figureProfiles.get(id);
    const refused = await post({ model: MODEL, force: true });
    expect(await refused.json()).toMatchObject({ error: "figure_failed" });
    expect(stores.figureProfiles.get(id)).toEqual(before);
  });

  it("shows the notebook's changes beside the figure, never in it or in the logs", async () => {
    const person = elin();
    const { analyze, get, stores, id, lines, upstream } = setup(
      [person],
      [answer({ name: "Elin Varga", age: 29 })],
    );
    const marker = "isolated-notebook-detail";
    const facts = [`Elin Varga had breast augmentation with 350 cc implants. ${marker}`];
    // The archivist writes a card subject's discoveries under known alone.
    const cast = [
      JSON.stringify({
        name: person.anchor.name,
        gender: person.anchor.gender,
        known: { hair: "wet copper pixie", eyes: "left blue, right green" },
      }),
    ];
    stores.memory.setState(id, { notebook: { ...emptyNotebook(), facts, cast } }, 0);
    const reading = await analyze({ model: MODEL });
    expect(reading.memory?.changes).toEqual([
      {
        id: person.id,
        chest: { augmented: true, addedMl: 350 },
        hair: { style: "Pixie", condition: "Wet", root: expect.any(Array), tip: expect.any(Array) },
        eyes: { left: expect.any(Object), right: expect.any(Object) },
      },
    ]);
    expect(reading.profile).toEqual(stores.figureProfiles.get(id));
    expect(reading.profile?.subjects[0]?.spec.intimate.breasts.shape).not.toBe("augmented");
    expect(reading.profile?.subjects[0]?.spec.hair.style).not.toBe("Pixie");
    expect(reading.profile?.subjects[0]?.spec.eyes.right).toBeUndefined();
    expect(JSON.stringify([reading, lines, upstream.records])).not.toContain("wet copper pixie");
    expect(JSON.stringify([reading, lines, upstream.records])).not.toContain(marker);
    stores.memory.setState(id, { enabled: false }, 1);
    expect((await get()).memory?.changes).toEqual([]);
  });
});

describe("a saved figure", () => {
  const overrides = { height: 176, face: { jawWidth: 0.6, eyeSpacing: 0 } };

  it("is fitted anew once by a new version, with its reading, edits, person and portrait", async () => {
    const person = elin();
    const extracted = { name: "Elin Varga", heightCm: 169, waistCm: 70 };
    const { get, analyze, stores, id, calls } = setup([person]);
    const current = resolveFigureSubject({
      entry: person,
      extracted,
      overrides,
      portraitFace,
      newSeed: () => 427,
    });
    const { faceVariation: _new, ...spec } = current.spec;
    const saved = stores.figureProfiles.put(id, {
      appearanceHash: figureAppearanceHash([person], card.tags),
      subjects: [{ ...current, spec, version: FIGURE_PROFILE_VERSION - 1 }],
    });
    expect(await get()).toMatchObject({ needsSave: true, profile: { subjects: [current] } });
    expect(stores.figureProfiles.get(id)?.revision).toBe(saved.revision);
    const upgraded = await analyze({ model: MODEL });
    expect(upgraded.profile).toMatchObject({ revision: saved.revision + 1, subjects: [current] });
    expect((await get()).needsSave).toBeUndefined();
    expect((await analyze({ model: MODEL })).profile).toEqual(upgraded.profile);
    expect(calls()).toBe(0);
  });

  it("asks once for the parts an upgrade marked, and keeps the rest of its reading", async () => {
    const person = elin();
    const name = "Elin Varga";
    const face = { hooding: 1.7 };
    const { analyze, stores, id, calls } = setup(
      [person],
      [
        answer({
          name,
          age: 46,
          heightCm: 188,
          face,
          intimate: { nipples: { shape: "saucer" } },
        }),
      ],
    );
    const reading = { name, age: 29, ageSource: FINGERPRINT, heightCm: 169 };
    const nipples = { shape: "classic" as const, areolaScale: 1.6 };
    stores.figureProfiles.put(id, {
      appearanceHash: figureAppearanceHash([person], card.tags),
      subjects: [
        resolveFigureSubject({
          entry: person,
          extracted: {
            ...reading,
            intimate: { nipples },
            facePending: true,
            nipplesPending: true,
          },
          overrides,
        }),
      ],
    });
    // Without a model the marks stay.
    expect((await analyze()).profile?.subjects[0]?.extracted).toMatchObject({ facePending: true });
    const read = await analyze({ model: MODEL });
    expect(read.profile?.subjects[0]).toMatchObject({ overrides, spec: { height: 176, age: 29 } });
    expect(read.profile?.subjects[0]?.extracted).toEqual({
      ...reading,
      face,
      intimate: { nipples: { shape: "saucer", areolaScale: 1.6 } },
    });
    expect((await analyze({ model: MODEL })).profile).toEqual(read.profile);
    expect(calls()).toBe(1);
  });
});

describe("editing a figure", () => {
  const reading = answer({ name: "Elin Varga", age: 29, heightCm: 172 });

  it("holds the edits through a new reading and gives them up on reset, one writer at a time", async () => {
    const person = elin();
    const { edit, send, analyze, calls } = setup([person], [reading, reading]);
    const read = await analyze({ model: MODEL });
    // Made before the first reading arrived, an edit still lies on top of it.
    const edited = await edit(person, {
      revision: 0,
      patch: {
        height: 178,
        waistCm: 68,
        hair: { curl: 0.39 },
        intimate: { breastFirmness: 0.44, buttHipDip: 0.1, vulvaMinoraPeak: 0.36 },
      },
    });
    expect(edited.profile).toMatchObject({
      revision: 2,
      subjects: [{ seed: read.profile?.subjects[0]?.seed, spec: { height: 178 } }],
    });
    const stale = await send(person, { revision: 1, patch: { height: 160 } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "conflict", revision: 2 });
    await edit(person, {
      revision: 2,
      patch: {
        hair: { volume: 0.74 },
        intimate: { breastShape: "teardrop", breastSpacing: -0.19 },
      },
    });
    const again = await analyze({ model: MODEL, force: true });
    expect(again.profile?.subjects[0]?.spec).toMatchObject({
      height: 178,
      girths: { waist: 68 },
      hair: { curl: 0.39, volume: 0.74 },
      intimate: {
        breasts: { shape: "teardrop", firmness: 0.44, spacing: -0.19 },
        butt: { hipDip: 0.1 },
        vulva: { minoraPeak: 0.36 },
      },
    });
    const reset = await edit(person, {
      revision: again.profile?.revision,
      patch: {},
      reset: true,
    });
    expect(reset.profile?.subjects[0]?.spec.height).toBe(172);
    expect(reset.profile?.subjects[0]?.overrides).toBeUndefined();
    expect(calls()).toBe(2);
  });

  it("keeps a matched face through edits, a reset and a new cast, until it is removed", async () => {
    const person = elin();
    const { edit, send, get, cast } = setup([person]);
    const bad = { coefficients: Array<number>(FIGURE_PORTRAIT_COEFFICIENTS).fill(3.5) };
    expect((await send(person, { revision: 0, patch: {}, portraitFace: bad })).status).toBe(400);
    await edit(person, { revision: 0, patch: {}, portraitFace });
    await edit(person, { revision: 1, patch: { height: 176 } });
    await edit(person, { revision: 2, patch: {}, reset: true });
    const again = { ...person, id: crypto.randomUUID() };
    cast(again);
    expect((await get()).profile?.subjects).toMatchObject([{ id: again.id, portraitFace }]);
    const removed = await edit(again, {
      revision: 3,
      patch: { height: 175 },
      portraitFace: null,
    });
    expect(removed.profile?.subjects[0]?.portraitFace).toBeUndefined();
    expect(removed.profile?.subjects[0]?.overrides).toEqual({ height: 175 });
  });

  it("leaves each edit with its own person while others of the group have no figure", async () => {
    const hidden = { ...elin(), known: {} };
    const sera = entryOf("Sera", { height: "181cm" });
    const { edit, send, get, analyze, post, cast, stores, id } = setup([hidden, sera]);
    await edit(sera, { revision: 0, patch: { height: 184 }, portraitFace });
    expect(stores.figureProfiles.get(id)?.subjects).toMatchObject([{ id: sera.id }]);

    // The cast is read again: new ids, and now an age for both.
    const [shown, moved] = [elin(), { ...sera, id: crypto.randomUUID() }];
    cast(shown, moved);
    const both = await analyze();
    expect(both.profile?.subjects).toMatchObject([
      { id: shown.id, spec: { height: 172 } },
      { id: moved.id, overrides: { height: 184 }, portraitFace },
    ]);
    expect(both.profile?.subjects[0]?.overrides).toBeUndefined();

    // And once more without one.
    cast({ ...shown, known: {} }, moved);
    expect((await get()).profile?.subjects).toMatchObject([
      { id: moved.id, overrides: { height: 184 }, portraitFace },
    ]);
    expect((await post({ model: MODEL })).status).toBe(409);
    const { revision } = both.profile ?? {};
    expect((await send(shown, { revision, patch: { height: 150 } })).status).toBe(409);
    await edit(moved, { revision, patch: { height: 185 } });
    expect(stores.figureProfiles.get(id)?.subjects[0]).toEqual(both.profile?.subjects[0]);
  });
});

describe("adults only", () => {
  it.each([
    ["16, looks 25", "late twenties"],
    ["", "late twenties"],
    ["29", "15"],
    ["29", ""],
  ])("neither shows, reads nor edits somebody of %j who looks %j", async (age, visible) => {
    const person = entryOf("Elin Varga", { age }, visible);
    const { get, post, send, stores, id, calls } = setup([person]);
    const saved = stores.figureProfiles.put(id, {
      appearanceHash: figureAppearanceHash([person], card.tags),
      subjects: [resolveFigureSubject({ entry: person, overrides: { age: 29 } })],
    });
    expect(await get()).toEqual({ profile: null, current: false, appearanceHash: null });
    expect((await post({ model: MODEL })).status).toBe(409);
    const edit = await send(person, { revision: saved.revision, patch: { age: 24 } });
    expect(edit.status).toBe(409);
    expect(calls()).toBe(0);
    expect(stores.figureProfiles.get(id)).toEqual(saved);
  });

  it("withholds a figure the model reads as under age, in every session, until the cast is read again", async () => {
    const person = elin();
    const first = setup([person], [answer({ name: "Elin Varga", age: 14 })]);
    await first.edit(person, { revision: 0, patch: { height: 174 } });
    const refused = await first.post({ model: MODEL, force: true });
    expect(await refused.json()).toMatchObject({ error: "figure_age_conflict" });
    const other = clientOf(testApp({ instances: sharedStores(first.stores) }).app, first.id);
    expect(await other.get()).toMatchObject({
      profile: null,
      ageConflictRevision: expect.any(Number),
    });
    expect((await other.post({ force: true })).status).toBe(409);
    const revision = first.stores.figureProfiles.get(first.id)?.revision;
    expect((await other.send(person, { revision, patch: { age: 25 } })).status).toBe(409);
    first.cast(person);
    expect((await other.analyze()).profile?.subjects[0]?.overrides).toEqual({ height: 174 });
  });

  it("asks for the apparent age where the cast only copied the stated one", async () => {
    const person = elin("29");
    const read = { name: "Elin Varga", heightCm: 169 };
    const { get, post, analyze, calls } = setup(
      [person],
      // An answer without the age is corrected once, and then given up.
      [answer(read), answer(read), answer({ ...read, age: 29 })],
    );
    expect(await get()).toMatchObject({ profile: null, pendingAgeIds: [person.id] });
    expect((await post({})).status).toBe(409);
    expect(await (await post({ model: MODEL })).json()).toMatchObject({ error: "figure_failed" });
    expect((await analyze({ model: MODEL })).profile?.subjects[0]).toMatchObject({
      extracted: { age: 29, ageSource: FINGERPRINT },
    });
    expect((await get()).pendingAgeIds).toBeUndefined();
    expect(calls()).toBe(3);
  });
});
