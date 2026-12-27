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
async function changed(page: Page, one: Buffer, other: Buffer, threshold = 40): Promise<number> {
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

test("a chip with none of the extras draws the same people", async ({ context, page, request }) => {
  test.setTimeout(90_000);
  const id = await lamplighter(request);
  await watchFrames(page);
  await watchShaders(page);
  await watchDetail(page);
  const numbered = await finished(page, id);
  // One of them only tries the feature: with no other, the page would be compared with itself.
  expect(await numbering(page), "this needs a chip that numbers triangles").toBeGreaterThan(1);
  const other = await context.newPage();
  await watchFrames(other);
  await watchShaders(other);
  await watchDetail(other);
  await other.addInitScript(() => {
    const { has } = GPUSupportedFeatures.prototype;
    // Numbering triangles, and filtering and blending the finest pictures: phones often lack them.
    const extras = ["primitive-index", "float32-filterable", "float32-blendable"];
    GPUSupportedFeatures.prototype.has = function (name) {
      return !extras.includes(name) && has.call(this, name);
    };
  });
  // Skin, clothes and every strand: only the finest edges may fall otherwise.
  const drawn = await finished(other, id);
  expect(await numbering(other)).toBe(0);
  expect(await changed(page, numbered, drawn)).toBeLessThan(0.0005);
  for (const view of [page, other]) {
    await frameFace(view);
    await expect.poll(() => copies(view), { timeout: 15000 }).toBe(1);
    await atRest(view);
  }
  expect(
    await changed(page, await plate(page).screenshot(), await plate(other).screenshot()),
  ).toBeLessThan(0.0005);
});

test("a figure that is edited gives back what the one before held", async ({ page, request }) => {
  test.setTimeout(90_000);
  await watchFrames(page);
  await page.addInitScript(() => {
    const { createBuffer } = GPUDevice.prototype;
    const { destroy } = GPUBuffer.prototype;
    const live = new Set<GPUBuffer>();
    GPUDevice.prototype.createBuffer = function (description) {
      const made = createBuffer.call(this, description);
      live.add(made);
      return made;
    };
    GPUBuffer.prototype.destroy = function () {
      live.delete(this);
      return destroy.call(this);
    };
    Reflect.set(window, "heldBytes", () => [...live].reduce((sum, { size }) => sum + size, 0));
  });
  const held = () => page.evaluate(() => (Reflect.get(window, "heldBytes") as () => number)());
  await finished(page, await lamplighter(request));
  const editor = page.locator("details").filter({ hasText: "Adjust anatomy" }).first();
  await editor.locator("summary").click();
  const facts = factsOf(page, SHEET_WOMAN);
  const grow = async (height: number) => {
    await editor.getByRole("button", { name: `Increase ${SHEET_WOMAN} height in cm` }).click();
    await editor.getByRole("button", { name: "Apply" }).click();
    await expect(facts).toContainText(`${height} cm`);
    await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
    await atRest(page);
  };
  await grow(169);
  const once = await held();
  expect(once).toBeGreaterThan(0);
  await grow(170);
  await grow(171);
  // Someone who is changed again before they are calculated leaves nothing either.
  for (const height of [172, 173]) {
    await editor.getByRole("button", { name: `Increase ${SHEET_WOMAN} height in cm` }).click();
    await editor.getByRole("button", { name: "Apply" }).click();
    await expect(facts).toContainText(`${height} cm`);
  }
  await grow(174);
  expect((await held()) / once).toBeLessThan(1.05);
});

test("the skin's shaders are made while the body is calculated", async ({ page, request }) => {
  test.setTimeout(60_000);
  const id = await lamplighter(request);
  // Holds a body's calculation between two slices, and the last scan until that is under way.
  await page.addInitScript(() => {
    const { createShaderModule } = GPUDevice.prototype;
    const goOn = Promise.withResolvers<void>();
    const seen = { held: false, skins: 0, goOn: () => goOn.resolve() };
    Reflect.set(window, "calculation", seen);
    GPUDevice.prototype.createShaderModule = function (description) {
      // Nothing else reads so many pictures.
      if (description.code.split("texture_2d<f32>").length > 10) seen.skins++;
      return createShaderModule.call(this, description);
    };
    const { postTask } = Scheduler.prototype;
    Scheduler.prototype.postTask = async function (this: Scheduler, ...task: never) {
      const status = document.querySelector('[data-figure="building"]')?.textContent;
      if (status?.includes("Building")) {
        seen.held = true;
        await goOn.promise;
      }
      return postTask.apply(this, task);
    } as typeof postTask;
  });
  interface Seen {
    held: boolean;
    skins: number;
    goOn: () => void;
  }
  const seen = () =>
    page.evaluate(() => {
      const { held, skins } = Reflect.get(window, "calculation") as Seen;
      return { held, skins };
    });
  const late = Promise.withResolvers<void>();
  await page.route("**/assets/pores*.avif", async (route) => {
    await late.promise;
    await route.continue();
  });
  await openFigure(page, id);
  await expect.poll(seen, { timeout: 20_000 }).toEqual({ held: true, skins: 0 });
  late.resolve();
  await expect.poll(async () => (await seen()).skins).toBeGreaterThan(0);
  await page.evaluate(() => (Reflect.get(window, "calculation") as Seen).goOn());
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
});

test("no large shader is left for a frame to compile", async ({ page, request }) => {
  test.setTimeout(60_000);
  const id = await lamplighter(request);
  await watchFrames(page);
  const sent: (string | undefined)[] = [];
  page.on("response", (response) => {
    if (response.url().includes(".gnm")) sent.push(response.headers()["content-encoding"]);
  });
  // A driver compiles what is asked for the plain way one after another, and takes seconds to.
  await page.addInitScript(() => {
    const { createShaderModule } = GPUDevice.prototype;
    const code = new WeakMap<GPUShaderModule, string>();
    GPUDevice.prototype.createShaderModule = function (description) {
      const made = createShaderModule.call(this, description);
      code.set(made, description.code);
      return made;
    };
    const ahead = new Set<string>();
    const late: string[] = [];
    Reflect.set(window, "lateShaders", late);
    const note = (
      kind: "early" | "late",
      stages: (GPUProgrammableStage | undefined)[],
      state = "",
    ) => {
      const text = stages.map((stage) => (stage && code.get(stage.module)) ?? "");
      const key = text.join("\n") + state;
      if (kind === "early") ahead.add(key);
      else if (!ahead.has(key) && Math.max(...text.map(({ length }) => length)) > 10_000) {
        late.push(text.at(-1)?.slice(0, 200) ?? "");
      }
    };
    const stateOf = (d: GPURenderPipelineDescriptor) =>
      JSON.stringify([d.vertex.buffers, d.fragment?.targets, d.primitive, d.depthStencil]);
    const { prototype } = GPUDevice;
    const plain = prototype.createRenderPipeline;
    prototype.createRenderPipeline = function (d) {
      note("late", [d.vertex, d.fragment], stateOf(d));
      return plain.call(this, d);
    };
    const beside = prototype.createRenderPipelineAsync;
    prototype.createRenderPipelineAsync = function (d) {
      note("early", [d.vertex, d.fragment], stateOf(d));
      return beside.call(this, d);
    };
    const compute = prototype.createComputePipeline;
    prototype.createComputePipeline = function (d) {
      note("late", [d.compute]);
      return compute.call(this, d);
    };
    const computeBeside = prototype.createComputePipelineAsync;
    prototype.createComputePipelineAsync = function (d) {
      note("early", [d.compute]);
      return computeBeside.call(this, d);
    };
  });
  await openFigure(page, id);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
  await page.getByRole("button", { name: "Clothed", exact: true }).click();
  await atRest(page);
  expect(await page.evaluate(() => Reflect.get(window, "lateShaders") as string[])).toEqual([]);
  // The browser unzips the model beside the page's own work, not on its thread.
  expect(sent).toEqual(["gzip"]);
  // The calculation waits for the model alone, so the scans do not share the line with it.
  const early = await page.evaluate(() => {
    const loaded = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    const model = loaded.find(({ name }) => name.endsWith(".gnm"));
    const scans = loaded.filter(({ name }) => name.endsWith(".avif"));
    return {
      scans: scans.length,
      early: scans.filter((s) => s.startTime < (model?.responseEnd ?? Infinity)).length,
    };
  });
  expect(early).toEqual({ scans: 11, early: 0 });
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

test("bare motion animates live soft tissue and returns cleanly to rest", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await watchFrames(page);
  const id = await lamplighter(request);
  await openFigure(page, id);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
  await atRest(page);

  const still = page.getByRole("button", { name: "Still", exact: true });
  const walk = page.getByRole("button", { name: "Walk", exact: true });
  const bend = page.getByRole("button", { name: "Bend", exact: true });
  await expect(still).toHaveAttribute("aria-pressed", "true");
  const restShot = await plate(page).screenshot();

  // Walk pumps live WebGPU frames and visibly animates the figure across time.
  await walk.click();
  await expect(walk).toHaveAttribute("aria-pressed", "true");
  let walkStart: Buffer | null = null;
  await expect
    .poll(async () => {
      const shot = await plate(page).screenshot();
      if (walkStart === null) {
        if ((await changed(page, restShot, shot)) > 0.005) walkStart = shot;
        return 0;
      }
      return changed(page, walkStart, shot);
    })
    .toBeGreaterThan(0.005);

  // Deep bend visibly articulates hips/knees/elbows and soft tissue away from standing rest.
  await bend.click();
  await expect(bend).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => changed(page, restShot, await plate(page).screenshot()))
    .toBeGreaterThan(0.015);

  // Returning to Still restores resting equilibrium and stops asking for animation frames.
  await still.click();
  await expect(still).toHaveAttribute("aria-pressed", "true");
  await atRest(page);
  const restoredShot = await plate(page).screenshot();
  expect(await changed(page, restShot, restoredShot)).toBeLessThan(0.005);

  // Switching to Clothed hides bare motion controls and stays at rest.
  await page.getByRole("button", { name: "Clothed", exact: true }).click();
  await expect(still).toBeHidden();
  await atRest(page);
});

const portraitUrl = "**/assets/face-hd-*.avif";
const watchDetail = (page: Page) =>
  page.addInitScript(() => {
    let copies = 0;
    const { copyExternalImageToTexture } = GPUQueue.prototype;
    GPUQueue.prototype.copyExternalImageToTexture = function (source, destination, size) {
      const bitmap = source.source;
      if (bitmap instanceof ImageBitmap && bitmap.width === 4096 && bitmap.height === 4096)
        copies++;
      return Reflect.apply(copyExternalImageToTexture, this, [source, destination, size]);
    };
    Reflect.set(window, "portraitCopies", () => copies);
  });
const copies = (page: Page) =>
  page.evaluate(() => (Reflect.get(window, "portraitCopies") as () => number)());

async function frameFace(page: Page) {
  const button = page.getByRole("button", { name: "Face", exact: true });
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await atRest(page);
}

test("a moving face returns to its neutral pose and stops drawing", async ({ page, request }) => {
  test.setTimeout(90000);
  await watchFrames(page);
  await watchDetail(page);
  await openFigure(page, await lamplighter(request));
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40000 });
  await frameFace(page);
  await expect.poll(() => copies(page), { timeout: 15000 }).toBe(1);
  await atRest(page);
  const still = await plate(page).screenshot();
  const idle = page.getByRole("button", { name: "Idle", exact: true });
  await idle.click();
  await expect(idle).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => changed(page, still, await plate(page).screenshot()))
    .toBeGreaterThan(0.01);
  await page.getByRole("button", { name: "Still", exact: true }).click();
  await atRest(page);
  expect(await changed(page, still, await plate(page).screenshot())).toBeLessThan(0.005);
});

