import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { IMAGE_LIMITS, ImageError, toPortrait, toVisionImage } from "../src/images.ts";
import { pngChunks } from "../src/png.ts";
import {
  bombPng,
  compressedMetadataPng,
  displayP3Png,
  gif,
  insertAfterIhdr,
  jpegWithMetadata,
  plainJpeg,
  plainPng,
  plainWebp,
  pngChunk,
  pngClaiming,
  pngWithNoise,
  pngWithText,
  polyglotPng,
  svg,
} from "./image-fixtures.ts";

vi.mock("sharp", async (importOriginal) => {
  const original = await importOriginal<{ default: typeof sharp }>();
  return { default: Object.assign(vi.fn(original.default), original.default) };
});

/** The code an image is refused with. */
async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ImageError) return error.code;
    throw error;
  }
  throw new Error("expected a rejection");
}

const formatOf = async (image: Uint8Array) => (await sharp(image).metadata()).format;

it.each([
  ["a PNG", plainPng],
  ["a JPEG", plainJpeg],
  ["a WebP", plainWebp],
])("re-encodes %s into a PNG portrait with two WebP renditions", async (_label, make) => {
  const portrait = await toPortrait(await make());
  expect([portrait.width, portrait.height]).toEqual([30, 45]);
  expect(await Promise.all([portrait.png, portrait.medium, portrait.thumb].map(formatOf))).toEqual([
    "png",
    "webp",
    "webp",
  ]);
});

it.each([
  ["an SVG", () => svg, "unsupported_image"],
  ["a GIF", gif, "unsupported_image"],
  ["nothing", () => new Uint8Array(), "unsupported_image"],
  ["a header claiming huge dimensions", () => pngClaiming(50_000, 50_000), "image_too_large"],
  ["a real image over the pixel cap", bombPng, "image_too_large"],
])("refuses %s", async (_label, make, code) => {
  expect(await rejection(toPortrait(await make()))).toBe(code);
});

it("has every other decoder blocked in sharp itself", async () => {
  await expect(sharp(svg).metadata()).rejects.toThrow();
  await expect(sharp(await gif()).metadata()).rejects.toThrow();
});

it("fits a large portrait in its frame, covers the medium's box and never enlarges", async () => {
  const sizes = async (width: number, height: number) => {
    const { medium, thumb, ...full } = await toPortrait(await plainPng(width, height));
    const read = async (image: Uint8Array) => {
      const meta = await sharp(image).metadata();
      return [meta.width, meta.height];
    };
    return [[full.width, full.height], await read(medium), await read(thumb)];
  };
  expect(await sizes(2048, 3072)).toEqual([
    [1024, 1536],
    [768, 1152],
    [256, 384],
  ]);
  expect(await sizes(3000, 3000)).toEqual([
    [1024, 1024],
    [1024, 1024],
    [256, 256],
  ]);
  expect(await sizes(10, 15)).toEqual([
    [10, 15],
    [10, 15],
    [10, 15],
  ]);
});

it("shows a model a small JPEG, even of the noise that compresses worst", async () => {
  const portrait = await toPortrait(pngWithNoise(1024, 1024, 1024, true));
  const vision = await toVisionImage(portrait.png);
  expect(await formatOf(vision)).toBe("jpeg");
  expect(vision.byteLength).toBeLessThan(IMAGE_LIMITS.vision.worstCaseBytes);
});

it("drops EXIF, GPS and XMP, and turns the image upright", async () => {
  const input = await jpegWithMetadata();
  expect(input.includes("metadata-canary")).toBe(true);
  const portrait = await toPortrait(input);
  expect([portrait.width, portrait.height]).toEqual([20, 40]);
  for (const image of [portrait.png, portrait.medium, portrait.thumb]) {
    const { exif, xmp, icc, orientation } = await sharp(image).metadata();
    expect([exif, xmp, icc, orientation]).toEqual([undefined, undefined, undefined, undefined]);
    expect(Buffer.from(image).includes("metadata-canary")).toBe(false);
  }
});

it("drops card data in a PNG and a payload after it", async () => {
  const card = Buffer.from((await toPortrait(pngWithText({ chara: "Y2FuYXJ5" }))).png);
  expect(card.includes("chara")).toBe(false);
  const polyglot = Buffer.from((await toPortrait(await polyglotPng())).png);
  expect(polyglot.includes("polyglot")).toBe(false);
});

it("converts a Display P3 image's colours and drops its profile", async () => {
  const input = await displayP3Png();
  const { png } = await toPortrait(input);
  expect(await sharp(png).raw().toBuffer()).toEqual(await sharp(input).raw().toBuffer());
  expect(pngChunks(png)?.some((chunk) => chunk.type === "iCCP")).toBe(false);
});

it.each(["zTXt", "iTXt"] as const)(
  "never hands a compressed %s bomb to the decoder",
  async (type) => {
    vi.mocked(sharp).mockClear();
    await toPortrait(compressedMetadataPng(type));
    const inputs = vi
      .mocked(sharp)
      .mock.calls.flatMap(([input]) => (input instanceof Uint8Array ? [Buffer.from(input)] : []));
    expect(inputs.length).toBeGreaterThan(0);
    expect(inputs.some((input) => input.includes(type))).toBe(false);
  },
);

it("refuses a profile bomb, a malformed or repeated profile and endless chunks before decoding", async () => {
  const base = pngWithText({}, 1, 1);
  const profile = pngChunk("iCCP", Buffer.from("profile\0\0broken", "latin1"));
  const p3 = await displayP3Png();
  const valid = pngChunks(p3)?.find((chunk) => chunk.type === "iCCP");
  const endless = Buffer.concat(Array<Buffer>(16_384).fill(pngChunk("tEXt", new Uint8Array())));
  const hostile = [
    compressedMetadataPng("iCCP"),
    insertAfterIhdr(base, profile),
    insertAfterIhdr(p3, valid?.bytes ?? new Uint8Array()),
    insertAfterIhdr(base, endless),
  ];
  vi.mocked(sharp).mockClear();
  for (const image of hostile) expect(await rejection(toPortrait(image))).toBe("invalid_image");
  expect(sharp).not.toHaveBeenCalled();
});
