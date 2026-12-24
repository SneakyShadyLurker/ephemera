import { describe, expect, it } from "vitest";
import { applyCastChanges } from "./apply.ts";
import { discoveredCastAnchor, effectiveCastAnchor } from "./effective.ts";
import {
  type CastAnchor,
  type CastDiscoveries,
  type CastEntry,
  castChangesSchema,
  castEntrySchema,
  emptyCastAnchor,
  emptyCastState,
} from "./register.ts";

const dana = (more: Partial<CastEntry> = {}): CastEntry => ({
  id: "00000000-0000-4000-8000-000000000001",
  role: "principal",
  aka: [],
  introduced: true,
  anchor: {
    ...emptyCastAnchor("Dana Whitlock", "female"),
    height: "178cm",
    weight: "72kg",
    build: "broad-shouldered, full-figured",
    breasts: "EU 80E, heavy and low-set, broad brown nipples",
    genitals: "a dark trimmed bush",
    ass: "wide and soft",
  },
  state: emptyCastState(true),
  ...more,
});
/** The entry after one batch whose only turn is `turn`, with what the answer says was discovered. */
const after = (
  discovered: CastDiscoveries,
  turn: string,
  entry = dana(),
  developments: Partial<Record<keyof CastAnchor, { value: string; evidence: string }>> = {},
): CastEntry => {
  const changes = castChangesSchema.parse({
    cast: { "Dana Whitlock": { discovered, developments } },
    absent: [],
  });
  const [next] = applyCastChanges({ entries: [entry] }, changes, {
    player: "Theo Marsh",
    newId: () => crypto.randomUUID(),
    shown: [turn],
  }).entries;
  if (next === undefined) throw new Error("The entry left");
  return next;
};
const bare = "She lets the bra fall; her breasts swing free, heavy and low.";
const seen = (value: string, evidence = "her breasts swing free") =>
  ({ value, basis: "seen", evidence }) as const;

