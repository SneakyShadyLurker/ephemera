import type { StoredCharacter } from "@ephemera/core";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { entityError } from "../../api.ts";
import { characterQuery } from "../../characters/queries.ts";
import { createCardRead } from "./read.ts";

const ID = "3f0c1a52-6a1e-4c58-9d0e-0b1a2c3d4e5f";
/** Only its identity matters here: the read hands back what the request answered. */
const STORED = { id: ID, revision: 3 } as unknown as StoredCharacter;

afterEach(() => {
  vi.useRealTimers();
});

describe("the collection rework's card read", () => {
  it("rides out a brief outage, as the character query does", async () => {
    vi.useFakeTimers();
    const answers: (() => StoredCharacter)[] = [
      () => {
        throw entityError(503);
      },
      () => STORED,
    ];
    let calls = 0;
    const read = createCardRead(new QueryClient(), async () => {
      const answer = answers[calls++];
      if (answer === undefined) throw new Error("read once too often");
      return answer();
    });
    const pending = read(ID, new AbortController().signal);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toBe(STORED);
    expect(calls).toBe(2);
  });

  it("answers null for a character that is gone, without another try", async () => {
    let calls = 0;
    const read = createCardRead(new QueryClient(), async () => {
      calls++;
      throw entityError(404);
    });
    await expect(read(ID, new AbortController().signal)).resolves.toBeNull();
    expect(calls).toBe(1);
  });

  it("cancels its own request and leaves a sheet's load of that character alone", async () => {
    const queryClient = new QueryClient();
    // The sheet's loader, still waiting for the same character.
    let answerSheet: (stored: StoredCharacter) => void = () => {};
    const sheet = queryClient.fetchQuery({
      queryKey: characterQuery(ID).queryKey,
      queryFn: () =>
        new Promise<StoredCharacter>((resolve) => {
          answerSheet = resolve;
        }),
    });
    let cancelled = false;
    const read = createCardRead(
      queryClient,
      (_id, own) =>
        new Promise<StoredCharacter>((_resolve, reject) => {
          own.addEventListener("abort", () => {
            cancelled = true;
            reject(own.reason);
          });
        }),
    );
    // Stop and the deadline end the read through the same signal.
    const stop = new AbortController();
    const pending = read(ID, stop.signal);
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(2));
    stop.abort();
    await expect(pending).rejects.toBeDefined();
    expect(cancelled).toBe(true);
    answerSheet(STORED);
    await expect(sheet).resolves.toBe(STORED);
  });
});
