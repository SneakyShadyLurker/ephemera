import type { PlacedChange } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { type Segment, segmentField } from "./tracked.ts";

/** A change to the description replacing `text.slice(start, end)`. */
const change = (at: number, start: number, end: number, replace: string): PlacedChange => ({
  at,
  field: { kind: "text", key: "description" },
  why: "",
  find: "",
  replace,
  start,
  end,
  whole: false,
});

const segment = (text: string, ...changes: PlacedChange[]) =>
  segmentField(text, changes, { collapseWords: 60 });

const joined = (segments: Segment[]) =>
  segments.map((part) => (part.kind === "change" ? part.find : part.text)).join("");

/** `count` sentences of ten words. */
const sentences = (count: number) =>
  Array.from({ length: count }, (_, i) => `Sentence ${i} has words a b c d e f.`).join(" ");

describe("a field under review", () => {
  it("folds long unchanged runs around the changes and loses no text", () => {
    const text = sentences(50);
    const at = (index: number) => text.indexOf(`Sentence ${index} `);
    const segments = segment(
      text,
      change(1, at(40), at(40) + 8, "Line"),
      change(0, at(10), at(10) + 8, "Phrase"),
    );
    const around = ["same", "change", "same"];
    expect(segments.map((part) => part.kind)).toEqual([
      "collapsed",
      ...around,
      "collapsed",
      ...around,
      "collapsed",
    ]);
    expect(segments[3]).toMatchObject({ text: " 10 has words a b c d e f. " });
    expect(joined(segments)).toBe(text);
  });
});
