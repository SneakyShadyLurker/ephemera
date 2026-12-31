import type { Page } from "@playwright/test";
import { SCENE_METAPROMPTS, sceneMetaprompt } from "../packages/core/src/creator/prompts.ts";
import { chooseCharacter, clearChat, lastReply, openChat, send } from "./support/chat.ts";
import { ART_TIMEOUT, expectBatch, portraits } from "./support/creator.ts";
import { keptBase, mark } from "./support/creator-fixtures.ts";
import {
  choose,
  closeSession,
  expectNoOverflow,
  openSession,
  patchSettings,
  seriousAxeViolations,
} from "./support/entities.ts";
import {
  chatPortrait,
  recordScene,
  replyCalls,
  sceneButton,
  sceneCalls,
  sceneChat,
  sceneItems,
  scenePicture,
} from "./support/scene.ts";
import {
  artName,
  createArtCharacter,
  newArt,
  openStudio,
  useAsPortrait,
} from "./support/sheet-art.ts";
import { expect, test } from "./support/test.ts";

/*
 * Picture this scene (docs/PRODUCT.md, Chat) against the mock upstream and
 * the mock ComfyUI (e2e/support/mock-comfyui.ts). The chat's marks are not
 * canaries here; e2e/pictures-retention.spec.ts holds the retention rows.
 */

/** The next POST to `path`, as the tab sent it. */
const posted = (page: Page, path: string) =>
  page.waitForRequest((sent) => new URL(sent.url()).pathname === path && sent.method() === "POST");

test("Picture this scene paints the moment, which no reply carries and Clear takes", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const scope = await comfy({ mode: "plain" });
  const base = keptBase();
  const line = `At the window ${mark(base, "steer")}`;
  const name = await sceneChat(page, request, line);
  // The picture lands inside the portrait's frame, so the words beside it stay put.
  await expect(chatPortrait(page, name)).toBeInViewport({ ratio: 1 });
  const words = lastReply(page).locator("[data-prose]");
  const place = await words.boundingBox();
  const scene = await recordScene(page);
  await sceneButton(page).click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  expect(await words.boundingBox()).toEqual(place);
  await scene.expectPicture(base);

  // One scene call, written from the chat's turns with the portrait.
  const [call, ...more] = await sceneCalls(line);
  expect(more).toEqual([]);
  expect(call).toMatchObject({
    image: true,
    messages: [{ role: "system", content: SCENE_METAPROMPTS.h3.subject }, { role: "user" }],
  });
  expect(call?.messages.at(-1)?.content).toContain(`Reply: ${line}`);
  // A plain ComfyUI paints from the prompt alone: it never receives the portrait.
  expect(await scope.state(mark(base, "prompt"))).toMatchObject({ containing: 1, uploads: 0 });
  await scope.expectClean();

  const next = `And then ${crypto.randomUUID()}`;
  const asked = posted(page, "/api/chat");
  await send(page, next);
  const body = (await asked).postData() ?? "";
  expect(body).toContain(next);
  expect(body).not.toContain("data:image");
  expect(body).not.toContain(scene.image().toString("base64").slice(0, 64));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  expect((await replyCalls(next)).map((record) => record.image)).toEqual([false]);
  await expect(scenePicture(page, name)).toHaveCount(1);

  await clearChat(page);
  await expect(sceneItems(page)).toHaveCount(0);
  await expect(page.locator("canvas")).toHaveCount(0);
});

test("pictures are painted with the portrait's workflow, unless Session chooses another", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(90_000);
  await comfy({ mode: "plain" });
  const base = keptBase();
  const id = await createArtCharacter(request, base);
  await patchSettings(request, { model: "mock-fast" });
  await openStudio(page, id);
  await newArt(page).click();
  await expectBatch(page);
  await expect(portraits(page).getByRole("radio").first()).toBeChecked({ timeout: ART_TIMEOUT });
  await useAsPortrait(page);

  // The default moves on, to one the mock ComfyUI lacks; the pictures stay with the portrait.
  await patchSettings(request, { comfyuiWorkflow: "studio-second" });
  await openChat(page, "mock-fast");
  await chooseCharacter(page, artName(base));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const first = posted(page, "/api/scene");
  await sceneButton(page).click();
  expect((await first).postDataJSON()).toMatchObject({ workflow: "h3-image" });
  await expect(scenePicture(page, artName(base))).toBeVisible({ timeout: ART_TIMEOUT });

  await openSession(page);
  await expect(page.getByText("The portrait was painted with this workflow.")).toBeVisible();
  await choose(page, "Image model", "Studio Second");
  await closeSession(page);
  await sceneButton(page).click();
  await expect(sceneItems(page).last()).toHaveAttribute("data-status", "skipped", {
    timeout: ART_TIMEOUT,
  });
});

