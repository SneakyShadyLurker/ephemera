import type { APIRequestContext, Page } from "@playwright/test";
import { uniqueName } from "./support/cards.ts";
import { SHEET_MAN, SHEET_WOMAN } from "./support/cast-fixtures.ts";
import { createCharacterViaApi, patchSettings } from "./support/entities.ts";
import { factsOf, openFigure, plate } from "./support/figure.ts";
import { expect, test, unsafe } from "./support/test.ts";

/*
 * The figure drawn for real: full Chromium, whose headless mode gives the
 * page the machine's own graphics device. The page keeps the production
 * policy, which the fixtures watch: no worker, no WebAssembly, no eval.
 */
test.use({ channel: "chromium" });

/**
 * How much of each half of the plate differs from its own top corner, the
 * backdrop, from 0 to 1, and how high up the first of it stands.
 */
async function halves(page: Page): Promise<{ covered: number; top: number }[]> {
  const picture = await plate(page).screenshot();
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const { width, height } = bitmap;
    const context = new OffscreenCanvas(width, height).getContext("2d");
    if (context === null) return [];
    context.drawImage(bitmap, 0, 0);
    // Above the bar at the foot.
    const rows = height - 70;
    const { data } = context.getImageData(0, 0, width, rows);
    const corner = 4 * (width * 40 + width - 40);
    const half = Math.floor(width / 2);
    return [0, 1].map((side) => {
      let other = 0;
      let top = rows;
      for (let y = 20; y < rows; y++) {
        let row = 0;
        for (let x = side * half + 20; x < (side + 1) * half - 20; x++) {
          const i = 4 * (y * width + x);
          const away = [0, 1, 2].map((k) => Math.abs((data[i + k] ?? 0) - (data[corner + k] ?? 0)));
          if (Math.max(...away) > 40) row++;
        }
        other += row;
        if (row > 8) top = Math.min(top, y);
      }
      return { covered: other / (half * rows), top };
    });
  }, picture.toString("base64"));
}
const covered = async (page: Page): Promise<number> =>
  (await halves(page)).reduce((sum, half) => sum + half.covered / 2, 0);

/** Mean luminance (0..255) and foreground share (0..1) of non-backdrop pixels in the sitter's torso/hip band. */
async function torsoSample(page: Page): Promise<{ luminance: number; coverage: number }> {
  const picture = await plate(page).screenshot();
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const { width, height } = bitmap;
    const context = new OffscreenCanvas(width, height).getContext("2d");
    if (context === null) throw new Error("Missing 2D canvas context");
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    const corner = 4 * (width * 40 + width - 40);
    const y0 = Math.floor(height * 0.25);
    const y1 = Math.floor(height * 0.62);
    const x0 = Math.floor(width * 0.35);
    const x1 = Math.floor(width * 0.65);
    let sum = 0;
    let n = 0;
    const total = Math.max(1, (y1 - y0) * (x1 - x0));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = 4 * (y * width + x);
        const away = [0, 1, 2].map((k) => Math.abs((data[i + k] ?? 0) - (data[corner + k] ?? 0)));
        if (Math.max(...away) <= 24) continue;
        sum += 0.2126 * (data[i] ?? 0) + 0.7152 * (data[i + 1] ?? 0) + 0.0722 * (data[i + 2] ?? 0);
        n++;
      }
    }
    return { luminance: n > 0 ? sum / n : -1, coverage: n / total };
  }, picture.toString("base64"));
}

/** Horizontal foreground span (in pixels) inside the pelvic silhouette band in Side view. */
async function pelvicSpanPx(page: Page): Promise<number> {
  const picture = await plate(page).screenshot();
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const { width, height } = bitmap;
    const context = new OffscreenCanvas(width, height).getContext("2d");
    if (context === null) throw new Error("Missing 2D canvas context");
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    const corner = 4 * (width * 40 + width - 40);
    const y0 = Math.floor(height * 0.36);
    const y1 = Math.floor(height * 0.58);
    let minX = width;
    let maxX = -1;
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < width; x++) {
        const i = 4 * (y * width + x);
        const away = [0, 1, 2].map((k) => Math.abs((data[i + k] ?? 0) - (data[corner + k] ?? 0)));
        if (Math.max(...away) <= 24) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    return maxX >= minX ? maxX - minX : 0;
  }, picture.toString("base64"));
}

