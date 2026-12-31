import type { Page } from "@playwright/test";
import { drawnWidth, prints, storedAlbum, viewer } from "./support/album.ts";
import { chatMenuButton, clearChat, lastReply } from "./support/chat.ts";
import { ART_TIMEOUT, type ComfyScope } from "./support/creator.ts";
import { keptBase, mark } from "./support/creator-fixtures.ts";
import { canary } from "./support/env.ts";
import { exchange } from "./support/memory.ts";
import { chatWith, journey } from "./support/retention.ts";
import { FRAGMENT_OFFSETS, imageFragments } from "./support/scan.ts";
import { recordScene, sceneButton, sceneCalls, sceneItems, scenePicture } from "./support/scene.ts";
import { artName, createArtCharacter } from "./support/sheet-art.ts";
import { expect } from "./support/test.ts";
import { letPass } from "./support/waits.ts";
import {
  actionsFor,
  apiFile,
  cleanUiFile,
  importPanel,
  mappingRows,
  openImport,
  pickFile,
  SDXL_OBJECT_INFO,
  workflowRow,
} from "./support/workflow-files.ts";

/**
 * The pictures' rows of the retention matrix (e2e/retention-matrix.ts). A
 * chat's line carries `<canary>-steer`, so the image prompt holds
 * `<canary>-prompt` and the picture `<canary>-img0`
 * (e2e/support/creator-fixtures.ts). The finished picture is album data.
 */

/** The picture's prompt reached the mock ComfyUI and is being painted. */
const expectPainting = (scope: ComfyScope, base: string) =>
  expect
    .poll(() => scope.state(mark(base, "prompt")), { timeout: ART_TIMEOUT })
    .toMatchObject({ containing: 1, running: true });

journey(
  "a chat's scene pictures",
  async ({ comfy, leave, nowhere, offBrowser, page, request, row, stored }) => {
    const kept = keptBase();
    const name = artName(kept);
    const id = await createArtCharacter(request, kept, { portrait: "plain" });
    const album = async () => (await storedAlbum(request, id)).pictures;
    /** A new chat with the character, whose line carries a canary for the picture. */
    const chatAbout = async (label: string) => {
      const base = canary(label);
      await expect(page.locator("[data-greeting]")).toHaveCount(1);
      await exchange(page, `By the lamp ${mark(base, "steer")}`);
      return base;
    };

    // The private worker takes the portrait's top third for the reference graph, as a job input.
    const painted = await comfy({ mode: "private", distinct: true });
    const scene = await recordScene(page);
    await chatWith(page, request, id);
    await row("scene", async () => {
      const base = await chatAbout("scene");
      await sceneButton(page).click();
      await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
      expect(await sceneCalls(mark(base, "steer"))).toHaveLength(1);
      expect(await painted.state(mark(base, "prompt"))).toMatchObject({
        containing: 1,
        uploads: 1,
      });
      await scene.expectPicture(base);
      await painted.expectClean();

      // The album has it re-encoded: in the servers' data alone. The painted original is nowhere.
      nowhere.painted = await imageFragments(scene.image(), FRAGMENT_OFFSETS.png);
      const [picture] = await album();
      const image = await request.get(`/api/album/pictures/${picture?.id}/image?size=full`);
      expect(image.headers()["cache-control"]).toBe("no-store, no-transform");
      stored.album = await imageFragments(await image.body(), FRAGMENT_OFFSETS.webp);
      offBrowser.push(...nowhere.painted, ...stored.album);

      // Looked at page and viewer, both sizes drawn, it leaves nothing on the browser's disk.
      await chatMenuButton(page).click();
      await page.getByRole("menuitem", { name: /^Album/ }).click();
      await prints(page).click();
      await expect
        .poll(() => drawnWidth(viewer(page).locator("[data-portrait-travel] img").last()))
        .toBe(1024);
      await page.keyboard.press("Escape");
      await expect(viewer(page)).toHaveCount(0);
      await page.getByRole("link", { name: "Back to chat", exact: true }).click();
      await expect(scenePicture(page, name)).toBeVisible();
    });
    await leave();
    // The recording reads each stream to its end, which would hide a Stop from the server.
    await page.unroute("**/api/scene");

    await row("scenepassage", async () => {
      const base = await chatAbout("scenepassage");
      await lastReply(page)
        .locator("[data-prose] p")
        .first()
        .evaluate((words) => document.getSelection()?.selectAllChildren(words));
      await page.getByRole("button", { name: "Picture this passage", exact: true }).click();
      await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
      // The canary went out in the passage itself, not only in the turns around it.
      const [call] = await sceneCalls(mark(base, "steer"));
      expect(call?.messages.at(-1)?.content.split("<passage>")[1]).toContain(mark(base, "steer"));
      expect((await painted.state(mark(base, "prompt"))).containing).toBe(1);
      await painted.expectClean();
    });
    await leave();
    const keptPictures = (await album()).length;

    const failing = await comfy({ mode: "private", fail: true });
    await row("sceneerr", async () => {
      const base = await chatAbout("sceneerr");
      await sceneButton(page).click();
      await expect(sceneItems(page)).toHaveAttribute("data-status", "failed", {
        timeout: ART_TIMEOUT,
      });
      expect((await failing.state(mark(base, "prompt"))).containing).toBe(1);
      await failing.expectClean();
    });
    await leave();

    const privately = await comfy({ mode: "private", stall: true });
    await row("scenestop", async () => {
      const base = await chatAbout("scenestop");
      await sceneButton(page).click();
      await expectPainting(privately, base);
      await page.getByRole("button", { name: "Stop the picture", exact: true }).click();
      await expect(sceneItems(page)).toHaveAttribute("data-status", "stopped");
      await privately.expectClean();
      expect((await privately.state()).interrupted).toBe(1);
    });
    await leave();

    const plainly = await comfy({ mode: "plain", stall: true });
    await row("sceneclear", async () => {
      const base = await chatAbout("sceneclear");
      await sceneButton(page).click();
      await expectPainting(plainly, base);
      await clearChat(page);
      await plainly.expectClean();
      expect((await plainly.state()).interrupted).toBe(1);
      // A late event of the aborted stream must not bring the picture back.
      await letPass(500);
      await expect(sceneItems(page)).toHaveCount(0);
    });
    // What failed, was stopped or was cleared before it was finished is no album picture.
    expect(await album()).toHaveLength(keptPictures);
  },
);

