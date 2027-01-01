import type { Page } from "@playwright/test";
import { plainPng } from "../apps/server/test/image-fixtures.ts";
import { MOTION } from "../apps/web/src/figure/render/nodes.ts";
import { SHEET_MAN, SHEET_WOMAN } from "./support/cast-fixtures.ts";
import { lastReply, messages, openChat, send } from "./support/chat.ts";
import { openSession, patchSettings } from "./support/entities.ts";
import {
  button,
  controlFrames,
  copies,
  drawFrames,
  editorOf,
  factsOf,
  figureCard,
  openFigure,
  plate,
  ready,
  watchDetail,
} from "./support/figure.ts";
import { expectSound } from "./support/layout.ts";
import { expect, test } from "./support/test.ts";

/*
 * The figure drawn for real: full Chromium, whose headless mode gives the
 * page the machine's own graphics device. The page keeps the production
 * policy, which the fixtures watch.
 */
test.use({ channel: "chromium" });
test.setTimeout(90_000);

/** The renderer marks which surface won each pixel, in a texture of its own. */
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

/**
 * What the last frame shows: for each half of the window the share its people
 * cover, how high they reach (0 at the top) and the share that moves left; the
 * share of the room behind them; and the widest row across the hips.
 */
const pictureOf = (page: Page) =>
  page.evaluate(async (roles) => {
    const { device, texture } = Reflect.get(window, "visibleSurfaces") as {
      device: GPUDevice;
      texture: GPUTexture;
    };
    const { width, height } = texture;
    const bytesPerRow = Math.ceil((width * 8) / 256) * 256;
    const buffer = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const commands = device.createCommandEncoder();
    commands.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([commands.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const surfaces = new Float16Array(buffer.getMappedRange());
    const canvas = document.querySelector("[data-figure] canvas")?.getBoundingClientRect();
    if (!canvas) throw new Error("Missing figure canvas");
    const tip = document.querySelector("[data-fingertip]")?.getBoundingClientRect();
    const tx = tip ? (width * (tip.left - canvas.left)) / canvas.width : -width;
    const ty = tip ? (height * (tip.top - canvas.top)) / canvas.height : -height;
    let press = 0,
      rebound = 0;
    const halves = [0, 1].map(() => ({ covered: 0, top: 1, movingLeft: 0 }));
    let room = 0,
      hips = 0;
    for (let y = 0; y < height; y++) {
      const counts = [0, 0];
      let left = width,
        right = 0;
      for (let x = 0; x < width; x++) {
        const pixel = y * (bytesPerRow / 2) + 4 * x;
        const role = surfaces[pixel + 3];
        if (role === roles.room) room++;
        if (role !== roles.skin && role !== roles.historyOnly && role !== roles.hair) continue;
        const side = x < width / 2 ? 0 : 1;
        counts[side] = (counts[side] ?? 0) + 1;
        const half = halves[side];
        // Previous minus current world position in metres, whatever the camera does.
        if (half && role === roles.skin && (surfaces[pixel] ?? 0) > 0.004) half.movingLeft++;
        if (
          role === roles.skin &&
          Math.abs(x - tx) < 0.02 * height &&
          Math.abs(y - ty) < 0.02 * height
        ) {
          const retreat = surfaces[pixel + 2] ?? 0;
          press = Math.max(press, retreat);
          rebound = Math.max(rebound, -retreat);
        }
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
      if (y > 0.36 * height && y < 0.58 * height) hips = Math.max(hips, (right - left) / width);
      halves.forEach((half, side) => {
        const count = counts[side] ?? 0;
        half.covered += count;
        if (count > 0.01 * width) half.top = Math.min(half.top, y / height);
      });
    }
    buffer.destroy();
    const area = width * height;
    for (const half of halves) {
      half.covered /= area / 2;
      half.movingLeft /= area / 2;
    }
    const [left, right] = halves;
    if (!left || !right) throw new Error("A window has two halves");
    return {
      left,
      right,
      room: room / area,
      hips,
      covered: (left.covered + right.covered) / 2,
      press,
      rebound,
    };
  }, MOTION);

test("a group stands side by side in its room, moves, and shows one of them close", async ({
  page,
  request,
}) => {
  await controlFrames(page);
  await watchSurfaces(page);
  await watchDetail(page);
  await openFigure(page, await figureCard(request));
  await ready(page);
  await drawFrames(page, 2);
  await expect(factsOf(page, SHEET_WOMAN)).toContainText(/Waist \d\d cm, hips \d\d+ cm/);
  const together = await pictureOf(page);
  expect(together.room).toBeGreaterThan(0.25);
  expect(together.left.covered).toBeGreaterThan(0.05);
  expect(together.right.covered).toBeGreaterThan(0.05);
  // The man on the right is the taller.
  expect(together.right.top).toBeLessThan(together.left.top - 0.01);

  // Dragging turns the people, not the camera about them.
  const box = await plate(page).locator("canvas").boundingBox();
  if (!box) throw new Error("Missing figure canvas");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 80, y);
  await page.mouse.up();
  await drawFrames(page, 6, 1000 / 60);
  const turning = await pictureOf(page);
  expect(turning.left.movingLeft).toBeGreaterThan(0.005);
  expect(turning.right.movingLeft).toBeGreaterThan(0.005);

  await button(page, SHEET_MAN).click();
  await drawFrames(page, 1);
  await ready(page);
  await button(page, "Side").click();
  const across = async (state: string) => {
    await button(page, state).click();
    await expect(button(page, state)).toHaveAttribute("aria-pressed", "true");
    await drawFrames(page, 2);
    return (await pictureOf(page)).hips;
  };
  const relaxed = await across("Relaxed");
  expect(await across("Aroused")).toBeGreaterThan(relaxed + 0.005);
  expect(Math.abs((await across("Relaxed")) - relaxed)).toBeLessThan(0.004);
  for (const name of ["Bare", "Clothed", "Clay"]) await expect(button(page, name)).toHaveCount(0); // for development alone

  expect(await copies(page)).toBe(0);
  await button(page, "Face").click();
  await drawFrames(page, 2);
  expect((await pictureOf(page)).covered).toBeGreaterThan(1.5 * together.covered);
  // Close to a face the finest map of the skin is fetched.
  await expect.poll(() => copies(page), { timeout: 15_000 }).toBe(1);
  await button(page, "Standing").click();
  await expect(button(page, "Front")).toHaveAttribute("aria-pressed", "true");
  await drawFrames(page, 2);
  expect((await pictureOf(page)).covered).toBeLessThan(1.5 * together.covered);

  // The actual skin under a stationary fingertip retreats, then springs
  // back. Read its world-space motion, independently of the contact mark.
  const tip = plate(page).locator("[data-fingertip]");
  await button(page, "Touch figure").focus();
  await page.keyboard.down("Space");
  await expect(tip).toHaveAttribute("data-fingertip", "press");
  await drawFrames(page, 1, 1000 / 60);
  expect((await pictureOf(page)).press).toBeGreaterThan(0.0005);
  await drawFrames(page, 24, 1000 / 60);
  // A modifier pressed after Space must not swallow the release.
  await page.keyboard.down("Alt");
  await page.keyboard.up("Space");
  await page.keyboard.up("Alt");
  await expect(tip).toHaveAttribute("data-fingertip", "aim");
  await drawFrames(page, 1, 1000 / 60);
  expect((await pictureOf(page)).rebound).toBeGreaterThan(0.0005);

  // Hold a turn long enough for the wall clock to run ahead. A change of
  // state must keep the same narrow side view when it resets the solver.
  await button(page, "Turn").click();
  await drawFrames(page, 2);
  await button(page, "Touch figure").focus();
  await page.keyboard.down("Space");
  await expect(tip).toHaveAttribute("data-fingertip", "press");
  await drawFrames(page, 24, 1000 / 15);
  await page.keyboard.up("Space");
  await drawFrames(page, 21, 1000 / 15);
  const heldTurn = (await pictureOf(page)).covered;
  await button(page, "Cold").click();
  await drawFrames(page, 2);
  expect(Math.abs((await pictureOf(page)).covered - heldTurn)).toBeLessThan(heldTurn * 0.1);
});

test("a plain chip and a broken face map still show the figure in the saved pose", async ({
  page,
  request,
}) => {
  await patchSettings(request, { figureMotion: "standing", figureView: "side" });
  await controlFrames(page);
  await watchSurfaces(page);
  await page.addInitScript(() => {
    const { has } = GPUSupportedFeatures.prototype;
    // Numbering triangles and filtering float textures are optional.
    const extras = ["primitive-index", "float32-filterable"];
    GPUSupportedFeatures.prototype.has = function (name) {
      return !extras.includes(name) && has.call(this, name);
    };
  });
  await page.route("**/assets/face-hd-*.avif", (route) =>
    route.fulfill({ contentType: "image/avif", body: "truncated" }),
  );
  await openFigure(page, await figureCard(request, await plainPng(832, 1024)));
  await ready(page);
  for (const name of ["Standing", "Side"])
    await expect(button(page, name)).toHaveAttribute("aria-pressed", "true");
  await drawFrames(page, 4);
  const { covered, room } = await pictureOf(page);
  expect(covered).toBeGreaterThan(0.03);
  expect(room).toBeGreaterThan(0.25);
  await button(page, "Face").click();
  await drawFrames(page, 4);
  expect((await pictureOf(page)).covered).toBeGreaterThan(1.5 * covered);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
});

test("a figure that is edited gives back what the one before held", async ({ page, request }) => {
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
  await openFigure(page, await figureCard(request));
  await button(page, SHEET_WOMAN).click();
  await ready(page);
  await editorOf(page).locator("summary").click();
  const increase = button(page, `Increase ${SHEET_WOMAN} height in cm`);
  await increase.click();
  await button(page, "Preview").click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("169 cm");
  await ready(page);
  await button(page, "Show saved").click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("168 cm");
  await button(page, "Discard").click();
  const grow = async (height: number) => {
    await increase.click();
    await editorOf(page).getByRole("button", { name: "Apply" }).click();
    await expect(factsOf(page, SHEET_WOMAN)).toContainText(`${height} cm`);
  };
  await grow(169);
  await ready(page);
  await drawFrames(page, 2);
  const once = await held();
  expect(once).toBeGreaterThan(0);
  // The first of these is changed again before it is calculated.
  await grow(170);
  await grow(171);
  await ready(page);
  await drawFrames(page, 2);
  expect((await held()) / once).toBeLessThan(1.05);

  // Refit just the scalp several times, then save the draft. The chosen
  // expression stays on stage and old guide buffers must be released.
  await button(page, "Eyes, Natural").click();
  await button(page, "Watery").click();
  await page.keyboard.press("Escape");
  const editor = editorOf(page);
  await editor.getByRole("button", { name: /^Hair / }).click();
  // Returning a custom length to the card must also leave live preview.
  const crown = editor.getByRole("slider", { name: "Crown length", exact: true });
  const original = await crown.inputValue();
  const cut = editor.getByRole("combobox", { name: "Hairstyle", exact: true });
  await crown.press("ArrowRight");
  await expect(cut).toHaveText("Custom");
  await cut.click();
  await page.getByRole("option", { name: /From card/ }).click();
  await expect(crown).toHaveValue(original);
  await expect(editor).not.toContainText("Preview only");
  await crown.press("ArrowRight");
  await expect(cut).toHaveText("Custom");
  await button(page, "Discard").click();
  await button(page, "Copper hair").click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText(/copper/i);
  await ready(page);
  await drawFrames(page, 2);
  // A dye alone keeps the existing body, strands and their buffers.
  expect(await held()).toBeLessThan(1.05 * once);
  await button(page, "Style hair on figure").click();
  // Switching to a cached, unchanged fit reuses the pending presentation.
  await drawFrames(page, 1);
  await ready(page);
  await button(page, "Curl").click();
  await expectSound(page);
  await page.getByRole("button", { name: /tool size and strength/i }).click();
  const curl = button(page, "Curl section");
  await curl.focus();
  await page.keyboard.press("Enter");
  const undo = button(page, "Undo hair edit");
  await expect(undo).toBeEnabled();
  await ready(page);
  await expect(curl).toBeFocused();
  await page.keyboard.press("Escape");
  await undo.click();
  await ready(page);
  await button(page, "Redo hair edit").click();
  await ready(page);
  await button(page, "Done").click();
  await expect(button(page, "Eyes, Watery")).toBeVisible();
  await expect(button(page, "Show saved")).toBeVisible();
  await editor.getByRole("button", { name: "Apply" }).click();
  // The pending cut already says Custom. Wait for the saved fit before
  // releasing the frame that presents it.
  await expect(editor.getByText("Saved to this card")).toBeVisible();
  await expect(editor.getByRole("button", { name: /^Hair Custom/ })).toBeVisible();
  await drawFrames(page, 1);
  await ready(page);
  await drawFrames(page, 2);
  expect((await held()) / once).toBeLessThan(1.05);
});

test("no large shader is left for a frame to compile, on a first visit and the next", async ({
  page,
  request,
}) => {
  await controlFrames(page);
  // The renderer and the graphics driver report what they could not make sense of here.
  const complaints: string[] = [];
  page.on("console", (message) => {
    if (["warning", "error"].includes(message.type())) complaints.push(message.text());
  });
  // A driver compiles what is asked for the plain way one after another, and takes seconds to.
  await page.addInitScript(() => {
    const { prototype } = GPUDevice;
    const code = new WeakMap<GPUShaderModule, string>();
    const { createShaderModule } = prototype;
    prototype.createShaderModule = function (description) {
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
      early: boolean,
      stages: (GPUProgrammableStage | undefined)[],
      state = "",
    ) => {
      const text = stages.map((stage) => (stage && code.get(stage.module)) ?? "");
      const key = text.join("\n") + state;
      const prepared = ahead.get(device) ?? new Set();
      ahead.set(device, prepared);
      if (early) prepared.add(key);
      else if (!prepared.has(key) && Math.max(...text.map(({ length }) => length)) > 10_000)
        late.push(text.at(-1)?.slice(0, 200) ?? "");
    };
    const stateOf = (d: GPURenderPipelineDescriptor) =>
      JSON.stringify([d.vertex.buffers, d.fragment?.targets, d.primitive, d.depthStencil]);
    const { createRenderPipeline, createRenderPipelineAsync } = prototype;
    prototype.createRenderPipeline = function (d) {
      note(this, false, [d.vertex, d.fragment], stateOf(d));
      return createRenderPipeline.call(this, d);
    };
    prototype.createRenderPipelineAsync = function (d) {
      note(this, true, [d.vertex, d.fragment], stateOf(d));
      return createRenderPipelineAsync.call(this, d);
    };
    const { createComputePipeline, createComputePipelineAsync } = prototype;
    prototype.createComputePipeline = function (d) {
      note(this, false, [d.compute]);
      return createComputePipeline.call(this, d);
    };
    prototype.createComputePipelineAsync = function (d) {
      note(this, true, [d.compute]);
      return createComputePipelineAsync.call(this, d);
    };
  });
  const late = () => page.evaluate(() => Reflect.get(window, "lateShaders") as string[]);
  await openFigure(page, await figureCard(request));
  await ready(page);
  await button(page, "Aroused").click();
  await drawFrames(page, 2);
  expect(await late()).toEqual([]);

  // Changing regional body skin parameters uses uniforms alone and compiles no late shader.
  await button(page, SHEET_WOMAN).click();
  await drawFrames(page, 1);
  await ready(page);
  await editorOf(page).locator("summary").click();
  await editorOf(page)
    .getByRole("button", { name: /Skin details/i })
    .click();
  await editorOf(page).getByRole("combobox", { name: "Tan lines" }).click();
  await page.getByRole("option", { name: "Bikini" }).click();
  await editorOf(page).getByRole("button", { name: "Apply" }).click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText(/bikini tan lines/i);
  await ready(page);
  await drawFrames(page, 2);
  expect(await late()).toEqual([]);

  // The tab keeps the calculated body, and the next studio still has every shader to make.
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(plate(page)).toHaveCount(0);
  await page.goBack();
  await ready(page);
  await drawFrames(page, 2);
  expect(await late()).toEqual([]);
  expect(complaints).toEqual([]);
});

test("the chat keeps one figure through its replies, beside the story and over it", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    const { requestDevice } = GPUAdapter.prototype;
    const devices: GPUDevice[] = [];
    Reflect.set(window, "devices", devices);
    GPUAdapter.prototype.requestDevice = async function (description) {
      const device = await requestDevice.call(this, description);
      devices.push(device);
      return device;
    };
  });
  const devices = () => page.evaluate(() => (Reflect.get(window, "devices") as GPUDevice[]).length);
  const characterId = await figureCard(request, await plainPng(400, 600));
  await patchSettings(request, { characterId, chatView: "figure" });
  await openChat(page, "mock-long");
  // Nobody has measured the card: the chat asks no model and leads to the page that does.
  await expect(page.locator("[data-presence] img")).toBeVisible();
  await page.getByRole("link", { name: "Set up the figure" }).click();
  await ready(page);
  await page.getByRole("link", { name: "Back to chat" }).click();

  const stage = page.locator("[data-stage]");
  const lit = page.locator("[data-stage][data-lit]");
  await expect(lit).toHaveAttribute("data-stage", "side", { timeout: 40_000 });
  // The portrait's picture is not part of this view.
  await expect(page.locator("[data-presence] img")).toHaveCount(0);
  await stage.hover();
  await button(page, "Eyes, Natural").click();
  const person = page.getByRole("combobox", { name: "Expression for" });
  await person.click();
  await page.getByRole("option", { name: SHEET_MAN }).click();
  await button(page, "Squint").click();
  await expect(button(page, "Eyes, Squint")).toHaveAttribute("aria-expanded", "false");
  await button(page, "Eyes, Squint").click();
  await person.click();
  await page.getByRole("option", { name: SHEET_WOMAN }).click();
  await expect(button(page, "Eyes, Natural")).toBeVisible();
  await page.keyboard.press("Escape");
  const canvas = await stage.locator("canvas").elementHandle();
  // Aim at the visible torso in the group and exercise the shared pointer
  // path. The whole movement stays in the stage while it has capture.
  const aim = stage.getByRole("button", { name: "Touch figure" });
  const mark = stage.locator("[data-fingertip]");
  const torso = async () => {
    await aim.focus();
    const point = await mark.evaluate((el) => {
      const { x, y } = el.getBoundingClientRect();
      return { x, y };
    });
    await aim.blur();
    return point;
  };
  const start = await torso();
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await expect(mark).toHaveAttribute("data-fingertip", "press");
  await page.mouse.move(start.x + 42, start.y - 20);
  await expect(mark).toHaveAttribute("data-fingertip", "drag");
  await page.mouse.up();
  await expect(mark).toHaveAttribute("data-fingertip", "");
  const opened = await devices();
  const kept = async (place: "side" | "band") => {
    await expect(lit).toHaveAttribute("data-stage", place);
    expect(await stage.locator("canvas").evaluate((now, was) => now === was, canvas)).toBe(true);
    expect(await devices()).toBe(opened);
  };

  // The light can reach under the story, but even the outer edges of
  // the toolbar must still take clicks in the narrow side column.
  await page.setViewportSize({ width: 1200, height: 768 });
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await stage.hover();
    await expect
      .poll(() =>
        stage.locator("[data-stage-bar]").evaluate((bar) => {
          const bounds = bar.getBoundingClientRect();
          return [...bar.querySelectorAll("a,button")].every((control) => {
            const { left, right, top, height } = control.getBoundingClientRect();
            return (
              !height ||
              (left >= bounds.left &&
                right <= bounds.right &&
                [left + 3, right - 3].every((x) =>
                  control.contains(document.elementFromPoint(x, top + height / 2)),
                ))
            );
          });
        }),
      )
      .toBe(true);
  }
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize({ width: 1440, height: 900 });
  await kept("side");

  await send(page, "First.");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });

  // The wheel over the figure is the story's, and turning away ends the following.
  const story = page.getByRole("log").locator("> div").first();
  const top = () => story.evaluate((element) => element.scrollTop);
  const end = await top();
  await stage.hover();
  await page.mouse.wheel(0, -400);
  await expect.poll(top).toBeLessThan(end - 300);
  await expect(page.getByRole("button", { name: "Latest" })).toBeVisible();
  await kept("side");

  // Session docked and closed again within its slide: the figure is back where it was.
  await openSession(page);
  await button(page, "Session").click();
  await kept("side");

  // A docked Session leaves no room beside the story: the figure goes to the latest reply.
  await openSession(page);
  await kept("band");
  await send(page, "Second.");
  await expect(messages(page).last().locator("[data-stage]")).toHaveCount(1);
  await kept("band");

  // In the story the same vertical stroke can either pull the figure or
  // scroll the page. Exercise Chromium's native gesture arbitration.
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await stage.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const free = button(page, "Free drag");
  await free.click();
  const { x, y } = await torso();
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", dy = 0) =>
    client.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y: y + dy }],
    });
  const before = await top();
  await touch("touchStart");
  await touch("touchMove", -42);
  await expect(mark).toHaveAttribute("data-fingertip", "drag");
  await touch("touchEnd");
  expect(await top()).toBe(before);
  await free.click();
  await touch("touchStart");
  for (const dy of [-40, -80, -120]) await touch("touchMove", dy);
  await touch("touchEnd");
  await expect.poll(top).toBeGreaterThan(before + 40);
  await expect(mark).toHaveAttribute("data-fingertip", "");

  // A close-up can cover all the background a finger would usually turn.
  await button(page, "Session").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await kept("band");
  await stage.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  for (const name of ["Turn left", "Turn right", "Free drag"]) {
    const control = stage.getByRole("button", { name });
    await expect(control).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => (await control.boundingBox())?.width).toBeGreaterThanOrEqual(44);
  }

  await button(page, "Who is shown").click();
  await page.getByRole("menuitemradio", { name: SHEET_MAN }).click();
  await stage.getByRole("link", { name: "Open figure" }).click();
  await ready(page);
  await expect(button(page, SHEET_MAN)).toHaveAttribute("aria-pressed", "true");
  await button(page, "Controls").click();
  await button(page, "Free drag").click();
  await button(page, "Close controls").click();
  await expect(plate(page).locator("canvas")).toHaveCSS("touch-action", "none");
  await button(page, SHEET_WOMAN).click();
  await page.getByRole("link", { name: "Back to chat" }).click();
  await expect(button(page, "Who is shown")).toHaveText(SHEET_WOMAN, { timeout: 40_000 });
});
