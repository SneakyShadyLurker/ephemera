import { describe, expect, it } from "vitest";
import { withKnownIdentities, withSheet } from "../cast/apply.ts";
import { discoveredCastAnchor, memoryCastContext } from "../cast/effective.ts";
import { CAST_LIMITS } from "../cast/limits.ts";
import { type CastEntry, emptyCastAnchor, emptyCastState } from "../cast/register.ts";
import { unnamedAnswer } from "./answer.ts";
import {
  clampMemoryCastLine,
  fillCastEntries,
  fitMemoryCast,
  memoryCastEntries,
  readMemoryCastLine,
  settledCastEdits,
} from "./cast.ts";
import { MEMORY_LIMITS } from "./limits.ts";
import {
  applyMemoryAnswer,
  clampMemoryAnswer,
  emptyNotebook,
  memoryAnswerSchema,
  memoryNotebookSchema,
  memoryStatePatchRequestSchema,
} from "./memory.ts";
import {
  memoryStoryText,
  notebookHasContent,
  openingMessage,
  rememberInstructions,
  rememberMessage,
} from "./prompt.ts";

const line = JSON.stringify({
  name: "Ilse Brandt",
  gender: "female",
  age: "31",
  hair: "black bob",
});
const edits = { change: [], drop: [], add: [] };
const answer = () =>
  memoryAnswerSchema.parse({
    title: "Harbour",
    summary: "They met.",
    cues: [],
    notebook: { situation: "", relationships: edits, facts: edits, threads: edits, cast: edits },
  });

