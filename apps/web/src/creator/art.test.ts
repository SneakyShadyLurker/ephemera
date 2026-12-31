import { expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { tick } from "../testing.ts";
import { decodeBatch } from "./art.ts";
import { ART_EMPTY, type ArtImage, type ArtSliceState } from "./art-slice.ts";

// Sampling draws on a canvas, which only a browser has.
vi.mock("../portraits/atmosphere.ts", () => ({ sampledPixels: () => new Uint8ClampedArray(4) }));

it("closes every bitmap of a batch with it, one decoded too late included", async () => {
  const [first, second]: ArtImage[] = [new Uint8Array(1), new Uint8Array(2)];
  const store = createStore<Pick<ArtSliceState, "epoch" | "batch" | "images">>()(() => ({
    epoch: 0,
    ...ART_EMPTY,
    images: [first ?? null, null],
  }));
  const decodes: { image: ArtImage; close: () => void; finish: () => Promise<void> }[] = [];
  const decode = (image: ArtImage) => {
    const answer = Promise.withResolvers<ImageBitmap>();
    const close = vi.fn();
    const finish = async () => {
      answer.resolve({ width: 2, height: 3, close });
      await tick();
    };
    decodes.push({ image, close, finish });
    return answer.promise;
  };
  const settled: ArtImage[] = [];
  const release = decodeBatch(
    store as Parameters<typeof decodeBatch>[0],
    store.getState(),
    (image) => settled.push(image),
    decode,
  );
  await decodes[0]?.finish();
  store.setState({ images: [first ?? null, second ?? null] });
  expect(decodes.map(({ image }) => image)).toEqual([first, second]);
  expect(decodes[0]?.close).not.toHaveBeenCalled();
  release();
  await decodes[1]?.finish();
  for (const { close } of decodes) expect(close).toHaveBeenCalledOnce();
  expect(settled).toEqual([first]);
});
