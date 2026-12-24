import { describe, expect, it } from "vitest";
import { CPU_BOUND_TEST_TIMEOUT_MS, cpuMs } from "../../test-fixtures/cpu.ts";
import { CARD_LIMITS, textLength } from "./limits.ts";
import { cardPitch, PITCH_LENGTH } from "./pitch.ts";

const pitch = (creatorNotes: string, name = "Mara") => cardPitch({ name, creatorNotes });

/** Notes and the pitch they give. */
const TABLE: [label: string, notes: string, expected: string][] = [
  ["no notes", "", ""],
  ["blank notes", " \n\t\n ", ""],
  ["one sentence", "Keeps the light.", "Keeps the light."],
  ["the first of several", "Keeps the light. Hates fog!", "Keeps the light."],
  ["a question", "Who keeps the light? She does.", "Who keeps the light?"],
  ["no full stop", "Keeps the light", "Keeps the light"],
  ["a sentence over soft-wrapped lines", "Keeps\nthe\r\nlight. More.", "Keeps the light."],
  ["a paragraph without a full stop", "Keeps the light\n\nMore.", "Keeps the light"],
  ["a quote's end", '"Come in." She waits.', '"Come in."'],
  ["a title", "Dr. Vale runs the ward. More.", "Dr. Vale runs the ward."],
  ["an initial", "Based on J. Verne at sea. More.", "Based on J. Verne at sea."],
  ["a number with a point", "Version 3.5 of Mara. More.", "Version 3.5 of Mara."],
  ["dots inside a sentence", "She waits... and waits. More.", "She waits... and waits."],
  ["no spaces between sentences", "彼女は船長。次の話。", "彼女は船長。"],
  ["bold and italics", "**Keeps** _the_ ~~old~~ `light`.", "Keeps the old light."],
  ["an underscore in a word", "Uses snake_case names.", "Uses snake_case names."],
  ["a heading", "# The keeper\nShe waits.", "The keeper"],
  ["a heading that is the name", "# MARA\n\nShe waits.", "She waits."],
  ["the name as a sentence", "**Mara.** She waits.", "She waits."],
  ["nothing but the name", "{{char}}", ""],
  ["a list", "- Keeps the light\n- Hates fog", "Keeps the light"],
  ["a quotation", "> Keeps the light.", "Keeps the light."],
  ["a rule and a fence", "---\n```\nKeeps the light.\n```", "Keeps the light."],
  ["a link", "By [Linden](https://example.org/a(b)). More.", "By Linden."],
  ["an image", "![art](https://example.org/a.png) Keeps the light.", "Keeps the light."],
  ["a linked image", "[![a](http://x.org/a.png)](http://x.org) Keeps.", "Keeps."],
  ["a bare link", "Join https://example.org/x. Then read.", "Join."],
  ["only a link", "https://example.org\n\nKeeps the light.", "Keeps the light."],
  ["tags", '<div style="color:red"><b>Keeps</b> the light.</div>', "Keeps the light."],
  ["blocks of HTML", "<h1>The keeper</h1><p>She waits.</p>", "The keeper"],
  [
    "a style sheet and a script",
    "<style>p{a:b}</style><script>x()</script>She waits.",
    "She waits.",
  ],
  ["a comment", "<!-- hidden. -->She waits.", "She waits."],
  ["a comment left open", "She waits <!-- hidden.", "She waits"],
  ["a tag inside a tag", "<<b>i>She waits.", "She waits."],
  ["an escaped tag", "&lt;b&gt;She&amp;lt;/b&amp;gt; waits &amp; hopes.", "She waits & hopes."],
  ["a less-than sign", "I <3 fog. More.", "I <3 fog."],
  ["direction overrides", "She\u202e waits\u200b.", "She waits."],
  ["other line breaks", "She\u2028waits\u0085still.", "She waits still."],
  ["marks alone", "***\n\n...\n\nShe waits.", "She waits."],
  ["the character's macro", "{{char}} and {{ Char }} wait.", "Mara and Mara wait."],
  ["the user's macro", "{{char}} waits for {{user}}.", "Mara waits for you."],
  ["the user's older macro", "She waits for <USER>.", "She waits for you."],
  ["the user's macro in bold", "**{{user}}** is the last keeper.", "You are the last keeper."],
  [
    "the older macro in italics",
    "_<user>_ was late, and *{{user}}*'s ship left.",
    "You were late, and your ship left.",
  ],
  ["what is the user's", "{{user}}'s sister, {{User}}’s rival.", "Your sister, your rival."],
];

