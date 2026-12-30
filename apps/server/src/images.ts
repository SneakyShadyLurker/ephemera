import {
  ALBUM_PREVIEW,
  CARD_LIMITS,
  PORTRAIT_FORMATS,
  PORTRAIT_INPUT_PIXELS,
  PORTRAIT_RENDITIONS,
  PORTRAIT_SIZE,
} from "@ephemera/core";
import sharp, { type Metadata } from "sharp";
import type { KeptPicture, Portrait } from "./persistence/store.ts";
import { isPng, pngChunks, pngPortraitInput } from "./png.ts";

/*
 * The avatar pipeline (PRINCIPLES.md 3): only PNG, JPEG and WebP reach a
 * decoder; dimensions are checked from the header before any pixel is
 * decoded; every accepted image is decoded and re-encoded, which drops EXIF,
 * XMP, IPTC, ICC and PNG text chunks (sharp strips metadata by default and
 * converts to sRGB). No SVG, GIF, TIFF, HEIF or anything else.
 */

// Every loader is blocked, then only the three buffer loaders come back (sharp docs, Security).
sharp.block({ operation: ["VipsForeignLoad"] });
sharp.unblock({
  operation: ["VipsForeignLoadPngBuffer", "VipsForeignLoadJpegBuffer", "VipsForeignLoadWebpBuffer"],
});
// Decoded images are not kept between requests.
sharp.cache(false);

export const IMAGE_LIMITS = {
  /** Largest decoded image: 25 megapixels, about 100 MB as RGBA. */
  inputPixels: PORTRAIT_INPUT_PIXELS,
  portrait: PORTRAIT_SIZE,
  /** The WebP renditions' boxes: the thumbnail fits inside its own, the medium covers its own. */
  ...PORTRAIT_RENDITIONS,
  /** WebP quality of the thumbnail and the medium. */
  webpQuality: 82,
  /**
   * The copy of a portrait a model reads: a JPEG within 1024 px on the long
   * edge. Worst case, noise filling 1024 x 1024 with every channel 0 or 255,
   * measured 715 KB (sharp 0.35.5, mozjpeg; uniform random noise 567 KB),
   * about 954,000 characters as a data URL: well under a 4.5 MB upstream
   * request body limit, which a 1024 x 1536 PNG of uniform noise (5.4 MB)
   * exceeds. `worstCaseBytes` is the bound the tests hold it to; nothing is
   * cut at run time.
   */
  vision: { width: 1024, height: 1024, quality: 80, worstCaseBytes: 800_000 },
  /**
   * A chat's picture in the album, at its painted size. A real 1024 x 1536
   * picture of 3.9 MB as PNG measured 457 KB at 43 dB PSNR (sharp 0.35.5),
   * beyond telling apart at any size it is shown. `smartSubsample` halves the
   * colour resolution by what the eye sees, so saturated edges stay clean.
   */
  album: { quality: 95, effort: 5, smartSubsample: true },
  /** Image of a PNG export for a character without a portrait. */
  placeholder: { width: 512, height: 768, background: "#e1e2e7" },
} as const;

const ALLOWED_FORMATS: ReadonlySet<string> = new Set(PORTRAIT_FORMATS);

export type ImageErrorCode = "unsupported_image" | "image_too_large" | "invalid_image";

export class ImageError extends Error {
  override name = "ImageError";
  readonly code: ImageErrorCode;
  constructor(code: ImageErrorCode) {
    super(code);
    this.code = code;
  }
}

const decodeOptions = { failOn: "error", limitInputPixels: IMAGE_LIMITS.inputPixels } as const;

/** Strip PNG text and bound ICC before even a header read: libvips inflates metadata there. */
function portraitInput(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength > CARD_LIMITS.uploadBytes) throw new ImageError("image_too_large");
  if (!isPng(bytes)) return bytes;
  const chunks = pngChunks(bytes);
  if (chunks === undefined) throw new ImageError("invalid_image");
  const input = pngPortraitInput(chunks);
  if (input === undefined) throw new ImageError("invalid_image");
  return input;
}

/** Format and size from the header alone; throws ImageError for anything not allowed. */
export async function imageHeader(
  bytes: Uint8Array,
): Promise<{ format: "png" | "jpeg" | "webp"; width: number; height: number }> {
  return readImageHeader(portraitInput(bytes));
}

async function readImageHeader(
  bytes: Uint8Array,
): Promise<{ format: "png" | "jpeg" | "webp"; width: number; height: number }> {
  let meta: Metadata;
  try {
    // Header only: no pixel data is decoded here. Unlimited so an oversized header is reported, not thrown.
    meta = await sharp(bytes, { failOn: "error", limitInputPixels: false }).metadata();
  } catch {
    throw new ImageError("unsupported_image");
  }
  const { format, width, height } = meta;
  if (!ALLOWED_FORMATS.has(format)) throw new ImageError("unsupported_image");
  if (!width || !height) throw new ImageError("invalid_image");
  if (width * height > IMAGE_LIMITS.inputPixels) throw new ImageError("image_too_large");
  return { format: format as "png" | "jpeg" | "webp", width, height };
}

