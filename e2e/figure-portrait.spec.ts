import type { APIRequestContext } from "@playwright/test";
import { plainPng, portraitPair } from "../apps/server/test/image-fixtures.ts";
import { uniqueName } from "./support/cards.ts";
import { SHEET_MAN, SHEET_WOMAN } from "./support/cast-fixtures.ts";
import {
  createCharacterViaApi,
  expectNoOverflow,
  patchSettings,
  seriousAxeViolations,
  setPortraitViaApi,
} from "./support/entities.ts";
import {
  atRest,
  changed,
  copies,
  type Frames,
  factsOf,
  openFigure,
  plate,
  watchDetail,
  watchFrames,
  withCast,
} from "./support/figure.ts";
import { expect, test, unsafe } from "./support/test.ts";

// Use the real WebGPU studio, production policy, shipped models and CPU WASM.
// The only mock is the existing cast reader. No portrait inference stub.
test.use({ channel: "chromium" });

async function card(request: APIRequestContext, portrait: Buffer) {
  await patchSettings(request, { castModel: "mock-cast" });
  const id = await createCharacterViaApi(request, uniqueName("Keepers"), {
    description: "Two keepers of a harbour light.",
    tags: ["Multiple Subjects"],
  });
  const read = await request.post(`/api/cast/sheets/${id}`, {
    headers: unsafe(),
    data: { model: "mock-cast" },
  });
  expect(read.status()).toBe(200);
  await read.body();
  await setPortraitViaApi(request, id, portrait);
  return id;
}

test("turning a face keeps its resolution and shadows when the camera stops", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await watchFrames(page);
  await watchDetail(page);
  await openFigure(page, await card(request, await plainPng(832, 1024)));
  await page.getByRole("button", { name: SHEET_WOMAN, exact: true }).click();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 35_000 });
  await page.getByRole("button", { name: "Face", exact: true }).click();
  await expect.poll(() => copies(page)).toBe(1);
  await atRest(page);
  const canvas = plate(page).locator("canvas");
  const size = () => canvas.evaluate((el: HTMLCanvasElement) => [el.width, el.height]);
  const full = await size();
  const before = await plate(page).screenshot();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Missing portrait canvas");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.evaluate(() => {
    (Reflect.get(window, "pageFrames") as Frames).allowed = 0;
  });
  await page.mouse.down();
  await page.mouse.move(x - 80, y);
  await page.mouse.up();
  // Seven 100 ms steps bring the camera within a fraction of a pixel of its goal.
  // Run the real GPU work on a controlled clock so the edge comparison always
  // has the same sampling budget, regardless of other tests on this machine.
  await page.evaluate(async () => {
    const frames = Reflect.get(window, "pageFrames") as Frames;
    const queue = Reflect.get(window, "portraitQueue") as GPUQueue;
    const now = performance.now;
    let time = performance.now();
    try {
      performance.now = () => time;
      for (let i = 0; i < 7; i++) {
        await new Promise<void>((resolve) => frames.ask(() => resolve()));
        time += 96;
        for (const draw of frames.held.splice(0)) draw(time);
        time += 4;
        await queue.onSubmittedWorkDone();
      }
    } finally {
      performance.now = now;
    }
  });
  const turning = await size();
  const last = await plate(page).screenshot();
  const asked = await page.evaluate(() => {
    const frames = Reflect.get(window, "pageFrames") as Frames;
    frames.allowed = Number.POSITIVE_INFINITY;
    for (const draw of frames.held.splice(0)) frames.ask(draw);
    return frames.asked;
  });
  await atRest(page);
  const still = await plate(page).screenshot();
  // The turn was visible, and the renderer actually refined the settled view.
  expect(
    (await page.evaluate(() => (Reflect.get(window, "pageFrames") as Frames).asked)) - asked,
  ).toBeGreaterThan(50);
  expect(await changed(page, before, last)).toBeGreaterThan(0.03);
  expect(turning).toEqual(full);
  expect(await size()).toEqual(full);
  expect(await changed(page, last, still, 20)).toBeLessThan(0.01);
});

