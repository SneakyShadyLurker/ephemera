import { createHash } from "node:crypto";
import {
  blankCard,
  type CastSheetEntry,
  type CharacterCard,
  castFingerprintInput,
  emptyCastAnchor,
  emptyNotebook,
  FIGURE_PORTRAIT_COEFFICIENTS,
  FIGURE_PROFILE_VERSION,
  type FigurePortraitFace,
  figureAppearanceHash,
  figureAppearanceHashV1,
  figureAppearanceHashV2,
  figureExtractAnswerSchema,
  figureProfileResponseSchema,
  figureSubjectProfileSchema,
  figureSubjectSeed,
  resolveFigureSubject,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import type { Stores } from "../src/persistence/index.ts";
import { type FakeTurn, fakeUpstream } from "./fake-upstream.ts";
import { ownerHeaders, postJson, sharedStores, TEST_USER, testApp } from "./helpers.ts";

const patchJson = (body: unknown): RequestInit => ({
  method: "PATCH",
  headers: ownerHeaders(),
  body: JSON.stringify(body),
});

const CANON_CANARY = "figure-canon-canary-8c21";
const BODY_CANARY = "figure-upstream-canary-4f09";

const card: CharacterCard = {
  ...blankCard("Elin"),
  tags: ["Subject"],
  description: `Elin Varga is a tall harbour keeper with warm olive skin and broad shoulders. ${CANON_CANARY}`,
};

const fingerprintOf = (of: CharacterCard) =>
  createHash("sha256").update(castFingerprintInput(of)).digest("hex");

// Keep the identical sparse anchors in the remapping tests eligible for analysis.
const sparseAdultAnchor = (name: string, gender: "female" | "male") => ({
  ...emptyCastAnchor(name, gender),
  age: "30",
});

const sparseEntry = (name: string): CastSheetEntry => ({
  id: crypto.randomUUID(),
  role: "principal",
  anchor: sparseAdultAnchor(name, "female"),
  known: { age: "early thirties" },
  aka: [],
});

const makeEntry = (id = crypto.randomUUID()): CastSheetEntry => ({
  id,
  role: "principal",
  anchor: {
    ...emptyCastAnchor("Elin Varga", "female"),
    age: "29",
    height: "172cm",
    weight: "62kg",
    build: "athletic, broad shoulders",
    skin: "olive skin",
    hair: "shoulder-length dark brown hair",
  },
  known: { age: "late twenties" },
  aka: [],
});

const EXTRACT_ANSWER = figureExtractAnswerSchema.parse({
  subjects: [
    {
      name: "Elin Varga",
      male: 0,
      age: 29,
      heightCm: 172,
      weightKg: 62,
      proportions: { shoulders: 1.1, legRatio: 0.8 },
      skin: { tone: 0.34, undertone: 0.55 },
    },
  ],
});

const answer = (value: unknown): FakeTurn => ({ chunks: [JSON.stringify(value)] });

function setup(turns: FakeTurn[] = [], before?: () => Promise<void>) {
  const upstream = fakeUpstream({ turns });
  let calls = 0;
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/chat/completions")) {
      calls += 1;
      await before?.();
      init?.signal?.throwIfAborted();
    }
    return upstream.fetch(input, init);
  };
  const { app, lines, instances } = testApp({ fetch });
  const stores: Stores = instances.instance(TEST_USER).stores;
  const characterId = stores.characters.create(card);
  return { app, lines, stores, upstream, characterId, calls: () => calls };
}

