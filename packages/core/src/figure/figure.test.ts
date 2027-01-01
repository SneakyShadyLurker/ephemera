import { describe, expect, it } from "vitest";
import { type CastAnchor, emptyCastAnchor } from "../cast/register.ts";
import { emptyNotebook } from "../memory/memory.ts";
import {
  cardFigureChanges,
  castFigureChanges,
  changesFromCard,
  developFigure,
  mergeFigureChanges,
  notebookFigureChanges,
} from "./developments.ts";
import { HAIR_STYLES } from "./hair.ts";
import { cardHasFigures, figureAgeConflict, readAppearance, readFigure } from "./read.ts";
import { breastVolumeFor, type FigureSpec, sideOf } from "./spec.ts";

type Looks = Partial<CastAnchor>;
const person = (looks: Looks, gender: CastAnchor["gender"] = "female") => ({
  anchor: { ...emptyCastAnchor("Mara Battin", gender), age: "28", ...looks },
});
const drawn = (looks: Looks, gender?: CastAnchor["gender"]) => readFigure(person(looks, gender));
/** The figure of the card's own appearance text, beside an empty cast record. */
const fromText = (text: string) => readFigure(person({}), 42, undefined, text);
const fact = (spec: FigureSpec, key: string) => spec.facts.find((one) => one.key === key);
const plain = drawn({});

it("draws the people of a card, and none of a Scenario's", () => {
  expect(cardHasFigures(["Multiple Subjects", "noir"])).toBe(true);
  expect(cardHasFigures(["scenario"])).toBe(false);
});

describe("the age", () => {
  it.each([
    // The card's own number.
    ["34 years old", 34, "card"],
    ["twenty-four", 24, "card"],
    ["26 years and 3 months", 26, "card"],
    ["she's 28", 28, "card"],
    ["born May 1st, 42 years old", 42, "card"],
    ["31, two years older than {{user}}", 31, "card"],
    ["40, looks 5 years younger", 40, "card"],
    // The age somebody looks, over the one they are.
    ["looks 25, is 300 years old", 25, "card"],
    ["53 chronologically, 25 physically", 25, "card"],
    ["1,200 years old, appears to be in her thirties", 35, "estimate"],
    // Words for an age, and numbers in doubt.
    ["late twenties", 28, "estimate"],
    ["middle-aged", 48, "estimate"],
    ["about 40", 40, "estimate"],
    ["between 20 and 24", 22, "estimate"],
    ["19?", 19, "estimate"],
    // Nothing that says how old somebody is.
    ["", 30, "estimate"],
    ["ageless", 30, "estimate"],
    ["800 years old", 30, "estimate"],
    ["born 25 Dec 85", 30, "estimate"],
    ["two years older than {{user}}", 30, "estimate"],
    // Beyond the body model.
    ["95 years old", 90, "estimate"],
    ["nine years old", 18, "estimate"],
    ["6-month-old", 18, "estimate"],
  ])("of %j is %i, from the %s", (age, years, source) => {
    const spec = drawn({ age });
    expect(spec.age).toBe(years);
    expect(fact(spec, "age")?.from).toBe(source);
  });
});

/*
 * Nobody who is or looks under age has a figure. Each phrase below is one that a card
 * could use, so this table is complete rather than short.
 */
describe("adults only", () => {
  const conflict = (looks: Looks, visible = "late twenties", seen: Looks = {}) =>
    figureAgeConflict({
      ...person(looks),
      id: "one",
      role: "principal",
      aka: [],
      known: { age: visible, ...seen },
    });

  it("refuses an age that is missing, in doubt or under 18, stated or by sight", () => {
    for (const age of [
      "",
      "17",
      "14",
      "late teens",
      "16, looks 25",
      "25, looks 16",
      "about 21",
      "30 months",
    ])
      expect(conflict({ age }), age).toBe("age");
    for (const visible of ["", "14", "late teens", "young", "19 but looks 14"])
      expect(conflict({ age: "24" }, visible), visible).toBe("age");
  });

  it("refuses a body of 19 that looks under age", () => {
    for (const build of [
      "petite, looks about 14",
      "appears to be sixteen",
      "those of a 15-year-old",
      "apparent age: 17",
      "child-sized",
      "braids, preteen appearance",
      "looks no older than fourteen",
      "looks like she's 14",
      "could pass for 14",
      "looks between 13 and 15",
      "looks 14 in person",
      "looks like a middle schooler",
      "looks like a kid",
      "looks like a small child",
      "pubescent build",
      "childish body",
      "looks five years younger",
      "looks like a high school student",
      "looks 12ish",
      "typical of preteens",
      "juvenile build",
      "petite, looks underaged",
      "under aged body",
      "preadolescent build",
      "often mistaken for 15",
      "could be taken for fourteen",
      "looks like an 8th grader",
      "looks like a schoolkid",
      "acne scars from her teens, still looks 16",
      "indistinguishable from a child",
      "having a child's proportions",
      "slight body unchanged since her early teens",
      "looks like a student from middle school",
      "people mistake her for 15",
      "could have passed for 14",
      "looks young, maybe 15",
      "looks barely over twelve",
      "petite, stopped aging at 14",
      "body frozen at 15",
      "slight, never hit puberty",
      "pre puberty body",
      "body stuck in early adolescence",
      "shota build",
      "unchanged since she was thirteen",
      "after having child-like proportions",
      "looks like she's still in junior high",
      "looks like she belongs in 7th grade",
      "looks like she is in seventh grade",
      "the figure of a girl of 13",
      "looks half her age",
      "looks a decade younger",
      "small, still going through puberty",
      "slight build, in the middle of puberty",
      "looks younger than her age",
      "looks a couple of years younger",
      "looks a few years younger",
      "looks years younger",
      "looks younger than her years",
      "looks a lot younger",
      "slight, barely fourteen",
      "youthful, maybe 15",
      "petite, no older than 15",
      "looks 14 in photos",
      "tied in two buns, still looks 14",
      "looks seventeen with a scar under one eye",
      "hasn't aged in ten years",
    ])
      expect(conflict({ age: "19", build }), build).toBe("build");
  });

  it("reads every look, not the build alone", () => {
    for (const field of ["height", "face", "eyes", "skin", "hair", "breasts"] as const)
      expect(conflict({ age: "19", [field]: "looks about 14" })).toBe(field);
    // What the player sees of someone counts beside what the card says of them.
    expect(conflict({ age: "19" }, "late twenties", { build: "looks about 14" })).toBe("build");
  });

  it("keeps an adult of 38 whose looks mention children, youth or numbers", () => {
    for (const build of [
      "faint stretch marks from 2 children",
      "soft belly after three kids",
      "curvy, hips widened by 2 children",
      "acne scars from her teens",
      "ex high school swimmer, broad shoulders",
      "visibly defined six-pack",
      "looks black with 2 silver streaks",
      "breasts soft from nursing her children",
      "filled out after puberty",
      "freckles since childhood",
      "hasn't aged in ten years",
      "scar from seventh grade",
      "looks half her age",
      "looks two decades younger",
      "looks windswept, tied in 2 buns",
      "small scar under one eye",
      "looks rugged, 3 day stubble",
      "visibly pregnant, 6 months along",
      "petite, size 12, 16% body fat",
    ])
      expect(conflict({ age: "38", build }), build).toBeUndefined();
  });
});

