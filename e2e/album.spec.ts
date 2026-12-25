import type { APIRequestContext, Page } from "@playwright/test";
import {
  albumWith,
  drawnWidth,
  openAlbum,
  paintInto,
  prints,
  storedAlbum,
  viewer,
} from "./support/album.ts";
import { uniqueName } from "./support/cards.ts";
import { chatMenuButton, clearChat, headerAction, openChat } from "./support/chat.ts";
import { ART_TIMEOUT } from "./support/creator.ts";
import { seriousAxeViolations } from "./support/entities.ts";
import { exchange, memoryChat, rememberNow, storedMemory } from "./support/memory.ts";
import { sceneButton, scenePicture } from "./support/scene.ts";
import { expect, test, unsafe } from "./support/test.ts";

/*
 * A character's album (docs/PRODUCT.md, Album): the pictures of its chats,
 * kept when they are finished and there after the chat is gone. What of them
 * is stored, and what never is, e2e/scene-retention.spec.ts holds.
 */

/** The shown album again, as the tab reads it when the owner comes back to it. */
const lookAgain = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));

/** The pictures' ids in the album's order, as the page shows them. */
const shownIds = (page: Page) =>
  prints(page).evaluateAll((all) => all.map((print) => print.getAttribute("data-picture") ?? ""));

const captionsOf = async (request: APIRequestContext, characterId: string) =>
  (await storedAlbum(request, characterId)).pictures.map((own) => own.caption);

/** Deletes a picture as another tab does. */
async function removeFrom(request: APIRequestContext, characterId: string, picture: string) {
  const response = await request.post(`/api/album/characters/${characterId}/remove`, {
    headers: unsafe(),
    data: { pictures: [picture] },
  });
  expect(response.status()).toBe(200);
}

/** The row of pictures behind the viewer's window, also under a question. */
const rowOf = (page: Page) => viewer(page).locator("[aria-label='Pictures of the album']");

/** Turns the row by hand, as a trackpad or a finger does; it snaps to the picture it reaches. */
const swipe = (page: Page, pages: number) =>
  rowOf(page).evaluate((node, by) => {
    node.scrollBy({ left: by * node.clientWidth, behavior: "smooth" });
  }, pages);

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
  await expect(dialog).toContainText("Its picture stays in the album.");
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
  await expect.poll(() => captionsOf(request, characterId)).toContain("Our first evening");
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
  const [first, second] = await shownIds(page);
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

test("the question to delete stays with its picture, and goes when that is gone", async ({
  comfy,
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 4);
  await openAlbum(page, characterId);
  const [first, second = "", ...others] = await shownIds(page);
  await prints(page).first().click();
  const position = viewer(page).getByRole("status").first();
  await expect(position).toContainText("picture 1 of 4");
  const question = page.getByRole("alertdialog", { name: "Delete this picture?" });
  const ask = () => viewer(page).getByRole("button", { name: "Delete", exact: true }).click();

  // Neither a key nor another tab's deletion gives the question another picture.
  await ask();
  await question.press("ArrowRight");
  await question.press("ArrowRight");
  await expect(rowOf(page)).toHaveJSProperty("scrollLeft", 0);
  await question.getByRole("button", { name: "Delete picture" }).click();
  await expect(position).toContainText("picture 1 of 3");
  const left = async () =>
    (await storedAlbum(request, characterId)).pictures.map(({ id }) => id).toSorted();
  expect(await left()).toEqual([second, ...others].toSorted());
  expect(others).not.toContain(first);

  await ask();
  await expect(question).toBeVisible();
  await removeFrom(request, characterId, second);
  await lookAgain(page);
  await expect(question).toHaveCount(0);
  await expect(position).toContainText("picture 1 of 2");
  expect(await left()).toEqual(others.toSorted());
});

test("Delete all takes the pictures it counted, not one painted meanwhile", async ({
  comfy,
  page,
  request,
}) => {
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 2);
  await openAlbum(page, characterId);
  await expect(prints(page)).toHaveCount(2);
  const meanwhile = await paintInto(request, characterId);
  await page.getByRole("button", { name: "Album actions" }).click();
  await page.getByRole("menuitem", { name: "Delete all pictures" }).click();
  const question = page.getByRole("alertdialog");
  await expect(question).toContainText("2 pictures and their captions");
  await question.getByRole("button", { name: "Delete all pictures" }).click();
  await expect.poll(() => shownIds(page)).toEqual([meanwhile]);
  expect((await storedAlbum(request, characterId)).pictures.map(({ id }) => id)).toEqual([
    meanwhile,
  ]);
});