describe("notebook cast", () => {
  it("limits the span's cast to relevant facts beyond the notebook", () => {
    const context = [
      {
        anchor: {
          name: "Ilse Brandt",
          gender: "female" as const,
          age: "31",
          hair: "black bob",
          eyes: "blue",
        },
      },
      { anchor: { name: "Mara", gender: "female" as const, hair: "braid" } },
    ];
    const select = (turn: string, limit = 500) =>
      fitMemoryCast(context, [line], [turn], "Rowan", limit, (value) => value.length);
    expect(select("Ilse nods.")).toEqual([
      { anchor: { name: "Ilse Brandt", gender: "female", eyes: "blue" } },
    ]);
    expect(select("She nods.")).toEqual([]);
    expect(select("Ilse nods.", 10)).toEqual([]);
    expect(context[0]?.anchor.hair).toBe("black bob");
  });
  it("accepts fixed partial anchors only and leaves invalid owner lines editable", () => {
    expect(readMemoryCastLine(line)).toMatchObject({ name: "Ilse Brandt", age: "31" });
    for (const extra of [
      { id: "id" },
      { state: {} },
      { present: true },
      { aka: [] },
      { outfit: "coat" },
    ]) {
      expect(
        readMemoryCastLine(JSON.stringify({ name: "Ilse", gender: "female", ...extra })),
      ).toBeNull();
    }
    expect(readMemoryCastLine('{"name":"Ilse"}')).toBeNull();
    expect(memoryNotebookSchema.parse({ ...emptyNotebook(), cast: ["unfinished {"] }).cast).toEqual(
      ["unfinished {"],
    );
    expect(
      memoryStatePatchRequestSchema.parse({
        notebook: { ...emptyNotebook(), cast: ["unfinished {"] },
        revision: 1,
      }).notebook?.cast,
    ).toEqual(["unfinished {"]);
  });

  it("validates model additions and changes without cutting JSON", () => {
    const withCast = (cast: unknown) => ({ ...answer(), notebook: { ...answer().notebook, cast } });
    for (const bad of [
      "",
      "unfinished {",
      JSON.stringify({ name: "Ilse", gender: "female", mood: "calm" }),
      line + " ".repeat(MEMORY_LIMITS.castLine),
    ]) {
      for (const cast of [
        { ...edits, add: [bad] },
        { ...edits, change: [{ line: 1, text: bad }] },
      ]) {
        expect(memoryAnswerSchema.parse(clampMemoryAnswer(withCast(cast))).notebook.cast).toEqual(
          edits,
        );
      }
    }
    const original = { ...emptyNotebook(), cast: ["unfinished {", line] };
    const changed = memoryAnswerSchema.parse(
      withCast({ change: [{ line: 2, text: line.replace("31", "32") }], drop: [], add: [line] }),
    );
    expect(applyMemoryAnswer(original, changed).notebook.cast).toEqual([
      "unfinished {",
      line.replace("31", "32"),
      line,
    ]);
    expect(
      memoryNotebookSchema.safeParse({ ...original, cast: Array(33).fill(line) }).success,
    ).toBe(false);
    expect(
      memoryNotebookSchema.safeParse({
        ...original,
        cast: ["x".repeat(MEMORY_LIMITS.castLine + 1)],
      }).success,
    ).toBe(false);
  });

  it("discards malformed optional cast edits individually while keeping other edits and owner lines", () => {
    const response = answer();
    const invalid = JSON.stringify({ name: "Wrong", gender: "female", mood: "calm" });
    const parsed = memoryAnswerSchema.parse(
      clampMemoryAnswer({
        ...response,
        summary: "A valid summary survives.",
        notebook: {
          ...response.notebook,
          facts: { ...edits, add: ["A valid fact"] },
          cast: {
            change: [
              { line: 1, text: "" },
              { line: 2, text: invalid },
              { line: 3, text: line },
            ],
            drop: [],
            add: [{ name: "Wrong", gender: "female" }, invalid, line],
          },
        },
      }),
    );
    expect(parsed.summary).toBe("A valid summary survives.");
    expect(parsed.notebook.cast).toEqual({
      change: [{ line: 3, text: line }],
      drop: [],
      add: [line],
    });
    const output = applyMemoryAnswer(
      { ...emptyNotebook(), cast: ["unfinished owner {", invalid, "old owner line"] },
      parsed,
    );
    expect(output.notebook.cast).toEqual(["unfinished owner {", invalid, line]);
    expect(output.notebook.facts).toEqual(["A valid fact"]);
  });

  it("numbers full notebook prompts and keeps narrator cast authoritative", () => {
    const notebook = { ...emptyNotebook(), cast: [line] };
    expect(notebookHasContent(notebook)).toBe(true);
    expect(
      rememberMessage({ canon: null, notebook, previous: [], transcript: "A span", room: 4000 }),
    ).toContain(`Cast (1 of 32):\n1. ${line}`);
    expect(openingMessage({ canon: null, notebook, episodes: [] })).toContain(line);
    expect(memoryStoryText(notebook, { recap: [] })).not.toContain(line);
    expect(rememberInstructions({ char: "Mara", user: "Ash" }, { words: 120 })).toContain(
      'a card subject only to carry "known"',
    );
  });

  it("substitutes persona references inside JSON strings without breaking their escaping", () => {
    const response = answer();
    response.notebook.cast.add = [
      JSON.stringify({ name: "Ilse", gender: "female", relationship: 'Met Ash "AJ" Reed' }),
    ];
    const unnamed = unnamedAnswer(
      response,
      ['Ash "AJ" Reed'],
      memoryAnswerSchema,
      clampMemoryAnswer,
    );
    expect(readMemoryCastLine(unnamed.notebook.cast.add[0] ?? "")?.relationship).toBe(
      "Met {{user}}",
    );
    const entries = memoryCastEntries(unnamed.notebook.cast.add, () => "chat-id");
    expect(fillCastEntries(entries, 'Rae "R" Fox')[0]?.anchor.relationship).toBe('Met Rae "R" Fox');
    expect(entries[0]?.anchor.relationship).toBe("Met {{user}}");
  });

  it("admits card anchors before remembered minor entries, idempotently and without scene state", () => {
    let n = 0;
    const memory = {
      entries: memoryCastEntries([line, line, "unfinished"], () => `memory-${n++}`),
    };
    expect(memory.entries).toHaveLength(1);
    const card = {
      entries: [
        {
          id: "card",
          role: "principal" as const,
          aka: [],
          anchor: { ...emptyCastAnchor("Ilse", "female"), hair: "copper" },
        },
      ],
    };
    const register = withSheet(memory, withSheet(card, { entries: [] }), { fillOnly: true });
    expect(register.entries).toHaveLength(1);
    expect(register.entries[0]).toMatchObject({
      id: "card",
      role: "principal",
      anchor: { hair: "copper", age: "31" },
      state: emptyCastState(false),
    });
    expect(withSheet(memory, register, { fillOnly: true })).toEqual(register);
    expect(withSheet(memory, { entries: [] }, { player: "Ilse Brandt" }).entries).toEqual([]);
    expect(withSheet(memory, { entries: [] }).entries[0]?.role).toBe("minor");
  });

  it("says nothing of what the player knows where the line does not: it holds the whole record", () => {
    const [entry] = memoryCastEntries([line], () => "memory");
    for (const key of ["known", "recalled", "met"]) expect(entry).not.toHaveProperty(key);
  });

  it("never evicts known entries at capacity, with deterministic seed admission", () => {
    const base = {
      entries: Array.from({ length: 39 }, (_, i) => ({
        id: `known-${i}`,
        role: "minor" as const,
        aka: [],
        anchor: emptyCastAnchor(`Known ${i}`, "female"),
        state: emptyCastState(true),
      })),
    };
    const memory = { entries: memoryCastEntries([line], () => "memory") };
    const card = {
      entries: [
        {
          id: "card",
          role: "principal" as const,
          aka: [],
          anchor: emptyCastAnchor("Mara", "female"),
        },
      ],
    };
    const seeded = withSheet(memory, withSheet(card, base), { fillOnly: true });
    expect(seeded.entries.map((entry) => entry.id)).toEqual([
      ...base.entries.map((entry) => entry.id),
      "card",
    ]);
    expect(withSheet(memory, seeded, { fillOnly: true })).toEqual(seeded);
    expect(withKnownIdentities(seeded, withSheet(memory, { entries: [] }))).toEqual(seeded);
  });
});