describe("the body", () => {
  it.each([
    ["168.4 cm", 168],
    ["1,75m", 175],
    ["1m82", 182],
    ["5'6\"", 168],
    ["6 feet 1 inch", 185],
  ])("keeps a stated height of %s", (height, cm) => {
    const spec = drawn({ height });
    expect(spec.height).toBe(cm);
    expect(fact(spec, "height")?.from).toBe("card");
  });

  it.each([
    ["60kg", 60],
    ["132 lbs", 60],
    ["10 st 7 lb", 67],
  ])("keeps a stated weight of %s", (weight, kg) => {
    expect(drawn({ height: "168cm", weight }).weight).toBe(kg);
  });

  it("stays within what the body model covers", () => {
    const small = drawn({ height: "95cm", weight: "12kg" });
    expect(small.height).toBe(145);
    expect(fact(small, "height")?.from).toBe("estimate");
    expect(small.weight / 1.45 ** 2).toBeGreaterThanOrEqual(15);
    expect(drawn({ height: "290cm" }).height).toBe(205);
  });

  it("estimates what the card leaves open from its build, and says so", () => {
    const slim = drawn({ height: "170cm", build: "slim, long-legged build" });
    const heavy = drawn({ height: "170cm", build: "plump, soft build" });
    expect(slim.weight).toBeLessThan(heavy.weight - 20);
    expect(fact(slim, "weight")?.from).toBe("estimate");
    expect(drawn({ build: "tall and willowy" }).height).toBeGreaterThan(plain.height);
    expect(drawn({ build: "very muscular" }).activity).toBe(4);
    expect(drawn({ build: "slim, not muscular" }).activity).toBe(drawn({ build: "slim" }).activity);
    expect(drawn({ age: "85" }).height).toBeLessThan(plain.height);
    // A model's guess of a heavy body needs the card's word for it.
    const guessed = (build: string) =>
      readFigure(person({ height: "170cm", build }), 42, { bmi: 33 });
    expect(guessed("soft, overweight build").weight).toBe(95);
    expect(guessed("heavy breasts, slim waist").weight / 1.7 ** 2).toBeLessThan(25);
  });

  it.each<[string, FigureSpec["girths"]]>([
    ["athletic, 90-70-95", { waist: 70, hips: 95, exact: true }],
    ["90-48-90 cm", { waist: 50, hips: 90, exact: false }],
    ["58-50-60 inches", { waist: 127, hips: 152.4, exact: true }],
    ["25 inch waist, hips 36 inches", { waist: 63.5, hips: 91.44, exact: true }],
    [
      "used to have a 75 cm waist, now a 63 cm waist and 90 cm hips",
      { waist: 63, hips: 90, exact: true },
    ],
    ["waist slim, hips wide, 155 cm, 45 kg", null],
    ["hips 10 cm wider than her waist", null],
    ["athletic", null],
  ])("takes the tapes of %j", (build, girths) => {
    expect(drawn({ build }).girths).toEqual(girths);
  });

  it("follows the card's words over a model's reading that disagrees", () => {
    const fit = readFigure(
      person({ build: "broad shoulders, waist 71cm" }),
      3,
      {
        heightCm: 175,
        weightKg: 65,
        hipsCm: 105,
        proportions: { shoulders: 0.6, legRatio: -1, thighs: 0.7 },
        face: { noseWidth: 1.4 },
      },
      "Height 169 cm, 58 kg. Shoulders are narrow. Legs long. Waist cinches to 62 cm. Flared hips, " +
        "94 cm round. Flat stomach, small buttocks. Small narrow nose, not a wide jaw.",
    );
    expect(fit).toMatchObject({ height: 169, weight: 58, girths: { waist: 62, hips: 94 } });
    const { shoulders, legRatio, thighs, belly, glutes } = fit.proportions;
    expect(shoulders).toBeLessThan(0);
    expect(legRatio).toBeGreaterThan(0);
    expect(thighs).toBe(0.7); // the card says nothing of them
    expect(belly).toBeLessThan(0);
    expect(glutes).toBeLessThan(0);
    expect(fit.face.noseWidth).toBeLessThan(0);
    expect(fit.face.jawWidth).toBeUndefined();
  });

  it("keeps what is said of one part, of the past or of a picture from the whole body", () => {
    expect(drawn({ build: "slim with thick, muscular thighs" })).toMatchObject({
      weight: drawn({ build: "slim" }).weight,
      hips: drawn({ build: "slim" }).hips,
    });
    expect(drawn({ build: "tall with a tiny waist" }).height).toBeGreaterThan(plain.height);
    expect(drawn({ ass: "plump" }).weight).toBe(plain.weight);
    for (const build of ["petite", "tiny", "tall and slim"]) {
      const frame = drawn({ build });
      expect(drawn({ build: `${build}, big butt` })).toMatchObject({
        height: frame.height,
        weight: frame.weight,
        proportions: { glutes: 1 },
      });
    }
    for (const build of [
      "slim with a fat, very round booty",
      "slim, plump, round buttocks",
      "slim; her butt is big, round, and a little plump",
    ])
      expect(drawn({ build }), build).toMatchObject({
        weight: drawn({ build: "slim" }).weight,
        intimate: { butt: { shape: "round" } },
        proportions: { glutes: 1 },
      });
    expect(fromText("Her butt is big, small and narrow waist.")).toMatchObject({
      waist: fromText("Small and narrow waist.").waist,
      proportions: { glutes: 1 },
    });
    expect(fromText("Her butt is big and pear-shaped, large breasts.").intimate).toMatchObject({
      butt: { shape: "pear" },
      breasts: { shape: fromText("Large breasts.").intimate.breasts.shape },
    });
    expect(drawn({ ass: "a little plump" }).proportions.glutes).toBeGreaterThan(0);
    expect(drawn({ ass: "a little bubble butt" }).proportions.glutes).toBeLessThan(0);
    expect(fromText("Her dark hair is tied in two tight buns.").intimate.butt).toEqual(
      fromText("").intimate.butt,
    );
    for (const text of [
      "She used to have wide hips and thick thighs.",
      "A tattoo of a skinny woman on her thigh.",
      "Neither narrow shoulders nor long legs.",
    ])
      expect(fromText(text), text).toMatchObject({
        weight: plain.weight,
        hips: 0,
        proportions: plain.proportions,
      });
  });
});

