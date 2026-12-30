import { plainPng, portraitPair } from "../apps/server/test/image-fixtures.ts";
import { figureProfileResponseSchema } from "../packages/core/src/figure/index.ts";
import { SHEET_MAN, SHEET_WOMAN } from "./support/cast-fixtures.ts";
import { expectNoOverflow, seriousAxeViolations, setPortraitViaApi } from "./support/entities.ts";
import {
  changed,
  controlFrames,
  copies,
  drawFrames,
  factsOf,
  figureCard,
  openFigure,
  plate,
  unreadFigureCard,
  watchDetail,
} from "./support/figure.ts";
import { expect, test, unsafe } from "./support/test.ts";

// Use the real WebGPU studio, production policy, shipped models and CPU WASM.
// The only mock is the existing cast reader. No portrait inference stub.
test.use({ channel: "chromium" });

test("the first bare figure waits for measurements and idles with path tracing on", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await watchDetail(page);
  const id = await unreadFigureCard(request, await plainPng(832, 1024));
  await openFigure(page, id);
  // The first GET has already cached an unread card. Hold the profile
  // refetch while the new cast and the renderer become available.
  const profile = Promise.withResolvers<void>();
  await page.route(`**/api/figure/${id}`, async (route) => {
    await profile.promise;
    await route.continue();
  });
  const release = Promise.withResolvers<void>();
  let requests = 0;
  await page.route(`**/api/figure/${id}/analyze`, async (route) => {
    requests++;
    await release.promise;
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: "Read the card", exact: true }).click();
    await page.getByRole("button", { name: SHEET_WOMAN, exact: true }).click();
    await expect(page.getByRole("button", { name: "Reconstruct face" })).toBeEnabled({
      timeout: 35_000,
    });
    expect(requests).toBe(0);
    await expect(plate(page)).toContainText("Reading measurements from the card");
    await expect(plate(page).locator("canvas")).toHaveCSS("opacity", "0");
    profile.resolve();
    await expect.poll(() => requests).toBe(1);
    await expect(plate(page)).toContainText("Reading measurements from the card");
    await expect(plate(page).locator("canvas")).toHaveCSS("opacity", "0");
    await expect(page.getByRole("button", { name: "Front", exact: true })).toBeDisabled();
    await expect(factsOf(page, SHEET_WOMAN)).toContainText("Not measured yet");
  } finally {
    profile.resolve();
    release.resolve();
  }
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
  await expect(plate(page).locator("canvas")).toHaveCSS("opacity", "1");
  await expect(factsOf(page, SHEET_WOMAN)).toContainText(/Chest\d+ cm around/);
  await expect(page.getByRole("button", { name: "Clothed", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Bare", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Relaxed", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "Idle", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Face", exact: true }).click();
  const trace = page.getByRole("button", { name: "Path tracing" });
  await expect(trace).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => copies(page)).toBe(1);
  const before = await plate(page).screenshot();
  await expect
    .poll(async () => changed(page, before, await plate(page).screenshot()))
    .toBeGreaterThan(0.01);
  expect(requests).toBe(1);
  await trace.click();
  await expect(trace).toHaveAttribute("aria-pressed", "false");
  await trace.click();
  await expect(trace).toHaveAttribute("aria-pressed", "true");
  // Editing a per-side volume should change the finished tape without
  // requiring another model call.
  const chest = factsOf(page, SHEET_WOMAN).getByText(/\d+ cm around/);
  const initial = await chest.innerText();
  const editor = page.locator("details").filter({ hasText: "Adjust anatomy" }).first();
  await editor.locator("summary").click();
  const amount = editor.getByLabel(`${SHEET_WOMAN} volume per breast in mL`, { exact: true });
  await amount.fill("4250");
  await amount.press("Tab");
  // An edit can complete between two Playwright polls. Check visibility
  // at the actual transition into and out of the replacement build.
  const transitions = await plate(page).evaluateHandle((stage) => {
    const log: string[] = [];
    const observer = new MutationObserver(() => {
      const canvas = stage.querySelector("canvas");
      log.push(
        `${stage.getAttribute("data-figure")} ${canvas && getComputedStyle(canvas).opacity}`,
      );
    });
    observer.observe(stage, { attributeFilter: ["data-figure"] });
    return () => {
      observer.disconnect();
      return log;
    };
  });
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("4250 mL per side");
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  await expect(chest).toBeVisible();
  expect(await chest.innerText()).not.toBe(initial);
  expect(await transitions.evaluate((finish) => finish())).toEqual(["building 1", "ready 1"]);
  expect(requests).toBe(1);
});