/**
 * Turns an uploaded image into a stored portrait: oriented, fitted inside
 * 1024 × 1536 (never enlarged), re-encoded as PNG with nothing but pixels,
 * plus its two WebP renditions, the medium and the thumbnail.
 */
export async function toPortrait(bytes: Uint8Array): Promise<Portrait> {
  const input = portraitInput(bytes);
  await readImageHeader(input);
  try {
    const { data: png, info } = await sharp(input, decodeOptions)
      .autoOrient()
      .resize({ ...IMAGE_LIMITS.portrait, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer({ resolveWithObject: true });
    const thumb = await sharp(png, decodeOptions)
      .resize({ ...IMAGE_LIMITS.thumb, fit: "inside", withoutEnlargement: true })
      .webp({ quality: IMAGE_LIMITS.webpQuality })
      .toBuffer();
    return {
      png: new Uint8Array(png),
      medium: await toMediumImage(png),
      thumb: new Uint8Array(thumb),
      width: info.width,
      height: info.height,
    };
  } catch {
    throw new ImageError("invalid_image");
  }
}

/**
 * The medium WebP of a stored portrait PNG: the smallest that covers
 * `IMAGE_LIMITS.medium`, never enlarged, so art narrower or shorter than the
 * box keeps its size.
 */
export async function toMediumImage(portraitPng: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const medium = await sharp(portraitPng, decodeOptions)
      .resize({ ...IMAGE_LIMITS.medium, fit: "outside", withoutEnlargement: true })
      .webp({ quality: IMAGE_LIMITS.webpQuality })
      .toBuffer();
    return new Uint8Array(medium);
  } catch {
    throw new ImageError("invalid_image");
  }
}

/**
 * The copy of a stored portrait PNG a vision model is sent: oriented, fitted
 * inside `IMAGE_LIMITS.vision` (never enlarged), flattened onto white and
 * re-encoded as a JPEG with no metadata. The stored portrait is unchanged.
 */
export async function toVisionImage(portraitPng: Uint8Array): Promise<Uint8Array> {
  const { width, height, quality } = IMAGE_LIMITS.vision;
  try {
    const jpeg = await sharp(portraitInput(portraitPng), decodeOptions)
      .autoOrient()
      .resize({ width, height, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    return new Uint8Array(jpeg);
  } catch {
    throw new ImageError("invalid_image");
  }
}

/**
 * The face reference a scene's reference graph loads: the top third of a
 * stored portrait PNG at its full width, re-encoded as PNG with no metadata.
 * The crop carries the face where the whole portrait, scaled down by the
 * graph, does not. The stored portrait is unchanged.
 */
export function toSceneReference(portraitPng: Uint8Array): Promise<Uint8Array<ArrayBuffer>>;
export function toSceneReference(
  portraitPng: Uint8Array,
  minEdge: number,
): Promise<Uint8Array<ArrayBuffer> | undefined>;
export async function toSceneReference(
  portraitPng: Uint8Array,
  minEdge = 1,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  try {
    const input = portraitInput(portraitPng);
    const { width, height } = await readImageHeader(input);
    const cropHeight = Math.max(1, Math.floor(height / 3));
    if (Math.min(width, cropHeight) < minEdge) return undefined;
    const png = await sharp(input, decodeOptions)
      .extract({ left: 0, top: 0, width, height: cropHeight })
      .png()
      .toBuffer();
    return new Uint8Array(png);
  } catch {
    throw new ImageError("invalid_image");
  }
}

/**
 * A chat's finished picture as the album keeps it: the painted pixels at
 * their own size as a high-quality WebP, never resized, and the small
 * rendition its page shows. Re-encoding leaves nothing but pixels, so what a
 * workflow wrote into the PNG (a prompt) stays behind.
 */
export async function toKeptPicture(painted: Uint8Array): Promise<KeptPicture> {
  const input = portraitInput(painted);
  await readImageHeader(input);
  try {
    const { data: full, info } = await sharp(input, decodeOptions)
      .webp(IMAGE_LIMITS.album)
      .toBuffer({ resolveWithObject: true });
    const preview = await sharp(input, decodeOptions)
      .resize({ ...ALBUM_PREVIEW, fit: "outside", withoutEnlargement: true })
      .webp({ quality: IMAGE_LIMITS.webpQuality })
      .toBuffer();
    return {
      full: new Uint8Array(full),
      preview: new Uint8Array(preview),
      width: info.width,
      height: info.height,
    };
  } catch {
    throw new ImageError("invalid_image");
  }
}

/**
 * The image of a PNG export: the stored portrait as it is (sharp wrote it,
 * metadata stripped, at upload), or a plain Canvas-colored placeholder.
 */
export async function exportImage(portraitPng: Uint8Array | undefined): Promise<Uint8Array> {
  if (portraitPng !== undefined) return portraitPng;
  const { width, height, background } = IMAGE_LIMITS.placeholder;
  return sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer();
}
