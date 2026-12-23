import { describe, expect, it } from "vitest";
import { applyCastChanges, withKnownIdentities, withSheet } from "./apply.ts";
import {
  castIdentity,
  discoveredCastAnchor,
  discoveredCastEntry,
  effectiveCastAnchor,
  groundedCastChanges,
  memoryCastContext,
  memoryCastContextSchema,
  namedInTurns,
} from "./effective.ts";
import { keeperInstructions, keeperMessage, sheetInstructions } from "./prompt.ts";
import {
  type CastEntry,
  type CastRegister,
  castChangesSchema,
  castEntrySchema,
  castSheetEntrySchema,
  clampCastChanges,
  emptyCastAnchor,
  emptyCastState,
} from "./register.ts";
import { castAnchorsText, castPeopleNotes, castStateText } from "./text.ts";

it("does not introduce a second person through an alias owned by another person or player", () => {
  const names = [
    { anchor: { name: "Ilse Brandt" }, aka: ["Mara Holt", "Rowan Gray"] },
    { anchor: { name: "Mara Holt" } },
  ];
  expect(namedInTurns(names, ["Rowan Gray greets Mara Holt."], "Rowan Gray")).toEqual(new Set([1]));
});

const person = (): CastEntry => ({
  id: "00000000-0000-4000-8000-000000000001",
  role: "principal",
  aka: ["Mara"],
  anchor: {
    ...emptyCastAnchor("Mara Holt", "female"),
    age: "30",
    hair: "long black hair",
    relationship: "single",
  },
  state: emptyCastState(true),
});
const quote = "Mara cut her hair short, married Ilse and turned 31.";
const changes = castChangesSchema.parse({
  cast: {
    "Mara Holt": {
      anchor: { hair: "keeper rewrite refused", skin: "freckled skin" },
      developments: {
        hair: { value: "short black hair", evidence: "cut her hair short" },
        relationship: { value: "married to Ilse", evidence: "married Ilse" },
        age: { value: "31", evidence: "turned 31" },
        experience: { value: "experienced", evidence: "an unseen encounter" },
      },
      continuity: {
        voice: { value: "calls Ilse captain", evidence: "Captain, come home." },
        goals: { value: "return home with Ilse", evidence: "come home" },
        knowledge: [{ value: "knows the hidden password", evidence: "unshown secret" }],
      },
    },
  },
  absent: [],
});
const apply = (entry: CastEntry, shown: readonly string[] = []) =>
  applyCastChanges({ entries: [entry] }, changes, {
    player: null,
    newId: () => "unused",
    shown,
  });

function firstEntry(register: CastRegister): CastEntry {
  const entry = register.entries[0];
  if (entry === undefined) throw new Error("Expected an entry");
  return entry;
}