test("a caption that cannot be saved holds the page it is on, and leaving asks", async ({
  comfy,
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 3);
  await page.goto(`/characters/${characterId}`);
  await page.getByRole("link", { name: "Open album" }).click();
  await prints(page).first().click();
  const position = viewer(page).getByRole("status").first();
  await page.route("**/api/album/pictures/*", (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.fallback(),
  );
  const caption = viewer(page).getByLabel("Caption");
  await caption.click();
  await caption.fill("Our first evening");
  // As a trackpad turns the page: the row goes back to the words it would have lost.
  await swipe(page, 1);
  await expect(viewer(page).getByText("Not saved", { exact: false }).first()).toBeVisible();
  await expect(rowOf(page)).toHaveJSProperty("scrollLeft", 0);
  await expect(position).toContainText("picture 1 of 3");
  await expect(caption).toHaveValue("Our first evening");

  await page.goBack();
  const leaving = page.getByRole("alertdialog", { name: "Leave without saving?" });
  await leaving.getByRole("button", { name: "Stay" }).click();
  await expect(caption).toHaveValue("Our first evening");

  await page.unroute("**/api/album/pictures/*");
  await viewer(page).getByRole("button", { name: "Next picture" }).click();
  await expect(position).toContainText("picture 2 of 3");
  expect(await captionsOf(request, characterId)).toContain("Our first evening");
});

test("words given up after a warning no longer hold the pages", async ({
  comfy,
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 3);
  await openAlbum(page, characterId);
  await prints(page).first().click();
  const position = viewer(page).getByRole("status").first();
  await page.route("**/api/album/pictures/*", (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.fallback(),
  );
  const caption = viewer(page).getByLabel("Caption");
  await caption.click();
  await caption.fill("Our first evening");
  const next = viewer(page).getByRole("button", { name: "Next picture" });
  await next.click();
  await expect(viewer(page).getByText("Not saved", { exact: false }).first()).toBeVisible();
  await expect(position).toContainText("picture 1 of 3");
  await next.click();
  await expect(position).toContainText("picture 2 of 3");
  await next.click();
  await expect(position).toContainText("picture 3 of 3");
  expect(await captionsOf(request, characterId)).toEqual(["", "", ""]);

  // The same words on the same picture again, written now that they can be saved, are saved.
  const previous = viewer(page).getByRole("button", { name: "Previous picture" });
  await previous.click();
  await previous.click();
  await expect(position).toContainText("picture 1 of 3");
  await page.unroute("**/api/album/pictures/*");
  // Two presses while they are being saved turn the page and leave it to use.
  const saved = Promise.withResolvers<void>();
  await page.route("**/api/album/pictures/*", async (route) => {
    if (route.request().method() === "PATCH") await saved.promise;
    await route.fallback();
  });
  await caption.click();
  await caption.fill("Our first evening");
  await next.dblclick();
  saved.resolve();
  await expect(position).toContainText(/picture [23] of 3/);
  await expect.poll(() => captionsOf(request, characterId)).toContain("Our first evening");
});

test("what stands beside a picture is about that picture, however the row was moved", async ({
  comfy,
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 3);
  await openAlbum(page, characterId);
  const [first = "", second = "", third = ""] = await shownIds(page);
  await prints(page).first().click();
  const position = viewer(page).getByRole("status").first();
  /** The picture in the row's window, by its place in the album. */
  const inView = () =>
    rowOf(page).evaluate((node) =>
      [...node.children].findIndex(
        (child) =>
          Math.abs(child.getBoundingClientRect().left - node.getBoundingClientRect().left) < 2,
      ),
    );

  // Moved on and back while its caption is being saved: the answer turns no page.
  const saved = Promise.withResolvers<void>();
  await page.route("**/api/album/pictures/*", async (route) => {
    if (route.request().method() === "PATCH") await saved.promise;
    await route.fallback();
  });
  const caption = viewer(page).getByLabel("Caption");
  await caption.click();
  await caption.fill("Our first evening");
  await swipe(page, 1);
  await expect.poll(inView).not.toBe(0);
  await expect.poll(inView).toBe(0);
  saved.resolve();
  await expect.poll(() => captionsOf(request, characterId)).toContain("Our first evening");
  await expect(position).toContainText("picture 1 of 3");
  expect(await inView()).toBe(0);
  await swipe(page, 1);
  await expect(position).toContainText("picture 2 of 3");
  expect(await inView()).toBe(1);

  // As many pictures as before, in other places: the row follows the one it showed.
  await removeFrom(request, characterId, first);
  const arrived = await paintInto(request, characterId);
  await lookAgain(page);
  await expect(position).toContainText("picture 1 of 3");
  await expect.poll(inView).toBe(0);
  await viewer(page).getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete picture" }).click();
  await expect(position).toContainText("picture 1 of 2");
  expect((await storedAlbum(request, characterId)).pictures.map(({ id }) => id).toSorted()).toEqual(
    [third, arrived].toSorted(),
  );
  expect(second).not.toBe("");
});

test("a caption changed in another tab waits for a choice", async ({ comfy, page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await comfy({ mode: "plain" });
  const characterId = await albumWith(request, uniqueName("Maren"), 1);
  await openAlbum(page, characterId);
  await prints(page).first().click();
  const [id] = await shownIds(page);
  const elsewhere = async (caption: string, revision: number) => {
    const response = await request.patch(`/api/album/pictures/${id}`, {
      headers: unsafe(),
      data: { caption, revision },
    });
    expect(response.status()).toBe(200);
  };
  const caption = viewer(page).getByLabel("Caption");
  const notice = viewer(page).getByText("Changed in another tab", { exact: true });

  await elsewhere("Theirs", 0);
  await caption.click();
  await caption.fill("Mine");
  await expect(notice).toBeVisible();
  expect(await captionsOf(request, characterId)).toEqual(["Theirs"]);
  await viewer(page).getByRole("button", { name: "Reload", exact: true }).click();
  await expect(caption).toHaveValue("Theirs");
  await expect(notice).toHaveCount(0);

  await elsewhere("Theirs again", 1);
  await caption.click();
  await caption.fill("Mine");
  await expect(notice).toBeVisible();
  await viewer(page).getByRole("button", { name: "Keep mine" }).click();
  await expect.poll(() => captionsOf(request, characterId)).toEqual(["Mine"]);
  await expect(notice).toHaveCount(0);
});

test("closing a chat says which of its pictures the album has", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain" });
  const { characterId } = await pictured(page, request);
  const off = await request.patch(`/api/album/characters/${characterId}`, {
    headers: unsafe(),
    data: { enabled: false },
  });
  expect(off.status()).toBe(200);
  await sceneButton(page).click();
  await expect(page.getByRole("group", { name: "Pictures of this reply" })).toContainText(
    "Picture 2 of 2",
    { timeout: ART_TIMEOUT },
  );

  const question = page.getByRole("alertdialog", { name: "Clear this chat?" });
  await headerAction(page, "Clear chat");
  await expect(question).toContainText(
    "1 of its 2 pictures stays in the album; the other goes with it.",
  );
  await question.getByRole("button", { name: "Keep chatting" }).click();
  await expect(question).toHaveCount(0);

  // Deleted from the album since, while an answer from before is still on its way to the page.
  const [kept] = (await storedAlbum(request, characterId)).pictures;
  const captured = Promise.withResolvers<void>();
  const late = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  let reads = 0;
  await page.route("**/api/album/characters/*", async (route) => {
    reads += 1;
    if (reads > 1) {
      await asked.promise;
      return route.fallback();
    }
    const response = await route.fetch();
    captured.resolve();
    await late.promise;
    await route.fulfill({ response });
  });
  await lookAgain(page);
  await captured.promise;
  await removeFrom(request, characterId, kept?.id ?? "");
  // The dialog waits for an answer of its own, and the page takes that one over the older.
  await headerAction(page, "Clear chat");
  await expect(question).toContainText("The album has not confirmed 2 of its 2 pictures yet.");
  asked.resolve();
  await expect(question).toContainText("Its pictures are not in the album and go with it.");
  await question.getByRole("button", { name: "Keep chatting" }).click();
  await expect(question).toHaveCount(0);
  late.resolve();
  await page
    .getByRole("button", { name: /: show larger$/ })
    .first()
    .click();
  await expect(viewer(page)).toContainText("2 / 2");
  await expect(viewer(page)).toContainText("Not in the album");
  // The one that was kept.
  await viewer(page).getByRole("button", { name: "Previous picture" }).click();
  await expect(viewer(page)).toContainText("1 / 2");
  await expect(viewer(page)).toContainText("Not in the album");
  await expect(viewer(page).getByRole("link")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toHaveCount(0);
  await chatMenuButton(page).click();
  await expect(page.getByRole("menuitem", { name: /^Pictures in this chat/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Album/ })).toHaveCount(0);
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

    // Words that cannot be saved hold the drawer once, and say why.
    await page.route("**/api/album/pictures/*", (route) =>
      route.request().method() === "PATCH" ? route.abort() : route.fallback(),
    );
    await details.getByLabel("Caption").tap();
    await details.getByLabel("Caption").fill("Our first evening");
    await details.getByRole("button", { name: "Close details" }).tap();
    await expect(details.getByText("Not saved", { exact: false }).first()).toBeVisible();
    await expect(details.getByLabel("Caption")).toHaveValue("Our first evening");
    await page.unroute("**/api/album/pictures/*");
    await details.getByRole("button", { name: "Close details" }).tap();
    await expect(details).toHaveCount(0);
    expect(await captionsOf(request, characterId)).toContain("Our first evening");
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
  await expect(viewer(page)).toContainText("Not in the album");
  await expect(viewer(page).getByRole("link")).toHaveCount(0);
  expect((await storedAlbum(request, characterId)).pictures).toEqual([]);

  await openAlbum(page, characterId);
  await expect(page.getByText("The album is off")).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("button", { name: `Chat with ${name}` })).toBeVisible();
  expect((await storedAlbum(request, characterId)).enabled).toBe(true);
});
