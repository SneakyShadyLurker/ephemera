import { describe, expect, it } from "vitest";
import { type CastAnchor, type CastSheetEntry, emptyCastAnchor } from "../cast/index.ts";
import { figureCardAppearance } from "./appearance.ts";
import {
  clampFigureExtractAnswer,
  duplicateExtractedNames,
  type FigureProfile,
  type FigureUserOverrides,
  figureAppearanceHash,
  figureAppearanceHashV2,
  figureExtractAnswerSchema,
  figureProfileWriteSchema,
  figureSource,
  figureSubjectProfileSchema,
  matchExtractedSubjects,
  mergeUserOverrides,
  profileToFigureSpec,
  readFigureModelAnswer,
  rebindProfileToSheet,
  reconcilePriorSubjects,
  remapJobExtractions,
  resolveFigureSubject,
  sha256Hex,
} from "./profile.ts";
import { figureExtractInstructionsBeforeLargeVolumes } from "./prompt.ts";
import { breastVolumeFor, FIGURE_PROFILE_VERSION } from "./spec.ts";

const entryOf = (
  id: number,
  name: string,
  looks: Partial<CastAnchor> = {},
  gender: CastAnchor["gender"] = "female",
): CastSheetEntry => ({
  id: `${id}1111111-1111-4111-8111-111111111111`,
  role: "principal",
  anchor: { ...emptyCastAnchor(name, gender), ...looks },
  aka: [],
});
const profileOf = (
  subjects: FigureProfile["subjects"],
  appearanceHash = "a".repeat(64),
): FigureProfile => ({
  characterId: "11111111-1111-4111-8111-111111111111",
  appearanceHash,
  subjects,
  revision: 1,
  updatedAt: 1,
});
const tags = ["Subject"];