describe("durable developments and compact continuity", () => {
  it("keeps baseline bytes stable and gives all current readers grounded effective facts", () => {
    const initial = person();
    const baseline = { entries: [initial] };
    // Empty baseline filling is separate from developments; hold it fixed for the byte check.
    initial.anchor.skin = "freckled skin";
    const next = apply(initial, [quote, "Captain, come home."]);
    const entry = firstEntry(next);
    expect(castAnchorsText(next)).toBe(castAnchorsText(baseline));
    expect(entry.anchor.hair).toBe("long black hair");
    expect(effectiveCastAnchor(entry)).toMatchObject({
      age: "31",
      hair: "short black hair",
      relationship: "married to Ilse",
      experience: "",
    });
    expect(entry.continuity).toEqual({
      voice: "calls Ilse captain",
      goals: "return home with Ilse",
    });
    expect(castStateText(next)).toContain("current durable overrides: ");
    expect(castStateText(next)).toContain(
      "voice: calls Ilse captain; goals: return home with Ilse",
    );
    expect(castStateText(next)).not.toContain("long black hair");
    expect(castStateText(next)).not.toContain("knowledge:");
    expect(castPeopleNotes(next)).toContain("31 years old");
    expect(castPeopleNotes(next)).not.toContain("long black hair");
    const message = keeperMessage({
      canon: null,
      names: { char: "Mara", user: "Rowan" },
      register: next,
      turns: [],
      mode: "update",
      full: false,
    });
    expect(message).toContain('"hair":"short black hair"');
    expect(message).not.toContain("long black hair");
  });

  it("does not admit extensions without exact batch evidence, including empty and cross-turn quotes", () => {
    expect(
      castChangesSchema.safeParse({
        cast: { Mara: { developments: { hair: { value: "short hair", evidence: " " } } } },
      }).success,
    ).toBe(false);
    expect(apply(person()).entries[0]?.developments).toBeUndefined();
    expect(apply(person(), ["cut her", "hair short"]).entries[0]?.developments).toBeUndefined();
    const accepted = firstEntry(apply(person(), [quote]));
    expect(accepted.anchor.skin).toBe("freckled skin");
    expect(accepted.developments?.experience).toBeUndefined();
    expect(accepted.continuity).toBeUndefined();
  });

  it("fills an empty baseline only through the original anchor path", () => {
    const initial = person();
    initial.anchor.hair = "";
    const result = applyCastChanges(
      { entries: [initial] },
      castChangesSchema.parse({
        cast: {
          Mara: {
            anchor: { age: "99", skin: "freckled skin" },
            developments: { hair: { value: "short black hair", evidence: "cut her hair short" } },
          },
        },
      }),
      { player: null, newId: () => "unused", shown: [quote] },
    );
    expect(firstEntry(result).anchor).toMatchObject({ age: "30", skin: "freckled skin", hair: "" });
    expect(firstEntry(result).developments).toBeUndefined();
  });

  it("locks corrected fields, including explicit empty corrections, against both keeper paths", () => {
    const entry = person();
    entry.developments = { hair: "short black hair" };
    const result = firstEntry(
      applyCastChanges({ entries: [entry] }, changes, {
        player: null,
        newId: () => "unused",
        shown: [quote],
        corrected: { [entry.id]: { anchor: { hair: "", skin: "" } } },
      }),
    );
    expect(result.developments?.hair).toBe("short black hair");
    expect(result.anchor.skin).toBe("");
    expect(effectiveCastAnchor(result, { hair: "" }).hair).toBe("");
  });

  it("preserves developments and continuity across card and notebook overlays", () => {
    const entry = firstEntry(apply(person(), [quote, "Captain, come home."]));
    const sheet = { entries: [{ ...castIdentity(entry), anchor: person().anchor }] };
    const overlaid = withSheet(sheet, { entries: [entry] });
    const filled = withSheet(sheet, overlaid, { fillOnly: true });
    expect(effectiveCastAnchor(firstEntry(filled)).hair).toBe("short black hair");
    expect(filled.entries[0]?.continuity).toEqual(entry.continuity);
  });

  it("recovers identity and baseline without future developments or continuity", () => {
    const future = apply(person(), [quote, "Captain, come home."]);
    const recovered = firstEntry(withKnownIdentities({ entries: [] }, future));
    expect(recovered.id).toBe(person().id);
    expect(recovered.anchor.hair).toBe("long black hair");
    expect(recovered.developments).toBeUndefined();
    expect(recovered.continuity).toBeUndefined();
    const replayed = firstEntry(
      applyCastChanges(
        { entries: [] },
        castChangesSchema.parse({ cast: { Mara: { state: { mood: "calm" } } } }),
        {
          player: null,
          newId: () => "unused",
          previous: future,
        },
      ),
    );
    expect(replayed.id).toBe(person().id);
    expect(replayed.developments).toBeUndefined();
    expect(replayed.continuity).toBeUndefined();
  });

  it("clamps developments and continuity and keeps stored sheet shapes unchanged", () => {
    expect(castChangesSchema.parse(clampCastChanges(changes))).toEqual(changes);
    const extended = { ...person(), developments: { age: "31" }, continuity: { voice: "terse" } };
    expect(castEntrySchema.safeParse(extended).success).toBe(true);
    const { state: _state, ...sheet } = extended;
    expect(castSheetEntrySchema.safeParse(sheet).success).toBe(false);
    expect(
      castEntrySchema.safeParse({ ...extended, developments: { name: "Other" } }).success,
    ).toBe(false);
    expect(
      castEntrySchema.safeParse({ ...extended, continuity: { voice: "x".repeat(241) } }).success,
    ).toBe(false);
    const clamped = castChangesSchema.parse(
      clampCastChanges({
        cast: {
          Mara: {
            continuity: {
              voice: { value: "x".repeat(400), evidence: "y".repeat(400), unknown: true },
            },
          },
        },
      }),
    );
    expect(clamped.cast.Mara?.continuity?.voice?.value.length).toBeLessThanOrEqual(240);
    expect(clamped.cast.Mara?.continuity?.voice?.evidence.length).toBeLessThanOrEqual(240);
  });

  it("shapes archivist input to effective anchors and continuity only", () => {
    const register = apply(person(), [quote, "Captain, come home."]);
    const context = memoryCastContext(register);
    expect(memoryCastContextSchema.parse(context)).toEqual(context);
    expect(context[0]?.anchor.hair).toBe("short black hair");
    expect(Object.keys(context[0] ?? {})).toEqual(["anchor", "continuity"]);
    expect(JSON.stringify(context)).not.toContain(person().id);
    for (const extra of [{ id: person().id }, { aka: ["Mara"] }, { state: emptyCastState(true) }]) {
      expect(memoryCastContextSchema.safeParse([{ ...context[0], ...extra }]).success).toBe(false);
    }
  });

  it("asks for grounded developments and removes independent gap filling", () => {
    expect(keeperInstructions()).toContain('"developments"');
    expect(keeperInstructions()).toContain("exact short quote");
    expect(keeperInstructions()).toContain("Leave every field they do not settle empty or omitted");
    expect(sheetInstructions()).toContain(
      "Leave every anchor field the card does not settle empty or omitted",
    );
    expect(sheetInstructions()).not.toContain("fill a gap consistently");
  });
});

