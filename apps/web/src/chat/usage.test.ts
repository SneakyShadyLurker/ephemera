import type { CallAccounting, CallRecord } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { testChat } from "./store-testing.ts";
import {
  emptyUsage,
  finishUsage,
  LEDGER_LIMIT,
  receiveUsage,
  startUsage,
  sumUsage,
  unknownEnd,
} from "./usage.ts";

const request = {
  id: crypto.randomUUID(),
  generation: "first",
  model: "m",
  purpose: "narration" as const,
};
const record = (usage: CallRecord["usage"] = {}): CallRecord => ({
  id: crypto.randomUUID(),
  model: "m",
  purpose: "narration",
  status: "completed",
  usage,
});
const receipt = (...calls: CallRecord[]): CallAccounting => ({ calls, truncated: false });

describe("the tab's usage ledger", () => {
  it("counts each provider call once, a late receipt in place of an unknown end", () => {
    const unknown = finishUsage(startUsage(emptyUsage(), request), request, "aborted");
    expect(unknown.calls).toMatchObject([{ unknown: true, record: { status: "aborted" } }]);
    const reported = receipt(record({ inputTokens: 20 }));
    const settled = receiveUsage(unknown, request, reported);
    expect(settled.calls.map((call) => call.record)).toEqual(reported.calls);
    const again = { ...request, id: crypto.randomUUID() };
    expect(receiveUsage(settled, again, reported).calls).toEqual(settled.calls);
  });

  it("counts nothing for a request refused before the model was asked", () => {
    const running = startUsage(emptyUsage(), request);
    expect(finishUsage(running, request)).toEqual(emptyUsage());
    expect(receiveUsage(running, request, receipt()).calls).toEqual([]);
  });

  it("stays bounded and says what it left out", () => {
    const calls = Array.from({ length: LEDGER_LIMIT + 1 }, () => record());
    const ledger = receiveUsage(emptyUsage(), request, receipt(...calls));
    expect(ledger.calls).toHaveLength(LEDGER_LIMIT);
    expect(ledger.truncated).toBe(true);
  });

  it("sums only what every counted call reported", () => {
    const calls = [
      record({ inputTokens: 10, cachedTokens: 0, outputTokens: 1 }),
      record({ inputTokens: 20, cachedTokens: 0 }),
      record(),
    ];
    const { calls: counted } = receiveUsage(emptyUsage(), request, receipt(...calls));
    expect(sumUsage(counted)).toMatchObject({
      counted: 2,
      input: { value: 30, complete: true },
      cached: { value: 0, complete: true },
      output: { complete: false },
    });
  });

  it("keeps a call with the reply it was for, and drops it after a Clear", () => {
    const { state } = testChat();
    const first = state().trackUsage("cast.update", "m", "first");
    state().trackUsage("narration", "m", "second").receive(receipt(record()));
    first.receive(receipt(record()));
    expect(state().usage.calls.map((call) => call.generation)).toEqual(["first", "second"]);
    const late = state().trackUsage("memory.opening", "m");
    state().clear();
    late.receive(receipt(record()));
    late.finish("aborted");
    expect(state().usage).toEqual(emptyUsage());
  });
});

it.each([
  [{ ok: true }, {}, "completed"],
  [{ ok: false, reason: "unreachable" }, { aborted: true }, "aborted"],
  [{ ok: false, reason: "memory_failed" }, {}, "failed"],
  [{ ok: false, reason: "upstream_busy" }, {}, "failed"],
  [{ ok: false, reason: "too_large" }, {}, undefined],
  [{ ok: false, reason: "memory_failed" }, { received: true }, undefined],
] as const)("a call without a receipt that came to %j %j counts as %s", (outcome, change, end) => {
  const call = { received: false, aborted: false, failed: "memory_failed", ...change };
  expect(unknownEnd(outcome, call)).toBe(end);
});
