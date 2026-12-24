import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { tick } from "../testing.ts";
import { decodeBatch } from "./art.ts";
import {
  ART_EMPTY,
  type ArtImage,
  type ArtSliceState,
  createArtSlice,
  type StreamArt,
} from "./art-slice.ts";

// Sampling draws on a canvas, which only a browser has.
vi.mock("../portraits/atmosphere.ts", () => ({ sampledPixels: () => new Uint8ClampedArray(4) }));

const nothing: StreamArt = async () => (async function* () {})();

/** A session showing batch 1, its decodes answered by hand. */
function setup() {
  const store = createStore<ArtSliceState>()((set, get) => ({
    epoch: 0,
    ...ART_EMPTY,
    ...createArtSlice(set, get, {
      streamArt: nothing,
      artStatus: async () => ({ state: "ready" }),
      subject: () => null,
      locked: () => false,
      register: () => () => {},
    }),
  }));
  const images = [1, 2].map((length): ArtImage => new Uint8Array(length));
  const [first = null, second = null] = images;
  const show = (batch: number, ...shown: (ArtImage | null)[]) =>
    store.setState({ batch, images: shown });
  const decodes: { image: ArtImage; close: () => void; finish: () => Promise<void> }[] = [];
  const decode = (image: ArtImage) => {
    const answer = Promise.withResolvers<ImageBitmap>();
    const close = vi.fn();
    decodes.push({
      image,
      close,
      finish: async () => {
        answer.resolve({ width: 2, height: 3, close });
        await tick();
      },
    });
    return answer.promise;
  };
  const settled: ArtImage[] = [];
  const start = () => decodeBatch(store, store.getState(), (image) => settled.push(image), decode);
  show(1, first, null);
  return { store, first, second, show, decodes, settled, start };
}

describe("a batch's bitmaps", () => {
  it("decodes each image once as it arrives and closes none until the batch is released", async () => {
    const { first, second, show, decodes, settled, start } = setup();
    const release = start();
    await decodes[0]?.finish();
    show(1, first, second);
    expect(decodes.map(({ image }) => image)).toEqual([first, second]);
    await decodes[1]?.finish();
    expect(settled).toEqual([first, second]);
    for (const { close } of decodes) expect(close).not.toHaveBeenCalled();
    release();
    for (const { close } of decodes) expect(close).toHaveBeenCalledOnce();
    show(1, new Uint8Array(3), second);
    expect(decodes).toHaveLength(2);
  });

  it("closes at once, untold, a bitmap that resolves after the release, for another batch or another session", async () => {
    for (const end of ["release", "batch", "session"] as const) {
      const { store, second, show, decodes, settled, start } = setup();
      const release = start();
      if (end === "release") release();
      else if (end === "batch") show(2, second, null);
      else store.setState({ epoch: 1 });
      await decodes[0]?.finish();
      expect(decodes[0]?.close, end).toHaveBeenCalledOnce();
      expect(settled).toEqual([]);
      // The other batch is another owner's to decode.
      expect(decodes).toHaveLength(1);
      if (end !== "release") release();
      expect(decodes[0]?.close, end).toHaveBeenCalledOnce();
    }
  });
});
