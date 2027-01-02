import type { Page } from "@playwright/test";
import { plainPng, portraitPair } from "../apps/server/test/image-fixtures.ts";
import { figureProfileResponseSchema } from "../packages/core/src/figure/index.ts";
import { SHEET_MAN, SHEET_WOMAN } from "./support/cast-fixtures.ts";
import { setPortraitViaApi } from "./support/entities.ts";
import {
  button,
  changed,
  editorOf,
  factsOf,
  figureCard,
  openFigure,
  plate,
  ready,
  unreadFigureCard,
} from "./support/figure.ts";
import { expectSound } from "./support/layout.ts";
import { expect, test } from "./support/test.ts";

// Use the real WebGPU studio, production policy, shipped models and CPU WASM.
// The only mock is the existing cast reader. No portrait inference stub.
test.use({ channel: "chromium" });
test.setTimeout(90_000);

const panel = (page: Page) => page.getByRole("region", { name: "Portrait match" });

test("the first figure waits for its measurements, moves, and stays in sight while edited", async ({
  page,
  request,
}) => {
  const id = await unreadFigureCard(request);
  const release = Promise.withResolvers<void>();
  let readings = 0;
  await page.route(`**/api/figure/${id}/analyze`, async (route) => {
    readings++;
    await release.promise;
    await route.continue();
  });
  await openFigure(page, id);
  await button(page, "Read the card").click();
  await button(page, SHEET_WOMAN).click();
  await expect.poll(() => readings).toBe(1);
  await expect(plate(page)).toContainText("Reading measurements from the card");
  await expect(plate(page).locator("canvas")).toHaveCSS("opacity", "0");
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("Not measured yet");
  release.resolve();
  await ready(page);
  await expect(plate(page).locator("canvas")).toHaveCSS("opacity", "1");
  await expect(button(page, "Idle")).toHaveAttribute("aria-pressed", "true");
  const before = await plate(page).screenshot();
  await expect
    .poll(async () => changed(page, before, await plate(page).screenshot()))
    .toBeGreaterThan(0.005);

  // An edit measures the new body, without a model and without an empty stage.
  const chest = factsOf(page, SHEET_WOMAN).getByText(/\d+ cm around/);
  const measured = await chest.innerText();
  await editorOf(page).locator("summary").click();
  await editorOf(page)
    .getByRole("button", { name: /^Breasts/ })
    .click();
  const volume = page.getByLabel(`${SHEET_WOMAN} volume per breast in mL`, { exact: true });
  await volume.fill("4250");
  await volume.press("Tab");
  const transitions = await plate(page).evaluateHandle((stage) => {
    const log: string[] = [];
    const observer = new MutationObserver(() => {
      const canvas = stage.querySelector("canvas");
      const opacity = canvas && getComputedStyle(canvas).opacity;
      log.push(`${stage.getAttribute("data-figure")} ${opacity}`);
    });
    observer.observe(stage, { attributeFilter: ["data-figure"] });
    return log;
  });
  await editorOf(page).getByRole("button", { name: "Apply", exact: true }).click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("4250 mL per side");
  await expect(chest).not.toHaveText(measured);
  await ready(page);
  expect(await transitions.jsonValue()).toEqual(["building 1", "ready 1"]);
  expect(readings).toBe(1);
});

test("two people take the two faces of their portrait, and keep them without another scan", async ({
  page,
  request,
}) => {
  const id = await figureCard(request, await portraitPair());
  const workers: string[] = [];
  const policies: string[] = [];
  const models: string[] = [];
  const writes: string[] = [];
  page.on("worker", (worker) => workers.push(new URL(worker.url()).pathname));
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/assets/portrait-worker.js")
      policies.push(response.headers()["content-security-policy"] ?? "");
  });
  page.on("request", (sent) => {
    const { pathname } = new URL(sent.url());
    if (/\/(prediction|head|parts)-[^/]*\.gnm$|\.wasm$/.test(pathname)) models.push(pathname);
    if (sent.method() !== "GET") writes.push(`${sent.method()} ${pathname}`);
  });
  await openFigure(page, id);
  await button(page, SHEET_WOMAN).click();
  await ready(page);
  // Generated heads share the neutral basis. Inference, segmentation
  // and the WebAssembly runtime must still wait for an explicit scan.
  expect(models).toEqual([expect.stringMatching(/\/head-/)]);
  expect(workers).toEqual([]);
  writes.length = 0;

  await button(page, "Reconstruct face").click();
  await expect(button(page, "Face 2")).toBeVisible({ timeout: 25_000 });
  expect(workers).toEqual(["/assets/portrait-worker.js"]);
  // The worker holds the picture, and can send nothing.
  expect(policies[0]).toContain("connect-src 'none'");
  await expect.poll(() => page.workers().length).toBe(0);
  await expectSound(page);
  await page.getByRole("checkbox", { name: "Match skin tone" }).click();
  await button(page, "Apply face").click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("Fitted to portrait");
  await ready(page);
  await button(page, SHEET_MAN).click();
  await expect(button(page, "Face 1, already matched")).toBeDisabled();
  await expect(button(page, "Face 2")).toHaveAttribute("aria-pressed", "true");
  await button(page, "Apply face").click();
  await expect(factsOf(page, SHEET_MAN)).toContainText("Fitted to portrait");
  await ready(page);
  // Numbers were saved. No picture left the tab.
  expect(writes).toHaveLength(2);
  for (const write of writes) expect(write).toContain(`PATCH /api/figure/${id}/subjects/`);

  // Leaving the page drops the crops at once and keeps the saved faces.
  const crops = page.locator('[aria-label="Portrait match"] canvas');
  await expect(crops).toHaveCount(2);
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
  );
  await expect(crops).toHaveCount(0);

  models.length = 0;
  await page.reload();
  await ready(page);
  await expect(page.getByText("Fitted to portrait")).toHaveCount(2);
  await expect(factsOf(page, SHEET_WOMAN).getByText("Colour from portrait")).toHaveCount(1);
  await expect(factsOf(page, SHEET_MAN).getByText("Colour from portrait")).toHaveCount(2);
  expect(workers).toHaveLength(1);
  expect(models).toEqual([expect.stringMatching(/\/head-/)]);

  await button(page, SHEET_WOMAN).click();
  await button(page, "Remove match").click();
  await expect(factsOf(page, SHEET_WOMAN)).not.toContainText("Fitted to portrait");
  await expect
    .poll(async () => {
      const saved = await request.get(`/api/figure/${id}`);
      const { profile } = figureProfileResponseSchema.parse(await saved.json());
      return profile?.subjects.map(({ name, portraitFace }) => [name, portraitFace !== undefined]);
    })
    .toEqual([
      [SHEET_WOMAN, false],
      [SHEET_MAN, true],
    ]);
});

