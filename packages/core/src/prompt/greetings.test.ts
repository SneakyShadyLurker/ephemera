import { describe, expect, it } from "vitest";
import { CPU_BOUND_TEST_TIMEOUT_MS, cpuMs } from "../../test-fixtures/cpu.ts";
import { blankCard, CARD_LIMITS, type CharacterCard } from "../card/index.ts";
import { cardGreetingChoices } from "./greetings.ts";
import { emptyMacroState, MACRO_STATE_LIMITS } from "./macro-state.ts";

const greetings = (
  card: Partial<CharacterCard>,
  opening?: string,
  macroState = emptyMacroState(),
) =>
  cardGreetingChoices({
    character: { ...blankCard("Mara"), ...card },
    persona: { name: "Ash", description: "p" },
    clock: { now: 0, timeZone: "UTC" },
    pickSeed: 0,
    random: () => 0,
    macroState,
    ...(opening === undefined ? {} : { opening }),
  });
const shown = (choices: ReturnType<typeof greetings>) =>
  choices.map(({ key, content }) => [key, content]);

describe("the greetings a chat may open on", () => {
  const card = {
    firstMessage: "{{user}} is late. {{incvar::n}}",
    alternateGreetings: ["", "{{setvar::n::5}}", "{{char}} waves. {{incvar::n}}"],
  };

  it("are filled one by one from the same state and keep their place in the card", () => {
    const choices = greetings(card);
    expect(shown(choices)).toEqual([
      ["card:0", "Ash is late. 1"],
      ["card:3", "Mara waves. 1"],
    ]);
    expect(choices.map(({ macroState }) => macroState.local.n)).toEqual(["1", "1"]);
  });

  it("start with the memory's opening when it has one", () => {
    const opening = "Mara waits beside {{user}}.";
    expect(greetings(card, opening)[0]).toMatchObject({
      key: "memory",
      content: "Mara waits beside Ash.",
      rawText: opening,
    });
    expect(greetings(card, " \n")).toEqual(greetings(card));
  });

  it("leave out one that expands past the limit, and only that one", () => {
    const large = { description: "x".repeat(200_000), firstMessage: "{{description}}".repeat(8) };
    expect(shown(greetings({ ...large, alternateGreetings: ["Hi."] }))).toEqual([
      ["card:1", "Hi."],
    ]);
  });
});

describe("the work greetings may take", () => {
  const heavy = "{{setvarkey::collection::key::value}}".repeat(100);
  const state = () => {
    const macroState = emptyMacroState();
    macroState.local.collection = JSON.stringify({ text: "x".repeat(65_000) });
    return macroState;
  };

  it("is shared by the card's, which stop there, and apart from the memory's opening", () => {
    const card = { firstMessage: "Hi", alternateGreetings: [1, 2, 3, 4].map((n) => heavy + n) };
    const kept = [
      ["card:0", "Hi"],
      ["card:1", "1"],
      ["card:2", "2"],
    ];
    expect(shown(greetings(card, undefined, state()))).toEqual(kept);
    expect(shown(greetings(card, `${heavy}Here.`, state()))).toEqual([
      ["memory", "Here."],
      ...kept,
    ]);
    expect(shown(greetings(card, heavy.repeat(4), state()))).toEqual(kept);
  });

  it(
    "covers a card that rereads its fields over a full variable state",
    () => {
      const greeting = `{{description}}${"{{persona}}".repeat(Math.floor(CARD_LIMITS.textLength / 11) - 2)}`;
      const card = {
        description: Array.from(
          { length: MACRO_STATE_LIMITS.variables - 1 },
          (_, index) => `{{setvar::v${index}::x}}`,
        ).join(""),
        firstMessage: greeting,
        alternateGreetings: Array.from({ length: 29 }, () => greeting),
      };
      // About half a second on a quiet machine.
      expect(cpuMs(() => greetings(card)).ms).toBeLessThan(2_000);
    },
    CPU_BOUND_TEST_TIMEOUT_MS,
  );
});
