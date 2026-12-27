import { expect, type Locator, type Page } from "@playwright/test";
import {
  type CastSheetResponse,
  castSheetResponseSchema,
} from "../../packages/core/src/cast/index.ts";

/*
 * Drives a card's figure as the owner does (apps/web/src/figure): the plate
 * carries its state as `data-figure`, "building", "ready" or "failed".
 */

/** The window the figure stands in, or says why it does not. */
export const plate = (page: Page) => page.locator("[data-figure]");

/** The facts one person's figure rests on. */
export const factsOf = (page: Page, name: string): Locator => page.getByRole("region", { name });

export async function openFigure(page: Page, characterId: string) {
  await page.goto(`/characters/${characterId}/figure`);
  await expect(page.getByRole("heading", { name: "Figure", exact: true })).toBeVisible();
}

/** Changes what the page reads of a card's cast, as another card would have had it read. */
export async function withCast(page: Page, change: (cast: CastSheetResponse) => void) {
  await page.route("**/api/cast/sheets/**", async (route) => {
    const response = await route.fetch();
    const cast = castSheetResponseSchema.parse(await response.json());
    change(cast);
    await route.fulfill({ response, json: cast });
  });
}

/** Watch for the optional 4K face map reaching the GPU, even if the frame loop is idle. */
export const watchDetail = (page: Page) =>
  page.addInitScript(() => {
    let copies = 0;
    const { copyExternalImageToTexture } = GPUQueue.prototype;
    GPUQueue.prototype.copyExternalImageToTexture = function (source, destination, size) {
      const bitmap = source.source;
      if (bitmap instanceof ImageBitmap && bitmap.width === 4096 && bitmap.height === 4096) {
        copies++;
        Reflect.set(window, "portraitQueue", this);
      }
      return Reflect.apply(copyExternalImageToTexture, this, [source, destination, size]);
    };
    Reflect.set(window, "portraitCopies", () => copies);
  });
export const copies = (page: Page) =>
  page.evaluate(() => (Reflect.get(window, "portraitCopies") as () => number)());

/** Counts the frames a page asks for, and holds back all after the next `allowed` ones. */
export const watchFrames = (page: Page) =>
  page.addInitScript(() => {
    const ask = window.requestAnimationFrame.bind(window);
    const held: FrameRequestCallback[] = [];
    const frames = { asked: 0, allowed: Number.POSITIVE_INFINITY, held, ask };
    Reflect.set(window, "pageFrames", frames);
    window.requestAnimationFrame = (heard) => {
      frames.asked++;
      if (frames.allowed-- > 0) return ask(heard);
      held.push(heard);
      return -held.length;
    };
  });
export interface Frames {
  asked: number;
  allowed: number;
  held: FrameRequestCallback[];
  ask: (heard: FrameRequestCallback) => number;
}

/** Waits until the picture is finished: nothing asks for a frame any more. */
export const atRest = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(async () => {
        const frames = Reflect.get(window, "pageFrames") as Frames;
        const before = frames.asked;
        await new Promise((resolve) => setTimeout(resolve, 400));
        return frames.asked - before;
      }),
    )
    .toBe(0);

/** The share of a picture's pixels, above the bar at its foot, that differ plainly from another's. */
export async function changed(
  page: Page,
  one: Buffer,
  other: Buffer,
  threshold = 40,
): Promise<number> {
  return page.evaluate(
    async ({ pictures, limit }) => {
      const [a, b] = await Promise.all(
        pictures.map(async (base64) => {
          const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
          const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
          context?.drawImage(bitmap, 0, 0);
          return context?.getImageData(0, 0, bitmap.width, bitmap.height - 70).data;
        }),
      );
      if (a === undefined || b === undefined || a.length !== b.length) return 1;
      let off = 0;
      for (let i = 0; i < a.length; i += 4) {
        if ([0, 1, 2].some((k) => Math.abs((a[i + k] ?? 0) - (b[i + k] ?? 0)) > limit)) off++;
      }
      return off / (a.length / 4);
    },
    { pictures: [one.toString("base64"), other.toString("base64")], limit: threshold },
  );
}
