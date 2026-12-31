import { describe, expect, it } from "vitest";
import { BOUNDARY_BYTES_PER_TOKEN } from "../tokens.ts";
import type { Assembly, PromptMessage } from "./assemble.ts";
import {
  calibrationRatio,
  DEFAULT_REPLY_RESERVE,
  type FitInput,
  fitPrompt,
  replyReserve,
} from "./budget.ts";

const system = (content: string): PromptMessage => ({
  role: "system",
  content,
  source: { kind: "block", id: "main" },
});
/** A user turn of `size` tokens by the estimate that sets block boundaries, four characters each. */
const turn = (size: number, index: number): PromptMessage => ({
  role: "user",
  content: String(index % 10).repeat(size * BOUNDARY_BYTES_PER_TOKEN - "user".length),
  source: { kind: "history", index },
});

/** 10 characters fixed, 5 at depth 2, two examples of 20 and the turns. */
const assembly = (sizes: number[], fixed = 10): Assembly => ({
  lorebook: null,
  lorebookState: null,
  segments: [
    { kind: "fixed", message: system("m".repeat(fixed)) },
    { kind: "examples", blocks: [[system("e".repeat(20))], [system("f".repeat(20))]] },
    {
      kind: "history",
      turns: sizes.map(turn),
      continues: false,
      injections: [{ depth: 2, message: system("i".repeat(5)) }],
    },
  ],
});

/** One token a character; turns of 10 take 36 and, in blocks of 25, start one at 0, 3 and 5. */
const SIX = [10, 10, 10, 10, 10, 10];
const fitTo = (budget: number, options: Partial<FitInput> = {}) =>
  fitPrompt({
    assembly: assembly(SIX),
    budget,
    count: (message) => message.content.length,
    priming: 0,
    calibration: 1,
    blockTokens: 25,
    ...options,
  });
const ALL_TURNS = 10 + 5 + 6 * 36;

it("reserves the preset's reply length, or a default within a quarter of the window", () => {
  expect([
    replyReserve(800, 100_000),
    replyReserve(null, 100_000),
    replyReserve(null, 4_096),
  ]).toEqual([800, DEFAULT_REPLY_RESERVE, 1_024]);
});

it("trusts the model's own count within bounds", () => {
  expect([
    calibrationRatio(150, 100),
    calibrationRatio(1_000, 100),
    calibrationRatio(10, 100),
    calibrationRatio(100, 0),
  ]).toEqual([1.5, 2, 0.5, 1]);
});

describe("fitting a prompt", () => {
  it("sends everything that fits, priming and calibration counted", () => {
    const whole = (ALL_TURNS + 40 + 3) * 2;
    const options = { priming: 3, calibration: 2 };
    expect(fitTo(whole, options)).toMatchObject({
      estimate: whole,
      priming: 6,
      history: { sent: 6, total: 6 },
      examples: { sent: 2, total: 2 },
    });
    expect(fitTo(whole - 1, options)).toMatchObject({
      history: { sent: 6 },
      examples: { sent: 1 },
    });
  });

  it("drops the oldest turns once the examples are gone, keeping what sits in the chat", () => {
    const fitted = fitTo(ALL_TURNS - 1);
    if (!fitted.ok) throw new Error("expected a fit");
    expect(fitted).toMatchObject({ history: { sent: 3 }, examples: { sent: 0 } });
    expect(fitted.messages.map(({ content }) => content[0])).toEqual(["m", "3", "i", "4", "5"]);
  });

  it("refuses when the fixed blocks and the latest turn alone do not fit", () => {
    const least = 10 + 5 + 36;
    expect(fitTo(least)).toMatchObject({ ok: true, history: { sent: 1 } });
    expect(fitTo(least - 1)).toEqual({ ok: false, reason: "prompt_too_long", estimate: least });
  });
});

describe("where a trimmed history starts", () => {
  const start = (sizes: number[], budget: number, options: Partial<FitInput> = {}, fixed = 10) => {
    const fitted = fitTo(budget, { assembly: assembly(sizes, fixed), ...options });
    if (!fitted.ok) throw new Error("expected a fit");
    return fitted.history.total - fitted.history.sent;
  };

  it("is a block's start whatever else in the prompt grows or is counted anew", () => {
    const starts = new Set<number>();
    for (let budget = 10 + 5 + 36; budget <= ALL_TURNS; budget += 1) {
      starts.add(start(SIX, budget));
      starts.add(start(SIX, budget + 30, {}, 40));
      starts.add(start(SIX, 2 * budget, { calibration: 2 }));
    }
    expect([...starts].sort()).toEqual([0, 3, 5]);
  });

  it("stays put as the chat grows, moving on only when the turns no longer fit", () => {
    const sizes = Array.from({ length: 40 }, (_, index) => ((index * 7) % 13) + 3);
    const starts = sizes.map((_, index) => start(sizes.slice(0, index + 1), 400));
    expect(starts).toEqual(starts.toSorted((a, b) => a - b));
    const moves = new Set(starts).size - 1;
    expect(moves).toBeGreaterThan(3);
    expect(moves).toBeLessThan(sizes.length / 2);
  });

  it("falls back to single turns inside a block larger than the room for history", () => {
    expect(fitTo(10 + 5 + 4 * 36, { blockTokens: 100 })).toMatchObject({
      trimming: "blocks-fallback",
      history: { sent: 4 },
    });
  });
});
