import type { CallAccounting, ReworkEvent } from "@ephemera/core";
import { afterEach, describe, expect, it } from "vitest";
import { chatStore } from "./chat/session.ts";
import { SignedOut } from "./signin/signin.ts";
import { trackedStream } from "./tracked-stream.ts";

const request = { model: "m" };
const receipt: CallAccounting = {
  calls: ["failed", "completed"].map((status) => ({
    id: crypto.randomUUID(),
    purpose: "rework",
    model: "m",
    status: status === "failed" ? "failed" : "completed",
    usage: { inputTokens: 7 },
  })),
  truncated: false,
};
const usage = () => chatStore.getState().usage;
const open = (events: ReworkEvent[]) =>
  trackedStream("rework", async () =>
    (async function* () {
      yield* events;
    })(),
  );

describe("creator and rework stream accounting", () => {
  afterEach(() => chatStore.getState().clear());
  it("uses the terminal receipt for all attempts without keeping stream content", async () => {
    const stream = await open([
      { type: "delta", text: "Rejected text" },
      { type: "reset" },
      { type: "result", problems: [], accounting: receipt },
    ])(request, new AbortController().signal);
    expect(usage().running).toHaveLength(1);
    for await (const _event of stream) {
      /* consume */
    }
    expect(usage().running).toHaveLength(0);
    expect(usage().calls.map((call) => call.record)).toEqual(receipt.calls);
    expect(JSON.stringify(usage())).not.toContain("Rejected text");
  });
  it("skips pre-call refusals and authentication redirects", async () => {
    const signal = new AbortController().signal;
    await expect(
      trackedStream("creator.card", async () => {
        throw new SignedOut();
      })(request, signal),
    ).rejects.toBeInstanceOf(SignedOut);
    await expect(
      trackedStream("creator.art", async (_request, _signal, receive) => {
        receive({ calls: [], truncated: false });
        throw new Error("pre-call");
      })(request, signal),
    ).rejects.toThrow("pre-call");
    expect(usage()).toMatchObject({ running: [], calls: [] });
  });
  it("records a lost stream or Stop once, and ignores receipts after Clear", async () => {
    const controller = new AbortController();
    const stream = await open([])(request, controller.signal);
    await stream.next();
    const stopped = await open([])(request, controller.signal);
    controller.abort();
    await stopped.next();
    expect(usage().calls.map((call) => [call.unknown, call.record.status])).toEqual([
      [true, "failed"],
      [true, "aborted"],
    ]);
    const late = await open([{ type: "result", problems: [], accounting: receipt }])(
      request,
      new AbortController().signal,
    );
    chatStore.getState().clear();
    await late.next();
    expect(usage()).toMatchObject({ running: [], calls: [] });
  });
});
