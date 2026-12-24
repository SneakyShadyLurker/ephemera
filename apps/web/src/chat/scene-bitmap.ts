import { useEffect, useState } from "react";
import { decodePng } from "../creator/art.ts";
import type { ArtImage } from "../creator/art-slice.ts";
import { chatStore, useChat } from "./session.ts";

/** Pictures that developed once; they come back with a quick fade. Held by their bytes, so they go with them. */
const developed = new WeakSet<ArtImage>();

/** A picture as its place can draw it: not yet in hand, drawn, or unreadable. */
export type SceneBitmap =
  | { status: "none" }
  | { status: "ready"; bitmap: ImageBitmap; fresh: boolean }
  | { status: "failed" };

/**
 * The picture's bitmap while its place is `near` view: decoded from its bytes
 * and closed when it leaves, on unmount and when the chat's epoch changes; a
 * decode that resolves after any of those is closed at once and never shown.
 * With `width` it is kept that small, for a face beside a name.
 */
export function useSceneBitmap(
  png: ArtImage | undefined,
  near: boolean,
  width?: number,
): SceneBitmap {
  const epoch = useChat((state) => state.epoch);
  const [decoded, setDecoded] = useState<{ png: ArtImage; result: SceneBitmap } | null>(null);
  useEffect(() => {
    if (png === undefined || !near) return;
    let live = true;
    let bitmap: ImageBitmap | undefined;
    const fresh = !developed.has(png);
    decodePng(png, width).then(
      (decodedBitmap) => {
        if (!live || chatStore.getState().epoch !== epoch) {
          decodedBitmap.close();
          return;
        }
        bitmap = decodedBitmap;
        // A small one is not the picture developing.
        if (width === undefined) developed.add(png);
        setDecoded({ png, result: { status: "ready", bitmap: decodedBitmap, fresh } });
      },
      () => {
        if (live) setDecoded({ png, result: { status: "failed" } });
      },
    );
    return () => {
      live = false;
      if (bitmap === undefined) return;
      // The canvas left with the render that ended this decode; its bitmap goes after it.
      bitmap.close();
      setDecoded(null);
    };
  }, [png, near, epoch, width]);
  if (png === undefined || decoded?.png !== png) return { status: "none" };
  if (decoded.result.status === "ready" && !near) return { status: "none" };
  return decoded.result;
}
