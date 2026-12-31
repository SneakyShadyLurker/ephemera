import { describe, expect, it } from "vitest";
import { withoutFiller } from "./filler.ts";
import { answer } from "./testing.ts";

describe("a text that says only that nothing is known", () => {
  it.each([
    ["None stated.", ""],
    ["Age unknown", ""],
    ["unknown (not in the card)", ""],
    ["Not mentioned in her own character description.", ""],
    ["N/A", ""],
    ["-", ""],
    ["full, heavy breasts; nipples: not described", "full, heavy breasts"],
  ])("goes: %j", (text, left) => {
    expect(withoutFiller(text)).toBe(left);
  });

  it.each([
    "none",
    "not shy",
    "unknown to her family, she is married",
    "unknown (early thirties)",
    "nothing shocks her",
    "黒髪",
  ])("is not %j", (text) => {
    expect(withoutFiller(text)).toBe(text);
  });

  it("is no fact in an answer, ends nothing, and a bare none ends what was there", () => {
    const item = (value: string) => ({ value, evidence: "a quote" });
    const change = {
      anchor: { skin: "unspecified" },
      developments: { relationship: item("unknown") },
      state: { injuries: "none", outfit: "none", mood: "not stated" },
      hidden: { injuries: item("none"), mood: item("not mentioned") },
    };
    expect(answer({ cast: { Dana: change } }).cast.Dana).toEqual({
      anchor: { skin: "" },
      developments: {},
      state: { injuries: "", outfit: "none" },
      hidden: { injuries: "" },
    });
  });
});
