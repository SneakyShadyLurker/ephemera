import { generateText, wrapLanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { expect, it } from "vitest";
import { startReasoningMiddleware } from "../src/reasoning.ts";

/** The streamed reply's side of Auto-Parse is chat.test.ts's; both read the same text alike. */
it.each([
  [["<think>pl", "an</think>\n", " A prompt."], "A prompt.", "plan"],
  [
    ["A prompt.", " <think>not reasoning</think>"],
    "A prompt. <think>not reasoning</think>",
    undefined,
  ],
  [["<think>never closed"], "", "never closed"],
])(
  "Auto-Parse reads only a leading block out of a whole reply: %j",
  async (pieces, text, reasoning) => {
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: pieces.map((piece) => ({ type: "text" as const, text: piece })),
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      },
    });
    const result = await generateText({
      model: wrapLanguageModel({ model, middleware: startReasoningMiddleware("think") }),
      prompt: "Write",
    });
    expect(result.text).toBe(text);
    expect(result.finalStep.reasoningText).toBe(reasoning);
  },
);
