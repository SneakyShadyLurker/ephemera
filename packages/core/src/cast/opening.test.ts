import { describe, expect, it } from "vitest";
import { blankCard, type CharacterCard } from "../card/schema.ts";
import { applyCastChanges } from "./apply.ts";
import {
  cardGreeting,
  cardGreetings,
  greetingTurns,
  openingFor,
  openingKeyInput,
  showsGreeting,
} from "./opening.ts";
import type { CastChanges } from "./register.ts";

const lore = (content: string, keys: string[]) => ({
  keys,
  content,
  enabled: true,
  insertionOrder: 100,
  useRegex: false,
});
const card = (change: Partial<CharacterCard> = {}): CharacterCard => ({
  ...blankCard("Ilse Brandt"),
  firstMessage: "{{char}} slides over. “You're up late, {{user}},” she says.",
  alternateGreetings: ["", "The harbour is empty."],
  ...change,
});

describe("a card's greeting", () => {
  it("is found by its place, with the card's name filled and the player's left open", () => {
    expect(cardGreeting(card(), 0)).toBe(
      "Ilse Brandt slides over. “You're up late, {{user}},” she says.",
    );
    expect(cardGreeting(card(), 2)).toBe("The harbour is empty.");
    expect(cardGreeting(card(), 1)).toBeNull();
    expect(cardGreeting(card(), 3)).toBeNull();
  });

  it("counts among the card's while every chat reads the same text", () => {
    const rolled = card({ alternateGreetings: ["", "It is {{time}}.", "The harbour is empty."] });
    expect(cardGreetings(rolled)).toEqual([
      "Ilse Brandt slides over. “You're up late, {{user}},” she says.",
      "The harbour is empty.",
    ]);
  });

  it("is what a chat shows only while names alone were filled", () => {
    const greeting = cardGreeting(card(), 0) ?? "";
    const shown = "Ilse Brandt slides over. “You're up late, Rae,” she says.";
    expect(showsGreeting(greeting, `${shown}\n`, "Rae")).toBe(true);
    expect(showsGreeting(greeting, shown, "Felix")).toBe(false);
    expect(showsGreeting(greeting, `${shown} She yawns.`, "Rae")).toBe(false);
  });

  it("is no greeting of every chat when another macro gives each its own text", () => {
    for (const firstMessage of ["It is {{random::noon::dusk}}, {{user}}.", "{{ time }} already."])
      expect(cardGreeting(card({ firstMessage }), 0)).toBeNull();
    expect(cardGreeting(card({ firstMessage: "Hello <USER>, {{ user }}." }), 0)).toBe(
      "Hello {{user}}, {{user}}.",
    );
  });
});

describe("an opening's key", () => {
  const key = (of: CharacterCard) => openingKeyInput(of, cardGreeting(of, 2) ?? "", []);
  const book = (...entries: ReturnType<typeof lore>[]) =>
    card({ lorebook: { ...lorebook, entries } as CharacterCard["lorebook"] });
  const lorebook = { name: "Town", entries: [] };

  it("follows the greeting and the lore that greeting brings in, and no other lore", () => {
    const harbour = lore("The harbour is run by Tove.", ["harbour"]);
    const known = key(book(harbour, lore("The mill is shut.", ["mill"])));
    expect(key(book(harbour, lore("The mill burned down.", ["mill"])))).toBe(known);
    expect(key(book(lore("The harbour is run by Jonas.", ["harbour"])))).not.toBe(known);
    expect(key(card({ alternateGreetings: ["", "The harbour is loud."] }))).not.toBe(key(card()));
  });

  it("follows a matched book's token budget, which decides whether an entry goes in", () => {
    const town = (tokenBudget: number, keys = ["harbour"]) => {
      const entries = [lore("The harbour is run by Tove.", keys)];
      return key(card({ lorebook: { name: "Town", entries, tokenBudget } }));
    };
    expect(town(256)).toBe(town(256));
    expect(town(128)).not.toBe(town(256));
    // A book the greeting brings nothing in of changes nothing.
    expect(town(128, ["mill"])).toBe(town(256, ["mill"]));
  });
});

describe("a stored opening for one persona", () => {
  const stored: CastChanges = {
    cast: {
      "Ilse Brandt": {
        state: { present: true, position: "on the third step beside {{user}}" },
        introduce: { evidence: "You're up late, {{user}}" },
        discovered: {
          relationship: {
            value: "{{user}}'s neighbour",
            basis: "told",
            evidence: "You're up late, {{user}}",
          },
        },
      },
    },
    absent: [],
  };

  it("names the player everywhere, so its quotes stand in the greeting the chat shows", () => {
    const changes = openingFor(stored, "Rae Fox");
    expect(JSON.stringify(changes)).not.toContain("{{user}}");
    const [turn] = greetingTurns("Ilse Brandt slides over. “You're up late, Rae Fox,” she says.");
    const { entries } = applyCastChanges({ entries: [] }, changes, {
      player: "Rae Fox",
      newId: () => "00000000-0000-4000-8000-000000000001",
      shown: [turn?.content ?? ""],
    });
    expect(entries[0]).toMatchObject({
      introduced: true,
      state: { present: true, position: "on the third step beside Rae Fox" },
      discovered: { relationship: { value: "Rae Fox's neighbour" } },
    });
  });

  it("keeps every text within its bound once a long name is filled in", () => {
    const long = { ...stored, cast: { Ilse: { state: { mood: "{{user}} ".repeat(20) } } } };
    const mood = openingFor(long, "R".repeat(60)).cast.Ilse?.state?.mood ?? "";
    expect(mood.length).toBeLessThanOrEqual(240);
    expect(mood).toContain("RRR");
  });
});