describe("evidence quotes", () => {
  const turns = [
    "Mara sets the lantern down on the wet quay and looks out at the grey water, her copper hair loose.",
    "Ilse laughs, and the gulls scatter from the harbour wall behind her.",
  ];
  const grounds = (evidence: string, shown: readonly string[] = turns) =>
    groundedCastChanges(
      castChangesSchema.parse({ cast: { Mara: { introduce: { evidence } } }, absent: [] }),
      shown,
    ).cast.Mara?.introduce !== undefined;

  it("takes a near-exact quote of six words or more: one word in ten missing, added or different", () => {
    // Exact, then one word dropped, one swapped, one added, and punctuation that differs.
    expect(grounds("sets the lantern down on the wet quay")).toBe(true);
    expect(grounds("sets the lantern down on the quay")).toBe(true);
    expect(grounds("sets the lantern down on the cold quay")).toBe(true);
    expect(grounds("sets the old lantern down on the wet quay")).toBe(true);
    expect(grounds("the wet quay, and looks out at the grey water; her copper hair loose")).toBe(
      true,
    );
    // Two words off are one too many below twenty words; from twenty, two are allowed.
    expect(grounds("sets the lamp down on the cold quay")).toBe(false);
    expect(grounds("sets the lamp down on the cold quay and looks out at the grey water")).toBe(
      false,
    );
    const long = "down on the cold quay and looks out at the grey water, her copper hair loose";
    expect(grounds(`Mara sets the lamp ${long}`)).toBe(true);
    expect(grounds(`Mara puts the lamp ${long}`)).toBe(false);
  });

  it("keeps a shorter quote exact", () => {
    expect(grounds("her copper hair loose")).toBe(true);
    expect(grounds("her red hair loose")).toBe(false);
    expect(grounds("the lantern on the quay")).toBe(false);
  });

  it("refuses a paraphrase", () => {
    expect(grounds("she puts her lamp on the damp dock and gazes at the sea")).toBe(false);
    expect(grounds("Mara has loose copper-coloured hair and watches the grey harbour")).toBe(false);
  });

  it("takes an elided quote whose parts stand in one turn in that order", () => {
    expect(grounds("Mara sets the lantern down ... her copper hair loose")).toBe(true);
    expect(grounds("sets the lantern down… looks out […] copper hair")).toBe(true);
    // An elision at the quote's edge says nothing, bracketed or not.
    expect(grounds("Mara sets the lantern down [...]")).toBe(true);
    expect(grounds("[…] copper hair loose")).toBe(true);
    expect(grounds("[...] red hair loose")).toBe(false);
    expect(grounds("her copper hair loose ... Mara sets the lantern down")).toBe(false);
    expect(grounds("Mara sets the lantern down ... her red hair loose")).toBe(false);
  });

  it("never grounds a quote stitched from two turns", () => {
    expect(grounds("her copper hair loose. Ilse laughs, and the gulls scatter")).toBe(false);
    expect(grounds("her copper hair loose ... Ilse laughs")).toBe(false);
    expect(grounds("looks out at the grey water and the gulls scatter from the harbour wall")).toBe(
      false,
    );
    // The same words in one turn are a quote.
    expect(grounds("her copper hair loose ... Ilse laughs", [turns.join(" ")])).toBe(true);
  });
});

