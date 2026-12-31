import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { heldStream, RETRY_DELAYS_MS, type Reattached, SILENCE_MS } from "./held-stream.ts";
import { fakePage } from "./page-testing.ts";

const DONE = "data: [DONE]\n\n";
const encoder = new TextEncoder();

/** A connection that delivers `chunks`, then closes, breaks off, or stays open and silent. */
function connection(chunks: string[], end: "close" | "break" | "silent" = "close") {
  const cancelled = vi.fn();
  const queue = [...chunks];
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = queue.shift();
      if (chunk !== undefined) controller.enqueue(encoder.encode(chunk));
      else if (end === "close") controller.close();
      else if (end === "break") controller.error(new TypeError("body broke"));
      else return new Promise<void>(() => {});
    },
    cancel: cancelled,
  });
  return { stream, cancelled };
}

type Attach = (offset: number, signal: AbortSignal) => Promise<Reattached>;
const unreachable = () => Promise.reject(new TypeError("no answer"));

/** Reads `first` as a held reply; `reading` settles with its text. */
function open(
  first: ReadableStream<Uint8Array>,
  attach: Attach,
  { held = true, signal = new AbortController().signal } = {},
) {
  const reconnecting: boolean[] = [];
  const attached = vi.fn<Attach>(attach);
  const stream = heldStream(first, signal, {
    attach: attached,
    onReconnecting: (lost) => reconnecting.push(lost),
    silence: held ? SILENCE_MS : undefined,
  });
  return {
    reading: new Response(stream).text(),
    reconnecting,
    attached,
    offsets: () => attached.mock.calls.map(([offset]) => offset),
  };
}

let page: ReturnType<typeof fakePage>;
beforeEach(() => {
  vi.useFakeTimers();
  page = fakePage();
});
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a held reply", () => {
  it("passes through when its last frame arrived, in however many pieces", async () => {
    const chunks = ["data: 1\n\n", "data: [DO", "NE]", "\n", "\n"];
    const { reading, attached } = open(connection(chunks).stream, unreachable);
    expect(await reading).toBe(chunks.join(""));
    expect(attached).not.toHaveBeenCalled();
  });

  it("is read on from the byte each connection stopped at", async () => {
    // Bytes, not characters: "é" is two.
    const rest = [connection(["bb"], "break"), connection(["c"]), connection([DONE])];
    const { reading, offsets, reconnecting } = open(
      connection(["é"], "break").stream,
      async () => rest.shift()?.stream ?? "gone",
    );
    expect(await reading).toBe(`ébbc${DONE}`);
    expect(offsets()).toEqual([2, 4, 5]);
    expect(reconnecting).toEqual([]);
  });

  it("ends as its body did once the server sent it whole or holds it no longer", async () => {
    const cut = () => connection(["data: 1\n\n"], "break").stream;
    expect(await open(cut(), async () => "complete").reading).toBe("data: 1\n\n");
    await expect(open(cut(), async () => "gone").reading).rejects.toThrow("body broke");
  });

  it("in view, is asked for after each wait, then given up", async () => {
    const { reading, attached, reconnecting } = open(
      connection(["a"], "break").stream,
      unreachable,
    );
    const failed = expect(reading).rejects.toThrow("body broke");
    await vi.advanceTimersByTimeAsync(0);
    expect(reconnecting).toEqual([true]);
    await vi.runAllTimersAsync();
    await failed;
    expect(attached).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length + 1);
    expect(reconnecting).toEqual([true, false]);
  });

  it("in the background, is asked for as long as it takes, and at once on return", async () => {
    page.set("hidden");
    let reachable = false;
    const { reading, attached, reconnecting } = open(connection(["a"], "break").stream, async () =>
      reachable ? connection([DONE]).stream : unreachable(),
    );
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const tried = attached.mock.calls.length;
    expect(tried).toBeGreaterThan(RETRY_DELAYS_MS.length + 1);
    reachable = true;
    page.set("visible");
    expect(await reading).toBe(`a${DONE}`);
    expect(attached).toHaveBeenCalledTimes(tried + 1);
    // Nobody was looking: nothing was said.
    expect(reconnecting).toEqual([]);
  });

  it("a try still unanswered when the page comes back is dropped and repeated at once", async () => {
    page.set("hidden");
    const signals: AbortSignal[] = [];
    const { reading } = open(connection(["a"], "break").stream, async (_, signal) => {
      signals.push(signal);
      if (signals.length > 1) return connection(["b", DONE]).stream;
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    });
    await vi.advanceTimersByTimeAsync(0);
    page.set("visible");
    expect(await reading).toBe(`ab${DONE}`);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  });

  it("is no longer asked for once it is stopped", async () => {
    const stop = new AbortController();
    const { reading, attached } = open(connection(["a"], "break").stream, unreachable, {
      signal: stop.signal,
    });
    const failed = expect(reading).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    stop.abort();
    await failed;
    expect(attached).toHaveBeenCalledTimes(1);
  });
});

describe("a connection that says nothing", () => {
  it("is dropped after a while, or a moment after the page came back, and the reply read on", async () => {
    for (const away of [false, true]) {
      const first = connection(["a"], "silent");
      const { reading, attached } = open(first.stream, async () => connection(["b", DONE]).stream);
      await vi.advanceTimersByTimeAsync(10_000);
      if (away) {
        page.set("hidden");
        page.set("visible");
      }
      const wait = away ? SILENCE_MS.returned : SILENCE_MS.stalled - 10_000;
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(attached).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await reading).toBe(`ab${DONE}`);
      expect(first.cancelled).toHaveBeenCalledOnce();
    }
  });

  it("is kept while the server's keepalive frames arrive, and for a reply that is not held", async () => {
    for (const held of [true, false]) {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      const { reading, attached } = open(readable, unreachable, { held });
      for (let frame = 0; frame < 6; frame++) {
        await vi.advanceTimersByTimeAsync(held ? 20_000 : 600_000);
        page.set("hidden");
        page.set("visible");
        void writer.write(encoder.encode(": keep-alive\n\n"));
      }
      void writer.write(encoder.encode(DONE));
      void writer.close();
      expect(await reading).toContain(DONE);
      expect(attached).not.toHaveBeenCalled();
    }
  });
});
