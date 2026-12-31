import { describe, expect, it } from "vitest";
import { withSheet } from "../cast/apply.ts";
import { emptyCastAnchor } from "../cast/register.ts";
import {
  clampMemoryCastLine,
  fillCastEntries,
  fitMemoryCast,
  memoryCastEntries,
  readMemoryCastLine,
  settledCastEdits,
} from "./cast.ts";
import { MEMORY_LIMITS } from "./limits.ts";
import { clampMemoryAnswer, memoryAnswerSchema } from "./memory.ts";

const none = { change: [], drop: [], add: [] };
const female = "female" as const;
const line = (more: Record<string, unknown> = {}) =>
  JSON.stringify({ name: "Ruth Amsel", gender: female, ...more });
const other = JSON.stringify({ name: "Ilse Brandt", gender: female, age: "31" });
/** What the chat had the player find out about her: her hair as recorded, her height only roughly. */
const heard = [
  {
    anchor: { name: "Ruth Amsel", gender: female, age: "51", height: "176cm", hair: "grey crop" },
    known: { hair: true as const, height: "tall" },
  },
];

it("keeps a model's valid cast edits and drops each malformed one alone", () => {
  const bad = ["", "unfinished {", line({ mood: "calm" }), line({ hair: "x".repeat(2_000) })];
  const answer = (cast: unknown) => ({
    title: "Harbour",
    summary: "They met.",
    cues: [],
    notebook: { situation: "", relationships: none, facts: none, threads: none, cast },
  });
  const cast = {
    change: [...bad.map((text) => ({ line: 1, text })), { line: 3, text: line() }],
    add: [{ name: "Wrong" }, ...bad, other],
  };
  expect(memoryAnswerSchema.parse(clampMemoryAnswer(answer(cast))).notebook.cast).toEqual({
    change: [{ line: 3, text: line() }],
    drop: [],
    add: [other],
  });
  // A loose word on what the player knows costs that alone, not the person.
  const loose = clampMemoryCastLine(line({ hair: "grey", known: ["hair", "nonsense"] }));
  expect(readMemoryCastLine(String(loose))?.known).toEqual({ hair: true });
});

it("tells the archivist whom the span names, and what the player learned of anyone, once", () => {
  const unnamed = { anchor: { name: "Tomas Weir", gender: "male" as const, hair: "white" } };
  const sent = (shown: string, lines: string[] = [], budget = 4_000) =>
    fitMemoryCast([...heard, unnamed], lines, [shown], "Rowan", budget, (text) => text.length);
  expect(sent("Tomas nods.")).toEqual([
    unnamed,
    {
      anchor: { name: "Ruth Amsel", gender: female, hair: "grey crop" },
      known: { hair: true, height: "tall" },
    },
  ]);
  const full = { age: "51", height: "176cm", hair: "grey crop" };
  expect(sent("Ruth nods.", [line({ ...full, known: { hair: true, height: "tall" } })])).toEqual(
    [],
  );
  expect(sent("Tomas nods.", [], 10)).toEqual([]);
});

describe("settledCastEdits", () => {
  const change = (more: Record<string, unknown>, lines: string[], at = 1) =>
    settledCastEdits({ ...none, change: [{ line: at, text: line(more) }] }, lines, heard);

  it("takes as known only what the chat had the player learn, in its words", () => {
    const known = (claimed: Record<string, unknown>) => {
      const text = line({ age: "51", height: "176cm", hair: "grey crop", known: claimed });
      const [added = ""] = settledCastEdits({ ...none, add: [text] }, [], heard).add;
      return readMemoryCastLine(added)?.known;
    };
    expect(known({ hair: true, height: "tall" })).toEqual({ hair: true, height: "tall" });
    // The record's own height and age are canon the player never heard.
    for (const height of [true, "176cm", "not tall"])
      expect(known({ height, age: true })).toBeUndefined();
  });

  it("keeps what a rewritten line leaves out or calls unknown, and removes what it empties", () => {
    const old = line({ age: "50", hair: "grey crop", ass: "flat", known: { hair: true } });
    expect(change({ age: "51", hair: "not stated", ass: "" }, [old])).toEqual({
      ...none,
      change: [{ line: 1, text: line({ age: "51", hair: "grey crop", known: { hair: true } }) }],
    });
  });

  it("goes to the person an edit names, never over someone else or the owner's own text", () => {
    const short = JSON.stringify({ name: "Ruth", gender: female, hair: "grey" });
    expect(change({ age: "51" }, ["an owner's note", short])).toEqual({
      ...none,
      change: [{ line: 2, text: line({ age: "51", hair: "grey" }) }],
    });
    expect(change({ age: "51" }, [other])).toEqual({ ...none, add: [line({ age: "51" })] });
  });

  it("adds up edits for one person, dropped and written anew included", () => {
    const text = line({ age: "51" });
    const add = [text, line({ hair: "grey crop" })];
    const both = line({ age: "51", hair: "grey crop" });
    expect(settledCastEdits({ ...none, add }, [], heard).add).toEqual([both]);
    const anew = { change: [], drop: [1], add: [text] };
    expect(settledCastEdits(anew, [line({ hair: "grey crop" })], [])).toEqual({
      ...none,
      change: [{ line: 1, text: both }],
    });
  });

  it("leaves a line its change would grow past the bound", () => {
    const long = "x".repeat(400);
    const old = line({ breasts: long, genitals: long, ass: long });
    expect(old.length).toBeLessThan(MEMORY_LIMITS.castLine);
    expect(change({ hair: "y".repeat(240), eyes: "z".repeat(240) }, [old])).toEqual(none);
  });
});

it("remembered people join a chat behind the card's, with the persona named and what is known", () => {
  const known = { hair: true, relationship: "{{user}}'s lover" };
  const lines = [line({ hair: "grey crop", skin: "not stated", known }), other, "unfinished"];
  let n = 0;
  const remembered = memoryCastEntries(lines, () => `memory-${n++}`);
  const card = {
    id: "card",
    role: "principal" as const,
    aka: [],
    anchor: { ...emptyCastAnchor("Ilse", female), hair: "copper" },
  };
  const register = withSheet(
    { entries: fillCastEntries(remembered, "Theo") },
    withSheet({ entries: [card] }, { entries: [] }),
    { fillOnly: true },
  );
  expect(register.entries).toHaveLength(2);
  expect(register.entries[0]).toMatchObject({ id: "card", anchor: { hair: "copper", age: "31" } });
  expect(register.entries[1]).toMatchObject({
    role: "minor",
    anchor: { hair: "grey crop", skin: "" },
    recalled: { hair: "grey crop", relationship: "Theo's lover" },
  });
});