test("a cancelled scan, a picture without a face and a new portrait leave the figure alone", async ({
  page,
  request,
}) => {
  const id = await figureCard(request, await plainPng(832, 1024));
  // A blank picture takes the worker no time. Keep its first job from it until that is cancelled.
  await page.addInitScript(() => {
    const { postMessage } = Worker.prototype;
    Worker.prototype.postMessage = () => {
      Worker.prototype.postMessage = postMessage;
    };
  });
  await openFigure(page, id);
  const start = button(page, "Reconstruct face");
  await expect(start).toBeEnabled({ timeout: 35_000 });
  const active = page.waitForEvent("worker");
  await start.click();
  await active;
  await button(page, "Cancel").click();
  await expect.poll(() => page.workers().length).toBe(0);
  await start.click();
  await expect(page.getByText(/No clear face found/)).toBeVisible({ timeout: 20_000 });
  await setPortraitViaApi(request, id, await portraitPair());
  await panel(page).getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText(/The portrait has changed/)).toBeVisible();
  // Fetching the new one keeps an edit that is not saved yet.
  await editorOf(page).locator("summary").click();
  await button(page, `Increase ${SHEET_WOMAN} height in cm`).click();
  await button(page, "Refresh portrait").click();
  await expect(start).toBeEnabled({ timeout: 35_000 });
  await expect(editorOf(page).getByRole("button", { name: "Apply", exact: true })).toBeEnabled();
  await expect(page.getByText("Fitted to portrait")).toHaveCount(0);
  await ready(page);
});

test("a face is fitted on a phone from two photos, after a failed download and without colours", async ({
  page,
  request,
}) => {
  const id = await figureCard(request, await portraitPair());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/assets/parts-*.gnm", (route) => route.abort());
  await page.route("**/assets/prediction-*.gnm", (route) => route.fulfill({ status: 503 }), {
    times: 1,
  });
  await openFigure(page, id);
  await button(page, SHEET_WOMAN).click();
  await expect(button(page, "Reconstruct face")).toBeEnabled({ timeout: 35_000 });
  await button(page, "Reconstruct face").click();
  await expect(panel(page).getByRole("status")).toContainText("Could not download");
  await panel(page).getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText(/Colour sampling failed/)).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole("checkbox", { name: /^Match/ })).toHaveCount(0);
  await panel(page)
    .locator('input[type="file"]')
    .setInputFiles({
      name: "second.png",
      mimeType: "image/png",
      buffer: Buffer.from(await portraitPair(300)),
    });
  await button(page, "Second photo, face 1").click({ timeout: 25_000 });
  await expect(panel(page).getByText("Using both views.")).toBeVisible();
  await panel(page)
    .locator('input[type="file"]')
    .setInputFiles({
      name: "third.png",
      mimeType: "image/png",
      buffer: Buffer.from(await portraitPair(264)),
    });
  await button(page, "Third photo, face 1").click({ timeout: 35_000 });
  await expect(panel(page).getByText("Using 3 views.")).toBeVisible();
  await button(page, "Undo last photo").click();
  await expect(panel(page).getByText("Using both views.")).toBeVisible();
  await button(page, "Apply face").click();
  await expect(button(page, "Face")).toHaveAttribute("aria-pressed", "true");
  await expect(plate(page)).toBeInViewport({ ratio: 0.9 });
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("Fitted to portrait");
  await expectSound(page);
  await ready(page);

  // A later edit leaves the face and the chosen view.
  await button(page, "Side").click();
  const saved = await request.get(`/api/figure/${id}`);
  const { profile } = figureProfileResponseSchema.parse(await saved.json());
  const woman = profile?.subjects.find(({ name }) => name === SHEET_WOMAN);
  expect(woman?.portraitFace?.primaryKey).toMatch(/^[a-f0-9]{16}$/);
  await editorOf(page).locator("summary").click();
  await button(page, `Increase ${SHEET_WOMAN} height in cm`).click();
  await editorOf(page).getByRole("button", { name: "Apply", exact: true }).click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("169 cm");
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("Fitted to portrait");
  await expect(button(page, "Side")).toHaveAttribute("aria-pressed", "true");
});
