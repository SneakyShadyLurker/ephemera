import type { Page } from "@playwright/test";
import { albumWith, drawnWidth, openAlbum, prints, storedAlbum, viewer } from "./support/album.ts";
import { uniqueName } from "./support/cards.ts";
import { chatMenuButton, clearChat, headerAction, openChat } from "./support/chat.ts";
import { ART_TIMEOUT } from "./support/creator.ts";
import { seriousAxeViolations } from "./support/entities.ts";
import { exchange, memoryChat, rememberNow, storedMemory } from "./support/memory.ts";
import { sceneButton, scenePicture } from "./support/scene.ts";
import { expect, test } from "./support/test.ts";

/*
 * A character's album (docs/PRODUCT.md, Album): the pictures of its chats,
 * kept when they are finished and there after the chat is gone. What of them
 * is stored, and what never is, e2e/scene-retention.spec.ts holds.
 */

/** A chat with a new character, one line said, and its picture painted. */
async function pictured(page: Page, request: Parameters<typeof memoryChat>[0]) {
  const chat = await memoryChat(request);
  await openChat(page, "mock-fast");
  await exchange(page, "The harbour at dusk.");
  await sceneButton(page).click();
  await expect(scenePicture(page, chat.name)).toBeVisible({ timeout: ART_TIMEOUT });
  return chat;
}

