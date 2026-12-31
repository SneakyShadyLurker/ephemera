import { describe, expect, it } from "vitest";
import { blankCard, type CharacterCard } from "../card/schema.ts";
import {
  cardGreeting,
  cardGreetings,
  openingFor,
  openingKeyInput,
  showsGreeting,
} from "./opening.ts";

const HELLO = "Ilse Brandt slides over. “You're up late, {{user}},” she says.";
const card = (change: Partial<CharacterCard> = {}): CharacterCard => ({
  ...blankCard("Ilse Brandt"),
  firstMessage: "{{char}} slides over. “You're up late, {{user}},” she says.",
  alternateGreetings: ["", "It is {{time}}.", "The harbour is empty."],
  ...change,
});

describe("a card's greeting", () => {
  it("is one every chat reads the same: neither blank nor with a macro of its own", () => {
    expect([0, 1, 2, 3, 4].map((at) => cardGreeting(card(), at))).toEqual([
      HELLO,
      null,
      null,
      "The harbour is empty.",
      null,
    ]);
    expect(cardGreetings(card())).toEqual([HELLO, "The harbour is empty."]);
  });

  it("is what a chat shows only while names alone were filled", () => {
    const shown = HELLO.replace("{{user}}", "Rae");
    expect(showsGreeting(HELLO, `${shown}\n`, "Rae")).toBe(true);
    expect(showsGreeting(HELLO, shown, "Felix")).toBe(false);
    expect(showsGreeting(HELLO, `${shown} She yawns.`, "Rae")).toBe(false);
  });
});

it("reads an opening again when its greeting, the lore it brings in or that book's budget changes", () => {
  const key = (greeting: string, harbour: string, mill: string, tokenBudget: number) => {
    const lore = (content: string, word: string) => ({
      keys: [word],
      content,
      enabled: true,
      insertionOrder: 100,
      useRegex: false,
    });
    const entries = [lore(harbour, "harbour"), lore(mill, "mill")];
    const book = card({ lorebook: { name: "Town", entries, tokenBudget } });
    return openingKeyInput(book, greeting, []);
  };
  const read = key("The harbour is empty.", "Tove runs it.", "It is shut.", 256);
  expect(key("The harbour is empty.", "Tove runs it.", "It burned down.", 256)).toBe(read);
  expect(key("The harbour is loud.", "Tove runs it.", "It is shut.", 256)).not.toBe(read);
  expect(key("The harbour is empty.", "Jonas runs it.", "It is shut.", 256)).not.toBe(read);
  expect(key("The harbour is empty.", "Tove runs it.", "It is shut.", 128)).not.toBe(read);
});

it("fills the player's name into a stored opening, within the register's bounds", () => {
  const change = {
    state: { position: "beside {{user}}", mood: "{{user}} ".repeat(20) },
    introduce: { evidence: "You're up late, {{user}}" },
  };
  const player = "R".repeat(60);
  const { Ilse } = openingFor({ cast: { Ilse: change }, absent: [] }, player).cast;
  expect(Ilse?.state?.position).toBe(`beside ${player}`);
  expect(Ilse?.introduce?.evidence).toBe(`You're up late, ${player}`);
  expect(Ilse?.state?.mood?.length).toBeLessThanOrEqual(240);
});
