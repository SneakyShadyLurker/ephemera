import { describe, expect, it } from "vitest";
import { applyCastChanges, bindSheetIds, withSheet } from "./apply.ts";
import { CAST_LIMITS } from "./limits.ts";
import {
  type CastChanges,
  type CastEntry,
  type CastRegister,
  type CastSheetEntry,
  castChangesSchema,
  emptyCastAnchor,
  emptyCastState,
} from "./register.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Ids from 100 up, counting the calls. */
function ids() {
  let next = 100;
  const newId = () => uuid(next++);
  return { newId, calls: () => next - 100 };
}

const entry = (n: number, name: string, overrides: Partial<CastEntry> = {}): CastEntry => ({
  id: uuid(n),
  role: "principal",
  anchor: emptyCastAnchor(name, "female"),
  aka: [],
  state: emptyCastState(true),
  ...overrides,
});

const register = (...entries: CastEntry[]): CastRegister => ({ entries });
const changes = (value: unknown): CastChanges => castChangesSchema.parse(value);

const apply = (
  base: CastRegister,
  value: unknown,
  {
    player = null,
    ...options
  }: Partial<Omit<Parameters<typeof applyCastChanges>[2], "newId">> = {},
) => {
  const counter = ids();
  const result = applyCastChanges(base, changes(value), {
    player,
    newId: counter.newId,
    ...options,
  });
  return { result, calls: counter.calls() };
};

/** `base` with its present entries marked as seen at `count`: what a batch leaves of the ones it does not change. */
const seenAt = (
  base: CastRegister,
  count: number,
  removed: readonly string[] = [],
): CastRegister => ({
  entries: base.entries.map((item) =>
    item.state.present && !removed.includes(item.id) ? { ...item, seen: count } : item,
  ),
});

const names = (value: CastRegister) => value.entries.map((at) => at.anchor.name);