describe("how exactly a look tells something", () => {
  const seenBy = (discovered: CastDiscoveries, turn = bare, entry = dana()) =>
    Object.fromEntries(
      Object.entries(after(discovered, turn, entry).discovered ?? {}).map(([field, item]) => [
        field,
        item?.value,
      ]),
    );

  it("makes a height and a weight copied from canon an estimate", () => {
    expect(seenBy({ height: seen("178 cm"), weight: seen("72kg") })).toEqual({
      height: "~180cm",
      weight: "~70kg",
    });
    expect(seenBy({ build: seen("tall, 178cm, broad-shouldered") })).toEqual({
      build: "tall, ~180cm, broad-shouldered",
    });
    // Estimates the keeper made itself stay, canon's own number among them.
    expect(seenBy({ height: seen("about 178cm") })).toEqual({ height: "about 178cm" });
    expect(seenBy({ height: seen("~175cm") })).toEqual({ height: "~175cm" });
  });

  it("knows a number by its unit, never by a room's, and an estimate for one", () => {
    const room = "She unlocks room 72, and her breasts swing free.";
    expect(seenBy({ weight: seen("72kg") }, room)).toEqual({ weight: "~70kg" });
    // Canon as round as the estimate: a second look makes it no surer.
    const round = dana({
      anchor: { ...emptyCastAnchor("Dana Whitlock", "female"), height: "180cm" },
      discovered: { height: seen("~180cm") },
    });
    expect(seenBy({ height: seen("180cm") }, bare, round)).toEqual({ height: "~180cm" });
  });

  it("holds for someone whose canon arrives with the first sight of them", () => {
    const changes = castChangesSchema.parse({
      cast: {
        "Sigrid Aal": {
          gender: "female",
          role: "principal",
          anchor: { height: "178cm", breasts: "EU 75B, small", experience: "virgin" },
          discovered: { height: seen("178cm"), experience: seen("virgin") },
        },
      },
      absent: [],
    });
    const [sigrid] = applyCastChanges({ entries: [] }, changes, {
      player: "Theo Marsh",
      newId: () => crypto.randomUUID(),
      shown: [bare],
    }).entries;
    expect(sigrid?.discovered?.height?.value).toBe("~180cm");
    expect(sigrid?.discovered).not.toHaveProperty("experience");
  });

  it("keeps every value within its field, whatever sight adds", () => {
    const long = `heavy and low, ${"very ".repeat(93)}`.trim();
    const next = after({ breasts: seen(long) }, bare);
    expect(next.discovered?.breasts?.value.startsWith("EU 80E, heavy and low")).toBe(true);
    expect(castEntrySchema.parse(next)).toEqual(next);
  });

  it("shows the cup size once the breasts are bare, and no sooner", () => {
    // Filed as breasts, yet seen through a blouse.
    const covered = { ...seen("full under the silk, 80E"), evidence: "Her silk blouse" };
    expect(seenBy({ breasts: covered }, "Her silk blouse strains over a full bust.")).toEqual({
      breasts: "full under the silk",
    });
    expect(seenBy({ breasts: seen("heavy and low") })).toEqual({
      breasts: "EU 80E, heavy and low",
    });
    expect(seenBy({ breasts: seen("80E, heavy") })).toEqual({ breasts: "80E, heavy" });
    // Through the clothes it is an impression: the piece with the size goes, whole.
    const dressed = "Her silk blouse strains over a full bust.";
    const impression = {
      ...seen("full bust, an E cup under the silk"),
      evidence: "Her silk blouse",
    };
    expect(seenBy({ build: impression }, dressed)).toEqual({ build: "full bust" });
    expect(seenBy({ build: { ...impression, value: "80E" } }, dressed)).toEqual({});
    const unsized = dana({
      anchor: { ...emptyCastAnchor("Dana Whitlock", "female"), breasts: "heavy" },
    });
    expect(seenBy({ breasts: seen("heavy and low") }, bare, unsized)).toEqual({
      breasts: "heavy and low",
    });
  });

  it("never sees a history or a taste, only what a turn writes of it", () => {
    const secret = dana({
      anchor: {
        ...emptyCastAnchor("Dana Whitlock", "female"),
        experience: "virgin",
        taboos: "pain, humiliation",
      },
    });
    const looks = { experience: seen("virgin, visibly nervous"), taboos: seen("pain") };
    expect(seenBy(looks, bare, secret)).toEqual({ experience: "visibly nervous" });
    // Another word beside it makes a secret no sight.
    expect(seenBy({ experience: seen("apparently a virgin") }, bare, secret)).toEqual({});
    const says = '"I am a virgin," she whispers, and her breasts swing free.';
    expect(seenBy({ experience: seen("a virgin") }, says, secret)).toEqual({
      experience: "a virgin",
    });
    const told = { value: "virgin", basis: "told", evidence: "her breasts swing free" } as const;
    expect(seenBy({ experience: told }, bare, secret)).toEqual({ experience: "virgin" });
  });

  it("keeps what a turn writes, someone tells or the player knew to the unit", () => {
    const metres = "She is 1.78 m in bare feet, and her breasts swing free.";
    expect(seenBy({ height: seen("178cm") }, metres)).toEqual({ height: "178cm" });
    const told = { value: "72kg", basis: "told", evidence: "her breasts swing free" } as const;
    expect(seenBy({ weight: told })).toEqual({ weight: "72kg" });
    const known = dana({ met: true, known: { height: "178cm" } });
    expect(seenBy({ height: seen("178cm") }, bare, known)).toEqual({ height: "178cm" });
  });
});

