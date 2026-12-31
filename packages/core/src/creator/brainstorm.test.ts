import { describe, expect, it } from "vitest";
import { cpuMs } from "../../test-fixtures/cpu.ts";
import {
  BRAINSTORM_MORE,
  type BrainstormOption,
  type BrainstormRound,
  brainstormMessages,
  brainstormReader,
  brainstormSwitchLine,
  CREATOR_LIMITS,
  creatorBrainstormRequestSchema,
  parseBrainstormAnswer,
  parseBrainstormKind,
} from "./index.ts";

const option = (n: number): BrainstormOption => ({ pitch: `Idea ${n}.`, brief: `Brief ${n}.` });
const options = (count: number) => Array.from({ length: count }, (_, i) => option(i + 1));
const line = (value: object) => JSON.stringify(value);
const TEN = options(10);

it.each([
  ["  Group\n", "group"],
  ["Not a group, a scenario.", "scenario"],
  ["subjects", null],
] as const)("reads the classifier's %j as %s", (answer, kind) => {
  expect(parseBrainstormKind(answer)).toBe(kind);
});

describe("the ideas of an answer", () => {
  it("are read live as their lines complete, each pitch once", () => {
    const reader = brainstormReader();
    const again = { pitch: "  IDEA   1. ", brief: "Another brief." };
    const text = [option(1), again, option(2)].map(line).join("\n");
    const cut = line(option(1)).length + 5;
    expect(reader.push(text.slice(0, 15))).toEqual([]);
    expect(reader.push(text.slice(15, cut))).toEqual([option(1)]);
    expect(reader.push(text.slice(cut))).toEqual([]);
    expect(reader.end()).toEqual([option(2)]);
    expect(reader.options).toEqual([option(1), option(2)]);
  });

  it.each([
    ["one object per line, the first ten of twelve", options(12).map(line).join("\n")],
    [
      "fenced and numbered lines",
      `\`\`\`json\n${TEN.map((o, i) => `${i + 1}. ${line(o)}`).join("\n")}\n\`\`\``,
    ],
    ["an array of one element per line", `[${TEN.map(line).join(",\n")}]`],
    ["a pretty-printed array in prose", `Here they are:\n${JSON.stringify(TEN, null, 2)}`],
    ["pretty-printed objects", TEN.map((o) => JSON.stringify(o, null, 2)).join("\n")],
    ["trailing commas", `[${TEN.map((o) => `${line(o).slice(0, -1)}, }`).join(",")},]`],
  ])("are ten from %s", (_, answer) => {
    expect(parseBrainstormAnswer(answer)).toEqual({ ok: true, options: TEN });
  });

  it("fall short without ten valid lines, never cutting one", () => {
    const longest = "b".repeat(CREATOR_LIMITS.descriptionLength);
    const kept = { pitch: "A pitch.", brief: longest };
    const answer = [kept, { pitch: "Too long.", brief: `${longest}b` }, { pitch: "No brief." }];
    expect(parseBrainstormAnswer(`Ideas:\n${answer.map(line).join("\n")}`)).toEqual({
      ok: false,
      options: [kept],
    });
  });

  it("are read in linear time from a line with a long blank run", () => {
    const spaced = { pitch: `a${" ".repeat(10_000)}b`, brief: "c" };
    const { result, ms } = cpuMs(() =>
      parseBrainstormAnswer(`${line(spaced)}${" ".repeat(10_000)}x`),
    );
    expect(result.ok).toBe(false);
    expect(ms).toBeLessThan(1_000);
  });
});

it("rebuilds the conversation: feedback, a change of kind, or a plain request for more", () => {
  const rounds: BrainstormRound[] = [
    { kind: "subject", options: options(2), feedback: "Keep 1." },
    { kind: "subject", options: options(1) },
    { kind: "group", options: options(1) },
  ];
  const messages = brainstormMessages("A hotel.", rounds, "group");
  expect(messages.map(({ role }) => role)).toEqual([
    "user",
    ...rounds.flatMap(() => ["assistant", "user"]),
  ]);
  expect(messages.map(({ content }) => content)).toEqual([
    "A hotel.",
    `${line(option(1))}\n${line(option(2))}`,
    "Keep 1.",
    line(option(1)),
    brainstormSwitchLine("group"),
    line(option(1)),
    BRAINSTORM_MORE,
  ]);
});

it("needs a kind once a request carries earlier lists", () => {
  const request = { description: "A mood.", model: "m", rounds: [] as object[] };
  const accepts = (extra: object) =>
    creatorBrainstormRequestSchema.safeParse({ ...request, ...extra }).success;
  const rounds = [{ kind: "subject", options: [option(1)] }];
  expect(accepts({})).toBe(true);
  expect(accepts({ rounds })).toBe(false);
  expect(accepts({ rounds, kind: "subject" })).toBe(true);
});