describe("what the player learned, from one chat to the next", () => {
  const seen = (value: string) => ({ value, basis: "seen", evidence: "a quote" }) as const;
  const ruth = (more: Partial<CastEntry> = {}): CastEntry => ({
    id: "00000000-0000-4000-8000-000000000001",
    role: "minor",
    aka: [],
    introduced: true,
    seen: 2,
    anchor: {
      ...emptyCastAnchor("Ruth Amsel", "female"),
      age: "51",
      height: "176cm",
      hair: "grey crop",
      breasts: "80C, soft",
    },
    discovered: { hair: seen("grey crop"), height: seen("tall") },
    state: emptyCastState(true),
    ...more,
  });
  const person = (more: Record<string, unknown>) =>
    JSON.stringify({ name: "Ruth Amsel", gender: "female", ...more });
  const known = (text: string | undefined) => readMemoryCastLine(text ?? "")?.known;
  const heard = memoryCastContext({ entries: [ruth()] });

  it("tells the archivist what was learned, a value as recorded by true, and nothing of the unmet", () => {
    expect(heard[0]?.known).toEqual({ hair: true, height: "tall" });
    const { introduced: _introduced, ...unmet } = ruth();
    expect(memoryCastContext({ entries: [unmet] })[0]).not.toHaveProperty("known");
    // An owner's correction is what they know, and a card says its own part by itself.
    const [card] = memoryCastContext(
      { entries: [ruth({ known: { hair: "grey crop" }, met: true })] },
      { ofCard: new Set([ruth().id]), correction: () => ({ age: "52" }) },
    );
    expect(card).toMatchObject({ card: true, known: { height: "tall", age: "52" } });
    expect(card?.known).not.toHaveProperty("hair");
  });

  it("sends someone the player learned of even where the span never names them, and only the news", () => {
    const others = { anchor: { name: "Tomas Weir", gender: "male" as const, hair: "white" } };
    const sent = (lines: string[], shown = "She laughs.") =>
      fitMemoryCast([...heard, others], lines, [shown], "Rowan", 4000, (text) => text.length);
    expect(sent([])).toEqual([
      {
        anchor: { name: "Ruth Amsel", gender: "female", hair: "grey crop" },
        known: { hair: true, height: "tall" },
      },
    ]);
    const full = { age: "51", height: "176cm", hair: "grey crop", breasts: "80C, soft" };
    expect(sent([person({ ...full, known: { hair: true } })])).toEqual([
      {
        anchor: { name: "Ruth Amsel", gender: "female" },
        known: { height: "tall" },
      },
    ]);
    expect(
      sent([person({ ...full, known: { hair: true, height: "tall" } })], "Ruth nods."),
    ).toEqual([]);
  });

  it("never takes canon for something the player found out", () => {
    const add = (more: Record<string, unknown>) =>
      settledCastEdits({ ...edits, add: [person(more)] }, [], heard).add[0];
    const details = { age: "51", height: "176cm", hair: "grey crop" };
    expect(known(add({ ...details, known: { hair: true, height: "tall" } }))).toEqual({
      hair: true,
      height: "tall",
    });
    // "176cm" is the record's, not the player's, by either way of claiming it; the age and the
    // body were never learned at all.
    for (const height of [true, "176cm", "tall, 176cm"]) {
      const claimed = { height, age: true, breasts: "80C, soft" };
      expect(known(add({ ...details, breasts: "80C, soft", known: claimed }))).toBeUndefined();
    }
  });

  it("keeps the details and the knowledge a rewritten line leaves out, and removes one said empty", () => {
    const old = person({
      hair: "grey crop",
      breasts: "80C, soft",
      ass: "flat",
      known: { hair: true, ass: true },
    });
    const change = (more: Record<string, unknown>) =>
      settledCastEdits({ ...edits, change: [{ line: 1, text: person(more) }] }, [old], heard)
        .change[0]?.text ?? "";
    expect(readMemoryCastLine(change({ breasts: "80C, soft, a new scar", ass: "" }))).toEqual({
      name: "Ruth Amsel",
      gender: "female",
      hair: "grey crop",
      breasts: "80C, soft, a new scar",
      known: { hair: true, ass: "flat" },
    });
    // The record changed where the player did not see it: they know what they knew.
    const quiet = settledCastEdits(
      { ...edits, change: [{ line: 1, text: person({ hair: "dyed black" }) }] },
      [old],
      [],
    );
    expect(known(quiet.change[0]?.text)?.hair).toBe("grey crop");
  });

  it("takes a claim only in the very words, a not and an about included", () => {
    const only = (known: Record<string, string>) => [
      { anchor: { name: "Ruth Amsel", gender: "female" as const, relationship: "married" }, known },
    ];
    const claim = (said: string, heardAs: string) =>
      known(
        settledCastEdits(
          { ...edits, add: [person({ relationship: "married", known: { relationship: said } })] },
          [],
          only({ relationship: heardAs }),
        ).add[0],
      );
    expect(claim("married", "not married")).toBeUndefined();
    expect(claim("180cm", "~180cm")).toBeUndefined();
    expect(claim("not married", "not married")).toEqual({ relationship: "not married" });
    // `true` for a detail the answer did not write again is the old line's, not today's.
    const dyed = [
      {
        anchor: {
          ...heard[0]?.anchor,
          name: "Ruth Amsel",
          gender: "female" as const,
          hair: "dyed black",
        },
        known: { hair: true as const },
      },
    ];
    const old = person({ hair: "a wig nobody knows of" });
    const [change] = settledCastEdits(
      { ...edits, change: [{ line: 1, text: person({ known: { hair: true } }) }] },
      [old],
      dyed,
    ).change;
    expect(known(change?.text)).toBeUndefined();
  });

  it("takes no new fact for known because both sides say the player knows the detail", () => {
    const context = [
      {
        anchor: { name: "Ruth Amsel", gender: "female" as const, relationship: "not married" },
        known: { relationship: true as const },
      },
    ];
    const claim = (relationship: string) =>
      known(
        settledCastEdits(
          { ...edits, add: [person({ relationship, known: { relationship: true } })] },
          [],
          context,
        ).add[0],
      );
    expect(claim("married")).toBeUndefined();
    expect(claim("Not married")).toEqual({ relationship: true });
  });

  it("removes a detail only where the answer empties it, never for calling it unknown", () => {
    const old = person({ hair: "grey crop", ass: "a scar", known: { ass: true } });
    const [change] = settledCastEdits(
      { ...edits, change: [{ line: 1, text: person({ hair: "", ass: "not stated" }) }] },
      [old],
      [],
    ).change;
    expect(readMemoryCastLine(change?.text ?? "")).toEqual({
      name: "Ruth Amsel",
      gender: "female",
      ass: "a scar",
      known: { ass: true },
    });
  });

  it("keeps a person's details when they get their full name, and never writes over someone else", () => {
    const ruthOnly = JSON.stringify({
      name: "Ruth",
      gender: "female",
      breasts: "soft",
      known: { breasts: true },
    });
    const renamed = settledCastEdits(
      { ...edits, change: [{ line: 1, text: person({ age: "51" }) }] },
      [ruthOnly],
      [],
    );
    expect(renamed.change).toEqual([
      { line: 1, text: person({ age: "51", breasts: "soft", known: { breasts: true } }) },
    ]);
    // The number is off: the edit goes to the person it names, and the owner's text stays.
    const astray = settledCastEdits(
      { ...edits, change: [{ line: 1, text: person({ age: "51" }) }] },
      ["a note of the owner's", ruthOnly],
      [],
    );
    expect(astray.change.map(({ line }) => line)).toEqual([2]);
    expect(astray.add).toEqual([]);
    const stranger = settledCastEdits(
      { ...edits, change: [{ line: 1, text: line }] },
      [ruthOnly],
      [],
    );
    expect(stranger).toEqual({ change: [], drop: [], add: [line] });
  });

  it("adds up several edits for one person, a dropped and rewritten one included", () => {
    const twice = settledCastEdits(
      { ...edits, add: [person({ hair: "grey crop" }), person({ known: { height: "tall" } })] },
      [],
      heard,
    );
    expect(twice.add).toEqual([person({ hair: "grey crop", known: { height: "tall" } })]);
    const anew = settledCastEdits(
      { change: [], drop: [1], add: [person({ age: "51" })] },
      [person({ hair: "grey crop", known: { hair: true } })],
      [],
    );
    expect(anew).toEqual({
      change: [{ line: 1, text: person({ age: "51", hair: "grey crop", known: { hair: true } }) }],
      drop: [],
      add: [],
    });
  });

  it("tells the archivist where this chat found the card right and the notebook does not", () => {
    const card = ruth({ known: { hair: "grey crop" }, met: true });
    const context = (recalled?: Record<string, string>) =>
      memoryCastContext(
        { entries: [card] },
        { ofCard: new Set([card.id]), recalled: () => recalled },
      )[0]?.known;
    expect(context()).not.toHaveProperty("hair");
    expect(context({ hair: "dyed black" })).toMatchObject({ hair: "grey crop" });
  });

  it("leaves the old line where a change cannot stand, and folds a second line into the first", () => {
    const long = "x".repeat(CAST_LIMITS.longField);
    const old = person({ breasts: long, genitals: long, ass: long });
    const grown = { line: 1, text: person({ outfit: "coat" }) };
    const past = { line: 1, text: person({ hair: "y".repeat(240), known: {} }) };
    expect(settledCastEdits({ ...edits, change: [grown] }, [old], []).change).toEqual([]);
    expect(settledCastEdits({ ...edits, change: [past] }, [old], []).change).toEqual([]);
    // Dropped and written anew past the bound, she is still there as she was.
    const notebook = { ...emptyNotebook(), cast: [line, old] };
    const anew = { change: [], drop: [2], add: [past.text] };
    const settled = settledCastEdits(anew, notebook.cast, []);
    const written = { ...answer(), notebook: { ...answer().notebook, cast: settled } };
    expect(applyMemoryAnswer(notebook, written).notebook.cast).toEqual([line, old]);
    const twice = settledCastEdits(
      { ...edits, add: [person({ age: "51" })] },
      [line, person({})],
      [],
    );
    expect(twice.add).toEqual([]);
    expect(twice.change).toEqual([{ line: 2, text: person({ age: "51" }) }]);
  });

  it("reads a loose word on knowledge without losing the person", () => {
    const loose = clampMemoryCastLine(person({ hair: "grey", known: ["hair", "nonsense"] }));
    expect(readMemoryCastLine(String(loose))?.known).toEqual({ hair: true });
    expect(clampMemoryCastLine(person({ hair: "grey", known: "all" }))).toBe(
      person({ hair: "grey" }),
    );
    expect(clampMemoryCastLine("Ruth, grey")).toBe("Ruth, grey");
  });

  it("shows it in the next chat's record, over the card's word and under the chat's own", () => {
    const lines = [
      person({
        hair: "grey crop",
        skin: "not stated",
        known: { hair: true, relationship: "{{user}}'s lover", skin: true },
      }),
    ];
    const memory = {
      entries: fillCastEntries(
        memoryCastEntries(lines, () => "memory"),
        "Theo",
      ),
    };
    const [entry] = withSheet(memory, { entries: [] }, { fillOnly: true }).entries;
    if (entry === undefined) throw new Error("Not admitted");
    expect(entry.anchor.skin).toBe("");
    // Remembered, but the story has not brought her in yet.
    expect(entry).not.toHaveProperty("introduced");
    expect(entry.recalled).toEqual({ hair: "grey crop", relationship: "Theo's lover" });
    const stranger = { ...entry, known: { hair: "grey", eyes: "blue" }, seen: 1 };
    expect(discoveredCastAnchor(stranger)).toMatchObject({
      hair: "grey crop",
      eyes: "blue",
      relationship: "Theo's lover",
    });
    const dyed = { ...stranger, discovered: { hair: seen("dyed red") } };
    expect(discoveredCastAnchor(dyed).hair).toBe("dyed red");
  });
});