describe("knowledge as a list", () => {
  const turn =
    "Ilse whispers that the ledger is behind the loose brick and the guard changes at two.";
  const learn = (...items: [value: string, evidence: string][]) =>
    castChangesSchema.parse({
      cast: {
        "Mara Holt": {
          continuity: { knowledge: items.map(([value, evidence]) => ({ value, evidence })) },
        },
      },
    });
  const options = { player: null, newId: () => "unused", shown: [turn] };
  const knowledgeOf = (register: CastRegister) => firstEntry(register).continuity?.knowledge;

  it("adds each grounded item and keeps the earlier ones", () => {
    const first = applyCastChanges(
      { entries: [person()] },
      learn(["knows the ledger is behind the loose brick", "the ledger is behind the loose brick"]),
      options,
    );
    const second = applyCastChanges(
      first,
      learn(
        ["knows the guard changes at two", "the guard changes at two"],
        ["believes the cellar is empty", "never shown"],
      ),
      options,
    );
    expect(knowledgeOf(second)).toEqual([
      "knows the ledger is behind the loose brick",
      "knows the guard changes at two",
    ]);
    const text = castStateText(second);
    expect(text).toContain(
      "Mara Holt continuity: knowledge: knows the ledger is behind the loose brick; knowledge: knows the guard changes at two",
    );
    const message = keeperMessage({
      canon: null,
      names: { char: "Mara", user: "Rowan" },
      register: second,
      turns: [],
      mode: "update",
      full: false,
    });
    expect(message).toContain(
      '"knowledge":["knows the ledger is behind the loose brick","knows the guard changes at two"]',
    );
    expect(memoryCastContextSchema.parse(memoryCastContext(second))[0]?.continuity).toEqual({
      knowledge: knowledgeOf(second),
    });
  });

  it("does not add an item twice, whatever its case, marks or spacing", () => {
    const known = person();
    known.continuity = { knowledge: ["Knows the café ledger is hidden"] };
    const next = applyCastChanges(
      { entries: [known] },
      learn(
        ["knows  the cafe ledger is HIDDEN", "the ledger"],
        ["knows the guard changes at two", "the guard changes at two"],
      ),
      options,
    );
    expect(knowledgeOf(next)).toEqual([
      "Knows the café ledger is hidden",
      "knows the guard changes at two",
    ]);
  });

  it("drops the oldest past eight items and records a correction as a new item", () => {
    const known = person();
    known.continuity = { knowledge: Array.from({ length: 8 }, (_, at) => `fact ${at + 1}`) };
    const next = applyCastChanges(
      { entries: [known] },
      learn(["no longer believes the ledger is in the cellar", "the ledger"]),
      options,
    );
    expect(knowledgeOf(next)).toEqual([
      ...Array.from({ length: 7 }, (_, at) => `fact ${at + 2}`),
      "no longer believes the ledger is in the cellar",
    ]);
    expect(
      castEntrySchema.safeParse({
        ...known,
        continuity: { knowledge: Array.from({ length: 9 }, (_, at) => `fact ${at}`) },
      }).success,
    ).toBe(false);
  });

  it("reads one item written alone as a list of one, cuts a long item and keeps four per change", () => {
    const item = (value: string) => ({ value, evidence: "the ledger" });
    const single = castChangesSchema.parse(
      clampCastChanges({ cast: { Mara: { continuity: { knowledge: item("x".repeat(300)) } } } }),
    );
    expect(single.cast.Mara?.continuity?.knowledge).toHaveLength(1);
    expect(single.cast.Mara?.continuity?.knowledge?.[0]?.value).toHaveLength(160);
    const many = castChangesSchema.parse(
      clampCastChanges({
        cast: {
          Mara: {
            continuity: {
              goals: item("find the ledger"),
              knowledge: [
                item("one"),
                "no evidence",
                { value: "no quote" },
                ...["two", "three", "four", "five"].map(item),
              ],
            },
          },
        },
      }),
    );
    expect(many.cast.Mara?.continuity?.goals?.value).toBe("find the ledger");
    expect(many.cast.Mara?.continuity?.knowledge?.map(({ value }) => value)).toEqual([
      "one",
      "two",
      "three",
      "four",
    ]);
    expect(
      castChangesSchema.safeParse({
        cast: {
          Mara: { continuity: { knowledge: ["one", "two", "three", "four", "five"].map(item) } },
        },
      }).success,
    ).toBe(false);
  });
});

