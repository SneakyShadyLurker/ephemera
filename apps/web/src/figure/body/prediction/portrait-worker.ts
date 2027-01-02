import { portraitFaceKey } from "@ephemera/core";
import { readFile } from "../packing.ts";
import { colours } from "./colour.ts";
import { locate, type Photo, zoom } from "./detect.ts";
import { measure } from "./landmarks.ts";
import { configure, expandWeights, usingModel } from "./models.ts";
import { referenceImage } from "./reference.ts";
import type { Observations } from "./solve.ts";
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

/** When adding a view, re-measure the exact versioned crop here. Its
 * landmarks stay in the worker, never in React state or a saved profile.
 * One ONNX session and one decoded image are live at a time. */
async function reconstruct({ png, wasm, model, head, reference }: Input): Promise<Reply> {
  const file = readFile(model);
  const headFile = readFile(head);
  const mean = file.part("mean", "Float32Array");
  configure(wasm);
  let weights: Uint8Array<ArrayBuffer> | undefined;
  const scan = async (photo: Photo, primary?: readonly Observations[]) => {
    send({ stage: primary ? "pairing" : "finding" });
    const proposals = await usingModel(file.part("detector", "Uint8Array"), 128, (p) =>
      locate(photo, p),
    );
    if (!primary) send({ stage: "measuring" });
    weights ??= expandWeights(file);
    return usingModel(
      file.part("graph", "Uint8Array"),
      448,
      (p) => measure(photo, proposals, file, p, headFile, primary, !!reference),
      weights,
    );
  };
  let image: ImageBitmap | undefined = await createImageBitmap(png);
  try {
    let photo = photoOf(image);
    let result = await scan(photo);
    if (reference) {
      const primary = result.faces.find(
        (f) => portraitFaceKey(f.coefficients) === reference.primaryKey,
      );
      if (!primary) return { failure: "changed" };
      const observations = [primary.observations];
      // Resolve each previous choice against the same prefix of views
      // that produced its key. Never guess which group member to reuse.
      for (const input of [...(reference.earlier ?? []), reference]) {
        image.close();
        image = await referenceImage(input.image).catch(() => undefined);
        if (!image) return { failure: "image" };
        photo = photoOf(image);
        result = await scan(photo, observations);
        if ("key" in input) {
          const picked = result.faces.find((f) => portraitFaceKey(f.coefficients) === input.key);
          if (!picked) return { failure: "referenceChanged" };
          observations.push(picked.observations);
        }
      }
    }
    if (!result.faces.length) return { failure: result.failure };
    const faces: Face[] = result.faces.map(({ box, size, portrait, coefficients }) => ({
      id: crypto.randomUUID(),
      size,
      coefficients,
      portrait,
      ...(reference ? { primaryKey: reference.primaryKey } : {}),
      thumbnail: photo.crop(zoom(box, 1.35), THUMB),
      colours: {},
    }));
    const parts = await requestParts();
    if (parts) {
      try {
        const heads = result.faces.map((f) => f.box);
        await usingModel(new Uint8Array(parts), 256, async (predict) => {
          for (const [i, head] of result.faces.entries())
            faces[i]!.colours = await colours(photo, head.box, heads, predict, head.roll, {
              head,
              mean,
            });
        });
        return { faces, colourFailure: false };
      } catch {
        // A missing colour estimate must never cost a good shape.
      }
    }
    return { faces, colourFailure: true };
  } finally {
    image?.close();
  }
}

self.onmessage = ({ data }: MessageEvent<Input>) => {
  void reconstruct(data).then(send, () => send({ failure: "model" }));
};
