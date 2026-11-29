import type { StoredCharacter } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { entityError } from "../../api.ts";
import { SignedOut } from "../../signin/signin.ts";
import { createCardRead } from "./read.ts";

const ID = "3f0c1a52-6a1e-4c58-9d0e-0b1a2c3d4e5f";
/** Only its identity matters here: the read hands back what the request answered. */
const STORED = { id: ID, revision: 3 } as unknown as StoredCharacter;

/** A request that answers when told to, or rejects when its signal aborts. */
function pendingRequest() {
  const sent: { signal: AbortSignal; answer: (stored: StoredCharacter) => void }[] = [];
  const fetch = (_id: string, signal: AbortSignal) =>
    new Promise<StoredCharacter>((resolve, reject) => {
      sent.push({ signal, answer: resolve });
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  return { sent, fetch };
}

describe("the collection rework's card read", () => {
  it("answers the stored character, and null for one that is gone", async () => {
    const never = () => new AbortController().signal;
    await expect(createCardRead(async () => STORED, never)(ID, never())).resolves.toBe(STORED);
    await expect(
      createCardRead(async () => {
        throw entityError(404);
      }, never)(ID, never()),
    ).resolves.toBeNull();
  });

  it("tries once: an outage and a sign-in refusal reach the run as they are", async () => {
    const never = () => new AbortController().signal;
    let calls = 0;
    const outage = createCardRead(async () => {
      calls++;
      throw entityError(503);
    }, never);
    await expect(outage(ID, never())).rejects.toThrow("unavailable");
    expect(calls).toBe(1);
    const refused = createCardRead(async () => {
      throw new SignedOut(true);
    }, never);
    await expect(refused(ID, never())).rejects.toBeInstanceOf(SignedOut);
  });

  it("its deadline ends its own request and no other reader's", async () => {
    const { sent, fetch } = pendingRequest();
    const expiry = new AbortController();
    const read = createCardRead(fetch, () => expiry.signal);
    const stalled = read(ID, new AbortController().signal);
    // A sheet loading the same character at the same time, under its own signal.
    const sheet = fetch(ID, new AbortController().signal);
    expiry.abort(new DOMException("The read took too long", "TimeoutError"));
    await expect(stalled).rejects.toMatchObject({ name: "TimeoutError" });
    expect(sent.map((request) => request.signal.aborted)).toEqual([true, false]);
    sent[1]?.answer(STORED);
    await expect(sheet).resolves.toBe(STORED);
  });

  it("Stop ends the request as the deadline does", async () => {
    const { sent, fetch } = pendingRequest();
    const stop = new AbortController();
    const stalled = createCardRead(fetch, () => new AbortController().signal)(ID, stop.signal);
    stop.abort();
    await expect(stalled).rejects.toBeDefined();
    expect(sent[0]?.signal.aborted).toBe(true);
  });
});