test("on a phone a picture can be stopped, says why it failed and is painted again", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 360, height: 800 });
  const scope = await comfy({ mode: "plain", stall: true });
  const name = await sceneChat(page, request, `On the stairs ${mark(keptBase(), "steer")}`);
  await sceneButton(page).click();
  await expect(sceneItems(page)).toHaveAttribute("data-status", "running");
  await page.getByRole("button", { name: "Stop the picture", exact: true }).click();
  await expect(sceneItems(page)).toHaveAttribute("data-status", "stopped");

  await scope.configure({ mode: "plain", fail: true });
  const again = page.getByRole("button", { name: "Paint it again", exact: true });
  await again.click();
  await expect(sceneItems(page)).toHaveAttribute("data-status", "failed", {
    timeout: ART_TIMEOUT,
  });
  await expect(sceneItems(page)).toContainText("ComfyUI failed");

  await scope.configure({ mode: "plain" });
  await again.click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  // Whole, its caption included, inside the visible story.
  await expect(sceneItems(page)).toHaveCount(1);
  await expect(sceneItems(page)).toBeInViewport({ ratio: 1 });
  await expectNoOverflow(page);
  expect(await seriousAxeViolations(page)).toEqual([]);
});

test("a selfie a turn talks about is developed after it, and the story follows it", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 700 });
  await comfy({ mode: "plain" });
  const line = `Send me a selfie ${mark(keptBase(), "steer")}`;
  const name = await sceneChat(page, request, line);
  const offer = page.getByRole("button", { name: "Develop this selfie", exact: true });
  const latest = page.getByRole("button", { name: "Latest", exact: true });
  await expect(offer).toBeEnabled();

  // Read back by hand, then down again to the end: the story follows once more.
  await page.getByRole("log").hover();
  await page.mouse.wheel(0, -240);
  await expect(latest).toBeVisible();
  await page.mouse.wheel(0, 2_000);
  await expect(latest).toBeHidden();
  await offer.click();
  const photo = page.getByRole("img", { name: `Photo of ${name}`, exact: true });
  await expect(photo).toBeInViewport({ ratio: 0.99, timeout: ART_TIMEOUT });
  await expect(latest).toBeHidden();
  await expect(offer).toHaveCount(0);
  const [call] = await sceneCalls(line);
  expect(call?.messages[0]?.content).toBe(sceneMetaprompt("h3", "subject", { photo: "selfie" }));
});

test("a passage selected in an earlier reply is pictured beside it, from the story up to it", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain" });
  const early = `Over the bridge ${mark(keptBase(), "steer")}`;
  const name = await sceneChat(page, request, early);
  const late = `Down to the ferry ${crypto.randomUUID().slice(0, 8)}`;
  await send(page, late);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");

  const reply = page.locator('[data-message][data-role="assistant"]').nth(-2);
  await reply.locator("[data-prose]").evaluate((prose, words) => {
    const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(words) ?? -1;
      if (at === -1) continue;
      document.getSelection()?.setBaseAndExtent(node, at, node, at + words.length);
      return;
    }
    throw new Error("the words are not in the reply");
  }, "Over the bridge");
  const button = page.getByRole("button", { name: "Picture this passage", exact: true });
  await expect(button).toBeInViewport({ ratio: 1 });
  await button.click();
  await expect(reply.locator("[data-scene]")).toHaveCount(1);
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  const [call] = await sceneCalls(early);
  const source = call?.messages.at(-1)?.content ?? "";
  expect(source).toContain("<passage>\nOver the bridge\n</passage>");
  expect(source).not.toContain(late);
});

test("a picture opens larger, and the viewer steps through all of the chat's", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(90_000);
  await comfy({ mode: "plain" });
  const name = await sceneChat(page, request, `At the mill ${mark(keptBase(), "steer")}`);
  await sceneButton(page).click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  await send(page, "And the millpond?");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await sceneButton(page).click();
  await expect(scenePicture(page, name)).toHaveCount(2, { timeout: ART_TIMEOUT });

  const larger = page.getByRole("button", { name: `Scene with ${name}: show larger`, exact: true });
  await larger.first().click();
  const viewer = page.getByRole("dialog", { name: `Scene with ${name}` });
  await expect(viewer).toContainText("1 / 2");
  await expect(viewer.getByRole("img")).toBeVisible();
  await viewer.getByRole("button", { name: "Next picture" }).click();
  await expect(viewer).toContainText("2 / 2");
  await page.keyboard.press("ArrowLeft");
  await expect(viewer).toContainText("1 / 2");
  expect(await seriousAxeViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(larger.first()).toBeFocused();
});
