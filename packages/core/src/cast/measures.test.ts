import { describe, expect, it } from "vitest";
import { discoveredCastEntry, effectiveCastAnchor } from "./effective.ts";
import { CAST_LIMITS } from "./limits.ts";
import type { CastEntry } from "./register.ts";
import { changed, entry } from "./testing.ts";

const dana = (more: Parameters<typeof entry>[2] = {}) =>
  entry(1, "Dana Whitlock", {
    introduced: true,
    ...more,
    anchor: {
      height: "178cm",
      weight: "72kg",
      breasts: "EU 80E, heavy and low-set",
      experience: "virgin",
      ass: "wide and soft",
      ...more.anchor,
    },
  });
type Look = "seen" | "told";
/** What the player knows of `field` after one turn that is its own quote. */
const learns = (field: string, value: string, turn: string, basis: Look = "seen", who = dana()) =>
  changed(who, { discovered: { [field]: { value, basis, evidence: turn } } }, [turn]);
const known = (...args: Parameters<typeof learns>) =>
  learns(...args).discovered?.[args[0] as "height"]?.value;

describe("how exactly a look tells something", () => {
  const free = "Her breasts swing free.";

  it.each([
    ["a height copied from the card", "height", "178 cm", free, "~180cm"],
    ["one within a longer text", "build", "tall, 178cm, broad", free, "tall, ~180cm, broad"],
    ["a guess of the keeper's own", "height", "~175cm", free, "~175cm"],
    ["a number the turn has for something else", "weight", "72kg", "She unlocks room 72.", "~70kg"],
    ["a number the turn states", "height", "178cm", "She is 1.78 m in bare feet.", "178cm"],
    ["a number the turn guesses", "height", "178cm", "She is about 178 centimetres.", "~180cm"],
    ["a history", "experience", "virgin", free, undefined],
  ])("settles %s", (_, field, value, turn, expected) => {
    expect(known(field, value, turn)).toBe(expected);
  });

  it("leaves what someone said or the player knew as it is", () => {
    expect(known("experience", "virgin", "I never did.", "told")).toBe("virgin");
    const friend = dana({ met: true, known: { height: "178cm" } });
    expect(known("height", "178cm", free, "seen", friend)).toBe("178cm");
  });

  it.each([
    [free, "heavy", "EU 80E, heavy"],
    ["She drops the lace bra. Her breasts are heavy.", "heavy", "EU 80E, heavy"],
    ["She stands naked by the window.", "heavy", "EU 80E, heavy"],
    ["Her silk blouse strains.", "full under the silk, 80E", "full under the silk"],
    ["Her nipples show through her shirt.", "full", "full"],
    ["She wears no bra tonight.", "full", "full"],
    ["Her breasts are almost bare.", "full", "full"],
  ])("tells a cup size only of bare breasts: %j", (turn, value, expected) => {
    expect(known("breasts", value, turn)).toBe(expected);
  });

  it("keeps a value within its field, whatever sight adds", () => {
    const value = known("breasts", `heavy ${"very ".repeat(93)}`.trim(), free);
    expect(value).toMatch(/^EU 80E, heavy/);
    expect(value?.length).toBeLessThanOrEqual(CAST_LIMITS.longField);
  });
});

describe("a body the player knew", () => {
  const lover = dana({ met: true, known: { ass: "wide and soft" } });
  const TURN = "A swallow tattoo sits on her wide ass, still wet from the shower.";
  const told = (value: string, who: CastEntry = lover, basis: Look = "seen") =>
    effectiveCastAnchor(learns("ass", value, TURN, basis, who)).ass;

  it("is told changed to the narrator, without what passes with the moment", () => {
    const value = "wide and soft, a swallow tattoo, wet from the shower";
    expect(told(value)).toBe("wide and soft, a swallow tattoo");
    expect(discoveredCastEntry(learns("ass", value, TURN, "seen", lover)).anchor.ass).toBe(value);
  });

  it("stays as it was for a remark, hearsay or a first look", () => {
    expect(told("wet from the shower")).toBe("wide and soft");
    expect(told("wide and soft, a swallow tattoo", lover, "told")).toBe("wide and soft");
    expect(told("wide and soft, a swallow tattoo", dana())).toBe("wide and soft");
  });
});

describe("a look the keeper only recorded", () => {
  const reads = (turn: string, eyes = "blue eyes") =>
    changed(entry(1, "Ruth"), { anchor: { eyes } }, [turn]).discovered?.eyes?.value;

  it.each([
    ["Ruth looks up. Her blue eyes find yours.", true],
    ["Ruth's pale blue eyes find yours.", true],
    ["Ruth's eyes follow the blue car.", false],
    ["Mara's blue eyes follow Ruth.", false],
    ["Your blue eyes meet Ruth's dark glasses.", false],
    ["The man with blue eyes watches Ruth.", false],
    ["He looks up. His blue eyes find her.", false],
  ])("is known where the turn says it of her: %j %s", (turn, said) => {
    expect(reads(turn)).toBe(said ? "blue eyes" : undefined);
  });

  it("is not known by one word, which may stand there for something else", () => {
    expect(reads("Her blue eyes find yours.", "blue")).toBeUndefined();
  });
});
