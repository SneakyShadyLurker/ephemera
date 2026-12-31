import { describe, expect, it } from "vitest";
import { textLength } from "../card/limits.ts";
import { clipTailToTokens, estimateTokens } from "../tokens.ts";
import { SCENE_LIMITS } from "./limits.ts";
import { sceneRequestSchema } from "./schema.ts";
import { sceneExcerpt, sceneSource } from "./source.ts";

const NAMES = { user: "Rowan", char: "Ava" };
const turn = (role: "user" | "assistant", content: string) => ({ role, content });

it("clipTailToTokens keeps the end of a text, cut at a code point", () => {
  expect(clipTailToTokens("abcdefghij", 2)).toBe("cdefghij");
  // "é" is two UTF-8 bytes, the emoji four (a surrogate pair).
  expect(clipTailToTokens("é🌊é🌊é🌊", 2)).toBe("é🌊");
});

describe("sceneExcerpt", () => {
  it("names each speaker, oldest first", () => {
    const turns = [
      turn("assistant", "The lamp hums."),
      { ...turn("user", "Hi."), name: "Kit" },
      turn("user", "I climb up."),
    ];
    expect(sceneExcerpt(turns, NAMES)).toBe(
      "Ava: The lamp hums.\n\nKit: Hi.\n\nRowan: I climb up.",
    );
  });

  it("keeps the newest turns within the token budget", () => {
    const turns = Array.from({ length: 6 }, (_, i) => turn("assistant", `${i}`.repeat(30)));
    // Each line is "Ava: " and 30 digits, 35 bytes; with separators, three lines are 109 bytes.
    const excerpt = sceneExcerpt(turns, NAMES, { excerptTokens: 28, excerptTurns: 40 });
    expect(excerpt.split("\n\n").map((line) => line.slice(5, 6))).toEqual(["3", "4", "5"]);
  });

  it("keeps the end of a newest turn that alone passes the budget, where its latest state is", () => {
    const long = `${"She talks about the harbour. ".repeat(2_000)}She takes off her coat.`;
    const excerpt = sceneExcerpt([turn("user", "Earlier."), turn("assistant", long)], NAMES);
    expect(excerpt.startsWith("Ava: ")).toBe(true);
    expect(excerpt.endsWith("She takes off her coat.")).toBe(true);
    expect(estimateTokens(excerpt)).toBeLessThanOrEqual(SCENE_LIMITS.excerptTokens);
  });
});

describe("sceneSource", () => {
  const card = { description: "Ava is a tall lighthouse keeper.", firstMessage: "" };
  const source = (input: Partial<Parameters<typeof sceneSource>[0]>) =>
    sceneSource({ kind: "subject", card, excerpt: "Ava: Hello.", names: NAMES, ...input });

  it("holds the notes, the people, the persona's looks, the excerpt and the passage in order", () => {
    const text = source({
      people: "Ilse: red dress.",
      persona:
        "<backgroundstory>Born in Oslo.</backgroundstory>\n<appearance>Fair skin.</appearance>",
      passage: " She lights the lamp. ",
    });
    const blocks = [...text.matchAll(/<(\w+)>\n([\s\S]*?)\n<\/\1>/g)].map((match) => match[1]);
    expect(blocks).toEqual(["notes", "people", "persona", "excerpt", "passage"]);
    expect(text).toContain("tall lighthouse keeper");
    expect(text).toContain("<persona>\nFair skin.\n</persona>");
    expect(text).not.toContain("Oslo");
    expect(text).toContain("<passage>\nShe lights the lamp.\n</passage>");
  });

  it("leaves out empty blocks", () => {
    expect(
      source({ card: { description: "", firstMessage: "" }, people: "", persona: " " }),
    ).not.toMatch(/<(notes|people|persona|passage)>/);
  });

  it("cuts the notes first, then the people, and never the excerpt or the passage", () => {
    const long = "Copper hair. ".repeat(20_000);
    const excerpt = `Ava: ${"x".repeat(SCENE_LIMITS.sourceLength / 2)}`;
    const text = source({
      card: { ...card, description: long },
      people: long,
      excerpt,
      passage: "She lights it.",
    });
    expect(textLength(text)).toBeLessThanOrEqual(SCENE_LIMITS.sourceLength);
    expect(text).not.toContain("<notes>");
    expect(text).toContain("<people>\nCopper hair.");
    expect(text.endsWith(`\n${excerpt}\n</excerpt>\n\n<passage>\nShe lights it.\n</passage>`)).toBe(
      true,
    );
  });
});

it("a scene request names a person for a portrait alone, and focuses no photo", () => {
  const accepts = (extra: object) =>
    sceneRequestSchema.safeParse({
      model: "m",
      characterId: crypto.randomUUID(),
      picture: crypto.randomUUID(),
      kind: "subject",
      source: "Ava: Hi.",
      ...extra,
    }).success;
  expect(accepts({ photo: "selfie" })).toBe(true);
  expect(accepts({ focus: "person", person: "Nell" })).toBe(true);
  expect(accepts({ focus: "passage", photo: "selfie" })).toBe(false);
  expect(accepts({ focus: "person" })).toBe(false);
  expect(accepts({ person: "Nell" })).toBe(false);
});