test("turning a face keeps its resolution and shadows as the figure settles", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await controlFrames(page);
  await watchDetail(page);
  const id = await figureCard(request, await plainPng(832, 1024));
  // An unavailable analysis releases the card once, even on a zero-time first frame.
  let attempts = 0;
  await page.route(`**/api/figure/${id}/analyze`, (route) => {
    attempts++;
    return route.fulfill({ status: 503 });
  });
  await openFigure(page, id);
  await page.getByRole("button", { name: SHEET_WOMAN, exact: true }).click();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 35_000 });
  await page.getByRole("button", { name: "Face", exact: true }).click();
  await drawFrames(page, 1);
  await expect.poll(() => copies(page)).toBe(1);
  // Same pose, sample sequence and history weight. Only indirect light changes.
  await drawFrames(page, 8);
  const base = await plate(page).screenshot();
  const trace = page.getByRole("button", { name: "Path tracing" });
  await trace.click();
  await drawFrames(page, 8);
  expect(await changed(page, base, await plate(page).screenshot(), 2)).toBeGreaterThan(0.0005);
  await trace.click();
  await drawFrames(page);
  const canvas = plate(page).locator("canvas");
  const size = () => canvas.evaluate((el: HTMLCanvasElement) => [el.width, el.height]);
  const full = await size();
  const before = await plate(page).screenshot();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Missing portrait canvas");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 80, y);
  await page.mouse.up();
  // Finish the figure turn, then let the same pose accumulate another coverage cycle.
  await drawFrames(page, 7, 100);
  const turning = await size();
  const last = await plate(page).screenshot();
  await drawFrames(page);
  const settled = await plate(page).screenshot();
  expect(await changed(page, before, last)).toBeGreaterThan(0.03);
  expect(turning).toEqual(full);
  expect(await size()).toEqual(full);
  expect(await changed(page, last, settled, 20)).toBeLessThan(0.01);
  expect(attempts).toBe(1);
});