describe("hidden state", () => {
  const turn =
    "While Rowan looks away, Mara tugs her sleeve down over the fresh cut on her forearm and smiles.";
  const conceal = castChangesSchema.parse({
    cast: {
      "Mara Holt": {
        state: { mood: "smiling, at ease" },
        hidden: {
          injuries: {
            value: "fresh cut on her forearm, covered by her sleeve",
            evidence: "tugs her sleeve down over the fresh cut on her forearm",
          },
          intoxication: { value: "drunk without showing it", evidence: "never written" },
        },
      },
    },
  });
  const options = { player: null, newId: () => "unused", shown: [turn] };
  const concealed = () => applyCastChanges({ entries: [person()] }, conceal, options);
  const then = (register: CastRegister, change: unknown, shown = [turn]) =>
    firstEntry(
      applyCastChanges(
        register,
        castChangesSchema.parse(clampCastChanges({ cast: { "Mara Holt": change } })),
        { ...options, shown },
      ),
    );

  it("keeps a grounded hidden fact apart from the state and drops an ungrounded one", () => {
    const entry = firstEntry(concealed());
    expect(entry.hidden).toEqual({ injuries: "fresh cut on her forearm, covered by her sleeve" });
    expect(entry.state.injuries).toBe("");
    expect(castEntrySchema.parse(entry)).toEqual(entry);
    expect(castEntrySchema.safeParse({ ...entry, hidden: { present: true } }).success).toBe(false);
    expect(castEntrySchema.safeParse({ ...entry, hidden: { injuries: "" } }).success).toBe(false);
  });

  it("tells the narrator and the keeper, on a line after the state line of someone present", () => {
    const register = concealed();
    expect(castStateText(register).split("\n")).toEqual([
      "[Cast now:",
      "Mara Holt; present; mood: smiling, at ease",
      "Mara Holt hidden from the player: injuries: fresh cut on her forearm, covered by her sleeve]",
    ]);
    const minor = { ...firstEntry(register), role: "minor" as const };
    expect(castStateText({ entries: [minor] }).split("\n")[2]).toMatch(/^Mara Holt hidden from/);
    expect(castStateText({ entries: [minor] }).split("\n")[3]).toMatch(/^Mara Holt details: /);
    const away = { ...firstEntry(register), state: emptyCastState(false) };
    expect(castStateText({ entries: [away] })).not.toContain("hidden");
    const message = keeperMessage({
      canon: null,
      names: { char: "Mara", user: "Rowan" },
      register,
      turns: [],
      mode: "update",
      full: false,
    });
    expect(message).toContain(
      '"hidden":{"injuries":"fresh cut on her forearm, covered by her sleeve"}',
    );
  });

  it("never reaches the panel, a scene picture, a memory call, identity recovery or a sheet", () => {
    const register = concealed();
    const entry = firstEntry(register);
    expect(discoveredCastEntry(entry).hidden).toBeUndefined();
    expect(castIdentity(entry).hidden).toBeUndefined();
    expect(firstEntry(withKnownIdentities({ entries: [] }, register)).hidden).toBeUndefined();
    expect(castPeopleNotes(register)).not.toContain("cut");
    expect(castAnchorsText(register)).not.toContain("cut");
    expect(JSON.stringify(memoryCastContext(register))).not.toContain("cut");
    expect(
      memoryCastContextSchema.safeParse([
        { ...memoryCastContext(register)[0], hidden: entry.hidden },
      ]).success,
    ).toBe(false);
    const { state: _state, ...sheet } = castIdentity(entry);
    expect(castSheetEntrySchema.safeParse(sheet).success).toBe(true);
    expect(castSheetEntrySchema.safeParse({ ...sheet, hidden: entry.hidden }).success).toBe(false);
  });

  it("ends when the keeper writes the field in the state or sends it empty", () => {
    const revealed = then(concealed(), { state: { injuries: "fresh cut on her left forearm" } });
    expect(revealed.hidden).toBeUndefined();
    expect(revealed.state.injuries).toBe("fresh cut on her left forearm");
    expect(then(concealed(), { hidden: { injuries: "" } }).hidden).toBeUndefined();
    expect(
      then(concealed(), { hidden: { injuries: { value: " ", evidence: "" } } }).hidden,
    ).toBeUndefined();
    // Another state field, or a hidden value without a quote, leaves it as it was.
    expect(then(concealed(), { state: { position: "by the window" } }).hidden).toEqual(
      firstEntry(concealed()).hidden,
    );
    expect(then(concealed(), { hidden: { injuries: "healed" } }).hidden).toEqual(
      firstEntry(concealed()).hidden,
    );
  });

  it("keeps a concealed mood or position when the shown one is written, and ends a concealed action", () => {
    const shown =
      "Mara laughs along, furious under it. Unseen, she works the latch loose behind her back.";
    const latch = {
      value: "working the latch loose behind her back",
      evidence: "she works the latch loose behind her back",
    };
    const surface = then(
      { entries: [person()] },
      {
        state: { mood: "laughing along", activity: "laughing with the others" },
        hidden: {
          mood: { value: "furious", evidence: "furious under it" },
          activity: latch,
          position: { value: "back against the door", evidence: "behind her back" },
        },
      },
      [shown],
    );
    // A hidden value of the same change stands beside the shown one, an action included.
    expect(surface.hidden).toEqual({
      mood: "furious",
      activity: latch.value,
      position: "back against the door",
    });
    // A surface and what it conceals coexist: a new shown value replaces neither.
    const later = then(
      { entries: [surface] },
      { state: { mood: "tired", position: "slumped in her chair" } },
    );
    expect(later.state).toMatchObject({ mood: "tired", position: "slumped in her chair" });
    expect(later.hidden).toEqual(surface.hidden);
    // Only the keeper's own word ends one, field by field.
    expect(then({ entries: [later] }, { hidden: { mood: "" } }).hidden).toEqual({
      activity: latch.value,
      position: "back against the door",
    });
    // An action is over in a moment: a new shown one ends it, unless the change sends it again.
    expect(then({ entries: [later] }, { state: { activity: "yawning" } }).hidden).toEqual({
      mood: "furious",
      position: "back against the door",
    });
    expect(
      then({ entries: [later] }, { state: { activity: "yawning" }, hidden: { activity: latch } }, [
        shown,
      ]).hidden,
    ).toEqual(surface.hidden);
  });

  it("ends a concealed fact when the shown field is written: clothes, an action, arousal, injuries, intoxication", () => {
    const facts = {
      outfit: "a wire taped under her blouse",
      disarray: "torn stocking under the skirt",
      activity: "palming the key",
      arousal: "aroused without showing it",
      injuries: "cracked rib",
      intoxication: "drunk without showing it",
    };
    const concealing = { entries: [{ ...person(), hidden: facts }] };
    for (const field of Object.keys(facts) as (keyof typeof facts)[]) {
      const { [field]: _ended, ...rest } = facts;
      expect(then(concealing, { state: { [field]: "plain to see" } }).hidden).toEqual(rest);
    }
  });

  it("ends a hidden position and activity when the entry leaves the scene, and keeps the rest for its return", () => {
    const held = {
      position: "back against the door",
      activity: "working the latch loose behind her back",
      mood: "furious",
      injuries: "cracked rib",
    };
    const rest = { mood: "furious", injuries: "cracked rib" };
    const holding = { entries: [{ ...person(), hidden: held }] };
    const absent = castChangesSchema.parse({ cast: {}, absent: ["Mara Holt"] });
    // Named in `absent`, or written as no longer present.
    const gone = firstEntry(applyCastChanges(holding, absent, options));
    expect(gone.state.present).toBe(false);
    expect(gone.hidden).toEqual(rest);
    expect(castEntrySchema.parse(gone)).toEqual(gone);
    expect(then(holding, { state: { present: false } }).hidden).toEqual(rest);
    // What the leaving change itself says of the scene ends with it.
    expect(
      then(holding, {
        state: { present: false },
        hidden: { position: { value: "out on the landing", evidence: "Mara tugs her sleeve" } },
      }).hidden,
    ).toEqual(rest);
    // Someone who held nothing else carries no hidden state at all.
    const { mood: _mood, injuries: _injuries, ...scene } = held;
    expect(
      then({ entries: [{ ...person(), hidden: scene }] }, { state: { present: false } }).hidden,
    ).toBeUndefined();
    // Away, the narrator reads none of it; back in the scene, the rest is there again.
    expect(castStateText({ entries: [gone] })).not.toContain("hidden");
    const back = then({ entries: [gone] }, { state: { position: "in the doorway" } });
    expect(back.state.present).toBe(true);
    expect(back.hidden).toEqual(rest);
    expect(castStateText({ entries: [back] })).toContain(
      "Mara Holt hidden from the player: mood: furious; injuries: cracked rib",
    );
    // Staying in the scene ends nothing, and an entry the owner removed stays as it was.
    expect(then(holding, { state: { outfit: "grey coat" } }).hidden).toEqual(held);
    expect(
      firstEntry(applyCastChanges(holding, absent, { ...options, removed: new Set([person().id]) }))
        .hidden,
    ).toEqual(held);
  });

  it("stands beside a state value of the same change", () => {
    const both = then(concealed(), {
      state: { injuries: "bruised cheek" },
      hidden: {
        injuries: { value: "cut on her forearm under the sleeve", evidence: "the fresh cut" },
      },
    });
    expect(both.state.injuries).toBe("bruised cheek");
    expect(both.hidden).toEqual({ injuries: "cut on her forearm under the sleeve" });
  });
});

