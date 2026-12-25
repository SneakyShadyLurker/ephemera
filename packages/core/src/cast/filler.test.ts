import { describe, expect, it } from "vitest";
import { clampMemoryCastLine } from "../memory/cast.ts";
import { saysGone, withoutFiller } from "./filler.ts";
import {
  castChangesSchema,
  castSheetAnswerSchema,
  clampCastChanges,
  clampCastKnown,
  clampCastSheetAnswer,
  sheetEntriesFromAnswer,
} from "./register.ts";

describe("a text that says only that nothing is known", () => {
  it.each([
    "none stated",
    "None stated.",
    "not specified",
    "unknown",
    "Unknown (not in the card)",
    "Age unknown",
    "not yet known",
    "none mentioned in the card",
    "not stated in the description",
    "not stated in the character card",
    "Not mentioned in her own character description.",
    "Not specified anywhere in this text.",
    "unknown (not stated)",
    "N/A",
    "-",
    "?",
    "none stated; not described",
    "nipples: not described",
  ])("reads %j as empty", (text) => {
    expect(withoutFiller(text)).toBe("");
  });

  it.each([
    "none",
    "single; not known to date",
    "not shy",
    "eyes of an unknown colour, always behind dark glasses",
    "described as plain by her sister",
    "unknown to her family, she is married",
    "nothing shocks her",
    "unknown (early thirties)",
    "not described as pretty",
    "黒髪",
  ])("leaves %j as written", (text) => {
    expect(withoutFiller(text)).toBe(text);
  });

  it("drops only the piece that says nothing", () => {
    expect(withoutFiller("full, heavy breasts; nipples: not described")).toBe(
      "full, heavy breasts",
    );
  });

  it("takes a bare none as gone where a state field holds something only while it is there", () => {
    for (const field of ["injuries", "arousal", "intoxication", "disarray"])
      expect(saysGone(field, "None visible.")).toBe(true);
    // Wearing nothing is an outfit.
    for (const field of ["outfit", "mood"]) expect(saysGone(field, "none")).toBe(false);
    expect(saysGone("injuries", "not stated")).toBe(false);
  });
});

describe("filler in a model's answer", () => {
  it("never becomes a fact of the sheet, nor what the player knows", () => {
    const anchor = { age: "45", fetishes: "none stated", taboos: "none", skin: "not described" };
    const cast = [{ name: "Dana Whitlock", gender: "female", anchor, known: { skin: true } }];
    const [entry] = sheetEntriesFromAnswer(
      castSheetAnswerSchema.parse(clampCastSheetAnswer({ cast })),
      () => "00000000-0000-4000-8000-000000000001",
    );
    expect(entry?.anchor).toMatchObject({ age: "45", fetishes: "", taboos: "none", skin: "" });
    expect(entry).not.toHaveProperty("known");
  });

  it("keeps a guess in brackets the player has, and no aside about the card", () => {
    const known = { age: "unknown (early thirties)", hair: "unknown (not in the card)" };
    expect(clampCastKnown({ ...known, eyes: "unknown, she says" })).toEqual({ age: known.age });
    const line = { name: "Ruth", gender: "female", known };
    expect(JSON.parse(String(clampMemoryCastLine(JSON.stringify(line)))).known).toEqual({
      age: known.age,
    });
  });

  it("is no development and no discovery, and clears a state field it says is gone", () => {
    const evidence = "a quote";
    const answer = castChangesSchema.parse(
      clampCastChanges({
        cast: {
          "Dana Whitlock": {
            anchor: { ethnicity: "unspecified", hair: "black" },
            developments: { relationship: { value: "unknown", evidence } },
            discovered: { eyes: { value: "not seen", basis: "seen", evidence } },
            state: { injuries: "none", outfit: "none" },
            hidden: { injuries: { value: "none", evidence } },
          },
        },
        absent: [],
      }),
    );
    expect(answer.cast["Dana Whitlock"]).toEqual({
      anchor: { ethnicity: "", hair: "black" },
      developments: {},
      discovered: {},
      state: { injuries: "", outfit: "none" },
      hidden: { injuries: "" },
    });
  });

  it("ends nothing by not knowing: an injury nobody mentions is still there", () => {
    const answer = castChangesSchema.parse(
      clampCastChanges({
        cast: {
          "Dana Whitlock": {
            state: { injuries: "not stated", mood: "unknown", position: "at the bar" },
            hidden: {
              injuries: { value: "not mentioned", evidence: "nothing" },
              mood: "",
            },
          },
        },
        absent: [],
      }),
    );
    expect(answer.cast["Dana Whitlock"]).toEqual({
      state: { position: "at the bar" },
      hidden: { mood: "" },
    });
  });
});
