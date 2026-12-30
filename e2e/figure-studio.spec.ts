import type { Page } from "@playwright/test";
import { plainPng } from "../apps/server/test/image-fixtures.ts";
import { MOTION } from "../apps/web/src/figure/render/nodes.ts";
import { SHEET_MAN, SHEET_WOMAN } from "./support/cast-fixtures.ts";
import { patchSettings, readSettings } from "./support/entities.ts";
import {
  changed,
  controlFrames,
  copies,
  drawFrames,
  factsOf,
  figureCard,
  openFigure,
  plate,
  watchDetail,
} from "./support/figure.ts";
import { expect, test } from "./support/test.ts";

/*
 * The figure drawn for real: full Chromium, whose headless mode gives the
 * page the machine's own graphics device. The page keeps the production
 * policy, which the fixtures watch. Only portrait prediction uses a worker.
 */
test.use({ channel: "chromium" });

/** Furniture and cast now share the picture. The renderer already marks
 * which surface won each pixel for reprojection, including in the fallback. */
const watchSurfaces = (page: Page) =>
  page.addInitScript(() => {
    const { createTexture } = GPUDevice.prototype;
    GPUDevice.prototype.createTexture = function (descriptor) {
      const texture = createTexture.call(this, descriptor);
      if (descriptor.label === "motion" && descriptor.format === "rgba16float")
        Reflect.set(window, "visibleSurfaces", { device: this, texture });
      return texture;
    };
  });