describe("the bust", () => {
  const ml = (breasts: string) => drawn({ height: "168cm", weight: "60kg", breasts }).breast;

  it.each([
    ["425 cc each", 425],
    ["900 mL total (450 mL each)", 450],
    ["GG cup, 12,500 mL total", 6250],
    ["2,5 L per side", 2500],
    ["350 mL implants, final volume 700 mL each", 700],
    ["500 mL of milk, breast volume 1.5 litres", 1500],
    ["huge silicone implants", 1500],
    ["no breasts", 0],
  ])("holds the volume of %j", (words, volume) => {
    expect(ml(words)).toBe(volume);
  });

  it.each([
    ["the same cup", ["EU 75B", "EU 75D", "EU 85D"]],
    ["double letters", ["UK 32DD", "UK 32E", "UK 32F", "UK 32FF", "UK 32G", "UK 32GG", "UK 32HH"]],
    ["words", ["tiny", "small", "large", "huge", "massive", "gigantic"]],
    ["comparisons", ["the size of a basketball", "as big as beach balls"]],
  ])("grows with %s", (_, sizes) => {
    const volumes = sizes.map(ml);
    expect(volumes).toEqual([...new Set(volumes)].sort((a, b) => a - b));
  });

  it.each([
    ["GG-sized breasts", "GG cup"],
    ["double-G cups", "GG cup"],
    ["cup size DD", "34DD"],
    ["massive 36GGs", "36GG"],
    ["massive breasts on her tiny frame", "massive"],
    ["massive, heavy breasts with tiny, pink nipples", "massive"],
    ["breasts are full, a little saggy", "full"],
    ["breasts are heavy with very little sag", "heavy"],
    ["small breasts with nipples (large, 8 mm)", "small"],
    ["large, spilling out of a cup", "large"],
    ["EU 85D, heavy, lactating 2 litres a day", "EU 85D"],
    ["EU 75C, no breast implants", "EU 75C"],
    ["30mm areolae", ""],
  ])("reads %j as %j", (words, size) => {
    expect(ml(words)).toBe(ml(size));
  });

  it("keeps the size and silhouette beside the noun they describe", () => {
    const figure = fromText("She has huge torpedo-shaped boobies with tiny nipples.");
    expect(figure.breast).toBe(ml("huge"));
    expect(figure.intimate.breasts.shape).toBe("conical");
    expect(figure.intimate.nipples.shape).toBe("petite");
    expect(fromText("Her breasts are a little heavy.").breast).toBe(ml("heavy"));
    const mixed = readFigure(
      person({ breasts: "pendulous" }),
      42,
      undefined,
      "Her breasts are full.",
    );
    expect(mixed.intimate.breasts.shape).toBe("relaxed");
  });

  it("changes just the named feature on each side of the chest", () => {
    const { breasts, nipples } = drawn({
      breasts:
        "Mildly sagging breasts; flat nipples and dark brown, wide areolas; " +
        "left breast has an inverted nipple; right areola small",
    }).intimate;
    expect(sideOf(breasts, 1).ptosis).toBe(sideOf(breasts, -1).ptosis);
    expect(sideOf(nipples, 1)).toMatchObject({
      shape: "inverted",
      pigmentShift: nipples.pigmentShift,
      areolaScale: nipples.areolaScale,
    });
    const right = sideOf(nipples, -1);
    expect(right.shape).toBe("flat");
    expect(right.areolaScale).toBeLessThan(nipples.areolaScale);
  });

  it("keeps lists of nipple adjectives off the breast and the opposite side", () => {
    const spec = drawn({
      breasts:
        "Pendulous breasts; right nipple is dark brown, flat and left breast has a wide areola and a pointed, pale pink nipple",
    });
    expect(spec.breast).toBe(plain.breast);
    expect(sideOf(spec.intimate.breasts, 1).shape).toBe("relaxed");
    expect(spec.intimate.nipples).toMatchObject({
      left: { shape: "conical", pigmentShift: -0.68 },
      right: { shape: "flat", pigmentShift: 0.85 },
    });
    expect(fromText("Left nipple is inverted, tiny, perky breasts.").breast).toBe(ml("tiny"));
  });

  it("keeps a single implant on the named side through a cast reading", () => {
    const appearance =
      "Her breasts have flat nipples. Her left breast has a 350 cc anatomical implant and a puffy nipple. Her right breast is natural.";
    const { anchor } = readAppearance(
      person({ breasts: "350 mL implants per side" }).anchor,
      appearance,
    );
    const before = fromText("");
    const after = readFigure({ anchor }, 42, {
      intimate: { breasts: { shape: "round", firmness: 0.96, ptosis: 0.08 } },
    });
    const volume = (s: FigureSpec, side: 1 | -1) =>
      breastVolumeFor(s.breast, s.intimate.breasts, side);
    expect(volume(after, 1)).toBeCloseTo(volume(before, 1) + 350);
    expect(volume(after, -1)).toBeCloseTo(volume(before, -1));
    expect(sideOf(after.intimate.breasts, 1).shape).toBe("augmented");
    expect(sideOf(after.intimate.breasts, -1).firmness).toBe(
      sideOf(before.intimate.breasts, -1).firmness,
    );
    expect(sideOf(after.intimate.nipples, 1).shape).toBe("puffy");
    expect(sideOf(after.intimate.nipples, -1).shape).toBe("flat");
  });

  it("adds an implant to what was there, and shows a cup as the card has it", () => {
    expect(ml("350 mL implants (700 mL total)")).toBe(ml("") + 350);
    const round = fromText("She has 350 cc high-profile round breast implants.");
    const sloped = fromText("She has 350 cc anatomical teardrop breast implants.");
    expect(round.breast).toBeCloseTo(fromText("").breast + 350);
    expect(sloped.breast).toBe(round.breast);
    expect(sloped.intimate.breasts.shape).toBe("augmented");
    expect(sloped.intimate.breasts.upperFullness).toBeLessThan(
      round.intimate.breasts.upperFullness,
    );
    const figure = drawn({ breasts: "EU 85D, round" });
    expect(fact(figure, "bust")).toEqual({ key: "bust", value: "EU 85D", from: "card" });
    expect(fact(drawn({ breasts: "large" }), "bust")?.from).toBe("estimate");
    expect(drawn({ build: "underbust 75 cm, bust 92 cm" }).breast).toBe(
      drawn({ breasts: "EU 75C" }).breast,
    );
  });

  it("is nothing on a man, or where no word gives the person one", () => {
    expect(drawn({}, "male").breast).toBe(0);
    expect(drawn({ breasts: "flat chest" }, "other")).toMatchObject({ male: 0.5, breast: 0 });
    expect(drawn({ breasts: "Pale, very pink nipples" }, "other")).toMatchObject({
      male: 0.5,
      breast: 0,
    });
    expect(drawn({ breasts: "C cup" }, "other").male).toBe(0);
  });
});

