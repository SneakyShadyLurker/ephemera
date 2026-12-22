import { expect, it } from "vitest";
import { mapStream } from "../src/map-stream.ts";

it("settles once, as cancelled, when the reader leaves while a read is pending", async () => {
  const settled: string[] = [];
  let cancelled = false;
  const source = new ReadableStream<string>({
    cancel() {
      cancelled = true;
    },
  });
  const reader = mapStream(source, {
    chunk: (chunk) => [chunk],
    settled: (how) => settled.push(how),
  }).getReader();
  const turn = () => new Promise((resolve) => setTimeout(resolve, 5));
  const pending = reader.read();
  await turn();
  await reader.cancel();
  await pending;
  await turn();
  expect(cancelled).toBe(true);
  expect(settled).toEqual(["cancelled"]);
});