/** A card with one woman, whose cast was read. */
async function lamplighter(request: APIRequestContext): Promise<string> {
  await patchSettings(request, { castModel: "mock-cast" });
  const id = await createCharacterViaApi(request, uniqueName("Lamplighter"), {
    description: "Someone who keeps a harbour light.",
    tags: ["Multiple Subjects"],
  });
  const read = await request.post(`/api/cast/sheets/${id}`, {
    headers: unsafe(),
    data: { model: "mock-cast" },
  });
  expect(read.status()).toBe(200);
  await read.body();
  return id;
}

/** Counts the frames a page asks for, and holds back all after the next `allowed` ones. */
const watchFrames = (page: Page) =>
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
interface Frames {
  asked: number;
  allowed: number;
  held: FrameRequestCallback[];
  ask: (heard: FrameRequestCallback) => number;
}

/** Waits until the picture is finished: nothing asks for a frame any more. */
const atRest = (page: Page) =>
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
async function changed(page: Page, one: Buffer, other: Buffer): Promise<number> {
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

/** Opens a card's people, dressed, and waits for their finished picture. */
async function finished(page: Page, id: string): Promise<Buffer> {
  await openFigure(page, id);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
  await page.getByRole("button", { name: "Clothed", exact: true }).click();
  await atRest(page);
  return plate(page).screenshot();
}

test("a finished picture leaves the page at rest", async ({ page, request }) => {
  test.setTimeout(60_000);
  await watchFrames(page);
  await finished(page, await lamplighter(request));
  expect(await covered(page)).toBeGreaterThan(0.05);
  expect(
    await page.evaluate(() => (Reflect.get(window, "pageFrames") as Frames).asked),
  ).toBeGreaterThan(20);
});

test("the first frame of another size is whole", async ({ page, request }) => {
  test.setTimeout(60_000);
  await watchFrames(page);
  await finished(page, await lamplighter(request));
  // What is shown first stands for the next eight frames: hold the page there.
  await page.evaluate(() => {
    (Reflect.get(window, "pageFrames") as Frames).allowed = 4;
  });
  await page.setViewportSize({ width: 1100, height: 640 });
  await expect
    .poll(() => page.evaluate(() => (Reflect.get(window, "pageFrames") as Frames).held.length))
    .toBeGreaterThan(0);
  const first = await plate(page).screenshot();
  await page.evaluate(() => {
    const frames = Reflect.get(window, "pageFrames") as Frames;
    frames.allowed = Number.POSITIVE_INFINITY;
    for (const heard of frames.held.splice(0)) frames.ask(heard);
  });
  await atRest(page);
  expect(await changed(page, first, await plate(page).screenshot())).toBeLessThan(0.01);
});

/** Counts the shaders a page makes that read the number of a triangle. */
const watchShaders = (page: Page) =>
  page.addInitScript(() => {
    const { createShaderModule } = GPUDevice.prototype;
    Reflect.set(window, "numberingShaders", 0);
    GPUDevice.prototype.createShaderModule = function (description) {
      if (description.code.includes("primitive_index")) {
        const before = Reflect.get(window, "numberingShaders") as number;
        Reflect.set(window, "numberingShaders", before + 1);
      }
      return createShaderModule.call(this, description);
    };
  });
const numbering = (page: Page) =>
  page.evaluate(() => Reflect.get(window, "numberingShaders") as number);

test("a chip that cannot number triangles draws the same people", async ({
  context,
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const id = await lamplighter(request);
  await watchFrames(page);
  await watchShaders(page);
  const numbered = await finished(page, id);
  // One of them only tries the feature: with no other, the page would be compared with itself.
  const able = await page.evaluate(
    async () => (await navigator.gpu.requestAdapter())?.features.has("primitive-index") === true,
  );
  expect((await numbering(page)) > 1).toBe(able);
  const other = await context.newPage();
  await watchFrames(other);
  await watchShaders(other);
  await other.addInitScript(() => {
    const { has } = GPUSupportedFeatures.prototype;
    GPUSupportedFeatures.prototype.has = function (name) {
      return name !== "primitive-index" && has.call(this, name);
    };
  });
  // Skin, clothes and every strand: only the finest edges may fall otherwise.
  const drawn = await finished(other, id);
  expect(await numbering(other)).toBe(0);
  expect(await changed(page, numbered, drawn)).toBeLessThan(0.0005);
});

test("a group stands side by side, and one of them alone", async ({ page, request }) => {
  test.setTimeout(60_000);
  await patchSettings(request, { castModel: "mock-cast" });
  const id = await createCharacterViaApi(request, uniqueName("Harbour"), {
    description: "Two people who keep a harbour light.",
    tags: ["Multiple Subjects"],
  });
  const read = await request.post(`/api/cast/sheets/${id}`, {
    headers: unsafe(),
    data: { model: "mock-cast" },
  });
  expect(read.status()).toBe(200);
  await read.body();

  await openFigure(page, id);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
  await expect(
    page.getByRole("img", { name: `Figures of ${SHEET_WOMAN} and ${SHEET_MAN}` }),
  ).toBeVisible();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText(/Waist \d\d cm, hips \d\d+ cm/);
  // Each half holds one of them, and the taller man reaches higher.
  await expect
    .poll(async () => {
      const [woman, man] = await halves(page);
      if (!woman || !man) return false;
      return woman.covered > 0.05 && man.covered > 0.05 && man.top < woman.top - 10;
    })
    .toBe(true);

  // Verify State toggle visibly updates live WebGPU pelvic geometry and restores on Relaxed.
  await page.getByRole("button", { name: SHEET_MAN }).click();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  await page.getByRole("button", { name: "Side", exact: true }).click();
  const bare = page.getByRole("button", { name: "Bare", exact: true });
  const clothed = page.getByRole("button", { name: "Clothed", exact: true });
  const relaxed = page.getByRole("button", { name: "Relaxed", exact: true });
  const aroused = page.getByRole("button", { name: "Aroused", exact: true });
  await expect(bare).toHaveAttribute("aria-pressed", "true");
  await expect(relaxed).toHaveAttribute("aria-pressed", "true");
  // Wait for Side camera glide to settle before sampling the Relaxed silhouette span.
  let prevSpan = -1;
  let relaxedSpan = 0;
  await expect
    .poll(async () => {
      const span = await pelvicSpanPx(page);
      const settled = span > 25 && Math.abs(span - prevSpan) <= 1;
      prevSpan = span;
      if (settled) relaxedSpan = span;
      return settled;
    })
    .toBe(true);
  await aroused.click();
  await expect(aroused).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => pelvicSpanPx(page)).toBeGreaterThan(relaxedSpan + 8);
  await relaxed.click();
  await expect(relaxed).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => Math.abs((await pelvicSpanPx(page)) - relaxedSpan)).toBeLessThan(4);

  await page.getByRole("button", { name: SHEET_WOMAN }).click();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  // Figures stand bare by default; toggling Clothed darkens the torso/hip band on the canvas and Bare restores it.

  await page.getByRole("button", { name: "Front", exact: true }).click();
  await expect
    .poll(async () => {
      const sample = await torsoSample(page);
      return sample.coverage > 0.12 && sample.luminance > 110;
    })
    .toBe(true);
  const { luminance: bareLuma } = await torsoSample(page);
  await clothed.click();
  await expect(clothed).toHaveAttribute("aria-pressed", "true");
  await expect(relaxed).toBeHidden();
  await expect
    .poll(async () => {
      const sample = await torsoSample(page);
      return sample.coverage > 0.12 && sample.luminance < bareLuma - 20;
    })
    .toBe(true);
  await bare.click();
  await expect(bare).toHaveAttribute("aria-pressed", "true");
  await expect(relaxed).toBeVisible();
  await expect
    .poll(async () => {
      const sample = await torsoSample(page);
      return sample.coverage > 0.12 && sample.luminance > bareLuma - 12;
    })
    .toBe(true);

  await page.getByRole("button", { name: "Face", exact: true }).click();
  // Her head fills far more of the window than two whole people did.
  await expect.poll(() => covered(page)).toBeGreaterThan(0.25);
  await page.getByRole("button", { name: "Turn left" }).click();
  await expect(page.getByRole("button", { name: "Face", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});