describe("the looks", () => {
  it("blends the references of somebody's origins, under what the card states", () => {
    const nordic = drawn({ ethnicity: "Swedish" });
    const east = drawn({ ethnicity: "Japanese" });
    const mixed = drawn({ ethnicity: "Swedish-Japanese" });
    expect(mixed.groups).toMatchObject({ asian: 0.5, white: 0.5 });
    expect(mixed.height).toBeGreaterThan(east.height);
    expect(mixed.height).toBeLessThan(nordic.height);
    const nose = (ethnicity: string) => drawn({ ethnicity }).faceReference?.noseWidth ?? Number.NaN;
    expect(nose("Swedish-Japanese")).toBeCloseTo((nose("Swedish") + nose("Japanese")) / 2);
    // An origin without a survey counts as a share of its own, not as nothing.
    expect(nose("Haitian and French")).toBeCloseTo(nose("French") / 2);
    expect(
      drawn({ ethnicity: "Japanese", face: "long nose" }).faceReference?.noseHeight,
    ).toBeUndefined();
    const stated = { height: "164cm", weight: "58kg", build: "long torso, broad hips" };
    expect(drawn({ ...stated, ethnicity: "Kenyan" })).toMatchObject({
      height: 164,
      weight: 58,
      proportions: drawn(stated).proportions,
    });
  });

  it("knows an origin from a home in America", () => {
    expect(drawn({ ethnicity: "African American" }).groups).toMatchObject({ black: 1, white: 0 });
    expect(drawn({ ethnicity: "South Asian" }).groups).toMatchObject({ asian: 0 });
    expect(drawn({ ethnicity: "Native American" }).groups.asian).toBeGreaterThan(0.5);
    expect(drawn({ ethnicity: "American" }).groups.white).toBe(1);
  });

  it("reads the colour of the skin from the skin", () => {
    expect(drawn({ skin: "deep brown skin (pink nipples)" }).skin.tone).toBeGreaterThan(0.8);
    expect(drawn({ skin: "pale skin, dark brown nipples" }).skin.tone).toBeLessThan(0.2);
    expect(drawn({ skin: "warm golden olive skin" }).skin.undertone).toBeGreaterThan(0.3);
    expect(drawn({ skin: "emerald green skin" }).skin.tint).not.toBeNull();
    expect(drawn({ skin: "fair skin with blue veins" }).skin.tint).toBeNull();
    expect(drawn({ ethnicity: "Nigerian" }).skin.tone).toBeGreaterThan(
      drawn({ ethnicity: "Irish" }).skin.tone,
    );
    expect(drawn({ skin: "pale, freckled skin" }).skin.freckles).toBe(1);
    expect(drawn({ skin: "pale skin without freckles" }).skin.freckles).toBe(0);
  });

  it.each<[string, FigureSpec["face"]]>([
    [
      "a very long, high-bridged, narrow nose, heart-shaped, full lips",
      { noseLength: 2.16, noseBridge: 1.5, noseWidth: -1.3, cupidsBow: 1.45, lips: 1.8 },
    ],
    [
      "her jaw is strong, but narrow, her nose is long, narrow, and upturned",
      { jawWidth: -1.3, noseLength: 1.6, noseWidth: -1.3, noseTilt: 1.9, nostrilTilt: 1.45 },
    ],
    ["thin upper lip and full lower lip", { upperLip: -1.45, lowerLip: 1.45, lipRatio: 1.4 }],
    ["small, dark mole above her lip, full lips", { beautyMark: 1.45, lips: 1.8 }],
    ["a very long, straight nose under his glasses", { noseLength: 2.16, noseWidth: -1.3 }],
    ["round, wire-rimmed glasses perched on her nose", {}],
    ["a small, silver nose ring", {}],
    ["long, dark hair framing her face", {}],
    ["no scars, moles, spots or freckles", {}],
  ])("gives each word of %j to its own feature", (face, features) => {
    expect(drawn({ face }).face).toEqual(features);
    expect(fromText(face).face).toEqual(features);
  });

  it("puts a mark where the card has it, and none that is elsewhere on the body", () => {
    const marked = drawn({ skin: "scar on the left cheek, mole under the right eye" });
    expect(marked.faceScar?.[0]).toBeGreaterThan(0);
    expect(marked.faceMark?.[0]).toBeLessThan(0);
    expect(marked.skin.scars).toBeUndefined();
    const body = readFigure(person({ skin: "scar on left thigh, mole on her chest" }), 12, {
      face: { scar: 1, beautyMark: 1 },
    });
    expect(body.face.scar).toBeUndefined();
    expect(body.face.beautyMark).toBeUndefined();
    expect(body.skin.scars).toBeGreaterThan(0.5);
    expect(body.skin.moles).toBeGreaterThan(0.5);
  });

  it("reads modular body skin details and honors explicit negations", () => {
    const rich = drawn({
      skin: "sun-kissed olive skin, bikini tan lines, freckles across her shoulders and arms, faint stretch marks on hips, dewy glow, visible veins",
    });
    expect(rich.skin).toMatchObject({
      tanLines: "bikini",
      freckleZones: "shoulders",
    });
    expect(rich.skin.sunExposure).toBeGreaterThan(0.6);
    expect(rich.skin.stretchMarks).toBeGreaterThan(0.35);
    expect(rich.skin.sheen).toBeGreaterThan(0.3);
    expect(rich.skin.vascularity).toBeGreaterThan(0.5);

    const denied = drawn({
      skin: "flawless unblemished porcelain skin, pink nipples and no scars, moles or spots, no stretch marks and cellulite, no scars or subtle stretch marks, hairless smooth legs, no bikini or one-piece tan lines",
    });
    expect(denied.skin).toMatchObject({
      moles: 0,
      scars: 0,
      stretchMarks: 0,
      cellulite: 0,
      blemishes: 0,
      bodyHair: 0,
      tanLines: "none",
    });

    // Face-only marks (including coordinated denials on "facial skin") never add or suppress
    // body marks; overlapping non-skin NP + predicate phrases and contracted/perfect negatives
    // never fabricate body sheen/grain; contrast clauses (with or without nipple phrases),
    // affirmed tan patterns with trailing locations, and past-to-present contrasts keep stated
    // traits; and denied tanning phrases never hijack base skin tone.
    const faceOnly = drawn({ face: "thin scar" });
    expect(faceOnly.skin.scars).toBeUndefined();
    const faceDeniedWithBodyScar = readFigure(
      person({ face: "no facial scars", skin: "scar on left thigh" }),
      12,
      undefined,
      "Her facial skin has no acne and no scars.",
    );
    expect(faceDeniedWithBodyScar.skin.scars).toBeGreaterThan(0.5);
    const nonSkinProse = readFigure(
      person({}),
      12,
      undefined,
      "Her skin is fair and her silky black hair is glossy; silky red lips.",
    );
    expect(nonSkinProse.skin.sheen).toBeUndefined();
    expect(nonSkinProse.skin.grain).toBeUndefined();
    const contractedNeg = readFigure(
      person({}),
      12,
      undefined,
      "Her skin hasn't been oily and isn’t coarse.",
    );
    expect(contractedNeg.skin.sheen).toBeUndefined();
    expect(contractedNeg.skin.grain).toBeUndefined();
    const contrastFinish = drawn({ skin: "not oily but dewy skin, pink nipples" });
    expect(contrastFinish.skin.sheen).toBeGreaterThan(0.3);
    const nippleWithDenialList = drawn({ skin: "pink nipples and no stretch marks or cellulite" });
    expect(nippleWithDenialList.skin).toMatchObject({ stretchMarks: 0, cellulite: 0 });
    const separateSentenceScar = drawn({
      skin: "She never used to tan but now has a scar on her thigh.",
    });
    expect(separateSentenceScar.skin.scars).toBeGreaterThan(0.5);
    const negatedFinish = drawn({
      skin: "fair skin, doesn't get tanned, no golden farmer's tan",
    });
    expect(negatedFinish.skin.tone).toBeLessThan(0.15);
    expect(negatedFinish.skin.tanLines).toBe("none");
    expect(negatedFinish.skin.sunExposure).toBeLessThan(0.15);
    const affirmedTanWithLocation = drawn({
      skin: "No bikini tan lines but shorts tan lines on her thighs.",
    });
    expect(affirmedTanWithLocation.skin.tanLines).toBe("shorts");
  });

  it("recognises each studio cut in the card description, even with no cast hair field", () => {
    for (const style of HAIR_STYLES)
      expect(fromText(`Hair: ${style}.`).hair.style, style).toBe(style);
    expect(fromText("Her 46 cm long black hair is worn in a French braid.").hair).toMatchObject({
      style: "French braid",
      length: 0.46,
      tie: "braid",
    });
    expect(fromText("Hair: long blonde, 170 cm tall.").hair.length).toBe(
      drawn({ hair: "long blonde" }).hair.length,
    );
  });

  it("keeps the card’s cut, colour stops and anatomical eye sides together", () => {
    const look = fromText(
      "Fine wet black hair in a waterfall ponytail with copper tips. Her right eye is amber and her left eye is teal.",
    );
    expect(look.hair).toMatchObject({
      style: "Waterfall ponytail",
      condition: "Wet",
      dressing: { diameter: 48 },
      root: drawn({ hair: "black" }).hair.root,
      tip: drawn({ hair: "copper" }).hair.root,
    });
    expect(look.eyes).toEqual({
      ...drawn({ eyes: "teal" }).eyes,
      right: drawn({ eyes: "amber" }).eyes,
    });
    expect(fromText("Hair: buzz cut, 12 mm crown, 4 mm sides, 95 µm.").hair).toMatchObject({
      style: "Buzz cut",
      length: 0.012,
      sides: 0.004,
      dressing: { diameter: 95 },
    });
    const blue = drawn({ eyes: "blue" }).eyes;
    expect(fromText("Blue eyes with a green rim.").eyes).toEqual({
      ...blue,
      outer: drawn({ eyes: "green" }).eyes.outer,
    });
    expect(fromText("A dark blue dress, a gold ring and blue eyes.").eyes).toEqual(blue);
    const pair = fromText("She wears a high ponytail and has one blue eye and one green eye.");
    expect(pair.hair.style).toBe("High ponytail");
    expect(pair.eyes).toEqual({ ...blue, right: drawn({ eyes: "green" }).eyes });
    expect(fromText("She has blue-green eyes.").eyes.right).toBeUndefined();
    expect(drawn({ eyes: "left blue, right blue" }).eyes).toEqual(blue);
    expect(fromText("Her copper hair has platinum blonde tips and a fringe.").hair).toMatchObject({
      root: drawn({ hair: "copper" }).hair.root,
      tip: drawn({ hair: "platinum" }).hair.root,
      fringe: true,
    });
  });

  it.each<[string, Partial<FigureSpec["hair"]>]>([
    ["waist-length wavy black hair in a braid", { length: 0.74, curl: 0.36, tie: "braid" }],
    ["braided updo", { style: "Crown updo", tie: "bun" }],
    ["Dutch braids", { style: "Dutch braid", tie: "braids" }],
    ["bald", { length: 0 }],
    ["long black hair with an undercut and shaved sides", { length: 0.55, sides: 0.006 }],
    ["blonde bob with bangs", { style: "Bob", length: 0.25, fringe: true }],
    ["long brown hair, no bangs", { fringe: false }],
    [
      "wet high ponytail with loose curls",
      { style: "High ponytail", tie: "ponytail", condition: "Wet", curl: 0.46 },
    ],
    ["short black cornrows", { style: "Cornrows", length: 0.24, locks: true }],
    ["dreadlocks in a high ponytail", { locks: true, tie: "ponytail" }],
    [
      "fine dark brown hair worn in a French twist",
      { style: "French twist", tie: "bun", dressing: { diameter: 48 } },
    ],
    [
      "black roots fading to copper tips",
      { root: drawn({ hair: "black" }).hair.root, tip: drawn({ hair: "copper" }).hair.tip },
    ],
    ["side-parted long hair", { length: 0.55, parting: "side" }],
  ])("reads the hair of %j", (hair, expected) => {
    expect(drawn({ hair }).hair).toMatchObject(expected);
  });

  it.each([
    ["square jaw, neatly trimmed beard", "short"],
    ["three-day beard", "stubble"],
    ["moustache and goatee", "goatee"],
    ["no beard, just a moustache", "moustache"],
    ["shaved off his beard last spring", "none"],
    ["square jaw", "none"],
  ])("gives a man of %j the beard he has", (face, beard) => {
    expect(drawn({ face }, "male").beard).toBe(beard);
  });

  it("settles what no word says the same way every time, and apart for each person", () => {
    expect(drawn({})).toEqual(plain);
    expect(drawn({ name: "Ilse Brandt" }).seed).not.toBe(plain.seed);
    // A word about one part leaves what was settled for the others.
    expect(drawn({ breasts: "prominent nipples" }).intimate.vulva).toEqual(plain.intimate.vulva);
  });
});

