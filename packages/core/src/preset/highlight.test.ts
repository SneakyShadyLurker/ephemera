import { expect, it } from "vitest";
import { DEFAULT_FORMAT_PROMPT } from "./defaults.ts";
import {
  HIGHLIGHT_TONES,
  opensCue,
  splitCue,
  THOUGHT_MARK,
  withoutHighlights,
} from "./highlight.ts";

it("splits a scene line's cue from its text", () => {
  expect(splitCue('Kate (25):  "Hi"')).toEqual({
    cue: "Kate (25)",
    name: "Kate",
    age: "25",
    separator: ":  ",
    rest: '"Hi"',
  });
  expect(splitCue("Мила О\u2019Нил Jr. (18): *краснеет*")?.name).toBe("Мила О\u2019Нил Jr.");
  for (const line of ["Note: something", 'She said: "hi"', "12:30 came", "Kate (25): "])
    expect(splitCue(line), line).toBeNull();
});

it("holds back a line that may yet become a cue, and no other", () => {
  for (const line of ["Kate", "Mary Ann", "Kate (2", "Kate (25)", "Kate (25): "])
    expect(opensCue(line), line).toBe(true);
  for (const line of ["The knock comes softly", 'Kate (25): "H', "Note: the", "Kate (25) x"])
    expect(opensCue(line), line).toBe(false);
});

it.each([
  [":mist[Rain [at last] as she :rose[kisses him].]", "Rain [at last] as she kisses him."],
  [':sage[shy]{title="Rose"} and :rose[still streaming', "shy and still streaming"],
  [
    "`:rose[code]`, \\:rose[escaped] and :gold[waves]",
    "`:rose[code]`, \\:rose[escaped] and :gold[waves]",
  ],
])("reads %j without its highlights", (text, plain) => {
  expect(withoutHighlights(text)).toBe(plain);
});

it("draws every mark and cue the default preset asks the model for", () => {
  const marks = [...DEFAULT_FORMAT_PROMPT.matchAll(/:([a-z]+)\[/g)].map((match) => match[1]);
  expect(marks.length).toBeGreaterThan(0);
  for (const mark of marks) expect([...HIGHLIGHT_TONES, THOUGHT_MARK]).toContain(mark);
  const lines = DEFAULT_FORMAT_PROMPT.split("\n");
  expect(lines.filter((line) => splitCue(line)?.cue === "Kate (25)")).toHaveLength(3);
});
