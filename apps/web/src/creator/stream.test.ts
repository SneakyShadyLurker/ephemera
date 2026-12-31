import { creatorCardEventSchema, encodeArtFrame } from "@ephemera/core";
import { expect, it, vi } from "vitest";
import { artEvents, CreatorStreamError, readEvents } from "./stream.ts";

/** A body that arrives in exactly these pieces. */
const body = (...pieces: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(piece);
      controller.close();
    },
  });
async function all<Event>(events: AsyncIterable<Event>) {
  const seen: Event[] = [];
  for await (const event of events) seen.push(event);
  return seen;
}
const bytes = (text: string) => new TextEncoder().encode(text);
const read = (text: string) => all(readEvents(body(bytes(text)), creatorCardEventSchema));

it("reads events across any split, past keepalive lines", async () => {
  const event = { type: "delta", text: "Ada sagte: „Grüß dich.“" };
  const wire = bytes(`\n${JSON.stringify(event)}\n\n{"type":"thinking"}\n`);
  const single = body(...Array.from(wire, (byte) => Uint8Array.of(byte)));
  expect(await all(readEvents(single, creatorCardEventSchema))).toEqual([
    event,
    { type: "thinking" },
  ]);
});

it.each([
  ["a line that is not JSON", "not json\n"],
  ["an event the schema refuses", '{"type":"delta","text":3}\n'],
  ["a body cut mid-line", '{"type":"delta","te'],
])("fails on %s", async (_, text) => {
  await expect(read(text)).rejects.toBeInstanceOf(CreatorStreamError);
});

it("fails a malformed art stream, and cancels one that is left early", async () => {
  const malformed = new Response(Uint8Array.of(2, 0, 0));
  await expect(all(artEvents(malformed))).rejects.toBeInstanceOf(CreatorStreamError);
  const cancel = vi.fn();
  const frame = encodeArtFrame({ type: "progress", phase: "sending", value: 0, max: 4 });
  const open = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(frame),
    cancel,
  });
  for await (const _ of artEvents(new Response(open))) break;
  expect(cancel).toHaveBeenCalledOnce();
});