test("finds two small faces, fits only the chosen sitter and resets without uploading", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const id = await card(request, await portraitPair());
  const workerPaths: string[] = [];
  const workerPolicies: string[] = [];
  const models: string[] = [];
  const writes: string[] = [];
  page.on("worker", (worker) => workerPaths.push(new URL(worker.url()).pathname));
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/assets/portrait-worker.js")
      workerPolicies.push(response.headers()["content-security-policy"] ?? "");
  });
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (/(prediction-|parts-|\.wasm$)/.test(path)) models.push(path);
  });
  await openFigure(page, id);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button(SHEET_WOMAN).click();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 35_000 });
  await expect(button("Clothed")).toHaveAttribute("aria-pressed", "true");
  expect(workerPaths).toEqual([]);
  expect(models).toEqual([]);
  page.on("request", (req) => {
    if (req.method() !== "GET") writes.push(new URL(req.url()).pathname);
  });
  await button("Reconstruct face").click();
  await expect(button("Face 2")).toBeVisible({ timeout: 25_000 });
  expect(workerPaths).toEqual(["/assets/portrait-worker.js"]);
  expect(workerPolicies).toHaveLength(1);
  expect(workerPolicies[0]).toContain("script-src 'wasm-unsafe-eval'");
  expect(workerPolicies[0]).toContain("connect-src 'none'");
  expect(workerPolicies[0]).toContain("worker-src 'none'");
  expect(models).toHaveLength(3);
  await expect.poll(() => page.workers().length).toBe(0);
  await expect(button("Face 1")).toHaveAttribute("aria-pressed", "true");
  const skin = page.getByRole("checkbox", { name: "Match skin tone" });
  await expect(skin).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Match hair colour" })).toBeChecked();
  expect(await seriousAxeViolations(page)).toEqual([]);
  await skin.click();
  await button("Apply face").click();
  await expect(button("Face")).toHaveAttribute("aria-pressed", "true");
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  await expect(button("Bare")).toHaveCount(0);
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("Fitted to portrait");
  await expect(factsOf(page, SHEET_WOMAN).getByText("Colour from portrait")).toHaveCount(1);
  await button(SHEET_MAN).click();
  await expect(button("Face 1, already matched")).toBeDisabled();
  await expect(button("Face 2")).toHaveAttribute("aria-pressed", "true");
  await expect(factsOf(page, SHEET_MAN)).not.toContainText("Fitted to portrait");
  await button("Apply face").click();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Together").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect(plate(page)).not.toBeInViewport({ ratio: 0.9 });
  await button("Together").click();
  await expect(button("Bare")).toHaveCount(0);
  await expect(plate(page)).toBeInViewport({ ratio: 0.9 });
  await expect(page.getByText("Fitted to portrait")).toHaveCount(2);
  await expect(page.getByText(/All faces are matched/)).toBeVisible();
  await button(SHEET_WOMAN).click();
  await button("Remove match").click();
  await expect(factsOf(page, SHEET_WOMAN)).not.toContainText("Fitted to portrait");
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  await button(SHEET_MAN).click();
  await expect(factsOf(page, SHEET_MAN)).toContainText("Fitted to portrait");
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  // Inspect the same task as pagehide, before a back/forward snapshot.
  const remaining = await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    return {
      canvases: document.querySelectorAll(
        '[data-figure] canvas, [aria-label="Portrait match"] canvas',
      ).length,
      fitted: document.body.textContent.includes("Fitted to portrait"),
    };
  });
  expect(remaining).toEqual({ canvases: 0, fitted: false });
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
  await expect(button("Reconstruct face")).toBeEnabled({ timeout: 35_000 });
  await expect(button("Face 1")).toHaveCount(0);
  await expect(page.getByText("Fitted to portrait")).toHaveCount(0);
  expect(writes).toEqual([]);
  await page.reload();
  await expect(button("Reconstruct face")).toBeVisible();
  await expect(page.getByText("Fitted to portrait")).toHaveCount(0);
  expect(workerPaths).toHaveLength(1);
});

test("cancel, blank image and changed portrait leave the card's figure intact", async ({
  page,
  request,
}) => {
  test.setTimeout(75_000);
  const id = await card(request, await plainPng(832, 1024));
  const parts: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/assets/parts-")) parts.push(req.url());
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
  const id = await card(request, await portraitPair());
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
  await button("Apply face").click();
  await expect(button("Face")).toHaveAttribute("aria-pressed", "true");
  await button("Side").click();
  const editor = page.locator("details").filter({ hasText: "Adjust anatomy" }).first();
  await editor.locator("summary").click();
  await editor.getByRole("button", { name: `Increase ${SHEET_WOMAN} height in cm` }).click();
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("169 cm");
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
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
  const id = await card(request, await portraitPair());
  await withCast(page, ({ sheet }) => {
    if (sheet) sheet.entries = sheet.entries.slice(0, 1);
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/assets/parts-*.gnm", (route) => route.abort());
  await watchFrames(page);
  await openFigure(page, id);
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
    await atRest(page);
    return plate(page).screenshot();
  };
  const switchTo = async (name: string) => {
    await page.getByRole("button", { name, exact: true }).click();
    await page.getByRole("button", { name: "Update face" }).click();
    return picture();
  };
  const first = await picture();
  const second = await switchTo("Face 2");
  const restored = await switchTo("Face 1");
  expect(await changed(page, first, second, 20)).toBeGreaterThan(0.005);
  expect(await changed(page, first, restored, 20)).toBeLessThan(0.005);
});