describe("figure profiles store and API", () => {
  it("keeps an enabled notebook's current measurements separate from the fit, extraction and logs", async () => {
    const { app, stores, characterId, lines, upstream } = setup([answer(EXTRACT_ANSWER)]);
    const entry = makeEntry();
    const sheet = stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [entry],
    });
    const marker = "isolated-notebook-detail";
    const notebook = {
      ...emptyNotebook(),
      cast: [
        JSON.stringify({
          name: "Elin Varga",
          gender: "female",
          build: "32 weeks pregnant",
          weight: "now weighs 65 kg",
          known: { weight: true },
        }),
      ],
      facts: [`Elin Varga had breast augmentation with 350 cc implants. ${marker}`],
    };
    stores.memory.setState(characterId, { notebook }, 0);
    const path = `/api/figure/${characterId}`;
    const response = await app.request(`${path}/analyze`, postJson({ model: "fake-model" }));
    const reading = figureProfileResponseSchema.parse(await response.json());
    expect(reading.memory).toEqual({
      revision: 1,
      sheetRevision: sheet.revision,
      changes: [{ id: entry.id, weight: 65, chest: { augmented: true, addedMl: 350 } }],
    });
    expect(reading.profile).toEqual(stores.figureProfiles.get(characterId));
    expect(JSON.stringify([reading, lines, upstream.records])).not.toContain(marker);
    expect(reading.profile?.subjects[0]?.spec.intimate.breasts.shape).not.toBe("augmented");
    stores.memory.setState(characterId, { enabled: false }, 1);
    const get = await app.request(path, { headers: ownerHeaders() });
    const disabled = figureProfileResponseSchema.parse(await get.json());
    expect(disabled.memory).toMatchObject({ revision: 2, changes: [] });
    expect(disabled.profile).toEqual(reading.profile);
  });

  it("returns 409 cast_missing until a current cast sheet exists, then runs local 0-token persistence and cascades on delete", async () => {
    const { app, stores, characterId, calls } = setup();
    const initial = await app.request(`/api/figure/${characterId}`, { headers: ownerHeaders() });
    expect(initial.status).toBe(200);
    expect(figureProfileResponseSchema.parse(await initial.json())).toEqual({
      profile: null,
      current: false,
      appearanceHash: null,
    });

    const refused = await app.request(`/api/figure/${characterId}/analyze`, postJson({}));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "cast_missing" });

    const entry = makeEntry();
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [entry],
    });
    const local = await app.request(`/api/figure/${characterId}/analyze`, postJson({}));
    expect(local.status).toBe(200);
    const parsed = figureProfileResponseSchema.parse(await local.json());
    expect(parsed.current).toBe(true);
    expect(parsed.profile?.subjects).toHaveLength(1);
    expect(parsed.profile?.subjects[0]?.id).toBe(entry.id);
    expect(parsed.profile?.appearanceHash).toBe(figureAppearanceHash([entry], card.tags));
    expect(calls()).toBe(0);

    // Deleting the owning character cascades and removes its figure profile row.
    expect(stores.characters.remove(characterId)).toBe(true);
    expect(stores.figureProfiles.get(characterId)).toBeNull();
  });

  it("upgrades a saved fit once, preserves identity and refits when only the appearance block changes", async () => {
    const { app, stores, calls } = setup();
    const entry = makeEntry();
    entry.anchor.ethnicity = "Japanese";
    const text =
      "29 years old. Height 169cm, 60kg. Waist 63cm, hips 94cm. Narrow hips. Legs long. Pendulous labia minora.";
    const source = { ...card, description: `<appearance>${text}</appearance>` };
    const id = stores.characters.create(source);
    const url = `/api/figure/${id}`;
    stores.castSheets.put(id, { fingerprint: fingerprintOf(source), entries: [entry] });
    const portraitFace = { coefficients: Array<number>(FIGURE_PORTRAIT_COEFFICIENTS).fill(0.07) };
    const extracted = {
      name: entry.anchor.name,
      heightCm: 172,
      weightKg: 62,
      waistCm: 70,
      intimate: { vulva: { shape: "closed" as const, minoraScale: 0.48, clitorisScale: 1.14 } },
    };
    const overrides = { height: 176, face: { jawWidth: 0.6, eyeSpacing: 0 } };
    const prior = resolveFigureSubject({
      entry,
      extracted,
      overrides,
      portraitFace,
      newSeed: () => 427,
    });
    const get = async () =>
      figureProfileResponseSchema.parse(
        await (await app.request(url, { headers: ownerHeaders() })).json(),
      );
    const analyze = async () =>
      figureProfileResponseSchema.parse(
        await (await app.request(`${url}/analyze`, postJson({}))).json(),
      );
    const { faceReference: _reference, faceVariation: _variation, ...spec } = prior.spec;
    // Test both the transition from a pre-block digest and the next sculpt-only bump.
    for (const hash of [
      figureAppearanceHashV2([entry], card.tags),
      figureAppearanceHash([entry], card.tags, text),
    ]) {
      const row = stores.figureProfiles.put(id, {
        appearanceHash: hash,
        subjects: [{ ...prior, spec, version: FIGURE_PROFILE_VERSION - 1 }],
      });
      const view = await get();
      expect(view.needsSave).toBe(true);
      expect(view.profile?.subjects[0]).toMatchObject({
        seed: 427,
        version: FIGURE_PROFILE_VERSION,
        portraitFace,
        overrides,
        extracted,
        spec: {
          height: 176,
          weight: 60,
          faceReference: { noseWidth: expect.any(Number) },
          faceVariation: { weight: 1 },
          intimate: { vulva: { shape: "curtain", minora: "prominent", clitorisScale: 1.14 } },
          girths: { waist: 63, hips: 94 },
          proportions: { hipBreadth: -1 },
        },
      });
      expect(stores.figureProfiles.get(id)?.revision).toBe(row.revision);
      const saved = await analyze();
      expect(saved.profile?.subjects).toEqual(view.profile?.subjects);
      expect(saved.profile?.revision).toBe(row.revision + 1);
      expect((await get()).needsSave).toBeUndefined();
      expect((await analyze()).profile).toEqual(saved.profile);
    }
    const changed = { ...source, description: source.description.replace("63cm", "65cm") };
    stores.characters.update(
      id,
      { description: changed.description },
      stores.characters.get(id)?.revision ?? 0,
    );
    stores.castSheets.put(id, { fingerprint: fingerprintOf(changed), entries: [entry] });
    expect((await get()).current).toBe(false);
    const refit = await analyze();
    expect(refit.profile?.subjects[0]).toMatchObject({
      seed: 427,
      portraitFace,
      overrides,
      spec: { height: 176, girths: { waist: 65, hips: 94 } },
    });
    expect(refit.profile?.subjects[0]?.extracted).toBeUndefined();
    expect(calls()).toBe(0);
  });

  it("reads a purged face once even after a local refit and keeps the saved body and locks", async () => {
    const entry = makeEntry();
    const name = entry.anchor.name;
    const face = { hooding: 1.7, noseWidth: 0.9 };
    const { app, stores, characterId, calls } = setup([
      answer({ subjects: [{ name, age: 46, heightCm: 188, face, beard: "none" }] }),
    ]);
    stores.castSheets.put(characterId, { fingerprint: fingerprintOf(card), entries: [entry] });
    const extracted = {
      name,
      age: 29,
      ageSource: fingerprintOf(card),
      heightCm: 169,
      weightKg: 61,
    };
    const overrides = { face: { noseWidth: -0.5 } };
    const prior = resolveFigureSubject({
      entry,
      extracted: { ...extracted, facePending: true },
      overrides,
      newSeed: () => 427,
    });
    stores.figureProfiles.put(characterId, {
      appearanceHash: figureAppearanceHashV2([entry], card.tags),
      subjects: [{ ...prior, version: FIGURE_PROFILE_VERSION - 1 }],
    });
    const analyze = async (model?: string) => {
      const response = await app.request(`/api/figure/${characterId}/analyze`, postJson({ model }));
      return figureProfileResponseSchema.parse(await response.json()).profile;
    };
    expect((await analyze())?.subjects[0]?.extracted?.facePending).toBe(true);
    expect(calls()).toBe(0);
    const fitted = await analyze("fake-model");
    const subject = fitted?.subjects[0];
    expect(subject?.extracted).toEqual({ ...extracted, face, beard: "none" });
    expect(subject).toMatchObject({
      seed: 427,
      overrides,
      spec: { height: prior.spec.height, age: 29, face: { hooding: 1.7, noseWidth: -0.5 } },
    });
    expect(await analyze("fake-model")).toEqual(fitted);
    expect(calls()).toBe(1);
  });

  it("reads pending v5 nipples once even after a local refit and overlays sparse answers onto saved measurements", async () => {
    const entry = makeEntry();
    const name = entry.anchor.name;
    // 1. Sparse shape-only pending reread overlays shape onto saved measurements without losing scale/width/pigment.
    {
      const { app, stores, characterId, calls } = setup([
        answer({
          subjects: [
            {
              name,
              age: 46,
              heightCm: 188,
              face: { noseWidth: 1.8 },
              intimate: { breasts: { shape: "round" }, nipples: { shape: "saucer" } },
            },
          ],
        }),
      ]);
      stores.castSheets.put(characterId, { fingerprint: fingerprintOf(card), entries: [entry] });
      const extracted = {
        name,
        age: 29,
        ageSource: fingerprintOf(card),
        heightCm: 169,
        weightKg: 61,
        face: { noseWidth: -0.4 },
        intimate: {
          breasts: { shape: "teardrop" as const },
          nipples: {
            shape: "classic" as const,
            areolaScale: 1.6,
            papillaWidth: 1.25,
            pigmentShift: -0.4,
          },
        },
      };
      const overrides = { height: 171 };
      const prior = resolveFigureSubject({
        entry,
        extracted: { ...extracted, nipplesPending: true },
        overrides,
        newSeed: () => 428,
      });
      stores.figureProfiles.put(characterId, {
        appearanceHash: figureAppearanceHashV2([entry], card.tags),
        subjects: [{ ...prior, version: FIGURE_PROFILE_VERSION - 1 }],
      });
      const analyze = async (model?: string, force?: boolean) => {
        const response = await app.request(
          `/api/figure/${characterId}/analyze`,
          postJson({ model, ...(force ? { force } : {}) }),
        );
        return figureProfileResponseSchema.parse(await response.json()).profile;
      };
      expect((await analyze())?.subjects[0]?.extracted?.nipplesPending).toBe(true);
      expect(calls()).toBe(0);
      const fitted = await analyze("fake-model");
      const subject = fitted?.subjects[0];
      expect(subject?.extracted).toEqual({
        ...extracted,
        intimate: {
          breasts: { shape: "teardrop" },
          nipples: {
            shape: "saucer",
            areolaScale: 1.6,
            papillaWidth: 1.25,
            pigmentShift: -0.4,
          },
        },
      });
      expect(subject).toMatchObject({
        seed: 428,
        overrides,
        spec: {
          height: 171,
          age: 29,
          face: { noseWidth: -0.4 },
          intimate: {
            breasts: { shape: "teardrop" },
            nipples: { shape: "saucer", areolaScale: 1.6, papillaWidth: 1.25, pigmentShift: -0.4 },
          },
        },
      });
      expect(await analyze("fake-model")).toEqual(fitted);
      expect(calls()).toBe(1);
    }

    // 2. Pending reread that omits nipples keeps saved measurements intact, while explicit force refresh replaces them.
    {
      const { app, stores, characterId, calls } = setup([
        answer({ subjects: [{ name, age: 29, heightCm: 169 }] }),
        answer({
          subjects: [
            {
              name,
              age: 29,
              heightCm: 169,
              intimate: { nipples: { shape: "petite", areolaScale: 0.7 } },
            },
          ],
        }),
      ]);
      stores.castSheets.put(characterId, { fingerprint: fingerprintOf(card), entries: [entry] });
      const savedExtracted = {
        name,
        age: 29,
        ageSource: fingerprintOf(card),
        heightCm: 169,
        intimate: { nipples: { shape: "classic" as const, areolaScale: 1.6, papillaWidth: 1.25 } },
      };
      const prior = resolveFigureSubject({
        entry,
        extracted: { ...savedExtracted, nipplesPending: true },
        newSeed: () => 429,
      });
      stores.figureProfiles.put(characterId, {
        appearanceHash: figureAppearanceHashV2([entry], card.tags),
        subjects: [{ ...prior, version: FIGURE_PROFILE_VERSION - 1 }],
      });
      const analyze = async (model?: string, force?: boolean) => {
        const response = await app.request(
          `/api/figure/${characterId}/analyze`,
          postJson({ model, ...(force ? { force } : {}) }),
        );
        return figureProfileResponseSchema.parse(await response.json()).profile;
      };
      const kept = await analyze("fake-model");
      expect(kept?.subjects[0]?.extracted).toEqual(savedExtracted);
      expect(await analyze("fake-model")).toEqual(kept);
      expect(calls()).toBe(1);
      const refreshed = await analyze("fake-model", true);
      expect(refreshed?.subjects[0]?.extracted?.intimate?.nipples).toEqual({
        shape: "petite",
        areolaScale: 0.7,
      });
      expect(calls()).toBe(2);
    }

    // 3. Pending reread with inversion-only answer drops conflicting inherited shape (both 0 and >0.05).
    for (const [savedShape, freshInv, expectInverted] of [
      ["inverted", 0, false],
      ["classic", 0.95, true],
    ] as const) {
      const { app, stores, characterId, calls } = setup([
        answer({
          subjects: [
            { name, age: 29, heightCm: 169, intimate: { nipples: { inversion: freshInv } } },
          ],
        }),
      ]);
      stores.castSheets.put(characterId, { fingerprint: fingerprintOf(card), entries: [entry] });
      const savedExtracted = {
        name,
        age: 29,
        ageSource: fingerprintOf(card),
        heightCm: 169,
        intimate: {
          nipples: {
            shape: savedShape,
            areolaScale: 1.45,
            ...(savedShape === "inverted" ? { inversion: 0.8 } : {}),
          },
        },
      };
      const prior = resolveFigureSubject({
        entry,
        extracted: { ...savedExtracted, nipplesPending: true },
        newSeed: () => 1,
      });
      stores.figureProfiles.put(characterId, {
        appearanceHash: figureAppearanceHashV2([entry], card.tags),
        subjects: [{ ...prior, version: FIGURE_PROFILE_VERSION - 1 }],
      });
      const response = await app.request(
        `/api/figure/${characterId}/analyze`,
        postJson({ model: "fake-model" }),
      );
      const subject = figureProfileResponseSchema.parse(await response.json()).profile?.subjects[0];
      expect(calls()).toBe(1);
      expect(subject?.spec.intimate.nipples.areolaScale).toBe(1.45);
      if (expectInverted) {
        expect(subject?.spec.intimate.nipples.shape).toBe("inverted");
        expect(subject?.spec.intimate.nipples.inversion).toBeCloseTo(0.95, 5);
      } else {
        expect(subject?.spec.intimate.nipples.shape).not.toBe("inverted");
        expect(subject?.spec.intimate.nipples.inversion).toBe(0);
      }
    }
  });

  it("gives identical namesakes on separate cards distinct stable detail without moving measurements", async () => {
    const { app, stores, characterId } = setup();
    const entry = makeEntry();
    const analyzeLocal = async (id: string) => {
      stores.castSheets.put(id, { fingerprint: fingerprintOf(card), entries: [entry] });
      const result = await app.request(`/api/figure/${id}/analyze`, postJson({}));
      const subject = figureProfileResponseSchema.parse(await result.json()).profile?.subjects[0];
      if (!subject) throw new Error("Missing local profile");
      return subject;
    };
    const first = await analyzeLocal(characterId);
    const second = await analyzeLocal(stores.characters.create(card));
    expect(first.seed).not.toEqual(second.seed);
    expect(first.spec.intimate.butt).not.toEqual(second.spec.intimate.butt);
    expect(second.spec).toMatchObject({ height: first.spec.height, weight: first.spec.weight });
    expect(await analyzeLocal(characterId)).toEqual(first);
  });

  it("keeps individual edits and faces on the right people when a cast becomes incomplete", async () => {
    const { app, stores, characterId, calls } = setup();
    const entry = makeEntry();
    const url = `/api/figure/${characterId}`;
    const fingerprint = fingerprintOf(card);
    const other = { ...makeEntry(), anchor: sparseAdultAnchor("Teodor Varga", "male") };
    const portraitFace = { coefficients: Array<number>(FIGURE_PORTRAIT_COEFFICIENTS).fill(0.1) };
    // Saving a first edit must not fit the person whose age is unknown.
    const hidden = { ...entry, known: {} };
    stores.castSheets.put(characterId, { fingerprint, entries: [hidden, other] });
    const partial = await app.request(
      `${url}/subjects/${other.id}`,
      patchJson({ revision: 0, patch: { height: 184 }, portraitFace }),
    );
    expect(partial.status).toBe(200);
    const initial = stores.figureProfiles.get(characterId);
    expect(initial?.subjects).toMatchObject([
      { id: other.id, overrides: { height: 184 }, portraitFace },
    ]);

    // When the cast fills in, both people can be measured. A new ID
    // must not lose the saved person's edits or pass them to a neighbour.
    other.id = crypto.randomUUID();
    stores.castSheets.put(characterId, { fingerprint, entries: [entry, other] });
    const after = await app.request(url, { headers: ownerHeaders() });
    const recovered = figureProfileResponseSchema.parse(await after.json());
    expect(recovered.profile?.subjects).toMatchObject([{ id: other.id, portraitFace }]);
    const first = await app.request(`${url}/analyze`, postJson({}));
    expect(first.status).toBe(200);
    const saved = stores.figureProfiles.get(characterId);
    if (!saved) throw new Error("Missing stored profile");
    expect(saved.subjects).toMatchObject([{ id: entry.id }, { id: other.id, portraitFace }]);
    expect(saved.subjects[0]?.overrides).toBeUndefined();
    const changed = (age: string) => ({ ...entry, anchor: { ...entry.anchor, age } });
    const conflicting = changed("19");
    conflicting.anchor.build = "petite, looks about 14";
    for (const entries of [
      [changed("16, looks 25")],
      [changed("")],
      [conflicting],
      [{ ...entry, known: {} }],
      [{ ...entry, known: { age: "15" } }],
      [],
    ]) {
      stores.castSheets.put(characterId, { fingerprint, entries });
      const read = await app.request(url, { headers: ownerHeaders() });
      expect(await read.json()).toEqual({ profile: null, current: false, appearanceHash: null });
      const analyze = await app.request(`${url}/analyze`, postJson({ model: "fake-model" }));
      expect(analyze.status).toBe(409);
      const edit = await app.request(
        `${url}/subjects/${entry.id}`,
        patchJson({ revision: saved.revision, patch: { age: 24 } }),
      );
      expect(edit.status).toBe(409);
    }
    expect(calls()).toBe(0);
    expect(stores.figureProfiles.get(characterId)).toEqual(saved);

    // Same physical anchors with fresh IDs. The first entry no longer has
    // an age by sight. Its neighbour keeps his own height, face and seed.
    const shown = { ...other, id: crypto.randomUUID() };
    stores.castSheets.put(characterId, { fingerprint, entries: [hidden, shown] });
    const read = await app.request(url, { headers: ownerHeaders() });
    const visible = figureProfileResponseSchema.parse(await read.json());
    expect(visible.profile?.subjects).toMatchObject([
      { id: shown.id, seed: saved.subjects[1]?.seed, overrides: { height: 184 }, portraitFace },
    ]);
    const analyze = await app.request(`${url}/analyze`, postJson({ model: "fake-model" }));
    expect(analyze.status).toBe(409);
    expect(calls()).toBe(0);
    const edit = (id: string) =>
      app.request(
        `${url}/subjects/${id}`,
        patchJson({ revision: saved.revision, patch: { height: 185 } }),
      );
    expect((await edit(hidden.id)).status).toBe(409);
    const updated = figureProfileResponseSchema.parse(await (await edit(shown.id)).json());
    expect(updated.profile?.subjects).toMatchObject([
      { id: shown.id, seed: saved.subjects[1]?.seed, overrides: { height: 185 }, portraitFace },
    ]);
    expect(stores.figureProfiles.get(characterId)?.subjects[0]).toEqual(saved.subjects[0]);

    // Saving a neighbour cannot certify an older, now-incompatible fit.
    const changedHeight = { ...hidden, anchor: { ...hidden.anchor, height: "164cm" } };
    stores.castSheets.put(characterId, { fingerprint, entries: [changedHeight, shown] });
    const next = await app.request(
      `${url}/subjects/${shown.id}`,
      patchJson({ revision: updated.profile?.revision, patch: { height: 186 } }),
    );
    expect(next.status).toBe(200);
    expect(stores.figureProfiles.get(characterId)?.subjects[0]).toEqual(saved.subjects[0]);
    stores.castSheets.put(characterId, {
      fingerprint,
      entries: [{ ...entry, anchor: changedHeight.anchor }, shown],
    });
    const fresh = await app.request(`${url}/analyze`, postJson({}));
    expect(figureProfileResponseSchema.parse(await fresh.json()).profile?.subjects).toMatchObject([
      { id: entry.id, spec: { height: 164 } },
      { id: shown.id, spec: { height: 186 }, portraitFace },
    ]);
  });

  it("measures a repeated age and an older fitted year once, without refitting the rest", async () => {
    const withoutAge = answer({ subjects: [{ name: "Elin Varga", heightCm: 169 }] });
    const { app, stores, characterId, calls } = setup([
      // Only one correction is available. The first finds the missing
      // subject but still gives no age. On retry it supplies the age.
      answer({ subjects: [{ name: "Unlisted", age: 6 }] }),
      withoutAge,
      withoutAge,
      answer({ subjects: [...EXTRACT_ANSWER.subjects, { name: "Unlisted", age: 6 }] }),
    ]);
    const entry = makeEntry();
    const fingerprint = fingerprintOf(card);
    const url = `/api/figure/${characterId}`;
    const get = async () =>
      figureProfileResponseSchema.parse(
        await (await app.request(url, { headers: ownerHeaders() })).json(),
      );
    const analyze = () => app.request(`${url}/analyze`, postJson({ model: "fake-model" }));
    const copied = { ...entry, met: true, known: { age: entry.anchor.age } };
    stores.castSheets.put(characterId, { fingerprint, entries: [copied] });
    expect(await get()).toMatchObject({ profile: null, pendingAgeIds: [entry.id] });
    expect((await app.request(`${url}/analyze`, postJson({}))).status).toBe(409);
    // A prior measurement used a range starting at 18. Even a new,
    // distinct cast estimate cannot validate that saved measurement.
    const old = resolveFigureSubject({
      entry,
      extracted: { name: entry.anchor.name, age: 18, heightCm: 181 },
      overrides: { weight: 67 },
      portraitFace: { coefficients: Array<number>(FIGURE_PORTRAIT_COEFFICIENTS).fill(0.1) },
    });
    const stored = stores.figureProfiles.put(characterId, {
      appearanceHash: figureAppearanceHashV1([entry], card.tags),
      subjects: [old],
    });
    stores.castSheets.put(characterId, { fingerprint, entries: [entry] });
    expect(await get()).toMatchObject({ profile: { subjects: [] }, pendingAgeIds: [entry.id] });
    expect(
      (
        await app.request(
          `${url}/subjects/${entry.id}`,
          patchJson({ revision: stored.revision, patch: { age: 35 } }),
        )
      ).status,
    ).toBe(409);
    expect(await (await analyze()).json()).toMatchObject({ error: "figure_failed" });
    expect(calls()).toBe(2);
    expect(stores.figureProfiles.get(characterId)).toEqual(stored);
    const read = figureProfileResponseSchema.parse(await (await analyze()).json());
    expect(read.pendingAgeIds).toBeUndefined();
    expect(read.profile?.subjects[0]).toMatchObject({
      extracted: { age: 29, ageSource: fingerprint, heightCm: 181 },
      seed: old.seed,
      portraitFace: old.portraitFace,
      overrides: old.overrides,
      spec: { height: 181, age: 29 },
    });
    stores.castSheets.put(characterId, { fingerprint, entries: [copied] });
    expect((await get()).profile?.subjects).toHaveLength(1);
    expect((await analyze()).status).toBe(200);
    expect(calls()).toBe(4);
  });

  it("keeps an incompatible reading out of the Studio across sessions without losing edits", async () => {
    const entry = makeEntry();
    const { app, stores, characterId, calls } = setup([
      answer({ subjects: [{ name: entry.anchor.name, age: 14 }] }),
    ]);
    const sheet = stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [entry],
    });
    const url = `/api/figure/${characterId}`;
    const initial = await app.request(
      `${url}/subjects/${entry.id}`,
      patchJson({ revision: 0, patch: { height: 174 } }),
    );
    expect(initial.status).toBe(200);
    const saved = stores.figureProfiles.get(characterId);
    const response = await app.request(
      `${url}/analyze`,
      postJson({ model: "fake-model", force: true }),
    );
    expect(await response.json()).toMatchObject({ error: "figure_age_conflict" });
    // Another app and user instance share only the stored rows.
    const reopened = testApp({ instances: sharedStores(stores) }).app;
    const withheld = await reopened.request(url, { headers: ownerHeaders() });
    expect(await withheld.json()).toMatchObject({
      profile: null,
      ageConflictRevision: sheet.revision,
    });
    const refresh = await reopened.request(`${url}/analyze`, postJson({ force: true }));
    expect(refresh.status).toBe(409);
    const revision = stores.figureProfiles.get(characterId)?.revision;
    const edit = await reopened.request(
      `${url}/subjects/${entry.id}`,
      patchJson({ revision, patch: { age: 25 } }),
    );
    expect(edit.status).toBe(409);
    expect(await edit.json()).toMatchObject({ error: "conflict", revision });
    expect(calls()).toBe(1);
    expect(stores.figureProfiles.get(characterId)?.subjects).toEqual(saved?.subjects);
    stores.castSheets.put(characterId, { fingerprint: fingerprintOf(card), entries: [entry] });
    const reread = await reopened.request(`${url}/analyze`, postJson({}));
    expect(reread.status).toBe(200);
    const rebound = figureProfileResponseSchema.parse(await reread.json());
    expect(rebound.profile?.subjects[0]?.overrides).toEqual({ height: 174 });
    expect(rebound.profile?.subjects[0]?.seed).toBe(saved?.subjects[0]?.seed);
  });

  it("extracts once via LLM, serves subsequent calls at 0 tokens, deduplicates in-flight jobs, and never logs card or upstream prose", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { app, lines, stores, characterId, calls } = setup(
      [answer({ ...EXTRACT_ANSWER, extra: BODY_CANARY })],
      () => gate,
    );
    const entry = makeEntry();
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [entry],
    });

    // Two concurrent analyze requests coalesce into one upstream call.
    const reqA = app.request(
      `/api/figure/${characterId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    const reqB = app.request(
      `/api/figure/${characterId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    release?.();
    const [resA, resB] = await Promise.all([reqA, reqB]);
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    const bodyA = figureProfileResponseSchema.parse(await resA.json());
    const bodyB = figureProfileResponseSchema.parse(await resB.json());
    expect(calls()).toBe(1);
    expect(bodyA.current).toBe(true);
    expect(bodyA.profile?.subjects[0]?.spec.proportions.shoulders).toBe(1.1);
    expect(bodyA.profile?.subjects[0]?.spec.skin.undertone).toBe(0.55);
    expect(bodyB.profile?.subjects[0]?.seed).toBe(bodyA.profile?.subjects[0]?.seed);

    // Second visit with same appearance hash hits the encrypted store at 0 tokens.
    const cached = await app.request(
      `/api/figure/${characterId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    expect(cached.status).toBe(200);
    expect(calls()).toBe(1);

    for (const line of lines) {
      expect(line).not.toContain(CANON_CANARY);
      expect(line).not.toContain(BODY_CANARY);
    }
  });

  it("supports user overrides with optimistic concurrency, preserves locks across forced refresh, and resets cleanly", async () => {
    const { app, stores, characterId, calls } = setup([
      answer(EXTRACT_ANSWER),
      answer(EXTRACT_ANSWER),
    ]);
    const entry = makeEntry();
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [entry],
    });

    const analyzed = figureProfileResponseSchema.parse(
      await (
        await app.request(`/api/figure/${characterId}/analyze`, postJson({ model: "fake-model" }))
      ).json(),
    );
    const initialProfile = analyzed.profile;
    expect(initialProfile).not.toBeNull();
    const initialRev = initialProfile?.revision ?? -1;
    const initialSeed = initialProfile?.subjects[0]?.seed;

    // Patch height and shoulders at matching revision.
    const patchedRes = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: initialRev, patch: { height: 178, proportions: { shoulders: -0.4 } } }),
    );
    expect(patchedRes.status).toBe(200);
    const patched = figureProfileResponseSchema.parse(await patchedRes.json());
    expect(patched.profile?.revision).toBe(initialRev + 1);
    expect(patched.profile?.subjects[0]?.spec.height).toBe(178);
    expect(patched.profile?.subjects[0]?.spec.proportions.shoulders).toBe(-0.4);
    expect(patched.profile?.subjects[0]?.seed).toBe(initialSeed);

    // Stale revision returns HTTP 409 conflict with the current revision.
    const staleRes = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: initialRev, patch: { height: 160 } }),
    );
    expect(staleRes.status).toBe(409);
    expect(await staleRes.json()).toEqual({ error: "conflict", revision: initialRev + 1 });

    // Forced LLM refresh keeps both the stable seed and the user-locked height/shoulders.
    const refreshed = figureProfileResponseSchema.parse(
      await (
        await app.request(
          `/api/figure/${characterId}/analyze`,
          postJson({ model: "fake-model", force: true }),
        )
      ).json(),
    );
    expect(calls()).toBe(2);
    expect(refreshed.profile?.subjects[0]?.seed).toBe(initialSeed);
    expect(refreshed.profile?.subjects[0]?.spec.height).toBe(178);
    expect(refreshed.profile?.subjects[0]?.spec.proportions.shoulders).toBe(-0.4);

    // Resetting overrides reverts to the LLM-extracted baseline at 0 additional tokens.
    const resetRes = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: refreshed.profile?.revision ?? -1, patch: {}, reset: true }),
    );
    expect(resetRes.status).toBe(200);
    const reset = figureProfileResponseSchema.parse(await resetRes.json());
    expect(calls()).toBe(2);
    expect(reset.profile?.subjects[0]?.seed).toBe(initialSeed);
    expect(reset.profile?.subjects[0]?.spec.height).toBe(172);
    expect(reset.profile?.subjects[0]?.spec.proportions.shoulders).toBe(1.1);
    expect(reset.profile?.subjects[0]?.overrides).toBeUndefined();
  });

  it("bootstraps a local profile on first PATCH at revision 0 before any analyze call", async () => {
    const { app, stores, characterId, calls } = setup();
    const entry = makeEntry();
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [entry],
    });
    const badRev = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: 2, patch: { age: 35 } }),
    );
    expect(badRev.status).toBe(409);
    expect(await badRev.json()).toEqual({ error: "conflict", revision: 0 });

    const createdRes = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: 0, patch: { age: 35 } }),
    );
    expect(createdRes.status).toBe(200);
    const created = figureProfileResponseSchema.parse(await createdRes.json());
    expect(created.current).toBe(true);
    expect(created.profile?.revision).toBe(1);
    expect(created.profile?.subjects[0]?.spec.age).toBe(35);
    expect(calls()).toBe(0);

    // A second conflicting edit at revision 0 conflicts (revision 0 is strictly for absence).
    const conflictingFirst = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: 0, patch: { age: 42 } }),
    );
    expect(conflictingFirst.status).toBe(409);
    expect(await conflictingFirst.json()).toEqual({ error: "conflict", revision: 1 });

    // An identical retry at revision 0 succeeds as an idempotent no-op.
    const identicalRetry = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: 0, patch: { age: 35 } }),
    );
    expect(identicalRetry.status).toBe(200);
    expect(figureProfileResponseSchema.parse(await identicalRetry.json()).profile?.revision).toBe(
      1,
    );
  });

  it("layers a first revision-0 edit cleanly onto an unedited background-analysis baseline", async () => {
    const { app, stores, characterId } = setup([answer(EXTRACT_ANSWER)]);
    const entry = makeEntry();
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [entry],
    });
    // Background extraction lands first at revision 1 with no user overrides.
    const analyzed = figureProfileResponseSchema.parse(
      await (
        await app.request(`/api/figure/${characterId}/analyze`, postJson({ model: "fake-model" }))
      ).json(),
    );
    expect(analyzed.profile?.revision).toBe(1);
    expect(analyzed.profile?.subjects[0]?.extracted?.proportions?.shoulders).toBe(1.1);

    // A first user PATCH sent before seeing the background completion (revision 0) layers onto it.
    const layeredRes = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: 0, patch: { height: 175 } }),
    );
    expect(layeredRes.status).toBe(200);
    const layered = figureProfileResponseSchema.parse(await layeredRes.json());
    expect(layered.profile?.revision).toBe(2);
    expect(layered.profile?.subjects[0]?.spec.height).toBe(175);
    expect(layered.profile?.subjects[0]?.extracted?.proportions?.shoulders).toBe(1.1);

    // A second stale revision-0 edit now conflicts with the saved user edit.
    const secondStale = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: 0, patch: { height: 180 } }),
    );
    expect(secondStale.status).toBe(409);
    expect(await secondStale.json()).toEqual({ error: "conflict", revision: 2 });
  });

  it("rebinds cached subjects across cast rereads with fresh UUIDs and preserves untouched group seeds", async () => {
    const { app, stores, characterId, calls } = setup([answer(EXTRACT_ANSWER)]);
    const elin1 = makeEntry();
    const teodor1: CastSheetEntry = {
      id: crypto.randomUUID(),
      role: "principal",
      anchor: { ...sparseAdultAnchor("Teodor Varga", "male"), height: "185cm", weight: "88kg" },
      known: { age: "early thirties" },
      aka: [],
    };
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [elin1, teodor1],
    });
    // First local PATCH on Elin keeps Teodor's deterministic local seed intact.
    const firstEdit = figureProfileResponseSchema.parse(
      await (
        await app.request(
          `/api/figure/${characterId}/subjects/${elin1.id}`,
          patchJson({ revision: 0, patch: { height: 176 } }),
        )
      ).json(),
    );
    expect(firstEdit.profile?.subjects[1]?.seed).toBe(
      figureSubjectSeed(characterId, teodor1.anchor.name),
    );

    // Cast reread assigns brand-new UUIDs and renames Elin -> Elena while appearance stays identical.
    const elin2: CastSheetEntry = {
      ...elin1,
      id: crypto.randomUUID(),
      anchor: { ...elin1.anchor, name: "Elena Varga" },
    };
    const teodor2: CastSheetEntry = { ...teodor1, id: crypto.randomUUID() };
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [elin2, teodor2],
    });

    const got = figureProfileResponseSchema.parse(
      await (await app.request(`/api/figure/${characterId}`, { headers: ownerHeaders() })).json(),
    );
    expect(got.current).toBe(true);
    expect(got.profile?.subjects[0]?.id).toBe(elin2.id);
    expect(got.profile?.subjects[0]?.spec.height).toBe(176);

    // PATCH with the new UUID succeeds and preserves prior locks without an LLM call.
    const patched = await app.request(
      `/api/figure/${characterId}/subjects/${elin2.id}`,
      patchJson({ revision: got.profile?.revision ?? -1, patch: { age: 31 } }),
    );
    expect(patched.status).toBe(200);
    const parsedPatch = figureProfileResponseSchema.parse(await patched.json());
    expect(parsedPatch.profile?.subjects[0]?.spec.height).toBe(176);
    expect(parsedPatch.profile?.subjects[0]?.spec.age).toBe(31);
    expect(calls()).toBe(0);
  });

  it("discards stale extraction jobs and refuses incomplete or duplicate-name answers without overwriting valid rows", async () => {
    let releaseStale: (() => void) | undefined;
    let enteredStale: (() => void) | undefined;
    const staleGate = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    const staleEntered = new Promise<void>((resolve) => {
      enteredStale = resolve;
    });
    const { app, stores, characterId } = setup([answer(EXTRACT_ANSWER)], () => {
      enteredStale?.();
      return staleGate;
    });
    const entryA = makeEntry();
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [entryA],
    });

    // Start extraction on entryA, wait until upstream call has actually entered, then change card + sheet without creating a newer row.
    const staleReq = app.request(
      `/api/figure/${characterId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    await staleEntered;

    const updatedCard: CharacterCard = {
      ...card,
      description: "Elin has short silver hair now.",
    };
    const storedChar = stores.characters.get(characterId);
    stores.characters.update(
      characterId,
      { description: updatedCard.description },
      storedChar?.revision ?? 0,
    );
    const entryB: CastSheetEntry = {
      ...entryA,
      id: crypto.randomUUID(),
      anchor: { ...entryA.anchor, hair: "short silver hair" },
    };
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(updatedCard),
      entries: [entryB],
    });

    releaseStale?.();
    const staleRes = await staleReq;
    expect(staleRes.status).toBe(200);
    // Consume the full streamed JSON body so the server extraction job has completely settled before checking SQLite.
    const staleBody = figureProfileResponseSchema.parse(await staleRes.json());
    expect(staleBody.profile).toBeNull();
    expect(stores.figureProfiles.get(characterId)).toBeNull();

    // Surplus conflicting duplicate answer [A, A, B] on a 2-person sheet fails after correction retry without overwriting an existing valid row.
    const dupAnswer = figureExtractAnswerSchema.parse({
      subjects: [
        { name: "Elin Varga", heightCm: 145 },
        { name: "Elin Varga", heightCm: 190 },
        { name: "Teodor Varga", heightCm: 185 },
      ],
    });
    const twoEntrySetup = setup([answer(dupAnswer), answer(dupAnswer)]);
    const e1 = makeEntry();
    const e2: CastSheetEntry = {
      id: crypto.randomUUID(),
      role: "principal",
      anchor: { ...sparseAdultAnchor("Teodor Varga", "male"), height: "185cm" },
      known: { age: "early thirties" },
      aka: [],
    };
    twoEntrySetup.stores.castSheets.put(twoEntrySetup.characterId, {
      fingerprint: fingerprintOf(card),
      entries: [e1, e2],
    });
    const baseline = await twoEntrySetup.app.request(
      `/api/figure/${twoEntrySetup.characterId}/analyze`,
      postJson({}),
    );
    expect(baseline.status).toBe(200);
    const beforeRow = twoEntrySetup.stores.figureProfiles.get(twoEntrySetup.characterId);
    const partialRes = await twoEntrySetup.app.request(
      `/api/figure/${twoEntrySetup.characterId}/analyze`,
      postJson({ model: "fake-model", force: true }),
    );
    expect(partialRes.status).toBe(200);
    expect(await partialRes.json()).toMatchObject({ error: "figure_failed" });
    expect(twoEntrySetup.stores.figureProfiles.get(twoEntrySetup.characterId)).toEqual(beforeRow);
  });

  it("remaps in-flight extractions when a same-hash cast reread reorders identical sparse anchors", async () => {
    let releaseReorder: (() => void) | undefined;
    let enteredReorder: (() => void) | undefined;
    const reorderGate = new Promise<void>((resolve) => {
      releaseReorder = resolve;
    });
    const reorderEntered = new Promise<void>((resolve) => {
      enteredReorder = resolve;
    });
    const pairAnswer = figureExtractAnswerSchema.parse({
      subjects: [
        { name: "Aline", heightCm: 160 },
        { name: "Beren", heightCm: 184 },
      ],
    });
    const { app, stores, characterId } = setup([answer(pairAnswer)], () => {
      enteredReorder?.();
      return reorderGate;
    });
    const a1: CastSheetEntry = sparseEntry("Aline");
    const b1: CastSheetEntry = sparseEntry("Beren");
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [a1, b1],
    });

    const req = app.request(
      `/api/figure/${characterId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    await reorderEntered;

    // Force a cast reread returning [Beren, Aline] with fresh IDs and identical sparse anchors (same hash).
    const b2: CastSheetEntry = sparseEntry("Beren");
    const a2: CastSheetEntry = sparseEntry("Aline");
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [b2, a2],
    });

    releaseReorder?.();
    const res = await req;
    expect(res.status).toBe(200);
    const body = figureProfileResponseSchema.parse(await res.json());
    expect(body.current).toBe(true);
    expect(body.profile?.subjects.map((s) => [s.name, s.spec.height])).toEqual([
      ["Beren", 184],
      ["Aline", 160],
    ]);

    // Overlapping same-hash jobs after a reorder: if the newer job commits first, the older job does not overwrite it.
    let releaseFirst: (() => void) | undefined;
    let enteredFirst: (() => void) | undefined;
    let callCount = 0;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstEntered = new Promise<void>((resolve) => {
      enteredFirst = resolve;
    });
    const olderAnswer = figureExtractAnswerSchema.parse({
      subjects: [
        { name: "Aline", heightCm: 155 },
        { name: "Beren", heightCm: 170 },
      ],
    });
    const newerAnswer = figureExtractAnswerSchema.parse({
      subjects: [
        { name: "Beren", heightCm: 188 },
        { name: "Aline", heightCm: 164 },
      ],
    });
    // Call #1 pauses in `before` prior to hitting fakeUpstream, so call #2 consumes turn 0 (newerAnswer)
    // and commits first, then call #1 unblocks, consumes turn 1 (olderAnswer), and must not overwrite.
    const overlapSetup = setup([answer(newerAnswer), answer(olderAnswer)], async () => {
      callCount += 1;
      if (callCount === 1) {
        enteredFirst?.();
        await firstGate;
      }
    });
    overlapSetup.stores.castSheets.put(overlapSetup.characterId, {
      fingerprint: fingerprintOf(card),
      entries: [sparseEntry("Aline"), sparseEntry("Beren")],
    });
    const oldReq = overlapSetup.app.request(
      `/api/figure/${overlapSetup.characterId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    await firstEntered;

    // Reread reorders to [Beren, Aline] with fresh IDs; second job starts and commits first.
    overlapSetup.stores.castSheets.put(overlapSetup.characterId, {
      fingerprint: fingerprintOf(card),
      entries: [sparseEntry("Beren"), sparseEntry("Aline")],
    });
    const newRes = await overlapSetup.app.request(
      `/api/figure/${overlapSetup.characterId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    expect(newRes.status).toBe(200);
    const newBody = figureProfileResponseSchema.parse(await newRes.json());
    expect(newBody.profile?.subjects.map((s) => [s.name, s.spec.height])).toEqual([
      ["Beren", 188],
      ["Aline", 164],
    ]);

    // Now release the older overlapping job: it must NOT overwrite the newer committed row.
    releaseFirst?.();
    const oldRes = await oldReq;
    expect(oldRes.status).toBe(200);
    await oldRes.json();
    const finalSaved = overlapSetup.stores.figureProfiles.get(overlapSetup.characterId);
    expect(finalSaved?.revision).toBe(newBody.profile?.revision);
    expect(finalSaved?.subjects.map((s) => [s.name, s.spec.height])).toEqual([
      ["Beren", 188],
      ["Aline", 164],
    ]);

    // Delayed catalog lookup on the first request must not get a higher sequence than a newer request
    // that commits after an independent /api/models load populates the catalog cache.
    let releaseCatalog: (() => void) | undefined;
    let enteredCatalog: (() => void) | undefined;
    let modelsHits = 0;
    const catalogGate = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    const catalogEntered = new Promise<void>((resolve) => {
      enteredCatalog = resolve;
    });
    const catUpstream = fakeUpstream({ turns: [answer(newerAnswer), answer(olderAnswer)] });
    let catCompletions = 0;
    const catApp = testApp({
      fetch: async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes("/models")) {
          modelsHits += 1;
          if (modelsHits === 1) {
            enteredCatalog?.();
            await catalogGate;
          }
        }
        if (url.endsWith("/chat/completions")) catCompletions += 1;
        return catUpstream.fetch(input, init);
      },
    });
    const catStores = catApp.instances.instance(TEST_USER).stores;
    const catCharId = catStores.characters.create(card);
    catStores.castSheets.put(catCharId, {
      fingerprint: fingerprintOf(card),
      entries: [sparseEntry("Aline"), sparseEntry("Beren")],
    });
    const slowCatalogReq = catApp.app.request(
      `/api/figure/${catCharId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    await catalogEntered;

    // Independent GET /api/models warms the catalog cache, then a reordered analysis commits first.
    expect((await catApp.app.request("/api/models", { headers: ownerHeaders() })).status).toBe(200);
    catStores.castSheets.put(catCharId, {
      fingerprint: fingerprintOf(card),
      entries: [sparseEntry("Beren"), sparseEntry("Aline")],
    });
    const fastSecondRes = await catApp.app.request(
      `/api/figure/${catCharId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    expect(fastSecondRes.status).toBe(200);
    const fastSecondBody = figureProfileResponseSchema.parse(await fastSecondRes.json());
    expect(fastSecondBody.profile?.subjects.map((s) => [s.name, s.spec.height])).toEqual([
      ["Beren", 188],
      ["Aline", 164],
    ]);

    releaseCatalog?.();
    const slowCatalogRes = await slowCatalogReq;
    expect(slowCatalogRes.status).toBe(200);
    const slowCatalogBody = figureProfileResponseSchema.parse(await slowCatalogRes.json());
    expect(slowCatalogBody.accounting).toEqual({ calls: [], truncated: false });
    expect(catCompletions).toBe(1);
    expect(
      catStores.figureProfiles.get(catCharId)?.subjects.map((s) => [s.name, s.spec.height]),
    ).toEqual([
      ["Beren", 188],
      ["Aline", 164],
    ]);

    // A forced local refresh (no model) supersedes an earlier detached model extraction in flight
    // AND evicts it from coalescing so a subsequent model refresh runs a fresh extraction instead of joining it.
    let releaseLocalRace: (() => void) | undefined;
    let enteredLocalRace: (() => void) | undefined;
    let localRaceCalls = 0;
    const localRaceGate = new Promise<void>((resolve) => {
      releaseLocalRace = resolve;
    });
    const localRaceEntered = new Promise<void>((resolve) => {
      enteredLocalRace = resolve;
    });
    const freshAfterLocal = figureExtractAnswerSchema.parse({
      subjects: [{ name: "Sera", heightCm: 174 }],
    });
    // `before` runs prior to fakeUpstream popping a turn, so thirdModelRes consumes turns[0] first.
    const localRaceSetup = setup([answer(freshAfterLocal), answer(EXTRACT_ANSWER)], () => {
      localRaceCalls += 1;
      if (localRaceCalls === 1) {
        enteredLocalRace?.();
        return localRaceGate;
      }
      return Promise.resolve();
    });
    const localRaceEntry = makeEntry();
    localRaceSetup.stores.castSheets.put(localRaceSetup.characterId, {
      fingerprint: fingerprintOf(card),
      entries: [localRaceEntry],
    });
    const modelReq = localRaceSetup.app.request(
      `/api/figure/${localRaceSetup.characterId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    await localRaceEntered;
    const forcedLocalRes = await localRaceSetup.app.request(
      `/api/figure/${localRaceSetup.characterId}/analyze`,
      postJson({ force: true }),
    );
    expect(forcedLocalRes.status).toBe(200);
    const forcedLocal = figureProfileResponseSchema.parse(await forcedLocalRes.json());
    expect(forcedLocal.profile?.subjects[0]?.extracted).toBeUndefined();

    // Request a fresh model refresh BEFORE releasing the superseded 1st completion: it must run fresh and save 174.
    const thirdModelRes = await localRaceSetup.app.request(
      `/api/figure/${localRaceSetup.characterId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    expect(thirdModelRes.status).toBe(200);
    const thirdModel = figureProfileResponseSchema.parse(await thirdModelRes.json());
    expect(thirdModel.profile?.subjects[0]?.extracted?.heightCm).toBe(174);
    expect(thirdModel.profile?.subjects[0]?.spec.height).toBe(174);

    releaseLocalRace?.();
    const modelRes = await modelReq;
    expect(modelRes.status).toBe(200);
    await modelRes.json();
    expect(localRaceCalls).toBe(2);
    expect(
      localRaceSetup.stores.figureProfiles.get(localRaceSetup.characterId)?.subjects[0]?.spec
        .height,
    ).toBe(174);
  });

  it("refuses overlength 9-subject duplicate answers and returns figure_failed on ambiguous mid-flight renames", async () => {
    // 1. Raw 9-subject upstream response (8 cast members + conflicting 9th duplicate of Person 1) fails without overwriting.
    const eightEntries: CastSheetEntry[] = Array.from({ length: 8 }, (_, i) => ({
      id: crypto.randomUUID(),
      role: "principal" as const,
      anchor: { ...sparseAdultAnchor(`Person ${i + 1}`, "female"), height: `${162 + i}cm` },
      known: { age: "early thirties" },
      aka: [],
    }));
    const rawNine = {
      subjects: [
        ...eightEntries.map((e) => ({ name: e.anchor.name, heightCm: 170 })),
        { name: "Person 1", heightCm: 195 },
      ],
    };
    const nineSetup = setup([answer(rawNine), answer(rawNine)]);
    nineSetup.stores.castSheets.put(nineSetup.characterId, {
      fingerprint: fingerprintOf(card),
      entries: eightEntries,
    });
    const baseRes = await nineSetup.app.request(
      `/api/figure/${nineSetup.characterId}/analyze`,
      postJson({}),
    );
    expect(baseRes.status).toBe(200);
    const beforeEight = nineSetup.stores.figureProfiles.get(nineSetup.characterId);
    const nineRes = await nineSetup.app.request(
      `/api/figure/${nineSetup.characterId}/analyze`,
      postJson({ model: "fake-model", force: true }),
    );
    expect(nineRes.status).toBe(200);
    expect(await nineRes.json()).toMatchObject({ error: "figure_failed" });
    expect(nineSetup.stores.figureProfiles.get(nineSetup.characterId)).toEqual(beforeEight);

    // 2. Ambiguous simultaneous rename of two identical sparse anchors returns figure_failed without saving.
    let releaseAmb: (() => void) | undefined;
    let enteredAmb: (() => void) | undefined;
    const ambGate = new Promise<void>((resolve) => {
      releaseAmb = resolve;
    });
    const ambEntered = new Promise<void>((resolve) => {
      enteredAmb = resolve;
    });
    const pairAnswer = figureExtractAnswerSchema.parse({
      subjects: [
        { name: "Aline", heightCm: 160 },
        { name: "Beren", heightCm: 184 },
      ],
    });
    const ambSetup = setup([answer(pairAnswer)], () => {
      enteredAmb?.();
      return ambGate;
    });
    ambSetup.stores.castSheets.put(ambSetup.characterId, {
      fingerprint: fingerprintOf(card),
      entries: [sparseEntry("Aline"), sparseEntry("Beren")],
    });
    const ambReq = ambSetup.app.request(
      `/api/figure/${ambSetup.characterId}/analyze`,
      postJson({ model: "fake-model" }),
    );
    await ambEntered;
    ambSetup.stores.castSheets.put(ambSetup.characterId, {
      fingerprint: fingerprintOf(card),
      entries: [sparseEntry("Celine"), sparseEntry("Daria")],
    });
    releaseAmb?.();
    const ambRes = await ambReq;
    expect(ambRes.status).toBe(200);
    expect(await ambRes.json()).toMatchObject({ error: "figure_failed" });
    expect(ambSetup.stores.figureProfiles.get(ambSetup.characterId)).toBeNull();
  });

  it("upgrades genuine v1 group payloads (missing butt and firmness) consistently across GET, POST analyze, and unrelated PATCH", async () => {
    const { app, stores } = setup();
    const stripToGenuineV1 = (subject: ReturnType<typeof resolveFigureSubject>) => {
      const { butt: _omitButt, breasts, ...restIntimate } = subject.spec.intimate;
      const { firmness: _omitFirmness, ...v1Breasts } = breasts;
      return figureSubjectProfileSchema.parse({
        ...subject,
        version: 1,
        spec: {
          ...subject.spec,
          intimate: {
            ...restIntimate,
            breasts: v1Breasts,
          },
        },
      });
    };

    const groupCard: CharacterCard = {
      ...blankCard("Duo"),
      tags: ["Multiple Subjects"],
      description: "Clara and Mina are roommates.",
    };
    const groupId = stores.characters.create(groupCard);
    const clara = {
      id: crypto.randomUUID(),
      role: "principal" as const,
      anchor: {
        ...sparseAdultAnchor("Clara", "female"),
        height: "165cm",
        weight: "58kg",
        ass: "flat glutes",
      },
      known: { age: "early thirties" },
      aka: [],
    };
    const mina = {
      id: crypto.randomUUID(),
      role: "principal" as const,
      anchor: {
        ...sparseAdultAnchor("Mina", "female"),
        height: "168cm",
        weight: "60kg",
        breasts: "EU 75D, perky, 6 L combined",
        ass: "saggy butt",
      },
      known: { age: "early thirties" },
      aka: [],
    };
    stores.castSheets.put(groupId, {
      fingerprint: fingerprintOf(groupCard),
      entries: [clara, mina],
    });
    const legacyHash = figureAppearanceHashV1([clara, mina], groupCard.tags);
    const currentHash = figureAppearanceHash([clara, mina], groupCard.tags);
    expect(legacyHash).not.toBe(currentHash);

    const [extractedClara] = figureExtractAnswerSchema.parse({
      subjects: [{ name: "Clara", heightCm: 182, intimate: { breasts: { shape: "bell" } } }],
    }).subjects;
    const [extractedMina] = figureExtractAnswerSchema.parse({
      subjects: [{ name: "Mina", heightCm: 179, breastMl: 1600 }],
    }).subjects;
    const v1Clara = stripToGenuineV1(
      resolveFigureSubject({ entry: clara, extracted: extractedClara }),
    );
    const v1Mina = stripToGenuineV1(
      resolveFigureSubject({ entry: mina, extracted: extractedMina }),
    );
    // Confirm the stored v1 payload itself carries only schema defaults (`round` / `0.55`) before migration.
    expect(v1Clara.version).toBe(1);
    expect(v1Clara.spec.intimate.butt.shape).toBe("round");
    expect(v1Mina.spec.intimate.butt.shape).toBe("round");
    expect(v1Mina.spec.intimate.breasts.firmness).toBe(0.55);

    const seeded = stores.figureProfiles.put(groupId, {
      appearanceHash: legacyHash,
      subjects: [v1Clara, v1Mina],
    });

    // GET resolves genuine v1 subjects from their anchors + saved extractions immediately (no default `round` shape).
    const getRes = await app.request(`/api/figure/${groupId}`, { headers: ownerHeaders() });
    expect(getRes.status).toBe(200);
    const view = figureProfileResponseSchema.parse(await getRes.json());
    expect(view.current).toBe(true);
    expect(view.profile?.subjects[0]?.version).toBe(FIGURE_PROFILE_VERSION);
    expect(view.profile?.subjects[0]?.spec.height).toBe(182);
    expect(view.profile?.subjects[0]?.spec.intimate.breasts.shape).toBe("bell");
    expect(view.profile?.subjects[0]?.spec.intimate.butt.shape).toBe("flat");
    expect(view.profile?.subjects[0]?.spec.intimate.butt.projection).toBeLessThan(0.75);
    expect(view.profile?.subjects[1]?.version).toBe(FIGURE_PROFILE_VERSION);
    expect(view.profile?.subjects[1]?.spec.height).toBe(179);
    expect(view.profile?.subjects[1]?.spec.breast).toBe(3000);
    expect(view.profile?.subjects[1]?.spec.intimate.butt.shape).toBe("saggy");
    expect(view.profile?.subjects[1]?.spec.intimate.breasts.firmness).toBeGreaterThan(0.75);

    // Unrelated pubic PATCH on Clara keeps her upgraded shape identical to GET and upgrades untouched peer Mina too.
    const patchRes = await app.request(
      `/api/figure/${groupId}/subjects/${clara.id}`,
      patchJson({ revision: seeded.revision, patch: { pubic: "none" } }),
    );
    expect(patchRes.status).toBe(200);
    const patched = figureProfileResponseSchema.parse(await patchRes.json());
    expect(patched.current).toBe(true);
    expect(patched.profile?.appearanceHash).toBe(currentHash);
    expect(patched.profile?.subjects[0]?.spec.pubic).toBe("none");
    expect(patched.profile?.subjects[0]?.spec.height).toBe(182);
    expect(patched.profile?.subjects[0]?.spec.intimate.breasts).toEqual(
      view.profile?.subjects[0]?.spec.intimate.breasts,
    );
    expect(patched.profile?.subjects[0]?.spec.intimate.butt).toEqual(
      view.profile?.subjects[0]?.spec.intimate.butt,
    );
    expect(patched.profile?.subjects[0]?.extracted?.heightCm).toBe(182);
    expect(patched.profile?.subjects[1]?.version).toBe(FIGURE_PROFILE_VERSION);
    expect(patched.profile?.subjects[1]?.spec.height).toBe(179);
    expect(patched.profile?.subjects[1]?.extracted?.statedBreastMl).toBe(3000);
    expect(patched.profile?.subjects[1]?.spec.intimate.butt).toEqual(
      view.profile?.subjects[1]?.spec.intimate.butt,
    );
    expect(patched.profile?.subjects[1]?.spec.intimate.breasts).toEqual(
      view.profile?.subjects[1]?.spec.intimate.breasts,
    );
    expect(patched.profile?.subjects[1]?.extracted?.heightCm).toBe(179);

    // POST promotes a v1 row both directly and after an edit while
    // another member is waiting for an age reading.
    for (const editFirst of [false, true]) {
      const secondId = stores.characters.create(groupCard);
      const second = stores.figureProfiles.put(secondId, {
        appearanceHash: legacyHash,
        subjects: [v1Clara, v1Mina],
      });
      if (editFirst) {
        stores.castSheets.put(secondId, {
          fingerprint: fingerprintOf(groupCard),
          entries: [clara, { ...mina, known: { age: mina.anchor.age } }],
        });
        const edit = await app.request(
          `/api/figure/${secondId}/subjects/${clara.id}`,
          patchJson({ revision: second.revision, patch: { pubic: "none" } }),
        );
        expect(figureProfileResponseSchema.parse(await edit.json()).pendingAgeIds).toEqual([
          mina.id,
        ]);
        expect(stores.figureProfiles.get(secondId)?.subjects[1]).toEqual(v1Mina);
      }
      stores.castSheets.put(secondId, {
        fingerprint: fingerprintOf(groupCard),
        entries: [clara, mina],
      });
      const analyzeRes = await app.request(`/api/figure/${secondId}/analyze`, postJson({}));
      expect(analyzeRes.status).toBe(200);
      const analyzed = figureProfileResponseSchema.parse(await analyzeRes.json());
      expect(analyzed.profile?.appearanceHash).toBe(currentHash);
      expect(analyzed.profile?.subjects[0]?.spec.intimate.butt.shape).toBe("flat");
      expect(analyzed.profile?.subjects[0]?.spec.height).toBe(182);
      expect(analyzed.profile?.subjects[1]?.spec.intimate.butt.shape).toBe("saggy");
      expect(analyzed.profile?.subjects[1]?.spec.intimate.breasts.firmness).toBeGreaterThan(0.75);
      expect(analyzed.profile?.subjects[1]?.spec.height).toBe(179);
      expect(analyzed.profile?.subjects[1]?.extracted?.statedBreastMl).toBe(3000);
    }
  });

  it("persists reconstructed portraitFace across anatomy edits, reset, refresh, and cast rereads, and clears it explicitly", async () => {
    const { app, stores, characterId } = setup([answer(EXTRACT_ANSWER)]);
    const entry = makeEntry();
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [entry],
    });
    const portraitFace: FigurePortraitFace = {
      coefficients: Array.from({ length: FIGURE_PORTRAIT_COEFFICIENTS }, (_, i) =>
        i === 0 ? 0.42 : i === 3 ? -0.31 : 0,
      ),
      portraitVersion: 5,
      skin: { tone: 0.44, undertone: 0.25 },
      hair: { root: [0.1, 0.08, 0.06], tip: [0.16, 0.12, 0.09] },
    };

    // Rejects malformed coefficient counts or out-of-range weights.
    const badLen = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: 0, patch: {}, portraitFace: { coefficients: [0.1] } }),
    );
    expect(badLen.status).toBe(400);
    const badRange = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({
        revision: 0,
        patch: {},
        portraitFace: {
          coefficients: Array.from({ length: FIGURE_PORTRAIT_COEFFICIENTS }, () => 3.5),
        },
      }),
    );
    expect(badRange.status).toBe(400);

    // First save works from revision 0 (even before any LLM extraction row exists).
    const saveRes = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: 0, patch: {}, portraitFace }),
    );
    expect(saveRes.status).toBe(200);
    const saved = figureProfileResponseSchema.parse(await saveRes.json());
    expect(saved.profile?.revision).toBe(1);
    expect(saved.profile?.subjects[0]?.portraitFace).toEqual(portraitFace);
    expect(saved.profile?.subjects[0]?.overrides).toBeUndefined();

    // A stale revision-0 edit conflicts instead of silently clobbering the persisted face.
    const staleRes = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: 0, patch: { height: 180 } }),
    );
    expect(staleRes.status).toBe(409);

    // Anatomy edits and Reset to card preserve the persisted face independently of slider overrides.
    const editRes = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: 1, patch: { height: 176 } }),
    );
    expect(editRes.status).toBe(200);
    const edited = figureProfileResponseSchema.parse(await editRes.json());
    expect(edited.profile?.subjects[0]?.spec.height).toBe(176);
    expect(edited.profile?.subjects[0]?.portraitFace).toEqual(portraitFace);

    const resetRes = await app.request(
      `/api/figure/${characterId}/subjects/${entry.id}`,
      patchJson({ revision: edited.profile?.revision ?? 0, patch: {}, reset: true }),
    );
    expect(resetRes.status).toBe(200);
    const reset = figureProfileResponseSchema.parse(await resetRes.json());
    expect(reset.profile?.subjects[0]?.overrides).toBeUndefined();
    expect(reset.profile?.subjects[0]?.spec.height).toBe(172);
    expect(reset.profile?.subjects[0]?.portraitFace).toEqual(portraitFace);

    // LLM extraction / Refresh anatomy preserves the persisted face.
    const analyzeRes = await app.request(
      `/api/figure/${characterId}/analyze`,
      postJson({ model: "fake-model", force: true }),
    );
    expect(analyzeRes.status).toBe(200);
    const analyzed = figureProfileResponseSchema.parse(await analyzeRes.json());
    expect(analyzed.profile?.subjects[0]?.spec.proportions.shoulders).toBe(1.1);
    expect(analyzed.profile?.subjects[0]?.portraitFace).toEqual(portraitFace);

    // Cast reread with a new subject UUID rebinds and keeps the persisted face.
    const reboundEntry = makeEntry();
    stores.castSheets.put(characterId, {
      fingerprint: fingerprintOf(card),
      entries: [reboundEntry],
    });
    const getRes = await app.request(`/api/figure/${characterId}`, { headers: ownerHeaders() });
    expect(getRes.status).toBe(200);
    const rebound = figureProfileResponseSchema.parse(await getRes.json());
    expect(rebound.profile?.subjects[0]?.id).toBe(reboundEntry.id);
    expect(rebound.profile?.subjects[0]?.portraitFace).toEqual(portraitFace);

    // Removing the face explicitly clears portraitFace while keeping anatomy overrides intact.
    const addHeightRes = await app.request(
      `/api/figure/${characterId}/subjects/${reboundEntry.id}`,
      patchJson({ revision: rebound.profile?.revision ?? 0, patch: { height: 175 } }),
    );
    const withHeight = figureProfileResponseSchema.parse(await addHeightRes.json());
    const removeRes = await app.request(
      `/api/figure/${characterId}/subjects/${reboundEntry.id}`,
      patchJson({
        revision: withHeight.profile?.revision ?? 0,
        patch: {},
        portraitFace: null,
      }),
    );
    expect(removeRes.status).toBe(200);
    const removed = figureProfileResponseSchema.parse(await removeRes.json());
    expect(removed.profile?.subjects[0]?.portraitFace).toBeUndefined();
    expect(removed.profile?.subjects[0]?.overrides?.height).toBe(175);
  });
});
