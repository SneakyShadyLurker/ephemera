import { describe, expect, it } from "vitest";
import { bindSheetIds, withKnownIdentities, withSheet } from "./apply.ts";
import { effectiveCastAnchor } from "./effective.ts";
import { CAST_LIMITS } from "./limits.ts";
import {
  type CastAnchor,
  type CastRegister,
  type CastSheetEntry,
  emptyCastAnchor,
  emptyCastState,
} from "./register.ts";
import { apply, away, changed, entry, register, uuid } from "./testing.ts";

const names = (value: CastRegister) => value.entries.map((at) => at.anchor.name);
const calm = { state: { mood: "calm" } };
/** Who the register holds and whom a calm change reached. */
const summary = (value: CastRegister) =>
  value.entries.map((at) => [at.id, at.anchor.name, at.state.mood]);

describe("whom a change means", () => {
  const maren = entry(1, "Maren");
  const holt = entry(1, "Maren Holt");
  const voss = entry(2, "Maren Voss");

  it.each([
    ["the name, whatever its case and marks", [holt], "MÁREN holt", {}, [[1, "Maren Holt"]]],
    ["an earlier name", [entry(1, "Ilse", { aka: ["Bo"] })], "Bo", {}, [[1, "Ilse"]]],
    [
      "the only first name",
      [holt, entry(2, "Ilse")],
      "Maren",
      {},
      [
        [1, "Maren Holt"],
        [2, "Ilse", ""],
      ],
    ],
    ["a fuller name for one word", [maren], "Maren Holt", {}, [[1, "Maren Holt"]]],
    [
      "`was`, before a first name",
      [maren, voss],
      "Maren Holt",
      { was: "Maren Voss" },
      [
        [1, "Maren", ""],
        [2, "Maren Holt"],
      ],
    ],
    [
      "someone new where a first name is shared",
      [holt, voss],
      "Maren",
      {},
      [
        [1, "Maren Holt", ""],
        [2, "Maren Voss", ""],
        [100, "Maren"],
      ],
    ],
  ] as const)("is %s", (_, entries, name, more, expected) => {
    const result = apply(register(...entries), { cast: { [name]: { ...calm, ...more } } });
    expect(summary(result)).toEqual(
      expected.map(([id, now, mood = "calm"]) => [uuid(id), now, mood]),
    );
  });

  it("keeps the old names of someone renamed, the oldest dropped past the limit", () => {
    const renamed = apply(register(entry(1, "E", { aka: ["A", "B", "C", "D"] })), {
      cast: { "E Full": { was: "E" } },
    });
    expect(renamed.entries[0]?.aka).toEqual(["B", "C", "D", "E"]);
  });

  it("is someone in the register before a namesake of another branch", () => {
    const result = apply(
      register(holt),
      { cast: { Maren: calm } },
      { previous: register(voss, holt) },
    );
    expect(summary(result)).toEqual([[uuid(1), "Maren Holt", "calm"]]);
  });

  it("is someone the chat knew before, who gets her identity back and nothing else", () => {
    const known = entry(2, "Noor", {
      anchor: { hair: "red bob" },
      state: { ...emptyCastState(true), outfit: "coat" },
      hidden: { mood: "furious" },
      developments: { hair: "cropped" },
      continuity: { voice: "terse" },
      introduced: true,
    });
    const previous = register(known);
    const [noor] = apply(register(), { cast: { "Noor Haddad": calm } }, { previous }).entries;
    expect(noor).toEqual({
      ...entry(2, "Noor Haddad", { anchor: { hair: "red bob" }, aka: ["Noor"] }),
      state: { ...emptyCastState(true), mood: "calm" },
      seen: 1,
    });
    expect(withKnownIdentities(register(), previous)).toEqual(
      register(entry(2, "Noor", { anchor: { hair: "red bob" }, state: away })),
    );
  });

  it.each([
    ["Mara", ["Mara Voss", "Mara Battin"]],
    ["Mara Voss", ["Mara Battin"]],
  ])("is never the player: %s", (player, kept) => {
    const cast = { "Mara Voss": {}, Mara: {}, "Mara Battin": {} };
    expect(names(apply(register(), { cast }, { player }))).toEqual(kept);
  });

  it("leaves someone the owner removed as she was, whatever name brings her back", () => {
    const removed = new Set([uuid(1)]);
    const ilse = register(entry(1, "Ilse Brandt", { aka: ["Bo"] }));
    const back = { cast: { Bo: calm, "Ilse Brandt": {}, Odette: {} }, absent: ["Ilse"] };
    const corrected = { [uuid(1)]: { anchor: { name: "Odette" } } };
    const known = { removed, corrected, previous: ilse };
    // In the register, and once she has left it.
    expect(apply(ilse, { cast: { Bo: calm, "Ilse Brandt": {} }, absent: ["Ilse"] }, known)).toEqual(
      ilse,
    );
    expect(apply(register(), back, known).entries.map((at) => [at.id, at.state])).toEqual([
      [uuid(1), away],
    ]);
  });
});

