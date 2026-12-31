import { describe, expect, it } from "vitest";
import { discoveredCastEntry } from "./effective.ts";
import { emptyCastState } from "./register.ts";
import { away, entry, register } from "./testing.ts";
import {
  castAnchorsText,
  castPeopleNotes,
  castPersonNotes,
  castStateText,
  narratorCast,
} from "./text.ts";

const jonas = entry(1, "Jonas Reyes", {
  anchor: { gender: "male", age: "34", build: "broad", personality: "dry", fetishes: "praise" },
  state: { ...emptyCastState(true), outfit: "blue shirt, black jeans", arousal: "none shown" },
  hidden: { mood: "afraid" },
  developments: { build: "gaunt" },
  continuity: { goals: "sell the bar", knowledge: ["the key", "the code"] },
});
const ana = entry(2, "Ana Pires", {
  role: "minor",
  anchor: { build: "willowy", eyes: "grey" },
  state: { ...away, outfit: "red coat" },
});

describe("the cast as the narrator reads it", () => {
  it("has a principal's whole card and a minor's identity in the stable block", () => {
    const lines = castAnchorsText(register(jonas, ana)).split("\n");
    expect(lines.slice(2, 4)).toEqual([
      "Jonas Reyes; gender: male; age: 34 years old; build: broad; personality: dry; fetishes: praise",
      "Ana Pires; gender: female; build: willowy",
    ]);
  });

  it("has what holds now of the present, and the away by name", () => {
    expect(castStateText(register(jonas, ana)).split("\n")).toEqual([
      "[Cast now:",
      "Jonas Reyes current durable overrides: build: gaunt",
      "Jonas Reyes continuity: goals: sell the bar; knowledge: the key; knowledge: the code",
      "Jonas Reyes; present; outfit: blue shirt, black jeans; arousal: none shown",
      "Jonas Reyes hidden from the player: mood: afraid",
      "Away: Ana Pires]",
    ]);
    const here = { ...ana, state: emptyCastState(true) };
    expect(castStateText(register(here))).toContain("Ana Pires details: eyes: grey");
  });

  it("puts the latest turns first when it was read before them, and is empty without a cast", () => {
    expect(castStateText(register(jonas), true)).toContain("recorded before the latest reply");
    expect(castAnchorsText(register()) + castStateText(register())).toBe("");
  });

  it("keeps whom the latest turn names within a small budget, and does not bring them back", () => {
    const limit = 420;
    const { anchors, state } = narratorCast(
      register(jonas, ana),
      ["Jonas calls.", "What about Ana?"],
      "Rowan",
      false,
      { count: (text) => text.length, limit },
    );
    expect(anchors.length + state.length).toBeLessThanOrEqual(limit);
    expect(state).toContain("Ana Pires details: eyes: grey");
    expect(state).toContain("Away: Ana Pires");
    expect(state).not.toContain("red coat");
  });

  it("drops no more than one of many when joining them costs a token too many", () => {
    const clerks = Array.from({ length: 8 }, (_, at) =>
      entry(at, `Clerk ${at}`, { role: "minor", state: away, seen: at }),
    );
    const count = (text: string) => text.length;
    const all = register(...clerks);
    const limit = castAnchorsText(all).length + castStateText(all).length - 1;
    const { anchors } = narratorCast(all, [], "Rowan", false, { count, limit });
    expect(anchors).toBe(castAnchorsText(register(...clerks.slice(1))));
  });
});

describe("the cast as a picture shows it", () => {
  it("has the present as they look now, and nothing a picture cannot show", () => {
    expect(castPeopleNotes(register(jonas, ana))).toBe(
      "Jonas Reyes; age: 34 years old; build: gaunt; outfit: blue shirt, black jeans",
    );
  });

  it("has one person by what the player knows, without a name or anything intimate", () => {
    const { genitals: _none, ...known } = { ...jonas.anchor, breasts: "private" };
    const seen = discoveredCastEntry({ ...jonas, met: true, known });
    expect(castPersonNotes(seen)).toBe(
      "gender: male\nage: 34 years old\nbuild: broad\npersonality: dry\noutfit: blue shirt, black jeans",
    );
    expect(castPersonNotes(entry(3, "Bo"))).toBe("");
  });
});