describe("the reading of a card", () => {
  it("takes the appearance block of a single Subject alone", () => {
    const entry = entryOf(1, "Rae");
    const block = "<appearance>  Waist 60cm.  </appearance>";
    const card = { tags, description: `<rae>${block}<personality>calm</personality></rae>` };
    expect(figureCardAppearance(card, [entry])).toBe("Waist 60cm.");
    for (const description of [block + block, "<appearance>Waist 60cm."])
      expect(figureCardAppearance({ ...card, description }, [entry])).toBe("");
    expect(figureCardAppearance({ ...card, tags: ["Multiple Subjects"] }, [entry])).toBe("");
    expect(figureCardAppearance(card, [entry, entry])).toBe("");
  });

  it("is due again when a look changes, not for a new name or temper", () => {
    const hash = (looks: Partial<CastAnchor>, name = "Elin Varga", kind = tags) =>
      figureAppearanceHash([entryOf(1, name, { hair: "long brown hair", ...looks })], kind);
    expect(hash({ personality: "warm", relationship: "married" }, "Elin Kovács")).toBe(hash({}));
    expect(hash({ hair: "short silver bob" })).not.toBe(hash({}));
    expect(hash({}, "Elin Varga", ["Multiple Subjects"])).not.toBe(hash({}));
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("keeps the usable numbers of a model's answer, within what a body can have", () => {
    const answer = {
      subjects: [
        {
          name: "Elin",
          heightCm: 290,
          weightKg: 60,
          proportions: { shoulders: 9, thighs: 0.7 },
          skin: { tone: 2.5, tintHex: "not-a-hex" },
          nipplesPending: true,
          extra: "ignored",
        },
      ],
    };
    expect(figureExtractAnswerSchema.parse(clampFigureExtractAnswer(answer)).subjects).toEqual([
      {
        name: "Elin",
        heightCm: 205,
        weightKg: 60,
        proportions: { shoulders: 2, thighs: 0.7 },
        skin: { tone: 1 },
      },
    ]);
  });

  it("refuses a figure when the model reads anybody of the card as under age", () => {
    const elin = { ...entryOf(1, "Elin Varga"), aka: ["Elle"] };
    const group = [elin, entryOf(2, "Teodor Varga", {}, "male")];
    const read = (cast: CastSheetEntry[], ...subjects: { name: string; age: unknown }[]) =>
      readFigureModelAnswer({ subjects }, cast);
    // `null` refuses the card. `undefined` is an answer nobody can use, and asks again.
    expect(read([elin], { name: "Élin", age: 14 })).toBeNull();
    expect(read([elin], { name: "Elin Varga", age: "17-20" })).toBeNull();
    expect(read([elin], { name: "Elin Varga", age: 29 }, { name: "ÉLLE", age: 14 })).toBeNull();
    expect(read(group, { name: "Elin", age: 14 }, { name: "Teodor", age: 34 })).toBeNull();
    expect(read([elin], { name: "Elin Varga", age: "unknown" })).toBeUndefined();
    expect(readFigureModelAnswer(null)).toBeUndefined();
    // Somebody the cast does not know says nothing about it.
    expect(read([elin], { name: "Anna Varga", age: 6 })).toEqual({ subjects: [] });
    expect(read([elin], { name: "Elin Varga", age: "late twenties" })).toMatchObject({
      subjects: [{ age: 28 }],
    });
  });
});

describe("one person's figure", () => {
  const entry = entryOf(1, "Elin Varga", {
    age: "29",
    height: "168cm",
    weight: "60kg",
    build: "90-60-90 cm",
    breasts: "EU 75D, teardrop",
    hair: "long curly blonde hair",
  });

  it("only keeps cropped sides on long hair when the card specifies a trim", () => {
    for (const [hair, sides] of [
      ["dark brown hair", 0.45],
      ["shaved sides", 0.012],
    ] as const) {
      const subject = entryOf(2, "Rowan", { hair }, "male");
      const reading = resolveFigureSubject({
        entry: subject,
        extracted: { name: subject.anchor.name, hair: { lengthM: 0.45 } },
      });
      expect(reading.spec.hair).toMatchObject({ length: 0.45, sides });
    }
  });

  it("keeps palette locks through cuts and rereads and releases them independently", () => {
    const [extracted] = figureExtractAnswerSchema.parse(
      clampFigureExtractAnswer({
        subjects: [
          {
            name: entry.anchor.name,
            eyes: {
              innerHex: "00ff00",
              outerHex: "008800",
              rightInnerHex: "0000ff",
              rightOuterHex: "000044",
            },
            hair: {
              style: "French twist",
              tie: "loose",
              condition: "Breezy",
              lengthM: 0.72,
              diameter: 120,
              oil: 0.35,
              charge: 0.4,
              rootHex: "ff0000",
              tipHex: "00ff00",
            },
          },
        ],
      }),
    ).subjects;
    const original = resolveFigureSubject({ entry, extracted });
    const measured = {
      ...entry,
      anchor: { ...entry.anchor, hair: "48 cm black hair, 3 mm sides" },
    };
    for (const style of ["Side part", "French braid"] as const) {
      const reading = resolveFigureSubject({
        entry: measured,
        extracted: { name: entry.anchor.name, hair: { style } },
      });
      expect(reading.spec.hair).toMatchObject({ style, length: 0.48, sides: 0.003 });
    }
    expect(original.spec.eyes).toMatchObject({ inner: [0, 1, 0], right: { inner: [0, 0, 1] } });
    const uniform = resolveFigureSubject({
      entry: { ...entry, anchor: { ...entry.anchor, hair: "70 cm black hair" } },
      extracted: {
        name: entry.anchor.name,
        hair: { style: "French braid" },
        eyes: { innerHex: "0000ff", rightInnerHex: "0000ff" },
      },
    });
    expect(uniform.spec.eyes).toEqual({ inner: [0, 0, 1], outer: [0, 0, 1] });
    expect(uniform.spec.hair.sides).toBe(uniform.spec.hair.length);
    expect(original.spec.hair).toMatchObject({
      style: "French twist",
      tie: "bun",
      length: 0.72,
      sides: 0.72,
      condition: "Breezy",
      dressing: { diameter: 115, oil: 0.35, charge: 0.4 },
    });
    const overrides: FigureUserOverrides = {
      hairColour: { root: [0, 0, 0], tip: [1, 1, 1] },
      eyeColour: { inner: [1, 0, 0], outer: [0, 0, 0] },
    };
    const prior = resolveFigureSubject({ entry, extracted, prior: original, overrides });
    const edited = resolveFigureSubject({
      entry,
      extracted,
      prior,
      overrides: mergeUserOverrides(prior.overrides, {
        hairstyle: "Bob",
        hair: { dressing: { charge: 0 } },
      }),
    });
    const fitted = profileToFigureSpec(figureSubjectProfileSchema.parse(edited));
    expect(fitted.hair).toMatchObject({
      ...overrides.hairColour,
      style: "Bob",
      dressing: { diameter: 115, oil: 0.35, charge: 0 },
    });
    expect(fitted.eyes).toEqual(overrides.eyeColour);
    const reset = resolveFigureSubject({
      entry,
      extracted,
      prior: edited,
      overrides: mergeUserOverrides(edited.overrides, { eyeColour: null, hairColour: null }),
    });
    expect(reset.spec.eyes).toEqual(original.spec.eyes);
    expect(reset.spec.hair).toMatchObject({
      root: [1, 0, 0],
      tip: [0, 1, 0],
      style: "Bob",
      dressing: { charge: 0 },
    });
    expect(reset.seed).toBe(original.seed);
  });

  it("takes a model's reading over the cast's, and the user's edits over both", () => {
    const extracted = {
      name: "Elin Varga",
      heightCm: 170,
      waistCm: 62,
      proportions: { shoulders: -0.6, legRatio: 1.2 },
      face: { noseWidth: -1.6 },
    };
    const read = resolveFigureSubject({ entry, extracted, newSeed: () => 987 });
    expect(read).toMatchObject({
      seed: 987,
      spec: {
        height: 170,
        girths: { waist: 62, hips: 90, exact: true },
        proportions: { shoulders: -0.6, legRatio: 1.2 },
      },
    });

    const corrected = resolveFigureSubject({
      entry: { ...entry, anchor: { ...entry.anchor, build: "waist 48 cm, hips 94 cm" } },
      overrides: { waistCm: 78 },
    });
    expect(corrected.spec.girths).toEqual({ waist: 78, hips: 94, exact: true });

    const overrides = mergeUserOverrides(undefined, {
      height: 175,
      hairstyle: "High ponytail",
      face: { browArch: 0, noseWidth: 0.3 },
      proportions: { shoulders: 0.8 },
    });
    // A new name, a new reading: the edits and the person stay.
    const renamed = { ...entry, anchor: { ...entry.anchor, name: "Elin Holt" } };
    const edited = resolveFigureSubject({ entry: renamed, extracted, prior: read, overrides });
    const again = resolveFigureSubject({
      entry: renamed,
      extracted: { ...extracted, heightCm: 171 },
      prior: edited,
      newSeed: () => 5,
    });
    expect(again).toMatchObject({
      seed: 987,
      overrides,
      spec: {
        height: 175,
        proportions: { shoulders: 0.8, legRatio: 1.2 },
        face: { browArch: 0, noseWidth: 0.3 },
        hair: { style: "High ponytail", tie: "ponytail", curl: read.spec.hair.curl },
      },
    });
    expect(again.facts.find(({ key }) => key === "height")?.from).toBe("user");

    const styled = mergeUserOverrides(overrides, {
      hair: {
        length: 0.45,
        curl: 0.3,
        dressing: {
          diameter: 64,
          tieY: -12,
          strokes: [
            { tool: "release", root: [60, 33, 54], pull: [10, -30, 0], strength: 0.7, radius: 18 },
          ],
        },
      },
      proportions: { underbustGirth: 77 },
    });
    const dressed = resolveFigureSubject({ entry, prior: again, overrides: styled });
    expect(resolveFigureSubject({ entry: renamed, prior: dressed, extracted })).toMatchObject({
      seed: 987,
      spec: { hair: styled.hair },
    });
    for (const dressing of [{}, { strokes: [] }]) {
      expect(mergeUserOverrides(styled, { hair: { dressing } }).hair).toEqual({
        length: 0.45,
        curl: 0.3,
      });
    }
    const shaved = mergeUserOverrides(styled, { hairstyle: "Shaved" });
    expect(resolveFigureSubject({ entry, overrides: shaved }).spec.hair.length).toBe(0);
    const restyled = mergeUserOverrides(styled, { hairstyle: "Bob", hair: { curl: 0.52 } });
    expect(restyled.hair).toEqual({ curl: 0.52 });
    const cropped = resolveFigureSubject({
      entry,
      overrides: mergeUserOverrides(restyled, { hair: { length: 0.13 } }),
    });
    expect(cropped.spec.hair).toMatchObject({ length: 0.13, sides: 0.13 });
    expect(cropped.overrides?.hair?.sides).toBeUndefined();
    const longer = resolveFigureSubject({
      entry,
      prior: cropped,
      overrides: mergeUserOverrides(cropped.overrides, { hair: { length: 0.4 } }),
    });
    expect(profileToFigureSpec(longer).hair).toMatchObject({ length: 0.4, sides: 0.25 });
    const twists = resolveFigureSubject({
      entry: { ...entry, anchor: { ...entry.anchor, hair: "short microlocs" } },
      extracted: { name: entry.anchor.name, hair: { locks: true } },
    });
    expect(profileToFigureSpec(twists).hair).toMatchObject({ length: 0.14, locks: true });
    const rows = resolveFigureSubject({
      entry: { ...entry, anchor: { ...entry.anchor, hair: "short black cornrows" } },
      extracted: { name: entry.anchor.name, hair: { lengthM: 0.05 } },
    });
    expect(profileToFigureSpec(rows).hair).toMatchObject({
      length: 0.24,
      style: "Cornrows",
      locks: true,
    });
    for (const hairstyle of ["Cornrows", "Locs", "Box braids", "Top knot"] as const) {
      const short = resolveFigureSubject({
        entry,
        overrides: { hairstyle, hair: { length: 0.01 } },
      });
      const loose = profileToFigureSpec(short, entry.anchor.hair).hair;
      expect(loose.style).toBeUndefined();
      expect(loose).toMatchObject({ length: 0.01, sides: 0.01, locks: false, tie: "loose" });
      expect(short.facts.find((fact) => fact.key === "hair")?.value).not.toContain(hairstyle);
      expect(
        resolveFigureSubject({
          entry,
          prior: short,
          overrides: mergeUserOverrides(short.overrides, { hair: { length: 0.3 } }),
        }).spec.hair.style,
      ).toBe(hairstyle);
    }
    const partly = mergeUserOverrides(styled, {
      hairstyle: null,
      face: { noseWidth: null },
      proportions: { underbustGirth: null },
    });
    expect(partly).toEqual({ height: 175, face: { browArch: 0 }, proportions: { shoulders: 0.8 } });
    const reset = resolveFigureSubject({
      entry: renamed,
      extracted,
      prior: again,
      overrides: null,
    });
    expect(reset.overrides).toBeUndefined();
    expect(reset.spec).toEqual(read.spec);
  });

  it.each([
    ["the card's own volume", "", { statedBreastMl: 840 }, 840],
    ["a stated nothing", "", { statedBreastMl: 0 }, 0],
    ["the card's cup over a model's volume", "", { cupSize: "UK 34FF", breastMl: 920 }, 1100],
    [
      "a cup beside an implant's dose",
      "UK 34GG with 800 cc implants.",
      { statedBreastMl: 800 },
      1560,
    ],
  ])("holds %s", (_, appearance, reading, ml) => {
    const extracted = { name: "Elin Varga", ...reading };
    expect(resolveFigureSubject({ entry, appearance, extracted }).spec.breast).toBe(ml);
  });

  it("drops the bust tape an edited volume contradicts, unless the tape was edited too", () => {
    const extracted = { name: "Elin Varga", bustCm: 105 };
    const tape = (overrides?: FigureUserOverrides) =>
      resolveFigureSubject({ entry, extracted, overrides }).spec.proportions.bustGirth;
    expect(tape()).toBe(105);
    expect(tape({ breast: 350 })).toBeNull();
    expect(tape({ breast: 350, proportions: { bustGirth: 96 } })).toBe(96);
  });

  it("keeps separate chest profiles through storage and a later pair edit", () => {
    const appearance =
      "Pale pink nipples. Her left breast is round, firm, with a puffy nipple. " +
      "Her right breast is conical and has an inverted nipple. The left breast measures 540 mL and the right breast 380 mL.";
    const input = {
      entry,
      appearance,
      extracted: {
        name: entry.anchor.name,
        statedBreastMl: 540,
        intimate: {
          breasts: { shape: "full" as const },
          nipples: { shape: "inverted" as const, areolaScale: 1.55, puffiness: 0.1 },
        },
      },
    };
    const prior = figureSubjectProfileSchema.parse(resolveFigureSubject(input));
    expect(prior.spec.intimate).toMatchObject({
      breasts: { left: { shape: "round" }, right: { shape: "conical" } },
      nipples: {
        left: { shape: "puffy", areolaScale: 1.55, pigmentShift: -0.68 },
        right: { shape: "inverted", areolaScale: 1.55, pigmentShift: -0.68 },
      },
    });
    expect(prior.spec.intimate.nipples.left?.puffiness).toBeGreaterThan(0.8);
    const adjusted = figureSubjectProfileSchema.parse(
      resolveFigureSubject({
        ...input,
        prior,
        overrides: {
          intimate: { breastFirmness: 0.21, nippleAsymmetry: -0.07, nippleTexture: 0.87 },
        },
      }),
    );
    expect(adjusted.spec.intimate).toMatchObject({
      breasts: {
        measuredLeftShare: prior.spec.intimate.breasts.measuredLeftShare,
        left: { shape: "round", firmness: 0.21 },
        right: { shape: "conical", firmness: 0.21 },
      },
      nipples: {
        asymmetry: -0.07,
        left: { shape: "puffy", texture: 0.87 },
        right: { shape: "inverted", texture: 0.87 },
      },
    });
    const edited = resolveFigureSubject({
      ...input,
      prior,
      overrides: { intimate: { breastShape: "perky" } },
    });
    expect(edited.spec.intimate.breasts).toMatchObject({ shape: "perky" });
    expect(edited.spec.intimate.breasts.right).toBeUndefined();
    expect(edited.spec.intimate.nipples).toEqual(prior.spec.intimate.nipples);
    expect(edited.spec.breast).toBe(460);
    expect(breastVolumeFor(edited.spec.breast, edited.spec.intimate.breasts, 1)).toBeCloseTo(540);
    expect(breastVolumeFor(edited.spec.breast, edited.spec.intimate.breasts, -1)).toBeCloseTo(380);
    const balanced = resolveFigureSubject({
      ...input,
      prior,
      overrides: { intimate: { breastLeftShare: 0.55 } },
    });
    expect(balanced.facts.find((fact) => fact.key === "bust")).toMatchObject({
      value: "Left 506 mL · right 414 mL",
      from: "user",
    });
  });

  it("changes a shape without losing the sizes that were read", () => {
    const extracted = {
      name: "Elin Varga",
      intimate: {
        nipples: { shape: "inverted" as const, inversion: 0.9, areolaScale: 1.5, puffiness: 0.1 },
      },
    };
    const mixed = resolveFigureSubject({
      entry,
      appearance: "Left nipple inverted, right areola wide.",
      extracted,
    });
    expect(mixed.spec.intimate.nipples).toMatchObject({
      left: { shape: "inverted", inversion: 0.9 },
      right: { shape: "saucer", inversion: 0 },
    });
    const { nipples } = resolveFigureSubject({
      entry,
      extracted,
      overrides: mergeUserOverrides(
        { intimate: { nippleInversion: 0.72 } },
        { intimate: { nippleShape: "classic" } },
      ),
    }).spec.intimate;
    expect(nipples).toMatchObject({ shape: "classic", inversion: 0, areolaScale: 1.5 });
    const puffy = { intimate: { nippleShape: "puffy" as const } };
    expect(
      resolveFigureSubject({ entry, extracted, overrides: puffy }).spec.intimate.nipples.puffiness,
    ).toBeGreaterThan(0.8);
    const manual = mergeUserOverrides({ intimate: { nipplePuffiness: 0.12 } }, puffy);
    expect(
      resolveFigureSubject({ entry, extracted, overrides: manual }).spec.intimate.nipples,
    ).toMatchObject({ shape: "puffy", puffiness: 0.12, areolaScale: 1.5 });
  });

  it("lets the card's own words for a part win over the model, and the user over the card", () => {
    const input = {
      entry,
      appearance: "An innie navel, full lips and dangling inner lips. A butterfly tattoo.",
      extracted: { name: "Elin Varga", intimate: { vulva: { shape: "closed" as const } } },
    };
    const shape = (more: object = {}) =>
      resolveFigureSubject({ ...input, ...more }).spec.intimate.vulva.shape;
    expect(shape()).toBe("curtain");
    expect(shape({ appearance: "Her sister has dangling labia. A butterfly tattoo." })).toBe(
      "closed",
    );
    expect(shape({ overrides: { intimate: { vulvaShape: "tulip" } } })).toBe("tulip");
  });

  it("keeps card size and measurements when selecting a seat shape", () => {
    const input = {
      entry: { ...entry, anchor: { ...entry.anchor, ass: "small" } },
      appearance: "She has a round bubblebutt.",
      extracted: {
        name: entry.anchor.name,
        intimate: { butt: { shape: "flat" as const, projection: 0.6 } },
      },
    };
    const { spec } = resolveFigureSubject(input);
    expect(spec.intimate.butt.shape).toBe("bubble");
    expect(spec.intimate.butt.projection).toBeGreaterThan(1);
    expect(spec.proportions.glutes).toBeLessThan(0);
    expect(spec.girths?.hips).toBe(90);
    const edited = resolveFigureSubject({
      ...input,
      extracted: { name: entry.anchor.name, intimate: { butt: { projection: 0.6 } } },
      overrides: { intimate: { buttShape: "pear" } },
    });
    expect(edited.spec.intimate.butt.shape).toBe("pear");
    expect(edited.spec.intimate.butt.projection).toBeGreaterThan(0.9);
    expect(edited.spec.girths).toEqual(spec.girths);
    const denied = resolveFigureSubject({
      ...input,
      appearance: "Her butt is not flat. She has no hip dips and no back dimples.",
    }).spec.intimate.butt;
    expect(denied.shape).not.toBe("flat");
    expect(denied.hipDip).toBeLessThanOrEqual(0.12);
    expect(denied.dimples).toBeLessThanOrEqual(0.14);
  });

  it("says what is drawn where a reading changes the card's colour", () => {
    const value = (hair: string, rootHex: string) =>
      resolveFigureSubject({
        entry: { ...entry, anchor: { ...entry.anchor, hair } },
        extracted: { name: "Elin Varga", hair: { rootHex } },
      }).facts.find(({ key }) => key === "hair")?.value;
    expect(value("long black hair", "#006600")?.toLowerCase()).toContain("green");
    expect(value("long pink hair", "#d97084")).toBe("long pink hair");
  });

  it("can always be stored, at the extremes of what a card or an edit asks for", () => {
    for (const subject of [
      resolveFigureSubject({
        entry: entryOf(1, "Maren", { height: "145cm", weight: "35kg", face: "very upturned nose" }),
      }),
      resolveFigureSubject({
        entry,
        extracted: { name: "Elin Varga", heightCm: 205, waistCm: 64 },
      }),
      resolveFigureSubject({
        entry,
        extracted: { name: "Elin Varga", statedBreastMl: 12_500.5, bustCm: 176 },
        overrides: { intimate: { breastShape: "asymmetric", buttShape: "vShape" } },
      }),
    ]) {
      const bmi = subject.spec.weight / (subject.spec.height / 100) ** 2;
      expect(bmi).toBeGreaterThanOrEqual(15);
      expect(bmi).toBeLessThanOrEqual(55);
      const write = { appearanceHash: "a".repeat(64), subjects: [subject] };
      expect(figureProfileWriteSchema.parse(write).subjects).toEqual([subject]);
    }
  });
});

describe("a saved figure", () => {
  it("is recognised by the readings of earlier versions, for the same card alone", () => {
    const entry = entryOf(1, "Nora", {
      height: "168cm",
      weight: "58kg",
      breasts: "EU 75D, teardrop",
    });
    // Digests that earlier releases stored for this very card.
    entry.id = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
    for (const stored of [
      "f2ac5accc4f4e1babf5c6c90eace0dc2a37ee7b42cb8db51519a1a82a38b6706",
      "d00fab3e0eaf3dd9c1ba11390289045c62d3d72e8029ee929e61d9d52ce7077d",
    ]) {
      expect(figureSource([entry], tags, "", stored)).toMatchObject({
        matches: true,
        legacyExtraction: true,
      });
      const other = { ...entry, anchor: { ...entry.anchor, weight: "70kg" } };
      expect(figureSource([other], tags, "", stored).matches).toBe(false);
    }
    const v8 = "00d72dfa0666060f657780216fa0fa56103ba544e4f6c80efa019baacfb26720";
    expect(figureSource([entry], tags, "", v8)).toMatchObject({
      matches: true,
      legacyExtraction: false,
      legacyPubicExtraction: false,
    });
    expect(figureSource([entry], tags, "A new cut.", v8).matches).toBe(false);
    // Pinned v6 pre-body-skin prompt digest stays current without triggering legacyExtraction.
    const v6Digest = "84b4d79ba0b839aa85909d1ccbaf0aa1ee88d1034497cfcff1868aed3b163da2";
    expect(figureSource([entry], tags, "", v6Digest)).toMatchObject({
      matches: true,
      legacyExtraction: false,
    });
    expect(figureSource([entry], tags, "changed appearance", v6Digest).matches).toBe(false);
  });

  it("gets back the measurements an earlier reading had clipped, under the user's edits", () => {
    const entry = entryOf(1, "Nora", { build: "bust 180 cm", breasts: "3,000 cc each" });
    const stored = figureAppearanceHashV2(
      [entry],
      tags,
      figureExtractInstructionsBeforeLargeVolumes(),
    );
    const saved = resolveFigureSubject({
      entry,
      extracted: { name: "Nora", statedBreastMl: 1600, bustCm: 165 },
    });
    for (const overrides of [{ age: 36 }, { age: 36, breast: 1700 }]) {
      const { profile } = rebindProfileToSheet(
        profileOf([{ ...saved, overrides }], stored),
        [entry],
        figureAppearanceHash([entry], tags),
      );
      expect(profile.subjects[0]).toMatchObject({
        seed: saved.seed,
        extracted: { statedBreastMl: 3000, bustCm: 180 },
        overrides,
        spec: { breast: overrides.breast ?? 3000 },
      });
    }
  });

  it("is read without the fields of later versions, and fitted anew once", () => {
    const entry = entryOf(1, "Sora", {
      height: "166cm",
      breasts: "EU 75C, perky",
      ass: "flat glutes",
    });
    const current = resolveFigureSubject({
      entry,
      extracted: { name: "Sora", heightCm: 180 },
      overrides: { face: { jawWidth: 0.6 } },
      portraitFace: { coefficients: Array.from({ length: 170 }, (_, i) => Math.sin(i)) },
    });
    const old = structuredClone(current) as unknown as {
      version: number;
      spec: Record<string, unknown> & {
        intimate: {
          butt?: object;
          breasts: { firmness?: number };
          nipples: { inversion?: number };
        };
      };
    };
    old.version = 1;
    delete old.spec.faceReference;
    delete old.spec.faceVariation;
    delete old.spec.intimate.butt;
    delete old.spec.intimate.breasts.firmness;
    delete old.spec.intimate.nipples.inversion;
    const saved = profileOf([figureSubjectProfileSchema.parse(old)]);
    const { profile, changed } = rebindProfileToSheet(saved, [entry]);
    expect(changed).toBe(true);
    expect(profile.subjects).toEqual([current]);
    expect(current.version).toBe(FIGURE_PROFILE_VERSION);
    expect(rebindProfileToSheet(profile, [entry]).changed).toBe(false);

    // Promoting a pre-v13 subject with a coarse legacy pubic extraction ("none" / "trimmed")
    // adopts the card's more specific explicit style and keeps it across later unrelated edits,
    // while a fresh extraction sharing a v12 prior for identity is never overwritten.
    for (const [genitals, expected] of [
      ["freshly shaved", "shaved"],
      ["shaved into a triangle", "triangle"],
      ["shaved except for a landing strip", "landingStrip"],
    ] as const) {
      const styledEntry = entryOf(2, "Nadia", { genitals });
      const v12Row = {
        ...resolveFigureSubject({
          entry: styledEntry,
          extracted: { name: "Nadia", pubic: "none" },
        }),
        version: 12,
      };
      const { profile: promoted } = rebindProfileToSheet(profileOf([v12Row]), [styledEntry]);
      expect(promoted.subjects[0]?.spec.pubic, genitals).toBe(expected);
      expect(promoted.subjects[0]?.extracted?.pubic, genitals).toBe(expected);
      const afterUnrelatedEdit = resolveFigureSubject({
        entry: styledEntry,
        extracted: promoted.subjects[0]?.extracted,
        prior: promoted.subjects[0],
        overrides: { height: 170 },
      });
      expect(afterUnrelatedEdit.spec.pubic, genitals).toBe(expected);
    }
    const changedEntry = entryOf(2, "Nadia", {
      genitals: "Previously waxed, now naturally hairless",
    });
    const v12Prior = {
      ...resolveFigureSubject({
        entry: entryOf(2, "Nadia", { genitals: "waxed" }),
        extracted: { name: "Nadia", pubic: "none" },
      }),
      version: 12,
    };
    const freshAfterChange = resolveFigureSubject({
      entry: changedEntry,
      extracted: { name: "Nadia", pubic: "none" },
      prior: v12Prior,
    });
    expect(freshAfterChange.spec.pubic).toBe("none");
    expect(freshAfterChange.extracted?.pubic).toBe("none");
  });

  it("keeps an edit an absolute value or a shift, as it was when it was made", () => {
    // Version 6 read "small" as a mouth measurement, so a saved mouth width replaced it.
    // A nose length nobody had read was a shift from the person's own.
    const entry = entryOf(1, "Rae", { face: "long nose, small mole above her lip" });
    const now = resolveFigureSubject({ entry, overrides: { face: { noseLength: 0 } } });
    const old = {
      ...now,
      version: 6,
      overrides: { face: { noseLength: 0, mouthWidth: 0.3 } },
      spec: { ...now.spec, face: { mouthWidth: 0.3 } },
    };
    const refit = resolveFigureSubject({ entry, prior: old });
    expect(profileToFigureSpec(refit).faceLocks).toEqual({ noseLength: 0 });
    expect(refit.spec.face.mouthWidth).toBe(0.3);
    const edited = resolveFigureSubject({
      entry,
      prior: refit,
      overrides: mergeUserOverrides(refit.overrides, { activity: 1.55 }),
    });
    expect(profileToFigureSpec(edited).faceLocks).toEqual({ noseLength: 0 });
    expect(edited.spec.face.mouthWidth).toBe(0.3);
  });

  it("clamps extracted body skin details, honors denials, merges overrides, and reads legacy v11 rows", () => {
    const entry = entryOf(1, "Sera", {
      face: "no facial scars",
      skin: "warm tan skin, no stretch marks and cellulite, flawless unblemished body, no bikini or one-piece tan lines",
    });
    const clamped = clampFigureExtractAnswer({
      subjects: [
        {
          name: "Sera",
          skin: {
            tone: 0.45,
            tanLines: "bikini",
            freckleZones: "body",
            moles: 1.8,
            stretchMarks: 0.9,
            cellulite: 0.8,
            blemishes: 0.7,
            sheen: 2.5,
            scars: 0.4,
          },
        },
      ],
    }) as { subjects: Array<{ skin?: Record<string, unknown> }> };
    expect(clamped.subjects[0]?.skin).toEqual({
      tone: 0.45,
      tanLines: "bikini",
      freckleZones: "body",
      moles: 1,
      stretchMarks: 0.9,
      cellulite: 0.8,
      blemishes: 0.7,
      sheen: 1,
      scars: 0.4,
    });
    const parsed = figureExtractAnswerSchema.parse(clamped);
    const resolved = resolveFigureSubject({
      entry,
      appearance: "Her facial skin has no acne and no scars.",
      extracted: parsed.subjects[0],
    });
    // Explicit "no bikini or one-piece tan lines" and coordinated "and" body denials resist
    // conflicting model values; "Her facial skin has no acne and no scars" does not suppress
    // extracted body scars.
    expect(resolved.spec.skin.tanLines).toBe("none");
    expect(resolved.spec.skin.stretchMarks).toBe(0);
    expect(resolved.spec.skin.cellulite).toBe(0);
    expect(resolved.spec.skin.blemishes).toBe(0);
    expect(resolved.spec.skin.scars).toBe(0.4);
    const shortsEntry = entryOf(2, "Mara", {
      skin: "No bikini tan lines but shorts tan lines on her thighs.",
    });
    expect(
      resolveFigureSubject({
        entry: shortsEntry,
        extracted: { name: "Mara", skin: { tanLines: "shorts" } },
      }).spec.skin.tanLines,
    ).toBe("shorts");
    expect(
      resolveFigureSubject({
        entry: shortsEntry,
        extracted: { name: "Mara", skin: { tanLines: "bikini" } },
      }).spec.skin.tanLines,
    ).toBe("shorts");
    // Overrides merge and apply cleanly; legacy v11 rows without new skin fields parse unchanged.
    const edited = resolveFigureSubject({
      entry,
      prior: resolved,
      extracted: parsed.subjects[0],
      overrides: mergeUserOverrides(resolved.overrides, {
        skin: { tanLines: "farmer", bodyHair: 0.75, sheen: -0.5 },
      }),
    });
    expect(edited.spec.skin.tanLines).toBe("farmer");
    expect(edited.spec.skin.bodyHair).toBe(0.75);
    expect(edited.spec.skin.sheen).toBe(-0.5);
    const legacyV11 = structuredClone(resolved) as Record<string, unknown>;
    legacyV11.version = 11;
    const legacySkin = (legacyV11.spec as Record<string, unknown>).skin as Record<string, unknown>;
    for (const k of [
      "tanLines",
      "freckleZones",
      "moles",
      "stretchMarks",
      "blemishes",
      "sheen",
      "scars",
    ]) {
      delete legacySkin[k];
    }
    expect(() => figureSubjectProfileSchema.parse(legacyV11)).not.toThrow();
  });
});

describe("a group's figures", () => {
  const elin = entryOf(1, "Elin", { height: "168cm", hair: "long dark brown hair" });
  const teodor = entryOf(2, "Teodor", { height: "185cm", hair: "short black hair" }, "male");
  const a = resolveFigureSubject({ entry: elin, overrides: { height: 174 }, newSeed: () => 111 });
  const b = resolveFigureSubject({ entry: teodor, newSeed: () => 222 });
  const seeds = (entries: CastSheetEntry[], prior = [a, b], same = true) =>
    reconcilePriorSubjects(entries, prior, same).map((subject) => subject?.seed);
  const as = (entry: CastSheetEntry, id: number, name: string) => ({
    ...entryOf(id, name),
    anchor: { ...entry.anchor, name },
  });

  it("stay with their bodies through new ids and names, also swapped ones", () => {
    expect(seeds([as(elin, 3, "Elena"), as(teodor, 4, "Teodor")])).toEqual([111, 222]);
    expect(seeds([as(elin, 3, "Teodor"), as(teodor, 4, "Mika")])).toEqual([111, 222]);
    // The first edit may have saved the second person alone.
    expect(seeds([as(elin, 3, "Teodor"), as(teodor, 4, "Mika")], [b])).toEqual([undefined, 222]);
    const { profile } = rebindProfileToSheet(profileOf([a, b]), [as(elin, 3, "Elena"), teodor]);
    expect(profile.subjects[0]).toMatchObject({ name: "Elena", overrides: { height: 174 } });
  });

  it("pass nothing on to somebody new", () => {
    const soren = entryOf(3, "Soren", { height: "176cm", hair: "curly red hair" }, "male");
    expect(seeds([elin, soren], [a, b], false)).toEqual([111, undefined]);
  });

  it("take no reading that names somebody twice", () => {
    const answers = [
      { name: "Elin", heightCm: 145 },
      { name: "Elin", heightCm: 190 },
      { name: "Teodor", heightCm: 185 },
    ];
    expect(duplicateExtractedNames(answers)).toEqual(["Elin"]);
    expect(matchExtractedSubjects([elin, teodor], answers)).toEqual([undefined, answers[2]]);
  });

  it("follow a cast read again meanwhile, or are dropped where nobody can tell who is who", () => {
    const [aline, beren] = [entryOf(1, "Aline"), entryOf(2, "Beren")];
    const read = [
      { name: "Aline", heightCm: 160 },
      { name: "Beren", heightCm: 182 },
    ];
    const again = remapJobExtractions(
      [aline, beren],
      [entryOf(3, "Beren"), entryOf(4, "Aline")],
      read,
    );
    expect(again?.map(({ heightCm }) => heightCm)).toEqual([182, 160]);
    const renamed = [entryOf(3, "Celine"), entryOf(4, "Daria")];
    expect(remapJobExtractions([aline, beren], renamed, read)).toBeNull();
  });
});