describe("player discoveries", () => {
  const shown = ["Mara arrives in a long coat. She says, ‘I am 31.’"];
  const answer = castChangesSchema.parse({
    cast: {
      "Mara Holt": {
        anchor: { age: "31", intimate: "canonical hidden anatomy", personality: "guarded" },
        introduce: { evidence: "Mara arrives" },
        discovered: {
          age: { value: "early thirties", basis: "seen", evidence: "Mara arrives" },
          build: { value: "curvy beneath her coat", basis: "seen", evidence: "long coat" },
          personality: {
            value: "guarded",
            basis: "demonstrated",
            evidence: "This was never shown.",
          },
        },
      },
    },
  });

  it("keeps full canon separate from grounded public knowledge", () => {
    const result = firstEntry(
      applyCastChanges({ entries: [] }, answer, {
        player: null,
        newId: () => person().id,
        shown,
      }),
    );
    expect(result.introduced).toBe(true);
    expect(result.anchor).toMatchObject({ age: "31", intimate: "canonical hidden anatomy" });
    expect(result.discovered?.personality).toBeUndefined();
    expect(discoveredCastAnchor(result)).toMatchObject({
      age: "early thirties",
      build: "curvy beneath her coat",
      intimate: "",
      personality: "",
    });
    const publicEntry = discoveredCastEntry(result);
    expect(publicEntry.developments).toBeUndefined();
    expect(publicEntry.continuity).toBeUndefined();
  });

  it("shows what the player knew before: at once of someone met, else once a scene had them in it", () => {
    const known = { hair: "black, to the waist", personality: "charming" };
    const stranger = { ...person(), known };
    expect(discoveredCastAnchor(stranger)).toMatchObject({ hair: "", personality: "", age: "" });
    for (const entry of [
      { ...stranger, met: true },
      { ...stranger, seen: 1 },
    ])
      expect(discoveredCastAnchor(entry)).toMatchObject({ ...known, age: "" });
  });

  it("puts a discovery and the owner's correction before what the player knew", () => {
    const entry: CastEntry = {
      ...person(),
      met: true,
      known: { hair: "black", eyes: "brown", build: "slender" },
      discovered: { hair: { value: "a wig, red beneath", basis: "seen", evidence: "a wig" } },
    };
    expect(discoveredCastAnchor(entry, { eyes: "" })).toMatchObject({
      hair: "a wig, red beneath",
      eyes: "",
      build: "slender",
    });
  });

  it("retains and refines discoveries without reintroducing someone", () => {
    const initial = applyCastChanges({ entries: [] }, answer, {
      player: null,
      newId: () => person().id,
      shown,
    });
    const refined = castChangesSchema.parse({
      cast: {
        "Mara Holt": {
          discovered: {
            age: { value: "31", basis: "told", evidence: "I am 31" },
            intimate: { value: "canonical hidden anatomy", basis: "seen", evidence: "not shown" },
          },
        },
      },
    });
    const next = firstEntry(
      applyCastChanges(initial, refined, {
        player: null,
        newId: () => "unused",
        shown,
      }),
    );
    expect(next.introduced).toBe(true);
    expect(discoveredCastAnchor(next).age).toBe("31");
    expect(discoveredCastAnchor(next).intimate).toBe("");
    expect(discoveredCastAnchor(next).build).toBe("curvy beneath her coat");
  });

  it("drops an ungrounded introduction and all future knowledge on identity recovery", () => {
    const ungrounded = applyCastChanges({ entries: [] }, answer, {
      player: null,
      newId: () => person().id,
      shown: ["Another scene entirely."],
    });
    expect(ungrounded.entries[0]?.introduced).toBeUndefined();
    expect(ungrounded.entries[0]?.discovered).toBeUndefined();
    const introduced = applyCastChanges({ entries: [] }, answer, {
      player: null,
      newId: () => person().id,
      shown,
    });
    const recovered = firstEntry(withKnownIdentities({ entries: [] }, introduced));
    expect(recovered.introduced).toBeUndefined();
    expect(recovered.discovered).toBeUndefined();
  });
});

