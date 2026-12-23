import { inflate } from "node:zlib";
import { CREATOR_ART } from "@ephemera/core";
import { pngChunks } from "../png.ts";

/** Chunks a candidate may carry: no palette, transparency key, ICC profile, compressed text or animation. */
const CANDIDATE_CHUNKS = new Set(["IHDR", "IDAT", "IEND", "tEXt", "pHYs", "sRGB", "gAMA", "cHRM"]);

/**
 * Inflates `data` to at most `limit` bytes, with how much of it the zlib
 * stream used: Node stops at the stream's end and ignores anything after it.
 */
function inflateBounded(data: Buffer, limit: number): Promise<{ output: number; used: number }> {
  return new Promise((resolve, reject) => {
    inflate(data, { maxOutputLength: limit, info: true }, (error, result) => {
      if (error) return reject(error);
      // With `info`, Node answers the buffer and its engine; the type names only the buffer.
      const { buffer, engine } = result as unknown as {
        buffer: Buffer;
        engine: { bytesWritten: number };
      };
      resolve({ output: buffer.byteLength, used: engine.bytesWritten });
    });
  });
}

/**
 * A candidate in the one layout the browser decodes (apps/web creator/art.ts):
 * the batch's size, 8-bit RGB or RGBA, not interlaced, one IHDR and
 * otherwise only `CANDIDATE_CHUNKS`, and image data that is one zlib stream
 * inflating to exactly its scanlines.
 * Inflation stops there, so a small file cannot expand to gigabytes in the
 * tab, nor carry data the tab's decoder would keep copying. Read in memory;
 * the pixels are not kept.
 */
export async function portraitShaped(png: Uint8Array): Promise<boolean> {
  const chunks = pngChunks(png);
  const header = chunks?.[0];
  if (chunks === undefined || header?.type !== "IHDR" || header.data.byteLength !== 13) {
    return false;
  }
  // One IHDR only: a second one could describe other pixels than the first.
  const allowed = chunks.every(
    (chunk, index) => (chunk.type === "IHDR") === (index === 0) && CANDIDATE_CHUNKS.has(chunk.type),
  );
  if (!allowed) return false;
  const view = new DataView(header.data.buffer, header.data.byteOffset, 13);
  const [depth, colourType, compression, filter, interlace] = header.data.subarray(8);
  const channels = colourType === 2 ? 3 : colourType === 6 ? 4 : 0;
  if (
    view.getUint32(0) !== CREATOR_ART.width ||
    view.getUint32(4) !== CREATOR_ART.height ||
    depth !== 8 ||
    channels === 0 ||
    compression !== 0 ||
    filter !== 0 ||
    interlace !== 0
  ) {
    return false;
  }
  const scanlines = CREATOR_ART.height * (1 + CREATOR_ART.width * channels);
  const data = Buffer.concat(chunks.filter((chunk) => chunk.type === "IDAT").map((c) => c.data));
  try {
    const { output, used } = await inflateBounded(data, scanlines);
    return output === scanlines && used === data.byteLength;
  } catch {
    return false;
  }
}
