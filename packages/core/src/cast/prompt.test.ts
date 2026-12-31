import { describe, expect, it } from "vitest";
import { blankCard } from "../card/index.ts";
import {
  castLore,
  keeperInstructions,
  keeperMessage,
  sheetMessage,
  sheetShortfall,
} from "./prompt.ts";
import { CAST_ANCHOR_FIELDS, castChangesSchema } from "./register.ts";
import { answer, away, entry, register, uuid } from "./testing.ts";

const names = { char: "Mara", user: "Ash" };

describe("the keeper's message", () => {
  const people = register(
    entry(1, "Mara Battin", {
      anchor: { age: "18", hair: "black" },
      known: { age: "18", hair: "under a cap" },
      hidden: { mood: "afraid" },
      developments: { hair: "cropped" },
    }),
    entry(2, "Jonas Reyes", { role: "minor", aka: ["Jo"], state: away, anchor: { hair: "grey" } }),
    entry(3, "Tomas Vidal", { state: away, anchor: { eyes: "green" } }),
  );
  const message = (more: Partial<Parameters<typeof keeperMessage>[0]> = {}) =>
    keeperMessage({
      canon: "CANON",
      lore: "LORE",
      names,
      register: people,
      turns: [
        { role: "assistant", content: "Mara waits. Tomas is late again." },
        { role: "user", content: "I shrug." },
      ],
      mode: "update",
      full: false,
      ...more,
    });
  const written = (text: string) =>
    JSON.parse(/<register>\n(.*)\n<\/register>/.exec(text)?.[1] ?? "null");

  it("starts with what changes least, for the provider's cache", () => {
    const text = message();
    const at = ["CANON", "LORE", "The player is Ash", "Mara Battin", "Ash: I shrug."].map((part) =>
      text.indexOf(part),
    );
    expect(at).not.toContain(-1);
    expect(at.toSorted((a, b) => a - b)).toEqual(at);
  });

  it("has the present and the named whole, everyone else by name, and no ids", () => {
    const text = message();
    expect(written(text)).toEqual([
      {
        name: "Mara Battin",
        role: "principal",
        gender: "female",
        anchor: { age: "18", hair: "cropped" },
        state: { present: true },
        hidden: { mood: "afraid" },
        discovered: { age: true, hair: "under a cap" },
      },
      { name: "Jonas Reyes", role: "minor", gender: "female", aka: ["Jo"] },
      {
        name: "Tomas Vidal",
        role: "principal",
        gender: "female",
        anchor: { eyes: "green" },
        state: { present: false },
      },
    ]);
    expect(text).not.toContain(uuid(1));
  });

  it("asks a Scenario's principals for their empty fields, but never for a cleared one", () => {
    const asked = (kind: string | null, cleared = {}) =>
      message({ kind, cleared }).match(/Also fill [^.]*\./g) ?? [];
    expect(asked("Subject")).toEqual([]);
    const [mara, tomas, ...rest] = asked("Scenario", { [uuid(1)]: ["skin"] });
    expect(rest).toEqual([]);
    expect(mara).toContain("Mara Battin's");
    expect(mara).toContain('"eyes"');
    expect(mara).not.toMatch(/"(age|hair|skin)"/);
    expect(tomas).toContain('"skin"');
    expect(
      asked("Scenario", { [uuid(1)]: CAST_ANCHOR_FIELDS, [uuid(3)]: CAST_ANCHOR_FIELDS }),
    ).toEqual([]);
  });

  it("says when the register can take no one new", () => {
    expect(message({ full: true })).toContain("The register is full");
    expect(message()).not.toContain("The register is full");
  });
});

it("brings the keeper the lore the turns call up, within the window", () => {
  const lore = (content: string, more: object) => ({
    keys: [],
    content,
    enabled: true,
    insertionOrder: 100,
    useRegex: false,
    ...more,
  });
  const lorebook = {
    entries: [
      lore("{{char}} drives the night bus.", { keys: ["Mara"] }),
      lore("The harbour is closed.", { keys: ["harbour"] }),
      lore("It always rains here.", { constant: true }),
    ],
  };
  const read = (count: (text: string) => number) =>
    castLore({
      card: { lorebook },
      names,
      linked: [],
      turns: [{ role: "assistant", content: "Mara waits." }],
      window: 8192,
      count,
    });
  expect(read((text) => text.length)).toBe("Mara drives the night bus.\n\nIt always rains here.");
  expect(read(() => 1_000_000)).toBeNull();
});

it("shows the keeper an example its own schema takes whole", () => {
  const example = keeperInstructions()
    .split("\n")
    .find((line) => line.startsWith('{"cast"'));
  const written = JSON.parse(example ?? "null");
  expect(answer(written)).toEqual(castChangesSchema.parse(written));
});

describe("the sheet's message", () => {
  const card = { ...blankCard("Mara"), description: "{{char}} waits for {{user}}." };

  it("names the card's kind and leaves the player's name open", () => {
    const text = sheetMessage({ ...card, tags: ["Multiple Subjects"] });
    expect(text).toContain("Kind: Multiple Subjects");
    expect(text).toContain("Mara waits for {{user}}.");
  });

  it.each([
    ["Multiple Subjects", 1, true],
    ["Multiple Subjects", 2, false],
    ["Subject", 0, true],
    ["Subject", 1, false],
    ["Scenario", 0, false],
    ["romance", 0, false],
  ])("asks again for a %s card with %i recorded: %s", (tag, recorded, again) => {
    expect(sheetShortfall({ ...card, tags: [tag] }, recorded) !== null).toBe(again);
  });
});