describe("what a change writes", () => {
  it("fills empty anchor fields and never rewrites a set one", () => {
    const mara = entry(1, "Mara", { anchor: { age: "18" } });
    const after = changed(mara, { gender: "male", anchor: { age: "30", eyes: "green" } });
    expect(after.anchor).toEqual({ ...mara.anchor, eyes: "green" });
  });

  it("gives a new entry a whole anchor, minor and of unknown gender until said", () => {
    const [jonas] = apply(register(), {
      cast: { Jonas: { anchor: { age: "34" }, ...calm } },
    }).entries;
    expect(jonas).toEqual({
      id: uuid(100),
      role: "minor",
      anchor: { ...emptyCastAnchor("Jonas", "other"), age: "34" },
      aka: [],
      seen: 1,
      state: { ...emptyCastState(true), mood: "calm" },
    });
  });

  it("never touches a field the owner corrected, one they emptied included", () => {
    const quote = "Mara cut her hair short.";
    const after = changed(
      entry(1, "Mara", { anchor: { hair: "long black hair" } }),
      {
        anchor: { skin: "freckled" },
        developments: { hair: { value: "short hair", evidence: quote } },
      },
      [quote],
      { corrected: { [uuid(1)]: { anchor: { hair: "", skin: "" } } } },
    );
    expect(after.developments).toBeUndefined();
    expect(after.anchor.skin).toBe("");
  });

  it.each([
    ["a state field", { state: { activity: "reading" } }, true],
    ["its own word", { state: { present: false, activity: "reading" } }, false],
    ["no cleared field", { state: { intoxication: "" } }, false],
    ["no anchor field", { anchor: { hair: "red" } }, false],
  ])("makes someone away present by %s", (_, change, present) => {
    expect(changed(entry(1, "Mara", { state: away }), change).state.present).toBe(present);
  });

  it("marks who is named absent away, and everyone still there as seen last", () => {
    const base = register(
      entry(1, "Mara", { seen: 4 }),
      entry(2, "Ilse", { state: away, seen: 6 }),
      entry(3, "Jonas"),
    );
    const { entries } = apply(base, { cast: { Ilse: calm }, absent: ["Jonas", "Nobody"] });
    expect(entries.map((at) => [at.state.present, at.seen])).toEqual([
      [true, 7],
      [true, 7],
      [false, undefined],
    ]);
  });
});

describe("a full register", () => {
  const newcomer = { cast: { Tilda: { state: { position: "at the bar" } } } };
  /** Principals up to the limit, but for the entries given. */
  const crowd = (...some: ReturnType<typeof entry>[]) =>
    register(
      ...some,
      ...Array.from({ length: CAST_LIMITS.entries - some.length }, (_, at) =>
        entry(at + 40, `Guest ${at}`),
      ),
    );
  const minor = (n: number, name: string, more: Parameters<typeof entry>[2] = {}) =>
    entry(n, name, { role: "minor", state: away, ...more });
  const gone = (before: CastRegister, after: CastRegister) =>
    names(before).filter((name) => !names(after).includes(name));

  it("retires a removed entry first, then the minor away longest, and refuses the newest", () => {
    const base = crowd(
      minor(1, "Ada", { seen: 7 }),
      minor(2, "Bea", { seen: 3 }),
      entry(3, "Cleo"),
    );
    const removed = new Set([uuid(3)]);
    const one = apply(base, newcomer, { removed });
    expect(gone(base, one)).toEqual(["Cleo"]);
    const two = apply(base, { cast: { Tilda: {}, Bruno: {} } }, { removed });
    expect(gone(base, two)).toEqual(["Bea", "Cleo"]);
    const many = apply(base, { cast: { Tilda: {}, Bruno: {}, Edda: {}, Finn: {} } }, { removed });
    expect(many.entries).toHaveLength(CAST_LIMITS.entries);
    expect(names(many).slice(-3)).toEqual(["Tilda", "Bruno", "Edda"]);
  });

  it("never retires who is on the sheet, corrected, or named in this batch", () => {
    const base = crowd(
      minor(1, "Ada"),
      minor(2, "Bea"),
      minor(3, "Cleo"),
      minor(4, "Dora", { state: emptyCastState(true) }),
      minor(5, "Edda", { seen: 9 }),
    );
    const after = apply(
      base,
      { ...newcomer, absent: ["Dora"] },
      {
        sheet: [entry(90, "Ada")],
        corrected: { [uuid(2)]: { anchor: {} } },
        shown: ["Cleo looked up as Dora left."],
      },
    );
    expect(gone(base, after)).toEqual(["Edda"]);
  });
});

