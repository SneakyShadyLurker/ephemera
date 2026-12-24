import { describe, expect, it } from "vitest";
import { applyCastChanges } from "./apply.ts";
import { discoveredCastAnchor, effectiveCastAnchor } from "./effective.ts";
import {
  type CastAnchor,
  type CastDiscoveries,
  type CastEntry,
  castChangesSchema,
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

describe("an exact measurement the player could only have from canon", () => {
  it.each([
    ["EU 80E breasts, heavy and low", "breasts, heavy and low"],
    ["heavy, low-set breasts (80E)", "heavy, low-set breasts"],
    ["heavy E cup breasts", "heavy breasts"],
  ])("leaves a sight of %j", (value, kept) => {
    expect(after({ breasts: seen(value) }, bare).discovered?.breasts?.value).toBe(kept);
  });

  it("is no discovery by itself", () => {
    const next = after({ height: seen("178 cm"), weight: seen("72kg") }, bare);
    expect(next.discovered).toBeUndefined();
  });

  it("stays when a turn writes it, someone tells it, the player knew it or it is a guess", () => {
    const tag = "The tag in the bra on the floor reads 80E; her breasts swing free.";
    expect(after({ breasts: seen("80E, heavy") }, tag).discovered?.breasts?.value).toBe(
      "80E, heavy",
    );
    const metres = "She is 1.78 m in bare feet, and her breasts swing free.";
    expect(after({ height: seen("178cm") }, metres).discovered?.height?.value).toBe("178cm");
    const told = { value: "80E", basis: "told", evidence: "her breasts swing free" } as const;
    expect(after({ breasts: told }, bare).discovered?.breasts?.value).toBe("80E");
    const known = dana({ met: true, known: { breasts: "80E breasts" } });
    expect(after({ breasts: seen("80E, bare") }, bare, known).discovered?.breasts?.value).toBe(
      "80E, bare",
    );
    expect(after({ height: seen("about 175cm") }, bare).discovered?.height?.value).toBe(
      "about 175cm",
    );
  });
});

describe("the body, part by part", () => {
  const LINE =
    "Her breasts swing free. She has shaved, bare and smooth, the plump lips plain to see.";
  const shaved = seen("plump outer lips, shaved bare", "She has shaved, bare and smooth");
  const lover = (more: Partial<CastEntry> = {}) =>
    dana({ met: true, known: { genitals: "a dark trimmed bush" }, ...more });

  it("tells the narrator of a change the player sees where they knew the truth", () => {
    expect(effectiveCastAnchor(after({ genitals: shaved }, LINE, lover())).genitals).toBe(
      "plump outer lips, shaved bare",
    );
  });

  it("takes no first look, no lesser wording and nothing told for a change", () => {
    const unchanged = (entry: CastEntry) =>
      expect(effectiveCastAnchor(entry).genitals).toBe("a dark trimmed bush");
    // A stranger's first look, or one who knew it differently, says nothing of a change.
    unchanged(after({ genitals: shaved }, LINE));
    unchanged(after({ genitals: shaved }, LINE, lover({ known: { genitals: "unshaved" } })));
    unchanged(after({ genitals: seen("dark, trimmed") }, LINE, lover()));
    unchanged(after({ genitals: { ...shaved, basis: "told" } }, LINE, lover()));
  });

  it("leaves the keeper's own word on the change standing", () => {
    const next = after({ genitals: shaved }, LINE, lover(), {
      genitals: { value: "shaved bare for the new year", evidence: "She has shaved" },
    });
    expect(effectiveCastAnchor(next).genitals).toBe("shaved bare for the new year");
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
      breasts: "heavy, low-set breasts",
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