describe("resolving a change to an entry", () => {
  it("matches exactly on the name or an earlier name, ignoring case and marks", () => {
    const base = register(entry(1, "Mara Battin"), entry(2, "Ilse Brandt", { aka: ["Ilse"] }));
    const { result, calls } = apply(base, {
      cast: { "mara battin": { state: { mood: "calm" } }, ÍLSE: { state: { mood: "wry" } } },
    });
    expect(calls).toBe(0);
    expect(result.entries.map((at) => at.state.mood)).toEqual(["calm", "wry"]);
    expect(names(result)).toEqual(["Mara Battin", "Ilse Brandt"]);
  });

  it("keeps the id and position on `was`, takes the new name and remembers the old", () => {
    const base = register(entry(1, "Ilse", { state: { ...emptyCastState(true), mood: "shy" } }));
    const { result, calls } = apply(base, {
      cast: { "Ilse Brandt": { was: "Ilse", anchor: { age: "24" } } },
    });
    expect(calls).toBe(0);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      id: uuid(1),
      aka: ["Ilse"],
      anchor: { name: "Ilse Brandt", age: "24" },
      state: { mood: "shy", present: true },
    });
  });

  it("drops the oldest earlier name past the limit", () => {
    const aka = ["A", "B", "C", "D"];
    const { result } = apply(register(entry(1, "E", { aka })), {
      cast: { "E Full": { was: "E" } },
    });
    expect(result.entries[0]?.aka).toEqual(["B", "C", "D", "E"]);
  });

  it("falls back to the single entry whose first name matches a one-word name", () => {
    const { result, calls } = apply(register(entry(1, "Mara Battin")), {
      cast: { Mara: { state: { mood: "bright" } } },
    });
    expect(calls).toBe(0);
    expect(result.entries[0]?.state.mood).toBe("bright");
  });

  it("takes a fuller name for the single one-word entry it extends, keeping the old one", () => {
    const { result, calls } = apply(register(entry(1, "Maren")), {
      cast: { "Maren Holt": { state: { mood: "wary" } } },
    });
    expect(calls).toBe(0);
    expect(result.entries[0]).toMatchObject({
      id: uuid(1),
      anchor: { name: "Maren Holt" },
      aka: ["Maren"],
      state: { mood: "wary" },
    });
  });

  it("follows `was` before a first-name guess, in the register and in what it knew before", () => {
    const answer = { cast: { "Maren Holt": { was: "Maren Voss", state: { mood: "sharp" } } } };
    const both = register(entry(1, "Maren"), entry(2, "Maren Voss"));
    const { result } = apply(both, answer);
    expect(result.entries.map((at) => [at.id, at.anchor.name, at.state.mood])).toEqual([
      [uuid(1), "Maren", ""],
      [uuid(2), "Maren Holt", "sharp"],
    ]);
    // The one `was` names is removed: she stays as she was, and the guess takes no one.
    const removed = apply(both, answer, { removed: new Set([uuid(2)]) });
    expect(removed.calls).toBe(0);
    expect(removed.result).toEqual(seenAt(both, 1, [uuid(2)]));
    // As for what the chat knew before: `was` finds Voss, not the guess Maren.
    const earlier = apply(register(), answer, { previous: both });
    expect(earlier.result.entries.map((at) => [at.id, at.anchor.name])).toEqual([
      [uuid(2), "Maren Holt"],
    ]);
  });

  it("creates a new entry when the first name is ambiguous", () => {
    const { result, calls } = apply(register(entry(1, "Mara Battin"), entry(2, "Mara Voss")), {
      cast: { Mara: {} },
    });
    expect(calls).toBe(1);
    expect(names(result)).toEqual(["Mara Battin", "Mara Voss", "Mara"]);
  });

  it("resolves historical full names and explicit renames before a current first-name guess", () => {
    const base = register(entry(1, "Maren"));
    const previous = register(entry(1, "Maren"), entry(2, "Maren Voss"));
    for (const cast of [
      { "Maren Voss": { state: { mood: "calm" } } },
      { "Maren Holt": { was: "Maren Voss", state: { mood: "calm" } } },
    ]) {
      for (const removed of [new Set<string>(), new Set([uuid(2)])]) {
        const { result, calls } = apply(base, { cast }, { previous, removed });
        expect(calls).toBe(0);
        expect(result.entries[0]).toMatchObject({
          id: uuid(1),
          anchor: { name: "Maren" },
          state: { mood: "" },
        });
        expect(result.entries[1]).toMatchObject({
          id: uuid(2),
          state: { mood: removed.size ? "" : "calm" },
        });
      }
    }
  });

  it("keeps a live first name or alias despite namesakes on other branches", () => {
    for (const aka of [[], ["Maren"]]) {
      const holt = entry(1, "Maren Holt", { aka });
      for (const other of ["Maren Voss", "Maren"]) {
        for (const removed of [new Set<string>(), new Set([uuid(2)])]) {
          const { result, calls } = apply(
            register(holt),
            { cast: { Maren: { state: { mood: "calm" } } } },
            { previous: register(entry(2, other), holt), removed },
          );
          expect(calls).toBe(0);
          expect(result.entries).toMatchObject([{ id: uuid(1), state: { mood: "calm" } }]);
        }
      }
    }
  });

  it("does not resolve a shared first name through a partial identity index", () => {
    for (const aka of [[], ["Maren"]]) {
      const holt = entry(1, "Maren Holt", { aka });
      const base = register(holt, entry(2, "Maren Voss"));
      for (const previous of [register(), register(holt)]) {
        const answer = { cast: { Maren: { state: { mood: "calm" } } } };
        const { result } = apply(base, answer, { previous });
        expect(result.entries.slice(0, 2).map((person) => person.state.mood)).toEqual(["", ""]);
      }
    }
  });
});

describe("the player", () => {
  const cast = { cast: { "Mara Voss": {}, Mara: {}, "Mara Battin": {} } };

  it("keeps a fuller name beside a one-word persona and drops the persona's name", () => {
    expect(names(apply(register(), cast, { player: "Mara" }).result)).toEqual([
      "Mara Voss",
      "Mara Battin",
    ]);
  });

  it("drops a full persona name and its first name, and keeps another Mara", () => {
    expect(names(apply(register(), cast, { player: "Mara Voss" }).result)).toEqual(["Mara Battin"]);
  });

  it("drops nothing without a player", () => {
    expect(names(apply(register(), { cast: { Mara: {} } }).result)).toEqual(["Mara"]);
  });
});

