import { describe, expect, it } from "vitest";
import { emptyCastAnchor } from "../cast/index.ts";
import { figureCardAppearance } from "./appearance.ts";
import {
  clampFigureExtractAnswer,
  duplicateExtractedNames,
  type FigureSpecData,
  figureAppearanceHash,
  figureAppearanceHashV1,
  figureAppearanceHashV2,
  figureAppearanceInput,
  figureExtractAnswerSchema,
  figureProfileWriteSchema,
  figureSubjectProfileSchema,
  hasFigureExtraction,
  matchExtractedSubjects,
  matchesFigureAppearanceHash,
  matchPriorSubject,
  mergeUserOverrides,
  profileToFigureSpec,
  readFigureModelAnswer,
  rebindProfileToSheet,
  reconcilePriorSubjects,
  remapJobExtractions,
  resolveFigureSubject,
  sha256Hex,
} from "./profile.ts";
import {
  figureExtractInstructions,
  figureExtractInstructionsBeforeAgeCheck,
  figureExtractInstructionsBeforeLargeVolumes,
  figureExtractInstructionsV4,
  figureExtractInstructionsV5,
} from "./prompt.ts";
import { BREAST_SHAPES, BUTT_SHAPES, FIGURE_PROFILE_VERSION, NIPPLE_SHAPES } from "./spec.ts";

const makeEntry = (
  id: string,
  name: string,
  gender: "female" | "male" | "other",
  anchor: Partial<ReturnType<typeof emptyCastAnchor>> = {},
) => ({
  id,
  role: "principal" as const,
  anchor: { ...emptyCastAnchor(name, gender), ...anchor },
  aka: [],
});

// Saved fits through version 7 had no local survey or variation fields.
function beforeFaceReferences({
  faceReference: _reference,
  faceGroups: _groups,
  faceVariation: _variation,
  faceCoverage: _coverage,
  ...spec
}: FigureSpecData) {
  return spec;
}