test("finds two small faces, works in all bare states, and persists across reload without re-running inference", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const id = await figureCard(request, await portraitPair());
  const workerPaths: string[] = [];
  const workerPolicies: string[] = [];
  const models: string[] = [];
  const writes: { method: string; path: string }[] = [];
  page.on("worker", (worker) => workerPaths.push(new URL(worker.url()).pathname));
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/assets/portrait-worker.js")
      workerPolicies.push(response.headers()["content-security-policy"] ?? "");
  });
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (/(prediction-|head-|parts-|\.wasm$)/.test(path)) models.push(path);
  });
  await openFigure(page, id);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button(SHEET_WOMAN).click();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 35_000 });
  await expect(button("Clothed")).toHaveCount(0);
  await expect(button("Bare")).toHaveCount(0);
  await expect(button("Relaxed")).toHaveAttribute("aria-pressed", "true");
  expect(workerPaths).toEqual([]);
  expect(models).toEqual([]);
  page.on("request", (req) => {
    if (req.method() !== "GET")
      writes.push({ method: req.method(), path: new URL(req.url()).pathname });
  });
  await button("Reconstruct face").click();
  await expect(button("Face 2")).toBeVisible({ timeout: 25_000 });
  expect(workerPaths).toEqual(["/assets/portrait-worker.js"]);
  expect(workerPolicies).toHaveLength(1);
  expect(workerPolicies[0]).toContain("script-src 'wasm-unsafe-eval'");
  expect(workerPolicies[0]).toContain("connect-src 'none'");
  expect(workerPolicies[0]).toContain("worker-src 'none'");
  expect(models).toHaveLength(4);
  await expect.poll(() => page.workers().length).toBe(0);
  await expect(button("Face 1")).toHaveAttribute("aria-pressed", "true");
  const skin = page.getByRole("checkbox", { name: "Match skin tone" });
  await expect(skin).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Match hair colour" })).toBeChecked();
  expect(await seriousAxeViolations(page)).toEqual([]);
  await skin.click();
  // Hold the woman's first PATCH while switching to the man so his mounted chooser starts on Face 1,
  // reconciles to Face 2 when her save lands, applies Face 2 without clicking it, and keeps Face 2
  // pressed even after another tab releases Face 1.
  const holdWomanSave = Promise.withResolvers<void>();
  let womanSubjectUrl = "";
  await page.route(
    `**/api/figure/${id}/subjects/*`,
    async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      womanSubjectUrl = route.request().url();
      await holdWomanSave.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await button("Apply face").click();
    await button(SHEET_MAN).click();
    await expect(button("Face 1")).toHaveAttribute("aria-pressed", "true");
    holdWomanSave.resolve();
  } finally {
    holdWomanSave.resolve();
  }
  await expect(button("Face 1, already matched")).toBeDisabled();
  await expect(button("Face 2")).toHaveAttribute("aria-pressed", "true");
  await expect(factsOf(page, SHEET_MAN)).not.toContainText("Fitted to portrait");
  await button("Apply face").click();
  await expect(factsOf(page, SHEET_MAN)).toContainText("Fitted to portrait");
  await expect(button("Update face")).toBeDisabled();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  // Release Face 1 from another tab and trigger a focus refresh on the same mounted chooser.
  const currentProfile = await request.get(`/api/figure/${id}`);
  expect(currentProfile.status()).toBe(200);
  const { profile } = (await currentProfile.json()) as { profile: { revision: number } };
  const releaseWoman = await request.patch(new URL(womanSubjectUrl).pathname, {
    headers: unsafe(),
    data: {
      revision: profile.revision,
      patch: { face: { noseWidth: 0, browHeight: 0.35 } },
      portraitFace: null,
    },
  });
  expect(releaseWoman.status()).toBe(200);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(button("Face 1")).toBeEnabled();
  await expect(button("Face 2")).toHaveAttribute("aria-pressed", "true");
  await expect(button("Update face")).toBeDisabled();

  // Re-apply Face 1 (hair colour only) to the woman and verify bare states remain available.
  await button(SHEET_WOMAN).click();
  await expect(button("Face 2, already matched")).toBeDisabled();
  await expect(button("Face 1")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("checkbox", { name: "Match skin tone" }).click();
  await button("Apply face").click();
  await expect(button("Face")).toHaveAttribute("aria-pressed", "true");
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  // Face reconstruction stays bare and keeps all physiological states enabled.
  await expect(button("Clothed")).toHaveCount(0);
  await expect(button("Bare")).toHaveCount(0);
  await expect(button("Relaxed")).toHaveAttribute("aria-pressed", "true");
  await button("Aroused").click();
  await expect(button("Aroused")).toHaveAttribute("aria-pressed", "true");
  await button("Cold").click();
  await expect(button("Cold")).toHaveAttribute("aria-pressed", "true");
  await button("Relaxed").click();
  await expect(button("Relaxed")).toHaveAttribute("aria-pressed", "true");
  await expect(button("Idle")).toHaveAttribute("aria-pressed", "true");
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("Fitted to portrait");
  await expect(factsOf(page, SHEET_WOMAN).getByText("Colour from portrait")).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Together").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect(plate(page)).not.toBeInViewport({ ratio: 0.9 });
  await button("Together").click();
  await expect(button("Clothed")).toHaveCount(0);
  await expect(button("Relaxed")).toHaveAttribute("aria-pressed", "true");
  await expect(button("Idle")).toHaveAttribute("aria-pressed", "true");
  await expect(plate(page)).toBeInViewport({ ratio: 0.9 });
  await expect(page.getByText("Fitted to portrait")).toHaveCount(2);
  await expect(page.getByText(/All faces are matched/)).toBeVisible();
  // Only compact profile PATCHes were written; no portrait image was ever uploaded.
  expect(writes).toHaveLength(3);
  for (const write of writes) {
    expect(write.method).toBe("PATCH");
    expect(write.path).toMatch(new RegExp(`^/api/figure/${id}/subjects/`));
  }
  // Select one person so temporary crop canvases are visibly mounted, then verify pagehide clears
  // them synchronously and keeps them cleared on pageshow while the persisted faces stay saved.
  await button(SHEET_WOMAN).click();
  await expect(page.locator('[aria-label="Portrait match"] canvas')).toHaveCount(2);
  const remaining = await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    return {
      cropCanvases: document.querySelectorAll('[aria-label="Portrait match"] canvas').length,
      fitted: document.body.textContent.includes("Fitted to portrait"),
    };
  });
  expect(remaining).toEqual({ cropCanvases: 0, fitted: true });
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
  await expect(page.locator('[aria-label="Portrait match"] canvas')).toHaveCount(0);
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("Fitted to portrait");

  // Reloading restores both persisted faces on the bare default full-body view using only head.gnm
  // (no worker, no WASM, no prediction.gnm, no parts.gnm).
  models.length = 0;
  await page.reload();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 35_000 });
  await expect(button("Clothed")).toHaveCount(0);
  await expect(button("Relaxed")).toHaveAttribute("aria-pressed", "true");
  await expect(button("Face")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("Fitted to portrait")).toHaveCount(2);
  await expect(factsOf(page, SHEET_WOMAN).getByText("Colour from portrait")).toHaveCount(1);
  await expect(factsOf(page, SHEET_MAN).getByText("Colour from portrait")).toHaveCount(2);
  expect(workerPaths).toHaveLength(1);
  expect(models).toHaveLength(1);
  expect(models[0]).toMatch(/\/head-/);

  // Removing one persisted face works directly without re-scanning and persists across reload.
  await button(SHEET_WOMAN).click();
  await expect(button("Remove match")).toBeEnabled();
  const reset = page.getByRole("checkbox", { name: "Reset shape edits on removal" });
  await expect(reset).not.toBeChecked();
  await reset.click();
  await button("Remove match").click();
  await expect(factsOf(page, SHEET_WOMAN)).not.toContainText("Fitted to portrait");
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  await page.reload();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 35_000 });
  await expect(factsOf(page, SHEET_WOMAN)).not.toContainText("Fitted to portrait");
  await expect(factsOf(page, SHEET_MAN)).toContainText("Fitted to portrait");
  const removed = await request.get(`/api/figure/${id}`);
  const after = figureProfileResponseSchema.parse(await removed.json()).profile;
  expect(after?.subjects.find((s) => s.name === SHEET_WOMAN)?.overrides?.face).toEqual({
    browHeight: 0.35,
  });
  expect(workerPaths).toHaveLength(1);
});