describe("anchors and state", () => {
  it("never overwrites a set anchor field and fills empty ones", () => {
    const anchor = { ...emptyCastAnchor("Mara Battin", "female"), age: "18", hair: "brown bob" };
    const { result } = apply(register(entry(1, "Mara Battin", { anchor })), {
      cast: {
        "Mara Battin": { gender: "male", anchor: { age: "30", hair: "", eyes: "green" } },
      },
    });
    expect(result.entries[0]?.anchor).toMatchObject({
      gender: "female",
      age: "18",
      hair: "brown bob",
      eyes: "green",
    });
  });

  it("gives a new entry the whole anchor, `other` and `minor` by default, one id each", () => {
    const { result, calls } = apply(register(), {
      cast: {
        "Jonas Reyes": { anchor: { age: "34" }, state: { activity: "polishing a glass" } },
        "Ana Pires": { role: "principal", gender: "female", state: { present: false } },
      },
    });
    expect(calls).toBe(2);
    expect(result.entries[0]).toEqual({
      id: uuid(100),
      role: "minor",
      anchor: { ...emptyCastAnchor("Jonas Reyes", "other"), age: "34" },
      aka: [],
      seen: 1,
      state: { ...emptyCastState(true), activity: "polishing a glass" },
    });
    expect(result.entries[1]).toMatchObject({
      id: uuid(101),
      role: "principal",
      anchor: { gender: "female" },
      state: { present: false },
    });
  });

  it("marks `absent` names away, makes a named entry present, ignores unknown names", () => {
    const base = register(
      entry(1, "Mara Battin"),
      entry(2, "Ana Pires", { state: emptyCastState(false) }),
    );
    const { result, calls } = apply(base, {
      cast: { "Ana Pires": { state: { outfit: "coat" } } },
      absent: ["Mara Battin", "Nobody"],
    });
    expect(calls).toBe(0);
    expect(result.entries.map((at) => at.state.present)).toEqual([false, true]);
    expect(result.entries[1]?.state.outfit).toBe("coat");
  });

  it("refuses new entries past the cap when no one may be retired, and still updates known ones", () => {
    const full = register(
      ...Array.from({ length: CAST_LIMITS.entries }, (_, n) => entry(n + 1, `Person ${n}`)),
    );
    const { result } = apply(full, {
      cast: { "Someone New": {}, "Person 0": { state: { mood: "tired" } } },
    });
    expect(result.entries).toHaveLength(CAST_LIMITS.entries);
    expect(names(result)).not.toContain("Someone New");
    expect(result.entries[0]?.state.mood).toBe("tired");
  });
});

