import { expect, it } from "vitest";
import { callAccountingSchema, MAX_CALL_RECORDS } from "./usage.ts";

const record = {
  id: "00000000-0000-4000-8000-000000000001",
  purpose: "narration",
  model: "m",
  status: "completed",
  usage: { inputTokens: 0 },
};
const accepted = (...calls: object[]) =>
  callAccountingSchema.safeParse({ calls, truncated: false }).success;

it("a call's receipt is bounded and carries counts only, never content", () => {
  expect(accepted(...Array(MAX_CALL_RECORDS).fill(record))).toBe(true);
  expect(accepted(...Array(MAX_CALL_RECORDS + 1).fill(record))).toBe(false);
  for (const change of [
    { prompt: "private" },
    { finishReason: "private" },
    { usage: { text: "private" } },
    { usage: { inputTokens: -1 } },
  ])
    expect(accepted({ ...record, ...change })).toBe(false);
});
