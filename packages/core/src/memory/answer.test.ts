import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CREATOR_LIMITS } from "../creator/limits.ts";
import { answerRoom, repairObject, unnamedAnswer } from "./answer.ts";
import { MEMORY_LIMITS } from "./limits.ts";
import {
  applyMemoryAnswer,
  chapterAnswerSchema,
  chapterOutputSchema,
  clampChapterOutput,
  clampMemoryAnswer,
  type MemoryAnswer,
  type MemoryText,
  memoryAnswerSchema,
  memoryOutputSchema,
  rebasedAnswer,
} from "./memory.ts";
import { chapterCorrection } from "./prompt.ts";

const L = MEMORY_LIMITS;
const chapter = { title: "The harbour", summary: "Mara and Aria left at dawn.", cues: ["harbour"] };
const none = { change: [], drop: [], add: [] };
const answer: MemoryAnswer = {
  ...chapter,
  notebook: { situation: "After.", relationships: none, facts: none, threads: none, cast: none },
  opening: "> Location: The pier, dusk\n\nMara waits beside {{user}}.",
};

describe("repairObject", () => {
  const whole = JSON.stringify(chapter);
  const draft = JSON.stringify({ title: "Draft", summary: "A first try.", cues: ["try"] });
  const quoted = { ...chapter, summary: 'She wrote "{" and "},]" on the wall.' };

  it.each([
    ["the last object, not a draft before it", `Draft: ${draft}\nFinal: ${whole}`, chapter],
    ["the last one that validates", `${whole}\n{"title":""}`, chapter],
    ["an object after stray braces in the prose", `Keep { cues { short. ${whole} Done.`, chapter],
    [
      "a fenced one, braces in its strings as text",
      `\`\`\`json\n${JSON.stringify(quoted)}\n\`\`\``,
      quoted,
    ],
    [
      "one with trailing commas",
      '{"title":"T","summary":"S",\n"cues":["a",],}',
      {
        title: "T",
        summary: "S",
        cues: ["a"],
      },
    ],
    ["no object nested in another one", `{"answer":${whole}}`, undefined],
    ["nothing in prose", "I cannot.", undefined],
  ])("takes %s", (_, text, expected) => {
    expect(repairObject(text, chapterOutputSchema)).toEqual(expected);
  });

  it("closes an answer a brace or two short, never one cut off mid-way", () => {
    const schema = z.strictObject({
      note: z.strictObject({ lines: z.array(z.string()) }),
      more: z.array(z.string()).default([]),
    });
    for (const text of [
      '{"note":{"lines":["a"]}',
      '{"note":{"lines":["a"]',
      '```\n{"note":{"lines":["a"]}\n```',
    ])
      expect(repairObject(text, schema)).toEqual({ note: { lines: ["a"] }, more: [] });
    // What it had not written yet would be lost.
    for (const text of ['{"note":{"lines":["a"]},"more":["b', '{"note":{"lines":["a"]},"mo'])
      expect(repairObject(text, schema)).toBeUndefined();
  });

  it("bounds its scan, so thousands of unclosed braces do not hold the server", () => {
    expect(repairObject(`${"{".repeat(100_000)} ${whole}`, chapterOutputSchema)).toBeUndefined();
  });
});

describe("clamping an answer", () => {
  it("brings every overshoot within the bounds the schema checks", () => {
    const over = {
      ...answer,
      title: `A storm ${"very ".repeat(40)}long`,
      cues: ["  ", ...Array.from({ length: L.cues + 3 }, (_, i) => `cue ${i}`)],
      notebook: {
        situation: "Calm. ".repeat(400),
        relationships: { change: [{ line: 2, text: "  " }], add: ["r ".repeat(200)] },
        facts: { add: Array.from({ length: L.facts + 1 }, (_, i) => `fact ${i}`) },
        threads: {},
        mood: "tense",
      },
      extra: true,
    };
    expect(memoryAnswerSchema.safeParse(over).success).toBe(false);
    const clamped = memoryAnswerSchema.parse(clampMemoryAnswer(over));
    expect(clamped.title.endsWith("very")).toBe(true);
    expect(clamped.cues).toEqual(over.cues.slice(1, L.cues + 1));
    expect(clamped.notebook.facts.add).toHaveLength(L.facts);
    // A blank change is no change.
    expect(clamped.notebook.relationships.change).toEqual([]);
    expect(clampMemoryAnswer(answer)).toEqual(answer);
  });

  it("sets the opening's Location line, and never cuts inside {{user}}", () => {
    const opening = (value: unknown) =>
      memoryAnswerSchema.parse(clampMemoryAnswer({ ...answer, opening: value })).opening;
    expect(opening("**Location:** The pier\nMara waits.")).toBe(
      "> Location: The pier\n\nMara waits.",
    );
    const cut = opening(`${"word ".repeat(L.opening / 5 - 1)}{{user}} waits.`);
    expect(cut.length).toBeLessThanOrEqual(L.opening);
    expect(cut).not.toContain("{{");
    // Without one, the card's own greeting opens the chat.
    expect(opening(null)).toBe("");
  });

  it("asks a chapter past its room to compress, and cuts only what is still past it", () => {
    const summary = "word ".repeat(2_400);
    const long = chapterAnswerSchema.parse(
      clampChapterOutput({ ...chapter, summary }, Number.POSITIVE_INFINITY),
    );
    expect(long.summary).toBe(summary.trim());
    expect(chapterCorrection(long.summary, 3_000)).toContain("at most 3,000 characters");
    expect(chapterCorrection(chapter.summary, 3_000)).toBeNull();
    const cut = chapterOutputSchema.parse(clampChapterOutput(long, 3_000)).summary;
    expect(cut.length).toBeLessThanOrEqual(3_000);
    expect(cut.endsWith("word")).toBe(true);
  });
});

