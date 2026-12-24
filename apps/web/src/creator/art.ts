import { useEffect, useState } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { sampledPixels } from "../portraits/atmosphere.ts";
import type { ArtImage, ArtSliceState } from "./art-slice.ts";

/*
 * The candidate portraits as the showcase draws them: the PNG bytes decoded
 * from memory into bitmaps drawn on canvas, so no image ever has a URL (no
 * object URL, no `data:` or `blob:` source) or passes through a Blob, which
 * the browser may move to disk. WebCodecs' `ImageDecoder` decodes them.
 */

/**
 * One PNG decoded from its bytes; the bytes are copied, never transferred, as Keep still needs
 * them. `width` keeps only a picture that wide in memory, for a place far smaller than the art.
 */
export async function decodePng(png: ArtImage, width?: number): Promise<ImageBitmap> {
  const decoder = new ImageDecoder({ data: png, type: "image/png" });
  try {
    const { image } = await decoder.decode();
    try {
      return await createImageBitmap(
        image,
        width === undefined ? {} : { resizeWidth: width, resizeQuality: "high" },
      );
    } finally {
      image.close();
    }
  } finally {
    decoder.close();
  }
}

/** One portrait of the batch as the screen can show it: its bitmap, and it drawn small for the room's hue lean. */
interface DecodedPortrait {
  status: "ready";
  bitmap: ImageBitmap;
  pixels: Uint8ClampedArray;
}

/** A place of the batch: null while its image has not arrived. */
type DecodedPlace = DecodedPortrait | { status: "decoding" } | { status: "failed" } | null;

/**
 * The batch as the screen can show it, each image decoded as it arrives:
 * `ready` once one can be shown, `failed` when none that arrived can be read.
 */
export interface DecodedBatch {
  status: "none" | "decoding" | "ready" | "failed";
  places: readonly DecodedPlace[];
}

type Settled = DecodedPortrait | { status: "failed" };

/**
 * Decodes the batch `batch` of `store`'s session `epoch`, each image once, as
 * it arrives, and owns its bitmaps: `settle` hears each result, and the
 * returned release closes them all. A decode that resolves after the release,
 * or once the store holds another batch or session, is closed at once and
 * never told.
 */
export function decodeBatch(
  store: StoreApi<ArtSliceState>,
  { batch, epoch }: Pick<ArtSliceState, "batch" | "epoch">,
  settle: (image: ArtImage, result: Settled) => void,
  decodeImage: (image: ArtImage) => Promise<ImageBitmap> = decodePng,
): () => void {
  let live = true;
  const taken = new Set<ArtImage>();
  const bitmaps: ImageBitmap[] = [];
  const current = () => {
    const state = store.getState();
    return live && state.epoch === epoch && state.batch === batch;
  };
  const decode = async (image: ArtImage) => {
    const bitmap = await decodeImage(image).catch(() => null);
    if (!current()) {
      bitmap?.close();
    } else if (bitmap === null) {
      settle(image, { status: "failed" });
    } else {
      bitmaps.push(bitmap);
      settle(image, { status: "ready", bitmap, pixels: sampledPixels(bitmap) });
    }
  };
  const take = () => {
    if (!current()) return;
    for (const image of store.getState().images) {
      if (image === null || taken.has(image)) continue;
      taken.add(image);
      void decode(image);
    }
  };
  take();
  const unsubscribe = store.subscribe(take);
  return () => {
    live = false;
    unsubscribe();
    for (const bitmap of bitmaps) bitmap.close();
  };
}

/**
 * The batch on show in the art session `store`, decoded as it arrives. The
 * release runs when the batch is replaced, on unmount and when the session
 * epoch changes, after the canvases that drew its bitmaps are gone.
 */
export function useDecodedBatch(store: StoreApi<ArtSliceState>): DecodedBatch {
  const epoch = useStore(store, (state) => state.epoch);
  const batch = useStore(store, (state) => state.batch);
  const images = useStore(store, (state) => state.images);
  /** What the decodes of one batch gave so far, by image. */
  const [decoded, setDecoded] = useState<{
    batch: number;
    epoch: number;
    done: ReadonlyMap<ArtImage, Settled>;
  } | null>(null);

  useEffect(
    () =>
      decodeBatch(store, { batch, epoch }, (image, result) =>
        setDecoded((held) => {
          const ours = held?.batch === batch && held.epoch === epoch ? held.done : [];
          return { batch, epoch, done: new Map([...ours, [image, result]]) };
        }),
      ),
    [store, batch, epoch],
  );

  const done = decoded?.batch === batch && decoded.epoch === epoch ? decoded.done : null;
  const places = images.map(
    (image): DecodedPlace => (image === null ? null : (done?.get(image) ?? { status: "decoding" })),
  );
  const any = (status: "decoding" | "ready") => places.some((place) => place?.status === status);
  return {
    status:
      places.length === 0
        ? "none"
        : any("ready")
          ? "ready"
          : any("decoding")
            ? "decoding"
            : "failed",
    places,
  };
}

/** The shared-element name of the art that morphs from an alternate into the main frame. */
export const ART_TRANSITION = "creator-art";
