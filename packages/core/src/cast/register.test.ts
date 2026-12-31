import { describe, expect, it } from "vitest";
import { repairObject } from "../memory/answer.ts";
import { CAST_LIMITS } from "./limits.ts";
import {
  castChangesSchema,
  castSheetAnswerSchema,
  castSheetEntrySchema,
  clampCastChanges,
  clampCastCorrection,
  clampCastSheetAnswer,
  emptyCastAnchor,
  sheetEntriesFromAnswer,
} from "./register.ts";
import { answer, uuid } from "./testing.ts";

describe("a keeper's answer", () => {
  it("loses its unusable parts and keeps the rest", () => {
    const good = { value: "a limp", evidence: "favours her left leg" };
    const seen = { value: "black", basis: "seen", evidence: "black hair" };
    const read = answer({
      cast: {
        Mara: {
          was: " ",
          gender: "unclear",
          extra: true,
          anchor: { personality: ["dry", "watchful"] },
          introduce: { evidence: " " },
          developments: { hair: { value: "short" }, build: good },
          continuity: { voice: null, goals: good, knowledge: good },
          discovered: { age: { ...seen, basis: "inferred" }, hair: seen },
          hidden: { mood: "no evidence", injuries: good, arousal: " " },
        },
        Ana: { gender: " Woman " },
        note: "seen",
        " ": {},
      },
      absent: ["Ilse", " "],
      note: "ignored",
    });
    expect(read).toEqual({
      cast: {
        Mara: {
          anchor: { personality: "dry, watchful" },
          developments: { build: good },
          continuity: { goals: good, knowledge: [good] },
          discovered: { hair: seen },
          hidden: { injuries: good, arousal: "" },
        },
        Ana: { gender: "female" },
      },
      absent: ["Ilse"],
    });
  });

  it("is cut to the register's bounds", () => {
    const long = "x".repeat(1_000);
    const crowd = Object.fromEntries(
      Array.from({ length: CAST_LIMITS.entries }, (_, n) => [`Person ${n}`, {}]),
    );
    const { cast } = answer({
      cast: {
        Mara: {
          anchor: { hair: long, genitals: long },
          state: { mood: long, outfit: long },
          continuity: { knowledge: Array(9).fill({ value: long, evidence: long }) },
        },
        ...crowd,
      },
    });
    expect(Object.keys(cast)).toHaveLength(CAST_LIMITS.entries);
    const { anchor, state, continuity } = cast.Mara ?? {};
    expect([anchor?.hair, state?.mood].map((text) => text?.length)).toEqual([
      CAST_LIMITS.field,
      CAST_LIMITS.field,
    ]);
    expect([anchor?.genitals, state?.outfit].map((text) => text?.length)).toEqual([
      CAST_LIMITS.longField,
      CAST_LIMITS.longField,
    ]);
    expect(continuity?.knowledge?.map(({ value }) => value.length)).toEqual(
      Array(CAST_LIMITS.knowledgeAdded).fill(CAST_LIMITS.knowledge),
    );
  });

  it("reads one a closing brace short, and refuses one cut off", () => {
    const read = (text: string) => repairObject(text, castChangesSchema, clampCastChanges);
    expect(read('{"cast":{"Ilse":{"state":{"mood":"calm"}},"absent":["Ana"]}')).toEqual({
      cast: { Ilse: { state: { mood: "calm" } } },
      absent: ["Ana"],
    });
    expect(read('{"cast":{"Mara":{"state":{"mood":"calm"}},"Jonas":{"state":{"pres')).toBe(
      undefined,
    );
  });
});

describe("an owner's correction", () => {
  it("is cut to the register's bounds, and refused with a blank name", () => {
    const long = "x".repeat(1_000);
    const cut = clampCastCorrection({
      anchor: { name: long, hair: long },
      state: { outfit: long, present: false },
    });
    expect(cut?.anchor?.name).toHaveLength(CAST_LIMITS.name);
    expect(cut?.anchor?.hair).toHaveLength(CAST_LIMITS.field);
    expect(cut?.state?.outfit).toHaveLength(CAST_LIMITS.longField);
    expect(cut?.state?.present).toBe(false);
    expect(clampCastCorrection({ anchor: { name: "  " } })).toBeNull();
  });
});

describe("a cast sheet's answer", () => {
  const read = (...cast: unknown[]) => {
    let next = 1;
    return sheetEntriesFromAnswer(castSheetAnswerSchema.parse(clampCastSheetAnswer({ cast })), () =>
      uuid(next++),
    );
  };

  it("becomes one whole entry a person, within the sheet's bounds", () => {
    const crowd = Array.from({ length: 9 }, (_, n) => ({ name: `Person ${n}`, anchor: {} }));
    const entries = read(
      { name: "Mara", gender: "Female", anchor: { age: "20", hair: "x".repeat(400) }, mood: "?" },
      { name: "mara", anchor: {} },
      { name: " ", anchor: {} },
      ...crowd,
    );
    expect(entries).toHaveLength(CAST_LIMITS.sheetEntries);
    expect(entries.map((at) => at.anchor.name).slice(0, 3)).toEqual([
      "Mara",
      "Person 0",
      "Person 1",
    ]);
    expect(entries[0]).toEqual({
      id: uuid(1),
      role: "principal",
      aka: [],
      anchor: {
        ...emptyCastAnchor("Mara", "female"),
        age: "20",
        hair: "x".repeat(CAST_LIMITS.field),
      },
    });
    expect(entries[1]?.anchor.gender).toBe("other");
  });

  describe("on what the player knows", () => {
    const anchor = {
      hair: "chestnut bob",
      height: "178cm",
      build: "broad, an E cup",
      personality: "warm",
    };
    const known = (value: unknown, met = true) => {
      const [ilse] = read({ name: "Ilse", gender: "female", anchor, met, known: value });
      expect(castSheetEntrySchema.parse(ilse)).toEqual(ilse);
      return ilse?.known;
    };

    it.each([
      [
        "true as the record's own value",
        { hair: true, height: "tall" },
        { hair: "chestnut bob", height: "tall" },
      ],
      [
        "a list of fields",
        ["hair", "personality", 7],
        { hair: "chestnut bob", personality: "warm" },
      ],
      [
        "words for true, and no unknown key",
        { hair: "true", age: "false", secret: "a thief" },
        { hair: "chestnut bob" },
      ],
      ["nothing where it says unknown", { hair: "unknown; masked" }, undefined],
      ["nothing where it is unreadable", "all", undefined],
    ])("reads %s", (_, value, expected) => {
      expect(known(value)).toEqual(expected);
    });

    it("has a stranger known by looks alone, as the eye judges them", () => {
      const all = { hair: true, height: true, build: true, personality: true };
      expect(known(all, false)).toEqual({ hair: "chestnut bob", height: "~180cm", build: "broad" });
      expect(known(all)).toEqual(anchor);
    });
  });
});
