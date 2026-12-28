import { readFile } from "../packing.ts";
import { colours } from "./colour.ts";
import { locate, type Photo, zoom } from "./detect.ts";
import { measure } from "./landmarks.ts";
import { configure, expandWeights, usingModel } from "./models.ts";
import { type Face, type Input, type Reply, THUMB } from "./types.ts";

function photoOf(image: ImageBitmap): Photo {
  const buffers = new Map<number, OffscreenCanvasRenderingContext2D>();
  return {
    width: image.width,
    height: image.height,
    crop({ x, y, side }, size) {
      let ctx = buffers.get(size);
      if (!ctx) {
        const canvas = new OffscreenCanvas(size, size);
        ctx = canvas.getContext("2d", { willReadFrequently: true }) ?? undefined;
        if (!ctx) throw new Error("Cannot sample portrait");
        ctx.imageSmoothingQuality = "high";
        buffers.set(size, ctx);
      }
      // drawImage clips the source rectangle at image edges. Clear the
      // padding every time so it cannot carry pixels from another face.
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(image, x, y, side, side, 0, 0, size, size);
      return ctx.getImageData(0, 0, size, size).data;
    },
  };
}

const send = (reply: Reply) => self.postMessage(reply);

/** Request the segmenter only after a face passes the quality checks. */
function requestParts() {
  return new Promise<ArrayBuffer | null>((resolve) => {
    self.onmessage = ({ data }: MessageEvent<ArrayBuffer | null>) => resolve(data);
    send({ stage: "colours" });
  });
}

/** Single-use worker. All models and the version-checked PNG come from the
 * page. No networking, cache, storage or second thread is needed here. */
async function reconstruct({ png, wasm, model, head }: Input): Promise<Reply> {
  const image = await createImageBitmap(png);
  try {
    const photo = photoOf(image);
    const file = readFile(model);
    const headFile = readFile(head);
    configure(wasm);
    send({ stage: "finding" });
    const proposals = await usingModel(file.part("detector", "Uint8Array"), 128, (p) =>
      locate(photo, p),
    );
    send({ stage: "measuring" });
    const result = await usingModel(
      file.part("graph", "Uint8Array"),
      448,
      (p) => measure(photo, proposals, file, p, headFile),
      expandWeights(file),
    );
    if (!result.faces.length) return { failure: result.failure };
    const faces: Face[] = result.faces.map(({ box, size, portrait, coefficients }) => ({
      id: crypto.randomUUID(),
      size,
      coefficients,
      portrait,
      thumbnail: photo.crop(zoom(box, 1.35), THUMB),
      colours: {},
    }));
    const parts = await requestParts();
    if (parts) {
      try {
        const heads = result.faces.map(({ box }) => box);
        await usingModel(new Uint8Array(parts), 256, async (predict) => {
          for (const [i, head] of heads.entries())
            faces[i]!.colours = await colours(photo, head, heads, predict, result.faces[i]!.roll);
        });
        return { faces, colourFailure: false };
      } catch {
        // A missing colour estimate must never cost a good shape.
      }
    }
    return { faces, colourFailure: true };
  } finally {
    image.close();
  }
}

self.onmessage = ({ data }: MessageEvent<Input>) => {
  void reconstruct(data).then(send, () => send({ failure: "model" }));
};
