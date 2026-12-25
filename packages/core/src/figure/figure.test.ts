import { describe, expect, it } from "vitest";
import { type CastAnchor, emptyCastAnchor } from "../cast/register.ts";
import { cardHasFigures, readFigure } from "./read.ts";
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

  it("keeps what is said of one part from the whole body", () => {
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
    expect(ml("small")).toBeLessThan(ml("large"));
    expect(drawn({}, "male").breast).toBe(0);
  });

  it("takes a body between the two where the card states no gender", () => {
    expect(drawn({}, "other").male).toBe(0.5);
    expect(drawn({ breasts: "C cup" }, "other").male).toBe(0);
  });
});

describe("the looks", () => {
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
    expect(drawn({ hair: "blonde bob with bangs" }).hair).toMatchObject({
      length: 0.25,
      fringe: true,
    });
  });

  it("gives a beard to the man described with one", () => {
    expect(drawn({ face: "square jaw, neatly trimmed beard" }, "male").beard).toBe("short");
    expect(drawn({ face: "square jaw" }, "male").beard).toBe("none");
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

  it("settles what no word says the same way every time, and apart for each person", () => {
    expect(drawn({}).seed).toBe(drawn({}).seed);
    const other = readFigure({ anchor: { ...person({}).anchor, name: "Ilse Brandt" } });
    expect(other.seed).not.toBe(drawn({}).seed);
  });
});