test("cancel, blank image and changed portrait leave the card's figure intact", async ({
  page,
  request,
}) => {
  test.setTimeout(75_000);
  const id = await figureCard(request, await plainPng(832, 1024));
  const parts: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/assets/parts-")) parts.push(req.url());
  });
  // A blank picture takes the worker no time. Keep its first job from it until that is cancelled.
  await page.addInitScript(() => {
    const { postMessage } = Worker.prototype;
    Worker.prototype.postMessage = () => {
      Worker.prototype.postMessage = postMessage;
    };
  });
  await openFigure(page, id);
  const start = page.getByRole("button", { name: "Reconstruct face" });
  await expect(start).toBeEnabled({ timeout: 35_000 });
  const active = page.waitForEvent("worker");
  await start.click();
  await active;
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(start).toBeEnabled();
  await expect.poll(() => page.workers().length).toBe(0);
  await start.click();
  await expect(page.getByText(/No clear face found/)).toBeVisible({ timeout: 20_000 });
  expect(parts).toEqual([]);
  await setPortraitViaApi(request, id, await portraitPair());
  await page
    .getByRole("region", { name: "Portrait match" })
    .getByRole("button", { name: "Try again" })
    .click();
  await expect(page.getByText(/The portrait has changed/)).toBeVisible();
  await expect(page.getByText("Fitted to portrait")).toHaveCount(0);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  const editor = page.locator("details").filter({ hasText: "Adjust anatomy" }).first();
  await editor.locator("summary").click();
  await editor.getByRole("button", { name: `Increase ${SHEET_WOMAN} height in cm` }).click();
  await page.getByRole("button", { name: "Refresh portrait" }).click();
  await expect(start).toBeEnabled({ timeout: 35_000 });
  await expect(editor.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();
  await start.click();
  await expect(page.getByText("2 faces found. Choose a person above to match a face.")).toBeVisible(
    { timeout: 25_000 },
  );
  await page.getByRole("button", { name: "Discard crops" }).click();
  await expect(start).toBeEnabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoOverflow(page);
});

