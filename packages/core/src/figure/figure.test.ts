import { describe, expect, it } from "vitest";
import { type CastAnchor, emptyCastAnchor } from "../cast/register.ts";
import { emptyNotebook } from "../memory/memory.ts";
import {
  cardFigureChanges,
  castFigureChanges,
  developFigure,
  mergeFigureChanges,
  notebookFigureChanges,
} from "./developments.ts";
import type { FaceAxis } from "./face-references.ts";
import { cardHasFigures, cupOf, readAppearance, readFigure } from "./read.ts";
import type { FigureSpec } from "./spec.ts";

const person = (fields: Partial<CastAnchor>, gender: CastAnchor["gender"] = "female") => ({
  anchor: { ...emptyCastAnchor("Mara Battin", gender), age: "28", ...fields },
});
const drawn = (fields: Partial<CastAnchor>, gender?: CastAnchor["gender"]): FigureSpec =>
  readFigure(person(fields, gender));
const from = (spec: FigureSpec, key: string) => spec.facts.find((fact) => fact.key === key)?.from;

describe("cardHasFigures", () => {
  it("draws the people of a card, and none of a Scenario's", () => {
    expect(cardHasFigures(["Subject"])).toBe(true);
    expect(cardHasFigures(["Multiple Subjects", "noir"])).toBe(true);
    expect(cardHasFigures([])).toBe(true);
    expect(cardHasFigures(["scenario"])).toBe(false);
  });
});

describe("the age", () => {
  it.each([
    ["34 years old", 34],
    ["twenty-four", 24],
    ["18", 18],
    ["late twenties", 28],
    ["in her early 40s", 42],
    ["in her forties", 45],
    ["middle-aged", 48],
    ["looks 20, is 300 years", 20],
    ["1,200 years old, appears to be in her thirties", 35],
    ["26 years and 3 months", 26],
    ["42 years 6 months old", 42],
    ["42yrs 24 days old", 42],
    ["42years 6 months old", 42],
    ["45 years 10 days old", 45],
    ["31, two years older than {{user}}", 31],
    ["40, looks 5 years younger", 40],
    ["40, looks 5 years younger!", 40],
    ["40, looks 5 years younger?", 40],
    ["53, looks 5–10 years younger", 53],
    ["53, looks 5 to 10 years younger", 53],
    ["53 - looks 25", 25],
    ["53–looks 25", 25],
    ["53–25 physically", 25],
    ["53 / looks: 25", 25],
    ["53 chronologically, 25 physically", 25],
    ["53 appears “25”", 25],
    ['53 appears "25"', 25],
    ["looks 25 despite being 53 years old", 25],
    ["looks 25 for a 53-year-old", 25],
    ["350 years old / appears 25", 25],
    ["28, born December 25, 1980", 28],
    ["28, born 12/24/1980", 28],
    ["born May 1st, 42 years old", 42],
    ["born 25 Dec 85 (age 40)", 40],
  ])("draws %s", (age, year) => {
    expect(drawn({ age }).age).toBe(year);
  });

  it.each([
    ["17", 18],
    ["sixteen", 18],
    ["nine years old", 18],
    ["17.5", 18],
    ["looks 15, is 400 years", 18],
    ["late teens", 18],
    ["teenager", 18],
    ["early 10s", 18],
    ["aged 6 months", 18],
    ["6-month-old", 18],
    ["30 months old", 18],
    ["95 years old", 90],
    ["95-year-old adult", 90],
    ["95 years old, elderly", 90],
    ["adult (about 95)", 90],
  ])("clamps %s to the body model's range and marks it estimated", (age, year) => {
    const spec = drawn({ age });
    expect(spec.age).toBe(year);
    expect(from(spec, "age")).toBe("estimate");
  });

  it("ignores unrelated words in other look fields", () => {
    expect(drawn({ age: "19, still a schoolgirl" }).age).toBe(19);
    expect(drawn({ age: "25", build: "childlike frame" }).age).toBe(25);
    expect(drawn({ age: "25", face: "round face of a young girl" }).age).toBe(25);
    expect(drawn({ build: "tall with child-bearing hips" }).hips).toBeGreaterThan(0);
  });

  it.each([
    ["34", 34, "card"],
    ["looks 25, is 300 years old", 25, "card"],
    ["looks 21", 21, "card"],
    ["physically 22", 22, "card"],
    ["about 40", 40, "estimate"],
    ["about 18", 18, "estimate"],
    ["around 19", 19, "estimate"],
    ["almost 18", 18, "estimate"],
    ["18-ish", 18, "estimate"],
    ["18 or so", 18, "estimate"],
    ["18 (approx.)", 18, "estimate"],
    ["18-22", 20, "estimate"],
    ["between 20 and 24", 22, "estimate"],
    ["young woman", 22, "estimate"],
    ["looks older (around 20)", 20, "estimate"],
    ["looks like a young adult (early 20s)", 22, "estimate"],
    ["25, or so she says", 25, "estimate"],
    ["19?", 19, "estimate"],
    ["maybe 19", 19, "estimate"],
    ["in her forties", 45, "estimate"],
    ["middle-aged", 48, "estimate"],
    ["an adult", 30, "estimate"],
    ["mid-30s", 35, "estimate"],
    ["in her early-40s", 42, "estimate"],
    ["35 (estimated)", 35, "estimate"],
    ["35 (approx.)", 35, "estimate"],
    ["24, looks younger", 24, "card"],
    ["24, looks older", 24, "card"],
    ["she is 27 years old", 27, "card"],
    ["just turned 21", 21, "card"],
    ["looks 25 but just turned 40", 25, "card"],
    ["just turned 40, looks 25", 25, "card"],
    ["about 21", 21, "estimate"],
    ["28 y/o", 28, "card"],
    ["she's 28", 28, "card"],
    ["they’re 28", 28, "card"],
    ["25 (looks 20)", 20, "card"],
    ["looks like a young adult (early 20s), is 400 years old", 22, "estimate"],
    ["adult (around 65)", 65, "estimate"],
    ["800-year-old elderly woman", 74, "estimate"],
    ["200 years old, 25 in human years", 25, "card"],
    ["looks younger than 40", 40, "estimate"],
    ["looks older than 40", 40, "estimate"],
    ["53 - looks 25", 25, "card"],
    ["53–looks 25", 25, "card"],
    ["53–25 physically", 25, "card"],
    ["53 / looks: 25", 25, "card"],
    ["53 chronologically, 25 physically", 25, "card"],
    ["53 appears “25”", 25, "card"],
    ["looks 25 despite being 53 years old", 25, "card"],
    ["350 years old / appears 25", 25, "card"],
    ["40, looks 5 years younger", 40, "card"],
    ["40, looks 5 years younger!", 40, "card"],
    ["53, looks 5–10 years younger", 53, "card"],
    ["42yrs 24 days old", 42, "card"],
    ["born May 1st, 42 years old", 42, "card"],
    ["born 25 Dec 85 (age 40)", 40, "card"],
  ])("says whether %s is the card's own number", (age, year, source) => {
    const spec = drawn({ age });
    expect(spec.age).toBe(year);
    expect(from(spec, "age")).toBe(source);
  });

  it.each([
    "",
    "ageless",
    "immortal",
    "unknown",
    "unclear",
    "n/a",
    "?",
    "300",
    "800 years old",
    "2010 years old",
    "1998",
    "born in 2010",
    "circa 2010",
    "~2010",
    "about 1999",
    "two years older than {{user}}",
    "two years older than {{user}}!",
    "two years older than {{user}}?",
    "5–10 years older than {{user}}",
    "5 to 10 years older than {{user}}",
    "born December 25, 1980",
    "born Dec. 25, 1980",
    "born 25 Dec 85",
    "born 12/24/1980",
    "born 1980-12-25",
    "born 25.12.1980",
  ])("falls back to a typical estimate for %j", (age) => {
    const spec = drawn({ age });
    expect(spec.age).toBe(30);
    expect(from(spec, "age")).toBe("estimate");
  });
});