describe("figure profile helpers", () => {
  it("computes standard SHA-256 digests deterministically in pure TypeScript", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("uses only one complete block belonging to a single Subject", () => {
    const entry = makeEntry("11111111-1111-4111-8111-111111111111", "Rae", "female");
    const block = "<appearance>  Waist 60cm.  </appearance>";
    const card = {
      tags: ["Subject"],
      description: `<rae>${block}<personality>calm</personality></rae>`,
    };
    expect(figureCardAppearance(card, [entry])).toBe("Waist 60cm.");
    for (const description of [
      block + block,
      "<appearance>Waist 60cm.",
      `<appearance>${block}</appearance>`,
    ]) {
      expect(figureCardAppearance({ ...card, description }, [entry])).toBe("");
    }
    expect(figureCardAppearance({ ...card, tags: ["Multiple Subjects"] }, [entry])).toBe("");
    expect(figureCardAppearance(card, [entry, entry])).toBe("");
    expect(figureCardAppearance({ ...card, tags: ["Subject", "Scenario"] }, [entry])).toBe("");
    expect(figureCardAppearance(card, [{ ...entry, role: "minor" }])).toBe("");
  });

  it("appearance hash ignores personality, backstory, and renames, but changes on appearance edits", () => {
    const base = makeEntry("11111111-1111-4111-8111-111111111111", "Elin Varga", "female", {
      height: "168cm",
      weight: "60kg",
      hair: "long brown hair",
      personality: "dry, watchful",
      relationship: "single",
    });
    const renamedAndPersonality = makeEntry(
      "11111111-1111-4111-8111-111111111111",
      "Elin Kovács",
      "female",
      {
        height: "168cm",
        weight: "60kg",
        hair: "long brown hair",
        personality: "warm, reckless",
        relationship: "married",
      },
    );
    const hairChanged = makeEntry("11111111-1111-4111-8111-111111111111", "Elin Varga", "female", {
      height: "168cm",
      weight: "60kg",
      hair: "short silver bob",
    });
    expect(figureAppearanceHash([base], ["Subject"])).toBe(
      figureAppearanceHash([renamedAndPersonality], ["Subject"]),
    );
    expect(figureAppearanceHash([base], ["Subject"])).not.toBe(
      figureAppearanceHash([hairChanged], ["Subject"]),
    );
    expect(figureAppearanceHash([base], ["Subject"])).not.toBe(
      figureAppearanceHash([base], ["Multiple Subjects"]),
    );
  });

  it("clamps out-of-range LLM extraction fields safely without dropping valid fields", () => {
    const raw = {
      subjects: [
        {
          name: "Elin",
          age: 14,
          heightCm: 290,
          weightKg: 60,
          proportions: { shoulders: 9, legRatio: -5, thighs: 0.7, hipBreadth: 3 },
          skin: { tone: 2.5, undertone: -3, tintHex: "not-a-hex" },
          face: { jawWidth: 8, noseWidth: -1.1 },
          extraField: "ignored",
        },
      ],
    };
    const clamped = figureExtractAnswerSchema.parse(clampFigureExtractAnswer(raw));
    expect(clamped.subjects).toHaveLength(1);
    const s = clamped.subjects[0];
    expect(s).toBeDefined();
    expect(s?.age).toBe(18);
    expect(s?.heightCm).toBe(205);
    expect(s?.weightKg).toBe(60);
    expect(s?.proportions).toEqual({ shoulders: 2, legRatio: -2, thighs: 0.7, hipBreadth: 2 });
    expect(s?.skin).toEqual({ tone: 1, undertone: -1 });
    expect(s?.face).toEqual({ jawWidth: 2.5, noseWidth: -1.1 });
    // At the model boundary only an actual contradiction invalidates a
    // saved fit. An unreadable answer is an ordinary extraction failure.
    const answerWith = (age: unknown) =>
      readFigureModelAnswer({ subjects: [{ name: "Elin", age, ageSource: "a".repeat(64) }] });
    for (const [age, year] of [
      ["late twenties", 28],
      ["mid-20s", 25],
      ["25-30", 28],
    ]) {
      expect(figureExtractAnswerSchema.parse(answerWith(age)).subjects).toEqual([
        { name: "Elin", age: year },
      ]);
    }
    expect(answerWith("17-20")).toBeNull();
    expect(answerWith("unknown")).toBeUndefined();
    expect(readFigureModelAnswer(null)).toBeUndefined();
    const cast = [makeEntry("1", "Elin Varga", "female")];
    expect(readFigureModelAnswer({ subjects: [{ name: "Élin", age: 14 }] }, cast)).toBeNull();
    expect(readFigureModelAnswer({ subjects: [{ name: "Anna Varga", age: 6 }] }, cast)).toEqual({
      subjects: [],
    });
    // A unique first name can report a conflict in a group. It cannot
    // assign measurements to a group member or pick between namesakes.
    const group = [...cast, makeEntry("2", "Teodor Varga", "male")];
    const shortened = (age: number) => ({
      subjects: [
        { name: "Elin", age },
        { name: "Teodor", age: 34 },
      ],
    });
    expect(readFigureModelAnswer(shortened(14), group)).toBeNull();
    expect(readFigureModelAnswer(shortened(29), group)).toEqual({ subjects: [] });
    expect(
      readFigureModelAnswer(shortened(14), [...group, makeEntry("3", "Elin Finch", "female")]),
    ).toEqual({ subjects: [] });
    const entry = { ...makeEntry("1", "Elin Varga", "female"), aka: ["Elle"] };
    expect(
      readFigureModelAnswer(
        {
          subjects: [
            { name: "Elin Varga", age: 29 },
            { name: "ÉLLE", age: 14 },
          ],
        },
        [entry],
      ),
    ).toBeNull();
  });

  it("keeps a mark on its own line and honours an extracted shave unless edited", () => {
    const entry = makeEntry("22222222-2222-4222-8222-222222222222", "Pat", "male", {
      face: "square jaw, dark beard",
    });
    const input = {
      entry,
      appearance: [
        "Face: oval, small scar on chin",
        "Eyes: green, almond",
        "Skin: olive, small mole on left cheek",
        "Hands: slim",
      ].join("\n"),
      extracted: { name: "Pat", beard: "none", face: { beautyMark: 0.6, scar: 1 } },
    } as const;
    const { spec } = resolveFigureSubject(input);
    expect(spec.faceScar?.[1]).toBe(1501);
    expect(spec.faceMark).toEqual([43, 1560]);
    expect(spec.face).toMatchObject(input.extracted.face);
    expect(spec).toMatchObject({ beard: "none", cleanShaven: true });
    expect(resolveFigureSubject({ ...input, overrides: { beard: "short" } }).spec.beard).toBe(
      "short",
    );
  });

  it("preserves stable seeds across renames, locks user overrides, and resets cleanly to extracted baseline", () => {
    const id = "22222222-2222-4222-8222-222222222222";
    const entry = makeEntry(id, "Elin Varga", "female", {
      age: "29",
      height: "168cm",
      weight: "60kg",
      build: "slim",
      skin: "fair skin",
      hair: "curly blonde hair",
    });
    const extracted = figureExtractAnswerSchema.parse({
      subjects: [
        {
          name: "Elin Varga",
          heightCm: 170,
          proportions: { shoulders: -0.6, legRatio: 1.2, hipBreadth: 1 },
          hipsCm: 96,
          skin: { tone: 0.16, undertone: -0.35 },
          face: { browArch: 0.9, noseWidth: -1.6 },
        },
      ],
    }).subjects[0];
    expect(extracted).toBeDefined();

    const first = resolveFigureSubject({
      entry,
      extracted,
      newSeed: () => 987654321,
    });
    expect(first.seed).toBe(987654321);
    expect(first.spec.height).toBe(170);
    expect(first.spec.proportions.legRatio).toBe(1.2);
    expect(first.spec.proportions.hipBreadth).toBe(1);
    expect(first.spec.skin.undertone).toBe(-0.35);
    expect(first.extracted).toEqual(extracted);
    const clearSkin = resolveFigureSubject({
      entry,
      appearance: "She doesn't have scars, spots or freckles.",
      extracted: { name: entry.anchor.name, skin: { freckles: 1 } },
    });
    expect(clearSkin.spec.skin.freckles).toBe(0);
    const marked = resolveFigureSubject({
      entry: makeEntry(id, "Pat", "male", { skin: "no scars, small mole on his left cheek" }),
      appearance:
        "Fair skin, no blemishes, freckles across his nose. Genitals: 17 cm, clean-shaven.",
      extracted: {
        name: "Pat",
        beard: "goatee",
        skin: { freckles: 0.78 },
        face: { beautyMark: 0.6 },
      },
    });
    expect(marked.spec).toMatchObject({
      beard: "goatee",
      skin: { freckles: 0.78 },
      face: { beautyMark: 0.6 },
    });
    expect(marked.spec.faceMark?.[0]).toBeGreaterThan(0);
    const terse = resolveFigureSubject({
      entry: makeEntry(id, "Pat", "male", {
        face: "square jaw, dark beard",
        skin: "Fair skin, no scars, freckled, rosy cheeks",
      }),
      appearance: "No scars, small mole, green eyes.",
      extracted: {
        name: "Pat",
        beard: "short",
        face: { beautyMark: 0.64, scar: 1 },
        skin: { freckles: 0.78 },
      },
    });
    expect(terse.spec.beard).toBe("short");
    expect(terse.spec.skin.freckles).toBe(0.78);
    expect(terse.spec.face.beautyMark).toBe(0.64);
    expect(terse.spec.face.scar).toBeUndefined();

    // User edits height, shoulders and hip width. Preserve the hip tape.
    const overrides = mergeUserOverrides(undefined, {
      height: 175,
      hairstyle: "High ponytail",
      hairCondition: "Wet",
      face: { browArch: 0, noseWidth: 0.3 },
      proportions: { shoulders: 0.8, hipBreadth: 0 },
    });
    const edited = resolveFigureSubject({
      entry,
      extracted: first.extracted,
      prior: first,
      overrides,
      newSeed: () => 111111,
    });
    expect(edited.seed).toBe(987654321);
    expect(edited.spec.height).toBe(175);
    expect(edited.spec.proportions.shoulders).toBe(0.8);
    expect(edited.spec.proportions.hipBreadth).toBe(0);
    expect(edited.spec.girths?.hips).toBe(96);
    expect(edited.spec.proportions.legRatio).toBe(1.2);
    expect(edited.facts.find((f) => f.key === "height")?.from).toBe("user");

    // Renaming + re-extracting preserves both seed and user-locked overrides.
    const renamed = makeEntry(id, "Elin Holt", "female", {
      age: "29",
      height: "168cm",
      weight: "60kg",
      build: "slim",
      skin: "fair skin",
      hair: "curly blonde hair",
    });
    const matchedPrior = matchPriorSubject(renamed, 0, 1, [edited]);
    const refreshed = resolveFigureSubject({
      entry: renamed,
      extracted,
      prior: matchedPrior,
      newSeed: () => 555555,
    });
    expect(refreshed.seed).toBe(987654321);
    expect(refreshed.spec.height).toBe(175);
    expect(refreshed.overrides).toEqual(overrides);
    expect(refreshed.spec.hair).toMatchObject({
      style: "High ponytail",
      tie: "ponytail",
      condition: "Wet",
      curl: first.spec.hair.curl,
      root: first.spec.hair.root,
    });
    expect(refreshed.spec.face).toMatchObject({ browArch: 0, noseWidth: 0.3 });
    const restored = mergeUserOverrides(refreshed.overrides, {
      hairstyle: null,
      face: { noseWidth: null },
    });
    expect(restored.face).toEqual({ browArch: 0 });
    const unlocked = resolveFigureSubject({
      entry: renamed,
      extracted,
      prior: refreshed,
      overrides: restored,
    });
    expect(unlocked.spec.face).toMatchObject({ browArch: 0, noseWidth: -1.6 });
    expect(restored).toMatchObject({ height: 175, hairCondition: "Wet" });
    expect(restored).not.toHaveProperty("hairstyle");

    // Clearing overrides reverts cleanly to `extracted` at zero tokens.
    const reset = resolveFigureSubject({
      entry: renamed,
      extracted: refreshed.extracted,
      prior: refreshed,
      overrides: null,
      newSeed: () => 555555,
    });
    expect(reset.seed).toBe(987654321);
    expect(reset.spec.height).toBe(170);
    expect(reset.spec.proportions.shoulders).toBe(-0.6);
    expect(reset.spec.proportions.hipBreadth).toBe(1);
    expect(reset.overrides).toBeUndefined();
    expect(reset.spec.hair).toEqual(first.spec.hair);

    // Runtime conversion carries seed and facts cleanly.
    const spec = profileToFigureSpec(reset);
    expect(spec.seed).toBe(987654321);
    expect(spec.height).toBe(170);
    expect(spec.facts).toEqual(reset.facts);
    for (const style of ["high ponytail", "half-up", "messy bun", "long layers", "curtain bangs"]) {
      expect(profileToFigureSpec(reset, style).hair.curl).toBe(spec.hair.curl);
    }
    expect(profileToFigureSpec(reset, "thinning blonde hair").hair).toMatchObject({
      ...spec.hair,
      style: "Thinning",
    });
    expect(profileToFigureSpec(reset, "waist-length box braids").hair).toMatchObject({
      style: "Box braids",
      length: 0.74,
      locks: true,
      tie: "loose",
      root: spec.hair.root,
    });
  });

  it("refits a saved head locally and keeps the portrait, seed, reading and locks", () => {
    const entry = makeEntry("22222222-2222-4222-8222-222222222222", "Rae", "female", {
      ethnicity: "Latvian",
      age: "35",
      height: "175cm",
    });
    const saved = resolveFigureSubject({
      entry,
      newSeed: () => 8765,
      extracted: { name: "Rae", face: { mouthWidth: -0.5 } },
      overrides: { face: { eyeSpacing: 0, jawWidth: 0.6 } },
      portraitFace: { coefficients: Array.from({ length: 170 }, (_, i) => Math.sin(i)) },
    });
    const old = figureSubjectProfileSchema.parse({
      ...saved,
      spec: beforeFaceReferences(saved.spec),
      version: FIGURE_PROFILE_VERSION - 1,
    });
    const { profile, changed } = rebindProfileToSheet(
      {
        characterId: entry.id,
        appearanceHash: figureAppearanceHash([entry], ["Subject"]),
        subjects: [old],
        revision: 1,
        updatedAt: 1,
      },
      [entry],
    );
    expect(changed).toBe(true);
    const current = figureSubjectProfileSchema.parse(profile.subjects[0]);
    expect(current).toEqual(saved);
    expect(profileToFigureSpec(current).faceReference?.noseHeight).toBeGreaterThan(0);
    expect(rebindProfileToSheet(profile, [entry]).changed).toBe(false);
    const removed = resolveFigureSubject({
      entry,
      extracted: current.extracted,
      prior: current,
      portraitFace: null,
    });
    expect(profileToFigureSpec(removed)).toMatchObject({
      seed: 8765,
      faceReference: saved.spec.faceReference,
      face: { mouthWidth: -0.5 },
      faceLocks: { eyeSpacing: 0, jawWidth: 0.6 },
    });
  });

  it("keeps saved edits relative or absolute when a refit changes the local face reading", () => {
    const entry = makeEntry("22222222-2222-4222-8222-222222222222", "Rae", "female", {
      face: "long, straight nose, diamond-shaped face, small mole above her lip",
      ethnicity: "Latvian",
    });
    const locks = { noseLength: 0, jawWidth: 0.6 };
    const current = resolveFigureSubject({ entry, overrides: { face: locks } });
    // Version 6 read the straight nose and cheekbones. It also read "small"
    // as a mouth measurement, so a saved mouth width was an absolute value.
    expect(current.spec.faceReference?.mouthWidth).toBeDefined();
    const old = figureSubjectProfileSchema.parse({
      ...current,
      version: 6,
      overrides: { face: { ...locks, mouthWidth: 0.3 } },
      spec: {
        ...beforeFaceReferences(current.spec),
        face: { noseWidth: -1.3, cheekbones: 1.2, mouthWidth: 0.3, lips: -1.7, beautyMark: 1.45 },
      },
    });
    const refit = resolveFigureSubject({ entry, prior: old });
    const saved = figureSubjectProfileSchema.parse(JSON.parse(JSON.stringify(refit)));
    expect(profileToFigureSpec(saved).faceLocks).toEqual(locks);
    const edited = resolveFigureSubject({
      entry,
      prior: saved,
      overrides: mergeUserOverrides(saved.overrides, { activity: 1.55 }),
    });
    expect(profileToFigureSpec(edited).faceLocks).toEqual(locks);
    expect(edited.spec.face.mouthWidth).toBe(0.3);
    expect(edited.spec.faceReference?.mouthWidth).toBeUndefined();
    const matched = resolveFigureSubject({
      entry,
      prior: edited,
      portraitFace: { coefficients: Array.from({ length: 170 }, () => 0) },
    });
    const restored = resolveFigureSubject({ entry, prior: matched, portraitFace: null });
    expect(profileToFigureSpec(restored)).toEqual(profileToFigureSpec(edited));
    const reset = resolveFigureSubject({
      entry,
      prior: restored,
      overrides: mergeUserOverrides(restored.overrides, {
        face: { noseLength: null, mouthWidth: null },
      }),
    });
    expect(profileToFigureSpec(reset).faceLocks).toEqual({ jawWidth: 0.6 });
    expect(reset.spec.face.noseLength).toBe(1.6);
    expect(reset.spec.face.mouthWidth).toBeUndefined();
    expect(reset.spec.faceReference?.mouthWidth).toBeDefined();
    expect(profileToFigureSpec(current).faceLocks).toBeUndefined();
  });

  it("resolves inherited features and missing mass from the same saved inputs and edits", () => {
    const entry = makeEntry("22222222-2222-4222-8222-222222222222", "Rae", "female", {
      age: "35",
      height: "175cm",
    });
    const extracted = figureExtractAnswerSchema.parse({
      subjects: [{ name: "Rae", groups: { asian: 1 } }],
    }).subjects[0];
    const short = resolveFigureSubject({ entry, extracted, overrides: { height: 150 } });
    const stated = resolveFigureSubject({
      entry: { ...entry, anchor: { ...entry.anchor, ethnicity: "Japanese", height: "150cm" } },
    });
    expect(short.spec).toMatchObject({
      weight: stated.spec.weight,
      skin: stated.spec.skin,
      eyes: stated.spec.eyes,
      hair: stated.spec.hair,
    });
    expect(short.facts.find((f) => f.key === "weight")?.from).toBe("estimate");
    expect(resolveFigureSubject({ entry, extracted, prior: short }).spec).toEqual(short.spec);
    const locked = resolveFigureSubject({
      entry,
      extracted,
      overrides: { height: 150, weight: 78 },
    });
    expect(locked.spec.weight).toBe(78);
    expect(locked.facts.find((f) => f.key === "weight")?.from).toBe("user");
    const noHeight = { ...entry, anchor: { ...entry.anchor, height: "" } };
    const original = resolveFigureSubject({ entry: noHeight });
    const heavier = resolveFigureSubject({
      entry: noHeight,
      prior: original,
      overrides: { weight: 80 },
    });
    expect(heavier.spec).toMatchObject({ height: original.spec.height, weight: 80 });
  });

  it("clamps local extreme face traits, reconciles height-only BMI, updates shape presets and facts, and supports lone waist/hips", () => {
    const id = "33333333-3333-4333-8333-333333333333";
    const entry = makeEntry(id, "Maren", "female", {
      height: "145cm",
      weight: "35kg",
      face: "very upturned nose",
      skin: "fair freckled skin",
      breasts: "EU 75C, teardrop",
    });
    // Local extreme face trait clamps to <= 2.5 and passes strict persistence validation.
    const local = resolveFigureSubject({ entry });
    expect(local.spec.face.noseTilt).toBeLessThanOrEqual(2.5);
    expect(() =>
      figureProfileWriteSchema.parse({
        appearanceHash: figureAppearanceHash([entry], ["Subject"]),
        subjects: [local],
      }),
    ).not.toThrow();

    // Height-only extraction keeps rounded integer BMI strictly within FIGURE_RANGE.bmi (including 158cm/35kg edge).
    const shortEdge = resolveFigureSubject({
      entry,
      extracted: figureExtractAnswerSchema.parse({
        subjects: [{ name: "Maren", heightCm: 158 }],
      }).subjects[0],
    });
    expect(shortEdge.spec.weight / (shortEdge.spec.height / 100) ** 2).toBeGreaterThanOrEqual(15);

    const tallExtract = resolveFigureSubject({
      entry,
      extracted: figureExtractAnswerSchema.parse({
        subjects: [{ name: "Maren", heightCm: 205, waistCm: 64 }],
      }).subjects[0],
    });
    const bmi = tallExtract.spec.weight / (tallExtract.spec.height / 100) ** 2;
    expect(bmi).toBeGreaterThanOrEqual(15);
    expect(bmi).toBeLessThanOrEqual(55);
    expect(tallExtract.facts.find((f) => f.key === "weight")).toMatchObject({
      value: `${tallExtract.spec.weight} kg`,
      from: "estimate",
    });
    // Lone waistCm is kept as an exact independent girth target rather than discarded.
    expect(tallExtract.spec.girths).toEqual({ waist: 64, exact: true });

    // Partial extraction merges into an existing 90-60-90 pair without discarding hips,
    // and bustCm does not override an explicit local size word ("small breasts").
    const pairEntry = makeEntry(id, "Maren", "female", {
      build: "90-60-90 cm",
      breasts: "small breasts",
      hair: "long brown hair",
      skin: "fair skin",
      eyes: "blue eyes",
    });
    const partialMerged = resolveFigureSubject({
      entry: pairEntry,
      extracted: figureExtractAnswerSchema.parse({
        subjects: [
          {
            name: "Maren",
            waistCm: 60,
            bustCm: 105,
            hair: { lengthM: 0 },
            skin: { tone: 0.85 },
            eyes: { innerHex: "#2a180d" },
          },
        ],
      }).subjects[0],
    });
    expect(partialMerged.spec.girths).toEqual({ waist: 60, hips: 90, exact: true });
    expect(partialMerged.spec.breast).toBe(190);
    // An editor volume change supersedes the extracted tape, including on legacy saved profiles.
    const volumeEdit = { breast: 350 };
    const changed = resolveFigureSubject({
      entry: pairEntry,
      extracted: partialMerged.extracted,
      overrides: volumeEdit,
    });
    expect(changed.spec.proportions.bustGirth).toBeNull();
    expect(changed.spec.girths).toEqual(partialMerged.spec.girths);
    expect(
      profileToFigureSpec({ ...partialMerged, overrides: volumeEdit }).proportions.bustGirth,
    ).toBeNull();
    expect(partialMerged.spec.proportions.bustGirth).toBe(105);
    const measured = resolveFigureSubject({
      entry: pairEntry,
      overrides: { ...volumeEdit, proportions: { bustGirth: 96 } },
    });
    expect(profileToFigureSpec(measured).proportions.bustGirth).toBe(96);
    // Conflicting extracted appearance updates displayed facts so labels match the rendered figure.
    expect(partialMerged.facts.find((f) => f.key === "hair")?.value).toBe("Bald");
    expect(partialMerged.facts.find((f) => f.key === "skin")?.value.toLowerCase()).not.toContain(
      "fair",
    );
    expect(partialMerged.facts.find((f) => f.key === "eyes")?.value.toLowerCase()).toContain(
      "brown",
    );

    // Dark saturated colour changes refresh explicit hair facts and classify pure blue as blue, never black.
    const blackHairEntry = makeEntry(id, "Maren", "female", { hair: "long black hair" });
    const greenHair = resolveFigureSubject({
      entry: blackHairEntry,
      extracted: figureExtractAnswerSchema.parse({
        subjects: [{ name: "Maren", hair: { rootHex: "#006600" } }],
      }).subjects[0],
    });
    expect(greenHair.facts.find((f) => f.key === "hair")?.value.toLowerCase()).toContain("green");

    const blondeHairEntry = makeEntry(id, "Maren", "female", { hair: "long blonde hair" });
    const blueHair = resolveFigureSubject({
      entry: blondeHairEntry,
      extracted: figureExtractAnswerSchema.parse({
        subjects: [{ name: "Maren", hair: { rootHex: "#0000ff" } }],
      }).subjects[0],
    });
    expect(blueHair.facts.find((f) => f.key === "hair")?.value.toLowerCase()).toContain("blue");
    expect(blueHair.facts.find((f) => f.key === "hair")?.value.toLowerCase()).not.toContain(
      "black",
    );

    // Nearby pink/magenta/rose extractions keep explicit "long pink hair" wording, equal-channel pale pink
    // (#f4c2c2) classifies as pink for both hair and eyes (not blonde/brown), and dark muted auburn
    // (#5b2c2c, #5b2c32) stays auburn rather than entering the pink branch.
    const pinkHairEntry = makeEntry(id, "Maren", "female", {
      hair: "long pink hair",
      eyes: "pink eyes",
    });
    for (const hex of ["#c159a1", "#d97084", "#d9707a"]) {
      const pinkHair = resolveFigureSubject({
        entry: pinkHairEntry,
        extracted: figureExtractAnswerSchema.parse({
          subjects: [{ name: "Maren", hair: { rootHex: hex } }],
        }).subjects[0],
      });
      expect(pinkHair.facts.find((f) => f.key === "hair")?.value).toBe("long pink hair");
    }
    for (const hex of ["#f4c2c2", "#cc9999"]) {
      const palePinkSubject = resolveFigureSubject({
        entry: pinkHairEntry,
        extracted: figureExtractAnswerSchema.parse({
          subjects: [{ name: "Maren", hair: { rootHex: hex }, eyes: { innerHex: hex } }],
        }).subjects[0],
      });
      expect(palePinkSubject.facts.find((f) => f.key === "hair")?.value.toLowerCase()).toContain(
        "pink",
      );
      expect(palePinkSubject.facts.find((f) => f.key === "eyes")?.value.toLowerCase()).toContain(
        "pink",
      );
    }
    const auburnHairEntry = makeEntry(id, "Maren", "female", { hair: "long auburn hair" });
    for (const hex of ["#5b2c2c", "#5b2c32"]) {
      const auburnHair = resolveFigureSubject({
        entry: auburnHairEntry,
        extracted: figureExtractAnswerSchema.parse({
          subjects: [{ name: "Maren", hair: { rootHex: hex } }],
        }).subjects[0],
      });
      expect(auburnHair.facts.find((f) => f.key === "hair")?.value).toBe("long auburn hair");
    }
    const redEntry = makeEntry(id, "Maren", "female", {
      hair: "long red hair",
      eyes: "red eyes",
    });
    for (const [hex, expectedEyes] of [
      ["#804040", "Red"],
      ["#994646", "red eyes"],
    ] as const) {
      const redSubject = resolveFigureSubject({
        entry: redEntry,
        extracted: figureExtractAnswerSchema.parse({
          subjects: [{ name: "Maren", hair: { rootHex: hex }, eyes: { innerHex: hex } }],
        }).subjects[0],
      });
      expect(redSubject.facts.find((f) => f.key === "hair")?.value).toBe("long red hair");
      expect(redSubject.facts.find((f) => f.key === "eyes")?.value).toBe(expectedEyes);
    }

    // clampFigureExtractAnswer does not truncate past sheetEntries so overlength duplicate answers fail schema validation.
    const nineRaw = {
      subjects: [
        ...Array.from({ length: 8 }, (_, idx) => ({ name: `Person ${idx + 1}`, heightCm: 170 })),
        { name: "Person 1", heightCm: 195 },
      ],
    };
    const clampedNine = clampFigureExtractAnswer(nineRaw) as { subjects: unknown[] };
    expect(clampedNine.subjects).toHaveLength(9);
    expect(figureExtractAnswerSchema.safeParse(clampedNine).success).toBe(false);

    // Changing breastShape updates morph preset parameters (including asymmetric magnitude),
    // zero bust shows Flat, and skin override updates label.
    const edited = resolveFigureSubject({
      entry,
      prior: local,
      overrides: mergeUserOverrides(undefined, {
        breast: 0,
        intimate: { breastShape: "conical" },
        skin: { tone: 0.85, undertone: 0.4, freckles: 0 },
      }),
    });
    expect(edited.spec.intimate.breasts.shape).toBe("conical");
    expect(edited.spec.intimate.breasts.conicality).toBeGreaterThan(1.15);
    expect(edited.facts.find((f) => f.key === "bust")).toMatchObject({
      value: "Flat",
      from: "user",
    });
    const skinFact = edited.facts.find((f) => f.key === "skin");
    expect(skinFact?.from).toBe("user");
    expect(skinFact?.value.toLowerCase()).not.toContain("fair");
    expect(skinFact?.value.toLowerCase()).not.toContain("freckle");

    // Selecting asymmetric breast or vulva shape sets realistic asymmetry magnitude.
    const roundBaseline = resolveFigureSubject({
      entry,
      extracted: figureExtractAnswerSchema.parse({
        subjects: [
          {
            name: "Maren",
            intimate: {
              breasts: { shape: "round", asymmetry: 0 },
              vulva: { shape: "closed", asymmetry: 0 },
            },
          },
        ],
      }).subjects[0],
    });
    const asymEdited = resolveFigureSubject({
      entry,
      prior: roundBaseline,
      overrides: { intimate: { breastShape: "asymmetric", vulvaShape: "asymmetric" } },
    });
    expect(Math.abs(asymEdited.spec.intimate.breasts.asymmetry)).toBeGreaterThanOrEqual(0.16);
    expect(Math.abs(asymEdited.spec.intimate.vulva.asymmetry)).toBeGreaterThanOrEqual(0.38);

    // Explicit, region-specific card prose survives a conflicting extraction.
    // A user-selected silhouette still owns the saved result.
    const wording = {
      entry: makeEntry("66666666-6666-4666-8666-666666666666", "Maren", "female", {
        age: "30",
        genitals: "shaved",
      }),
      appearance:
        "An innie navel, full lips and dangling inner lips. The right labium minus is longer than the left. A butterfly tattoo.",
      extracted: {
        name: "Maren",
        intimate: { vulva: { shape: "closed" as const, minoraScale: 0.48, asymmetry: 0.4 } },
      },
    };
    const fromCard = resolveFigureSubject(wording);
    expect(fromCard.spec.intimate.vulva.shape).toBe("curtain");
    expect(fromCard.spec.intimate.vulva.minoraScale).toBeGreaterThan(1.2);
    expect(fromCard.spec.intimate.vulva.asymmetry).toBeLessThan(-0.35);
    for (const [appearance, expected] of [
      ["Genitals: cute little flower bud.", "tulip"],
      ["Her labia minora are longer than her labia majora, not a butterfly.", "curtain"],
      ["Her labia minora are dark and flared.", "butterfly"],
      ["Her vulva is shaved and puffy.", "puffy"],
      ["Her vulva has a small clit and dangling lips.", "curtain"],
      ["Her vulva is shaved and she has full lips. A butterfly tattoo.", "closed"],
    ] as const) {
      expect(resolveFigureSubject({ ...wording, appearance }).spec.intimate.vulva.shape).toBe(
        expected,
      );
    }
    expect(
      resolveFigureSubject({ ...wording, appearance: "Her vulva is shaved and an outtie." }).spec
        .intimate.vulva.minora,
    ).toBe("prominent");
    for (const appearance of ["Her vulva isn't an innie.", "Her labia minora aren’t tucked."]) {
      expect(resolveFigureSubject({ ...wording, appearance }).spec.intimate.vulva.minora).not.toBe(
        "tucked",
      );
    }
    const fromEdit = resolveFigureSubject({
      ...wording,
      prior: fromCard,
      overrides: { intimate: { vulvaShape: "tulip" } },
    });
    expect(fromEdit.spec.intimate.vulva.shape).toBe("tulip");
    expect(fromEdit.seed).toBe(fromCard.seed);
    const unrelated = resolveFigureSubject({
      ...wording,
      appearance: "An outie navel. A butterfly tattoo. Her sister has dangling labia.",
    });
    expect(unrelated.spec.intimate.vulva.shape).toBe("closed");

    // Unspecified gender (male === 0.5) honors explicit bust volume overrides.
    const otherEntry = makeEntry("44444444-4444-4444-8444-444444444444", "Alex", "other", {});
    const otherWithBust = resolveFigureSubject({
      entry: otherEntry,
      overrides: { breast: 350 },
    });
    expect(otherWithBust.spec.male).toBe(0.5);
    expect(otherWithBust.spec.breast).toBe(350);

    // Butt shape overrides & LLM extraction clamping work alongside breast firmness.
    const buttClamped = figureExtractAnswerSchema.parse(
      clampFigureExtractAnswer({
        subjects: [
          {
            name: "Maren",
            intimate: {
              breasts: { shape: "augmented", firmness: 2.5 },
              butt: { shape: "bubble", projection: 4.0, cleftDepth: 0.1, lift: 5.0 },
            },
          },
        ],
      }),
    ).subjects[0];
    expect(buttClamped?.intimate?.breasts?.shape).toBe("augmented");
    expect(buttClamped?.intimate?.breasts?.firmness).toBe(1);
    expect(buttClamped?.intimate?.butt?.shape).toBe("bubble");
    expect(buttClamped?.intimate?.butt?.projection).toBe(1.55);
    expect(buttClamped?.intimate?.butt?.cleftDepth).toBe(0.55);
    expect(buttClamped?.intimate?.butt?.lift).toBe(0.45);

    const buttOverridden = resolveFigureSubject({
      entry,
      prior: local,
      overrides: { intimate: { breastShape: "perky", buttShape: "heart" } },
    });
    expect(buttOverridden.spec.intimate.breasts.shape).toBe("perky");
    expect(buttOverridden.spec.intimate.breasts.firmness).toBeGreaterThan(0.75);
    expect(buttOverridden.spec.intimate.butt.shape).toBe("heart");
    expect(buttOverridden.spec.intimate.butt.lowerFullness).toBeGreaterThan(1.1);

    // Legacy v1 persisted subjects lacking `intimate.butt` and `intimate.breasts.firmness` parse cleanly with defaults.
    const legacy = structuredClone(local) as unknown as {
      spec: { intimate: { butt?: unknown; breasts: { firmness?: unknown } } };
    };
    delete legacy.spec.intimate.butt;
    delete legacy.spec.intimate.breasts.firmness;
    const parsedLegacy = figureSubjectProfileSchema.parse(legacy);
    expect(parsedLegacy.spec.intimate.butt.shape).toBe("round");
    expect(parsedLegacy.spec.intimate.breasts.firmness).toBeCloseTo(0.55, 2);
  });

  it("reconciles renamed group members one-to-one across fresh cast UUIDs without losing locks", () => {
    const a1 = makeEntry("55555555-5555-4555-8555-555555555551", "Elin", "female", {
      height: "168cm",
      hair: "long dark brown hair",
    });
    const b1 = makeEntry("55555555-5555-4555-8555-555555555552", "Teodor", "male", {
      height: "185cm",
      hair: "short black hair",
    });
    const pA = resolveFigureSubject({
      entry: a1,
      overrides: { height: 174 },
      newSeed: () => 111,
    });
    const pB = resolveFigureSubject({ entry: b1, newSeed: () => 222 });

    // Cast reread assigns fresh UUIDs and renames Elin -> Elena while appearance stays identical.
    const a2 = makeEntry("66666666-6666-4666-8666-666666666661", "Elena", "female", {
      height: "168cm",
      hair: "long dark brown hair",
    });
    const b2 = makeEntry("66666666-6666-4666-8666-666666666662", "Teodor", "male", {
      height: "185cm",
      hair: "short black hair",
    });
    const matched = reconcilePriorSubjects([a2, b2], [pA, pB], true);
    expect(matched[0]?.seed).toBe(111);
    expect(matched[0]?.overrides).toEqual({ height: 174 });
    expect(matched[1]?.seed).toBe(222);

    const hash = figureAppearanceHash([a1, b1], ["Multiple Subjects"]);
    const rebound = rebindProfileToSheet(
      {
        characterId: "77777777-7777-4777-8777-777777777777",
        appearanceHash: hash,
        subjects: [pA, pB],
        revision: 1,
        updatedAt: 1,
      },
      [a2, b2],
    );
    expect(rebound.changed).toBe(true);
    expect(rebound.profile.subjects[0]?.id).toBe(a2.id);
    expect(rebound.profile.subjects[0]?.name).toBe("Elena");
    expect(rebound.profile.subjects[0]?.overrides).toEqual({ height: 174 });
    expect(rebound.profile.subjects[1]?.id).toBe(b2.id);

    // Reusing an existing name on another physical body (same hash) binds by physical appearanceKey, never swapping bodies.
    const reusedTall = makeEntry("77777777-7777-4777-8777-777777777771", "Teodor", "female", {
      height: "168cm",
      hair: "long dark brown hair",
    });
    const newNameShort = makeEntry("77777777-7777-4777-8777-777777777772", "Mika", "male", {
      height: "185cm",
      hair: "short black hair",
    });
    const noSwap = reconcilePriorSubjects([reusedTall, newNameShort], [pA, pB], true);
    expect(noSwap[0]?.seed).toBe(111);
    expect(noSwap[1]?.seed).toBe(222);
    // The first edit may have saved only the second person.
    expect(reconcilePriorSubjects([reusedTall, newNameShort], [pB], true)).toEqual([undefined, pB]);

    // Replacing a removed group member with an unrelated new person on a changed hash never transfers locks or seed.
    const lockedB = resolveFigureSubject({
      entry: b1,
      overrides: { height: 192 },
      newSeed: () => 222,
    });
    const unrelatedC = makeEntry("88888888-8888-4888-8888-888888888883", "Soren", "male", {
      height: "176cm",
      hair: "curly red hair",
    });
    const replaced = reconcilePriorSubjects([a1, unrelatedC], [pA, lockedB], false);
    expect(replaced[0]?.seed).toBe(111);
    expect(replaced[1]).toBeUndefined();

    // Duplicate or surplus conflicting names in a group extraction do not satisfy duplicated members.
    const dupMatch = matchExtractedSubjects(
      [a1, b1],
      [
        { name: "Elin", heightCm: 168 },
        { name: "Elin", heightCm: 170 },
      ],
    );
    expect(dupMatch[0]).toBeUndefined();
    expect(dupMatch[1]).toBeUndefined();

    const surplusDup = [
      { name: "Elin", heightCm: 145 },
      { name: "Elin", heightCm: 190 },
      { name: "Teodor", heightCm: 185 },
    ];
    expect(duplicateExtractedNames(surplusDup)).toEqual(["Elin"]);
    const surplusMatch = matchExtractedSubjects([a1, b1], surplusDup);
    expect(surplusMatch[0]).toBeUndefined();
    expect(surplusMatch[1]?.name).toBe("Teodor");

    // Remapping validated extractions across a same-hash reorder of identical sparse anchors keeps each person's data.
    const sparseA1 = makeEntry("99999999-9999-4999-8999-999999999991", "Aline", "female", {});
    const sparseB1 = makeEntry("99999999-9999-4999-8999-999999999992", "Beren", "female", {});
    const sparseB2 = makeEntry("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", "Beren", "female", {});
    const sparseA2 = makeEntry("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2", "Aline", "female", {});
    const remapped = remapJobExtractions(
      [sparseA1, sparseB1],
      [sparseB2, sparseA2],
      [
        { name: "Aline", heightCm: 160 },
        { name: "Beren", heightCm: 182 },
      ],
    );
    expect(remapped?.map((s) => s.heightCm)).toEqual([182, 160]);

    // Ambiguous simultaneous renames of identical-anchor entries return null so callers discard rather than swap.
    const sparseC2 = makeEntry("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1", "Celine", "female", {});
    const sparseD2 = makeEntry("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2", "Daria", "female", {});
    expect(
      remapJobExtractions(
        [sparseA1, sparseB1],
        [sparseC2, sparseD2],
        [
          { name: "Aline", heightCm: 160 },
          { name: "Beren", heightCm: 182 },
        ],
      ),
    ).toBeNull();
  });

  it("uses original card measurements and falls back to the cast before shaping the body", () => {
    const entry = makeEntry("cccccccc-cccc-4ccc-8ccc-ccccccccccc1", "Nora", "female", {
      breasts: "EU 75D, teardrop",
    });
    // The same measurement in the card description or the cast sheet must
    // drive the same volume-dependent shape, including fullness and support.
    const extracted = figureExtractAnswerSchema.parse(
      clampFigureExtractAnswer({ subjects: [{ name: "Nora", statedBreastMl: 840 }] }),
    ).subjects[0];
    const fromDescription = resolveFigureSubject({ entry, extracted });
    const fromSheet = resolveFigureSubject({
      entry: { ...entry, anchor: { ...entry.anchor, breasts: "840 mL each, teardrop" } },
    });
    expect(fromDescription.spec.breast).toBe(840);
    expect(fromDescription.spec.intimate.breasts).toEqual(fromSheet.spec.intimate.breasts);
    expect(fromDescription.facts.find((f) => f.key === "bust")).toMatchObject({
      from: "card",
      value: "840 mL per side",
    });
    const flat = resolveFigureSubject({ entry, extracted: { name: "Nora", statedBreastMl: 0 } });
    expect(flat.spec.breast).toBe(0);
    expect(flat.facts.find((f) => f.key === "bust")).toMatchObject({ from: "card", value: "Flat" });
    const tiny = resolveFigureSubject({ entry, extracted: { name: "Nora", statedBreastMl: 25 } });
    expect(tiny.spec.breast).toBe(25);
    expect(tiny.facts.find((f) => f.key === "bust")).toMatchObject({
      from: "card",
      value: "25 mL per side",
    });
    const large = figureExtractAnswerSchema.parse(
      clampFigureExtractAnswer({
        subjects: [{ name: "Nora", statedBreastMl: 12500.5, bustCm: 176 }],
      }),
    ).subjects[0];
    expect(
      figureSubjectProfileSchema.parse(resolveFigureSubject({ entry, extracted: large })).spec,
    ).toMatchObject({ breast: 12500.5, proportions: { bustGirth: 176 } });
    // The cast reader converts to EU sizes and may drop a total qualifier.
    // Keep the measurements directly extracted from the original card.
    const original = resolveFigureSubject({
      entry,
      extracted: { name: "Nora", cupSize: "UK 34FF", breastMl: 920 },
    });
    expect(original.spec.breast).toBe(1100);
    expect(original.facts.find((f) => f.key === "bust")?.value).toBe("UK 34FF");
    // A previous model can mislabel an implant dose as the total.
    const augmented = resolveFigureSubject({
      entry,
      appearance: "UK 34GG breasts with 800 cc silicone implants.",
      extracted: { name: "Nora", statedBreastMl: 800, intimate: { breasts: { shape: "round" } } },
    });
    expect(augmented.spec).toMatchObject({
      breast: 1560,
      intimate: { breasts: { shape: "augmented" } },
    });
    expect(augmented.facts.find((f) => f.key === "bust")?.value).toBe("UK 34GG");
    const bilateral = resolveFigureSubject({
      entry: { ...entry, anchor: { ...entry.anchor, breasts: "800 mL, teardrop" } },
      extracted: { name: "Nora", statedBreastMl: 400 },
    });
    expect(bilateral.spec.breast).toBe(400);
    for (const [breasts, label] of [
      ["EU D, teardrop", {}],
      ["EU 75D, underbust 75 cm", { cupSize: "D cup" }],
    ] as const) {
      const withBand = resolveFigureSubject({
        entry: { ...entry, anchor: { ...entry.anchor, breasts } },
        extracted: { name: "Nora", ...label, underbustCm: 85 },
      });
      expect(withBand.spec.breast).toBe(740);
      expect(figureSubjectProfileSchema.parse(withBand).spec.proportions.underbustGirth).toBe(85);
    }
  });

  it("refits a saved GG reading from the previous extraction prompt without changing manual edits", () => {
    const entry = makeEntry("cccccccc-cccc-4ccc-8ccc-ccccccccccc1", "Nora", "female", {
      height: "168cm",
      weight: "58kg",
      breasts: "GG cup",
    });
    const previous = "e3de00050225d48c3edc6d72d97e0a5d97a563f71e5757f73c48768b727e5b55";
    expect(matchesFigureAppearanceHash(previous, [entry], ["Subject"])).toBe(true);
    const current = figureAppearanceHash([entry], ["Subject"]);
    const saved = resolveFigureSubject({
      entry,
      extracted: { name: "Nora", cupSize: "GG" },
      newSeed: () => 932,
    });
    for (const overrides of [{ age: 36 }, { age: 36, breast: 1600 }]) {
      const prior = { ...saved, spec: { ...saved.spec, breast: 1100 }, overrides };
      const rebound = rebindProfileToSheet(
        {
          characterId: entry.id,
          appearanceHash: previous,
          subjects: [prior],
          revision: 1,
          updatedAt: 1,
        },
        [entry],
        current,
      );
      expect(figureSubjectProfileSchema.parse(rebound.profile.subjects[0])).toMatchObject({
        seed: 932,
        overrides,
        spec: { age: 36, breast: overrides.breast ?? 1560 },
      });
    }
  });

  it("recovers larger measurements only for a saved reading at the old limits", () => {
    const entry = makeEntry("cccccccc-cccc-4ccc-8ccc-ccccccccccc1", "Nora", "female", {
      build: "bust 180 cm",
      breasts: "3,000 cc each",
    });
    const previous = figureAppearanceHashV2(
      [entry],
      [],
      figureExtractInstructionsBeforeLargeVolumes(),
    );
    const current = figureAppearanceHash([entry], []);
    const saved = resolveFigureSubject({
      entry,
      extracted: { name: "Nora", statedBreastMl: 1600, bustCm: 165 },
      newSeed: () => 932,
    });
    expect(saved.spec.breast).toBe(1600);
    for (const overrides of [{ age: 36 }, { age: 36, breast: 1600 }]) {
      const rebound = rebindProfileToSheet(
        {
          characterId: entry.id,
          appearanceHash: previous,
          subjects: [{ ...saved, overrides }],
          revision: 1,
          updatedAt: 1,
        },
        [entry],
        current,
      );
      expect(figureSubjectProfileSchema.parse(rebound.profile.subjects[0])).toMatchObject({
        seed: 932,
        extracted: { statedBreastMl: 3000, bustCm: 180 },
        overrides,
        spec: { breast: overrides.breast ?? 3000 },
      });
    }
  });

  it("round-trips every breast and butt shape preset through strict profile write validation and matches unchanged v1 hashes", () => {
    const entry = makeEntry("cccccccc-cccc-4ccc-8ccc-ccccccccccc1", "Nora", "female", {
      height: "168cm",
      weight: "58kg",
      breasts: "EU 75D, teardrop",
    });
    const baseline = resolveFigureSubject({ entry });
    const hashV2 = figureAppearanceHash([entry], ["Subject"]);
    const hashV1 = figureAppearanceHashV1([entry], ["Subject"]);
    expect(hashV1).not.toBe(hashV2);
    expect(matchesFigureAppearanceHash(hashV2, [entry], ["Subject"])).toBe(true);
    expect(matchesFigureAppearanceHash(hashV1, [entry], ["Subject"])).toBe(true);
    expect(matchesFigureAppearanceHash("0".repeat(64), [entry], ["Subject"])).toBe(false);
    // The last prompt that asked for apparent ages within the fitted range.
    const beforeAgeCheck = figureAppearanceHashV2(
      [entry],
      ["Subject"],
      figureExtractInstructionsBeforeAgeCheck(),
    );
    expect(beforeAgeCheck).not.toBe(hashV2);
    expect(matchesFigureAppearanceHash(beforeAgeCheck, [entry], ["Subject"])).toBe(true);

    // Same card when the extractor used 80 mL as its smallest positive measurement.
    const priorRange = "f2ac5accc4f4e1babf5c6c90eace0dc2a37ee7b42cb8db51519a1a82a38b6706";
    expect(matchesFigureAppearanceHash(priorRange, [entry], ["Subject"])).toBe(true);

    // A real pre-measurement digest for this entry. The old extractor could
    // invent a volume at odds with the card's explicit EU 75D.
    const previous = "d00fab3e0eaf3dd9c1ba11390289045c62d3d72e8029ee929e61d9d52ce7077d";
    expect(matchesFigureAppearanceHash(previous, [entry], ["Subject"])).toBe(true);
    const saved = {
      ...baseline,
      spec: { ...baseline.spec, breast: 920 },
      extracted: { name: "Nora", breastMl: 920 },
      overrides: { age: 38 },
    };
    const rebound = rebindProfileToSheet(
      {
        characterId: entry.id,
        appearanceHash: previous,
        subjects: [saved],
        revision: 1,
        updatedAt: 1,
      },
      [entry],
      hashV2,
    );
    expect(rebound.profile.subjects[0]).toMatchObject({
      seed: baseline.seed,
      extracted: saved.extracted,
      spec: { breast: 460, age: 38 },
    });

    for (const breastShape of BREAST_SHAPES) {
      const viaOverride = resolveFigureSubject({
        entry,
        prior: baseline,
        overrides: mergeUserOverrides(undefined, { intimate: { breastShape } }),
      });
      expect(viaOverride.spec.intimate.breasts.shape).toBe(breastShape);
      expect(() =>
        figureProfileWriteSchema.parse({ appearanceHash: hashV2, subjects: [viaOverride] }),
      ).not.toThrow();

      const viaExtracted = resolveFigureSubject({
        entry,
        prior: baseline,
        extracted: figureExtractAnswerSchema.parse({
          subjects: [{ name: "Nora", intimate: { breasts: { shape: breastShape } } }],
        }).subjects[0],
      });
      expect(viaExtracted.spec.intimate.breasts.shape).toBe(breastShape);
      expect(() =>
        figureProfileWriteSchema.parse({ appearanceHash: hashV2, subjects: [viaExtracted] }),
      ).not.toThrow();
    }

    for (const buttShape of BUTT_SHAPES) {
      const viaOverride = resolveFigureSubject({
        entry,
        prior: baseline,
        overrides: mergeUserOverrides(undefined, { intimate: { buttShape } }),
      });
      expect(viaOverride.spec.intimate.butt.shape).toBe(buttShape);
      expect(() =>
        figureProfileWriteSchema.parse({ appearanceHash: hashV2, subjects: [viaOverride] }),
      ).not.toThrow();

      const viaExtracted = resolveFigureSubject({
        entry,
        prior: baseline,
        extracted: figureExtractAnswerSchema.parse({
          subjects: [{ name: "Nora", intimate: { butt: { shape: buttShape } } }],
        }).subjects[0],
      });
      expect(viaExtracted.spec.intimate.butt.shape).toBe(buttShape);
      expect(() =>
        figureProfileWriteSchema.parse({ appearanceHash: hashV2, subjects: [viaExtracted] }),
      ).not.toThrow();
    }

    for (const nippleShape of NIPPLE_SHAPES) {
      const viaOverride = resolveFigureSubject({
        entry,
        prior: baseline,
        overrides: mergeUserOverrides(undefined, { intimate: { nippleShape } }),
      });
      expect(viaOverride.spec.intimate.nipples.shape).toBe(nippleShape);
      expect(() =>
        figureProfileWriteSchema.parse({ appearanceHash: hashV2, subjects: [viaOverride] }),
      ).not.toThrow();

      const viaExtracted = resolveFigureSubject({
        entry,
        prior: baseline,
        extracted: figureExtractAnswerSchema.parse({
          subjects: [{ name: "Nora", intimate: { nipples: { shape: nippleShape } } }],
        }).subjects[0],
      });
      expect(viaExtracted.spec.intimate.nipples.shape).toBe(nippleShape);
      expect(() =>
        figureProfileWriteSchema.parse({ appearanceHash: hashV2, subjects: [viaExtracted] }),
      ).not.toThrow();
    }

    // Overriding only nippleShape preserves explicit extracted dimensions across direct resolve and rebind,
    // while clearing inversion when switching away from inverted.
    const dimsExtracted = figureExtractAnswerSchema.parse({
      subjects: [
        {
          name: "Nora",
          intimate: {
            nipples: {
              shape: "saucer",
              areolaScale: 1.6,
              papillaScale: 1.45,
              papillaWidth: 1.25,
              montgomery: 0.82,
              firmness: 0.32,
            },
          },
        },
      ],
    }).subjects[0];
    expect(dimsExtracted).toBeDefined();
    const shapeOnlyOverride = resolveFigureSubject({
      entry,
      prior: baseline,
      extracted: dimsExtracted,
      overrides: { intimate: { nippleShape: "petite" } },
    });
    expect(shapeOnlyOverride.spec.intimate.nipples).toMatchObject({
      shape: "petite",
      areolaScale: 1.6,
      papillaScale: 1.45,
      papillaWidth: 1.25,
      montgomery: 0.82,
      firmness: 0.32,
    });
    const reboundDims = rebindProfileToSheet(
      {
        characterId: entry.id,
        appearanceHash: hashV2,
        subjects: [{ ...shapeOnlyOverride, version: 4 }],
        revision: 1,
        updatedAt: 1,
      },
      [entry],
      hashV2,
    );
    expect(reboundDims.profile.subjects[0]?.spec.intimate.nipples).toMatchObject({
      shape: "petite",
      areolaScale: 1.6,
      papillaScale: 1.45,
      papillaWidth: 1.25,
    });
    const invExtracted = figureExtractAnswerSchema.parse({
      subjects: [
        {
          name: "Nora",
          intimate: { nipples: { shape: "inverted", inversion: 0.9, areolaScale: 1.5 } },
        },
      ],
    }).subjects[0];
    expect(invExtracted).toBeDefined();
    const clearedInv = resolveFigureSubject({
      entry,
      prior: baseline,
      extracted: invExtracted,
      overrides: { intimate: { nippleShape: "classic" } },
    });
    expect(clearedInv.spec.intimate.nipples.shape).toBe("classic");
    expect(clearedInv.spec.intimate.nipples.inversion).toBe(0);
    expect(clearedInv.spec.intimate.nipples.areolaScale).toBe(1.5);

    // Local-only card dimensions (without LLM extraction, or with partial extraction) also survive shape-only edits & rebind.
    const wideCardEntry = makeEntry("cccccccc-cccc-4ccc-8ccc-ccccccccccc4", "Lina", "female", {
      height: "167cm",
      weight: "58kg",
      breasts: "EU 75C, flat nipples with wide areolas",
    });
    const wideCardHash = figureAppearanceHash([wideCardEntry], ["Subject"]);
    const localShapeEdit = resolveFigureSubject({
      entry: wideCardEntry,
      overrides: { intimate: { nippleShape: "petite" } },
      newSeed: () => 4242,
    });
    expect(localShapeEdit.spec.intimate.nipples.shape).toBe("petite");
    expect(localShapeEdit.spec.intimate.nipples.areolaScale).toBeGreaterThan(1.25);
    const localRebound = rebindProfileToSheet(
      {
        characterId: wideCardEntry.id,
        appearanceHash: wideCardHash,
        subjects: [{ ...localShapeEdit, version: 4 }],
        revision: 1,
        updatedAt: 1,
      },
      [wideCardEntry],
      wideCardHash,
    );
    expect(localRebound.profile.subjects[0]?.spec.intimate.nipples.shape).toBe("petite");
    expect(localRebound.profile.subjects[0]?.spec.intimate.nipples.areolaScale).toBeGreaterThan(
      1.25,
    );
    const partialExtracted = figureExtractAnswerSchema.parse({
      subjects: [{ name: "Lina", intimate: { nipples: { shape: "saucer", papillaScale: 1.45 } } }],
    }).subjects[0];
    expect(partialExtracted).toBeDefined();
    const partialShapeEdit = resolveFigureSubject({
      entry: wideCardEntry,
      extracted: partialExtracted,
      overrides: { intimate: { nippleShape: "petite" } },
      newSeed: () => 4242,
    });
    expect(partialShapeEdit.spec.intimate.nipples.shape).toBe("petite");
    expect(partialShapeEdit.spec.intimate.nipples.areolaScale).toBeGreaterThan(1.25);
    expect(partialShapeEdit.spec.intimate.nipples.papillaScale).toBe(1.45);

    // Partial extraction omitting inversion grade retains the locally parsed Grade III grade across resolve & rebind.
    const deepInvEntry = makeEntry("cccccccc-cccc-4ccc-8ccc-ccccccccccc5", "Vera", "female", {
      height: "168cm",
      weight: "59kg",
      breasts: "EU 75C, deeply inverted nipples",
    });
    const deepInvHash = figureAppearanceHash([deepInvEntry], ["Subject"]);
    const invShapeOnly = figureExtractAnswerSchema.parse({
      subjects: [{ name: "Vera", intimate: { nipples: { shape: "inverted" } } }],
    }).subjects[0];
    expect(invShapeOnly).toBeDefined();
    const resolvedDeepInv = resolveFigureSubject({
      entry: deepInvEntry,
      extracted: invShapeOnly,
      newSeed: () => 5151,
    });
    expect(resolvedDeepInv.spec.intimate.nipples.shape).toBe("inverted");
    expect(resolvedDeepInv.spec.intimate.nipples.inversion).toBeGreaterThan(0.85);
    const reboundDeepInv = rebindProfileToSheet(
      {
        characterId: deepInvEntry.id,
        appearanceHash: deepInvHash,
        subjects: [{ ...resolvedDeepInv, version: 4 }],
        revision: 1,
        updatedAt: 1,
      },
      [deepInvEntry],
      deepInvHash,
    );
    expect(reboundDeepInv.profile.subjects[0]?.spec.intimate.nipples.inversion).toBeGreaterThan(
      0.85,
    );

    // Partial LLM extraction supplying inversion without repeating shape promotes shape to inverted,
    // while explicit non-inverted shape or user lock clears inversion to 0.
    const plainEntry = makeEntry("cccccccc-cccc-4ccc-8ccc-ccccccccccc6", "Tessa", "female", {
      height: "168cm",
      weight: "59kg",
      breasts: "EU 75C",
    });
    const invOnlyExtract = figureExtractAnswerSchema.parse({
      subjects: [{ name: "Tessa", intimate: { nipples: { inversion: 0.85 } } }],
    }).subjects[0];
    if (!invOnlyExtract) throw new Error("Missing parsed inversion extraction");
    const promotedInv = resolveFigureSubject({
      entry: plainEntry,
      extracted: invOnlyExtract,
      newSeed: () => 5152,
    });
    expect(promotedInv.spec.intimate.nipples.shape).toBe("inverted");
    expect(promotedInv.spec.intimate.nipples.inversion).toBeCloseTo(0.85, 5);
    const lockedOverInvOnly = resolveFigureSubject({
      entry: plainEntry,
      extracted: invOnlyExtract,
      overrides: { intimate: { nippleShape: "classic" } },
      newSeed: () => 5152,
    });
    expect(lockedOverInvOnly.spec.intimate.nipples.shape).toBe("classic");
    expect(lockedOverInvOnly.spec.intimate.nipples.inversion).toBe(0);

    // Explicit inversion: 0 without shape rules out inverted fallback (even on seed 1 which rolls 0.97887).
    const zeroInvExtract = figureExtractAnswerSchema.parse({
      subjects: [{ name: "Tessa", intimate: { nipples: { inversion: 0 } } }],
    }).subjects[0];
    const resolvedZeroInv = resolveFigureSubject({
      entry: plainEntry,
      extracted: zeroInvExtract,
      newSeed: () => 1,
    });
    expect(resolvedZeroInv.spec.intimate.nipples.shape).not.toBe("inverted");
    expect(resolvedZeroInv.spec.intimate.nipples.inversion).toBe(0);

    // nipplesPending marks pre-v5 extracted readings incomplete and cannot be supplied by the model.
    expect(
      hasFigureExtraction({
        ...promotedInv,
        extracted: { ...invOnlyExtract, nipplesPending: true },
      }),
    ).toBe(false);
    const strippedPending = figureExtractAnswerSchema.parse(
      clampFigureExtractAnswer({
        subjects: [
          { name: "Tessa", nipplesPending: true, intimate: { nipples: { shape: "puffy" } } },
        ],
      }),
    );
    expect(strippedPending.subjects[0]?.nipplesPending).toBeUndefined();

    // Current extraction prompt defines all 10 nipple shapes and relative scale anchors while v4 stays intact.
    const currentPrompt = figureExtractInstructions();
    expect(currentPrompt).toContain('"hipBreadth"');
    expect(figureExtractInstructionsV5()).not.toContain('"hipBreadth"');
    const appearance = "Broad hips with a flatter seat.";
    const v5Hash = sha256Hex(
      figureAppearanceInput([entry], ["Subject"], appearance, figureExtractInstructionsV5()),
    );
    expect(matchesFigureAppearanceHash(v5Hash, [entry], ["Subject"], appearance)).toBe(true);
    expect(matchesFigureAppearanceHash(v5Hash, [entry], ["Subject"], "Narrow hips.")).toBe(false);
    for (const token of [
      '"petite" (tiny/button)',
      '"broad" (thick/wide/bulbous papilla)',
      '"conical" (tapered/pointed cone)',
      '"bumpy" (prominent Montgomery glands/pebbled)',
      '"saucer" (very wide silver-dollar areola)',
      '"areolaScale" (0.55..1.75, relative diameter, 1=typical)',
      '"papillaScale" (0.55..1.75, relative height, 1=typical)',
      '"papillaWidth" (0.65..1.55, relative width, 1=typical)',
      '"inversion" (0 none, 0.4 mild/grade I, 0.7 moderate/grade II, 0.95 deep/grade III)',
    ]) {
      expect(currentPrompt).toContain(token);
    }
    expect(currentPrompt).not.toContain("1=38mm");
    expect(figureExtractInstructionsV4()).not.toContain('"saucer"');

    // Legacy v4 profiles missing the 6 new nipple fields parse safely and migrate cleanly without re-running the LLM.
    const v4Hash = sha256Hex(
      figureAppearanceInput([entry], ["Subject"], "", figureExtractInstructionsV4()),
    );
    expect(matchesFigureAppearanceHash(v4Hash, [entry], ["Subject"])).toBe(true);
    const {
      puffiness: _p,
      borderSoftness: _b,
      firmness: _f,
      asymmetry: _a,
      texture: _t,
      inversion: _i,
      ...v4Nipples
    } = baseline.spec.intimate.nipples;
    const parsedV4 = figureSubjectProfileSchema.parse({
      ...baseline,
      version: 4,
      spec: { ...baseline.spec, intimate: { ...baseline.spec.intimate, nipples: v4Nipples } },
    });
    expect(parsedV4.spec.intimate.nipples.firmness).toBe(0.54);
    expect(parsedV4.spec.intimate.nipples.borderSoftness).toBe(0.42);
    const upgradedV4 = rebindProfileToSheet(
      {
        characterId: entry.id,
        appearanceHash: v4Hash,
        subjects: [parsedV4],
        revision: 1,
        updatedAt: 1,
      },
      [entry],
      hashV2,
    );
    expect(upgradedV4.changed).toBe(true);
    expect(upgradedV4.profile.subjects[0]?.version).toBe(FIGURE_PROFILE_VERSION);

    // A mild shape descriptor must not erase a saved model estimate
    // supported by explicit size evidence in the cast.
    for (const [build, appearance] of [
      ["grande et corpulente", ""],
      ["soft, overweight build", "A curvy build."],
    ] as const) {
      const large = makeEntry("cccccccc-cccc-4ccc-8ccc-ccccccccccc3", "Sky", "female", {
        height: "170cm",
        build,
      });
      const largeReading = resolveFigureSubject({
        entry: large,
        extracted: { name: "Sky", bmi: 33 },
      });
      const refit = rebindProfileToSheet(
        {
          characterId: "cccccccc-cccc-4ccc-8ccc-ccccccccccc9",
          appearanceHash: figureAppearanceHashV2([large], ["Subject"]),
          subjects: [{ ...largeReading, version: 2 }],
          revision: 1,
          updatedAt: 1,
        },
        [large],
        figureAppearanceHash([large], ["Subject"], appearance),
        { appearance, legacyExtraction: false },
      );
      expect(refit.profile.subjects[0]).toMatchObject({
        version: FIGURE_PROFILE_VERSION,
        seed: largeReading.seed,
        spec: { height: 170, weight: 95 },
      });
    }

    // Rebinding a genuine v1 subject missing `butt` and `firmness` upgrades it once from its anchor + saved extraction.
    const flatEntry = makeEntry("cccccccc-cccc-4ccc-8ccc-ccccccccccc2", "Sora", "female", {
      height: "166cm",
      weight: "56kg",
      breasts: "EU 75C, perky",
      ass: "flat glutes",
    });
    const fullV2 = resolveFigureSubject({
      entry: flatEntry,
      extracted: figureExtractAnswerSchema.parse({ subjects: [{ name: "Sora", heightCm: 180 }] })
        .subjects[0],
    });
    const { butt: _omitButt, breasts, ...restIntimate } = fullV2.spec.intimate;
    const { firmness: _omitFirmness, ...v1Breasts } = breasts;
    const v1Subject = figureSubjectProfileSchema.parse({
      ...fullV2,
      version: 1,
      spec: { ...fullV2.spec, intimate: { ...restIntimate, breasts: v1Breasts } },
    });
    expect(v1Subject.spec.intimate.butt.shape).toBe("round");
    const flatHashV1 = figureAppearanceHashV1([flatEntry], ["Subject"]);
    const flatHashV2 = figureAppearanceHash([flatEntry], ["Subject"]);
    const upgraded = rebindProfileToSheet(
      {
        characterId: "cccccccc-cccc-4ccc-8ccc-ccccccccccc9",
        appearanceHash: flatHashV1,
        subjects: [v1Subject],
        revision: 1,
        updatedAt: 1,
      },
      [flatEntry],
      flatHashV2,
    );
    expect(upgraded.changed).toBe(true);
    expect(upgraded.profile.appearanceHash).toBe(flatHashV2);
    expect(upgraded.profile.subjects[0]?.version).toBe(FIGURE_PROFILE_VERSION);
    expect(upgraded.profile.subjects[0]?.spec.height).toBe(180);
    expect(upgraded.profile.subjects[0]?.spec.intimate.butt.shape).toBe("flat");
    expect(upgraded.profile.subjects[0]?.spec.intimate.butt.projection).toBeLessThan(0.75);
    expect(upgraded.profile.subjects[0]?.spec.intimate.breasts.firmness).toBeGreaterThan(0.75);
  });
});