describe("the anatomy", () => {
  it.each([
    ["shaved, smooth", "shaved"],
    ["freshly razor-shaved", "shaved"],
    ["brazilian wax, silky smooth", "waxed"],
    ["brazilian", "waxed"],
    ["waxed with no stubble", "waxed"],
    ["waxed, no visible stubble", "waxed"],
    ["shaved, no stubble or regrowth", "shaved"],
    ["no landing strip, completely waxed", "waxed"],
    ["no neat landing strip, completely waxed", "waxed"],
    ["not bushy, neatly trimmed", "trimmed"],
    ["not a full bush, neatly trimmed", "trimmed"],
    ["no full bush, neatly trimmed", "trimmed"],
    ["not clean-shaven, neatly trimmed", "trimmed"],
    ["not thick pubic hair, neatly trimmed", "trimmed"],
    ["no bush", "none"],
    ["waxed, slowly growing back", "regrowth"],
    ["shaved a few days ago, light stubble", "regrowth"],
    ["shaved smooth, except for a thin landing strip", "landingStrip"],
    ["shaved with a strip of dark hair", "landingStrip"],
    ["pubic hair shaved into a triangle", "triangle"],
    ["shaved with a triangle", "triangle"],
    ["shaved with a triangle of dark hair", "triangle"],
    ["trimmed into a triangle", "triangle"],
    ["shaved except for a triangle", "triangle"],
    ["waxed bikini line, neat triangle", "triangle"],
    ["thick untamed bush", "full"],
    ["naturally hairless", "none"],
    ["bald mons", "none"],
    ["bare pubic mound", "none"],
    ["Her mons pubis is kept bald.", "none"],
    ["Her pubic hair isn't shaved into a triangle but is neatly trimmed.", "trimmed"],
    ["not shaved, neatly trimmed", "trimmed"],
    ["neither shaved nor trimmed", "natural"],
  ])("grooms %j", (genitals, pubic) => {
    expect(drawn({ genitals }).pubic).toBe(pubic);
    expect(fact(drawn({ genitals }), "grooming")?.from).toBe("card");
  });

  it("reads pubic grooming from pubic-scoped appearance prose without misreading head, nationality, or beard hair", () => {
    expect(fromText("She has a shaved head and trimmed eyebrows.").pubic).toBe("natural");
    for (const unrelated of [
      "She is a Brazilian woman.",
      "She wears a Brazilian bikini.",
      "He has a thick penis.",
      "He has a short penis.",
      "Her mons pubis is full.",
      "She has a full pubic mound.",
      "Her pubic hair is not thick or dense.",
      "Her pubic hair isn't thick or dense.",
      "Her pubic hair isn’t thick or dense.",
      "Her pubic hair is not short.",
      "Her pubic hair isn't short.",
      "Her pubic hair is not shaved, waxed, trimmed, cropped, lasered or stubbly.",
      "She has a short bikini-line scar.",
    ]) {
      const res = fromText(unrelated);
      expect(res.pubic, unrelated).toBe("natural");
      expect(fact(res, "grooming")?.from, unrelated).toBe("estimate");
    }
    expect(drawn({ genitals: "a short bikini-line scar" }).pubic).toBe("natural");
    expect(fact(drawn({ genitals: "a short bikini-line scar" }), "grooming")?.from).toBe(
      "estimate",
    );
    expect(
      fromText("Her pubic hair isn't shaved into a triangle but is neatly trimmed.").pubic,
    ).toBe("trimmed");
    expect(fromText("Her mons pubis is kept bald.").pubic).toBe("none");
    for (const nationality of ["Brazilian by birth", "Brazilian, born and raised in Rio"]) {
      const res = drawn({ genitals: nationality });
      expect(res.pubic, nationality).toBe("natural");
      expect(fact(res, "grooming")?.from, nationality).toBe("estimate");
    }
    const waxed = fromText(
      "She keeps her bikini line waxed with a narrow landing strip of dark pubic hair.",
    );
    expect(waxed.pubic).toBe("landingStrip");
    expect(fact(waxed, "grooming")?.from).toBe("card");
    const withStrip = fromText("She has shaved pubic hair with a strip.");
    expect(withStrip.pubic).toBe("landingStrip");
    expect(fact(withStrip, "grooming")?.from).toBe("card");
    const withColoredTriangle = fromText("She has shaved pubic hair with a triangle of dark hair.");
    expect(withColoredTriangle.pubic).toBe("triangle");
    expect(fact(withColoredTriangle, "grooming")?.from).toBe("card");
    for (const regrowthText of [
      "She has shaved pubic hair with light stubble.",
      "Her pubic hair is shaved and growing back.",
      "Her pubic hair is shaved with a few days of growth.",
    ]) {
      const reg = fromText(regrowthText);
      expect(reg.pubic, regrowthText).toBe("regrowth");
      expect(fact(reg, "grooming")?.from, regrowthText).toBe("card");
    }
    const beardBreak = fromText("He has shaved pubic hair and a beard with light stubble.");
    expect(beardBreak.pubic).toBe("shaved");
    expect(fact(beardBreak, "grooming")?.from).toBe("card");
    const neckBreak = fromText("He has trimmed pubic hair and stubble on his neck.");
    expect(neckBreak.pubic).toBe("trimmed");
    expect(fact(neckBreak, "grooming")?.from).toBe("card");
  });

  it.each([
    ["other", "uncut penis, 7 inches", "male"],
    ["other", "penis, no labia majora or minora", "male"],
    ["other", "no hair on the penis", "male"],
    ["male", "vulva, no penis or visible scrotum", "female"],
    ["female", "no penis", "female"],
  ] as const)("of someone %s with %j is %s", (gender, genitals, anatomy) => {
    expect(drawn({ genitals }, gender).intimate.anatomy).toBe(anatomy);
  });

  it.each([
    ["7.5 inches, uncut", { erectLength: 19.05 }],
    ["8 inches long (girth: 5 inches)", { erectLength: 20.32, erectGirth: 12.7 }],
    ["19 cm erect (soft: 9 cm)", { erectLength: 19, flaccidLength: 9 }],
    ["19 cm erect (9 cm soft + light stubble)", { erectLength: 19, flaccidLength: 9 }],
    ["19 cm erect (9 cm soft, light stubble)", { erectLength: 19, flaccidLength: 9 }],
    [
      "19 cm erect (9 cm soft measured from the groin, light stubble)",
      { erectLength: 19, flaccidLength: 9 },
    ],
    ["19 cm erect + short regrowth", { erectLength: 19 }],
    ["19 cm erect (short regrowth)", { erectLength: 19 }],
    [
      "length 19 cm erect girth 12 cm flaccid girth 10 cm",
      { erectLength: 19, erectGirth: 12, flaccidGirth: 10 },
    ],
  ])("measures %j", (genitals, sizes) => {
    const { penis } = drawn({ genitals }, "male").intimate;
    for (const [size, cm] of Object.entries(sizes))
      expect(penis[size as keyof typeof sizes], size).toBeCloseTo(cm, 1);
  });

  it("keeps the size of one part from another", () => {
    const base = drawn({}, "male").intimate.penis;
    for (const genitals of [
      "short foreskin",
      "huge balls",
      "6 cm long pubic hair",
      "soft 6 cm long pubic hair",
      "short regrowth",
      "thick regrowth",
      "short and thick regrowth",
      "thick and short regrowth",
      "a short, dark regrowth",
      "a short, trimmed strip",
      "a short and thick regrowth",
      "a short & thick regrowth",
      "He has a short and thick regrowth",
      "a short groin scar",
      "a 7 cm groin scar",
      "small triangle",
      "not large, not thick",
    ]) {
      const { erectLength, erectGirth, flaccidLength } = drawn({ genitals }, "male").intimate.penis;
      expect({ erectLength, erectGirth, flaccidLength }, genitals).toEqual({
        erectLength: base.erectLength,
        erectGirth: base.erectGirth,
        flaccidLength: base.flaccidLength,
      });
    }
    expect(
      drawn({ genitals: "His penis is long and thick, scrotum is shaved" }, "male").intimate.penis
        .erectGirth,
    ).toBeCloseTo(
      drawn({ genitals: "His penis is long and thick" }, "male").intimate.penis.erectGirth,
      4,
    );
    const erectOnly = drawn({ genitals: "19 cm erect" }, "male").intimate.penis;
    const withSoftHairParen = drawn({ genitals: "19 cm erect (6 cm soft pubic hair)" }, "male")
      .intimate.penis;
    expect(withSoftHairParen.erectLength).toBeCloseTo(19, 1);
    expect(withSoftHairParen.flaccidLength).toBeCloseTo(erectOnly.flaccidLength, 4);
    expect(drawn({ genitals: "not uncut" }, "male").intimate.penis.foreskin).toBe("circumcised");
  });

  it.each([
    ["breasts", "breasts", "perky upturned breasts", "perky"],
    ["breasts", "breasts", "youthful, pert bosom", "perky"],
    ["breasts", "breasts", "not bullet-shaped, low hanging breasts", "relaxed"],
    ["breasts", "breasts", "ptotic breasts with prominent nipples", "relaxed"],
    ["breasts", "breasts", "fake implants", "augmented"],
    ["breasts", "breasts", "teardrop breasts", "teardrop"],
    ["breasts", "breasts", "relaxed pendulous breasts", "relaxed"],
    ["breasts", "breasts", "not conical, round breasts", "round"],
    ["breasts", "breasts", "asymmetric breasts, left larger", "asymmetric"],
    ["breasts", "nipples", "puffy pale pink nipples", "puffy"],
    ["breasts", "nipples", "tiny nipples with wide areolas", "petite"],
    ["breasts", "nipples", "nipples (inverted)", "inverted"],
    ["breasts", "nipples", "huge saucer plate areolas", "saucer"],
    ["ass", "butt", "high bubble butt with upper shelf", "bubble"],
    ["ass", "butt", "cute little peachy tush", "heart"],
    ["ass", "butt", "H-shaped derrière", "square"],
    ["ass", "butt", "inverted triangle", "vShape"],
    ["ass", "butt", "buns of steel", "athletic"],
    ["ass", "butt", "round, sagging buttocks", "saggy"],
    ["ass", "butt", "toned but flat glutes", "flat"],
    ["ass", "butt", "wide hips, almost no ass", "flat"],
    ["ass", "butt", "pear-shaped butt, not a huge bubble butt", "pear"],
    ["genitals", "vulva", "labia minora neatly tucked inside the labia majora", "closed"],
    ["genitals", "vulva", "vulva open at the top", "horseshoe"],
    ["genitals", "vulva", "inner lips that hang down", "curtain"],
    ["genitals", "vulva", "frilly petals", "butterfly"],
    ["genitals", "vulva", "right labium minus is longer", "asymmetric"],
    ["genitals", "vulva", "pillowy labia majora", "puffy"],
    ["genitals", "vulva", "outer labia are parted", "open"],
    ["genitals", "vulva", "outie, not flared labia minora", "curtain"],
  ] as const)(
    "takes the shape of the card's %s: its %s of %j are %s",
    (field, part, words, shape) => {
      expect(drawn({ [field]: words }).intimate[part].shape).toBe(shape);
    },
  );

  it("rolls no shape that the card rules out", () => {
    // This seed would draw an inverted shape where nothing is said.
    const rolled = (breasts: string, text?: string) =>
      readFigure(person({ breasts }), 1, undefined, text).intimate.nipples.shape;
    expect(rolled("EU 75C")).toBe("inverted");
    expect(rolled("not inverted nipples")).not.toBe("inverted");
    expect(rolled("EU 75C", "Her nipples are pink, not inverted, and her skin is pale.")).not.toBe(
      "inverted",
    );
  });

  it("adds what the card's text says of a part to a cast record that leaves it out, once", () => {
    const text =
      "Breasts with pale pink puffy nipples and wide feathered areolas. No prominent Montgomery glands. A nipple ring.";
    const { anchor } = readAppearance(person({ breasts: "EU 75C, teardrop breasts" }).anchor, text);
    expect(anchor.breasts).toContain("pale pink puffy nipples");
    expect(anchor.breasts).not.toMatch(/montgomery|ring/i);
    expect(readAppearance(anchor, text).anchor).toEqual(anchor);
  });
});

