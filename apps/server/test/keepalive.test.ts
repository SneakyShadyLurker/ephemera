import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEADLINE_GRACE_MS, KEEPALIVE_INTERVAL_MS, withKeepalive } from "../src/keepalive.ts";
import { fakeUpstream } from "./fake-upstream.ts";
import { CLOCK, PICK_SEED, postJson, testApp } from "./helpers.ts";

const encoder = new TextEncoder();
const FRAME = "\n";
const reason = new DOMException("the request's lifetime passed", "TimeoutError");

/** A stream the test writes, kept alive with `FRAME` until its `deadline`. */
function kept() {
  let source: ReadableStreamDefaultController<Uint8Array> | undefined;
  const cancelled = vi.fn();
  const deadline = new AbortController();
  const response = withKeepalive(
    new Response(
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          source = controller;
        },
        cancel: cancelled,
      }),
    ),
    deadline.signal,
    encoder.encode(FRAME),
  );
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  return {
    deadline,
    cancelled,
    reader,
    write: (text: string) => source?.enqueue(encoder.encode(text)),
    close: () => source?.close(),
    read: async () => new TextDecoder().decode((await reader.read()).value),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

it("a silent chat stream gets comment frames, and none once it ended", async () => {
  const upstream = fakeUpstream({ chunks: ["Hello"], delayMs: 2 * KEEPALIVE_INTERVAL_MS + 5_000 });
  const { app } = testApp({ fetch: upstream.fetch });
  const request = {
    model: "fake-model",
    clock: CLOCK,
    pickSeed: PICK_SEED,
    messages: [{ role: "user", content: "Hi" }],
  };
  const reading = (await app.request("/api/chat", postJson(request))).text();
  let body: string | undefined;
  void reading.then((text) => {
    body = text;
  });
  while (body === undefined) {
    await vi.advanceTimersByTimeAsync(1_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  expect(body.split(": keep-alive\n\n")).toHaveLength(3);
  expect(body).toContain('"delta":"Hello"');
  expect(body.endsWith("data: [DONE]\n\n")).toBe(true);
});

it("a silent stream gets frames until it is cancelled", async () => {
  const { read, reader, cancelled } = kept();
  const frame = read();
  await vi.advanceTimersByTimeAsync(KEEPALIVE_INTERVAL_MS);
  expect(await frame).toBe(FRAME);
  await reader.cancel();
  expect(cancelled).toHaveBeenCalledOnce();
});

it("past its deadline a stream may still say how it ended", async () => {
  const { read, reader, deadline, write, close } = kept();
  deadline.abort(reason);
  write("aborted");
  close();
  expect(await read()).toBe("aborted");
  expect((await reader.read()).done).toBe(true);
});

it("a stream that neither ends nor is read is broken off at its deadline", async () => {
  const silent = kept();
  silent.deadline.abort(reason);
  const failed = expect(silent.reader.read()).rejects.toBe(reason);
  await vi.advanceTimersByTimeAsync(DEADLINE_GRACE_MS);
  await failed;

  const stalled = kept();
  for (const text of ["one", "two", "three"]) stalled.write(text);
  await vi.advanceTimersByTimeAsync(3 * KEEPALIVE_INTERVAL_MS);
  stalled.deadline.abort(reason);
  await expect(stalled.reader.read()).rejects.toBe(reason);
  expect(stalled.cancelled).toHaveBeenCalledOnce();
});
