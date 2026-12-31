import type { APIRequestContext } from "@playwright/test";
import { albumWith, drawnWidth, openAlbum, prints, storedAlbum, viewer } from "./support/album.ts";
import { uniqueName } from "./support/cards.ts";
import { clearChat, headerAction } from "./support/chat.ts";
import { ART_TIMEOUT } from "./support/creator.ts";
import { expectNoOverflow, seriousAxeViolations } from "./support/entities.ts";
import { boundHeaders } from "./support/env.ts";
import { exchange, memoryChat, rememberNow, storedMemory } from "./support/memory.ts";
import { sceneButton, scenePicture } from "./support/scene.ts";
import { expect, test } from "./support/test.ts";

/*
 * A character's album (docs/PRODUCT.md, Album): the pictures of its chats,
 * kept when they are finished and there after the chat is gone. What of them
 * is stored, and what never is, e2e/pictures-retention.spec.ts holds.
 */

/** The captions, the newest picture's first; its page tells them in the order they came. */
const captionsOf = async (request: APIRequestContext, characterId: string) =>
  (await storedAlbum(request, characterId)).pictures.map((own) => own.caption);

test("a picture outlives its chat, under the memory of the scene it was painted in", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain" });
  const { name, characterId } = await memoryChat(request);
  await page.goto("/");
  await exchange(page, "The harbour at dusk.");
  await sceneButton(page).click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  await exchange(page, "And the boats?");
  await rememberNow(page);
  await expect
    .poll(async () => (await storedAlbum(request, characterId)).pictures[0]?.memoryId)
    .toEqual(expect.any(String));
  await headerAction(page, "Clear chat");
  const question = page.getByRole("alertdialog", { name: "Clear this chat?" });
  await expect(question).toContainText("Its picture stays in the album.");
  await question.getByRole("button", { name: "Keep chatting" }).click();
  await clearChat(page);
  await expect(scenePicture(page, name)).toHaveCount(0);

  await openAlbum(page, characterId);
  const [episode] = (await storedMemory(request, characterId)).episodes;
  const scene = page.getByRole("region", { name: episode?.title ?? "" });
  await expect(scene.locator("button[data-picture]")).toHaveCount(1);
  await prints(page).click();
  // Whole and at its painted size.
  await expect
    .poll(() => drawnWidth(viewer(page).locator("[data-portrait-travel] img").last()))
    .toBe(1024);
});

test("the viewer steps through the album, saves captions and deletes after a question", async ({
  comfy,
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 3);
  await openAlbum(page, characterId);
  expect(await seriousAxeViolations(page)).toEqual([]);
  await prints(page).first().click();
  const position = viewer(page).getByRole("status").first();
  await expect(position).toContainText("picture 1 of 3");
  await expect(viewer(page).getByRole("region", { name: "Pictures of the album" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(position).toContainText("picture 3 of 3");
  expect(await seriousAxeViolations(page)).toEqual([]);

  // A caption that cannot be saved holds its page; saved, it lets go.
  await page.route("**/api/album/pictures/*", (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.fallback(),
  );
  const caption = viewer(page).getByLabel("Caption");
  const previous = viewer(page).getByRole("button", { name: "Previous picture" });
  await caption.click();
  await caption.fill("Our first evening");
  await previous.click();
  await expect(viewer(page).getByText("Not saved", { exact: false }).first()).toBeVisible();
  await expect(position).toContainText("picture 3 of 3");
  await expect(caption).toHaveValue("Our first evening");
  await page.unroute("**/api/album/pictures/*");
  await previous.click();
  await expect(position).toContainText("picture 2 of 3");
  expect(await captionsOf(request, characterId)).toEqual(["Our first evening", "", ""]);

  const remove = async (answer: string) => {
    await viewer(page).getByRole("button", { name: "Delete", exact: true }).click();
    const question = page.getByRole("alertdialog", { name: "Delete this picture?" });
    await question.getByRole("button", { name: answer, exact: true }).click();
    await expect(question).toHaveCount(0);
  };
  await remove("Keep it");
  await remove("Delete picture");
  await expect(position).toContainText("picture 2 of 2");
  expect(await captionsOf(request, characterId)).toEqual(["Our first evening", ""]);
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toHaveCount(0);
  await expect(prints(page).last()).toContainText("Our first evening");
});

test("on a phone the album fits, a swipe turns the page, and Details holds the words", async ({
  browser,
  comfy,
  request,
  user,
}) => {
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 3);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    extraHTTPHeaders: boundHeaders(user),
  });
  try {
    const page = await context.newPage();
    await openAlbum(page, characterId);
    await expectNoOverflow(page);
    await prints(page).first().tap();
    const position = viewer(page).getByRole("status").first();
    await expect(position).toContainText("picture 1 of 3");
    // As a finger does: the row moves, and snaps to the next print.
    await viewer(page)
      .getByRole("region", { name: "Pictures of the album" })
      .evaluate((row) => row.scrollBy({ left: row.clientWidth * 0.7, behavior: "smooth" }));
    await expect(position).toContainText("picture 2 of 3");
    await viewer(page).getByRole("button", { name: "Details" }).tap();
    const details = page.getByRole("dialog", { name: "Details" });
    await details.getByLabel("Caption").tap();
    await details.getByLabel("Caption").fill("Our first evening");
    expect(await seriousAxeViolations(page)).toEqual([]);
    await details.getByRole("button", { name: "Done" }).tap();
    await details.getByRole("button", { name: "Close details" }).tap();
    await expect(details).toHaveCount(0);
    expect(await captionsOf(request, characterId)).toEqual(["", "Our first evening", ""]);
  } finally {
    await context.close();
  }
});
