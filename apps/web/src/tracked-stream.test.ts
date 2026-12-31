import type { CallAccounting, ReworkEvent } from "@ephemera/core";
import { afterEach, describe, expect, it } from "vitest";
import { chatStore } from "./chat/session.ts";
import { SignedOut } from "./signin/signin.ts";
import { trackedStream } from "./tracked-stream.ts";

const receipt: CallAccounting = {
  calls: (["failed", "completed"] as const).map((status) => ({
    id: crypto.randomUUID(),
    purpose: "rework",
    model: "m",
    status,
    usage: { inputTokens: 7 },
  })),
  truncated: false,
};
const usage = () => chatStore.getState().usage;

/** Reads a stream of `events`, running `before` once it is open. */
async function read(events: ReworkEvent[], before = () => {}, stop = new AbortController()) {
  const open = trackedStream("rework", async () =>
    (async function* () {
      yield* events;
    })(),
  );
  const stream = await open({ model: "m" }, stop.signal);
  before();
  for await (const _ of stream);
}

afterEach(() => chatStore.getState().clear());

describe("the usage of a streamed call", () => {
  it("is every attempt its last event reports, and none of the text", async () => {
    await read(
      [
        { type: "delta", text: "Rejected text" },
        { type: "result", problems: [], accounting: receipt },
      ],
      () => expect(usage().running).toHaveLength(1),
    );
    expect(usage().running).toEqual([]);
    expect(usage().calls.map((call) => call.record)).toEqual(receipt.calls);
    expect(JSON.stringify(usage())).not.toContain("Rejected text");
  });

  it("is unknown once for a stream lost or stopped, and nothing after a Clear", async () => {
    await read([]);
    const stop = new AbortController();
    await read([], () => stop.abort(), stop);
    expect(usage().calls.map((call) => [call.unknown, call.record.status])).toEqual([
      [true, "failed"],
      [true, "aborted"],
    ]);
    await read([{ type: "result", problems: [], accounting: receipt }], () =>
      chatStore.getState().clear(),
    );
    expect(usage()).toMatchObject({ running: [], calls: [] });
  });

  it("is nothing when the sign-in redirect answered", async () => {
    const refused = trackedStream("creator.card", async () => {
      throw new SignedOut();
    });
    await expect(refused({ model: "m" }, new AbortController().signal)).rejects.toThrow();
    expect(usage()).toMatchObject({ running: [], calls: [] });
  });
});