describe("the body", () => {
  it.each([
    ["168cm", 168],
    ["1.78 m", 178],
    ["~170 cm", 170],
    ["5'6\"", 168],
    ["6 feet 1 inch", 185],
    ["1.8 m", 180],
    ["1,75m", 175],
    ["1m82", 182],
    ["5 ft 10.5 in", 179],
    ["6 ft 1.25 in", 186],
    ["1.68", 168],
    ["168.4 cm", 168],
  ])("keeps a stated height: %s", (height, cm) => {
    const spec = drawn({ height });
    expect(spec.height).toBe(cm);
    expect(from(spec, "height")).toBe("card");
  });

  it("keeps a stated weight in any unit", () => {
    expect(drawn({ height: "168cm", weight: "60kg" }).weight).toBe(60);
    expect(drawn({ height: "168cm", weight: "132 lbs" }).weight).toBe(60);
    expect(drawn({ height: "168cm", weight: "9 stone" }).weight).toBe(57);
    expect(drawn({ height: "168cm", weight: "10 st 7 lb" }).weight).toBe(67);
  });

  it("estimates what the card leaves open from the build, and says so", () => {
    const slim = drawn({ height: "170cm", build: "slim, long-legged build" });
    const heavy = drawn({ height: "170cm", build: "plump, soft build" });
    expect(slim.weight).toBeLessThan(heavy.weight - 20);
    expect(from(slim, "weight")).toBe("estimate");
    expect(from(slim, "build")).toBe("card");
    expect(drawn({ build: "tall and willowy" }).height).toBeGreaterThan(drawn({}).height);
  });

  it("uses the frame, age and tapes for missing dimensions without inventing a heavy build", () => {
    const fromText = (text: string) => readFigure(person({}), 42, { bmi: 36 }, text);
    const slim = fromText("A tall, waifish woman with long, slender legs.");
    const trained = fromText("She is tall and athletic with muscular arms.");
    expect(slim.height).toBe(trained.height);
    expect(slim.weight).toBeLessThan(trained.weight);
    expect(slim.proportions.legRatio).toBeGreaterThan(0);
    expect(slim.proportions.thighs).toBeLessThan(0);
    expect(trained.activity).toBeGreaterThanOrEqual(3);
    expect(trained.proportions.arms).toBeGreaterThan(0);
    expect(fromText("Waist 63 cm, hips 85 cm.").weight).toBeLessThan(
      fromText("Waist 77 cm, hips 98 cm.").weight,
    );
    expect(fromText("Weight 70 kg.").height).toBeGreaterThan(fromText("Weight 48 kg.").height);
    for (const spec of [
      fromText(""),
      fromText("Broad shoulders, a soft stomach and thick body hair."),
      fromText("Very little body fat. Not obese."),
      fromText("Waist 105 cm, hips 120 cm."),
      readFigure(person({ build: "heavy breasts, slim waist, broad shoulders" }), 42, { bmi: 36 }),
      drawn({ age: "90", build: "soft build" }, "male"),
      drawn({ age: "83" }, "male"),
    ]) {
      expect(spec.weight / (spec.height / 100) ** 2).toBeLessThan(25);
      expect(from(spec, "weight")).toBe("estimate");
    }
    expect(fromText("A tattoo of a skinny woman on her thigh.").weight).toBe(fromText("").weight);
    for (const build of [
      "heavy",
      "broad and big, chunky",
      "large build",
      "grande et corpulente",
      "soft, overweight build",
      "curvy, plus-size build",
      "thick, obese build",
      "average height, heavyset",
    ]) {
      expect(readFigure(person({ height: "170cm", build }), 42, { bmi: 33 }).weight).toBe(95);
    }
    expect(drawn({ age: "85" }).height).toBeLessThan(drawn({ age: "25" }).height);
    expect(fromText("Weight 94 kg. Height 168 cm.")).toMatchObject({ height: 168, weight: 94 });
    expect(fromText("Height 170 cm. BMI: 28.")).toMatchObject({ height: 170, weight: 81 });
    expect(
      readFigure(person({ height: "170cm" }, "male"), 42, { bmi: 33 }, "A stout, portly man.")
        .weight,
    ).toBe(95);
    for (const build of ["frail, underweight", "petite, waifish", "slender, underweight"])
      expect(readFigure(person({ height: "170cm", build }), 42, { bmi: 16.5 }).weight).toBe(48);
    expect(drawn({ build: "soft, overweight" }).weight).toBe(drawn({ build: "overweight" }).weight);
    expect(fromText("Petite, waifish woman.").weight).toBeLessThan(
      fromText("Petite woman.").weight,
    );
  });

  it("reads muscle and shape beside a stated weight", () => {
    const spec = drawn({ height: "185cm", weight: "95kg", build: "very muscular" }, "male");
    expect(spec.weight).toBe(95);
    expect(spec.activity).toBe(4);
    expect(drawn({ build: "hourglass figure" }).waist).toBeLessThan(0);
  });

  it("keeps stated girths as they are, whatever the build says beside them", () => {
    expect(drawn({ build: "athletic, 90-70-95" }).girths).toEqual({
      waist: 70,
      hips: 95,
      exact: true,
    });
    expect(drawn({ build: "90-52-90 cm" }).girths?.waist).toBe(52);
    expect(drawn({ build: "90-48-90 cm" }).girths).toMatchObject({ waist: 50, exact: false });
    for (const unit of ["cm", " in cm", " in centimetres"]) {
      expect(drawn({ build: `90-60-90${unit}` }).girths).toEqual({
        waist: 60,
        hips: 90,
        exact: true,
      });
    }
    expect(drawn({ build: "58-50-60 inches" }).girths?.waist).toBe(127);
    expect(drawn({ build: "36-24-36" }).girths?.waist).toBeCloseTo(61, 0);
    expect(drawn({ build: "athletic" }).girths).toBeNull();
  });

  it("reads independent tapes in either order and keeps their units local", () => {
    const fromText = (words: string) => readFigure(person({}), 12, undefined, words);
    expect(fromText("Waist narrow at 62cm; hips 93; bust 94 cm over 74 cm ribcage.")).toMatchObject(
      {
        girths: { waist: 62, hips: 93, exact: true },
        proportions: { bustGirth: 94, underbustGirth: 74 },
      },
    );
    expect(fromText("Waist: 62.5cm, hips: 95.5cm. 1.69 metres, around 58 kilos.")).toMatchObject({
      height: 169,
      weight: 58,
      girths: { waist: 62.5, hips: 95.5, exact: true },
    });
    const paired = fromText("Narrow ribcage, 62cm waist, 94cm hips.");
    expect(paired.proportions.underbustGirth).toBeUndefined();
    expect(paired.girths).toEqual({ waist: 62, hips: 94, exact: true });
    expect(fromText("25 inch waist, hips 36 inches. Stands 5′7″, weighs 132 lbs.")).toMatchObject({
      height: 170,
      weight: 60,
      girths: { waist: 63.5, hips: 91.44 },
    });
    expect(fromText("Waist narrow, around 63 centimetres.").girths).toEqual({
      waist: 63,
      exact: true,
    });
    expect(fromText("Hips modest, 94cm round.").girths).toEqual({ hips: 94, exact: true });
    expect(fromText("A 165 cm scarf, hips 10 cm wider than her waist. Lifts 80 kg.")).toMatchObject(
      {
        height: fromText("").height,
        weight: fromText("").weight,
        girths: null,
      },
    );
    const date = fromText("Born 1995-12-25. Carries a pack of 42kg.");
    expect(date.girths).toBeNull();
    expect(date.weight).toBe(fromText("").weight);
    expect(fromText("Waist narrow, 174cm tall.").girths).toBeNull();
    expect(fromText("Waist: slim, hips: wide, 155 cm, 45 kg.")).toMatchObject({
      height: 155,
      weight: 45,
      girths: null,
    });
    expect(
      fromText("Petite, slim waist, wide hips, 155 cm, 45 kg, long black hair."),
    ).toMatchObject({
      height: 155,
      weight: 45,
      girths: null,
    });
    expect(
      fromText(
        "Height 5′6″ (168 cm). Weight 125lbs (56.7kg). Used to have a 75 cm waist and 100 cm hips, now a 63 cm waist and 90 cm hips.",
      ),
    ).toMatchObject({ height: 168, weight: 57, girths: { waist: 63, hips: 90 } });
    expect(fromText("Weight 125lbs (76.7kg).").weight).toBe(fromText("").weight);
    expect(fromText("She weighs 62 kg after losing 14 kg.").weight).toBe(62);
    expect(fromText("After gaining 12 kg she weighs 68 kg.").weight).toBe(68);
  });

  it("keeps the direction and degree of named features even when summaries disagree", () => {
    const model = {
      heightCm: 175,
      weightKg: 65,
      hipsCm: 105,
      waistCm: 72,
      proportions: { shoulders: 0.6, thighs: 0.7, legRatio: -1, arms: 1.2, hipBreadth: -1 },
      face: { noseWidth: 1.4 },
      hipsOffsetCm: -3,
    };
    const source =
      "Height 169 cm, 58 kg. Shoulders are narrow, arms slim and strong. Legs long, thighs full. " +
      "Waist cinches to 62 cm. Flared hips, 94 cm round. Small, round buttocks. Flat soft stomach. " +
      "Oval face, high cheekbones, small narrow nose and deep-set green eyes.";
    const fit = readFigure(person({ build: "broad shoulders, waist 71cm" }), 3, model, source);
    const label = fit.facts.find(({ key }) => key === "build")?.value;
    expect(label).toContain("narrow shoulders, waist 62cm");
    expect(label).not.toContain("broad shoulders");
    expect(fit).toMatchObject({
      height: 169,
      weight: 58,
      girths: { waist: 62, hips: 94 },
      proportions: { thighs: 0.7, hipBreadth: 1 },
    });
    expect(fit.proportions.shoulders).toBeLessThan(0);
    expect(fit.proportions.arms).toBeLessThan(0);
    expect(fit.proportions.legRatio).toBeGreaterThan(0);
    expect(fit.proportions.belly).toBeLessThan(0);
    expect(fit.proportions.glutes).toBeLessThan(0);
    expect(fit.hips).toBeGreaterThan(0);
    expect(fit.face.noseWidth).toBeLessThan(0);
    expect(fit.face.cheekbones).toBeGreaterThan(0);
    expect(fit.face.eyeDepth).toBeGreaterThan(0);
    const mild = readFigure(
      person({}),
      3,
      undefined,
      "Shoulders slightly narrow. Not a wide waist, broad hips.",
    );
    expect(mild.proportions.shoulders).toBeGreaterThan(fit.proportions.shoulders);
    expect(mild.proportions.shoulders).toBeLessThan(0);
    expect(mild.waist).toBe(0);
    expect(mild.hips).toBeGreaterThan(0);
    expect(mild.weight).toBe(drawn({}).weight);
    const list = readFigure(person({}), 3, undefined, "Hips narrow, waist wide.");
    expect(list.hips).toBeLessThan(0);
    expect(list.waist).toBeGreaterThan(0);
    const denied = readFigure(
      person({}),
      3,
      { hipsOffsetCm: -3 },
      "She doesn't have wide hips. She used to have a slim waist. A small nose ring and a small chest tattoo.",
    );
    expect(denied).toMatchObject({ hips: -3, waist: 0, breast: drawn({}).breast });
    expect(denied.face.noseWidth).toBeUndefined();
    const lips = readFigure(person({}), 3, undefined, "Flat butt, full bottom lip.");
    expect(lips.hips).toBeLessThan(0);
    expect(lips.face.lipRatio).toBeGreaterThan(0);
    const old = readFigure(
      person({}),
      3,
      undefined,
      "She used to have wide hips, thick thighs and a tiny waist.",
    );
    expect(old.proportions).toEqual(drawn({}).proportions);
    expect(old).toMatchObject({ hips: 0, waist: 0 });
  });

  it("keeps what is said of one part from the whole body", () => {
    const shape = "narrow hips, flat belly and full, round glutes";
    for (const fit of [
      drawn({ build: shape }),
      drawn({ ass: shape }),
      readFigure(person({}), 42, undefined, shape),
    ]) {
      expect(fit.weight).toBe(drawn({}).weight);
      expect(fit.proportions).toMatchObject({ hipBreadth: -1, belly: -1.1, glutes: 1 });
      expect(fit.intimate.butt.shape).toBe("round");
    }
    expect(drawn({ ass: "broad pelvis, 99 cm hips, flat sculpted glutes" })).toMatchObject({
      girths: { hips: 99 },
      proportions: { hipBreadth: 1, glutes: -1.3 },
      intimate: { butt: { shape: "flat" } },
    });
    expect(drawn({ ass: "plump" }).weight).toBe(drawn({}).weight);
    expect(drawn({ build: "skinny with prominent hip bones" }).hips).toBe(0);
    expect(drawn({ ass: "wide hips, large flat butt" }).proportions.glutes).toBeLessThan(0);
    const lifted = readFigure(
      person({ ass: "lifted, no dimples" }),
      42,
      undefined,
      "Round glutes.",
    );
    expect(lifted.intimate.butt.shape).toBe("round");
    expect(lifted.intimate.butt.lift).toBeGreaterThan(0.2);
    expect(lifted.intimate.butt.dimples).toBeLessThan(0.2);
    expect(drawn({ build: "tall with a tiny waist" }).height).toBeGreaterThan(drawn({}).height);
    expect(drawn({ build: "tall with a tiny waist" }).waist).toBeLessThan(0);
    expect(drawn({ build: "slim with broad hips" })).toMatchObject({
      weight: drawn({ build: "slim" }).weight,
      hips: 5,
    });
    for (const thighs of [
      "thick muscular thighs",
      "thick, muscular thighs",
      "thick and muscular thighs",
    ]) {
      const slim = drawn({ build: "slim" });
      const { weight, hips } = drawn({ build: `slim with ${thighs}` });
      expect({ weight, hips }).toEqual({ weight: slim.weight, hips: slim.hips });
    }
    expect(drawn({ build: "tall, with a tiny, cinched waist" }).height).toBeGreaterThan(
      drawn({}).height,
    );
    expect(drawn({ build: "slender, muscular arms" }).weight).toBe(
      drawn({ build: "slender" }).weight,
    );
  });

  it.each(["a paunch", "slim with a small potbelly", "beer belly"])(
    "gives %s its waist",
    (build) => {
      const plain = drawn({ build: build.startsWith("slim") ? "slim" : "" }, "male");
      const { waist, height, weight } = drawn({ build }, "male");
      expect({ waist, height, weight }).toEqual({
        waist: 9,
        height: plain.height,
        weight: plain.weight,
      });
    },
  );

  it("shows a stated cup size as the card has it", () => {
    const bust = (breasts: string) =>
      drawn({ height: "168cm", weight: "60kg", breasts }).facts.find(({ key }) => key === "bust");
    expect(bust("EU 85D, round")).toEqual({ key: "bust", value: "EU 85D", from: "card" });
    expect(bust("C cup")).toEqual({ key: "bust", value: "C cup", from: "card" });
    expect(bust("large")?.from).toBe("estimate");
  });

  it("stays within what the body model covers", () => {
    const small = drawn({ height: "95cm", weight: "12kg" });
    expect(small.height).toBe(145);
    expect(from(small, "height")).toBe("estimate");
    expect(small.weight / 1.45 ** 2).toBeGreaterThanOrEqual(15);
    const giant = drawn({ height: "290cm" });
    expect(giant.height).toBe(205);
  });

  it("orders bust sizes by letter and band, and gives a man none", () => {
    const ml = (breasts: string) => drawn({ height: "168cm", weight: "60kg", breasts }).breast;
    expect(ml("EU 75B")).toBeLessThan(ml("EU 75D"));
    expect(ml("EU 75D")).toBeLessThan(ml("EU 85D"));
    expect(ml("eu 75d")).toBe(ml("EU 75D"));
    expect(ml("A cup")).toBe(ml("cup size a"));
    expect(ml("c cup")).toBe(ml("EU 75C"));
    expect(ml("cup size DD")).toBe(ml("DD"));
    expect(ml("cup size DD")).toBe(ml("34DD"));
    expect(ml("425 cc each")).toBe(425);
    expect(ml("850 mL total")).toBe(425);
    expect(ml("900 mL total (450 mL each)")).toBe(450);
    expect(ml("400 cc per side, 800 cc combined")).toBe(400);
    expect(ml("350 mL implants (700 mL total)")).toBe(ml("") + 350);
    expect(ml("350 mL implants, final volume 700 mL each")).toBe(700);
    for (const [phrase, size] of [
      ["small breast implants", 190],
      ["huge silicone implants", 1500],
      ["gigantic augmented breasts", 4000],
    ] as const) {
      expect(ml(phrase), phrase).toBe(size);
      expect(readFigure(person({}), 1, undefined, phrase).breast, phrase).toBe(size);
    }
    expect(readFigure(person({ breasts: "silicone implants" }), 1, { breastMl: 1120 }).breast).toBe(
      1120,
    );
    expect(ml("small 350 mL implants")).toBe(ml("") + 350);
    expect(
      readAppearance(person({}).anchor, "Considering huge silicone implants.").anchor.breasts,
    ).toBe("");
    const card = "Breast augmentation with 350 cc implants, final volume 650 mL each.";
    const before = person({
      breasts: "rounded, 400 cc implants per side, final volume 1200 mL total",
    });
    const repaired = readAppearance(before.anchor, card).anchor;
    expect(repaired.breasts).toBe("rounded, 350 mL implants per side, final volume 1300 mL total");
    expect(readAppearance(repaired, card).anchor).toEqual(repaired);
    for (const phrase of [
      "breast implants, 350cc each",
      "breasts are enhanced with 350 cc implants",
    ])
      expect(ml(phrase)).toBe(ml("") + 350);
    expect(ml("combined volume: 1,200 cc")).toBe(600);
    expect(ml("GG cup, 12,500 mL total")).toBe(6250);
    expect(ml("12500 cc each")).toBe(12500);
    expect(ml("7.5 litres each (15 L total)")).toBe(7500);
    expect(ml("2,5 L per side")).toBe(2500);
    expect(ml("32 L each")).toBe(32000);
    expect(ml("30 L")).toBe(30000);
    expect(ml("12 000 cm³ total")).toBe(6000);
    expect(ml(".5 L each")).toBe(500);
    expect(ml("EU 85D, heavy, lactating 2 litres a day")).toBe(ml("EU 85D"));
    expect(ml("500 mL of milk, breast volume 1.5 litres")).toBe(1500);
    expect(ml("30mm areolae")).toBe(ml(""));
    expect(ml("she’ll wear a large bra")).toBe(ml("large"));
    expect(ml("huge")).toBeLessThan(ml("massive"));
    expect(ml("gigantic")).toBeGreaterThan(ml("massive"));
    expect(ml("massive breasts, barely contained by her top")).toBe(ml("massive"));
    for (const phrase of [
      "massive breasts straining her tiny top",
      "massive breasts above a flat stomach",
      "massive breasts on her tiny frame",
      "tiny frame dwarfed by massive breasts",
      "a tiny top barely containing massive breasts",
      "flat stomach below enormous breasts",
      "massive, heavy breasts with tiny, pink nipples",
      "massive with tiny, pink nipples",
      "soft, massive, brown nipples",
    ]) {
      expect(ml(phrase)).toBe(ml("massive"));
    }
    expect(ml("huge breasts spilling out of a tiny crop top")).toBe(ml("huge"));
    expect(ml("huge breasts, tiny black bikini")).toBe(ml("huge"));
    expect(ml("tiny waist accentuating huge breasts")).toBe(ml("huge"));
    expect(ml("huge, dark nipples")).toBe(ml("huge"));
    expect(ml("small breasts with large, pink nipples")).toBe(ml("small"));
    expect(ml("enormous, barely fitting any bra")).toBe(ml("enormous"));
    for (const phrase of [
      "tiny perky breasts on a huge frame",
      "tiny perky",
      "tiny teardrop shape",
      "tiny bosom",
      "flat as a board",
      "barely there",
      "barely-there",
      "barely noticeable",
      "barely a handful",
    ]) {
      expect(ml(phrase)).toBe(ml("tiny"));
    }
    expect(ml("the size of watermelons")).toBe(ml("watermelon-sized"));
    expect(ml("the size of ripe watermelons")).toBe(ml("watermelon-sized"));
    expect(ml("as big as small watermelons")).toBe(ml("watermelon-sized"));
    expect(ml("immense")).toBe(ml("massive"));
    expect(ml("gigantomastia")).toBeGreaterThan(ml("macromastia"));
    expect(ml("severe gigantomastia with heavy, sagging breasts")).toBe(ml("gigantomastia"));
    expect(ml("very large breasts from gigantomastia")).toBe(ml("gigantomastia"));
    expect(ml("macromastia, full and heavy")).toBe(ml("macromastia"));
    expect(ml("no macromastia")).toBe(ml(""));
    expect(ml("each the size of a basketball")).toBe(ml("basketball-sized"));
    expect(ml("larger than a human head")).toBe(ml("basketball-sized"));
    expect(ml("bigger than basketballs")).toBeGreaterThan(ml("basketball-sized"));
    expect(ml("as big as beach balls")).toBe(ml("torso-sized"));
    expect(ml("breasts bigger than her head")).toBe(ml("larger than her head"));
    expect(ml("bigger than her torso")).toBe(ml("torso-sized"));
    expect(ml("torso-sized breasts")).toBeGreaterThan(ml("head-sized breasts"));
    expect(ml("large natural breasts, no breast augmentation")).toBe(ml("large"));
    expect(ml("no breasts")).toBe(0);
    expect(ml("no breast tissue")).toBe(0);
    const fromCard = readFigure(person({ breasts: "flat chest" }, "other"), undefined, {
      cupSize: "EU 75C",
    });
    expect(fromCard.breast).toBe(ml("EU 75C"));
    expect(fromCard.male).toBe(0.5);
    const mixed = drawn({ build: "34DD-25-36" });
    expect(mixed.breast).toBe(ml("34DD"));
    expect(mixed.girths?.waist).toBeCloseTo(63.5);
    expect(mixed.proportions.bustGirth).toBeNull();
    const measured = drawn({ build: "underbust 75 cm, bust 92 cm" });
    expect(measured.proportions.bustGirth).toBe(92);
    expect(measured.breast).toBe(ml("EU 75C"));
    expect(ml("small")).toBeLessThan(ml("large"));
    expect(drawn({}, "male").breast).toBe(0);
  });

  it("keeps cup size separate from a waifish frame and uses the stated band when present", () => {
    const read = (size: string) =>
      readFigure(person({ age: "32" }), 42, undefined, `A waifish woman with ${size} breasts.`);
    const plain = drawn({ age: "32", build: "waifish" });
    const full = read("GG cup");
    expect(full).toMatchObject({ height: plain.height, weight: plain.weight, waist: plain.waist });
    expect(full.breast).toBeGreaterThan(plain.breast);
    for (const text of ["GG-cup", "double-G", "GG-sized", "GG"])
      expect(read(text).breast).toBe(full.breast);
    expect(read("UK 30GG").breast).toBeLessThan(full.breast);
    expect(read("UK 34GG").breast).toBeGreaterThan(full.breast);
    const changed = readFigure(
      person({ age: "32" }),
      42,
      undefined,
      "A waifish young woman. She used to wear 32C, now she wears 34GG.",
    );
    expect(changed).toMatchObject({ weight: plain.weight, breast: read("UK 34GG").breast });
    expect(readFigure(person({}), 42, undefined, "A GG logo and a 30 mm watch.").breast).toBe(
      drawn({}).breast,
    );
  });

  it("keeps ordinary prose, decades and gram weights out of the card's bra measurements", () => {
    for (const breasts of [
      "large, spilling out of a cup",
      "large enough to cup a handful",
      "large, spilling over her bra’s cups",
      "large, straining her bra's cups",
    ]) {
      expect(drawn({ breasts }).breast).toBe(drawn({ breasts: "large" }).breast);
    }
    for (const build of [
      "90-60-90 a curvy hourglass",
      "fit for a woman in her 30s",
      "built like a 90s supermodel",
      "90-60-90 V-shaped back",
    ]) {
      const shape = drawn({ build, breasts: "small, perky" });
      expect(shape.breast).toBe(drawn({ breasts: "small" }).breast);
      expect(from(shape, "bust")).toBe("estimate");
    }
    for (const breasts of ["400 g each", "100g each"]) {
      expect(from(drawn({ breasts }), "bust")).toBe("estimate");
      const read = readFigure(person({ breasts }), undefined, { cupSize: "EU 75B" });
      expect(read.facts.find((f) => f.key === "bust")?.value).toBe("EU 75B");
    }
  });

  it("takes a body between the two where the card states no gender", () => {
    expect(drawn({}, "other").male).toBe(0.5);
    expect(drawn({ breasts: "flat chest, cannot fill a cup" }, "other").male).toBe(0.5);
    expect(drawn({ breasts: "C cup" }, "other").male).toBe(0);
  });
});

