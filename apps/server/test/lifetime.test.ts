import { expect, it, vi } from "vitest";
import { fakeUpstream } from "./fake-upstream.ts";
import { CLOCK, ownerHeaders, PICK_SEED, testApp } from "./helpers.ts";

const body = JSON.stringify({
  model: "m",
  clock: CLOCK,
  pickSeed: PICK_SEED,
  messages: [{ role: "user", content: "hi" }],
});

/** A chat whose body arrives in `parts`, `gapMs` apart, without a declared length. */
function upload(parts: string[], gapMs: number) {
  const cancelled = vi.fn();
  const waiting = [...parts];
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const part = waiting.shift();
      if (part === undefined) return controller.close();
      await Bun.sleep(gapMs);
      controller.enqueue(new TextEncoder().encode(part));
    },
    cancel: cancelled,
  });
  const init = { method: "POST", headers: ownerHeaders(), body: stream, duplex: "half" };
  return { request: new Request("http://app.test/api/chat", init as RequestInit), cancelled };
}

it("lifts the runtime's idle timeout from the request a chat arrived with", async () => {
  const onStreamingRequest = vi.fn();
  const { app } = testApp({ fetch: fakeUpstream({ chunks: ["a"] }).fetch, onStreamingRequest });
  const { request } = upload([body.slice(0, 10), body.slice(10)], 1);
  const response = await app.fetch(request);
  expect(response.status).toBe(200);
  await response.text();
  expect(onStreamingRequest).toHaveBeenCalledWith(request);
});

it.each([
  ["trickles past its deadline", Array.from(body), 40, 408],
  ["outgrows the limit", Array.from({ length: 10 }, () => "x".repeat(1024 * 1024)), 0, 413],
])("stops reading an upload that %s", async (_case, parts, gapMs, status) => {
  const { app } = testApp({}, { requestTimeoutMs: status === 408 ? 100 : 60_000 });
  const { request, cancelled } = upload(parts, gapMs);
  expect((await app.fetch(request)).status).toBe(status);
  expect(cancelled).toHaveBeenCalledOnce();
});