describe("the body, part by part", () => {
  const LINE = "She has shaved, bare and smooth, the plump lips plain to see. Rain runs down her.";
  const old = "plump outer lips, a trimmed copper strip";
  const now = seen("plump outer lips, shaved bare and smooth", "She has shaved, bare and smooth");
  const lover = (more: Partial<CastEntry> = {}) => {
    const entry = dana();
    const anchor = { ...entry.anchor, genitals: old };
    return { ...entry, anchor, met: true, known: { genitals: old }, ...more };
  };
  const narrated = (entry: CastEntry) => effectiveCastAnchor(entry).genitals;

  it("tells the narrator of a change the player sees where they knew how it was", () => {
    expect(narrated(after({ genitals: now }, LINE, lover()))).toBe(now.value);
    // The keeper's own word on the change stands before it.
    const next = after({ genitals: now }, LINE, lover(), {
      genitals: { value: "plump outer lips, shaved", evidence: "She has shaved" },
    });
    expect(narrated(next)).toBe("plump outer lips, shaved");
  });

  it("takes no remark, first look, lesser wording or hearsay for a change", () => {
    for (const [sight, entry] of [
      [seen("wet from the rain", "Rain runs down her"), lover()],
      [seen("plump lips, a copper strip", "the plump lips"), lover()],
      [now, lover({ met: false, known: { genitals: "unshaved" } })],
      [{ ...now, basis: "told" } as const, lover()],
    ] as const)
      expect(narrated(after({ genitals: sight }, LINE, entry))).toBe(old);
  });

  it("keeps the parts an update does not name, for the player and for the narrator", () => {
    const first = after({ breasts: seen("heavy, low-set breasts") }, bare);
    const lower = "Her knickers drop. A dark trimmed bush, and she turns to show a wide soft ass.";
    const second = after(
      {
        genitals: seen("a dark trimmed bush", "A dark trimmed bush"),
        ass: seen("wide and soft", "a wide soft ass"),
      },
      lower,
      first,
    );
    expect(discoveredCastAnchor(second)).toMatchObject({
      breasts: "EU 80E, heavy, low-set breasts",
      genitals: "a dark trimmed bush",
      ass: "wide and soft",
    });
    const ring = "A silver ring glints in her left nipple.";
    const pierced = after({}, ring, second, {
      breasts: { value: "heavy and low-set, a silver ring in the left nipple", evidence: ring },
    });
    expect(effectiveCastAnchor(pierced)).toMatchObject({
      breasts: "heavy and low-set, a silver ring in the left nipple",
      genitals: "a dark trimmed bush",
      ass: "wide and soft",
    });
  });
});

describe("a look the player has just read", () => {
  const TURN =
    "The barmaid, a tall woman of about fifty with a grey crop, slides two pints over. A single lamp burns.";
  const meet = (anchor: Record<string, string>, more: Record<string, unknown> = {}) => {
    const changes = castChangesSchema.parse({
      cast: { Ruth: { gender: "female", anchor, ...more } },
      absent: [],
    });
    const [ruth] = applyCastChanges({ entries: [] }, changes, {
      player: "Theo Marsh",
      newId: () => crypto.randomUUID(),
      shown: ["Two pints, please.", TURN],
    }).entries;
    if (ruth === undefined) throw new Error("Not recorded");
    return discoveredCastAnchor(ruth);
  };

  it("is known though the keeper only recorded it", () => {
    expect(meet({ age: "about fifty", hair: "grey crop", build: "tall" })).toMatchObject({
      age: "about fifty",
      hair: "grey crop",
      // One word may stand there for something else.
      build: "",
    });
  });

  it("is none where its words stand apart, about someone or something else", () => {
    const changes = castChangesSchema.parse({
      cast: { Ruth: { gender: "female", anchor: { eyes: "blue eyes" } } },
      absent: [],
    });
    const [ruth] = applyCastChanges({ entries: [] }, changes, {
      player: "Theo Marsh",
      newId: () => crypto.randomUUID(),
      shown: ["Ruth's eyes follow the blue car."],
    }).entries;
    expect(ruth).not.toHaveProperty("discovered");
  });

  it("is none where the record says more than the turn, or speaks of what no look shows", () => {
    const known = meet({
      hair: "grey crop, dyed",
      eyes: "pale blue eyes",
      relationship: "a single woman",
    });
    expect(known).toMatchObject({ hair: "", eyes: "", relationship: "" });
  });

  it("leaves the keeper's own word on what was seen", () => {
    const hair = { value: "cropped grey", basis: "seen", evidence: "a grey crop" };
    expect(meet({ hair: "grey crop" }, { discovered: { hair } }).hair).toBe("cropped grey");
  });
});