describe("the looks", () => {
  it("keeps local directions when the rest of the silhouette suggests another balance", () => {
    const pear = readFigure(
      person({}),
      42,
      undefined,
      "Pear build with narrow hips and a flat seat.",
    );
    expect(pear.proportions).toMatchObject({ hipBreadth: -1, glutes: -1.3 });
    expect(pear.proportions.thighs).toBeGreaterThan(0);
    expect(pear.proportions.shoulders).toBeLessThan(0);
    const inverted = drawn({ build: "inverted triangle" });
    expect(inverted.proportions.shoulders).toBeGreaterThan(0);
    expect(inverted.hips).toBeLessThan(0);
    for (const read of [
      (build: string) => drawn({ build }),
      (text: string) => readFigure(person({}), 42, undefined, text),
    ]) {
      expect(read("slim bottom hourglass figure")).toMatchObject({
        weight: drawn({ build: "slim" }).weight,
        hips: 6,
        proportions: { glutes: 0.8, thighs: 0.6 },
      });
      expect(read("muscular V-shaped torso")).toMatchObject({
        weight: drawn({ build: "muscular" }).weight,
        proportions: { hipBreadth: inverted.proportions.hipBreadth },
      });
    }
  });

  it("uses a blended starting frame only for missing measurements and proportions", () => {
    const nordic = drawn({ ethnicity: "Swedish" });
    const east = drawn({ ethnicity: "Japanese" });
    const mixed = drawn({ ethnicity: "Swedish-Japanese" });
    expect(mixed.height).toBeGreaterThan(east.height);
    expect(mixed.height).toBeLessThan(nordic.height);
    expect(mixed.proportions.legRatio).toBeCloseTo(
      (nordic.proportions.legRatio + east.proportions.legRatio) / 2,
      1,
    );
    expect(drawn({ ethnicity: "European and Japanese" }).height).toBeGreaterThan(east.height);
    const looks = { height: "164cm", weight: "58kg", build: "long torso, short legs, broad hips" };
    const stated = drawn(looks);
    for (const ethnicity of ["Kenyan", "Lithuanian", "Brazilian", "Indian", "German"]) {
      expect(drawn({ ...looks, ethnicity })).toMatchObject({
        height: 164,
        weight: 58,
        proportions: stated.proportions,
      });
    }
    expect(stated.proportions.legRatio).toBeLessThan(0);
    expect(drawn({ skin: "dark brown", name: "Asia" }).proportions).toEqual(drawn({}).proportions);
  });

  it("reads colours, and falls back to what is typical for the ethnicity", () => {
    expect(drawn({ skin: "deep brown skin" }).skin.tone).toBeGreaterThan(0.8);
    expect(drawn({ skin: "pale, freckled skin with a pink undertone" }).skin).toMatchObject({
      freckles: 1,
      tint: null,
    });
    expect(drawn({ ethnicity: "Nigerian" }).skin.tone).toBeGreaterThan(
      drawn({ ethnicity: "Irish" }).skin.tone,
    );
    expect(drawn({ skin: "emerald green skin", ethnicity: "orc" }).skin.tint).not.toBeNull();
    expect(drawn({ skin: "fair skin with blue veins" }).skin.tint).toBeNull();
  });

  it("weighs several ethnicities, and reads American as where someone lives", () => {
    expect(drawn({ ethnicity: "Japanese-German" }).groups).toMatchObject({
      asian: 0.5,
      white: 0.5,
    });
    expect(drawn({ ethnicity: "African American" }).groups).toMatchObject({ black: 1, white: 0 });
    expect(drawn({ ethnicity: "Native American" }).groups.asian).toBeGreaterThan(0.5);
    for (const ethnicity of ["South Asian", "South-Asian"]) {
      expect(drawn({ ethnicity }).groups).toMatchObject({ asian: 0, middleEastern: 0.6 });
    }
    expect(drawn({ ethnicity: "American" }).groups.white).toBe(1);
  });

  it("blends only the subject's references without turning them into stated features", () => {
    const ref = (ethnicity: string) => drawn({ ethnicity }).faceReference;
    const value = (ethnicity: string, axis: FaceAxis) => {
      const n = ref(ethnicity)?.[axis];
      if (n === undefined) throw new Error(`Missing ${axis} for ${ethnicity}`);
      return n;
    };
    const nordic = drawn({ ethnicity: "Swedish" });
    const blend = ref("Swedish-Finnish and Japanese American");
    expect(nordic.face).toEqual({});
    expect(from(nordic, "face")).toBe("estimate");
    expect(nordic.faceReference?.faceWidth).toBeUndefined();
    expect(blend?.faceWidth).toBeCloseTo(value("Japanese", "faceWidth") / 2);
    expect(blend?.noseWidth).toBeCloseTo(
      (value("Japanese", "noseWidth") + value("Swedish", "noseWidth")) / 2,
    );
    expect(value("Latvian", "noseHeight")).toBeGreaterThan(value("Swedish", "noseHeight"));
    expect(value("Russian", "eyeWidth")).toBeCloseTo((34.5 - 31) / 2);
    expect(value("Spanish", "noseHeight")).toBeCloseTo((54.7 - 51.6) / 4);
    expect(ref("Spanish")?.faceWidth).toBeUndefined();
    expect(value("West Asian", "eyeWidth")).toBeCloseTo((31.8 - 31) / 2);
    expect(drawn({ ethnicity: "West Asian" }, "male").faceReference?.eyeWidth).toBeCloseTo(
      (32.5 - 32) / 2,
    );
    expect(ref("Japanese-American")).toEqual(ref("Japanese"));
    expect(ref("South East Asian")).toEqual(ref("Southeast Asian"));
    expect(value("African American", "noseWidth")).toBeGreaterThan(0);
    for (const [mixed, source] of [
      ["Haitian and French", "French"],
      ["Tibetan and Japanese", "Japanese"],
      ["Tibetan-Japanese", "Japanese"],
      ["Hmong Vietnamese", "Vietnamese"],
      ["Bosnian / Swedish", "Swedish"],
      ["Black British", "British"],
      ["White South African", "South African"],
      ["Japanese-Mapuche", "Japanese"],
    ] as const) {
      expect(value(mixed, "noseWidth")).toBeCloseTo(value(source, "noseWidth") / 2);
    }
    expect(ref("Taiwanese")).toEqual(ref("East Asian"));
    for (const [region, local] of [
      ["Central African", "Angolan"],
      ["West Asian", "Kurdish"],
      ["Iranian", "Iranian West Asian"],
      ["Central Asian", "Uzbek"],
      ["Spanish", "Southern European, Spanish"],
      ["Russian", "Eastern European / Russian"],
      ["Southern European", "Mediterranean"],
      ["Italian", "Mediterranean, Italian"],
      ["Italian", "White, Italian"],
      ["Spanish", "Caucasian (Spanish)"],
      ["Moroccan", "Mediterranean, Moroccan"],
      ["Egyptian", "Middle Eastern (Egyptian)"],
      ["Lithuanian", "Eastern European (Lithuanian)"],
      ["Japanese, American", "American, Japanese"],
      ["Southern European", "Maltese"],
      ["Norwegian", "Caucasian, Norwegian"],
      ["Nigerian", "Black, Nigerian"],
      ["Nigerian", "African (Nigerian)"],
      ["Japanese", "Asian, Japanese"],
      ["Japanese", "East Asian / Japanese"],
      ["Colombian", "Latina (Colombian)"],
      ["Afro-Caribbean", "African Caribbean"],
      ["Singaporean Chinese", "Chinese"],
      ["Ukrainian-Russian", "Ukrainian and Russian"],
      ["Filipino-Vietnamese", "Filipino and Vietnamese"],
      ["Kurdish-Yemeni", "Kurdish and Yemeni"],
      ["Egyptian", "Egyptian Arab"],
      ["Latin American", "Hispanic"],
    ] as const) {
      const a = drawn({ ethnicity: region });
      const b = drawn({ ethnicity: local });
      expect(a.faceGroups ?? a.groups).toEqual(b.faceGroups ?? b.groups);
      expect(a.faceReference).toEqual(b.faceReference);
      expect(a.faceVariation).toEqual(b.faceVariation);
    }
    for (const ethnicity of ["Dominican and Haitian", "Haitian-Dominican"]) {
      const both = drawn({ ethnicity });
      expect(both.faceGroups ?? both.groups).toEqual(both.groups);
      expect(both.faceReference).toBeUndefined();
      expect(value(`${ethnicity}, French`, "noseWidth")).toBeCloseTo(
        value("French", "noseWidth") / 3,
      );
    }
    const extracted = readFigure(person({ ethnicity: "Angolan" }), 12, { groups: { asian: 1 } });
    expect(extracted.faceGroups ?? extracted.groups).toMatchObject({ asian: 1 });
    const stated = readFigure(person({ ethnicity: "Japanese", face: "long nose" }), 12, {
      face: { noseWidth: 0, eyeWidth: 1 },
    });
    expect(stated.faceReference?.jawWidth).toBeDefined();
    for (const axis of ["noseWidth", "noseHeight", "noseProjection", "eyeWidth"] as const)
      expect(stated.faceReference?.[axis]).toBeUndefined();
    for (const ethnicity of ["", "Martian", "West Indian", "American Indian"]) {
      expect(
        drawn({ ethnicity, name: "Kenya", skin: "dark", face: "Japanese nose" }).faceReference,
      ).toBeUndefined();
    }
  });

  it("gives an adjective to the noun beside it alone", () => {
    const { face } = drawn({
      face: "oval face, small upturned nose, full lips",
      eyes: "green, almond-shaped",
    });
    expect(face.noseTilt).toBeGreaterThan(1);
    expect(face.noseLength).toBeLessThan(0);
    expect(face.lips).toBeGreaterThan(1);
    expect(face.eyeTilt).toBeGreaterThan(1);
    expect(face.jawWidth).toBeLessThan(0);
    expect(face.mouthWidth).toBeUndefined();
    const details = drawn({
      eyes: "green, almond-shaped, wide-set thin arched brows, hooded lids",
      face: "thin upper lip and full lower lip, hooked nose, cleft chin",
      skin: "no mole, rosy cheeks",
    }).face;
    expect(details).toMatchObject({
      almond: 1.45,
      browGap: 1.45,
      browThickness: -1.45,
      browArch: 1.45,
      hooding: 1.45,
      upperLip: -1.45,
      lowerLip: 1.45,
      noseCurve: 1.45,
      chinCleft: 1.45,
      flush: 1.45,
    });
    expect(details.lips).toBeUndefined();
    expect(details.eyeSpacing).toBeUndefined();
    expect(details.beautyMark).toBeUndefined();
    const offFace = readFigure(
      person({
        skin: "olive skin, scar on left thigh, mole on her chest, mole on left ass cheek, scar on pussy lips",
        face: "no beauty mark",
        eyes: "no dark circles under the eyes",
      }),
      12,
      { face: { scar: 1, beautyMark: 1 } },
    );
    expect(offFace.face.scar).toBeUndefined();
    expect(offFace.face.beautyMark).toBeUndefined();
    expect(offFace.face.underEye).toBeUndefined();
    const lips = drawn({ skin: "mole on the bottom lip, scar on the right upper lip" });
    expect(lips.faceMark?.[1]).toBe(1527);
    expect(lips.faceScar).toEqual([-10, 1539]);
    const marked = drawn({ skin: "scar on the left cheek, mole under the right eye" });
    expect(marked.face).toMatchObject({ scar: 1.45, beautyMark: 1.45 });
    expect(marked.faceScar?.[0]).toBeGreaterThan(0);
    expect(marked.faceMark?.[0]).toBeLessThan(0);
    const side = drawn({ skin: "scar at the left temple, mole on the right earlobe" });
    expect(side.faceScar?.[0]).toBeGreaterThan(50);
    expect(side.faceMark?.[0]).toBeLessThan(-70);
    expect(drawn({ skin: "mole on her right eyelid" }).faceMark?.[0]).toBeLessThan(0);
    expect(drawn({ eyes: "downturned almond eyes" }).face.eyeTilt).toBeLessThan(0);
    const features = readFigure(
      person({}),
      12,
      undefined,
      "Face oval with a strong jaw. A narrow nose, wide-set eyes.",
    );
    expect(features.face.faceLength).toBeGreaterThan(0);
    expect(features.face.jawWidth).toBeGreaterThan(0);
    const outline = drawn({ face: "a diamond-shaped, broad jaw, full beard" }).face;
    expect(outline.cheekbones).toBeGreaterThan(0);
    expect(outline.chinWidth).toBeLessThan(0);
    expect(outline.jawWidth).toBeGreaterThan(0);
    expect(outline.faceWidth).toBeUndefined();
    const listed = drawn({
      face: "long, straight nose, full, pouty lips, square, strong jaw",
    }).face;
    expect(listed).toMatchObject({ noseLength: 1.6, noseWidth: -1.3, lips: 1.8, jawWidth: 1.6 });
    expect(listed.faceWidth).toBeUndefined();
    expect(listed.faceLength).toBeUndefined();
    expect(listed.chinWidth).toBeUndefined();
    expect(drawn({ face: "long, narrow, upturned nose" }).face).toMatchObject({
      noseLength: 1.6,
      noseWidth: -1.3,
      noseTilt: 1.9,
    });
    const description =
      "a long but straight nose, strong, narrow jaw, small, dark mole above her lip, full lips";
    for (const fit of [
      drawn({ face: description }),
      readFigure(person({}), 12, undefined, description),
    ]) {
      expect(fit.face).toEqual({
        noseWidth: -1.3,
        noseLength: 1.6,
        jawWidth: -1.3,
        lips: 1.8,
        beautyMark: 1.45,
      });
      expect(fit.faceMark?.[1]).toBe(1547);
    }
    expect(drawn({ face: "round, small nose, small, faded scar on the chin" }).face).toEqual({
      ...drawn({ face: "round face, small nose" }).face,
      scar: 1.45,
    });
    const modifiers = "a very long, high-bridged, narrow nose, heart-shaped, full lips";
    for (const fit of [
      drawn({ ethnicity: "Japanese", face: modifiers }),
      readFigure(person({ ethnicity: "Japanese" }), 12, undefined, modifiers),
    ]) {
      expect(fit.face).toEqual({
        noseLength: 2.16,
        noseBridge: 1.5,
        noseWidth: -1.3,
        cupidsBow: 1.45,
        lips: 1.8,
      });
      expect(fit.faceReference?.noseHeight).toBeUndefined();
    }
    for (const face of [
      "round, wire-rimmed glasses",
      "round, thin, wire-rimmed glasses",
      "oval, wire-rimmed glasses",
      "round, wire-rimmed glasses perched on her nose",
      "thin, metal frames resting on her nose",
      "a small, silver nose ring",
      "a small nose piercing",
      "a short, trimmed beard along his jaw",
      "long, dark hair framing her face",
    ])
      expect(drawn({ face }).face, face).toEqual({});
    const eyes = "wide-set piercing blue eyes";
    const jaw = "strong stubble-covered jaw";
    const background = { ethnicity: "Latvian" };
    for (const fit of [
      drawn({ ...background, eyes, face: jaw }),
      readFigure(person(background), 12, undefined, `${eyes}, ${jaw}`),
    ]) {
      expect(fit.face).toEqual({ eyeSpacing: 1.5, jawWidth: 1.6 });
      expect(fit.faceReference?.eyeSpacing).toBeUndefined();
    }
    const anchor = person({ face: "oval face, small upturned nose, full lips" }).anchor;
    expect(readAppearance(anchor, "a small, upturned nose").anchor.face).toBe(anchor.face);
    expect(drawn({ face: "glasses perched on a narrow nose" }).face).toEqual({ noseWidth: -1.3 });
    expect(drawn({ face: "a very long, straight nose under his glasses" }).face).toEqual({
      noseLength: 2.16,
      noseWidth: -1.3,
    });
    expect(drawn({ face: "wide set, large eyes" }).face).toEqual(
      drawn({ face: "wide-set, large eyes" }).face,
    );
    expect(drawn({ face: "long, narrow, and upturned nose" }).face).toEqual(
      drawn({ face: "long, narrow, upturned nose" }).face,
    );
    const trailing = "jaw is strong but narrow, nose is long, narrow and upturned";
    const punctuated = "her jaw is strong, but narrow, her nose is long, narrow, and upturned";
    for (const fit of [
      drawn({ face: trailing }),
      readFigure(person({}), 12, undefined, trailing),
      drawn({ face: punctuated }),
      readFigure(person({}), 12, undefined, punctuated),
    ]) {
      expect(fit.face).toMatchObject({
        jawWidth: -1.3,
        noseLength: 1.6,
        noseWidth: -1.3,
        noseTilt: 1.9,
      });
    }
    expect(
      drawn({ face: "a mole, small and dark, above her lip, very full, pouty lips" }).face,
    ).toEqual({ beautyMark: 1.45, lips: 2.43, lipProjection: 1.45 });
    const paired = drawn({
      face: "small, flat nose, small and full lips, strong, pointed chin, strong, narrow jaw",
    }).face;
    expect(paired).toMatchObject({
      noseWidth: 1.8,
      noseLength: -1.5,
      lips: 1.8,
      mouthWidth: -1.3,
      chinWidth: -1.7,
      chinProjection: 1.5,
      jawWidth: -1.3,
    });
    expect(
      readFigure(
        person({ ethnicity: "Thai" }),
        12,
        { face: { noseWidth: 2 } },
        "A rectangular face with a narrow nose.",
      ).face,
    ).toMatchObject({
      faceLength: 1,
      jawWidth: 1.7,
      noseWidth: -1.3,
    });
  });

  it("separates eye spacing, hair length and skin detail from adjacent features", () => {
    const fit = readFigure(
      person({ hair: "brown hair" }),
      12,
      undefined,
      "A dusting of freckles across the nose. Hair falls in loose waves to her waist. Wide-set green eyes.",
    );
    expect(fit.face.eyeSpacing).toBeGreaterThan(0);
    expect(fit.face.eyeSize).toBeUndefined();
    expect(fit.hair).toMatchObject({ length: 0.74, curl: 0.36 });
    expect(fit.waist).toBe(0);
    expect(fit.skin.freckles).toBeGreaterThan(0);
    expect(fit.skin.tone).toBe(drawn({}).skin.tone);
    const plain = readFigure(
      person({}),
      12,
      undefined,
      "No visible freckles. Red hair, leather belt reaching her waist. 30D tights.",
    );
    expect(plain.skin.freckles).toBe(0);
    expect(plain.hair.length).toBe(drawn({}).hair.length);
    expect(plain.breast).toBe(drawn({}).breast);
  });

  it("reads hair by length, texture, colour and how it is worn", () => {
    const long = drawn({ hair: "waist-length wavy black hair in a braid with blue tips" }).hair;
    expect(long).toMatchObject({ length: 0.74, tie: "braid" });
    expect(long.root[2]).toBeLessThan(0.02);
    expect(long.tip[2]).toBeGreaterThan(0.2);
    expect(drawn({ hair: "short black curls" }, "male").hair).toMatchObject({
      length: 0.085,
      curl: 0.68,
    });
    expect(drawn({ hair: "bald" }, "male").hair.length).toBe(0);
    expect(drawn({ hair: "undercut" }, "male").hair.sides).toBeLessThan(0.02);
    const shaved = drawn({ hair: "long black hair in a ponytail with shaved sides" }).hair;
    expect(shaved).toMatchObject({ length: 0.55, tie: "ponytail" });
    expect(shaved.sides).toBeLessThan(0.02);
    expect(drawn({ hair: "long black hair with an undercut and shaved sides" }).hair.length).toBe(
      0.55,
    );
    expect(drawn({ hair: "black ponytail with shaved sides" }).hair).toMatchObject({
      length: 0.5,
      tie: "ponytail",
    });
    expect(drawn({ hair: "brown hair in loose curls" }).hair.curl).toBeLessThan(0.5);
    expect(drawn({ hair: "low ponytail", ethnicity: "Nigerian" }, "male").hair).toMatchObject({
      curl: 0.9,
      parting: "side",
    });
    expect(drawn({ hair: "blonde bob with bangs", ethnicity: "Japanese" }).hair).toMatchObject({
      style: "Bob",
      length: 0.25,
      curl: 0.03,
      fringe: true,
    });
    expect(drawn({ hair: "pixie cut with long bangs" }).hair).toMatchObject({
      style: "Pixie",
      length: 0.083,
      fringe: true,
    });
    expect(drawn({ hair: "wet high ponytail with loose curls" }).hair).toMatchObject({
      style: "High ponytail",
      tie: "ponytail",
      condition: "Wet",
      curl: 0.46,
    });
    expect(drawn({ hair: "side-parted long hair" }).hair).toMatchObject({
      length: 0.55,
      sides: 0.55,
      parting: "side",
    });
    expect(drawn({ hair: "blonde hair with buzzed sides" }).hair).toMatchObject({
      length: 0.055,
      sides: 0.012,
    });
    expect(drawn({ hair: "dreadlocks in a high ponytail" }).hair).toMatchObject({
      style: "High ponytail",
      locks: true,
    });
    expect(drawn({ hair: "half-up bob" }).hair).toMatchObject({ style: "Half-up", length: 0.25 });
    expect(drawn({ hair: "waist-length undercut ponytail" }).hair).toMatchObject({
      style: "Undercut pony",
      tie: "ponytail",
      sides: 0.005,
      length: 0.74,
    });
    expect(drawn({ hair: "wavy skater cut with long bangs" }).hair).toMatchObject({
      style: "Skater cut",
      length: 0.082,
      fringe: true,
      curl: 0.36,
    });
    expect(drawn({ hair: "short soft crop" }).hair.length).toBe(0.032);
    expect(drawn({ hair: "very short brush cut" }).hair.length).toBe(0.031);
    expect(drawn({ hair: "chin-length brush cut" }).hair.length).toBe(0.25);
  });

  it("gives a beard to the man described with one", () => {
    expect(drawn({ face: "square jaw, neatly trimmed beard" }, "male").beard).toBe("short");
    expect(drawn({ face: "short dark beard" }, "male").beard).toBe("short");
    expect(drawn({ face: "three-day beard" }, "male").beard).toBe("stubble");
    expect(drawn({ face: "beard: none" }, "male").cleanShaven).toBe(true);
    expect(drawn({ face: "Beard: neatly trimmed" }, "male").beard).toBe("short");
    expect(drawn({ face: "Facial hair: moustache" }, "male").beard).toBe("moustache");
    expect(drawn({ face: "thick moustache and beard" }, "male").beard).toBe("full");
    expect(drawn({ face: "moustache and goatee" }, "male").beard).toBe("goatee");
    expect(drawn({ face: "grey moustache and short beard" }, "male").beard).toBe("short");
    for (const face of [
      "shaved off his beard last spring",
      "keeps his beard shaved",
      "no hint of stubble",
      "jaw free of stubble",
    ])
      expect(drawn({ face }, "male"), face).toMatchObject({ beard: "none", cleanShaven: true });
    expect(drawn({ face: "square jaw" }, "male").beard).toBe("none");
    const man = person({}, "male");
    expect(readFigure(man, 12, undefined, "Clean-shaven head, full beard.").beard).toBe("full");
    expect(drawn({ face: "no beard, just a moustache" }, "male").beard).toBe("moustache");
    expect(drawn({ face: "no beard, moustache or stubble" }, "male").cleanShaven).toBe(true);
  });

  it("reads pubic grooming with negations, hair-scoped clauses and a fact source", () => {
    const fallback = drawn({});
    expect(fallback.pubic).toBe("natural");
    expect(fallback.facts.find(({ key }) => key === "grooming")).toEqual({
      key: "grooming",
      value: "Natural",
      from: "estimate",
    });

    const trimmed = drawn({ genitals: "smooth skin, neatly trimmed hair" });
    expect(trimmed.pubic).toBe("trimmed");
    expect(trimmed.facts.find(({ key }) => key === "grooming")).toEqual({
      key: "grooming",
      value: "Trimmed",
      from: "card",
    });

    expect(drawn({ genitals: "not shaved" }).pubic).toBe("natural");
    expect(from(drawn({ genitals: "not shaved" }), "grooming")).toBe("card");
    expect(drawn({ genitals: "not waxed" }).pubic).toBe("natural");
    expect(drawn({ genitals: "not clean-shaven" }).pubic).toBe("natural");
    expect(drawn({ genitals: "not clean shaven" }).pubic).toBe("natural");
    expect(drawn({ genitals: "not trimmed" }).pubic).toBe("natural");
    expect(drawn({ genitals: "not shaved or trimmed" }).pubic).toBe("natural");
    expect(drawn({ genitals: "not trimmed or shaved" }).pubic).toBe("natural");
    expect(drawn({ genitals: "neither shaved nor trimmed" }).pubic).toBe("natural");
    expect(drawn({ genitals: "not shaved, neatly trimmed" }).pubic).toBe("trimmed");
    const hairless = drawn({ genitals: "naturally hairless" });
    expect(hairless.pubic).toBe("none");
    expect(hairless.facts.find(({ key }) => key === "grooming")).toEqual({
      key: "grooming",
      value: "No pubic hair",
      from: "card",
    });
    expect(drawn({ genitals: "no pubic hair" }).pubic).toBe("none");
    expect(from(drawn({ genitals: "no pubic hair" }), "grooming")).toBe("card");
    expect(drawn({ genitals: "short shaft, thick natural hair" }).pubic).toBe("natural");
    expect(from(drawn({ genitals: "short shaft, thick natural hair" }), "grooming")).toBe("card");
    expect(drawn({ genitals: "clean-shaven, smooth" }).pubic).toBe("none");
    expect(drawn({ genitals: "neatly trimmed" }).pubic).toBe("trimmed");
    expect(drawn({ genitals: "placeholder genitals" }).pubic).toBe("natural");
    expect(from(drawn({ genitals: "placeholder genitals" }), "grooming")).toBe("estimate");
  });

  it("reads intimate nipple, areola, male and female anatomy variations across phenotypes", () => {
    const puffyFair = drawn({
      ethnicity: "Swedish",
      skin: "very fair skin",
      breasts: "EU 75C, puffy pale pink nipples, wide areolas",
      genitals: "shaved, neatly tucked innie",
    });
    expect(puffyFair.intimate.nipples.shape).toBe("puffy");
    expect(puffyFair.intimate.nipples.areolaScale).toBeGreaterThan(1.2);
    expect(puffyFair.intimate.nipples.pigmentShift).toBeLessThan(-0.5);
    expect(puffyFair.intimate.nipples.roseShift).toBeGreaterThan(0.5);
    expect(puffyFair.intimate.vulva.minora).toBe("tucked");

    const deepOutie = drawn({
      ethnicity: "Nigerian",
      skin: "deep brown skin",
      breasts: "EU 75D, large dark brown areolas, prominent nipples",
      genitals: "prominent outie labia, plump mound, prominent clit",
    });
    expect(deepOutie.intimate.nipples.shape).toBe("prominent");
    expect(deepOutie.intimate.nipples.pigmentShift).toBeGreaterThan(0.5);
    expect(deepOutie.intimate.vulva.minora).toBe("prominent");
    expect(deepOutie.intimate.vulva.majoraFullness).toBeGreaterThan(1.2);
    expect(deepOutie.intimate.vulva.clitorisScale).toBeGreaterThan(1.2);

    const inverted = drawn({ breasts: "EU 75C, inverted dusty rose nipples" });
    expect(inverted.intimate.nipples.shape).toBe("inverted");
    expect(inverted.intimate.nipples.pigmentShift).toBeCloseTo(0.08, 2);
    expect(inverted.intimate.nipples.roseShift).toBeCloseTo(0.45, 2);
    const plainRose = drawn({ breasts: "EU 75C, rose nipples" });
    expect(plainRose.intimate.nipples.pigmentShift).toBeCloseTo(-0.35, 2);
    expect(plainRose.intimate.nipples.roseShift).toBeCloseTo(0.65, 2);

    const flatSmall = drawn({ breasts: "EU 75B, small areolas, flat nipples" });
    expect(flatSmall.intimate.nipples.shape).toBe("flat");
    expect(flatSmall.intimate.nipples.areolaScale).toBeLessThan(0.85);
    expect(drawn({ breasts: "EU 75C, classic pink nipples" }).intimate.nipples.shape).toBe(
      "classic",
    );

    const uncut = drawn({ genitals: "uncut, 7.5 inches, curved up, grower" }, "male");
    expect(uncut.intimate.penis.foreskin).toBe("intact");
    expect(uncut.intimate.penis.erectLength).toBeCloseTo(19.05, 1);
    expect(uncut.intimate.penis.flaccidLength).toBeLessThan(uncut.intimate.penis.erectLength * 0.6);
    expect(uncut.intimate.penis.curveUp).toBeGreaterThan(0.5);

    const cut = drawn(
      {
        genitals:
          "circumcised, 8.5 inches, thick girthy, flared mushroom head, heavy low-hanging balls, shower",
      },
      "male",
    );
    expect(cut.intimate.penis.foreskin).toBe("circumcised");
    expect(cut.intimate.penis.erectLength).toBeCloseTo(21.59, 1);
    expect(cut.intimate.penis.erectGirth).toBeGreaterThan(13.8);
    expect(cut.intimate.penis.glansFlare).toBeGreaterThan(1.2);
    expect(cut.intimate.penis.scrotumHang).toBeGreaterThan(1.2);
    expect(cut.intimate.penis.flaccidLength).toBeGreaterThan(cut.intimate.penis.erectLength * 0.6);

    // Negation & explicit removal handling for circumcision, nipple shapes and labia minora.
    expect(drawn({ genitals: "not circumcised" }, "male").intimate.penis.foreskin).toBe("intact");
    expect(drawn({ genitals: "not uncut" }, "male").intimate.penis.foreskin).toBe("circumcised");
    expect(
      drawn({ genitals: "circumcised, foreskin removed" }, "male").intimate.penis.foreskin,
    ).toBe("circumcised");
    expect(drawn({ genitals: "short foreskin" }, "male").intimate.penis.foreskin).toBe("partial");
    expect(drawn({ breasts: "not inverted nipples" }).intimate.nipples.shape).not.toBe("inverted");
    const baseNip = drawn({});
    const notPromNip = drawn({ breasts: "not prominent nipples" });
    expect(notPromNip.intimate.nipples.shape).not.toBe("prominent");
    expect(notPromNip.intimate.nipples.papillaScale).toBeCloseTo(
      baseNip.intimate.nipples.papillaScale,
      4,
    );
    expect(drawn({ genitals: "no visible inner lips" }).intimate.vulva.minora).not.toBe(
      "prominent",
    );
    expect(drawn({ genitals: "not small labia" }).intimate.vulva.minora).not.toBe("tucked");
    const baseVulva = drawn({ genitals: "vulva" }).intimate.vulva;
    expect(
      drawn({ genitals: "vulva, not a large clitoris" }).intimate.vulva.clitorisScale,
    ).toBeCloseTo(baseVulva.clitorisScale, 4);
    expect(drawn({ breasts: "nipples (inverted)" }).intimate.nipples.shape).toBe("inverted");

    // Clause-local length/girth & independent flaccid/erect retention (including parenthesized/mixed forms).
    for (const phrase of [
      "8 inches long, 5 inches girth",
      "5 inches thick 8 inches long",
      "8 inches long (girth: 5 inches)",
      "8 inches long girth: 5 inches",
      "5 inches of girth, 8 inches long",
      "8 inches erect girth: 5 inches",
      "5 inches (girth), 8 inches (long)",
    ]) {
      const m = drawn({ genitals: phrase }, "male");
      expect(m.intimate.penis.erectLength).toBeCloseTo(20.32, 1);
      expect(m.intimate.penis.erectGirth).toBeCloseTo(12.7, 1);
    }
    const baseMale = drawn({}, "male");
    const girthOnly = drawn({ genitals: "5 inches thick" }, "male");
    expect(girthOnly.intimate.penis.erectGirth).toBeCloseTo(12.7, 1);
    expect(girthOnly.intimate.penis.erectLength).toBeCloseTo(
      baseMale.intimate.penis.erectLength,
      2,
    );
    expect(drawn({ genitals: "girth 5 inches" }, "male").intimate.penis.erectGirth).toBeCloseTo(
      12.7,
      1,
    );

    for (const phrase of [
      "9 cm soft, 19 cm erect",
      "19 cm erect, 9 cm soft",
      "flaccid 9 cm erect 19 cm",
      "19 cm erect (soft: 9 cm)",
      "9 cm soft (erect: 19 cm)",
      "9 cm (soft), 19 cm (erect)",
      "19 cm (erect), 9 cm (soft)",
    ]) {
      const s = drawn({ genitals: phrase }, "male");
      expect(s.intimate.penis.flaccidLength).toBeCloseTo(9, 1);
      expect(s.intimate.penis.erectLength).toBeCloseTo(19, 1);
    }
    const softOnly = drawn({ genitals: "10 cm flaccid" }, "male");
    expect(softOnly.intimate.penis.flaccidLength).toBeCloseTo(10, 1);
    expect(softOnly.intimate.penis.erectLength).toBeGreaterThan(12);

    // Explicit anatomy resolution independent of body-proportion gender, respecting negated organs.
    const otherMale = drawn({ genitals: "uncut penis, 7 inches" }, "other");
    expect(otherMale.male).toBe(0.5);
    expect(otherMale.intimate.anatomy).toBe("male");
    expect(otherMale.intimate.penis.foreskin).toBe("intact");
    expect(otherMale.intimate.penis.erectLength).toBeCloseTo(17.78, 1);
    expect(drawn({ genitals: "erect clit, prominent outie" }, "male").intimate.anatomy).toBe(
      "female",
    );
    expect(drawn({ genitals: "no penis" }, "female").intimate.anatomy).toBe("female");
    expect(drawn({ genitals: "penis, no vagina" }, "female").intimate.anatomy).toBe("male");
    expect(drawn({ genitals: "vulva, no penis" }, "male").intimate.anatomy).toBe("female");
    expect(drawn({ genitals: "no vagina, penis present" }, "female").intimate.anatomy).toBe("male");
    expect(drawn({ genitals: "no penis, vulva present" }, "male").intimate.anatomy).toBe("female");

    // Part-specific descriptors do not skew unrelated dimensions, body skin tone, or bust volume.
    for (const phrase of [
      "short foreskin",
      "large balls",
      "heavy balls",
      "huge balls",
      "thick pubic hair",
      "penis, 6 cm long pubic hair",
    ]) {
      const p = drawn({ genitals: phrase }, "male").intimate.penis;
      expect(p.erectLength).toBeCloseTo(baseMale.intimate.penis.erectLength, 2);
      expect(p.erectGirth).toBeCloseTo(baseMale.intimate.penis.erectGirth, 2);
    }
    const longPenisOnly = drawn({ genitals: "long penis" }, "male").intimate.penis;
    expect(
      drawn({ genitals: "long penis but small balls" }, "male").intimate.penis.erectLength,
    ).toBeCloseTo(longPenisOnly.erectLength, 2);
    const paleDarkNips = drawn({ skin: "pale skin, dark brown nipples" });
    expect(paleDarkNips.skin.tone).toBeLessThan(0.2);
    expect(paleDarkNips.intimate.nipples.pigmentShift).toBeGreaterThan(0.7);
    const paleParenNips = drawn({ skin: "pale skin, nipples (dark brown)" });
    expect(paleParenNips.skin.tone).toBeLessThan(0.2);
    expect(paleParenNips.intimate.nipples.pigmentShift).toBeGreaterThan(0.7);
    const deepPinkNips = drawn({ skin: "deep brown skin (pink nipples)" });
    expect(deepPinkNips.skin.tone).toBeGreaterThan(0.85);
    expect(from(deepPinkNips, "skin")).toBe("card");
    expect(deepPinkNips.intimate.nipples.roseShift).toBeGreaterThan(0.5);
    const baseFemale = drawn({ height: "168cm", weight: "60kg" });
    const smallBust = drawn({ height: "168cm", weight: "60kg", breasts: "small breasts" });
    const largeBust = drawn({ height: "168cm", weight: "60kg", breasts: "large breasts" });
    expect(
      drawn({ height: "168cm", weight: "60kg", breasts: "small breasts, nipples (large)" }).breast,
    ).toBe(smallBust.breast);
    expect(
      drawn({ height: "168cm", weight: "60kg", breasts: "small breasts bearing pink nipples" })
        .breast,
    ).toBe(smallBust.breast);
    expect(
      drawn({ height: "168cm", weight: "60kg", breasts: "large breasts (pink nipples)" }).breast,
    ).toBe(largeBust.breast);
    expect(
      drawn({ height: "168cm", weight: "60kg", breasts: "large breasts / pink nipples" }).breast,
    ).toBe(largeBust.breast);
    expect(drawn({ height: "168cm", weight: "60kg", breasts: "large areolas" }).breast).toBe(
      baseFemale.breast,
    );
    expect(drawn({ height: "168cm", weight: "60kg", breasts: "flat nipples" }).breast).toBe(
      baseFemale.breast,
    );

    // Independent PRNG streams keep unrelated seeded traits stable across local edits.
    const base75C = drawn({ breasts: "EU 75C" });
    const edited75C = drawn({ breasts: "EU 75C, prominent nipples" });
    expect(edited75C.intimate.vulva).toEqual(base75C.intimate.vulva);
    expect(edited75C.intimate.penis).toEqual(base75C.intimate.penis);

    // Lateral curve sign convention: +x is anatomical left, -x is anatomical right.
    expect(drawn({ genitals: "curved left" }, "male").intimate.penis.curveSide).toBeGreaterThan(0);
    expect(drawn({ genitals: "curved right" }, "male").intimate.penis.curveSide).toBeLessThan(0);
  });

  it("parses distinct breast shapes and vulva/labia shapes with variations, modifiers, and negation isolation", () => {
    // All 14 distinct breast shape archetypes (including perky, silicone augmented, and full).
    const breastCases: readonly (readonly [string, string])[] = [
      ["EU 75C, round breasts", "round"],
      ["EU 75C, perky upturned breasts", "perky"],
      ["EU 75D, silicone augmented breasts", "augmented"],
      ["EU 75D, fake implants", "augmented"],
      ["EU 75D, full lush breasts", "full"],
      ["EU 75C, teardrop breasts", "teardrop"],
      ["EU 75D, bell-shaped breasts", "bell"],
      ["EU 75B, athletic breasts", "athletic"],
      ["EU 75C, east-west breasts", "eastWest"],
      ["EU 75C, side-set breasts", "sideSet"],
      ["EU 75C, close-set breasts", "closeSet"],
      ["EU 75B, slender breasts", "slender"],
      ["EU 75C, conical breasts", "conical"],
      ["EU 75D, relaxed pendulous breasts", "relaxed"],
      ["EU 75C, asymmetric breasts", "asymmetric"],
    ];
    for (const [text, expected] of breastCases) {
      expect(drawn({ breasts: text }).intimate.breasts.shape).toBe(expected);
    }

    const roundB = drawn({ breasts: "EU 75C, round breasts" }).intimate.breasts;
    const perkyB = drawn({ breasts: "EU 75C, perky breasts" }).intimate.breasts;
    const augB = drawn({ breasts: "EU 75C, silicone implants" }).intimate.breasts;
    const fullB = drawn({ breasts: "EU 75C, full breasts" }).intimate.breasts;
    const bellB = drawn({ breasts: "EU 75C, bell-shaped breasts" }).intimate.breasts;
    const relaxedB = drawn({ breasts: "EU 75C, relaxed pendulous breasts" }).intimate.breasts;
    const athleticB = drawn({ breasts: "EU 75C, athletic breasts" }).intimate.breasts;
    const conicalB = drawn({ breasts: "EU 75C, conical breasts" }).intimate.breasts;
    const eastWestB = drawn({ breasts: "EU 75C, east-west breasts" }).intimate.breasts;
    const closeSetB = drawn({ breasts: "EU 75C, close-set breasts" }).intimate.breasts;
    const sideSetB = drawn({ breasts: "EU 75C, side-set breasts" }).intimate.breasts;
    const asymLeftB = drawn({ breasts: "EU 75C, asymmetric, left larger" }).intimate.breasts;
    const asymRightB = drawn({ breasts: "EU 75C, asymmetric, right larger" }).intimate.breasts;

    expect(augB.firmness).toBeGreaterThan(perkyB.firmness + 0.08);
    const largeImplant = drawn({ age: "90", breasts: "1600 mL each, silicone implants" });
    expect(largeImplant.breast).toBe(1600);
    expect(largeImplant.intimate.breasts.firmness).toBe(augB.firmness);
    expect(largeImplant.intimate.breasts.ptosis).toBe(augB.ptosis);
    expect(perkyB.firmness).toBeGreaterThan(relaxedB.firmness + 0.45);
    expect(augB.upperFullness).toBeGreaterThan(roundB.upperFullness + 0.15);
    expect(fullB.lowerFullness).toBeGreaterThan(athleticB.lowerFullness + 0.3);
    expect(roundB.upperFullness).toBeGreaterThan(bellB.upperFullness + 0.35);
    expect(bellB.lowerFullness).toBeGreaterThan(athleticB.lowerFullness + 0.3);
    expect(relaxedB.ptosis).toBeGreaterThan(roundB.ptosis + 0.5);
    expect(conicalB.conicality).toBeGreaterThan(roundB.conicality + 0.45);
    expect(conicalB.projection).toBeGreaterThan(athleticB.projection + 0.18);
    expect(eastWestB.splay).toBeGreaterThan(closeSetB.splay + 0.6);
    expect(sideSetB.spacing).toBeGreaterThan(closeSetB.spacing + 0.55);
    expect(asymLeftB.asymmetry).toBeGreaterThan(0.14);
    expect(asymRightB.asymmetry).toBeLessThan(-0.14);

    // Negation exclusion & cross-trait isolation for breasts.
    expect(drawn({ breasts: "not conical breasts" }).intimate.breasts.shape).not.toBe("conical");
    expect(drawn({ breasts: "not augmented, natural breasts" }).intimate.breasts.shape).not.toBe(
      "augmented",
    );
    expect(drawn({ breasts: "not saggy or pendulous" }).intimate.breasts.shape).not.toBe("relaxed");
    const noImplants = drawn({ breasts: "EU 75C, no silicone implants" }).intimate.breasts;
    expect(noImplants.shape).not.toBe("augmented");
    expect(noImplants.firmness).toBeLessThan(0.92);
    expect(noImplants.upperFullness).toBeLessThan(1.34);
    const naturalVolume = drawn({ breasts: "EU 75C" }).breast;
    for (const phrase of [
      "EU 75C, no breast implants",
      "EU 75C, without any breast implants",
      "EU 75C, without saline implants",
      "EU 75C, neither round breasts nor breast implants",
      "EU 75C, no boob job",
      "EU 75C, not surgically enhanced",
    ]) {
      const figure = drawn({ breasts: phrase });
      expect(figure.breast).toBe(naturalVolume);
      const b = figure.intimate.breasts;
      expect(b.shape).not.toBe("augmented");
      expect(b.firmness).toBeLessThan(0.92);
      expect(b.upperFullness).toBeLessThan(1.34);
    }
    expect(
      drawn({ breasts: "EU 75C, neither round breasts nor breast implants" }).intimate.breasts
        .shape,
    ).not.toBe("round");
    expect(drawn({ breasts: "EU 75C, not lush breasts" }).intimate.breasts.shape).not.toBe("full");
    expect(drawn({ breasts: "not conical, round breasts" }).intimate.breasts.shape).toBe("round");

    // All 9 distinct butt shape archetypes with modifiers & negations.
    const buttCases: readonly (readonly [string, string])[] = [
      ["round apple butt", "round"],
      ["firm, high, round buttocks", "round"],
      ["round, sagging buttocks", "saggy"],
      ["toned but flat glutes", "flat"],
      ["high bubble butt with upper shelf", "bubble"],
      ["heart-shaped peachy butt", "heart"],
      ["pear-shaped heavy bottom", "pear"],
      ["square H-shaped butt", "square"],
      ["narrow V-shaped butt", "vShape"],
      ["athletic muscular glutes", "athletic"],
      ["saggy drooping butt", "saggy"],
      ["flat pancake butt", "flat"],
      ["flat glutes", "flat"],
      ["round glutes", "round"],
      ["saggy glutes", "saggy"],
    ];
    for (const [ass, expected] of buttCases) {
      expect(drawn({ ass }).intimate.butt.shape).toBe(expected);
    }
    const bubbleButt = drawn({ ass: "bubble butt" }).intimate.butt;
    const heartButt = drawn({ ass: "heart-shaped butt" }).intimate.butt;
    const pearButt = drawn({ ass: "pear-shaped butt" }).intimate.butt;
    const vButt = drawn({ ass: "V-shaped butt" }).intimate.butt;
    const athleticButt = drawn({ ass: "athletic muscular glutes" }).intimate.butt;
    const saggyButt = drawn({ ass: "saggy butt" }).intimate.butt;
    const flatButt = drawn({ ass: "flat butt" }).intimate.butt;
    expect(bubbleButt.projection).toBeGreaterThan(flatButt.projection + 0.45);
    expect(bubbleButt.upperFullness).toBeGreaterThan(pearButt.upperFullness + 0.25);
    expect(bubbleButt.cleftDepth).toBeGreaterThan(flatButt.cleftDepth + 0.35);
    expect(heartButt.lowerFullness).toBeGreaterThan(vButt.lowerFullness + 0.35);
    expect(athleticButt.hipDip).toBeGreaterThan(bubbleButt.hipDip + 0.2);
    expect(saggyButt.lift).toBeLessThan(bubbleButt.lift - 0.5);
    expect(drawn({ ass: "not flat, not saggy" }).intimate.butt.shape).not.toBe("flat");
    expect(drawn({ ass: "not flat, not saggy" }).intimate.butt.shape).not.toBe("saggy");
    expect(drawn({ ass: "not narrow" }).intimate.butt.shape).not.toBe("flat");
    expect(drawn({ ass: "round butt, no dimples" }).intimate.butt.dimples).toBeLessThanOrEqual(
      0.14,
    );
    // Negated seat words (including compound multi-adjective phrases) must not alter shape, hips, glutes SD, or projection/width.
    const pearRef = drawn({ ass: "pear-shaped butt" });
    for (const negatedAss of [
      "pear-shaped butt, not huge",
      "pear-shaped butt, not a huge bubble butt",
      "pear-shaped butt, neither a flat butt nor a huge bubble butt",
      "pear-shaped butt, not a big round or bubble butt",
      "pear-shaped butt, not flat",
      "pear-shaped butt, not wide or prominent",
      "pear-shaped butt, not protruding or voluminous",
    ]) {
      const negPear = drawn({ ass: negatedAss });
      expect(negPear.intimate.butt.shape).toBe("pear");
      expect(negPear.hips).toBe(pearRef.hips);
      expect(negPear.proportions.glutes).toBe(pearRef.proportions.glutes);
      expect(negPear.intimate.butt.projection).toBeCloseTo(pearRef.intimate.butt.projection, 6);
      expect(negPear.intimate.butt.width).toBeCloseTo(pearRef.intimate.butt.width, 6);
    }
    // Negated size qualifiers must not veto an explicit round or flat silhouette.
    expect(drawn({ ass: "round butt, not overly large" }).intimate.butt.shape).toBe("round");
    expect(drawn({ ass: "flat butt, not overly narrow" }).intimate.butt.shape).toBe("flat");
    expect(drawn({ ass: "not flat, round butt" }).intimate.butt.shape).toBe("round");
    const noHipDipOrDimples = drawn({
      ass: "round butt, without any hip dips or dimples",
    }).intimate.butt;
    expect(noHipDipOrDimples.hipDip).toBeLessThanOrEqual(0.12);
    expect(noHipDipOrDimples.dimples).toBeLessThanOrEqual(0.14);
    const smallRef = drawn({ height: "168cm", weight: "60kg", breasts: "small breasts" });
    expect(
      drawn({ height: "168cm", weight: "60kg", breasts: "small breasts, full lower pole" }).breast,
    ).toBe(smallRef.breast);
    expect(
      drawn({ height: "168cm", weight: "60kg", breasts: "small breasts, heavy hanging" }).breast,
    ).toBe(smallRef.breast);
    const flatChestPinkNip = drawn({ breasts: "flat chest bearing pink nipples" });
    expect(flatChestPinkNip.intimate.nipples.shape).not.toBe("flat");
    const baseBreast = drawn({ breasts: "EU 75C" }).intimate.breasts;
    expect(drawn({ breasts: "EU 75C, inverted dark brown nipples" }).intimate.breasts).toEqual(
      baseBreast,
    );

    // All 8 distinct vulva/labia shape archetypes.
    const vulvaCases: readonly (readonly [string, string])[] = [
      ["shaved, barbie closed slit innie", "closed"],
      ["shaved, tulip vulva", "tulip"],
      ["shaved, horseshoe labia", "horseshoe"],
      ["shaved, curtain labia", "curtain"],
      ["shaved, butterfly labia", "butterfly"],
      ["shaved, asymmetric labia", "asymmetric"],
      ["shaved, puffy vulva", "puffy"],
      ["shaved, open vulva, parted outer lips", "open"],
      ["labia minora neatly tucked inside the labia majora", "closed"],
      ["the labia majora completely cover the labia minora", "closed"],
      ["short inner lips", "closed"],
      ["peekaboo petals", "tulip"],
      ["vulva open at the top", "horseshoe"],
      ["her vulva is open anteriorly", "horseshoe"],
      ["the outer lips are parted at the top", "horseshoe"],
      ["anteriorly parted labia majora", "horseshoe"],
      ["dangling lips", "curtain"],
      ["dangly little petals", "curtain"],
      ["pendulous labia minora", "curtain"],
      ["inner lips that hang down", "curtain"],
      ["inner lips that droop", "curtain"],
      ["frilly petals", "butterfly"],
      ["right labium minus is longer", "asymmetric"],
      ["one inner lip is longer than the other", "asymmetric"],
      ["one inner lip hangs lower than the other", "asymmetric"],
      ["left labia minora are slightly fuller", "asymmetric"],
      ["pillowy labia majora", "puffy"],
      ["outer labia are parted", "open"],
      ["outer lips that are open", "open"],
      ["outtie, neither dangling inner lips nor ribbon petals", "butterfly"],
      ["outie, not flared labia minora", "curtain"],
      ["outtie, she does not have dangling inner lips", "butterfly"],
    ];
    for (const [text, expected] of vulvaCases) {
      expect(drawn({ genitals: text }).intimate.vulva.shape, text).toBe(expected);
    }
    const outie = drawn({ genitals: "outie" }).intimate.vulva;
    expect(drawn({ genitals: "she doesn't have an outtie vulva" }).intimate.vulva.minora).not.toBe(
      "prominent",
    );
    expect(drawn({ genitals: "outtie" }).intimate.vulva).toEqual(outie);
    expect(drawn({ genitals: "inner lips that stick out" }).intimate.vulva).toEqual(outie);
    expect(
      drawn({ genitals: "labia minora protrude beyond the labia majora" }).intimate.vulva,
    ).toEqual(outie);
    expect(
      drawn({ genitals: "right labium minus is longer" }).intimate.vulva.asymmetry,
    ).toBeLessThan(-0.35);

    const closedV = drawn({ genitals: "shaved, closed innie" }).intimate.vulva;
    const tulipV = drawn({ genitals: "shaved, tulip vulva" }).intimate.vulva;
    const horseshoeV = drawn({ genitals: "shaved, horseshoe labia" }).intimate.vulva;
    const curtainV = drawn({ genitals: "shaved, curtain labia" }).intimate.vulva;
    const butterflyV = drawn({ genitals: "shaved, butterfly labia" }).intimate.vulva;
    const asymV = drawn({ genitals: "shaved, asymmetric labia, left lip longer" }).intimate.vulva;
    const puffyV = drawn({ genitals: "shaved, puffy vulva" }).intimate.vulva;
    const openV = drawn({ genitals: "shaved, open vulva" }).intimate.vulva;

    expect(closedV.minora).toBe("tucked");
    expect(closedV.majoraSpread).toBeLessThan(0.75);
    expect(tulipV.minora).toBe("flush");
    expect(tulipV.majoraFullness).toBeGreaterThan(1.05);
    expect(horseshoeV.minoraPeak).toBeLessThan(curtainV.minoraPeak - 0.2);
    expect(butterflyV.minoraFlare).toBeGreaterThan(curtainV.minoraFlare + 0.5);
    expect(butterflyV.minoraRuffle).toBeGreaterThan(curtainV.minoraRuffle + 0.45);
    expect(asymV.asymmetry).toBeGreaterThan(0.35);
    expect(puffyV.monsFullness).toBeGreaterThan(openV.monsFullness + 0.4);
    expect(puffyV.majoraFullness).toBeGreaterThan(openV.majoraFullness + 0.4);
    expect(openV.majoraSpread).toBeGreaterThan(closedV.majoraSpread + 0.5);
    expect(openV.hoodCoverage).toBeLessThan(closedV.hoodCoverage - 0.35);

    // Secondary modifiers & negations on vulva shapes.
    expect(drawn({ genitals: "not butterfly" }).intimate.vulva.shape).not.toBe("butterfly");
    expect(drawn({ genitals: "not puffy" }).intimate.vulva.shape).not.toBe("puffy");
    expect(drawn({ genitals: "outie, not curtain" }).intimate.vulva.shape).toBe("butterfly");
    // Neither adjective in a shared-noun denial should change the flare.
    const excluded = drawn({ genitals: "outie, neither curtain nor butterfly" }).intimate.vulva;
    for (const phrase of [
      "neither dangling nor flared",
      "inner lips are not flared or dangling",
      "labia minora are neither winged nor pendulous",
      "not draped or winged",
    ]) {
      expect(drawn({ genitals: `outie, ${phrase}` }).intimate.vulva, phrase).toEqual(excluded);
    }
    expect(
      drawn({ genitals: "curtain labia, darker edges, exposed clit" }).intimate.vulva
        .marginDarkening,
    ).toBeGreaterThan(0.8);
    expect(
      drawn({ genitals: "curtain labia, darker edges, exposed clit" }).intimate.vulva.hoodCoverage,
    ).toBeLessThan(0.42);
    expect(
      drawn({ genitals: "closed vulva, exposed clitoris" }).intimate.vulva.hoodCoverage,
    ).toBeLessThan(0.42);
    expect(
      drawn({ genitals: "closed vulva, parted hood" }).intimate.vulva.majoraSpread,
    ).toBeCloseTo(drawn({ genitals: "closed vulva" }).intimate.vulva.majoraSpread, 4);

    // Directional left/right asymmetry holds even on other named shapes.
    expect(
      drawn({ genitals: "butterfly labia, left lip longer" }).intimate.vulva.asymmetry,
    ).toBeGreaterThan(0.35);
    expect(
      drawn({ genitals: "butterfly labia, right lip longer" }).intimate.vulva.asymmetry,
    ).toBeLessThan(-0.35);
    expect(
      drawn({ breasts: "round breasts, left larger" }).intimate.breasts.asymmetry,
    ).toBeGreaterThan(0.14);
    expect(
      drawn({ breasts: "round breasts, right larger" }).intimate.breasts.asymmetry,
    ).toBeLessThan(-0.14);

    // Primary anatomy beats weak secondary hints & negated hints.
    expect(drawn({ genitals: "penis, pubic mound" }, "other").intimate.anatomy).toBe("male");
    expect(drawn({ genitals: "vulva, no foreskin" }, "male").intimate.anatomy).toBe("female");
    expect(drawn({ genitals: "clitoral glans, outtie" }).intimate.anatomy).toBe("female");

    // Approximate, hyphenated, and unpunctuated adjacent measurements.
    const approx = drawn({ genitals: "penis, around 7 inches long" }, "male").intimate.penis;
    expect(approx.erectLength).toBeCloseTo(17.78, 1);
    expect(approx.erectGirth).toBeCloseTo(drawn({}, "male").intimate.penis.erectGirth, 2);
    const noPunct = drawn({ genitals: "19 cm erect girth 12 cm" }, "male").intimate.penis;
    expect(noPunct.erectLength).toBeCloseTo(19, 1);
    expect(noPunct.erectGirth).toBeCloseTo(12, 1);
    expect(drawn({ genitals: "7-inch penis" }, "male").intimate.penis.erectLength).toBeCloseTo(
      17.78,
      1,
    );

    // Coordinated adjectives, mixed nipple/areola phrases, parenthesized nipple sizes, and full round bust.
    expect(
      drawn({
        height: "168cm",
        weight: "60kg",
        breasts: "small breasts with large and dark nipples",
      }).breast,
    ).toBe(smallRef.breast);
    const coordNip = drawn({ breasts: "small breasts with large and dark nipples" }).intimate
      .nipples;
    expect(coordNip.papillaScale).toBeGreaterThan(1.2);
    expect(coordNip.pigmentShift).toBeGreaterThan(0.45);
    expect(
      drawn({ breasts: "EU 75C, small nipples surrounded by large areolas" }).intimate.nipples
        .areolaScale,
    ).toBeGreaterThan(1.2);
    expect(drawn({ breasts: "EU 75C, nipples (tiny)" }).intimate.nipples.papillaScale).toBeCloseTo(
      drawn({ breasts: "EU 75C, tiny nipples" }).intimate.nipples.papillaScale,
      4,
    );
    expect(drawn({ breasts: "EU 75C, nipples (large)" }).intimate.nipples.papillaScale).toBeCloseTo(
      drawn({ breasts: "EU 75C, large nipples" }).intimate.nipples.papillaScale,
      4,
    );
    expect(drawn({ breasts: "full round breasts" }).breast).toBe(
      drawn({ breasts: "full breasts" }).breast,
    );

    // Negated penis & nipple descriptors and pubic-hair color isolation.
    const baseMaleP = drawn({}, "male").intimate.penis;
    const negMaleP = drawn({ genitals: "not large, not thick, not curved left" }, "male").intimate
      .penis;
    expect(negMaleP.erectLength).toBeCloseTo(baseMaleP.erectLength, 2);
    expect(negMaleP.erectGirth).toBeCloseTo(baseMaleP.erectGirth, 2);
    expect(negMaleP.curveSide).toBeCloseTo(baseMaleP.curveSide, 4);
    expect(drawn({ breasts: "not dark brown nipples" }).intimate.nipples.pigmentShift).toBeCloseTo(
      drawn({}).intimate.nipples.pigmentShift,
      4,
    );
    const notInvOrPuffy = drawn({ breasts: "not inverted or puffy nipples" }).intimate.nipples
      .shape;
    expect(notInvOrPuffy).not.toBe("inverted");
    expect(notInvOrPuffy).not.toBe("puffy");
    expect(drawn({ genitals: "vulva, dark pubic hair" }).intimate.vulva.pigmentShift).toBeCloseTo(
      drawn({ genitals: "vulva" }).intimate.vulva.pigmentShift,
      4,
    );
    expect(
      drawn({ genitals: "penis, dark pubic hair" }, "male").intimate.penis.pigmentShift,
    ).toBeCloseTo(drawn({ genitals: "penis" }, "male").intimate.penis.pigmentShift, 4);

    // Round 2 parser regressions: compound negated organs, independent clauses around "and",
    // parenthetical conjunctions, adjacent measurement orders, mixed nipple/areola parentheticals,
    // mixed-category negations & compound colors, exhausted vulva shape fallback, and post-nominal hair color.
    expect(drawn({ genitals: "penis, no labia minora" }, "other").intimate.anatomy).toBe("male");
    expect(drawn({ genitals: "penis, no labia majora or minora" }, "other").intimate.anatomy).toBe(
      "male",
    );
    expect(
      drawn({ breasts: "round breasts, right larger and small nipples" }).intimate.breasts
        .asymmetry,
    ).toBeLessThan(-0.14);
    expect(
      drawn({ breasts: "round breasts, right larger and small nipples" }).intimate.nipples
        .papillaScale,
    ).toBeLessThan(0.85);
    expect(
      drawn({ genitals: "well endowed and neatly trimmed pubic hair" }, "male").intimate.penis
        .erectLength,
    ).toBeCloseTo(drawn({ genitals: "well endowed" }, "male").intimate.penis.erectLength, 2);
    const parenConj = drawn({
      height: "168cm",
      weight: "60kg",
      breasts: "small breasts with nipples (dark and large)",
    });
    expect(parenConj.breast).toBe(smallRef.breast);
    expect(parenConj.intimate.nipples.pigmentShift).toBeGreaterThan(0.45);
    expect(parenConj.intimate.nipples.papillaScale).toBeGreaterThan(1.2);
    for (const measureText of [
      "erect 19 cm girth 12 cm",
      "19 cm erect length 12 cm girth",
      "19 cm erect girth 12 cm",
      "12 cm girth 19 cm erect",
    ]) {
      const m = drawn({ genitals: measureText }, "male").intimate.penis;
      expect(m.erectLength).toBeCloseTo(19, 1);
      expect(m.erectGirth).toBeCloseTo(12, 1);
    }
    const postSmallLargeAr = drawn({
      breasts: "EU 75C, nipples (small) surrounded by large areolas",
    }).intimate.nipples;
    expect(postSmallLargeAr.areolaScale).toBeGreaterThan(1.2);
    expect(postSmallLargeAr.papillaScale).toBeLessThan(0.85);
    const postTinyOnLargeAr = drawn({
      breasts: "EU 75C, nipples (tiny) on large areolas",
    }).intimate.nipples;
    expect(postTinyOnLargeAr.papillaScale).toBeLessThan(0.85);
    expect(postTinyOnLargeAr.areolaScale).toBeGreaterThan(1.2);
    const baseNip = drawn({}).intimate.nipples;
    const notDarkOrPuffy = drawn({ breasts: "not dark or puffy nipples" }).intimate.nipples;
    expect(notDarkOrPuffy.shape).not.toBe("puffy");
    expect(notDarkOrPuffy.pigmentShift).toBeCloseTo(baseNip.pigmentShift, 4);
    const neitherLargeNorDark = drawn({ breasts: "neither large nor dark nipples" }).intimate
      .nipples;
    expect(neitherLargeNorDark.papillaScale).toBeCloseTo(baseNip.papillaScale, 4);
    expect(neitherLargeNorDark.pigmentShift).toBeCloseTo(baseNip.pigmentShift, 4);
    expect(
      drawn({ genitals: "penis, not dark brown" }, "male").intimate.penis.pigmentShift,
    ).toBeCloseTo(baseMaleP.pigmentShift, 4);
    expect(drawn({ genitals: "vulva, not dark brown" }).intimate.vulva.pigmentShift).toBeCloseTo(
      drawn({ genitals: "vulva" }).intimate.vulva.pigmentShift,
      4,
    );
    const outieExcl = drawn({ genitals: "outie, not butterfly or curtain" }).intimate.vulva;
    expect(outieExcl.shape).not.toBe("butterfly");
    expect(outieExcl.shape).not.toBe("curtain");
    expect(outieExcl.minora).toBe("prominent");
    const longNotCurtain = drawn({ genitals: "long labia, not curtain" }).intimate.vulva;
    expect(longNotCurtain.shape).not.toBe("curtain");
    expect(longNotCurtain.minora).toBe("prominent");
    expect(
      drawn({ genitals: "vulva, pubic hair is dark over the mons" }).intimate.vulva.pigmentShift,
    ).toBeCloseTo(drawn({ genitals: "vulva" }).intimate.vulva.pigmentShift, 4);
    expect(
      drawn({ genitals: "vulva, pubic hair is thick and dark over the mons" }).intimate.vulva
        .pigmentShift,
    ).toBeCloseTo(drawn({ genitals: "vulva" }).intimate.vulva.pigmentShift, 4);

    // Round 3 parser regressions: qualified second negated organs, stacked adjectives before "and",
    // 3-value unpunctuated measurements, round/connector nipple-areola scoping, lopsided alias negation,
    // short hair predicate isolation, and coordinated skin color preservation after hair predicates.
    expect(
      drawn({ genitals: "penis, no labia minora or visible labia majora" }, "other").intimate
        .anatomy,
    ).toBe("male");
    expect(drawn({ genitals: "vulva, no penis or visible scrotum" }, "male").intimate.anatomy).toBe(
      "female",
    );
    const stackedBust = drawn({
      height: "168cm",
      weight: "60kg",
      breasts: "small breasts with large pink and puffy nipples",
    });
    expect(stackedBust.breast).toBe(smallRef.breast);
    expect(stackedBust.intimate.nipples.shape).toBe("puffy");
    expect(stackedBust.intimate.nipples.roseShift).toBeGreaterThan(0.5);
    expect(stackedBust.intimate.nipples.papillaScale).toBeGreaterThan(1.2);
    expect(
      drawn({ genitals: "penis, short dark and curly pubic hair" }, "male").intimate.penis
        .erectLength,
    ).toBeCloseTo(baseMaleP.erectLength, 2);
    const threeVal = drawn({ genitals: "19 cm erect girth 12 cm flaccid girth 10 cm" }, "male")
      .intimate.penis;
    expect(threeVal.erectLength).toBeCloseTo(19, 1);
    expect(threeVal.erectGirth).toBeCloseTo(12, 1);
    expect(threeVal.flaccidGirth).toBeCloseTo(10, 1);
    expect(
      drawn({ breasts: "EU 75C, large areolas surrounding small round nipples" }).intimate.nipples
        .areolaScale,
    ).toBeGreaterThan(1.2);
    const largeOnSmallRound = drawn({
      breasts: "EU 75C, nipples (large) on small round areolas",
    }).intimate.nipples;
    expect(largeOnSmallRound.papillaScale).toBeGreaterThan(1.2);
    expect(largeOnSmallRound.areolaScale).toBeLessThan(0.85);
    const neitherDarkNorLopsided = drawn({ genitals: "vulva, neither dark nor lopsided" }).intimate
      .vulva;
    expect(neitherDarkNorLopsided.shape).not.toBe("asymmetric");
    expect(Math.abs(neitherDarkNorLopsided.asymmetry)).toBeLessThan(0.1);
    expect(neitherDarkNorLopsided.pigmentShift).toBeCloseTo(
      drawn({ genitals: "vulva" }).intimate.vulva.pigmentShift,
      4,
    );
    expect(
      drawn({ genitals: "vulva, pubic hair is short and dark" }).intimate.vulva.pigmentShift,
    ).toBeCloseTo(drawn({ genitals: "vulva" }).intimate.vulva.pigmentShift, 4);
    expect(
      drawn({ genitals: "penis, pubic hair is short and dark" }, "male").intimate.penis
        .pigmentShift,
    ).toBeCloseTo(baseMaleP.pigmentShift, 4);
    expect(
      drawn({ genitals: "vulva, pubic hair is shaved and pink skin surrounds the labia" }).intimate
        .vulva.pigmentShift,
    ).toBeCloseTo(-0.48, 2);

    // Round 4 parser regressions: qualified inner/outer labia negation, forced middle prefix in 3-value
    // measurements, shared chest modifier list across splitters, connector-tail adjective coordination,
    // location preposition hair predicates, parenthesized sizes across verbs, and inner/outer lips color.
    expect(
      drawn({ genitals: "penis, no vagina or visible inner labia" }, "other").intimate.anatomy,
    ).toBe("male");
    expect(
      drawn({ genitals: "penis, no vagina or visible outer labia" }, "other").intimate.anatomy,
    ).toBe("male");
    const forcedMid = drawn({ genitals: "flaccid 9 cm erect 19 cm girth 12 cm" }, "male").intimate
      .penis;
    expect(forcedMid.flaccidLength).toBeCloseTo(9, 1);
    expect(forcedMid.erectLength).toBeCloseTo(19, 1);
    expect(forcedMid.erectGirth).toBeCloseTo(12, 1);
    expect(
      drawn({
        height: "168cm",
        weight: "60kg",
        breasts: "small breasts with large smooth and pink nipples",
      }).breast,
    ).toBe(smallRef.breast);
    expect(
      drawn({
        height: "168cm",
        weight: "60kg",
        breasts: "small breasts with large pink and smooth nipples",
      }).breast,
    ).toBe(smallRef.breast);
    const coordSurround = drawn({
      breasts: "EU 75C, large areolas surrounding small round and pink nipples",
    }).intimate.nipples;
    expect(coordSurround.areolaScale).toBeGreaterThan(1.2);
    expect(coordSurround.papillaScale).toBeLessThan(0.85);
    expect(
      drawn({ genitals: "vulva, pubic hair is short and dark between labia" }).intimate.vulva
        .pigmentShift,
    ).toBeCloseTo(drawn({ genitals: "vulva" }).intimate.vulva.pigmentShift, 4);
    expect(
      drawn({ genitals: "vulva, pubic hair is short and dark between the labia" }).intimate.vulva
        .pigmentShift,
    ).toBeCloseTo(drawn({ genitals: "vulva" }).intimate.vulva.pigmentShift, 4);
    const verbNip = drawn({
      breasts: "EU 75C, nipples (large) protrude through small areolas",
    }).intimate.nipples;
    expect(verbNip.papillaScale).toBeGreaterThan(1.2);
    expect(verbNip.areolaScale).toBeLessThan(0.85);
    const verbAr = drawn({
      breasts: "EU 75C, areolas (large) surround small nipples",
    }).intimate.nipples;
    expect(verbAr.areolaScale).toBeGreaterThan(1.2);
    expect(verbAr.papillaScale).toBeLessThan(0.85);
    expect(
      drawn({ genitals: "vulva, pubic hair is shaved and pink inner lips" }).intimate.vulva
        .pigmentShift,
    ).toBeCloseTo(-0.48, 2);
    expect(
      drawn({ genitals: "vulva, pubic hair is shaved and pink outer lips" }).intimate.vulva
        .pigmentShift,
    ).toBeCloseTo(-0.48, 2);

    // Round 5 parser regressions: hair negation before organ, coordinated inner/outer labia negation,
    // 5-word mixed breast clause, numeric local parentheticals, forced-girth + flaccid-girth 3-value
    // measurements, finite surround verb, linking-verb nipple sizes & tactile adjectives, and ruffled inner lips.
    expect(drawn({ genitals: "no hair on the penis" }, "other").intimate.anatomy).toBe("male");
    expect(drawn({ genitals: "no pubic hair on vulva" }, "male").intimate.anatomy).toBe("female");
    expect(
      drawn({ genitals: "penis, no vagina or visible inner and outer labia" }, "other").intimate
        .anatomy,
    ).toBe("male");
    expect(
      drawn({
        height: "168cm",
        weight: "60kg",
        breasts: "small breasts featuring large pale pink and smooth nipples",
      }).breast,
    ).toBe(smallRef.breast);
    const numParenNip = drawn({
      height: "168cm",
      weight: "60kg",
      breasts: "small breasts with nipples (large, 8 mm)",
    });
    expect(numParenNip.breast).toBe(smallRef.breast);
    expect(numParenNip.intimate.nipples.papillaScale).toBeGreaterThan(1.2);
    const lenErectFlaccidG = drawn(
      { genitals: "length 19 cm erect girth 12 cm flaccid girth 10 cm" },
      "male",
    ).intimate.penis;
    expect(lenErectFlaccidG.erectLength).toBeCloseTo(19, 1);
    expect(lenErectFlaccidG.erectGirth).toBeCloseTo(12, 1);
    expect(lenErectFlaccidG.flaccidGirth).toBeCloseTo(10, 1);
    const finiteSurround = drawn({
      breasts: "EU 75C, large areolas surround small round and pink nipples",
    }).intimate.nipples;
    expect(finiteSurround.areolaScale).toBeGreaterThan(1.2);
    expect(finiteSurround.papillaScale).toBeLessThan(0.85);
    expect(drawn({ breasts: "nipples are tiny" }).intimate.nipples.papillaScale).toBeLessThan(0.85);
    expect(drawn({ breasts: "nipples are large" }).intimate.nipples.papillaScale).toBeGreaterThan(
      1.2,
    );
    expect(
      drawn({ breasts: "small sensitive nipples on large areolas" }).intimate.nipples.areolaScale,
    ).toBeGreaterThan(1.2);
    expect(
      drawn({ genitals: "vulva, pubic hair is shaved and pink ruffled inner lips" }).intimate.vulva
        .pigmentShift,
    ).toBeCloseTo(-0.48, 2);
    expect(
      drawn({ genitals: "vulva, pubic hair is shaved and pink ruffled labia" }).intimate.vulva
        .pigmentShift,
    ).toBeCloseTo(-0.48, 2);

    // All 10 nipple phenotypes, anatomical properties (puffiness, border softness, firmness,
    // asymmetry, texture, inversion grade), and shape negations.
    const shapePhrases = [
      ["classic", "EU 75C, classic average nipples"],
      ["petite", "EU 75B, petite button nipples with tiny areolas"],
      ["puffy", "EU 75D, puffy dome areolas"],
      ["prominent", "EU 75D, long prominent projecting nipples"],
      ["broad", "EU 75E, broad thick wide-base nipples"],
      ["conical", "EU 75C, conical pointed cone nipples"],
      ["flat", "EU 75C, flat flush nipples"],
      ["inverted", "EU 75C, inverted dimpled nipples"],
      ["bumpy", "EU 75D, bumpy nipples with prominent Montgomery glands"],
      ["saucer", "EU 80E, huge saucer plate areolas"],
    ] as const;
    for (const [expectedShape, phrase] of shapePhrases) {
      expect(drawn({ breasts: phrase }).intimate.nipples.shape, phrase).toBe(expectedShape);
    }
    const bumpyNip = drawn({ breasts: "bumpy pebbled nipples with prominent Montgomery tubercles" })
      .intimate.nipples;
    expect(bumpyNip.montgomery).toBeGreaterThan(0.8);
    expect(bumpyNip.texture).toBeGreaterThan(0.65);
    const saucerNip = drawn({ breasts: "wide feathered saucer areolas" }).intimate.nipples;
    expect(saucerNip.areolaScale).toBeGreaterThan(1.3);
    expect(saucerNip.borderSoftness).toBeGreaterThan(0.55);
    const petiteSharp = drawn({ breasts: "tiny button nipples with crisp sharp areola borders" })
      .intimate.nipples;
    expect(petiteSharp.areolaScale).toBeLessThan(0.85);
    expect(petiteSharp.borderSoftness).toBeLessThan(0.25);
    expect(drawn({ breasts: "firm stiff taut nipples" }).intimate.nipples.firmness).toBeGreaterThan(
      0.75,
    );
    expect(
      drawn({ breasts: "soft supple pillowy nipples" }).intimate.nipples.firmness,
    ).toBeLessThan(0.35);
    expect(
      drawn({ breasts: "deeply permanently inverted nipples" }).intimate.nipples.inversion,
    ).toBeGreaterThan(0.85);
    expect(
      drawn({ breasts: "mildly slightly inverted nipples" }).intimate.nipples.inversion,
    ).toBeLessThan(0.55);
    expect(
      Math.abs(drawn({ breasts: "uneven asymmetric nipples" }).intimate.nipples.asymmetry),
    ).toBeGreaterThan(0.15);
    expect(
      drawn({ breasts: "not inverted, not bumpy, not conical, not saucer nipples" }).intimate
        .nipples.shape,
    ).not.toMatch(/^(?:inverted|bumpy|conical|saucer)$/);
    // Seed 1 draws rShape = 0.97887 (which picks inverted unless all 4 coordinated exclusions survive in either field).
    expect(
      readFigure(person({ breasts: "not inverted, not bumpy, not conical, not saucer nipples" }), 1)
        .intimate.nipples.shape,
    ).not.toMatch(/^(?:inverted|bumpy|conical|saucer)$/);
    expect(
      readFigure(person({ skin: "not inverted, not bumpy, not conical, not saucer nipples" }), 1)
        .intimate.nipples.shape,
    ).not.toMatch(/^(?:inverted|bumpy|conical|saucer)$/);
    // A preceding nounless negation in `breasts` must never advance regex state and drop `skin` exclusions.
    expect(
      readFigure(person({ breasts: "not large", skin: "not inverted, not saucer nipples" }), 1)
        .intimate.nipples.shape,
    ).not.toMatch(/^(?:inverted|saucer)$/);
    // Explicit papilla shape stays independent from wide/large areola descriptors and standalone gland clauses.
    const flatWide = drawn({ breasts: "flat nipples with wide areolas" }).intimate.nipples;
    expect(flatWide.shape).toBe("flat");
    expect(flatWide.areolaScale).toBeGreaterThan(1.25);
    const petiteLarge = drawn({ breasts: "petite button nipples with large areolas" }).intimate
      .nipples;
    expect(petiteLarge.shape).toBe("petite");
    expect(petiteLarge.areolaScale).toBeGreaterThan(1.25);
    const classicGlands = drawn({
      breasts: "Classic nipples with prominent Montgomery glands",
    }).intimate.nipples;
    expect(classicGlands.shape).toBe("classic");
    expect(classicGlands.montgomery).toBeGreaterThan(0.8);
    for (const phrase of [
      "no prominent Montgomery glands",
      "no very prominent Montgomery glands",
      "without any really prominent Montgomery glands",
      "no very prominent areolar glands",
      "no prominent or visible areolar glands",
      "areolar glands are not prominent",
    ]) {
      const noGlands = readFigure(person({ breasts: phrase }), 1).intimate.nipples;
      expect(noGlands.shape, phrase).not.toBe("bumpy");
      expect(noGlands.montgomery, phrase).toBeLessThan(0.35);
    }
    // Seed 15 draws rShape = 0.79444 (inside the bumpy band unless standalone areolar gland negation survives).
    const noAreolarSeed15 = readFigure(person({ breasts: "no very prominent areolar glands" }), 15)
      .intimate.nipples;
    expect(noAreolarSeed15.shape).not.toBe("bumpy");
    expect(noAreolarSeed15.montgomery).toBeLessThan(0.35);
    // Surrounding body-skin colour in a gland-only skin clause must not override explicit nipple colour.
    const brownBase = readFigure(
      person({ breasts: "classic brown nipples", skin: "pale pink skin" }),
      1,
    ).intimate.nipples;
    const brownWithGlandNeg = readFigure(
      person({
        breasts: "classic brown nipples",
        skin: "pale pink skin without visible areolar glands",
      }),
      1,
    ).intimate.nipples;
    expect(brownWithGlandNeg.pigmentShift).toBeCloseTo(brownBase.pigmentShift, 5);
    expect(brownWithGlandNeg.roseShift).toBeCloseTo(brownBase.roseShift, 5);
    expect(brownWithGlandNeg.montgomery).toBeLessThan(0.35);

    // Common character-card synonyms select the right phenotype instead of rolling random fallbacks
    // (seed 1 rolls rShape = 0.97887, which would otherwise produce inverted).
    const synonymPhrases = [
      ["petite", "EU 75B, tiny pink nipples"],
      ["petite", "EU 75B, small delicate nipples and dime-sized areolas"],
      ["petite", "EU 75B, dime-sized areolas"],
      ["broad", "EU 75D, wide fat brown nipples"],
      ["broad", "EU 75D, stout chunky nipples"],
      ["conical", "EU 75C, cone-shaped pointy nipples"],
      ["puffy", "EU 75D, plump raised areolas"],
      ["puffy", "EU 75D, mounded poofy nipples"],
      ["inverted", "EU 75C, innie sunken nipples"],
      ["flat", "EU 75C, low-profile barely raised nipples"],
      ["prominent", "EU 75D, elongated projecting nipples"],
      ["saucer", "EU 80E, oversized dinner-plate areolas"],
    ] as const;
    for (const [expectedShape, phrase] of synonymPhrases) {
      expect(readFigure(person({ breasts: phrase }), 1).intimate.nipples.shape, phrase).toBe(
        expectedShape,
      );
    }
    // Large/big areolas without an explicit papilla shape never roll petite in fallback.
    for (let seed = 1; seed <= 40; seed++) {
      expect(
        readFigure(person({ breasts: "EU 75D, large dark areolas" }), seed).intimate.nipples.shape,
      ).not.toBe("petite");
    }
    // Negated synonyms also exclude their phenotype.
    expect(
      readFigure(person({ breasts: "not tiny, not pointy, not innie, not saucer nipples" }), 1)
        .intimate.nipples.shape,
    ).not.toMatch(/^(?:petite|conical|inverted|saucer)$/);

    // Direct <appearance> block cues recover omitted nipple/areola/gland descriptions into both
    // repaired cast anchors and readFigure (including maxed-out breast fields), without leaking
    // negations, piercings, or areola size into breast volume.
    const appearanceCard =
      "Full teardrop breasts with pale pink puffy nipples, wide feathered areolas, and prominent Montgomery's glands.";
    const repairedSheet = readAppearance(
      person({ breasts: "EU 75C, teardrop breasts" }).anchor,
      appearanceCard,
    ).anchor;
    expect(repairedSheet.breasts).toContain("pale pink puffy nipples");
    expect(repairedSheet.breasts).toContain("wide feathered areolas");
    expect(repairedSheet.breasts).toContain("prominent montgomery glands");
    expect(readAppearance(repairedSheet, appearanceCard).anchor).toEqual(repairedSheet);
    const fromAppearance = readFigure(
      person({ breasts: "EU 75C, teardrop breasts" }),
      1,
      undefined,
      appearanceCard,
    );
    expect(fromAppearance.intimate.nipples.shape).toBe("puffy");
    expect(fromAppearance.intimate.nipples.areolaScale).toBeGreaterThan(1.25);
    expect(fromAppearance.intimate.nipples.montgomery).toBeGreaterThan(0.8);
    expect(fromAppearance.intimate.nipples.roseShift).toBeGreaterThan(0.5);
    // Overflow nipple cues still reach readIntimate even when anchor.breasts is already at its 480-char limit.
    const fullField = `EU 75C, ${"soft rounded ".repeat(36)}breasts`;
    const overflowRead = readFigure(
      person({ breasts: fullField.slice(0, 478) }),
      1,
      undefined,
      "Her nipples are deeply inverted.",
    );
    expect(overflowRead.intimate.nipples.shape).toBe("inverted");
    expect(overflowRead.intimate.nipples.inversion).toBeGreaterThan(0.85);
    // Negations and piercings in <appearance> must not inject positive nipple/gland cues,
    // and large areolas must not inflate breast volume.
    const deniedAppearance = readAppearance(
      person({ breasts: "EU 75B" }).anchor,
      "Small breasts, silver nipple rings, no prominent Montgomery glands, not inverted nipples.",
    ).anchor;
    expect(deniedAppearance.breasts).not.toMatch(/montgomery|inverted|rings/i);
    const smallWithLargeAr = readFigure(
      person({ height: "168cm", weight: "60kg", breasts: "small breasts" }),
      1,
      undefined,
      "Small breasts with huge saucer areolas.",
    );
    expect(smallWithLargeAr.breast).toBe(smallRef.breast);
    expect(smallWithLargeAr.intimate.nipples.shape).toBe("saucer");

    // Unspecified-gender subject with nipple colour alone (including comma-separated) keeps neutral
    // male = 0.5 and zero breast volume, while an explicit adjacent cup size still infers female.
    const neutralPinkNip = readFigure(person({}, "other"), 1, undefined, "Pink nipples.");
    expect(neutralPinkNip.male).toBe(0.5);
    expect(neutralPinkNip.breast).toBe(0);
    expect(neutralPinkNip.intimate.nipples.roseShift).toBeGreaterThan(0.5);
    const neutralCommaNip = readFigure(person({ breasts: "Pale, pink nipples" }, "other"), 15);
    expect(neutralCommaNip.male).toBe(0.5);
    expect(neutralCommaNip.breast).toBe(0);
    const cupWithNip = readFigure(person({ breasts: "EU 75C pink nipples" }, "other"), 15);
    expect(cupWithNip.male).toBe(0);
    expect(cupWithNip.breast).toBe(readFigure(person({ breasts: "EU 75C" }, "other"), 15).breast);

    // Areolar gland descriptors (including coordinated adjectives) must not alter breast shape or firmness.
    const breastBase = readFigure(person({ breasts: "EU 75C" }), 15).intimate.breasts;
    expect(
      readFigure(person({ breasts: "EU 75C" }), 15, undefined, "Asymmetric areolar glands.")
        .intimate.breasts.shape,
    ).toBe(breastBase.shape);
    expect(
      readFigure(person({ breasts: "EU 75C, asymmetric and prominent areolar glands" }), 15)
        .intimate.breasts.shape,
    ).toBe(breastBase.shape);
    expect(
      readFigure(person({ breasts: "EU 75C" }), 15, undefined, "Firm areolar glands.").intimate
        .breasts.firmness,
    ).toBeCloseTo(breastBase.firmness, 5);
    expect(
      readFigure(person({ breasts: "EU 75C, firm and prominent areolar glands" }), 15).intimate
        .breasts.firmness,
    ).toBeCloseTo(breastBase.firmness, 5);

    // Negative <appearance> evidence (including trailing denials after comma/conjunction) excludes
    // fallback shapes even when anchor.breasts is full, while past/depicted negations stay ignored.
    expect(
      readFigure(person({ breasts: "EU 75C" }), 1, undefined, "Not inverted nipples.").intimate
        .nipples.shape,
    ).not.toBe("inverted");
    expect(
      readFigure(person({ breasts: "EU 75C" }), 1, undefined, "Her nipples are pink, not inverted.")
        .intimate.nipples.shape,
    ).not.toBe("inverted");
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        1,
        undefined,
        "Her nipples are pink and not inverted.",
      ).intimate.nipples.shape,
    ).not.toBe("inverted");
    expect(
      readFigure(
        person({ breasts: fullField.slice(0, 478) }),
        1,
        undefined,
        "Not inverted nipples.",
      ).intimate.nipples.shape,
    ).not.toBe("inverted");
    const negGlandApp = readFigure(
      person({ breasts: "EU 75C" }),
      15,
      undefined,
      "No prominent Montgomery glands.",
    ).intimate.nipples;
    expect(negGlandApp.shape).not.toBe("bumpy");
    expect(negGlandApp.montgomery).toBeLessThan(0.35);
    const pastNegGland = readFigure(
      person({ breasts: "EU 75C" }),
      15,
      undefined,
      "She used to have breasts with no prominent Montgomery glands.",
    ).intimate.nipples;
    expect(pastNegGland.shape).toBe(
      readFigure(person({ breasts: "EU 75C" }), 15).intimate.nipples.shape,
    );

    // Negated inversion grades (I/II/III) and border traits must not fire as positive traits.
    const notDeepInv = readFigure(person({ breasts: "EU 75C, not deeply inverted nipples" }), 15)
      .intimate.nipples;
    expect(notDeepInv.inversion).toBe(0);
    expect(
      readFigure(person({ breasts: "EU 75C, not grade II inverted nipples" }), 15).intimate.nipples
        .inversion,
    ).toBe(0);
    expect(
      readFigure(person({ breasts: "EU 75C, not grade 2 inverted nipples" }), 15).intimate.nipples
        .inversion,
    ).toBe(0);
    const invNotDeep = readFigure(
      person({ breasts: "EU 75C, inverted nipples, not deeply inverted" }),
      15,
    ).intimate.nipples;
    expect(invNotDeep.shape).toBe("inverted");
    expect(invNotDeep.inversion).toBeLessThan(0.85);
    const baseBorder = readFigure(person({ breasts: "EU 75C" }), 15).intimate.nipples
      .borderSoftness;
    expect(
      readFigure(person({ breasts: "EU 75C, areolas are not feathered" }), 15).intimate.nipples
        .borderSoftness,
    ).toBeCloseTo(baseBorder, 4);

    // Papilla shape takes precedence over areola/gland modifiers (including within one clause)
    // while keeping areola traits independent.
    const tinyWide = readFigure(person({ breasts: "EU 75C, tiny nipples with wide areolas" }), 15)
      .intimate.nipples;
    expect(tinyWide.shape).toBe("petite");
    expect(tinyWide.areolaScale).toBeGreaterThan(1.25);
    const promPuffy = readFigure(
      person({ breasts: "EU 75C, prominent nipples with puffy areolas" }),
      15,
    ).intimate.nipples;
    expect(promPuffy.shape).toBe("prominent");
    expect(promPuffy.puffiness).toBeGreaterThan(0.8);
    const mixedPuffyClause = readFigure(
      person({ breasts: "EU 75C, prominent nipples on areolas that are puffy" }),
      15,
    ).intimate.nipples;
    expect(mixedPuffyClause.shape).toBe("prominent");
    expect(mixedPuffyClause.puffiness).toBeGreaterThan(0.8);
    const tinyGlandsClause = readFigure(
      person({ breasts: "EU 75C, tiny nipples surrounded by prominent Montgomery glands" }),
      15,
    ).intimate.nipples;
    expect(tinyGlandsClause.shape).toBe("petite");
    expect(tinyGlandsClause.montgomery).toBeGreaterThan(0.8);

    // Distinct inversion grades survive <appearance> extraction (prefix, post-predicate, and comma+following text).
    const appGrade1 = readFigure(
      person({ breasts: "EU 75C" }),
      15,
      undefined,
      "Grade I inverted nipples.",
    ).intimate.nipples;
    const appGrade3 = readFigure(
      person({ breasts: "EU 75C" }),
      15,
      undefined,
      "Grade III inverted nipples.",
    ).intimate.nipples;
    const appParenGrade3 = readFigure(
      person({ breasts: "EU 75C" }),
      15,
      undefined,
      "Inverted nipples (grade 3).",
    ).intimate.nipples;
    const appPredGrade1 = readFigure(
      person({ breasts: "EU 75C" }),
      15,
      undefined,
      "Her nipples are inverted (grade I).",
    ).intimate.nipples;
    const appPredGrade3 = readFigure(
      person({ breasts: "EU 75C" }),
      15,
      undefined,
      "Her nipples are inverted (grade III).",
    ).intimate.nipples;
    const appCommaGrade3 = readFigure(
      person({ breasts: "EU 75C" }),
      15,
      undefined,
      "Inverted nipples, grade III with wide areolas.",
    ).intimate.nipples;
    expect(appGrade1.shape).toBe("inverted");
    expect(appGrade1.inversion).toBeLessThan(0.55);
    expect(appGrade3.inversion).toBeGreaterThan(0.85);
    expect(appParenGrade3.inversion).toBeGreaterThan(0.85);
    expect(appPredGrade1.inversion).toBeLessThan(0.55);
    expect(appPredGrade3.inversion).toBeGreaterThan(0.85);
    expect(appCommaGrade3.inversion).toBeGreaterThan(0.85);
    expect(appCommaGrade3.areolaScale).toBeGreaterThan(1.25);

    // Copula unilateral asymmetry preserves sign (size overrides positional higher; jewellery ignored).
    expect(
      readFigure(person({ breasts: "EU 75C, her right nipple is larger" }), 15).intimate.nipples
        .asymmetry,
    ).toBeLessThan(-0.18);
    expect(
      readFigure(person({ breasts: "EU 75C" }), 15, undefined, "Her right nipple is larger.")
        .intimate.nipples.asymmetry,
    ).toBeLessThan(-0.18);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        15,
        undefined,
        "Her right nipple is larger but her left nipple sits higher.",
      ).intimate.nipples.asymmetry,
    ).toBeLessThan(-0.18);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        15,
        undefined,
        "Her left areola sits slightly higher.",
      ).intimate.nipples.asymmetry,
    ).toBeGreaterThan(0.18);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        15,
        undefined,
        "Her larger right nipple ring is gold.",
      ).intimate.nipples.asymmetry,
    ).toBeCloseTo(readFigure(person({ breasts: "EU 75C" }), 15).intimate.nipples.asymmetry, 5);

    // All recognised soft shade names (including compound shades) and border idioms must not soften tissue.
    const pinkFirm = readFigure(person({ breasts: "EU 75C, pink nipples" }), 15).intimate.nipples
      .firmness;
    expect(
      readFigure(person({ breasts: "EU 75C, soft pink nipples" }), 15).intimate.nipples.firmness,
    ).toBeCloseTo(pinkFirm, 5);
    expect(
      readFigure(person({ breasts: "EU 75C, soft-edged areolas" }), 15).intimate.nipples.firmness,
    ).toBeCloseTo(pinkFirm, 5);
    expect(
      readFigure(person({ breasts: "EU 75C" }), 15, undefined, "Her nipples are a soft plum color.")
        .intimate.nipples.firmness,
    ).toBeCloseTo(pinkFirm, 5);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        15,
        undefined,
        "Her nipples are a soft dusty rose color.",
      ).intimate.nipples.firmness,
    ).toBeCloseTo(pinkFirm, 5);

    // Additional parser edge cases: intensified comma colour prefixes, explicit skin predicates,
    // visible gland comma lists, breast predicates before glands, trailing denials before a skin clause,
    // without grade II, multiword areola/gland predicates, direct-field jewellery guard, and present resets.
    expect(readFigure(person({ breasts: "Pale, very pink nipples" }, "other"), 15)).toMatchObject({
      male: 0.5,
      breast: 0,
    });
    expect(readFigure(person({ breasts: "Pink, erect nipples" }, "other"), 15)).toMatchObject({
      male: 0.5,
      breast: 0,
    });
    expect(
      readFigure(person({ skin: "Her skin is dark, pink nipples" }), 15).skin.tone,
    ).toBeCloseTo(readFigure(person({ skin: "Her skin is dark" }), 15).skin.tone, 5);
    expect(
      readFigure(person({ breasts: "EU 75C, breasts with firm, visible areolar glands" }), 15)
        .intimate.breasts.firmness,
    ).toBeCloseTo(
      readFigure(person({ breasts: "EU 75C, breasts with visible areolar glands" }), 15).intimate
        .breasts.firmness,
      5,
    );
    expect(
      readFigure(
        person({ breasts: "EU 75C, breasts are asymmetric, prominent Montgomery glands" }),
        15,
      ).intimate.breasts.shape,
    ).toBe("asymmetric");
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        1,
        undefined,
        "Her nipples are pink, not inverted, and her skin is pale.",
      ).intimate.nipples.shape,
    ).not.toBe("inverted");
    expect(
      readFigure(person({ breasts: "EU 75C, without grade II inverted nipples" }), 15).intimate
        .nipples.inversion,
    ).toBe(0);
    expect(
      readFigure(person({ breasts: "EU 75C, tiny nipples on areolas that are very puffy" }), 15)
        .intimate.nipples.shape,
    ).toBe("petite");
    expect(
      readFigure(
        person({
          breasts: "EU 75C, tiny nipples surrounded by Montgomery glands that are very prominent",
        }),
        15,
      ).intimate.nipples.shape,
    ).toBe("petite");
    expect(
      readFigure(
        person({
          breasts: "EU 75C, her left nipple sits higher, and her larger right nipple ring is gold",
        }),
        15,
      ).intimate.nipples.asymmetry,
    ).toBeGreaterThan(0.18);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        1,
        undefined,
        "She used to have large breasts, but now her nipples are not inverted.",
      ).intimate.nipples.shape,
    ).not.toBe("inverted");

    // Additional parser edge cases: bright/hyphenated shade prefixes, standalone and subject-introduced gland lists,
    // inline time adverbs, coordinated grade negations, degree adverbs in areola predicates, soft edges/borders,
    // depicted/historical contrast scope, NBSP/multi-space jewellery guards, sentence-boundary skin tone,
    // parenthetical nipple traits, and scar/location denial ownership.
    expect(
      readFigure(person({ breasts: "Bright pink, erect nipples" }, "other"), 15),
    ).toMatchObject({
      male: 0.5,
      breast: 0,
    });
    expect(
      readFigure(person({ breasts: "EU 75C. Firm, visible areolar glands." }), 15).intimate.breasts
        .firmness,
    ).toBeCloseTo(breastBase.firmness, 5);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        1,
        undefined,
        "Her nipples are currently not inverted.",
      ).intimate.nipples.shape,
    ).not.toBe("inverted");
    expect(
      readFigure(person({ breasts: "EU 75C, without a grade II inverted nipple" }), 15).intimate
        .nipples.inversion,
    ).toBe(0);
    expect(
      readFigure(person({ breasts: "EU 75C, without grade II or grade III inverted nipples" }), 15)
        .intimate.nipples.inversion,
    ).toBe(0);
    expect(
      readFigure(person({ breasts: "EU 75C, flat nipples on areolas that are somewhat puffy" }), 15)
        .intimate.nipples.shape,
    ).toBe("flat");
    expect(
      readFigure(person({ breasts: "EU 75C, classic nipples, areolas have soft edges" }), 15)
        .intimate.nipples.firmness,
    ).toBeCloseTo(pinkFirm, 5);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        15,
        undefined,
        "A portrait of her sister now shows breasts with no prominent Montgomery glands.",
      ).intimate.nipples.shape,
    ).toBe(readFigure(person({ breasts: "EU 75C" }), 15).intimate.nipples.shape);
    expect(
      readFigure(
        person({
          breasts: "EU 75C, her left nipple sits higher, and her larger right nipple  ring is gold",
        }),
        15,
      ).intimate.nipples.asymmetry,
    ).toBeGreaterThan(0.18);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        15,
        undefined,
        "Her left nipple sits higher, and her larger right nipple  ring is gold.",
      ).intimate.nipples.asymmetry,
    ).toBeGreaterThan(0.18);
    expect(readFigure(person({ skin: "Dark. Pink nipples." }), 15).skin.tone).toBeCloseTo(
      readFigure(person({ skin: "Dark" }), 15).skin.tone,
      5,
    );
    expect(readFigure(person({ skin: "Dark with pink nipples" }), 15).skin.tone).toBeCloseTo(
      readFigure(person({ skin: "Dark" }), 15).skin.tone,
      5,
    );
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        1,
        undefined,
        "She used to have large breasts, but her nipples are not inverted.",
      ).intimate.nipples.shape,
    ).not.toBe("inverted");
    const scarDenial = readFigure(
      person({ breasts: "EU 75C" }),
      15,
      undefined,
      "pink nipples and no bumpy, raised scars on her skin",
    ).intimate.nipples;
    expect(scarDenial.shape).toBe(
      readFigure(person({ breasts: "EU 75C" }), 15).intimate.nipples.shape,
    );
    expect(scarDenial.montgomery).toBeGreaterThan(0.8);

    // Hyphenated colour prefixes, subject-introduced gland lists, participial continuations,
    // coordinated negative grade lists, -ly degree adverbs, hyphenated shades & soft-at-edges,
    // historical contrast objects vs independent present transitions, NBSP jewellery guards,
    // separate nipple predicates after skin tone, breast predicates before gland denials,
    // scar locations mentioning nipples, and parenthetical nipple modifiers.
    expect(
      readFigure(person({ breasts: "Bright-pink, erect nipples" }, "other"), 15),
    ).toMatchObject({ male: 0.5, breast: 0 });
    expect(readFigure(person({ breasts: "Nipples (small but firm)" }, "other"), 15)).toMatchObject({
      male: 0.5,
      breast: 0,
    });
    expect(
      readFigure(person({ breasts: "EU 75C. Nipples (small but firm)." }), 15).intimate.breasts
        .firmness,
    ).toBeCloseTo(breastBase.firmness, 5);
    expect(
      readFigure(person({ breasts: "EU 75C. She has firm, visible areolar glands." }), 15).intimate
        .breasts.firmness,
    ).toBeCloseTo(breastBase.firmness, 5);
    const roundFirmNoGlands = readFigure(
      person({ breasts: "EU 75C. Round and firm, no visible Montgomery glands." }),
      15,
    ).intimate.breasts;
    expect(roundFirmNoGlands.shape).toBe("round");
    expect(roundFirmNoGlands.firmness).toBeGreaterThan(0.75);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        1,
        undefined,
        "Her nipples are pink, not inverted, and surrounded by smooth skin.",
      ).intimate.nipples.shape,
    ).not.toBe("inverted");
    expect(
      readFigure(
        person({ breasts: "EU 75C, without grade I, grade II or grade III inverted nipples" }),
        15,
      ).intimate.nipples.inversion,
    ).toBe(0);
    expect(
      readFigure(
        person({ breasts: "EU 75C, without grade I, grade II or grade III inverted nipples" }),
        1,
      ).intimate.nipples.shape,
    ).not.toBe("inverted");
    expect(
      readFigure(person({ breasts: "EU 75C, without grade II and grade III inverted nipples" }), 15)
        .intimate.nipples.inversion,
    ).toBe(0);
    expect(
      readFigure(
        person({ breasts: "EU 75C, flat nipples on areolas that are noticeably puffy" }),
        15,
      ).intimate.nipples.shape,
    ).toBe("flat");
    expect(
      readFigure(person({ breasts: "EU 75C, soft-pink nipples" }), 15).intimate.nipples.firmness,
    ).toBeCloseTo(pinkFirm, 5);
    const softAtEdges = readFigure(
      person({ breasts: "EU 75C" }),
      15,
      undefined,
      "Her areolas are soft at the edges.",
    ).intimate.nipples;
    expect(softAtEdges.firmness).toBeCloseTo(pinkFirm, 5);
    expect(softAtEdges.borderSoftness).toBeGreaterThan(0.75);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        15,
        undefined,
        "She used to have large breasts but no prominent Montgomery glands.",
      ).intimate.nipples.shape,
    ).toBe(readFigure(person({ breasts: "EU 75C" }), 15).intimate.nipples.shape);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        15,
        undefined,
        "A portrait of her sister shows breasts but no prominent Montgomery glands.",
      ).intimate.nipples.shape,
    ).toBe(readFigure(person({ breasts: "EU 75C" }), 15).intimate.nipples.shape);
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        1,
        undefined,
        "She used to have large breasts, and now her nipples are not inverted.",
      ).intimate.nipples.shape,
    ).not.toBe("inverted");
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        1,
        undefined,
        "She used to have large breasts, however, her nipples are not inverted.",
      ).intimate.nipples.shape,
    ).not.toBe("inverted");
    expect(
      readFigure(
        person({ breasts: "EU 75C" }),
        15,
        undefined,
        "Her left nipple sits higher, and her larger right nipple\u00a0ring is gold.",
      ).intimate.nipples.asymmetry,
    ).toBeGreaterThan(0.18);
    expect(
      readFigure(person({ skin: "Warm brown, her nipples are pink" }), 15).skin.tone,
    ).toBeCloseTo(readFigure(person({ skin: "Warm brown" }), 15).skin.tone, 5);
    const scarAroundNipples = readFigure(
      person({ breasts: "EU 75C" }),
      15,
      undefined,
      "Her nipples are pink and no bumpy, raised scars surround her nipples.",
    ).intimate.nipples;
    expect(scarAroundNipples.shape).toBe(
      readFigure(person({ breasts: "EU 75C" }), 15).intimate.nipples.shape,
    );
    expect(scarAroundNipples.montgomery).toBeGreaterThan(0.8);

    // Unstated male fallback stays within the original 5 baseline shapes.
    for (let seed = 1; seed <= 60; seed++) {
      expect(["classic", "flat", "prominent", "puffy", "inverted"]).toContain(
        readFigure(person({}, "male"), seed).intimate.nipples.shape,
      );
    }
  });

  it("settles what no word says the same way every time, and apart for each person", () => {
    expect(drawn({}).seed).toBe(drawn({}).seed);
    const other = readFigure({ anchor: { ...person({}).anchor, name: "Ilse Brandt" } });
    expect(other.seed).not.toBe(drawn({}).seed);
    expect(readFigure(person({}), 123456).seed).toBe(123456);
  });

  it("handles negations on freckles, bangs, build, and face traits", () => {
    const clear = readFigure(
      person({
        skin: "fair, no scars, acne or blemishes",
        face: "no scars, moles, spots or freckles",
      }),
      12,
      { face: { scar: 1, beautyMark: 1, blemishes: 1 } },
    );
    expect(clear.face).toEqual({});
    expect(clear.skin.freckles).toBe(0);
    expect(drawn({ skin: "acne-free skin" }).face.blemishes).toBeUndefined();
    const contrast = readFigure(
      person({}),
      12,
      undefined,
      "No scars or moles, but she has freckles and a mole above the left eyebrow.",
    );
    expect(contrast.skin.freckles).toBeGreaterThan(0);
    expect(contrast.faceMark?.[0]).toBeGreaterThan(0);
    const visible = readFigure(
      person({}),
      12,
      undefined,
      "She never hides her freckles and doesn't cover the scar on her left cheek.",
    );
    expect(visible.skin.freckles).toBeGreaterThan(0);
    expect(visible.faceScar).toEqual([43, 1560]);
    expect(drawn({ skin: "fair skin, no freckles" }).skin.freckles).toBe(0);
    expect(drawn({ skin: "pale skin without freckles" }).skin.freckles).toBe(0);
    expect(drawn({ hair: "long brown hair, no bangs" }).hair.fringe).toBe(false);
    expect(drawn({ hair: "long brown hair without fringe" }).hair.fringe).toBe(false);
    expect(drawn({ build: "slim, not muscular" }).activity).toBe(drawn({ build: "slim" }).activity);
    expect(drawn({ build: "slim, not muscular" }).activity).toBeLessThan(
      drawn({ build: "slim, muscular" }).activity,
    );
    expect(drawn({ face: "soft jawline, not a square jaw" }).face.jawWidth).toBeLessThan(0);
    expect(drawn({ build: "not narrow shoulders, not long legs" }).proportions).toMatchObject({
      shoulders: 0,
      legRatio: 0,
    });
    expect(drawn({ face: "very upturned nose" }).face.noseTilt).toBeLessThanOrEqual(2.5);
  });

  it("captures regional body proportions, bust girth from 90-60-90, and ordered UK/US cups", () => {
    expect(drawn({ build: "broad shoulders, long legs, thick thighs" }).proportions).toMatchObject({
      shoulders: expect.any(Number),
      legRatio: expect.any(Number),
      thighs: expect.any(Number),
    });
    const broad = drawn({ build: "broad shoulders, long legs, thick thighs, muscular arms" });
    expect(broad.proportions.shoulders).toBeGreaterThan(0.5);
    expect(broad.proportions.legRatio).toBeGreaterThan(0.5);
    expect(broad.proportions.thighs).toBeGreaterThan(0.5);
    expect(broad.proportions.arms).toBeGreaterThan(0.4);
    expect(drawn({ ass: "round, prominent rear" }).proportions.glutes).toBeGreaterThan(0.4);
    expect(drawn({ build: "beer belly" }, "male").proportions.belly).toBeGreaterThan(0.5);
    expect(drawn({ build: "90-60-90 cm" }).proportions.bustGirth).toBe(90);
    expect(drawn({ build: "105-60-90 cm" }).breast).toBeGreaterThan(
      drawn({ build: "90-60-90 cm" }).breast + 200,
    );

    // Double-letter UK/US cup sizes step monotonically without collapsing or reversing adjacent sizes.
    const rawMl = (breasts: string) => drawn({ height: "168cm", weight: "60kg", breasts }).breast;
    expect(rawMl("32DDD")).toBeGreaterThan(rawMl("32DD"));
    expect(rawMl("32G")).toBeGreaterThan(rawMl("32FF"));
    expect(rawMl("UK E cup")).toBeGreaterThan(rawMl("UK DD cup"));
    expect(rawMl("UK 32E")).toBeGreaterThan(rawMl("UK 32DD"));
    expect(rawMl("UK 32F")).toBeGreaterThan(rawMl("UK 32E"));
    expect(rawMl("UK 32FF")).toBeGreaterThan(rawMl("UK 32F"));
    expect(rawMl("UK 32G")).toBeGreaterThan(rawMl("UK 32FF"));
    expect(rawMl("UK 32GG")).toBeGreaterThan(rawMl("UK 32G"));
    expect(rawMl("UK 32H")).toBeGreaterThan(rawMl("UK 32GG"));
    expect(rawMl("GG cup")).toBe(rawMl("UK 34GG"));
    expect(rawMl("GG")).toBe(rawMl("EU 75J"));
    expect(rawMl("large GGs")).toBe(rawMl("GG"));
    expect(rawMl("double-G cups")).toBe(rawMl("GG"));
    expect(rawMl("GG-sized breasts")).toBe(rawMl("US 34J"));
    expect(rawMl("38GG")).toBeGreaterThan(rawMl("36GG"));
    expect(rawMl("36GG-breasted")).toBe(rawMl("36GG"));
    expect(rawMl("36DD-chested")).toBe(rawMl("36DD"));
    expect(rawMl("massive 36GGs")).toBe(rawMl("36GG"));
    expect(rawMl("UK 34GG’s")).toBe(rawMl("UK 34GG"));
    expect(rawMl("DDDs")).toBe(rawMl("triple-D cups"));
    expect(rawMl("36 triple D")).toBe(rawMl("36DDD"));
    expect(rawMl("triple-D cups")).toBe(rawMl("UK 34E"));
    expect(rawMl("HHH cup")).toBeGreaterThan(rawMl("HH cup"));
    expect(rawMl("36DDDDD")).toBeGreaterThan(rawMl("36DDDD"));
    expect(rawMl("36GG")).toBe(rawMl("34H"));
    expect(rawMl("UK 32HH")).toBeGreaterThan(rawMl("UK 32H"));
    expect(rawMl("UK 32J")).toBeGreaterThan(rawMl("UK 32HH"));
    expect(rawMl("34L")).toBeGreaterThan(rawMl("34KK"));
    expect(rawMl("UK 34 L cup")).toBe(rawMl("34L"));
    expect(rawMl("uk 34l cup")).toBe(rawMl("34L"));
    expect(rawMl("30 mm areolae, large GGs")).toBe(rawMl("GG"));
    expect(rawMl("UK 34MM")).toBeGreaterThan(rawMl("34L"));
    expect(cupOf(rawMl("EU 75Q"), 75)).toBe("EU 75Q");

    // Paired neither/nor regional negations ignore both halves.
    const neither = drawn({ build: "neither narrow shoulders nor long legs" });
    expect(neither.proportions.shoulders).toBe(0);
    expect(neither.proportions.legRatio).toBe(0);
  });

  it("respects flat/male chests for gender other, keeps short tied styles, and parses undertone and new face traits", () => {
    expect(drawn({ breasts: "flat chest" }, "other").male).toBe(0.5);
    expect(drawn({ breasts: "flat chest" }, "other").breast).toBe(0);

    const shortBun = drawn({ hair: "short black hair in a bun" }).hair;
    expect(shortBun.tie).toBe("bun");
    expect(shortBun.length).toBeGreaterThanOrEqual(0.22);

    expect(drawn({ skin: "warm golden olive skin" }).skin.undertone).toBeGreaterThan(0.3);
    expect(drawn({ skin: "cool rosy pale skin" }).skin.undertone).toBeLessThan(-0.3);

    const detailedFace = drawn({
      face: "high forehead, heavy brow, wide-set deep-set eyes, high nose bridge, prominent chin, hollow cheeks, full lower lip",
    }).face;
    expect(detailedFace.foreheadHeight).toBeGreaterThan(0.5);
    expect(detailedFace.browRidge).toBeGreaterThan(0.5);
    expect(detailedFace.eyeSpacing).toBeGreaterThan(0.5);
    expect(detailedFace.eyeDepth).toBeGreaterThan(0.5);
    expect(detailedFace.noseBridge).toBeGreaterThan(0.5);
    expect(detailedFace.chinProjection).toBeGreaterThan(0.5);
    expect(detailedFace.cheekFullness).toBeLessThan(-0.5);
    expect(detailedFace.lipRatio).toBeGreaterThan(0.3);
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
  const base = {
    ...drawn({
      build: "waifish, waist 62 cm, hips 86 cm",
      breasts: "UK 30C, underbust 66 cm, bust 82 cm",
    }),
    statedAdult: true,
  };

  it("takes only unambiguous current statements, including a stage change and an end", () => {
    const notebook = {
      ...emptyNotebook(),
      facts: [
        "Mara is pregnant.",
        "Mara Battin was six months pregnant last year.",
        "Mara Battin's sister is pregnant.",
        "Mara Battin is helping a pregnant friend.",
        "Mara Battin is a surgeon performing breast augmentation.",
        "Mara Battin is considering breast implants.",
        "Mara Battin may be pregnant.",
        "Mara Battin plans to get pregnant and have breast augmentation.",
        "Mara Battin is going to get breast implants.",
        "Mara Battin has decided to get breast implants.",
        "Mara Battin is thinking of having breast augmentation.",
        "Mara Gray has a pregnant roommate.",
        "Mara Gray got her dental implants removed.",
        "Mara Gray has never had breast implants.",
        "Mara Gray had a breast augmentation consultation.",
        "Mara Gray got an appointment for breast augmentation.",
        "Mara Gray's breast augmentation was cancelled.",
        "Mara Gray's breast augmentation is due next month.",
        "Mara Gray is wondering if she is pregnant.",
        "Mara Gray had a baby shower.",
        "Mara Gray had a miscarriage two years ago.",
        "Mara Gray had considered getting pregnant.",
        "Mara Gray got pregnant in college and raised her daughter alone.",
        "Mara Gray will get pregnant.",
        "Mara Gray had a friend who had breast augmentation.",
        "Mara Gray is considering an abortion.",
        "Mara Gray's sister delivered a healthy baby.",
      ],
    };
    const changes = () => notebookFigureChanges([subject, namesake], notebook);
    expect(changes()).toEqual([]);
    notebook.situation = "Red is 24 weeks pregnant with Will’s child.";
    expect(changes()).toEqual([{ id: "one", pregnancy: { weeks: 24, estimated: false } }]);
    notebook.situation =
      "Red is 24 weeks pregnant and has an appointment on Friday. Mara Gray had breast augmentation with 350 mL implants per side and seems pleased.";
    expect(changes()).toEqual([
      { id: "one", pregnancy: { weeks: 24, estimated: false } },
      { id: "two", chest: { augmented: true, addedMl: 350 } },
    ]);
    notebook.situation =
      "Red is 26 weeks pregnant with a girl they decided to name Ida. Mara Gray is 30 weeks pregnant and attends a birthing class.";
    expect(changes().map((change) => change.pregnancy?.weeks)).toEqual([26, 30]);
    notebook.situation =
      "Mara Battin is 24 weeks pregnant and plans to keep the baby. Mara Gray had breast augmentation with 350 cc implants and wants to tell Red.";
    expect(changes()).toEqual([
      { id: "one", pregnancy: { weeks: 24, estimated: false } },
      { id: "two", chest: { augmented: true, addedMl: 350 } },
    ]);
    notebook.situation =
      "Mara Battin is 30 weeks pregnant, due in May, and is considering breast implants.";
    expect(changes()).toEqual([{ id: "one", pregnancy: { weeks: 30, estimated: false } }]);
    notebook.situation =
      "Mara Battin is pregnant, due in three weeks. Mara Gray is 26 weeks pregnant with a 90cm waist.";
    expect(changes()).toEqual([
      { id: "one", pregnancy: { weeks: 37, estimated: true } },
      { id: "two", pregnancy: { weeks: 26, estimated: false }, waist: 90 },
    ]);
    notebook.situation =
      "Mara Battin is 35 weeks pregnant and due next month. Mara Gray's weight has gone from 62 kg to 57 kg.";
    expect(changes()).toEqual([
      { id: "one", pregnancy: { weeks: 35, estimated: false } },
      { id: "two", weight: 57 },
    ]);
    notebook.situation =
      "Mara Battin entered her third trimester. Mara Gray has a 66 cm waist, 93 cm hips.";
    expect(changes()).toEqual([
      { id: "one", pregnancy: { weeks: 34, estimated: true } },
      { id: "two", waist: 66, hips: 93 },
    ]);
    notebook.situation = "";
    notebook.facts.push(
      "Red is twenty-four weeks pregnant with {{user}}’s child and Mara Gray had breast augmentation with 350 cc implants per side.",
    );
    expect(changes()).toEqual([
      { id: "one", pregnancy: { weeks: 24, estimated: false } },
      { id: "two", chest: { augmented: true, addedMl: 350 } },
    ]);
    notebook.situation = "Mara Battin is in her third trimester.";
    expect(changes()[0]?.pregnancy).toEqual({ weeks: 34, estimated: true });
    notebook.situation = "Mara Battin is six months pregnant. Red is pregnant.";
    expect(changes()[0]?.pregnancy?.weeks).toBe(26);
    notebook.situation = "Red is not currently pregnant. Mara Gray's bra is now a US 34AA.";
    expect(changes()).toEqual([
      { id: "one", pregnancy: null },
      { id: "two", chest: { augmented: true, cup: "EU 75AA" } },
    ]);
    notebook.situation =
      "Mara Battin gave birth. Mara Gray had breast implants, but they were removed.";
    expect(changes()).toEqual([
      { id: "one", pregnancy: null },
      { id: "two", chest: null },
    ]);
  });

  it("keeps titles and initials attached to the right person across sentences", () => {
    const doctor = { ...subject, anchor: { ...subject.anchor, name: "Dr. Elena M. Voss" } };
    const other = { ...namesake, anchor: { ...namesake.anchor, name: "Dr. Elena Cole" } };
    for (const join of [". ", ", and "]) {
      const notebook = {
        ...emptyNotebook(),
        situation: `Dr. Elena M. Voss is 24 weeks pregnant${join}Dr. Elena Cole now weighs 62.5 kg.`,
      };
      expect(notebookFigureChanges([doctor, other], notebook)).toEqual([
        { id: "one", pregnancy: { weeks: 24, estimated: false } },
        { id: "two", weight: 62.5 },
      ]);
    }
  });

  it("releases a card pregnancy after delivery or loss reported in memory", () => {
    const card = cardFigureChanges(subject, "32 weeks pregnant");
    for (const event of [
      "had a healthy baby girl",
      "delivered their son",
      "delivered her daughter",
      "had twins",
      "had a miscarriage",
      "had an abortion",
      "experienced a stillbirth",
      "terminated the pregnancy",
      "was pregnant and has given birth",
    ]) {
      const [update] = notebookFigureChanges([subject], {
        ...emptyNotebook(),
        facts: [`Red ${event}.`],
      });
      const projection = developFigure(base, mergeFigureChanges(card, update), {}, card);
      expect(projection?.current, event).toContain("Pregnancy ended");
      expect(projection?.spec.pregnancyWeeks, event).toBeUndefined();
    }
  });

  it("uses a man's updated chest tape without converting it into volume", () => {
    const man = {
      ...drawn({ height: "180 cm", weight: "85 kg", build: "chest 108 cm" }, "male"),
      statedAdult: true,
    };
    const male = { ...subject, anchor: { ...emptyCastAnchor("Rowan", "male"), age: "32" } };
    const [change] = notebookFigureChanges([male], {
      ...emptyNotebook(),
      facts: ["Rowan is expecting a baby with {{user}}.", "Rowan’s chest is now 115 cm."],
    });
    const updated = developFigure(man, change ?? {});
    expect(updated?.spec.pregnancyWeeks).toBeUndefined();
    expect(cardFigureChanges(male, "Expecting twins with his wife.")).toEqual({});
    expect(cardFigureChanges(male, "He is 23 weeks pregnant.").pregnancy?.weeks).toBe(23);
    expect(updated?.spec).toMatchObject({ breast: 0, proportions: { bustGirth: 115 } });
    expect(updated?.current).toContain("115 cm");
    expect(updated?.spec.facts.some((f) => f.value.includes("108 cm"))).toBe(false);
    expect(developFigure(man, change ?? {}, { proportions: { bustGirth: 108 } })).toBeUndefined();
  });

  it("keeps a waist tied to the stage at which it was measured across facts and later changes", () => {
    const [saved] = notebookFigureChanges([subject], {
      ...emptyNotebook(),
      facts: ["Mara Battin now has a 62 cm waist.", "Mara Battin is 30 weeks pregnant."],
    });
    const stage = { pregnancy: { weeks: 30, estimated: false } };
    const before = mergeFigureChanges({ pregnancy: null, waist: 62 }, stage);
    for (const change of [saved, before]) {
      const current = developFigure(base, mergeFigureChanges(change))?.spec;
      expect(current).toMatchObject({ pregnancyWeeks: 30, girths: { waist: 62 } });
      expect(current?.measuredPregnancyWeeks).toBeUndefined();
    }
    const measured = mergeFigureChanges(before, { waist: 88 });
    const later = mergeFigureChanges(measured, { pregnancy: { weeks: 36, estimated: false } });
    expect(developFigure(base, later)?.spec).toMatchObject({
      pregnancyWeeks: 36,
      measuredPregnancyWeeks: 30,
      girths: { waist: 88 },
    });
    expect(mergeFigureChanges(later, { pregnancy: null }).waist).toBeUndefined();
  });

  it("accounts for the stage and implants already included in the card measurements", () => {
    const appearance =
      "26 weeks pregnant, waist 95 cm, hips 96 cm. UK 34DD breasts with 350 cc silicone implants.";
    const fitted = { ...readFigure(subject, 43, undefined, appearance), statedAdult: true };
    const start = cardFigureChanges(subject, appearance);
    expect(fitted.breast).toBe(590);
    expect(developFigure(fitted, start, {}, start)?.spec).toEqual({
      ...fitted,
      pregnancyWeeks: 26,
      measuredPregnancyWeeks: 26,
    });
    const later = { pregnancy: { weeks: 35, estimated: false } };
    const progressed = developFigure(fitted, later, {}, start);
    expect(progressed?.spec).toMatchObject({
      pregnancyWeeks: 35,
      measuredPregnancyWeeks: 26,
      girths: { waist: 95, hips: 96 },
      breast: 612,
    });
    expect(progressed?.current).toContain("35 weeks");
    const ended = { pregnancy: null, chest: null };
    const after = developFigure(fitted, ended, {}, start);
    expect(after?.spec.girths).toEqual({ hips: 96, exact: true });
    expect(after?.spec.breast).toBe(590 - 350 - 62);
    expect(after?.spec.intimate.breasts.shape).not.toBe("augmented");
    expect(after?.spec.intimate.breasts.firmness).toBeLessThan(fitted.intimate.breasts.firmness);
    expect(after?.spec.facts.some((f) => f.value.includes("pregnant"))).toBe(false);
    expect(developFigure(fitted, { ...ended, waist: 71 }, {}, start)?.spec.girths?.waist).toBe(71);
    const resized = castFigureChanges({ breasts: "Implants removed and now wears a UK 32B bra." });
    const final = developFigure(fitted, resized, {}, start);
    expect(final?.spec.breast).toBe(drawn({ breasts: "UK 32B" }).breast);
    expect(final?.spec.intimate.breasts.shape).not.toBe("augmented");
    const pinned = developFigure(
      fitted,
      ended,
      {
        breast: fitted.breast,
        intimate: { breastShape: "augmented" },
      },
      start,
    );
    expect(pinned?.spec.breast).toBe(fitted.breast);
    expect(pinned?.spec.intimate).toEqual(fitted.intimate);
    expect(fitted.girths?.waist).toBe(95);
  });

  it("recalculates from a fixed base, keeps independent edits and distinguishes implants from final sizes", () => {
    for (const history of [
      "Soft belly with faint stretch marks from being pregnant with her daughter.",
      "Her figure changed after having been pregnant twice.",
    ]) {
      expect(readAppearance(subject.anchor, history).anchor.build).not.toContain("pregnant");
      expect(cardFigureChanges(subject, history)).toEqual({});
    }
    const onCard = cardFigureChanges(subject, "A round six-month bump.");
    expect(onCard.pregnancy).toEqual({ weeks: 26, estimated: true });
    expect(cardFigureChanges(subject, "A six-month bump on her nose.")).toEqual({});
    expect(castFigureChanges({ build: "in her third month of pregnancy" }).pregnancy?.weeks).toBe(
      13,
    );
    const change = castFigureChanges({
      build: "six months pregnant",
      breasts: "breast augmentation with 350 ml implants per side",
    });
    const updated = developFigure(base, change)?.spec;
    expect(updated).toMatchObject({
      pregnancyWeeks: 26,
      seed: base.seed,
      face: base.face,
      weight: base.weight,
      breast: base.breast + 350 + 62,
      proportions: { underbustGirth: 66, bustGirth: null },
      intimate: {
        breasts: { shape: "augmented", firmness: 0.98, asymmetry: base.intimate.breasts.asymmetry },
      },
    });
    expect(developFigure(base, change)?.spec).toEqual(updated);
    expect(base.proportions.bustGirth).toBe(82);
    // A waist and bust stated at this stage already reflect the change.
    const measured = developFigure(base, { pregnancy: change.pregnancy ?? null }, {}, onCard);
    expect(measured?.spec).toEqual({ ...base, pregnancyWeeks: 26, measuredPregnancyWeeks: 26 });
    const final = castFigureChanges({
      breasts: "Breast augmentation, 350cc implants. Now UK 30GG.",
    });
    expect(developFigure(base, final)?.spec).toMatchObject({
      breast: drawn({ breasts: "UK 30GG" }).breast,
      intimate: { breasts: { shape: "augmented" } },
    });
    expect(
      castFigureChanges({ breasts: "Breast augmentation with 300cc implants, up from a 32B." })
        .chest,
    ).toEqual({ augmented: true, addedMl: 300 });
    expect(
      castFigureChanges({ breasts: "Breast augmentation from 260 to 620 mL per side." }).chest,
    ).toEqual({ augmented: true, totalMl: 620 });
    const locked = developFigure(base, change, {
      breast: base.breast,
      waist: base.waist,
      intimate: { breastShape: base.intimate.breasts.shape },
    });
    expect(locked?.spec).toEqual(base);
    expect(locked?.current).toContain("abdomen locked");
    const description = castFigureChanges({ breasts: "Now has huge silicone implants." });
    const procedure = castFigureChanges({ breasts: "Has breast implants." });
    const dose = castFigureChanges({ breasts: "Has 350 cc breast implants." });
    expect(mergeFigureChanges(dose, description)).toEqual(dose);
    const fromWords = developFigure(base, mergeFigureChanges(procedure, description));
    expect(fromWords?.spec.breast).toBe(1500);
    expect(fromWords?.current).toContain("1500 mL per side (estimated)");
    expect(
      developFigure(
        base,
        castFigureChanges({ build: "no longer pregnant", breasts: "implants removed" }),
      ),
    ).toBeUndefined();
    expect(developFigure({ ...base, statedAdult: false }, change)).toBeUndefined();
    const [revised] = notebookFigureChanges([subject], {
      ...emptyNotebook(),
      facts: [
        "Mara Battin's weight is now 63 kg.",
        "Red now has a 29-inch waist and 39-inch hips.",
        "Mara had breast augmentation with 350 cc implants, final volume 650 mL each.",
      ],
    });
    expect(developFigure(base, revised ?? {})?.spec).toMatchObject({
      weight: 63,
      girths: { waist: 73.66, hips: 99.06 },
      breast: 650,
    });
  });
});
