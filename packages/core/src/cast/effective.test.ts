import { describe, expect, it } from "vitest";
import { discoveredCastEntry, effectiveCastAnchor, memoryCastContext } from "./effective.ts";
import { CAST_LIMITS } from "./limits.ts";
import type { CastEntry } from "./register.ts";
import { apply, away, changed, entry, register, uuid } from "./testing.ts";
import { castAnchorsText, castPeopleNotes } from "./text.ts";

const mara = (more: Parameters<typeof entry>[2] = {}) => entry(1, "Mara Holt", more);
const said = (value: string, evidence: string) => ({ value, evidence });

describe("evidence", () => {
  const turns = [
    "Mara sets the lantern down on the wet quay and looks out at the grey water, her copper hair loose.",
    'Lena (24): :rose["Stay a while."] She pours the wine — slowly, and *laughs*.',
  ];
  const holds = (evidence: string) =>
    changed(mara(), { continuity: { goals: said("goal", evidence) } }, turns).continuity !==
    undefined;

  it.each([
    ["the words, whatever their typography", '"stay a while"', true],
    ["markup between the words", "She pours the wine - slowly, and laughs", true],
    ["one word in ten off", "sets the lantern down on the cold quay", true],
    ["two words off", "sets the lamp down on the cold quay", false],
    ["one word off in a short quote", "her red hair loose", false],
    ["a paraphrase", "she puts her lamp on the damp dock and gazes at the sea", false],
    ["parts around an elision", "Mara sets the lantern down […] copper hair loose", true],
    ["parts in another order", "her copper hair loose ... Mara sets the lantern down", false],
    ["words of two turns", "her copper hair loose ... Stay a while", false],
    ["part of a word", "opper hair", false],
    ["punctuation alone", '"…"', false],
  ])("is %s: %j", (_, evidence, expected) => {
    expect(holds(evidence)).toBe(expected);
  });
});

describe("what the story changes", () => {
  const quote = "Mara cut her hair short and turned 31. Captain, come home.";

  it("stands over the card's word, which stays as it was", () => {
    const before = mara({ anchor: { age: "30", hair: "long black hair" } });
    const after = changed(
      before,
      {
        developments: {
          hair: said("short black hair", "cut her hair short"),
          age: said("31", "turned 31"),
          relationship: said("married", "never shown"),
        },
        continuity: { voice: said("calls Ilse captain", "Captain, come home.") },
      },
      [quote],
    );
    expect(after.anchor).toEqual(before.anchor);
    expect(effectiveCastAnchor(after)).toEqual({
      ...before.anchor,
      age: "31",
      hair: "short black hair",
    });
    expect(after.continuity).toEqual({ voice: "calls Ilse captain" });
    expect(castAnchorsText(register(after))).toBe(castAnchorsText(register(before)));
  });

  it("adds knowledge item by item, none twice, the oldest dropped past the limit", () => {
    const facts = Array.from({ length: CAST_LIMITS.knowledgeItems }, (_, at) => `fact ${at}`);
    const after = changed(
      mara({ continuity: { knowledge: facts } }),
      {
        continuity: {
          knowledge: [
            said("Fáct  1", "turned 31"),
            said("news", "turned 31"),
            said("lie", "unsaid"),
          ],
        },
      },
      [quote],
    );
    expect(after.continuity?.knowledge).toEqual([...facts.slice(1), "news"]);
  });
});

describe("what the player cannot see", () => {
  const shown = ["Mara laughs along, furious under it, and works the latch loose behind her back."];
  const hidden = { mood: "furious", activity: "working the latch", injuries: "cracked rib" };
  const concealing = () => mara({ hidden });

  it("is kept apart from the state, once quoted", () => {
    const after = changed(
      mara(),
      {
        state: { mood: "laughing along" },
        hidden: { mood: said("furious", "furious under it"), injuries: said("cut", "unsaid") },
      },
      shown,
    );
    expect(after.state.mood).toBe("laughing along");
    expect(after.hidden).toEqual({ mood: "furious" });
  });

  it.each([
    ["a shown fact ends it", { state: { injuries: "a bruise" } }, ["mood", "activity"]],
    ["a shown surface does not", { state: { mood: "tired" } }, ["mood", "activity", "injuries"]],
    ["an empty value ends it", { hidden: { mood: "" } }, ["activity", "injuries"]],
    ["what belongs to the scene ends with it", { state: { present: false } }, ["mood", "injuries"]],
  ])("ends in its own way: %s", (_, change, kept) => {
    expect(Object.keys(changed(concealing(), change).hidden ?? {})).toEqual(kept);
  });

  it("never reaches the panel, a picture, the cast block or the notebook", () => {
    const base = register(mara({ hidden: { mood: "furious" }, introduced: true }));
    for (const reader of [
      base.entries.map((at) => discoveredCastEntry(at)),
      castPeopleNotes(base),
      castAnchorsText(base),
      memoryCastContext(base),
    ])
      expect(JSON.stringify(reader)).not.toContain("furious");
  });
});