describe("a full register", () => {
  const minor = (n: number, name: string, seen?: number, more: Partial<CastEntry> = {}) =>
    entry(n, name, {
      role: "minor",
      state: emptyCastState(false),
      ...(seen === undefined ? {} : { seen }),
      ...more,
    });
  /** A full register: two present principals, then away minors seen at the counts given (undefined for never). */
  const crowd = (seen: (number | undefined)[], more: Record<number, Partial<CastEntry>> = {}) =>
    register(
      entry(1, "Mara Battin", { seen: 50 }),
      entry(2, "Ilse Brandt", { seen: 50 }),
      ...Array.from({ length: CAST_LIMITS.entries - 2 }, (_, at) =>
        minor(at + 3, `Guest ${at}`, at < seen.length ? seen[at] : 40, more[at]),
      ),
    );
  const newcomer = { cast: { "Tilda Marek": { state: { position: "at the bar" } } } };
  const gone = (before: CastRegister, after: CastRegister) =>
    names(before).filter((name) => !names(after).includes(name));

  it("retires the away minor last in the scene longest ago for a newcomer", () => {
    const base = crowd([7, 3, 9]);
    const { result } = apply(base, newcomer);
    expect(result.entries).toHaveLength(CAST_LIMITS.entries);
    expect(gone(base, result)).toEqual(["Guest 1"]);
    expect(result.entries.at(-1)).toMatchObject({ anchor: { name: "Tilda Marek" }, seen: 51 });
  });

  it("takes someone never in a scene first, and the earlier entry of two alike", () => {
    expect(
      gone(crowd([7, undefined, 3]), apply(crowd([7, undefined, 3]), newcomer).result),
    ).toEqual(["Guest 1"]);
    expect(gone(crowd([5, 5, 5]), apply(crowd([5, 5, 5]), newcomer).result)).toEqual(["Guest 0"]);
  });

  it("never retires a principal, someone present, a sheet entry or one the owner corrected", () => {
    const spared = {
      0: { role: "principal" as const },
      1: { state: emptyCastState(true) },
    };
    // Guests 0 to 4 are the oldest; each is spared for another reason, so Guest 5 goes.
    const base = crowd([1, 1, 1, 1, 1, 2], spared);
    const sheet: CastSheetEntry[] = [
      {
        id: uuid(5),
        role: "principal",
        anchor: emptyCastAnchor("Someone Else", "female"),
        aka: [],
      },
      { id: uuid(999), role: "principal", anchor: emptyCastAnchor("Guest 3", "female"), aka: [] },
    ];
    const { result } = apply(base, newcomer, {
      sheet,
      corrected: { [uuid(7)]: { anchor: {} } },
    });
    expect(gone(base, result)).toEqual(["Guest 5"]);
  });

  it("retires an entry the owner removed before any away minor, whatever else it is", () => {
    // Guest 0 was away longest; Guest 5 is removed, and a present principal the batch names.
    const base = crowd([1, 2, 3], { 5: { role: "principal", state: emptyCastState(true) } });
    const { result } = apply(base, newcomer, {
      removed: new Set([uuid(8)]),
      corrected: { [uuid(8)]: { anchor: {} } },
      shown: ["Guest 5 was still spoken of."],
    });
    expect(result.entries).toHaveLength(CAST_LIMITS.entries);
    expect(gone(base, result)).toEqual(["Guest 5"]);
    expect(names(result).at(-1)).toBe("Tilda Marek");
  });

  it("retires the removed first and then the away minors, one for each newcomer", () => {
    const base = crowd([4, 1, 3]);
    const { result } = apply(
      base,
      { cast: { "Tilda Marek": {}, "Bruno Castell": {}, "Edda Lindholm": {} } },
      { removed: new Set([uuid(9), uuid(12)]) },
    );
    expect(result.entries).toHaveLength(CAST_LIMITS.entries);
    // Both removed ones in register order, then the minor away longest.
    expect(gone(base, result)).toEqual(["Guest 1", "Guest 6", "Guest 9"]);
    expect(names(result).slice(-3)).toEqual(["Tilda Marek", "Bruno Castell", "Edda Lindholm"]);
  });

  it("finds a retired removed entry by the name the owner gave it, and by every earlier one", () => {
    const base = crowd([1, 2, 3]);
    const removed = new Set([uuid(8)]);
    const first = apply(base, newcomer, { removed }).result;
    // As recorded: her own name, and as many earlier ones as an entry holds.
    const aka = ["Mara One", "Mara Two", "Mara Three", "Mara Four"];
    expect(aka).toHaveLength(CAST_LIMITS.aka);
    const previous = register(entry(8, "Guest 5", { aka }));
    const corrected = { [uuid(8)]: { anchor: { name: "Odette Marsh" } } };
    for (const name of ["Odette Marsh", "Guest 5", ...aka]) {
      const { result, calls } = apply(
        first,
        { cast: { [name]: { gender: "female", state: { position: "in the doorway" } } } },
        { removed, previous, corrected },
      );
      expect({ name, calls, names: names(result) }).toEqual({
        name,
        calls: 0,
        names: names(first),
      });
    }
    // Someone else by a name no one had is new, as ever.
    expect(
      apply(first, { cast: { "Odette Vane": {} } }, { removed, previous, corrected }).calls,
    ).toBe(1);
  });

  it("leaves a removed entry in a register that has room", () => {
    const base = register(entry(1, "Mara Battin"), entry(2, "Ilse Brandt"));
    const { result } = apply(base, newcomer, { removed: new Set([uuid(2)]) });
    expect(names(result)).toEqual(["Mara Battin", "Ilse Brandt", "Tilda Marek"]);
  });

  it("keeps a retired removed entry removed: its name resolves through what the chat knew", () => {
    const base = crowd([1, 2, 3]);
    const removed = new Set([uuid(8)]);
    const first = apply(base, newcomer, { removed }).result;
    expect(gone(base, first)).toEqual(["Guest 5"]);
    const known = base.entries.find((item) => item.id === uuid(8));
    if (known === undefined) throw new Error("Expected the removed entry");
    // The keeper, never shown her, writes her as someone new: no id is minted and no one leaves.
    const { result, calls } = apply(
      first,
      { cast: { "Guest 5": { gender: "female", state: { position: "in the doorway" } } } },
      { removed, previous: register(known) },
    );
    expect(calls).toBe(0);
    expect(names(result)).toEqual(names(first));
  });

  it("spares whoever the batch changes or names", () => {
    const base = crowd([1, 2, 3]);
    const { result } = apply(
      base,
      {
        cast: {
          ...newcomer.cast,
          "Guest 0": { continuity: { goals: { value: "wants to leave", evidence: "I want out" } } },
        },
      },
      { shown: ['"I want out," Guest 0 wrote. Guest 1 had said the same.'] },
    );
    expect(gone(base, result)).toEqual(["Guest 2"]);
  });

  it("spares someone the batch marks away, by whatever name the turns use", () => {
    // Only Guest 4 could go, and she leaves the scene in this very batch: the newcomer is refused.
    const everyone = Object.fromEntries(
      Array.from({ length: CAST_LIMITS.entries - 2 }, (_, at) => [
        at,
        at === 4 ? { state: emptyCastState(true) } : { role: "principal" as const },
      ]),
    );
    const base = crowd([], everyone);
    const { result } = apply(base, { ...newcomer, absent: ["Guest 4"] }, { shown: ["She left."] });
    expect(gone(base, result)).toEqual([]);
    expect(names(result)).not.toContain("Tilda Marek");
    expect(result.entries.find((item) => item.anchor.name === "Guest 4")?.state.present).toBe(
      false,
    );
  });

  it("refuses the newcomers no one can be retired for, newest first", () => {
    const everyone = Object.fromEntries(
      Array.from({ length: CAST_LIMITS.entries - 2 }, (_, at) => [
        at,
        at === 4 ? {} : { role: "principal" as const },
      ]),
    );
    const base = crowd([], everyone);
    const { result } = apply(base, {
      cast: { "Tilda Marek": {}, "Bruno Castell": {}, "Edda Lindholm": {} },
    });
    expect(result.entries).toHaveLength(CAST_LIMITS.entries);
    expect(gone(base, result)).toEqual(["Guest 4"]);
    expect(names(result).slice(-1)).toEqual(["Tilda Marek"]);
  });

  it("gives a retired entry who returns their id and anchor back, retiring the next", () => {
    const base = crowd([1, 2, 3]);
    const first = apply(base, newcomer).result;
    expect(gone(base, first)).toEqual(["Guest 0"]);
    const known = base.entries[2];
    if (known === undefined) throw new Error("Expected the retired entry");
    const previous = register({ ...known, anchor: { ...known.anchor, hair: "red bob" } });
    const { result, calls } = apply(
      first,
      { cast: { "Guest 0": { state: { position: "in the doorway" } } } },
      { previous },
    );
    expect(calls).toBe(0);
    expect(gone(first, result)).toEqual(["Guest 1"]);
    expect(result.entries.at(-1)).toMatchObject({
      id: known.id,
      anchor: { name: "Guest 0", hair: "red bob" },
      state: { present: true, position: "in the doorway" },
    });
  });
});