it("unnamedAnswer writes the persona's names as {{user}} everywhere, a cast line's JSON intact", () => {
  const person = { name: "Ilse", gender: "female", relationship: 'Met Al "AJ" Reed' };
  const named = memoryAnswerSchema.parse({
    title: "Al arrives",
    summary: 'Al "AJ" Reed meets Ilse.',
    cues: ["Al's boat"],
    notebook: {
      situation: "Al waits.",
      relationships: {},
      facts: { add: ["Al trusts Ilse."] },
      threads: {},
      cast: { add: [JSON.stringify(person)] },
    },
    opening: "Ilse stands beside Al.",
  });
  const forms = ['Al "AJ" Reed', "Al"];
  expect(unnamedAnswer(named, forms, memoryAnswerSchema, clampMemoryAnswer)).toMatchObject({
    title: "{{user}} arrives",
    summary: "{{user}} meets Ilse.",
    cues: ["{{user}}'s boat"],
    notebook: {
      situation: "{{user}} waits.",
      facts: { add: ["{{user}} trusts Ilse."] },
      cast: { add: [JSON.stringify({ ...person, relationship: "Met {{user}}" })] },
    },
    opening: "Ilse stands beside {{user}}.",
  });
});

it("answerRoom gives what the window leaves, or null below the reply's reserve", () => {
  const window = L.replyReserve + 100;
  expect(answerRoom(window, 100)).toBe(L.replyReserve);
  expect(answerRoom(window, 101)).toBeNull();
  expect(answerRoom(10_000_000, 1)).toBe(CREATOR_LIMITS.maxOutputTokens);
});

describe("applying an answer's edits", () => {
  const notebook = {
    situation: "Before.",
    relationships: ["Mara and Aria: wary."],
    facts: ["The key opens the vault.", "The pier is closed.", "Ilse owes Mara."],
    threads: ["Who sent the letter?"],
    cast: [],
  };
  const shown = { notebook, opening: "The old opening." };
  const edits: MemoryAnswer = {
    ...answer,
    notebook: {
      ...answer.notebook,
      facts: {
        change: [
          { line: 1, text: "The key is lost." },
          { line: 2, text: "The pier reopened." },
        ],
        drop: [3, 9],
        add: ["The vault is empty."],
      },
      threads: { ...none, drop: [1] },
    },
  };

  it("changes, drops and adds the lines it names, and keeps every other word for word", () => {
    const written = applyMemoryAnswer(notebook, edits);
    expect(written.notebook).toEqual({
      situation: "After.",
      relationships: notebook.relationships,
      facts: ["The key is lost.", "The pier reopened.", "The vault is empty."],
      threads: [],
      cast: [],
    });
    expect(memoryOutputSchema.parse(written)).toEqual(written);
  });

  it("adds nothing to a full list but what a drop made room for", () => {
    const facts = Array.from({ length: L.facts }, (_, i) => `fact ${i}`);
    const add = (drop: number[]) =>
      applyMemoryAnswer(
        { ...notebook, facts },
        { ...answer, notebook: { ...answer.notebook, facts: { change: [], drop, add: ["new"] } } },
      ).notebook.facts;
    expect(add([])).toEqual(facts);
    expect(add([1])).toEqual([...facts.slice(1), "new"]);
  });

  const rebased = (made: MemoryAnswer, before: MemoryText, now: MemoryText) =>
    applyMemoryAnswer(now.notebook, rebasedAnswer(made, before, now));

  it("leaves what the owner wrote during the call, wherever the other lines moved", () => {
    const facts = ["Mine.", "The key opens the vault.", "The pier burned down.", "Ilse owes Mara."];
    const now = { notebook: { ...notebook, facts }, opening: "The owner's opening." };
    expect(rebased(edits, shown, now)).toMatchObject({
      notebook: {
        situation: "After.",
        facts: ["Mine.", "The key is lost.", "The pier burned down.", "The vault is empty."],
      },
      opening: "The owner's opening.",
    });
    const mine = { ...shown, notebook: { ...notebook, situation: "Mine too." } };
    expect(rebased(edits, shown, mine)).toMatchObject({
      notebook: { situation: "Mine too." },
      opening: answer.opening,
    });
  });

  it("leaves a person the owner put on the cast meanwhile to them", () => {
    const line = (name: string, hair: string) => JSON.stringify({ name, gender: "female", hair });
    const withCast = (...cast: string[]) => ({ ...shown, notebook: { ...notebook, cast } });
    const before = withCast(line("Ruth", "fair"));
    const owned = withCast(line("Ruth", "fair"), line("Ruth Amsel", "grey"));
    const change = [{ line: 1, text: line("Ruth Amsel", "black") }];
    const fuller = {
      ...answer,
      notebook: { ...answer.notebook, cast: { change, drop: [], add: [] } },
    };
    expect(rebased(fuller, before, owned).notebook.cast).toEqual(owned.notebook.cast);
    expect(rebased(fuller, before, before).notebook.cast).toEqual([line("Ruth Amsel", "black")]);
  });
});
