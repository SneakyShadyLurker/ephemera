import { expect, it } from "vitest";
import { CPU_BOUND_TEST_TIMEOUT_MS, cpuMs } from "../../test-fixtures/cpu.ts";
import { CARD_LIMITS, textLength } from "./limits.ts";
import { cardPitch } from "./pitch.ts";

const pitch = (creatorNotes: string, name = "Mara") => cardPitch({ name, creatorNotes });

it.each([
  ["no notes", " \n", ""],
  ["the first of several sentences", "Keeps\nthe light. Hates fog!", "Keeps the light."],
  ["a title and an initial", "Dr. J. Vale runs the ward. More.", "Dr. J. Vale runs the ward."],
  ["the name as a heading", "# MARA\n\nShe waits.", "She waits."],
  ["Markdown", "- **Keeps** [the](https://x.org) `light`.", "Keeps the light."],
  [
    "an image and a bare link",
    "![art](http://x.org/a.png) https://x.org\n\nShe waits.",
    "She waits.",
  ],
  ["HTML", "<style>p{a:b}</style><script>x()</script><b>She</b> waits.", "She waits."],
  ["an escaped tag", "&lt;b&gt;She&lt;/b&gt; waits &amp; hopes.", "She waits & hopes."],
  ["direction overrides", "She\u202e waits\u200b.", "She waits."],
  ["the macros", "{{char}} waits for {{user}}.", "Mara waits for you."],
  [
    "the user as the subject",
    "{{user}}'s sister, and **{{user}}** is late.",
    "Your sister, and you are late.",
  ],
])("reads %s", (_label, notes, expected) => {
  expect(pitch(notes)).toBe(expected);
});

it("cuts a long sentence at a word", () => {
  expect(pitch(`${"lantern, ".repeat(40)}end.`)).toMatch(/^(lantern, )+lantern…$/);
});

it("puts a name in as plain text", () => {
  expect(pitch("{{char}} waits.", "<b>Mara</b> **Vale**")).toBe("Mara Vale waits.");
});

it("reads hostile notes of the largest size without stalling, into 140 characters", {
  timeout: CPU_BOUND_TEST_TIMEOUT_MS,
}, () => {
  const { ms } = cpuMs(() => {
    for (const piece of ["<", "](", "{{", "&amp;amp;", "* ", "<!--", "<style>", " .", "1. "]) {
      const notes = piece.repeat(CARD_LIMITS.textLength / 4 / piece.length);
      expect(textLength(pitch(`${notes}x`))).toBeLessThanOrEqual(140);
    }
  });
  // A pattern that backtracks takes minutes here; the bound only has to tell them apart.
  expect(ms).toBeLessThan(10_000);
});