describe("what the player knows", () => {
  const shown = ["Mara arrives in a long coat. She says, ‘I am 31.’"];

  it("is what a turn showed or told, never the truth beneath it", () => {
    const after = changed(
      mara({ anchor: { genitals: "canon", personality: "guarded" } }),
      {
        anchor: { age: "31" },
        discovered: {
          age: { value: "early thirties", basis: "seen", evidence: "Mara arrives" },
          personality: { value: "guarded", basis: "demonstrated", evidence: "never shown" },
        },
      },
      shown,
    );
    expect(after.anchor.age).toBe("31");
    expect(discoveredCastEntry(after).anchor).toEqual(
      entry(1, "Mara Holt", { anchor: { age: "early thirties" } }).anchor,
    );
    const told = { discovered: { age: { value: "31", basis: "told", evidence: "I am 31" } } };
    expect(discoveredCastEntry(changed(after, told, shown)).anchor.age).toBe("31");
  });

  it("starts from the card's word, at once of someone met, else once seen", () => {
    const known = { hair: "black", eyes: "brown" };
    const hair = (more: Partial<CastEntry>, correction = {}) =>
      discoveredCastEntry({ ...mara(), known, ...more }, correction).anchor.hair;
    expect(hair({})).toBe("");
    expect(hair({ met: true })).toBe("black");
    expect(hair({ seen: 1 })).toBe("black");
    const discovered = { hair: { value: "a wig", basis: "seen", evidence: "a wig" } } as const;
    expect(hair({ met: true, discovered })).toBe("a wig");
    expect(hair({ met: true, discovered }, { hair: "" })).toBe("");
  });
});

describe("an introduction by name", () => {
  const introduced = (names: (string | [string, string])[], turn: string, player = "Mara Stone") =>
    apply(
      register(
        ...names.map((name, at) =>
          typeof name === "string"
            ? entry(at, name, { state: away })
            : entry(at, name[0], { state: away, aka: [name[1]] }),
        ),
      ),
      { cast: {} },
      { shown: [turn], player },
    ).entries.flatMap((at) => (at.introduced === true ? [at.anchor.name] : []));

  it.each([
    [
      "by whole and given names",
      ["Mara Holt", "Lena Voss", "Ilse"],
      ':rose["Ilse, the door."] Lena Voss waves.',
      ["Lena Voss", "Ilse"],
    ],
    ["not by the player's own first name", ["Mara Holt"], "Mara nods.", []],
    [
      "by an earlier name",
      [["Anna Schmidt", "the Baroness"]],
      "You bow to the Baroness.",
      ["Anna Schmidt"],
    ],
    ["not by a name two share", ["Anna Meyer", "Mary Anna Smith"], "Anna waves.", []],
    [
      "not by a shared short alias",
      [["Maren Holt", "Maren"], "Maren Voss"],
      "Maren Voss waves.",
      ["Maren Voss"],
    ],
    [
      "not by a word or part of one",
      ["Rose Tyler", "Ann"],
      "She rose to Annabel's Rosewood desk. Ann-Marie is out.",
      [],
    ],
  ] as [string, (string | [string, string])[], string, string[]][])(
    "happens %s",
    (_, names, turn, expected) => {
      expect(introduced(names, turn)).toEqual(expected);
    },
  );

  it("happens to someone new too, never to someone the owner removed", () => {
    const base = register(entry(1, "Mara Holt", { state: away }));
    const after = apply(
      base,
      { cast: { "Ilse Brandt": {} } },
      { shown: ["Mara and Ilse look up."], removed: new Set([uuid(1)]) },
    );
    expect(after.entries.map((at) => at.introduced)).toEqual([undefined, true]);
  });
});