describe("when an entry was last in the scene", () => {
  it("marks everyone present after a batch one past the register's highest count", () => {
    const base = register(
      entry(1, "Mara Battin", { seen: 4 }),
      entry(2, "Ilse Brandt", { state: emptyCastState(false), seen: 6 }),
      entry(3, "Jonas Reyes", { state: emptyCastState(false) }),
    );
    const { result } = apply(base, { cast: { "Jonas Reyes": { state: { mood: "wry" } } } });
    expect(result.entries.map((item) => item.seen)).toEqual([7, 6, 7]);
    const left = apply(result, { cast: {}, absent: ["Mara Battin"] }).result;
    expect(left.entries.map((item) => item.seen)).toEqual([7, 6, 8]);
  });
});

describe("who a change makes present", () => {
  const away = () => entry(1, "Mara Battin", { state: emptyCastState(false) });
  const here = () => entry(2, "Ana Pires");
  const quote = "Mara Battin and Ana Pires";
  const applied = (value: unknown) => {
    const counter = ids();
    return applyCastChanges(register(away(), here()), changes(value), {
      player: null,
      newId: counter.newId,
      shown: [quote],
    });
  };

  it.each([
    ["discovered", { discovered: { hair: { value: "red hair", basis: "seen", evidence: quote } } }],
    ["continuity", { continuity: { goals: { value: "wants rest", evidence: quote } } }],
    ["developments", { developments: { hair: { value: "red hair", evidence: quote } } }],
    ["anchor", { anchor: { hair: "red hair" } }],
    ["introduce", { introduce: { evidence: quote } }],
  ])("keeps presence for a change with only %s", (_, change) => {
    const result = applied({ cast: { "Mara Battin": change, "Ana Pires": change } });
    expect(result.entries.map((at) => at.state.present)).toEqual([false, true]);
  });

  it("starts a new entry without a state away", () => {
    const result = applied({ cast: { "Jonas Reyes": { introduce: { evidence: quote } } } });
    expect(result.entries[2]?.anchor.name).toBe("Jonas Reyes");
    expect(result.entries[2]?.state.present).toBe(false);
  });

  it("makes an entry present when its change sets a state field", () => {
    const result = applied({ cast: { "Mara Battin": { state: { activity: "x" } } } });
    expect(result.entries[0]?.state).toMatchObject({ present: true, activity: "x" });
  });

  it("keeps an entry away when its change says so, state or not", () => {
    const result = applied({
      cast: { "Mara Battin": { state: { present: false, activity: "x" } } },
    });
    expect(result.entries[0]?.state).toMatchObject({ present: false, activity: "x" });
  });

  it("clears a state field sent as an empty text without making the entry present", () => {
    const base = register(
      entry(1, "Mara Battin", { state: { ...emptyCastState(false), intoxication: "tipsy" } }),
      entry(2, "Ana Pires", { state: { ...emptyCastState(true), arousal: "flushed" } }),
    );
    const { result } = apply(base, {
      cast: {
        "Mara Battin": { state: { intoxication: "" } },
        "Ana Pires": { state: { arousal: "" } },
      },
    });
    expect(result.entries[0]?.state).toEqual(emptyCastState(false));
    expect(result.entries[1]?.state).toEqual(emptyCastState(true));
  });
});