test("a failed download is retryable and later anatomy edits preserve the chosen view", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const id = await figureCard(request, await portraitPair());
  const saved = await request.post(`/api/figure/${id}/analyze`, { headers: unsafe(), data: {} });
  const prior = figureProfileResponseSchema.parse(await saved.json()).profile;
  const person = prior?.subjects.find((s) => s.name === SHEET_WOMAN);
  const locked = await request.patch(`/api/figure/${id}/subjects/${person?.id}`, {
    headers: unsafe(),
    data: { revision: prior?.revision, patch: { face: { hooding: 1.2 }, activity: 1.45 } },
  });
  expect(locked.ok()).toBe(true);
  await page.route("**/assets/prediction-*.gnm", (route) => route.fulfill({ status: 503 }), {
    times: 1,
  });
  await openFigure(page, id);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button(SHEET_WOMAN).click();
  await expect(button("Reconstruct face")).toBeEnabled({ timeout: 35_000 });
  await button("Reconstruct face").click();
  const panel = page.getByRole("region", { name: "Portrait match" });
  await expect(panel.getByRole("status")).toContainText("Could not download");
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(button("Apply face")).toBeEnabled({ timeout: 25_000 });
  const uploads: string[] = [];
  page.on("request", (req) => {
    if (req.method() !== "GET") uploads.push(req.method());
  });
  const picker = panel.locator('input[type="file"]');
  await picker.setInputFiles({
    name: "broken.png",
    mimeType: "image/png",
    buffer: Buffer.from("not an image"),
  });
  await expect(panel.getByText(/Try a PNG/)).toBeVisible();
  await expect(button("Apply face")).toBeDisabled();
  await picker.setInputFiles({
    name: "second.png",
    mimeType: "image/png",
    buffer: Buffer.from(await portraitPair()),
  });
  await expect(button("Second photo, face 2")).toBeVisible({ timeout: 25_000 });
  await expect(button("Apply face")).toBeDisabled();
  await button("Second photo, face 1").click();
  await expect(panel.getByText("Using both views.")).toBeVisible();
  const reset = panel.getByRole("checkbox", { name: "Reset shape edits on apply" });
  await expect(reset).not.toBeChecked();
  await reset.click();
  await expect(reset).toBeChecked();
  expect(uploads).toEqual([]);
  await button("Apply face").click();
  await expect(button("Face")).toHaveAttribute("aria-pressed", "true");
  await button("Side").click();
  const editor = page.locator("details").filter({ hasText: "Adjust anatomy" }).first();
  await editor.locator("summary").click();
  await editor.getByRole("button", { name: `Increase ${SHEET_WOMAN} height in cm` }).click();
  await editor.getByRole("button", { name: /Facial features/ }).click();
  await editor.getByRole("combobox", { name: "Facial region" }).click();
  await page.getByRole("option", { name: "Nose", exact: true }).click();
  await editor.getByRole("slider", { name: "Nose width" }).press("ArrowRight");
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("169 cm");
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  const updated = await request.get(`/api/figure/${id}`);
  const { profile } = figureProfileResponseSchema.parse(await updated.json());
  const subject = profile?.subjects.find((s) => s.name === SHEET_WOMAN);
  expect(subject?.portraitFace?.primaryKey).toMatch(/^[a-f0-9]{16}$/);
  expect(subject?.portraitFace?.coefficients).toHaveLength(170);
  expect(subject?.overrides?.activity).toBe(1.45);
  expect(subject?.overrides?.face).toEqual({ noseWidth: 0.1 });
  await button("Reset Nose width").click();
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await expect(button("Lock Nose width")).toBeVisible();
  await expect(button("Side")).toHaveAttribute("aria-pressed", "true");
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("Fitted to portrait");
  await button("Turn left").click();
  await expect(button("Side")).toHaveAttribute("aria-pressed", "false");
  await panel.getByRole("checkbox", { name: "Match skin tone" }).click();
  await button("Update face").click();
  await expect(factsOf(page, SHEET_WOMAN).getByText("Colour from portrait")).toHaveCount(1);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  await expect(button("Side")).toHaveAttribute("aria-pressed", "false");
  await expect(button("Face")).toHaveAttribute("aria-pressed", "false");
  await button("Face 2").click();
  await button("Update face").click();
  await expect(button("Face")).toHaveAttribute("aria-pressed", "true");
});

