import { type APIRequestContext, expect, type Locator, type Page } from "@playwright/test";
import {
  type CastSheetResponse,
  castSheetResponseSchema,
} from "../../packages/core/src/cast/index.ts";

import { uniqueName } from "./cards.ts";
import { FIGURE_CARD } from "./cast-fixtures.ts";
import { createCharacterViaApi, patchSettings, setPortraitViaApi } from "./entities.ts";
import { unsafe } from "./test.ts";

/*
 * Drives a card's figure as the owner does (apps/web/src/figure): the plate
 * carries its state as `data-figure`, "building", "ready" or "failed".
 */

export async function unreadFigureCard(request: APIRequestContext, portrait?: Buffer) {
  await patchSettings(request, { castModel: "mock-cast" });
  // Each test has a separate library. Hold the card identity (and therefore
  // both faces) fixed for the same pixel comparisons across runs.
  const id = await createCharacterViaApi(
    request,
    uniqueName("Keepers"),
    { description: FIGURE_CARD, tags: ["Multiple Subjects"] },
    "00000000-0000-4000-8000-000000000001",
  );
  if (portrait) await setPortraitViaApi(request, id, portrait);
  return id;
}

export async function figureCard(request: APIRequestContext, portrait?: Buffer) {
  const id = await unreadFigureCard(request, portrait);
  const read = await request.post(`/api/cast/sheets/${id}`, {
    headers: unsafe(),
    data: { model: "mock-cast" },
  });
  expect(read.status()).toBe(200);
  await read.body();
  return id;
}

/** The window the figure stands in, or says why it does not. */
export const plate = (page: Page) => page.locator("[data-figure]");

export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** The figure is built and on show. */
export const ready = (page: Page) =>
  expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });

/** The facts one person's figure rests on. */
export const factsOf = (page: Page, name: string): Locator => page.getByRole("region", { name });

/** The controls that change one's anatomy, closed until its summary is clicked. */
export const editorOf = (page: Page) =>
  page.locator("details").filter({ hasText: "Adjust anatomy" }).first();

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

/** Watch for the optional 4K face map reaching the GPU. */
export const watchDetail = (page: Page) =>
  page.addInitScript(() => {
    let copies = 0;
    const { copyExternalImageToTexture } = GPUQueue.prototype;
    GPUQueue.prototype.copyExternalImageToTexture = function (source, destination, size) {
      const bitmap = source.source;
      if (bitmap instanceof ImageBitmap && bitmap.width === 4096 && bitmap.height === 4096) {
        copies++;
      }
      return Reflect.apply(copyExternalImageToTexture, this, [source, destination, size]);
    };
    Reflect.set(window, "portraitCopies", () => copies);
  });
export const copies = (page: Page) =>
  page.evaluate(() => (Reflect.get(window, "portraitCopies") as () => number)());

/** Hold only the callback scheduled by a WebGPU presentation. Pixel comparisons
 * can then use identical poses, histories and jitter without a production pause mode. */
export async function controlFrames(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const ask = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const present = GPUCanvasContext.prototype.getCurrentTexture;
    let queue: GPUQueue | undefined;
    let scheduled: FrameRequestCallback | undefined;
    // The popover cancels -1 before its first measurement. Keep the
    // held callback outside both that sentinel and native unsigned IDs.
    const heldFrame = Number.MAX_SAFE_INTEGER;
    let presenting = false;
    let time = 0;
    GPUCanvasContext.prototype.getCurrentTexture = function () {
      const current = present.call(this);
      if (this.canvas instanceof HTMLCanvasElement && this.canvas.closest("[data-figure]")) {
        queue = this.getConfiguration()?.device.queue;
        presenting = true;
        queueMicrotask(() => {
          presenting = false;
        });
      }
      return current;
    };
    window.requestAnimationFrame = (draw) => {
      if (!presenting) return ask((now) => draw(scheduled ? now : time));
      presenting = false;
      scheduled = draw;
      return heldFrame;
    };
    // The studio cancels its pending frame when the last sitter leaves.
    // A held callback must not put the next sitter back on wall-clock time.
    window.cancelAnimationFrame = (id) => {
      if (id === heldFrame) scheduled = undefined;
      else cancel(id);
    };
    Reflect.set(window, "drawFrames", async (count: number, step: number) => {
      for (let i = 0; i < count; i++) {
        while (!scheduled) await new Promise(ask);
        const draw = scheduled;
        await queue?.onSubmittedWorkDone();
        await new Promise<void>((done) =>
          ask(() => {
            scheduled = undefined;
            time += step;
            draw(time);
            done();
          }),
        );
      }
      await queue?.onSubmittedWorkDone();
    });
  });
}

export const drawFrames = (page: Page, count = 16, step = 0) =>
  page.evaluate(
    ([n, ms]) =>
      (Reflect.get(window, "drawFrames") as (count: number, step: number) => Promise<void>)(n, ms),
    [count, step] as const,
  );

/** The share of a picture's pixels, above the bar at its foot, that differ plainly from another's. */
export async function changed(page: Page, one: Buffer, other: Buffer): Promise<number> {
  return page.evaluate(
    async (pictures) => {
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
        if ([0, 1, 2].some((k) => Math.abs((a[i + k] ?? 0) - (b[i + k] ?? 0)) > 40)) off++;
      }
      return off / (a.length / 4);
    },
    [one.toString("base64"), other.toString("base64")],
  );
}