describe("a quote as evidence", () => {
  const shown = [
    "Mara arrives in a long coat.\nShe says, ‘I am 31…’ and  *laughs*.",
    'Lena (24): :rose["Stay a while."] She pours the wine — slowly.',
  ];
  const grounds = (evidence: string) =>
    groundedCastChanges(
      castChangesSchema.parse({ cast: { Mara: { introduce: { evidence } } } }),
      shown,
    ).cast.Mara?.introduce !== undefined;

  it.each([
    "Mara arrives in a long coat.",
    "mara arrives in a long coat",
    "'I am 31...'",
    "She says, 'I am 31...' and laughs.",
    "arrives in a long coat. She says",
    '"Stay a while."',
    '"...Stay a while..."',
    "She pours the wine - slowly.",
  ])("holds across markup, typography, case and spacing: %s", (evidence) => {
    expect(grounds(evidence)).toBe(true);
  });

  it.each([
    "Mara leaves in a coat.",
    "Mara leaves wearing a long coat.",
    "Stay a while. She drinks the tea",
    '"…"',
    "*",
  ])("is refused when no shown turn has its words: %s", (evidence) => {
    expect(grounds(evidence)).toBe(false);
  });

  it.each(["red", '"Red"', "long co", "rrives in a long coat", "wine - slow"])(
    "is refused when its words only sit inside longer ones: %s",
    (evidence) => {
      expect(grounds(evidence)).toBe(false);
    },
  );

  it("is never found across two turns", () => {
    expect(grounds("laughs. Lena (24)")).toBe(false);
  });

  it("holds with one word of six or more off, as a model copies", () => {
    expect(grounds("Mara leaves in a long coat.")).toBe(true);
    expect(grounds("Stay a while. She pours the tea")).toBe(true);
  });
});

