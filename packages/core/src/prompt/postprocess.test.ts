import { describe, expect, it } from "vitest";
import type { Assembly, PromptMessage } from "./assemble.ts";
import { fitPrompt } from "./budget.ts";
import { fitProcessed } from "./postprocess.ts";

type Mode = Parameters<typeof fitProcessed>[0]["mode"];

const block = (content: string): PromptMessage => ({
  role: "system",
  content,
  source: { kind: "block", id: "main" },
});
const turns = (...contents: string[]): PromptMessage[] =>
  contents.map((line, index) => {
    const [role = "", content = ""] = line.split(": ");
    return {
      role: role === "user" ? "user" : "assistant",
      content,
      source: { kind: "history", index },
    };
  });

const assembly = (
  fixed: string[],
  history: PromptMessage[],
  { examples = [] as string[], note = "" } = {},
): Assembly => ({
  lorebook: null,
  lorebookState: null,
  segments: [
    ...fixed.map((content) => ({ kind: "fixed" as const, message: block(content) })),
    { kind: "examples", blocks: examples.map((content) => [block(content)]) },
    {
      kind: "history",
      turns: history,
      continues: false,
      injections: note === "" ? [] : [{ depth: 1, message: block(note) }],
    },
  ],
});

const fitTo = (input: Assembly, mode: Mode, budget = 10_000) =>
  fitProcessed({
    assembly: input,
    mode,
    budget,
    count: (message) => message.content.length,
    priming: 0,
    calibration: 1,
    names: { user: "Aria", char: "Mara" },
  });
const lines = (fitted: ReturnType<typeof fitTo>) =>
  fitted.ok ? fitted.messages.map(({ role, content }) => `${role}: ${content}`) : null;

describe("the shapes a provider asks for", () => {
  const prompt = assembly(
    ["Main.", "Persona."],
    turns("assistant: Welcome.", "user: Hi.", "assistant: Sit.", "user: Now?"),
    { note: "Stay tense." },
  );

  it.each<[Mode, string[]]>([
    [
      "none",
      [
        "system: Main.",
        "system: Persona.",
        "assistant: Welcome.",
        "user: Hi.",
        "assistant: Sit.",
        "system: Stay tense.",
        "user: Now?",
      ],
    ],
    [
      "merge",
      [
        "system: Main.\n\nPersona.",
        "assistant: Welcome.",
        "user: Hi.",
        "assistant: Sit.",
        "system: Stay tense.",
        "user: Now?",
      ],
    ],
    [
      "semiStrict",
      [
        "system: Main.\n\nPersona.",
        "assistant: Welcome.",
        "user: Hi.",
        "assistant: Sit.",
        "user: Stay tense.\n\nNow?",
      ],
    ],
    [
      "strict",
      [
        "system: Main.\n\nPersona.",
        "user: Continue the scene from the context above.",
        "assistant: Welcome.",
        "user: Hi.",
        "assistant: Sit.",
        "user: Stay tense.\n\nNow?",
      ],
    ],
    [
      "single",
      [
        "user: Main.\n\nPersona.\n\nMara: Welcome.\n\nAria: Hi.\n\nMara: Sit.\n\nStay tense.\n\nAria: Now?",
      ],
    ],
  ])("%s", (mode, expected) => {
    expect(lines(fitTo(prompt, mode))).toEqual(expected);
  });

  it("keeps the sources of what it joined", () => {
    const fitted = fitTo(prompt, "semiStrict");
    expect(fitted.ok && fitted.messages.at(-1)).toMatchObject({
      source: { kind: "block" },
      merged: [{ kind: "history", index: 3 }],
    });
  });

  it("opens a strict chat without any turn on a user message", () => {
    expect(lines(fitTo(assembly(["Main."], []), "strict"))?.[1]).toMatch(/^user: /);
  });

  it("names each speaker of a single message once", () => {
    const [past, prefixed] = turns("assistant: Aye.", "user: Alice: Hello.") as [
      PromptMessage,
      PromptMessage,
    ];
    const named = [
      { ...past, historySpeaker: { name: "Old Captain", prefixed: false } },
      { ...prefixed, content: "Alice: Hello.", historySpeaker: { name: "Alice", prefixed: true } },
    ];
    expect(lines(fitTo(assembly([], named), "single"))).toEqual([
      "user: Old Captain: Aye.\n\nAlice: Hello.",
    ]);
  });
});

describe("fitting what the shape adds", () => {
  const chat = turns(
    ...Array.from({ length: 10 }, (_, i) => `${i % 2 === 0 ? "user" : "mara"}: ${"x".repeat(10)}`),
  );
  const example = "e".repeat(30);

  it("drops examples, then turns, once the names no longer fit", () => {
    const prompt = assembly(["Main."], chat, { examples: [example, example] });
    const plain = 5 + 100 + 60;
    const single = 5 + 10 * (2 + 6 + 10);
    const kept = (budget: number) => {
      const fitted = fitTo(prompt, "single", budget);
      if (!fitted.ok) return null;
      expect(fitted.estimate).toBeLessThanOrEqual(budget);
      return [fitted.examples.sent, fitted.history.sent];
    };
    expect(fitTo(prompt, "none", plain)).toMatchObject({ history: { sent: 10 } });
    expect(kept(single + 32)).toEqual([1, 10]);
    expect(kept(single)).toEqual([0, 10]);
    expect(kept(plain)?.[0]).toBe(0);
    expect(kept(plain)?.[1]).toBeLessThan(10);
    expect(kept(5 + 18)).toEqual([0, 1]);
    expect(kept(5 + 17)).toBeNull();
  });

  it("finds a longer strict opening when the latest reply alone does not fit", () => {
    const prompt = assembly([], turns(`user: ${"x".repeat(30)}`, "mara: y", "user: u", "mara: a"));
    expect(lines(fitTo(prompt, "strict", 10))).toEqual(["user: u", "assistant: a"]);
  });

  it("counts a long history in few trials", () => {
    const size = 8_192;
    let calls = 0;
    const input = {
      assembly: assembly(["Fixed."], turns(...Array.from({ length: size }, () => "user: x"))),
      budget: 2 * size,
      count: ({ content }: { content: string }) => {
        calls += 1;
        return content.length > 100 ? 3 * size : 1;
      },
      priming: 0,
      calibration: 1,
      names: { user: "Aria", char: "Mara" },
    };
    expect(fitPrompt(input)).toMatchObject({ history: { sent: size } });
    calls = 0;
    expect(fitProcessed({ ...input, mode: "single" }).ok).toBe(true);
    expect(calls).toBeLessThan(50);
  });
});