test("a missing colour model still allows a face-only fit on a phone", async ({
  page,
  request,
}) => {
  test.setTimeout(75_000);
  const id = await figureCard(request, await portraitPair());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/assets/parts-*.gnm", (route) => route.abort());
  await controlFrames(page);
  await watchDetail(page);
  await openFigure(page, id);
  await page.getByRole("button", { name: SHEET_WOMAN, exact: true }).click();
  await page.getByRole("button", { name: "Reconstruct face" }).click();
  await expect(page.getByText(/Colour sampling failed/)).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole("checkbox", { name: /^Match/ })).toHaveCount(0);
  await expectNoOverflow(page);
  await page.getByRole("button", { name: "Apply face" }).click();
  await expect(page.getByRole("button", { name: "Face", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(plate(page)).toBeInViewport({ ratio: 0.9 });
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("Fitted to portrait");
  await expect(factsOf(page, SHEET_WOMAN)).not.toContainText("Colour from portrait");
  await expectNoOverflow(page);

  // Same sitter, materials, expression and camera. Only the portrait
  // geometry changes. Returning to the first crop must restore its face.
  const picture = async () => {
    await expect(plate(page)).toHaveAttribute("data-figure", "ready");
    await drawFrames(page);
    return plate(page).screenshot();
  };
  const switchTo = async (name: string) => {
    await page.getByRole("button", { name, exact: true }).click();
    const saved = page.waitForResponse(
      (res) =>
        res.request().method() === "PATCH" && res.url().includes(`/api/figure/${id}/subjects/`),
    );
    await page.getByRole("button", { name: "Update face" }).click();
    expect((await saved).ok()).toBe(true);
    await expect(page.getByRole("button", { name: "Update face" })).toBeDisabled();
    return picture();
  };
  await drawFrames(page, 1);
  await expect.poll(() => copies(page)).toBe(1);
  // Start `first` from the same post-upload `samples = 0` cycle as `switchTo` so 4K atlas timing
  // never leaves `first` and `restored` one TAA jitter sample apart.
  await drawFrames(page, 1);
  await page.getByRole("button", { name: "Front", exact: true }).click();
  await page.getByRole("button", { name: "Face", exact: true }).click();
  await drawFrames(page, 1);
  const first = await picture();
  const second = await switchTo("Face 2");
  const restored = await switchTo("Face 1");
  expect(await changed(page, first, second, 20)).toBeGreaterThan(0.005);
  expect(await changed(page, first, restored, 20)).toBeLessThan(0.005);
});