describe("the cast sheet laid over a chat", () => {
  const person = (
    n: number,
    name: string,
    anchor: Partial<CastAnchor> = {},
    more: Partial<CastSheetEntry> = {},
  ): CastSheetEntry => {
    const { state: _state, ...item } = entry(n, name, { anchor, ...more });
    return item;
  };
  const summary = (value: CastRegister) =>
    value.entries.map((at) => [at.id, at.anchor.name, at.anchor.hair]);
  const red = (n: number, name: string, aka: string[] = []) =>
    entry(n, name, { aka, anchor: { hair: "red" } });

  it("fills in who is there by id or name, and adds the rest away", () => {
    const base = register(entry(1, "Mara B.", { anchor: { age: "19" } }), red(7, "Ana Pires"));
    const sheet = {
      entries: [
        person(1, "Mara Battin", { age: "18", hair: "" }),
        person(2, "ana pires", { hair: "grey" }),
        person(3, "Lena Holt"),
      ],
    };
    const once = withSheet(sheet, base);
    expect(once.entries).toEqual([
      entry(1, "Mara B.", { anchor: { age: "18" } }),
      entry(7, "Ana Pires", { anchor: { hair: "grey" } }),
      entry(3, "Lena Holt", { state: away }),
    ]);
    expect(withSheet(sheet, once)).toEqual(once);
  });

  it.each([
    ["a single first name", [red(1, "Maren")], ["Maren Holt"], [[1, "Maren", "ash"]]],
    [
      "no one where two claim a first name",
      [red(1, "Maren")],
      ["Maren Holt", "Maren Voss"],
      [
        [1, "Maren", "red"],
        [10, "Maren Holt", "ash"],
        [11, "Maren Voss", "ash"],
      ],
    ],
    [
      "the exact name before a first name",
      [red(1, "Maren")],
      ["Maren Holt", "maren"],
      [
        [1, "Maren", "ash"],
        [10, "Maren Holt", "ash"],
      ],
    ],
    [
      "the name before an earlier one",
      [red(1, "Maren Holt", ["Maren"])],
      ["Maren", "Maren Holt"],
      [
        [1, "Maren Holt", "ash"],
        [10, "Maren", "ash"],
      ],
    ],
  ] as const)("matches %s, and stays so when laid over again", (_, entries, people, expected) => {
    const sheet = { entries: people.map((name, at) => person(at + 10, name, { hair: "ash" })) };
    const once = withSheet(sheet, register(...entries));
    expect(summary(once)).toEqual(expected.map(([id, ...rest]) => [uuid(id), ...rest]));
    expect(withSheet(sheet, once)).toEqual(once);
  });

  it("takes the chat's id for someone the chat knows", () => {
    const items = [person(10, "Maren Holt"), person(11, "Lena")];
    expect(bindSheetIds(items, [red(1, "Maren")]).map((item) => item.id)).toEqual([
      uuid(1),
      uuid(11),
    ]);
  });

  it("says alone what the player knew at the start, and takes it back when read again", () => {
    const known = { hair: "chestnut" };
    const met = person(1, "Ilse", known, { known, met: true });
    const base = withSheet({ entries: [met] }, register());
    expect(base.entries[0]).toMatchObject({ introduced: true, met: true, known });
    const [again] = withSheet({ entries: [person(1, "Ilse")] }, base).entries;
    expect(again).not.toHaveProperty("known");
    expect(again).not.toHaveProperty("met");
    // A notebook only fills what is empty.
    const notebook = { entries: [person(1, "Ilse", { hair: "grey", eyes: "green" })] };
    expect(withSheet(notebook, base, { fillOnly: true }).entries[0]).toMatchObject({
      anchor: { hair: "chestnut", eyes: "green" },
      met: true,
      known,
    });
  });

  it("keeps what the story changed", () => {
    const base = register(
      entry(1, "Ilse", { developments: { hair: "cropped" }, continuity: { voice: "terse" } }),
    );
    const [ilse] = withSheet({ entries: [person(1, "Ilse", { hair: "long" })] }, base).entries;
    expect(ilse && effectiveCastAnchor(ilse).hair).toBe("cropped");
    expect(ilse?.continuity).toEqual({ voice: "terse" });
  });

  it.each([
    ["other", "female", "female"],
    ["male", "female", "male"],
  ] as const)("with gender %s over %s reads %s", (sheet, chat, expected) => {
    const base = register(entry(1, "Mara", { anchor: { gender: chat } }));
    const after = withSheet({ entries: [person(1, "Mara", { gender: sheet })] }, base);
    expect(after.entries[0]?.anchor.gender).toBe(expected);
  });
});
