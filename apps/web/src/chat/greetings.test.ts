import { blankCard, emptyMacroState, MEMORY_GREETING, type MemoryState } from "@ephemera/core";
import { expect, it } from "vitest";
import { greetingChoices, memoryOpening } from "./greetings.ts";

const OPENING = "> Location: The quay, dusk\n\n{{user}} and Mira wait by the boats.";
const memory = (change: Partial<MemoryState> = {}) => ({
  data: {
    state: {
      enabled: true,
      notebook: { situation: "", relationships: [], facts: [], threads: [], cast: [] },
      opening: OPENING,
      revision: 2,
      updatedAt: 0,
      ...change,
    },
    episodes: [],
  },
  isPending: false,
  error: null,
  fetchStatus: "idle" as const,
});

it("a new chat opens on the memory's opening, then the card's greetings, each filled", () => {
  const subject = {
    character: {
      ...blankCard("Mira"),
      firstMessage: "Hello, {{user}}.",
      alternateGreetings: ["", "Again."],
    },
    persona: { name: "Ash", description: "" },
  };
  const after = { episodeId: "memory-1", revision: 3 };
  const choices = greetingChoices(subject, emptyMacroState(), 1, OPENING, after);
  expect(choices).toMatchObject([
    { key: MEMORY_GREETING, content: OPENING.replace("{{user}}", "Ash"), after },
    { key: "card:0", content: "Hello, Ash.", rawText: "Hello, {{user}}." },
    // The blank alternate is skipped; the next keeps its place on the card.
    { key: "card:2", content: "Again." },
  ]);
  expect(choices[1]?.after).toBeUndefined();
});

it.each([
  ["is on", memory(), true, "ready", OPENING],
  ["is turned off in Settings", memory(), false, "ready", null],
  ["is off for the character", memory({ enabled: false }), true, "ready", null],
  [
    "still loads",
    { data: undefined, isPending: true, error: null, fetchStatus: "fetching" as const },
    true,
    "loading",
    null,
  ],
  ["did not load", { ...memory(), error: new Error("not_found") }, true, "ready", null],
])("the opening leads as the memory %s", (_, query, setting, load, opening) => {
  expect(memoryOpening(query, setting)).toEqual({ load, opening });
});