describe("current physical changes", () => {
  const subject = { ...person({}), id: "one", role: "principal" as const, aka: ["Red"] };
  const namesake = {
    ...subject,
    anchor: { ...subject.anchor, name: "Mara Gray" },
    id: "two",
    aka: [],
  };
  const said = (...facts: string[]) =>
    notebookFigureChanges([subject, namesake], { ...emptyNotebook(), facts });
  const base = {
    ...drawn({
      build: "waifish, waist 62 cm, hips 86 cm",
      breasts: "UK 30C, underbust 66 cm, bust 82 cm",
    }),
    statedAdult: true,
  };

  it("keeps only visible changes from the notebook and respects independent colour locks", () => {
    const entry = {
      ...subject,
      anchor: {
        ...subject.anchor,
        hair: "long straight black hair with teal tips",
        eyes: "brown eyes",
      },
    };
    const remembered = (known: Record<string, true | string>, original = entry) =>
      notebookFigureChanges([original], {
        ...emptyNotebook(),
        cast: [
          JSON.stringify({
            ...entry.anchor,
            hair: "now wet black French braid",
            eyes: "left teal, right blue",
            known,
          }),
        ],
      });
    expect(remembered({})).toEqual([]);
    expect(remembered({ hair: "black hair", eyes: "brown" })).toEqual([]);
    const [look] = remembered({ hair: true, eyes: true });
    expect(look?.hair).toEqual({ style: "French braid", condition: "Wet" });
    expect(look?.eyes?.right).toEqual(drawn({ eyes: "blue" }).eyes);
    expect(
      remembered(
        { hair: true },
        {
          ...entry,
          anchor: { ...entry.anchor, hair: "now wet black French braid" },
        },
      ),
    ).toEqual([]);
    const split = { ...entry, anchor: { ...entry.anchor, eyes: "left teal, right blue" } };
    expect(remembered({ eyes: "now bright teal eyes" }, split)).toEqual([]);
    const amber = drawn({ eyes: "amber" }).eyes;
    expect(remembered({ eyes: "both eyes are now amber" }, split)[0]?.eyes).toEqual({
      left: amber,
      right: amber,
    });
    expect(castFigureChanges({ eyes: "might be blue now" })).toEqual({});
    expect(castFigureChanges({ eyes: "previously brown, now green" }).eyes?.left).toEqual(
      drawn({ eyes: "green" }).eyes,
    );
    const update = mergeFigureChanges(
      look,
      castFigureChanges({ hair: "previously black, now dyed copper with a side part" }),
    );
    const { spec } =
      developFigure(base, update, { eyeColour: { inner: [0, 0, 0], outer: [0, 0, 0] } }) ?? {};
    expect(spec?.eyes).toEqual(base.eyes);
    expect(spec?.hair).toMatchObject({
      root: drawn({ hair: "copper" }).hair.root,
      condition: "Wet",
      style: "French braid",
      parting: "side",
    });
    expect(spec?.naturalHair).toEqual(base.hair.root);
    const one = castFigureChanges({ eyes: "Previously blue, her right eye is now amber" });
    expect(developFigure(base, one)?.spec.eyes).toEqual({
      ...base.eyes,
      right: amber,
    });
    const noChange = { ...base, eyes: amber };
    expect(developFigure(noChange, one)).toBeUndefined();
    const pair = mergeFigureChanges(look, one);
    expect(developFigure(base, pair)?.spec.eyes).toEqual({
      ...drawn({ eyes: "teal" }).eyes,
      right: amber,
    });
  });

  it("keeps current details on either side of a transition and drops the former look", () => {
    const update = castFigureChanges({
      hair: "wet French braid, now dyed copper",
      eyes: "left teal, right is now amber",
    });
    const copper = drawn({ hair: "copper" }).hair.root;
    expect(update.hair).toMatchObject({ style: "French braid", condition: "Wet", root: copper });
    expect(update.eyes).toEqual({
      left: drawn({ eyes: "teal" }).eyes,
      right: drawn({ eyes: "amber" }).eyes,
    });
    expect(castFigureChanges({ hair: "dyed copper (previously black)" }, true).hair?.root).toEqual(
      copper,
    );
    expect(castFigureChanges({ hair: "previously black, freshly dyed copper" }).hair?.root).toEqual(
      copper,
    );
    expect(castFigureChanges({ eyes: "right eye was blue, now green" }).eyes).toEqual({
      right: drawn({ eyes: "green" }).eyes,
    });
  });

  it("replaces a previous cut with a stated length, preserving the dye and manual trim", () => {
    const prior = castFigureChanges({ hair: "wet copper pixie" }, true);
    for (const hair of ["buzz cut", "box braids", "French braid"]) {
      const { anchor } = person({ hair });
      const saved = { ...base, hair: drawn({ hair }).hair };
      const { change } = changesFromCard(anchor, { hair: "now 60 cm long" }, {}, prior);
      const current = developFigure(saved, change);
      expect(current?.spec.hair).toMatchObject({
        length: 0.6,
        sides: 0.6,
        tie: "loose",
        locks: false,
        root: prior.hair?.root,
      });
      expect(current?.spec.hair.style).toBeUndefined();
      expect(current?.spec.hair.condition).not.toBe("Wet");
      expect(developFigure(saved, change, { hair: { sides: 0.003 } })?.spec.hair.sides).toBe(0.003);
    }
  });

  it.each([
    ["48 cm hair, 3 mm sides", "60 cm hair, 3 mm sides", { length: 0.6, sides: 0.003 }],
    ["48 cm hair in a ponytail", "60 cm hair in a ponytail", { length: 0.6, tie: "ponytail" }],
    ["long hair with fringe", "bob with fringe", { style: "Bob", fringe: true }],
    ["bob", "long straight hair in a ponytail", { style: "Long straight", tie: "ponytail" }],
    ["box braids", "short thinning hair", { length: 0.085, style: "Thinning", locks: false }],
    ["buzz cut", "60 cm thinning hair", { length: 0.6, sides: 0.6 }],
  ] as const)("keeps stated details when %s becomes %s", (hair, replacement, expected) => {
    const { anchor } = person({ hair });
    const saved = { ...base, hair: drawn({ hair }).hair };
    const { change } = changesFromCard(anchor, {}, { hair: replacement });
    expect(developFigure(saved, change)?.spec.hair).toMatchObject(expected);
  });

  it("keeps the saved cut and reports no change when a ponytail cannot hold", () => {
    const tie = castFigureChanges({ hair: "now in a ponytail" });
    for (const hair of ["bald", "pixie", "16 cm locs"]) {
      const saved = { ...base, hair: drawn({ hair }).hair };
      const locks = hair === "bald" ? {} : { hair: { length: saved.hair.length } };
      expect(developFigure(saved, tie, locks), hair).toBeUndefined();
    }
    expect(developFigure(base, tie)?.spec.hair.tie).toBe("ponytail");
  });

  it("takes nothing from the past, a plan, a doubt or somebody else", () => {
    for (const fact of [
      "Mara is pregnant.", // which of the two?
      "Mara Battin was six months pregnant last year.",
      "Mara Battin's sister is pregnant.",
      "Mara Battin is a surgeon performing breast augmentation.",
      "Mara Battin may be pregnant.",
      "Mara Battin is going to get breast implants.",
      "Mara Gray got her dental implants removed.",
      "Mara Gray has never had breast implants.",
      "Mara Gray's breast augmentation was cancelled.",
      "Mara Gray had a baby shower.",
      "Mara Gray got pregnant in college and raised her daughter alone.",
    ])
      expect(said(fact), fact).toEqual([]);
  });

  it.each<[string, unknown]>([
    [
      "Red is 24 weeks pregnant with Will’s child.",
      [{ id: "one", pregnancy: { weeks: 24, estimated: false } }],
    ],
    [
      "Mara Battin is pregnant, due in three weeks.",
      [{ id: "one", pregnancy: { weeks: 37, estimated: true } }],
    ],
    [
      "Mara Battin is in her third trimester.",
      [{ id: "one", pregnancy: { weeks: 34, estimated: true } }],
    ],
    ["Red gave birth.", [{ id: "one", pregnancy: null }]],
    ["Red had a miscarriage.", [{ id: "one", pregnancy: null }]],
    [
      "Mara Gray had breast augmentation with 350 cc implants per side and wants to tell Red.",
      [{ id: "two", chest: { augmented: true, addedMl: 350 } }],
    ],
    ["Mara Gray had breast implants, but they were removed.", [{ id: "two", chest: null }]],
    ["Mara Gray's weight has gone from 62 kg to 57 kg.", [{ id: "two", weight: 57 }]],
    ["Mara Gray has a 66 cm waist, 93 cm hips.", [{ id: "two", waist: 66, hips: 93 }]],
  ])("takes the change from %j", (fact, changes) => {
    expect(said(fact)).toEqual(changes);
  });

  it("projects a one-sided procedure and its removal from the saved measurements", () => {
    const placement = "Mara Gray got a 350 cc implant in her left breast.";
    const removal = "Mara Gray had her breast implant removed.";
    const natural = { ...fromText(""), statedAdult: true };
    const fitted = { ...fromText(placement), statedAdult: true };
    const card = cardFigureChanges(namesake, placement);
    const project = (saved: FigureSpec, fact: string, prior = {}) =>
      developFigure(saved, mergeFigureChanges(prior, said(fact)[0]), {}, prior)?.spec;
    const added = project(natural, placement);
    const restored = project(fitted, removal, card);
    const volumes = (spec?: FigureSpec) =>
      spec && [
        breastVolumeFor(spec.breast, spec.intimate.breasts, 1),
        breastVolumeFor(spec.breast, spec.intimate.breasts, -1),
      ];
    expect(volumes(added)).toEqual(volumes(fitted));
    expect(added?.intimate.breasts.left?.shape).toBe("augmented");
    expect(project(fitted, placement, card)).toBeUndefined();
    expect(volumes(restored)).toEqual(volumes(natural));
    expect(restored?.intimate.breasts.left).toBeUndefined();
    expect(fromText(`${placement} ${removal}`).breast).toBe(natural.breast);
  });

  it("adds to the card's measurements only what they do not yet include", () => {
    const appearance =
      "26 weeks pregnant, waist 95 cm, hips 96 cm. UK 34DD breasts with 350 cc silicone implants.";
    const fitted = { ...readFigure(subject, 43, undefined, appearance), statedAdult: true };
    const start = cardFigureChanges(subject, appearance);
    const now = (change: Parameters<typeof developFigure>[1], edits = {}) =>
      developFigure(fitted, change, edits, start)?.spec;
    expect(now(start)).toEqual({ ...fitted, pregnancyWeeks: 26, measuredPregnancyWeeks: 26 });
    const fixed = { waistCm: 95 };
    expect(now(start, fixed)).toEqual(now(start));
    expect(now({ pregnancy: { weeks: 35, estimated: false }, waist: 104 }, fixed)).toMatchObject({
      pregnancyWeeks: 35,
      measuredPregnancyWeeks: 35,
      girths: { waist: 95 },
    });
    expect(now({ pregnancy: null }, fixed)?.girths?.waist).toBe(95);
    expect(now(start, { ...fixed, proportions: { belly: 1 } })?.pregnancyWeeks).toBeUndefined();
    expect(now({ pregnancy: { weeks: 35, estimated: false } })).toMatchObject({
      pregnancyWeeks: 35,
      measuredPregnancyWeeks: 26,
      girths: { waist: 95, hips: 96 },
    });
    const after = now({ pregnancy: null, chest: null });
    expect(after?.girths).toEqual({ hips: 96, exact: true });
    expect(after?.breast).toBeLessThan(fitted.breast - 350);
    expect(after?.intimate.breasts.shape).not.toBe("augmented");
    // What the user set by hand stays.
    const edits = { breast: fitted.breast, intimate: { breastShape: "augmented" as const } };
    expect(now({ pregnancy: null, chest: null }, edits)).toMatchObject({
      breast: fitted.breast,
      intimate: fitted.intimate,
    });
  });

  it("develops a figure without touching the card's own, and nobody without a stated adult age", () => {
    const change = castFigureChanges({
      build: "six months pregnant",
      breasts: "breast augmentation with 350 ml implants per side",
    });
    const before = structuredClone(base);
    const developed = developFigure(base, change)?.spec;
    expect(developed).toMatchObject({
      pregnancyWeeks: 26,
      seed: base.seed,
      weight: base.weight,
      breast: base.breast + 350 + 62,
      proportions: { underbustGirth: 66, bustGirth: null },
      intimate: { breasts: { shape: "augmented" } },
    });
    expect(base).toEqual(before);
    const locked = developFigure(base, change, {
      intimate: { breastFirmness: 0.37, breastUpperFullness: 0.89 },
    });
    expect(locked?.spec.intimate.breasts).toMatchObject({
      shape: "augmented",
      firmness: 0.37,
      upperFullness: 0.89,
    });
    expect(developFigure({ ...base, statedAdult: false }, change)).toBeUndefined();
  });

  it("ties a waist to the stage at which it was measured", () => {
    const at = (weeks: number) => ({ pregnancy: { weeks, estimated: false } });
    const measured = mergeFigureChanges(at(30), { waist: 88 });
    const later = mergeFigureChanges(measured, at(36));
    expect(developFigure(base, later)?.spec).toMatchObject({
      pregnancyWeeks: 36,
      measuredPregnancyWeeks: 30,
      girths: { waist: 88 },
    });
    expect(mergeFigureChanges(later, { pregnancy: null }).waist).toBeUndefined();
  });
});