/** The panel shows the prompt of the file just picked. */
async function expectPromptShown(page: Page, panelName: string, text: string) {
  const panel = importPanel(page, panelName);
  await expect(panel.getByRole("status")).toHaveText("Every node and model file is there.");
  const places = panel.locator("details").filter({ hasText: "Ephemera fills these four places" });
  if ((await places.getAttribute("open")) === null) await places.locator("summary").click();
  await expect(mappingRows(panel).first()).toContainText(text);
  return panel;
}

journey(
  "an imported workflow",
  async ({ comfy, page, row }) => {
    await comfy({ objectInfo: SDXL_OBJECT_INFO });
    await page.goto("/settings?section=pictures");
    await row("wf", async () => {
      // The prompt place's text is replaced by `{{prompt}}` before anything is stored.
      const imported = canary("wf");
      await openImport(page, cleanUiFile(`a lighthouse at dusk, ${imported}`));
      const panel = await expectPromptShown(page, "Import a workflow", imported);
      await panel.getByRole("textbox", { name: "Name", exact: true }).fill("Lighthouse");
      await panel.getByRole("button", { name: "Save workflow", exact: true }).click();
      await expect(panel).toHaveCount(0);

      const replaced = canary("wf");
      await actionsFor(page, "Lighthouse").click();
      const replace = page.getByRole("menuitem", { name: "Replace file" });
      await pickFile(page, () => replace.click(), apiFile(`a harbour at night, ${replaced}`));
      const again = await expectPromptShown(page, "Replace the file of Lighthouse", replaced);
      await again.getByRole("button", { name: "Replace file", exact: true }).click();
      await expect(again).toHaveCount(0);
      await expect(workflowRow(page, "Lighthouse")).toContainText("Ready");
      await expect(page.locator("body")).not.toContainText(imported);
      await expect(page.locator("body")).not.toContainText(replaced);
    });
  },
  async (page) => {
    await expect(page.getByRole("button", { name: "Import a workflow" })).toBeVisible();
    await expect(importPanel(page, /^(Import a workflow|Replace the file of)/)).toHaveCount(0);
  },
);