describe("an introduction by name", () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const away = (n: number, name: string, overrides: Partial<CastEntry> = {}): CastEntry => ({
    id: uuid(n),
    role: "principal",
    aka: [],
    anchor: emptyCastAnchor(name, "female"),
    state: emptyCastState(false),
    ...overrides,
  });
  const nothing = castChangesSchema.parse({ cast: {} });
  const introduced = (
    entries: CastEntry[],
    shown: readonly string[],
    options: { player?: string | null; removed?: Set<string> } = {},
  ) =>
    applyCastChanges({ entries }, nothing, {
      player: options.player ?? null,
      newId: () => "unused",
      shown,
      ...(options.removed === undefined ? {} : { removed: options.removed }),
    })
      .entries.filter((entry) => entry.introduced === true)
      .map((entry) => entry.anchor.name);

  it("introduces everyone a shown turn names, whatever the keeper answered", () => {
    const entries = [away(1, "Mara Holt"), away(2, "Lena Voss"), away(3, "Ilse Brandt")];
    const shown = ['Lena (24): :rose["Mara, the door."] She waves you in.'];
    expect(introduced(entries, shown)).toEqual(["Mara Holt", "Lena Voss"]);
  });

  it("takes the whole name, an earlier name, or a first name only one entry has", () => {
    const sisters = [away(1, "Anna Meyer"), away(2, "Anna Schmidt", { aka: ["the Baroness"] })];
    expect(introduced(sisters, ["Anna waves."])).toEqual([]);
    expect(introduced(sisters, ["Anna Meyer waves."])).toEqual(["Anna Meyer"]);
    expect(introduced(sisters, ["You bow to the Baroness."])).toEqual(["Anna Schmidt"]);
  });

  it("does not introduce the holder of a short alias when a namesake appears", () => {
    const entries = [away(1, "Maren Holt", { aka: ["Maren"] }), away(2, "Maren Voss")];
    expect(introduced(entries, ["Maren Voss waves."])).toEqual(["Maren Voss"]);
    expect(introduced(entries, ["Maren waves."])).toEqual([]);
  });

  it("reads names as whole words, as written", () => {
    const entries = [away(1, "Rose Tyler"), away(2, "Ann")];
    expect(
      introduced(entries, ["She rose and crossed to Annabel's Rosewood desk. Ann-Marie is out."]),
    ).toEqual([]);
    expect(introduced(entries, ["Rose's coat hangs by the door. “Ann?” you call."])).toEqual([
      "Rose Tyler",
      "Ann",
    ]);
  });

  it("never takes a title or the player's own first name for someone's", () => {
    const entries = [away(1, "Mara Holt"), away(2, "Doctor Elena Voss")];
    expect(introduced(entries, ["Mara nods at the Doctor."], { player: "Mara Stone" })).toEqual([]);
    expect(introduced(entries, ["Doctor Elena Voss looks up."], { player: "Mara Stone" })).toEqual([
      "Doctor Elena Voss",
    ]);
  });

  it("takes no given name another entry or the player holds anywhere in theirs", () => {
    const titled = [away(1, "Mara Holt"), away(2, "Doctor Mara Voss")];
    expect(introduced(titled, ["“Mara, come in.”"])).toEqual([]);
    expect(
      introduced([away(1, "Mara Holt")], ["Mara nods."], { player: "Doctor Mara Stone" }),
    ).toEqual([]);
    expect(
      introduced([away(1, "Anna Meyer"), away(2, "Mary Anna Smith")], ["Anna waves."]),
    ).toEqual([]);
  });

  it("reads a compound name as one, whichever hyphen joins it", () => {
    const entries = [away(1, "Ann")];
    expect(introduced(entries, ["Ann\u2011Marie is out. Mary\u2010Ann too."])).toEqual([]);
    expect(introduced(entries, ["Ann—late again—waves."])).toEqual(["Ann"]);
  });

  it("takes a name that is an everyday word too wherever it is written as a name", () => {
    const entries = [away(1, "Dawn Archer"), away(2, "Lily Chen"), away(3, "Grace")];
    expect(
      introduced(entries, [
        "“Dawn, come sit beside me.” Lily smiles. Grace's coat is on the chair.",
      ]),
    ).toEqual(["Dawn Archer", "Lily Chen", "Grace"]);
    // Lower case is the word, not the name.
    expect(introduced(entries, ["At dawn she moved with grace past the lily pond."])).toEqual([]);
    // A capital alone reads as the name: the accepted cost is an early name, never a detail.
    expect(introduced(entries, ["Dawn breaks over the harbour."])).toEqual(["Dawn Archer"]);
  });

  it("leaves a removed entry and an unnamed one as they were, and keeps the rest untouched", () => {
    const entries = [away(1, "Mara Holt"), away(2, "Lena Voss")];
    const result = applyCastChanges({ entries }, nothing, {
      player: null,
      newId: () => "unused",
      shown: ["Mara and Lena look up."],
      removed: new Set([uuid(1)]),
    });
    expect(result.entries[0]).toBe(entries[0]);
    expect(result.entries[1]).toEqual({ ...entries[1], introduced: true });
    expect(introduced(entries, [])).toEqual([]);
  });

  it("introduces someone the keeper adds in the same answer", () => {
    const added = castChangesSchema.parse({
      cast: { "Ilse Brandt": { gender: "female", state: { activity: "pouring a drink" } } },
    });
    const result = applyCastChanges({ entries: [] }, added, {
      player: null,
      newId: () => uuid(9),
      shown: ["Ilse sets a glass on the bar."],
    });
    expect(result.entries[0]).toMatchObject({ introduced: true, state: { present: true } });
  });
});