test("a picture outlives its chat: kept as it is finished, and in the album after Clear and a reload", async ({
  comfy,
  page,
  request,
}) => {
  await comfy({ mode: "plain" });
  const { name, characterId } = await pictured(page, request);
  await expect.poll(async () => (await storedAlbum(request, characterId)).pictures.length).toBe(1);

  // The chat's viewer says so, and Clear says it stays.
  await page.getByRole("button", { name: `Scene with ${name}: show larger`, exact: true }).click();
  await expect(viewer(page).getByRole("link", { name: "In the album: open it" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toHaveCount(0);
  await chatMenuButton(page).click();
  await expect(page.getByRole("menuitem", { name: /^Album/ })).toHaveText("Album1");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await headerAction(page, "Clear chat");
  const dialog = page.getByRole("alertdialog", { name: "Clear this chat?" });
  await expect(dialog).toContainText("Its pictures stay in the album.");
  await dialog.getByRole("button", { name: "Keep chatting" }).click();
  await clearChat(page);
  await expect(scenePicture(page, name)).toHaveCount(0);

  await openAlbum(page, characterId);
  await expect(prints(page)).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Today", level: 3 })).toBeVisible();
  await expect.poll(() => drawnWidth(prints(page).locator("img"))).toBeGreaterThan(0);
  // Whole and at its painted size once it is opened.
  await prints(page).click();
  await expect
    .poll(() => drawnWidth(viewer(page).locator("[data-portrait-travel] img").last()))
    .toBe(1024);
});

test("a picture stands under the memory of the scene it was painted in", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain" });
  const { characterId } = await pictured(page, request);
  await exchange(page, "And the boats?");
  await rememberNow(page);
  await expect.poll(async () => (await storedMemory(request, characterId)).episodes.length).toBe(1);
  const [episode] = (await storedMemory(request, characterId)).episodes;
  await expect
    .poll(async () => (await storedAlbum(request, characterId)).pictures[0]?.memoryId)
    .toBe(episode?.id);

  // From the chat's menu, whose way back is the chat.
  await chatMenuButton(page).click();
  await page.getByRole("menuitem", { name: /^Album/ }).click();
  const scene = page.getByRole("region", { name: episode?.title ?? "" });
  await expect(scene.locator("button[data-picture]")).toHaveCount(1);
  await expect(scene).toContainText((episode?.summary ?? "").slice(0, 40));
  await page.getByRole("link", { name: "Back to chat", exact: true }).click();
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();

  // Forgotten, the memory leaves its picture, which stands under its day.
  await request.delete(`/api/memory/episodes/${episode?.id}`, {
    headers: { "Content-Type": "application/json", Origin: new URL(page.url()).origin },
  });
  await openAlbum(page, characterId);
  await expect(
    page.getByRole("region", { name: "Today" }).locator("button[data-picture]"),
  ).toHaveCount(1);
});

test("the viewer turns the album's pages by keys and buttons, and lays a picture back where it lives", async ({
  comfy,
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 7);
  await openAlbum(page, characterId);
  await expect(prints(page)).toHaveCount(7);

  await prints(page).first().click();
  const position = viewer(page).getByRole("status");
  await expect(position).toContainText("picture 1 of 7");
  await expect(viewer(page).getByRole("region", { name: "Pictures of the album" })).toBeFocused();
  await expect(viewer(page).getByRole("button", { name: "Previous picture" })).toBeDisabled();
  // Presses faster than the row moves add up.
  for (let press = 0; press < 5; press += 1) await page.keyboard.press("ArrowRight");
  await expect(position).toContainText("picture 6 of 7");
  await viewer(page).getByRole("button", { name: "Next picture" }).click();
  await expect(position).toContainText("picture 7 of 7");
  await expect(viewer(page).getByRole("button", { name: "Next picture" })).toBeDisabled();
  expect(await seriousAxeViolations(page)).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(viewer(page)).toHaveCount(0);
  await expect(prints(page).last()).toBeFocused();
  await expect(prints(page).last()).toBeInViewport({ ratio: 1 });
  expect(await seriousAxeViolations(page)).toEqual([]);
});

test("a caption is written where it is read, keeps its arrow keys, and stands on the print", async ({
  comfy,
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 2);
  await openAlbum(page, characterId);
  await prints(page).first().click();
  const caption = viewer(page).getByLabel("Caption");
  await caption.click();
  await page.keyboard.type("Our first eveningg");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Backspace");
  await expect(viewer(page).getByRole("status").first()).toContainText("picture 1 of 2");
  // Turning the page saves what was written on it.
  await viewer(page).getByRole("button", { name: "Next picture" }).click();
  await expect(caption).toHaveValue("");
  await expect
    .poll(async () => (await storedAlbum(request, characterId)).pictures.map((own) => own.caption))
    .toContain("Our first evening");
  await page.keyboard.press("Escape");
  await expect(prints(page).first()).toContainText("Our first evening");
  await page.reload();
  await expect(prints(page).first()).toHaveAccessibleName("Our first evening, Today: show larger");
});

test("a picture is deleted for good after a question, and the next one takes its place", async ({
  comfy,
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 2);
  await openAlbum(page, characterId);
  const [first, second] = await prints(page).evaluateAll((all) =>
    all.map((print) => print.getAttribute("data-picture")),
  );
  await prints(page).first().click();
  const remove = async (answer: string) => {
    await viewer(page).getByRole("button", { name: "Delete", exact: true }).click();
    const question = page.getByRole("alertdialog", { name: "Delete this picture?" });
    await question.getByRole("button", { name: answer, exact: true }).click();
    await expect(question).toHaveCount(0);
  };
  await remove("Keep it");
  await expect(viewer(page).getByRole("status").first()).toContainText("picture 1 of 2");
  await remove("Delete picture");
  // One is left, with nothing to step to; the keyboard is still in the viewer.
  await expect(viewer(page).getByRole("button", { name: "Next picture" })).toHaveCount(0);
  await expect
    .poll(() => viewer(page).evaluate((node) => node.contains(document.activeElement)))
    .toBe(true);
  const left = (await storedAlbum(request, characterId)).pictures.map(({ id }) => id);
  expect(left).toEqual([second]);
  expect((await request.get(`/api/album/pictures/${first}/image`)).status()).toBe(404);

  await remove("Delete picture");
  await expect(viewer(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "No pictures yet" })).toBeVisible();
});

test("on a phone a swipe turns the page, and Details holds the words", async ({
  browser,
  comfy,
  request,
  user,
}) => {
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 3);
  const { boundHeaders } = await import("./support/env.ts");
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    extraHTTPHeaders: boundHeaders(user),
  });
  try {
    const page = await context.newPage();
    await openAlbum(page, characterId);
    // The odd one of three opens the page across both columns.
    const boxes = await prints(page).evaluateAll((all) =>
      all.map((print) => Math.round(print.getBoundingClientRect().width)),
    );
    expect(boxes[0]).toBeGreaterThan(2 * (boxes[1] ?? 0));
    expect(boxes[1]).toBe(boxes[2]);
    const overflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);

    await prints(page).first().tap();
    const position = viewer(page).getByRole("status");
    await expect(position).toContainText("picture 1 of 3");
    // As a finger does: the row moves, and snaps to the next print.
    await viewer(page)
      .getByRole("region", { name: "Pictures of the album" })
      .evaluate((row) => {
        row.scrollBy({ left: row.clientWidth * 0.7, behavior: "smooth" });
      });
    await expect(position).toContainText("picture 2 of 3");

    await viewer(page).getByRole("button", { name: "Details" }).tap();
    const details = page.getByRole("dialog", { name: "Details" });
    await expect(details.getByLabel("Caption")).toBeVisible();
    for (const control of [
      details.getByRole("link", { name: "Download picture" }),
      details.getByRole("button", { name: "Delete", exact: true }),
    ]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    expect(await seriousAxeViolations(page)).toEqual([]);
    await details.getByRole("button", { name: "Close details" }).tap();
    await expect(details).toHaveCount(0);
    await viewer(page).getByRole("button", { name: "Close the picture" }).tap();
    await expect(viewer(page)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("turned off on the sheet, the album keeps its pictures and takes no new one", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain" });
  const { name, characterId } = await memoryChat(request);
  await page.goto(`/characters/${characterId}`);
  const section = page.getByRole("region", { name: "Album" });
  await section.getByRole("switch", { name: "Keep pictures" }).click();
  await expect(section).toContainText("Off: new pictures leave with their chat.");
  await expect.poll(async () => (await storedAlbum(request, characterId)).enabled).toBe(false);

  await openChat(page, "mock-fast");
  await exchange(page, "The harbour at dusk.");
  await sceneButton(page).click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  await page.getByRole("button", { name: `Scene with ${name}: show larger`, exact: true }).click();
  await expect(viewer(page).getByRole("img")).toBeVisible();
  await expect(viewer(page).getByRole("link")).toHaveCount(0);
  expect((await storedAlbum(request, characterId)).pictures).toEqual([]);

  await openAlbum(page, characterId);
  await expect(page.getByText("The album is off")).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("button", { name: `Chat with ${name}` })).toBeVisible();
  expect((await storedAlbum(request, characterId)).enabled).toBe(true);
});