describe("a reply read again", () => {
  const previous = register(
    entry(1, "Ilse Brandt"),
    entry(2, "Noor", { state: { ...emptyCastState(true), outfit: "coat" } }),
    entry(3, "Wren"),
  );

  it("keeps the ids its earlier reading gave, lends no state, and a removed one stays removed", () => {
    const { result, calls } = apply(
      register(entry(1, "Ilse Brandt")),
      { cast: { Noor: { state: { mood: "calm" } }, Wren: { state: { mood: "loud" } }, Kai: {} } },
      { previous, removed: new Set([uuid(3)]) },
    );
    expect(calls).toBe(1);
    expect(result.entries.map((at) => at.id)).toEqual([uuid(1), uuid(2), uuid(3), uuid(100)]);
    // Who she is comes from what the chat knew; her state only from the turns read.
    expect(result.entries[1]?.state).toEqual({ ...emptyCastState(true), mood: "calm" });
    expect(result.entries[2]).toMatchObject({ id: uuid(3), anchor: previous.entries[2]?.anchor });
  });

  it("finds an earlier identity by `was` or a fuller name too, and renames it as the register would", () => {
    const { result, calls } = apply(
      register(),
      {
        cast: {
          "Noor Haddad": { state: { mood: "calm" } },
          "Ilse Brandt Moreau": { was: "Ilse Brandt" },
        },
      },
      { previous },
    );
    expect(calls).toBe(0);
    expect(result.entries.map((at) => [at.id, at.anchor.name, at.aka])).toEqual([
      [uuid(2), "Noor Haddad", ["Noor"]],
      [uuid(1), "Ilse Brandt Moreau", ["Ilse Brandt"]],
    ]);
    expect(result.entries[0]?.state).toMatchObject({ outfit: "", mood: "calm" });
  });

  it("gives the id found through what it knew the keeper's name, keeping every earlier one", () => {
    // Known as Maren (once Ilse); the base still has her as Ilse.
    const known = register(entry(1, "Maren", { aka: ["Ilse"] }));
    const { result, calls } = apply(
      register(entry(1, "Ilse")),
      { cast: { Maren: {} } },
      {
        previous: known,
      },
    );
    expect(calls).toBe(0);
    expect(result.entries.map((at) => [at.id, at.anchor.name, at.aka])).toEqual([
      [uuid(1), "Maren", ["Ilse"]],
    ]);
    // A first name only takes the fuller name she has.
    const fuller = apply(
      register(entry(1, "M.")),
      { cast: { Maren: {} } },
      {
        previous: register(entry(1, "Maren Holt", { aka: ["M."] })),
      },
    );
    expect(fuller.result.entries.map((at) => [at.id, at.anchor.name, at.aka])).toEqual([
      [uuid(1), "Maren Holt", ["M."]],
    ]);
  });
});

describe("removed entries", () => {
  it("resolves a re-mention to the removed entry by name and `aka`, adding nothing", () => {
    const base = register(entry(1, "Ilse Brandt", { aka: ["Ilse"] }));
    const { result, calls } = apply(
      base,
      { cast: { Ilse: { state: { mood: "back" } }, "Ilse Brandt": {} }, absent: ["Ilse"] },
      { removed: new Set([uuid(1)]) },
    );
    expect(calls).toBe(0);
    expect(result).toEqual(base);
    expect(result.entries[0]).not.toHaveProperty("seen");
  });
});