async function pictureOf(page: Page) {
  const shot = await plate(page).screenshot();
  return page.evaluate(
    async ({ base64, roles }) => {
      const { device, texture } = Reflect.get(window, "visibleSurfaces") as {
        device: GPUDevice;
        texture: GPUTexture;
      };
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const { width, height } = bitmap;
      const context = new OffscreenCanvas(width, height).getContext("2d");
      if (!context) throw new Error("Missing 2D canvas context");
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      const rows = height - 70; // above the controls
      const { data } = context.getImageData(0, 0, width, rows);
      const bytesPerRow = Math.ceil((texture.width * 8) / 256) * 256;
      const buffer = device.createBuffer({
        size: bytesPerRow * texture.height,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
      try {
        const commands = device.createCommandEncoder();
        commands.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [
          texture.width,
          texture.height,
        ]);
        device.queue.submit([commands.finish()]);
        await buffer.mapAsync(GPUMapMode.READ);
        const surfaces = new Float16Array(buffer.getMappedRange());
        const half = Math.floor(width / 2);
        const stats = () => ({ covered: 0, top: rows, movingLeft: 0 });
        const halves = [stats(), stats()] as const;
        let span = 0,
          room = 0,
          dark = 255,
          light = 0;
        for (let y = 20; y < rows; y++) {
          const offset = Math.floor((y * texture.height) / height) * (bytesPerRow / 2);
          const counts: [number, number] = [0, 0];
          let left = width,
            right = -1;
          for (let x = 0; x < width; x++) {
            const pixel = offset + 4 * Math.floor((x * texture.width) / width);
            const role = surfaces[pixel + 3];
            const i = 4 * (y * width + x);
            const brightest = Math.max(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0);
            if (role === roles.room) {
              room++;
              dark = Math.min(dark, brightest);
              light = Math.max(light, brightest);
            }
            if (role !== roles.skin && role !== roles.historyOnly && role !== roles.hair) continue;
            const side = x < half ? 0 : 1;
            // Previous minus current world position in metres, independent of the camera.
            if (role === roles.skin && (surfaces[pixel] ?? 0) > 0.004) halves[side].movingLeft++;
            if (x >= side * half + 20 && x < (side + 1) * half - 20 && brightest > 40)
              counts[side]++;
            if (y >= Math.floor(height * 0.36) && y < Math.floor(height * 0.58) && brightest > 24) {
              left = Math.min(left, x);
              right = Math.max(right, x);
            }
          }
          span = Math.max(span, right - left);
          halves.forEach((part, side) => {
            const count = counts[side] ?? 0;
            part.covered += count / (half * rows);
            if (count > 8) part.top = Math.min(part.top, y);
          });
        }
        return { halves, span, room: room / (width * rows), contrast: light - dark };
      } finally {
        buffer.destroy();
      }
    },
    { base64: shot.toString("base64"), roles: MOTION },
  );
}

const covered = async (page: Page): Promise<number> =>
  (await pictureOf(page)).halves.reduce((sum, half) => sum + half.covered / 2, 0);

/** Widest single-row horizontal foreground span inside the pelvic band in Side view. */
const pelvicSpanPx = async (page: Page) => (await pictureOf(page)).span;

/** The controls a production build leaves out. */
async function expectNoDevTools(page: Page) {
  for (const name of ["Bare", "Clothed", "Clay"])
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
}

/** Opens a bare comparison shot on the controlled frame clock. */
async function readyFigure(page: Page, id: string): Promise<Buffer> {
  await openFigure(page, id);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
  await expectNoDevTools(page);
  await expect(page.getByRole("button", { name: "Relaxed", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await drawFrames(page);
  return plate(page).screenshot();
}

test("the first frame of another size is whole", async ({ page, request }) => {
  test.setTimeout(60_000);
  await controlFrames(page);
  await readyFigure(page, await figureCard(request, await plainPng(832, 1024)));
  await page.setViewportSize({ width: 1100, height: 640 });
  await drawFrames(page, 1);
  const first = await plate(page).screenshot();
  await drawFrames(page);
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
  const id = await figureCard(request, await plainPng(832, 1024));
  await controlFrames(page);
  await watchShaders(page);
  await watchDetail(page);
  const numbered = await readyFigure(page, id);
  // One of them only tries the feature: with no other, the page would be compared with itself.
  expect(await numbering(page), "this needs a chip that numbers triangles").toBeGreaterThan(1);
  const other = await context.newPage();
  await controlFrames(other);
  await watchShaders(other);
  await watchDetail(other);
  await other.addInitScript(() => {
    const { has } = GPUSupportedFeatures.prototype;
    // Numbering triangles and filtering float textures are optional.
    const extras = ["primitive-index", "float32-filterable"];
    GPUSupportedFeatures.prototype.has = function (name) {
      return !extras.includes(name) && has.call(this, name);
    };
  });
  // Skin, anatomy and every strand: only the finest edges may fall otherwise.
  const drawn = await readyFigure(other, id);
  expect(await numbering(other)).toBe(0);
  expect(await changed(page, numbered, drawn)).toBeLessThan(0.0005);
  for (const view of [page, other]) {
    await frameFace(view, 1);
    await expect.poll(() => copies(view), { timeout: 15000 }).toBe(1);
    await drawFrames(view);
  }
  expect(
    await changed(page, await plate(page).screenshot(), await plate(other).screenshot()),
  ).toBeLessThan(0.0005);
});

test("a figure that is edited gives back what the one before held", async ({ page, request }) => {
  test.setTimeout(90_000);
  await controlFrames(page);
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
  await readyFigure(page, await figureCard(request, await plainPng(832, 1024)));
  const editor = page.locator("details").filter({ hasText: "Adjust anatomy" }).first();
  await editor.locator("summary").click();
  const facts = factsOf(page, SHEET_WOMAN);
  const grow = async (height: number) => {
    await editor.getByRole("button", { name: `Increase ${SHEET_WOMAN} height in cm` }).click();
    await editor.getByRole("button", { name: "Apply" }).click();
    await expect(facts).toContainText(`${height} cm`);
    await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
    await drawFrames(page);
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
  const id = await figureCard(request);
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
  const id = await figureCard(request);
  await controlFrames(page);
  const sent: (string | undefined)[] = [];
  page.on("response", (response) => {
    if (response.url().includes(".gnm")) sent.push(response.headers()["content-encoding"]);
  });
  // The renderer and the graphics driver report what they could not make sense of here.
  const complaints: string[] = [];
  page.on("console", (message) => {
    if (["warning", "error"].includes(message.type())) complaints.push(message.text());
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
    // Each device compiles for itself: what an earlier studio had ready is no help to the next.
    const ahead = new WeakMap<GPUDevice, Set<string>>();
    const late: string[] = [];
    Reflect.set(window, "lateShaders", late);
    const note = (
      device: GPUDevice,
      kind: "early" | "late",
      stages: (GPUProgrammableStage | undefined)[],
      state = "",
    ) => {
      const text = stages.map((stage) => (stage && code.get(stage.module)) ?? "");
      const key = text.join("\n") + state;
      const ready = ahead.get(device) ?? new Set();
      ahead.set(device, ready);
      if (kind === "early") ready.add(key);
      else if (!ready.has(key) && Math.max(...text.map(({ length }) => length)) > 10_000) {
        late.push(text.at(-1)?.slice(0, 200) ?? "");
      }
    };
    const stateOf = (d: GPURenderPipelineDescriptor) =>
      JSON.stringify([d.vertex.buffers, d.fragment?.targets, d.primitive, d.depthStencil]);
    const { prototype } = GPUDevice;
    const plain = prototype.createRenderPipeline;
    prototype.createRenderPipeline = function (d) {
      note(this, "late", [d.vertex, d.fragment], stateOf(d));
      return plain.call(this, d);
    };
    const beside = prototype.createRenderPipelineAsync;
    prototype.createRenderPipelineAsync = function (d) {
      note(this, "early", [d.vertex, d.fragment], stateOf(d));
      return beside.call(this, d);
    };
    const compute = prototype.createComputePipeline;
    prototype.createComputePipeline = function (d) {
      note(this, "late", [d.compute]);
      return compute.call(this, d);
    };
    const computeBeside = prototype.createComputePipelineAsync;
    prototype.createComputePipelineAsync = function (d) {
      note(this, "early", [d.compute]);
      return computeBeside.call(this, d);
    };
  });
  await openFigure(page, id);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
  await page.getByRole("button", { name: "Aroused", exact: true }).click();
  await drawFrames(page);
  await page.getByRole("button", { name: "Relaxed", exact: true }).click();
  await drawFrames(page);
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

  // The tab keeps the calculated body, and the next studio still has every shader to make.
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(plate(page)).toHaveCount(0);
  await page.goBack();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
  await drawFrames(page);
  expect(await page.evaluate(() => Reflect.get(window, "lateShaders") as string[])).toEqual([]);
  expect(complaints).toEqual([]);
});

test("a group stands side by side, and one of them alone", async ({ page, request }) => {
  test.setTimeout(60_000);
  await controlFrames(page);
  await watchSurfaces(page);
  const id = await figureCard(request);
  await openFigure(page, id);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
  await drawFrames(page, 2);
  await expect(
    page.getByRole("img", { name: `Figures of ${SHEET_WOMAN} and ${SHEET_MAN}` }),
  ).toBeVisible();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText(/Waist \d\d cm, hips \d\d+ cm/);
  // Each half holds one of them, and the taller man reaches higher.
  const {
    halves: [woman, man],
    room,
    contrast,
  } = await pictureOf(page);
  // A substantial, visibly detailed room surrounds the cast above the floor.
  expect(room).toBeGreaterThan(0.25);
  expect(contrast).toBeGreaterThan(80);
  expect(
    woman && man && woman.covered > 0.05 && man.covered > 0.05 && man.top < woman.top - 10,
  ).toBe(true);
  const together = ((woman?.covered ?? 0) + (man?.covered ?? 0)) / 2;

  // Drag the row left. Both bodies should move in the simulation. An orbit
  // around a stationary row would only show the tiny changes from Idle.
  const box = await plate(page).locator("canvas").boundingBox();
  if (!box) throw new Error("Missing figure canvas");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 80, y);
  await page.mouse.up();
  await drawFrames(page, 6, 1000 / 60);
  for (const half of (await pictureOf(page)).halves) {
    expect(half.movingLeft).toBeGreaterThan(box.width * box.height * 0.005);
  }

  // Verify live builds stay bare with no development tools and State visibly updates pelvic geometry.
  await page.getByRole("button", { name: SHEET_MAN }).click();
  await drawFrames(page, 1);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  await page.getByRole("button", { name: "Side", exact: true }).click();
  await expectNoDevTools(page);
  const relaxed = page.getByRole("button", { name: "Relaxed", exact: true });
  const aroused = page.getByRole("button", { name: "Aroused", exact: true });
  await expect(relaxed).toHaveAttribute("aria-pressed", "true");
  await drawFrames(page, 2);
  const relaxedSpan = await pelvicSpanPx(page);
  expect(relaxedSpan).toBeGreaterThan(25);
  await aroused.click();
  await expect(aroused).toHaveAttribute("aria-pressed", "true");
  await drawFrames(page, 2);
  expect(await pelvicSpanPx(page)).toBeGreaterThan(relaxedSpan + 8);
  await relaxed.click();
  await expect(relaxed).toHaveAttribute("aria-pressed", "true");
  await drawFrames(page, 2);
  expect(Math.abs((await pelvicSpanPx(page)) - relaxedSpan)).toBeLessThan(4);

  await page.getByRole("button", { name: SHEET_WOMAN }).click();
  await drawFrames(page, 1);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  await page.getByRole("button", { name: "Front", exact: true }).click();
  await expect(relaxed).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Face", exact: true }).click();
  await drawFrames(page, 2);
  // Her head fills far more of the window than two whole people did.
  expect(await covered(page)).toBeGreaterThan(1.5 * together);
  await page.getByRole("button", { name: "Turn left" }).click();
  await expect(page.getByRole("button", { name: "Face", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  // Standing restores a head-on, full-length view even after a manual turn.
  const standing = page.getByRole("button", { name: "Standing", exact: true });
  await standing.click();
  await drawFrames(page, 2);
  await expect(page.getByRole("button", { name: "Front", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const fullLength = await covered(page);
  expect(fullLength).toBeGreaterThan(0.025);
  expect(fullLength).toBeLessThan(1.5 * together);
  const side = page.getByRole("button", { name: "Side", exact: true });
  await side.click();
  await expect(side).toHaveAttribute("aria-pressed", "true");
  await expect(standing).toHaveAttribute("aria-pressed", "true");
});

test("saved pose and framing open the viewer and local changes last one visit", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const defaults = { figureMotion: "standing", figureView: "side" } as const;
  await patchSettings(request, defaults);
  await openFigure(page, await figureCard(request));
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
  for (const name of ["Standing", "Side"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  }
  const idle = page.getByRole("button", { name: "Idle", exact: true });
  const walk = page.getByRole("button", { name: "Walk", exact: true });
  const bend = page.getByRole("button", { name: "Bend", exact: true });
  const front = page.getByRole("button", { name: "Front", exact: true });
  await front.click();
  await idle.click();
  await expect(idle).toHaveAttribute("aria-pressed", "true");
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

  await page.getByRole("button", { name: "Aroused", exact: true }).click();
  await expect(bend).toHaveAttribute("aria-pressed", "true");
  await expect(front).toHaveAttribute("aria-pressed", "true");
  await idle.click();
  await expect(idle).toHaveAttribute("aria-pressed", "true");
  const arousedPose = await plate(page).screenshot();
  await expect
    .poll(async () => changed(page, arousedPose, await plate(page).screenshot()))
    .toBeGreaterThan(0.005);
  expect(await readSettings(request)).toMatchObject(defaults);
});

const portraitUrl = "**/assets/face-hd-*.avif";

async function frameFace(page: Page, frames = 16) {
  const button = page.getByRole("button", { name: "Face", exact: true });
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await drawFrames(page, frames);
}

test("a close-up adds fine detail when the shared 4K map arrives", async ({ page, request }) => {
  test.setTimeout(100000);
  await controlFrames(page);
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
    await readyFigure(page, await figureCard(request, await plainPng(832, 1024)));
    await page.getByRole("button", { name: SHEET_WOMAN, exact: true }).click();
    await drawFrames(page);
    expect(asked).toBe(0);
    await frameFace(page);
    expect(asked).toBe(1);
    const box = await plate(page).boundingBox();
    if (!box) throw new Error("Missing portrait canvas");
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.42);
    await page.mouse.wheel(0, -340);
    await drawFrames(page, 16, 100);
    waiting = await plate(page).screenshot();
    expect(await copies(page)).toBe(0);
  } finally {
    gate.resolve();
  }
  await expect.poll(() => copies(page), { timeout: 15000 }).toBe(1);
  await drawFrames(page);
  const detailed = await plate(page).screenshot();
  // Fine shading changes many pixels slightly, without shifting the face.
  expect(await changed(page, waiting, detailed, 5)).toBeGreaterThan(0.01);
  expect(await changed(page, waiting, detailed)).toBeLessThan(0.002);
  await page.getByRole("button", { name: "Front", exact: true }).click();
  await drawFrames(page);
  await page.getByRole("button", { name: SHEET_MAN, exact: true }).click();
  await drawFrames(page);
  await frameFace(page);
  expect(asked).toBe(1);
  expect(await copies(page)).toBe(1);
});

test("an undecodable optional face map leaves the base face usable", async ({ page, request }) => {
  test.setTimeout(80000);
  await controlFrames(page);
  await watchSurfaces(page);
  let asked = 0;
  await page.route(portraitUrl, async (route) => {
    asked++;
    await route.fulfill({ contentType: "image/avif", body: "truncated" });
  });
  await readyFigure(page, await figureCard(request, await plainPng(832, 1024)));
  await frameFace(page);
  expect(asked).toBe(1);
  expect(await covered(page)).toBeGreaterThan(0.05);
  const first = await plate(page).screenshot();
  await page.getByRole("button", { name: "Front", exact: true }).click();
  await drawFrames(page);
  await frameFace(page);
  expect(await changed(page, first, await plate(page).screenshot())).toBeLessThan(0.005);
  expect(asked).toBe(1);
});
