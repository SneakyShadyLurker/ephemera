import { describe, expect, it } from "vitest";
import {
  ART_CONTROL_BYTES,
  ART_KEEPALIVE,
  type ArtStreamEvent,
  decodeArtFrames,
  encodeArtFrame,
} from "./art-stream.ts";
import { CREATOR_ART } from "./limits.ts";

/** Decodes the frames as they arrive in chunks of `size` bytes. */
async function read(frames: Uint8Array[], size: number) {
  const bytes = new Uint8Array(await new Blob(frames as BlobPart[]).arrayBuffer());
  async function* chunks() {
    for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
  }
  const events: ArtStreamEvent[] = [];
  for await (const event of decodeArtFrames(chunks())) events.push(event);
  return events;
}
function frame(kind: number, length: number, ...payload: number[]) {
  const bytes = new Uint8Array(5 + payload.length);
  bytes[0] = kind;
  new DataView(bytes.buffer).setUint32(1, length);
  bytes.set(payload, 5);
  return bytes;
}
const image = (index: number, bytes = 1) =>
  encodeArtFrame({ type: "image", index, png: new Uint8Array(bytes).fill(213) });

describe("binary art frames", () => {
  it("reads controls, keepalives and images across any split", async () => {
    const progress = {
      type: "progress",
      phase: "running",
      value: 3,
      max: 6,
      picture: { number: 2, of: 4 },
    } as const;
    const done = { type: "done" } as const;
    const frames = [
      ART_KEEPALIVE,
      encodeArtFrame(progress),
      image(0, 9_000),
      ART_KEEPALIVE,
      encodeArtFrame(done),
    ];
    const png = new Uint8Array(9_000).fill(213);
    for (const size of [1, 4_093]) {
      expect(await read(frames, size)).toEqual([progress, { type: "image", index: 0, png }, done]);
    }
  });

  it.each([
    ["an unknown kind", frame(3, 0)],
    ["an oversized control", frame(1, ART_CONTROL_BYTES + 1)],
    ["an oversized image", frame(2, CREATOR_ART.imageBytes + 2)],
    ["a truncated header", frame(1, 3).subarray(0, 4)],
    ["a truncated payload", frame(1, 3)],
    ["a control that is not JSON", frame(1, 1, 255)],
    ["an image past the batch", frame(2, 2, CREATOR_ART.count, 1)],
  ])("refuses %s", async (_, bytes) => {
    await expect(read([bytes], 17)).rejects.toThrow("invalid_art_stream");
  });

  it("refuses an image sent twice and a batch over its size", async () => {
    await expect(read([image(0), image(0)], 17)).rejects.toThrow("invalid_art_stream");
    const batch = [0, 1, 2, 3].map((index) => image(index, CREATOR_ART.imageBytes));
    await expect(read(batch, 65_536)).rejects.toThrow("invalid_art_stream");
  });
});