describe("the cast sheet", () => {
  const sheetEntry = (n: number, name: string, fields: Partial<CastEntry["anchor"]> = {}) =>
    ({
      id: uuid(n),
      role: "principal",
      anchor: { ...emptyCastAnchor(name, "female"), ...fields },
      aka: [],
    }) satisfies CastSheetEntry;

  it("seeds an empty register with every entry away, in sheet order", () => {
    const sheet = { entries: [sheetEntry(1, "Mara Battin"), sheetEntry(2, "Ana Pires")] };
    const seeded = withSheet(sheet, register());
    expect(seeded.entries.map((at) => [at.id, at.state])).toEqual([
      [uuid(1), emptyCastState(false)],
      [uuid(2), emptyCastState(false)],
    ]);
  });

  it("introduces whom the player has met and brings along what they know, once or twice", () => {
    const known = { hair: "chestnut bob" };
    const sheet = {
      entries: [
        { ...sheetEntry(1, "Ilse Brandt", { hair: "chestnut bob" }), known, met: true },
        { ...sheetEntry(2, "Mara Voss", { hair: "black" }), known: { hair: "black" } },
      ],
    };
    for (const base of [register(), register(entry(7, "Ilse"), entry(8, "Mara Voss"))]) {
      const once = withSheet(sheet, base);
      expect(once.entries.map((at) => [at.introduced, at.met, at.known])).toEqual([
        [true, true, known],
        [undefined, undefined, { hair: "black" }],
      ]);
      expect(withSheet(sheet, once)).toEqual(once);
    }
  });

  it("takes back what an earlier sheet let the player know, and a notebook changes none of it", () => {
    const person = sheetEntry(1, "Ilse Brandt", { age: "340", hair: "white" });
    const first = { ...person, known: { age: "340", hair: "white" }, met: true };
    const base = withSheet({ entries: [first] }, register());
    const again = { entries: [{ ...person, known: { hair: "white" } }] };
    const [read] = withSheet(again, base).entries;
    expect(read?.known).toEqual({ hair: "white" });
    expect(read).not.toHaveProperty("met");
    const { known: _known, ...withheld } = first;
    expect(withSheet({ entries: [withheld] }, base).entries[0]).not.toHaveProperty("known");
    expect(withSheet({ entries: [person] }, base, { fillOnly: true }).entries[0]).toMatchObject({
      met: true,
      known: { age: "340", hair: "white" },
    });
  });

  it("overlays by id, else by name, adds unmatched entries away, and is idempotent", () => {
    const base = register(
      entry(1, "Mara B.", { anchor: { ...emptyCastAnchor("Mara B.", "other"), age: "19" } }),
      entry(7, "Ana Pires", { anchor: { ...emptyCastAnchor("Ana Pires", "female"), eyes: "" } }),
    );
    const sheet = {
      entries: [
        sheetEntry(1, "Mara Battin", { age: "18", hair: "" }),
        sheetEntry(2, "ana pires", { eyes: "grey" }),
        sheetEntry(3, "Lena Holt"),
      ],
    };
    const once = withSheet(sheet, base);
    expect(once.entries.map((at) => [at.id, at.anchor.name, at.state.present])).toEqual([
      [uuid(1), "Mara B.", true],
      [uuid(7), "Ana Pires", true],
      [uuid(3), "Lena Holt", false],
    ]);
    expect(once.entries[0]?.anchor).toMatchObject({ gender: "female", age: "18", hair: "" });
    expect(once.entries[1]?.anchor.eyes).toBe("grey");
    expect(withSheet(sheet, once)).toEqual(once);
  });

  it("resolves a sheet name as the keeper's: a fuller name finds the single one-word entry", () => {
    const base = register(entry(1, "Maren"));
    const overlaid = withSheet({ entries: [sheetEntry(2, "Maren Holt", { hair: "ash" })] }, base);
    expect(overlaid.entries).toHaveLength(1);
    expect(overlaid.entries[0]).toMatchObject({
      id: uuid(1),
      anchor: { name: "Maren", hair: "ash" },
    });
    // As for the keeper, an ambiguous first name matches nobody.
    const twice = register(entry(1, "Maren Holt"), entry(3, "Maren Voss"));
    expect(withSheet({ entries: [sheetEntry(2, "Maren")] }, twice).entries).toHaveLength(3);
  });

  it("gives a first-name match to no sheet entry when two claim it, and lets an exact one win", () => {
    const base = register(
      entry(1, "Maren", { anchor: { ...emptyCastAnchor("Maren", "female"), hair: "red" } }),
    );
    const two = {
      entries: [
        sheetEntry(2, "Maren Holt", { hair: "ash" }),
        sheetEntry(3, "Maren Voss", { hair: "black" }),
      ],
    };
    const overlaid = withSheet(two, base);
    expect(overlaid.entries.map((at) => [at.id, at.anchor.name, at.anchor.hair])).toEqual([
      [uuid(1), "Maren", "red"],
      [uuid(2), "Maren Holt", "ash"],
      [uuid(3), "Maren Voss", "black"],
    ]);
    expect(withSheet(two, overlaid)).toEqual(overlaid);
    const exact = {
      entries: [
        sheetEntry(2, "Maren Holt", { hair: "ash" }),
        sheetEntry(3, "maren", { hair: "black" }),
      ],
    };
    expect(withSheet(exact, base).entries.map((at) => [at.id, at.anchor.hair])).toEqual([
      [uuid(1), "black"],
      [uuid(2), "ash"],
    ]);
  });

  it("counts the sheet's own new people: a first name that fits one of them overwrites no one", () => {
    const holt = entry(1, "Maren Holt", {
      anchor: { ...emptyCastAnchor("Maren Holt", "female"), hair: "red" },
    });
    const sheet = {
      entries: [
        sheetEntry(2, "Maren Voss", { hair: "black" }),
        sheetEntry(3, "Maren", { hair: "ash" }),
      ],
    };
    const overlaid = withSheet(sheet, register(holt));
    expect(overlaid.entries.map((at) => [at.id, at.anchor.name, at.anchor.hair])).toEqual([
      [uuid(1), "Maren Holt", "red"],
      [uuid(2), "Maren Voss", "black"],
      [uuid(3), "Maren", "ash"],
    ]);
  });

  const red = (n: number, name: string, aka: string[] = []) =>
    entry(n, name, { aka, anchor: { ...emptyCastAnchor(name, "female"), hair: "red" } });
  it.each([
    ["two fuller names over one first name", [red(1, "Maren")], ["Maren Holt", "Maren Voss"]],
    ["a first name beside a fuller one", [red(1, "Maren Holt")], ["Maren Voss", "Maren"]],
    ["an exact match beside a first-name claim", [red(1, "Maren")], ["Maren Holt", "maren"]],
    ["an earlier name", [red(1, "Ilse Brandt", ["Ilse"])], ["Ilse", "Ana Pires"]],
    ["a single first-name match", [red(1, "Maren"), red(4, "Ana")], ["Maren Holt", "Lena"]],
    ["nobody in the register", [], ["Maren Holt", "Maren"]],
  ])("is idempotent: %s", (_label, entries, names) => {
    const sheet = { entries: names.map((name, at) => sheetEntry(at + 10, name, { eyes: "grey" })) };
    const once = withSheet(sheet, register(...entries));
    expect(withSheet(sheet, once)).toEqual(once);
  });

  it("adds no entry past the register's capacity", () => {
    const full = register(
      ...Array.from({ length: CAST_LIMITS.entries }, (_, n) => entry(n + 10, `Person ${n}`)),
    );
    const overlaid = withSheet({ entries: [sheetEntry(2, "Lena Holt")] }, full);
    expect(overlaid.entries).toHaveLength(CAST_LIMITS.entries);
  });

  it("reserves primary names before aliases in either sheet order", () => {
    const base = register(red(1, "Maren Holt", ["Maren"]));
    const items = [
      sheetEntry(2, "Maren Holt", { eyes: "blue" }),
      sheetEntry(3, "Maren", { eyes: "green" }),
    ];
    for (const entries of [items, [...items].reverse()]) {
      const merged = withSheet({ entries }, base);
      expect(merged.entries.map((person) => [person.id, person.anchor.eyes])).toEqual([
        [uuid(1), "blue"],
        [uuid(3), "green"],
      ]);
      expect(withSheet({ entries }, merged)).toEqual(merged);
    }
  });

  it("keeps a short alias distinct when an unmatched sheet namesake competes for it", () => {
    for (const aliasInChat of [true, false]) {
      const base = register(aliasInChat ? red(1, "Maren Holt", ["Maren"]) : red(1, "Maren"));
      const items = [
        aliasInChat
          ? sheetEntry(2, "Maren", { eyes: "green" })
          : { ...sheetEntry(2, "Maren Holt", { eyes: "green" }), aka: ["Maren"] },
        sheetEntry(3, "Maren Voss", { eyes: "blue" }),
      ];
      for (const entries of [items, [...items].reverse()]) {
        expect(bindSheetIds(entries, base.entries)).toEqual(entries);
        const once = withSheet({ entries }, base);
        expect(once.entries).toEqual([
          ...base.entries,
          ...entries.map((person) => ({ ...person, state: emptyCastState(false) })),
        ]);
        expect(withSheet({ entries }, once)).toEqual(once);
      }
    }
  });
});

