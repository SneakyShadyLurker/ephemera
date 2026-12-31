import { expect, it } from "vitest";
import { blankCard, type LorebookEntry } from "../card/index.ts";
import { memoryCanon } from "./canon.ts";

const entry = (overrides: Partial<LorebookEntry>): LorebookEntry => ({
  keys: [],
  content: "",
  enabled: true,
  insertionOrder: 100,
  useRegex: false,
  ...overrides,
});
const span = [
  { role: "assistant" as const, content: "The lamp needs trimming." },
  { role: "user" as const, content: "Then we row out at dawn." },
  { role: "assistant" as const, content: "Fine." },
];
const canonOf = (
  entries: LorebookEntry[],
  overrides: Partial<Parameters<typeof memoryCanon>[0]> = {},
) =>
  memoryCanon({
    card: {
      ...blankCard("Maren"),
      description: "{{char}} keeps the light for <USER>.",
      lorebook: { entries },
    },
    names: { char: "Maren", user: "Ash" },
    linked: [],
    turns: span,
    window: 100_000,
    count: (text) => text.length,
    ...overrides,
  });

const entries = [
  // Matched by the oldest turn, past the book's own scan depth, whatever its chance.
  entry({
    keys: ["lamp"],
    content: "The lamp burns whale oil.",
    settings: { useProbability: true, probability: 1, delay: 50, scanDepth: 1 },
  }),
  entry({ constant: true, content: "The Skerry is tidal." }),
  entry({ keys: ["harpoon"], content: "Nobody owns a harpoon." }),
];
const linked = [
  {
    id: "00000000-0000-4000-8000-000000000009",
    name: "Coast",
    book: { entries: [entry({ keys: ["dawn"], content: "At dawn {{user}} rows for {{char}}." })] },
  },
];

it("gives the card, the persona, then the constant entries and those the whole span matches", () => {
  expect(canonOf(entries, { linked, persona: "{{user}} rows." })).toBe(
    [
      "Description:\nMaren keeps the light for Ash.",
      "Persona (Ash):\nAsh rows.",
      "Lorebook:\nThe lamp burns whale oil.",
      "The Skerry is tidal.",
      "At dawn Ash rows for Maren.",
    ].join("\n\n"),
  );
});

it("takes only the constant entries without turns, and none past the lorebook budget", () => {
  expect(canonOf(entries, { linked, turns: [] })).toBe(
    "Description:\nMaren keeps the light for Ash.\n\nLorebook:\nThe Skerry is tidal.",
  );
  const long = [entry({ constant: true, content: "x".repeat(400) })];
  expect(canonOf(long)).toContain("xxx");
  expect(canonOf(long, { window: 1_000 })).not.toContain("xxx");
});

it("matches the names the turns were spoken under, not the ones chosen since", () => {
  const named = ["Alice", "Ash"].map((name) =>
    entry({ keys: [`${name}:`], content: `${name}'s lore.` }),
  );
  const canon = canonOf(named, { turns: [{ role: "user", name: "Alice", content: "Hello." }] });
  expect(canon).toContain("Alice's lore.");
  expect(canon).not.toContain("Ash's lore.");
});