describe("cardPitch", () => {
  it.each(TABLE)("reads %s", (_label, notes, expected) => {
    expect(pitch(notes)).toBe(expected);
  });

  it("cuts a long sentence at a word, with an ellipsis", () => {
    const cut = pitch(`${"lantern, ".repeat(40)}end.`);
    expect(cut).toMatch(/^(lantern, )+lantern…$/);
    expect(textLength(cut)).toBeGreaterThan(PITCH_LENGTH - 12);
    expect(textLength(cut)).toBeLessThanOrEqual(PITCH_LENGTH);
  });

  it("counts characters, not UTF-16 units, and keeps a sentence of exactly the bound", () => {
    const whole = "𝒜".repeat(PITCH_LENGTH);
    expect(pitch(whole)).toBe(whole);
    expect(pitch(`${whole}𝒜`)).toBe(`${"𝒜".repeat(PITCH_LENGTH - 1)}…`);
  });

  it("puts a name in as plain text, whatever it holds", () => {
    expect(pitch("{{char}} waits.", "<b>Mara</b> **Vale**")).toBe("Mara Vale waits.");
    expect(pitch("{{char}} waits.", "{{char}}")).toBe("char waits.");
    expect(pitch("{{{{char}}}} waits.", "char")).toBe("char waits.");
    expect(textLength(pitch("{{char}} waits.", "x".repeat(200)))).toBe(PITCH_LENGTH);
  });

  /** Every table entry, and pieces of markup joined in every order of three. */
  const PIECES = [
    "<b>",
    "<",
    ">",
    "](",
    "[a](b",
    ")",
    "{{char}}",
    "{{",
    "}}",
    "{{user}}'s",
    "&lt;",
    "&amp;",
    "* ",
    "# ",
    "_",
    "\n",
    "\n\n",
    "\\",
    "<!--",
    "Mr.",
    "word ",
    "1. ",
    "… ",
    "https://x.y ",
    "\u202e",
    "long".repeat(40),
    "a b ".repeat(40),
  ];
  const HOSTILE = PIECES.flatMap((a) => PIECES.flatMap((b) => PIECES.map((c) => `${a}${b}${c}x`)));

  it("is one bounded line that reads the same again, on any input", {
    timeout: CPU_BOUND_TEST_TIMEOUT_MS,
  }, () => {
    for (const notes of [...TABLE.map(([, notes]) => notes), ...HOSTILE]) {
      for (const name of ["Mara", "<i>{{user}}\n_M_</i>. B"]) {
        const line = pitch(notes, name);
        const at = JSON.stringify({ notes, name, line });
        expect(textLength(line), at).toBeLessThanOrEqual(PITCH_LENGTH);
        expect(/[\n\r\v\f\u0085\u2028\u2029]/.test(line), at).toBe(false);
        expect(/\{\{\s*(char|user)\s*\}\}|<\/?[a-z][^<>]*>/i.test(line), at).toBe(false);
        expect(pitch(line, name), at).toBe(line);
      }
    }
  });

  it("reads long notes without stalling, whatever they repeat", {
    timeout: CPU_BOUND_TEST_TIMEOUT_MS,
  }, () => {
    const { ms } = cpuMs(() => {
      for (const piece of [...PIECES, ".", "[", "<a", "<style>", "www.", "&amp;amp;", " ."]) {
        pitch(
          `${piece.repeat(Math.floor(CARD_LIMITS.textLength / 4 / piece.length))}x`,
          "<b>".repeat(60),
        );
      }
    });
    // A pattern that backtracks takes minutes here; the bound only has to tell them apart.
    expect(ms).toBeLessThan(10_000);
  });
});