describe("the sheet's gender", () => {
  const sheetOf = (gender: CastEntry["anchor"]["gender"]) => ({
    entries: [
      {
        id: uuid(1),
        role: "principal" as const,
        anchor: emptyCastAnchor("Mara Battin", gender),
        aka: [],
      },
    ],
  });
  const known = (gender: CastEntry["anchor"]["gender"]) =>
    register(entry(1, "Mara Battin", { anchor: emptyCastAnchor("Mara Battin", gender) }));
  const genderOf = (value: CastRegister) => value.entries[0]?.anchor.gender;

  it("never takes back one the chat knows when the card did not say", () => {
    expect(genderOf(withSheet(sheetOf("other"), known("female")))).toBe("female");
    expect(genderOf(withSheet(sheetOf("other"), known("other")))).toBe("other");
  });

  it("wins where the card says which", () => {
    expect(genderOf(withSheet(sheetOf("male"), known("female")))).toBe("male");
    expect(genderOf(withSheet(sheetOf("female"), known("other")))).toBe("female");
  });

  it("lets the keeper say which once, and the overlay keep it", () => {
    const sheet = sheetOf("other");
    const { result } = apply(withSheet(sheet, register()), {
      cast: { "Mara Battin": { gender: "female" } },
    });
    expect(genderOf(withSheet(sheet, result))).toBe("female");
  });
});