test("a close-up adds fine detail when the shared 4K map arrives", async ({ page, request }) => {
  test.setTimeout(100000);
  await watchFrames(page);
  await watchDetail(page);
  let asked = 0;
  const gate = Promise.withResolvers<void>();
  await page.route(portraitUrl, async (route) => {
    asked++;
    await gate.promise;
    await route.continue();
  });
  await page.setViewportSize({ width: 1550, height: 1200 });
  let waiting: Buffer;
  try {
    await finished(page, await lamplighter(request));
    await page.getByRole("button", { name: SHEET_WOMAN, exact: true }).click();
    await atRest(page);
    expect(asked).toBe(0);
    await frameFace(page);
    expect(asked).toBe(1);
    const box = await plate(page).boundingBox();
    if (!box) throw new Error("Missing portrait canvas");
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.42);
    await page.mouse.wheel(0, -340);
    await atRest(page);
    waiting = await plate(page).screenshot();
    expect(await copies(page)).toBe(0);
  } finally {
    gate.resolve();
  }
  await expect.poll(() => copies(page), { timeout: 15000 }).toBe(1);
  await atRest(page);
  const detailed = await plate(page).screenshot();
  // Fine shading changes many pixels slightly, without shifting the face.
  expect(await changed(page, waiting, detailed, 5)).toBeGreaterThan(0.01);
  expect(await changed(page, waiting, detailed)).toBeLessThan(0.002);
  await page.getByRole("button", { name: "Front", exact: true }).click();
  await atRest(page);
  await page.getByRole("button", { name: SHEET_MAN, exact: true }).click();
  await atRest(page);
  await frameFace(page);
  expect(asked).toBe(1);
  expect(await copies(page)).toBe(1);
});

test("an undecodable optional face map leaves the base face usable", async ({ page, request }) => {
  test.setTimeout(80000);
  await watchFrames(page);
  let asked = 0;
  await page.route(portraitUrl, async (route) => {
    asked++;
    await route.fulfill({ contentType: "image/avif", body: "truncated" });
  });
  await finished(page, await lamplighter(request));
  await frameFace(page);
  expect(asked).toBe(1);
  expect(await covered(page)).toBeGreaterThan(0.05);
  const first = await plate(page).screenshot();
  await page.getByRole("button", { name: "Front", exact: true }).click();
  await atRest(page);
  await frameFace(page);
  expect(await changed(page, first, await plate(page).screenshot())).toBeLessThan(0.005);
  expect(asked).toBe(1);
});
