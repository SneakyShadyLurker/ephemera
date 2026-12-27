import type { Locator, Page } from "@playwright/test";
import { SCENE_METAPROMPTS, sceneMetaprompt } from "../packages/core/src/creator/prompts.ts";
import {
  chooseCharacter,
  chooseModel,
  clearChat,
  lastReply,
  openChat,
  send,
} from "./support/chat.ts";
import { ART_TIMEOUT, expectBatch, portraits } from "./support/creator.ts";
import { keptBase, mark, portraitPng } from "./support/creator-fixtures.ts";
import {
  choose,
  closeSession,
  createCharacterViaApi,
  openSession,
  patchSettings,
  seriousAxeViolations,
  setPortraitViaApi,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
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
import { letPass } from "./support/waits.ts";

/*
 * Picture this scene (docs/PRODUCT.md, Chat) against the mock upstream and
 * the mock ComfyUI (e2e/support/mock-comfyui.ts). The chat's marks are not
 * canaries here; e2e/scene-retention.spec.ts holds the retention rows.
 */

/** The chat's next generation request, as the tab sent it. */
const chatRequest = (page: Page) =>
  page.waitForRequest(
    (sent) => new URL(sent.url()).pathname === "/api/chat" && sent.method() === "POST",
  );

/** Where a target rests: its box once two reads a frame apart agree. */
async function restingBox(target: Locator) {
  let last = "";
  await expect
    .poll(async () => {
      const before = last;
      last = JSON.stringify(await target.boundingBox());
      return last === before && last !== "null";
    })
    .toBe(true);
  return JSON.parse(last) as { x: number; y: number; width: number; height: number };
}

test("Picture this scene paints one picture of the moment, which no reply carries and Clear takes", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const scope = await comfy({ mode: "plain" });
  const base = keptBase();
  const line = `At the window ${mark(base, "steer")}`;
  const first = chatRequest(page);
  const name = await sceneChat(page, request, line);
  const before = (await first).postDataJSON() as { messages: unknown[] };

  // In the reply's own actions, where the reading ends.
  const button = lastReply(page)
    .locator("[data-reply-actions]")
    .getByRole("button", { name: "Picture this scene", exact: true });
  await expect(button).toBeEnabled();
  await expect(sceneButton(page)).toHaveCount(1);

  // It is painted and lands inside the portrait's frame: neither the text nor the portrait moves.
  const prose = lastReply(page).locator("[data-prose]");
  const text = await restingBox(prose);
  const frame = await restingBox(chatPortrait(page, name));
  const scene = await recordScene(page);
  await button.click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  expect(await restingBox(sceneItems(page))).toEqual(frame);
  expect(await restingBox(prose)).toEqual(text);
  await expect(page.getByRole("button", { name: `Scene with ${name}: show larger` })).toBeVisible();
  await expect(sceneItems(page)).toHaveCount(1);
  await expect(sceneItems(page)).toHaveAttribute("data-status", "complete");
  await expect(sceneItems(page).locator("canvas")).toHaveCount(1);
  await scene.expectPicture(base);

  // One scene call, under the workflow's Subject metaprompt, written from the chat's turns.
  const [call, ...more] = await sceneCalls(line);
  expect(more).toEqual([]);
  expect(call?.messages[0]).toMatchObject({
    role: "system",
    content: SCENE_METAPROMPTS.h3.subject,
  });
  const user = call?.messages.find((message) => message.role === "user")?.content ?? "";
  expect(user).toContain(line);
  expect(user).toContain(`Reply: ${line}`);
  expect(call?.image).toBe(true);
  // A plain ComfyUI paints from the prompt alone: it never receives the portrait.
  const state = await scope.state(mark(base, "prompt"));
  expect(state.containing).toBe(1);
  expect(state.uploads).toBe(0);
  await scope.expectClean();

  // The next reply's request carries the same turns as before, then the new two, and no image.
  const next = `And then ${crypto.randomUUID()}`;
  const second = chatRequest(page);
  await send(page, next);
  const sent = await second;
  const after = sent.postDataJSON() as { messages: unknown[] };
  expect(after.messages.slice(0, before.messages.length)).toEqual(before.messages);
  expect(after.messages).toHaveLength(before.messages.length + 2);
  const body = sent.postData() ?? "";
  expect(body).not.toContain("data:image");
  expect(body).not.toContain(scene.image().toString("base64").slice(0, 64));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const replies = await replyCalls(next);
  expect(replies.map((record) => record.image)).toEqual([false]);
  // The picture stays beside the reply it shows, and the new reply has the portrait again.
  await expect(scenePicture(page, name)).toHaveCount(1);
  await expect(lastReply(page).locator("[data-scene]")).toHaveCount(0);
  await expect(chatPortrait(page, name)).toBeEnabled();
  await expect(page.locator("[data-pictures] [data-scene]")).toHaveCount(1);

  await clearChat(page);
  await expect(sceneItems(page)).toHaveCount(0);
  await expect(page.locator("canvas")).toHaveCount(0);
});

test("pictures are painted with the workflow that painted the portrait, unless Session chooses another", async ({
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
  const asked = () =>
    page.waitForRequest(
      (sent) => new URL(sent.url()).pathname === "/api/scene" && sent.method() === "POST",
    );
  const first = asked();
  await sceneButton(page).click();
  expect((await first).postDataJSON()).toMatchObject({ workflow: "h3-image" });
  await expect(scenePicture(page, artName(base))).toBeVisible({ timeout: ART_TIMEOUT });

  await openSession(page);
  const picker = page.getByRole("combobox", { name: "Image model", exact: true });
  await expect(picker).toContainText("MiniMax H3 Image");
  await expect(page.getByText("The portrait was painted with this workflow.")).toBeVisible();
  expect(await seriousAxeViolations(page)).toEqual([]);
  // A choice here goes before the portrait's, even one that cannot paint now.
  await choose(page, "Image model", "Studio Second");
  await expect(page.getByText("Chosen for this character in this tab.")).toBeVisible();
  await closeSession(page);
  await sceneButton(page).click();
  await expect(sceneItems(page).last()).toHaveAttribute("data-status", "skipped", {
    timeout: ART_TIMEOUT,
  });
  await openSession(page);
  await choose(page, "Image model", "Same as the portrait", "MiniMax H3 Image");

  // Until the character is known, nothing can be chosen: it would change the default.
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await page.route(
    (url) => url.pathname === "/api/characters",
    async (route) => {
      await held;
      await route.continue();
    },
  );
  await page.reload();
  await openSession(page);
  await expect(picker).toHaveText("Checking the portrait…");
  await expect(picker).toBeDisabled();
  release();
  await expect(picker).toHaveText("MiniMax H3 Image");
  await expect(picker).toBeEnabled();
});

test("on a phone a picture takes one row until it is there, then fits the visible story", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const scope = await comfy({ mode: "plain", stall: true });
  const name = await sceneChat(page, request, `On the stairs ${mark(keptBase(), "steer")}`);
  const row = lastReply(page).locator("[data-reply-actions]");
  // Each action of the row has a mark of its own; none is the composer's Write for me.
  const marks = await row
    .locator("svg[data-icon]:visible")
    .evaluateAll((icons) => icons.map((icon) => icon.getAttribute("data-icon")));
  expect(new Set(marks).size).toBe(marks.length);
  expect(marks).toEqual(expect.arrayContaining(["Regenerate", "Continue", "Scene"]));
  expect(marks).not.toContain("WriteForMe");
  await sceneButton(row).click();
  await expect(sceneItems(page)).toHaveAttribute("data-status", "running");
  // One row, with the words still in view above it.
  expect((await sceneItems(page).boundingBox())?.height).toBeLessThan(80);
  await expect(row).toBeInViewport();
  // A click on what still moves first scrolls it into view, which the story takes for reading back.
  const stop = page.getByRole("button", { name: "Stop the picture", exact: true });
  await restingBox(stop);
  await stop.click();
  await expect(sceneItems(page)).toHaveAttribute("data-status", "stopped");
  expect((await sceneItems(page).boundingBox())?.height).toBeLessThan(80);

  await scope.configure({ mode: "plain" });
  const again = page.getByRole("button", { name: "Paint it again", exact: true });
  await restingBox(again);
  await again.click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  await expect(sceneItems(page)).toHaveCount(1);
  // Whole, its caption included, inside the visible story.
  await expect(sceneItems(page)).toBeInViewport({ ratio: 1 });
  const story = await page.getByRole("log").boundingBox();
  const plate = await sceneItems(page).boundingBox();
  expect(plate?.height ?? 0).toBeLessThanOrEqual(story?.height ?? 0);
});

test("a picture shows with its own alternate, and a new reply is written in view", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await comfy({ mode: "plain" });
  const name = await sceneChat(page, request, `On the pier ${mark(keptBase(), "steer")}`);
  await sceneButton(page).click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  await page.getByRole("button", { name: "New reply", exact: true }).click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect(sceneItems(page)).toHaveCount(0);
  // The swipe's outgoing copy leaves first.
  await expect(lastReply(page).locator("[data-prose]")).toHaveCount(1);
  await expect(lastReply(page).locator("[data-prose]")).toBeInViewport();
  await page.getByRole("button", { name: "Previous reply", exact: true }).click();
  await expect(sceneItems(page)).toHaveCount(1);
});

/** The bottom of the newest reply's words, read against the visible story. */
const lastWordsInView = (page: Page) =>
  page.evaluate(() => {
    const story = document.querySelector('[role="log"] > div')?.getBoundingClientRect();
    const prose = [...document.querySelectorAll('[data-role="assistant"] [data-swipe]')]
      .filter((panel) => !panel.hasAttribute("data-leaving"))
      .at(-1);
    const words = [...(prose?.querySelectorAll("[data-prose] p") ?? [])].at(-1);
    const box = words?.getBoundingClientRect();
    return (
      story !== undefined &&
      box !== undefined &&
      box.bottom > story.top &&
      box.bottom <= story.bottom + 1
    );
  });

/** Whether the first line being written shows whole under its stuck nameplate. */
const firstLineInView = (page: Page) =>
  lastReply(page).evaluate((turn) => {
    const story = document.querySelector('[role="log"] > div')?.getBoundingClientRect();
    const plate = turn.querySelector("[data-speaker]")?.getBoundingClientRect();
    const words = turn.querySelector("[data-swipe]:not([data-leaving]) [data-prose] p");
    if (!story || !plate || !words) return false;
    const range = document.createRange();
    range.selectNodeContents(words);
    const line = range.getClientRects()[0];
    return line !== undefined && line.top >= plate.bottom - 1 && line.bottom <= story.bottom + 1;
  });

test("a continued reply is written in view, with its pictures aside until it ends", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await comfy({ mode: "plain" });
  const name = await sceneChat(page, request, `By the stove ${mark(keptBase(), "steer")}`);
  for (const count of [1, 2]) {
    await sceneButton(page).click();
    await expect(scenePicture(page, name)).toHaveCount(count, { timeout: ART_TIMEOUT });
  }
  await chooseModel(page, "mock-slow");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  await expect(lastReply(page)).toContainText("more");
  await expect(sceneItems(page)).toHaveCount(0);
  expect(await lastWordsInView(page)).toBe(true);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  // The pictures come back below; the last words keep their place.
  await expect(sceneItems(page)).toHaveCount(2);
  await expect.poll(() => lastWordsInView(page)).toBe(true);
});

for (const width of [390, 1440]) {
  test(`a new reply after a long one is written in view at ${width}`, async ({ page, request }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 844 });
    const base = keptBase();
    await createArtCharacter(request, base, { portrait: "plain" });
    await openChat(page, "mock-long");
    await chooseCharacter(page, artName(base));
    await send(page, "Tell me everything.");
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
    await chooseModel(page, "mock-slow");
    await page.getByRole("button", { name: "New reply", exact: true }).click();
    await expect(lastReply(page).locator("[data-swipe]:not([data-leaving])")).toContainText(
      "Reply:",
    );
    await expect.poll(() => lastWordsInView(page)).toBe(true);
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
    await expect.poll(() => lastWordsInView(page)).toBe(true);
  });
}

test("beside a picture still being painted, a new reply after a long one is written in view", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await comfy({ mode: "plain", stall: true });
  const base = keptBase();
  await createArtCharacter(request, base, { portrait: "plain" });
  await openChat(page, "mock-long");
  await chooseCharacter(page, artName(base));
  await send(page, `Tell me everything ${mark(base, "steer")}`);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await sceneButton(page).click();
  await expect(page.getByRole("button", { name: "Stop the picture", exact: true })).toBeVisible();
  await chooseModel(page, "mock-slow");
  await page.getByRole("button", { name: "New reply", exact: true }).click();
  const writing = lastReply(page).locator("[data-swipe]:not([data-leaving])");
  await expect(writing).toContainText("Reply:");
  // The first line, with the row of the other alternate's picture under it.
  await expect.poll(() => firstLineInView(page)).toBe(true);
  await expect(sceneItems(page)).toHaveAttribute("data-status", "running");
});

test("a continued reply goes on being followed when the only picture is another alternate's", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await comfy({ mode: "plain" });
  const name = await sceneChat(page, request, `By the well ${mark(keptBase(), "steer")}`);
  await sceneButton(page).click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  await chooseModel(page, "mock-long");
  await page.getByRole("button", { name: "New reply", exact: true }).click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await expect(sceneItems(page)).toHaveCount(0);
  await chooseModel(page, "mock-slow");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(lastReply(page)).toContainText("more");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await expect.poll(() => lastWordsInView(page)).toBe(true);
  // The on-screen keyboard takes 300px: the last words stay over the composer.
  await page.setViewportSize({ width: 390, height: 544 });
  await expect.poll(() => lastWordsInView(page)).toBe(true);
});

test("stopping another alternate's picture hands the keyboard to the reply, and nothing takes it back later", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain", stall: true });
  await sceneChat(page, request, `By the gate ${mark(keptBase(), "steer")}`);
  await sceneButton(page).click();
  const stop = page.getByRole("button", { name: "Stop the picture", exact: true });
  await expect(stop).toBeVisible();
  await page.getByRole("button", { name: "New reply", exact: true }).click();
  await expect(page.getByText("2 / 2")).toBeVisible();
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect(stop).toBeVisible();
  await stop.press("Enter");
  await expect(sceneItems(page)).toHaveCount(0);
  await expect(lastReply(page).locator("[data-reply-actions] button:focus")).toHaveCount(1);
  const previous = page.getByRole("button", { name: "Previous reply", exact: true });
  await previous.press("Enter");
  await expect(sceneItems(page)).toHaveAttribute("data-status", "stopped");
  await expect(previous).toBeFocused();
});

test("stopping another alternate's picture while the new reply is written keeps the keyboard on that reply", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain", stall: true });
  await sceneChat(page, request, `By the kiln ${mark(keptBase(), "steer")}`);
  await sceneButton(page).click();
  const stop = page.getByRole("button", { name: "Stop the picture", exact: true });
  await expect(stop).toBeVisible();
  await chooseModel(page, "mock-slow");
  await page.getByRole("button", { name: "New reply", exact: true }).click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  await stop.press("Enter");
  await expect(sceneItems(page)).toHaveCount(0);
  await expect(lastReply(page)).toBeFocused();
});

test("a name of two lines leaves the portrait under it clear while a long reply scrolls past", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = `The Marchioness Evangeline Theodora of the Ashen Northern Court and Keeper of the Drowned Lighthouse ${crypto.randomUUID().slice(0, 6)}`;
  const id = await createCharacterViaApi(request, name);
  await setPortraitViaApi(request, id, portraitPng("two-lines"));
  await openChat(page, "mock-long");
  await chooseCharacter(page, name);
  await expect(page.locator("[data-session-dock]")).toBeVisible();
  await send(page, "Tell me everything.");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await lastReply(page).evaluate((node) => {
    const scroller = node.closest('[role="log"]')?.firstElementChild;
    if (scroller) scroller.scrollTop -= 400;
  });
  await expect
    .poll(() =>
      lastReply(page).evaluate((node) => {
        const plate = node.querySelector("[data-speaker]")?.getBoundingClientRect();
        const frame = node.querySelector(".portrait-frame")?.getBoundingClientRect();
        return plate && frame
          ? { lines: Math.round(plate.height / 28), clear: frame.top >= plate.bottom }
          : null;
      }),
    )
    .toEqual({ lines: 2, clear: true });
});

test("beside a docked Session a long reply keeps its portrait, and a picture and its Stop, in view", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const scope = await comfy({ mode: "plain", stall: true });
  const base = keptBase();
  await createArtCharacter(request, base, { portrait: "plain" });
  const name = artName(base);
  await openChat(page, "mock-long");
  await chooseCharacter(page, name);
  await expect(page.locator("[data-session-dock]")).toBeVisible();
  await send(page, "Tell me everything.");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await expect(chatPortrait(page, name)).toBeInViewport({ ratio: 1 });
  await sceneButton(page).click();
  const stop = page.getByRole("button", { name: "Stop the picture", exact: true });
  await expect(stop).toBeInViewport({ ratio: 1 });
  await stop.click();
  await scope.configure({ mode: "plain" });
  await page.getByRole("button", { name: "Paint it again", exact: true }).click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  await expect(scenePicture(page, name)).toBeInViewport({ ratio: 1 });
  expect(await lastWordsInView(page)).toBe(true);
});

test("without a portrait, stopping the first picture hands the keyboard to Paint it again", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain", stall: true });
  const base = keptBase();
  await createArtCharacter(request, base);
  await openChat(page, "mock-fast");
  await chooseCharacter(page, artName(base));
  await send(page, `In the dark ${mark(base, "steer")}`);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await sceneButton(page).click();
  const stop = page.getByRole("button", { name: "Stop the picture", exact: true });
  await stop.press("Enter");
  await expect(sceneItems(page)).toHaveAttribute("data-status", "stopped");
  await expect(page.getByRole("button", { name: "Paint it again", exact: true })).toBeFocused();
});

for (const width of [320, 360, 390]) {
  test(`the actions with Picture and two alternates fit one row at ${width}px`, async ({
    comfy,
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await comfy({ mode: "plain" });
    await sceneChat(page, request, `On the bridge ${mark(keptBase(), "steer")}`);
    const row = lastReply(page).locator("[data-reply-actions]");
    const places = () =>
      row.locator("button:visible").evaluateAll((buttons) =>
        buttons.map((button) => {
          const { x, right, width, height } = button.getBoundingClientRect();
          return {
            name: button.getAttribute("aria-label") ?? button.textContent,
            x,
            right,
            width,
            height,
          };
        }),
      );
    const alone = await places();
    await row.getByRole("button", { name: "New reply", exact: true }).click();
    await expect(row.getByText("Reply 2 of 2")).toBeAttached();
    const paged = await places();
    for (const button of [...alone, ...paged]) {
      expect(button.right, `${button.name}`).toBeLessThanOrEqual(width);
      expect(button.width).toBeGreaterThanOrEqual(44);
      expect(button.height).toBeGreaterThanOrEqual(44);
    }
    // What was there keeps its place; where the row is too narrow, Picture waits in More.
    for (const button of paged) {
      const before = alone.find((other) => other.name === button.name);
      if (before !== undefined) expect(button.x, `${button.name}`).toBe(before.x);
    }
    if (paged.some((button) => button.name === "Picture this scene")) return;
    await row.getByRole("button", { name: "More actions", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Picture this scene" })).toBeEnabled();
  });
}

test("a second picture of a reply leaves the first a step away", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain" });
  const name = await sceneChat(page, request, `On the roof ${mark(keptBase(), "steer")}`);
  for (const count of [1, 2]) {
    await sceneButton(page).click();
    await expect(sceneItems(page)).toHaveCount(1, { timeout: ART_TIMEOUT });
    await expect(scenePicture(page, name)).toHaveCount(1, { timeout: ART_TIMEOUT });
    if (count === 2) {
      await expect(page.getByText("Picture 2 of 2")).toBeAttached({ timeout: ART_TIMEOUT });
    }
  }
  const back = page.getByRole("button", { name: "Previous picture", exact: true });
  await back.click();
  await expect(page.getByText("Picture 1 of 2")).toBeAttached();
  await expect(scenePicture(page, name)).toBeVisible();
  // Keyboard focus stays on the step it used.
  await expect(back).toBeFocused();
});

for (const { width, height } of [
  { width: 1280, height: 720 },
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
]) {
  test(`at rest the whole portrait shows beside the reply at ${width}x${height}`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height });
    const base = keptBase();
    await createArtCharacter(request, base, { portrait: "plain" });
    const name = artName(base);
    await patchSettings(page.request, { castModel: "mock-cast" });
    await openChat(page, "mock-fast");
    await chooseCharacter(page, name);
    // Two people listed, one present and one away, under the portrait.
    await send(page, "Who else is here?");
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
    await expect(page.locator("[data-cast-entry]").first()).toBeVisible();
    await expect(page.locator("[data-cast-updating]")).toHaveCount(0);
    const [plate, portrait] = await Promise.all([
      lastReply(page).locator("[data-speaker]").boundingBox(),
      chatPortrait(page, name).boundingBox(),
    ]);
    expect(portrait?.y ?? 0).toBeGreaterThanOrEqual((plate?.y ?? 0) + (plate?.height ?? 0));
    expect((portrait?.y ?? 0) + (portrait?.height ?? 0)).toBeLessThanOrEqual(height);
  });
}

test.describe("on a low touch screen", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1280, height: 720 } });
  test("a crowded cast folds to one control, so the whole portrait still shows", async ({
    page,
    request,
  }) => {
    test.setTimeout(60_000);
    const base = keptBase();
    await createArtCharacter(request, base, { portrait: "plain" });
    const name = artName(base);
    await patchSettings(page.request, { castModel: "mock-cast" });
    await openChat(page, "mock-fast");
    await chooseCharacter(page, name);
    // Each line brings another woman in, beside those who are there.
    for (let count = 1; count <= 3; count++) {
      await send(page, `Someone comes in ${canary("in")}`);
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      await expect(page.locator("[data-cast-updating]")).toHaveCount(0);
    }
    const all = page.locator("[data-cast]").getByRole("button", { name: /^Show all \d+$/ });
    await expect(all).toBeInViewport({ ratio: 1 });
    expect((await all.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    const [plate, portrait] = await Promise.all([
      lastReply(page).locator("[data-speaker]").boundingBox(),
      chatPortrait(page, name).boundingBox(),
    ]);
    expect(portrait?.y ?? 0).toBeGreaterThanOrEqual((plate?.y ?? 0) + (plate?.height ?? 0));
    await expect(chatPortrait(page, name)).toBeInViewport({ ratio: 1 });
    await all.tap();
    await expect(page.getByRole("dialog").getByRole("list", { name: "Present" })).toBeVisible();
  });
});

test("a long reply keeps the portrait beside it while it scrolls past", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const base = keptBase();
  await createArtCharacter(request, base, { portrait: "plain" });
  await openChat(page, "mock-long");
  await chooseCharacter(page, artName(base));
  // Session, docked by the choice, leaves the story its own width again.
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Session" })).toBeHidden();
  await send(page, "Tell me everything.");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await expect(chatPortrait(page, artName(base))).toBeInViewport({ ratio: 1 });
});

const photoOffer = (page: Page) =>
  page.getByRole("button", { name: "Develop this selfie", exact: true });

test("a turn about a selfie offers to develop it, and the picture follows the turn, not in the portrait's place", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain" });
  const line = `Send me a selfie ${mark(keptBase(), "steer")}`;
  const name = await sceneChat(page, request, line);
  await expect(photoOffer(page)).toBeEnabled();
  await expect(photoOffer(page)).toBeInViewport({ ratio: 1 });
  // Its entrance ends: at rest nothing in it moves.
  await expect
    .poll(() =>
      page
        .locator("[data-photo-offer]")
        .evaluate((item) => item.getAnimations({ subtree: true }).length),
    )
    .toBe(0);

  await photoOffer(page).click();
  await expect(photoOffer(page)).toHaveCount(0);
  const photo = page.getByRole("img", { name: `Photo of ${name}`, exact: true });
  await expect(photo).toBeVisible({ timeout: ART_TIMEOUT });
  await expect(photoOffer(page)).toHaveCount(0);
  // Whole in view after the turn; the portrait keeps its frame and its viewer.
  await expect(photo).toBeInViewport({ ratio: 0.99 });
  await expect(lastReply(page).locator("[data-scene]")).toHaveCount(0);
  await expect(chatPortrait(page, name)).toBeEnabled();
  const [call, ...more] = await sceneCalls(line);
  expect(more).toEqual([]);
  // Written with the workflow family's own selfie metaprompt, from the same turns.
  expect(call?.messages[0]).toMatchObject({
    role: "system",
    content: sceneMetaprompt("h3", "subject", { photo: "selfie" }),
  });

  // The next exchange is about something else: the picture stays, no offer follows.
  await send(page, `Good night ${crypto.randomUUID()}`);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect(sceneItems(page)).toHaveCount(1);
  await expect(page.locator("[data-pictures]")).toHaveCount(0);
  await expect(photoOffer(page)).toHaveCount(0);
});

/** What the story still has below its view; on a zoomed page the rounded heights leave a little. */
const storyBelow = (page: Page) =>
  page
    .getByRole("log")
    .locator(":scope > div")
    .first()
    .evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);

const latestButton = (page: Page) => page.getByRole("button", { name: "Latest", exact: true });

/** The story rests at its end: nothing below, Latest away. */
async function expectAtEnd(page: Page) {
  await expect.poll(() => storyBelow(page)).toBeLessThan(2);
  await expect(latestButton(page)).toBeHidden();
}

for (const { width, zoom } of [
  { width: 390, zoom: 1 },
  { width: 1440, zoom: 1 },
  { width: 1440, zoom: 1.25 },
]) {
  test.describe(`on a page ${width} wide at zoom ${zoom}`, () => {
    // The page's own zoom rounds its heights as the browser's does; the ratio says it is zoomed.
    test.use({ viewport: { width, height: 700 }, deviceScaleFactor: zoom });
    test("scrolled up and back down by hand, the story follows the selfies developed after it", async ({
      comfy,
      page,
      request,
    }) => {
      test.setTimeout(90_000);
      await comfy({ mode: "plain" });
      const name = await sceneChat(page, request, `Send me a selfie ${mark(keptBase(), "steer")}`);
      await page.evaluate((zoom) => {
        document.documentElement.style.zoom = String(zoom);
      }, zoom);
      for (const count of [1, 2, 3]) {
        if (count > 1) {
          await send(page, `Another selfie ${crypto.randomUUID()}`);
          await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
        }
        await expect(photoOffer(page)).toBeEnabled();
        await expectAtEnd(page);
        await page.getByRole("log").hover();
        await page.mouse.wheel(0, -240);
        await expect.poll(() => storyBelow(page)).toBeGreaterThan(80);
        await expect(latestButton(page)).toBeVisible();
        // Down again, resting a few pixels short of the end, as a hand does.
        await expect
          .poll(async () => {
            const before = await storyBelow(page);
            await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
            return (await storyBelow(page)) - before;
          })
          .toBe(0);
        await page.mouse.wheel(0, ((await storyBelow(page)) - 20) * zoom);
        await expectAtEnd(page);
        await photoOffer(page).evaluate((button: HTMLButtonElement) => button.click());
        await expect(sceneItems(page)).toHaveCount(count);
        await expect(sceneItems(page).last()).toHaveAttribute("data-status", "complete", {
          timeout: ART_TIMEOUT,
        });
        await expect(
          page.getByRole("img", { name: `Photo of ${name}`, exact: true }).last(),
        ).toBeInViewport({ ratio: 0.99 });
        await expectAtEnd(page);
      }
    });
  });
}

test("a selfie developed from a little way up is followed as it lands", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 700 });
  await comfy({ mode: "plain" });
  const name = await sceneChat(page, request, `Send me a selfie ${mark(keptBase(), "steer")}`);
  await expect(photoOffer(page)).toBeEnabled();
  await expectAtEnd(page);
  await page.getByRole("log").hover();
  await page.mouse.wheel(0, -30);
  await expect(latestButton(page)).toBeVisible();
  await photoOffer(page).evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.getByRole("img", { name: `Photo of ${name}`, exact: true })).toBeInViewport({
    ratio: 0.99,
    timeout: ART_TIMEOUT,
  });
  await expectAtEnd(page);
});

test("developed from the keyboard, focus goes on to the picture and stays there as it ends", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const scope = await comfy({ mode: "plain", stall: true });
  const name = await sceneChat(page, request, `Send me a selfie ${mark(keptBase(), "steer")}`);
  const plate = page.getByRole("group", { name: "Picture", exact: true });

  // Stop is the next control from the plate; hidden, the photo is offered again.
  await photoOffer(page).press("Enter");
  await expect(plate).toBeFocused();
  await expect(photoOffer(page)).toHaveCount(0);
  await page.keyboard.press("Tab");
  const stop = page.getByRole("button", { name: "Stop the picture", exact: true });
  await expect(stop).toBeFocused();
  await stop.press("Enter");
  await expect(sceneItems(page)).toHaveAttribute("data-status", "stopped");
  await page.getByRole("button", { name: "Hide this picture", exact: true }).click();
  await expect(sceneItems(page)).toHaveCount(0);

  // The run's own end takes Stop away, not the focus.
  await scope.configure({ mode: "plain" });
  await photoOffer(page).press("Enter");
  await expect(page.getByRole("img", { name: `Photo of ${name}`, exact: true })).toBeVisible({
    timeout: ART_TIMEOUT,
  });
  await expect(plate).toBeFocused();
});

test("without a ComfyUI address the button is not there, nor the offer of a photo", async ({
  page,
  request,
}) => {
  const name = await sceneChat(page, request, `A photo in the hall ${mark(keptBase(), "steer")}`);
  await expect(chatPortrait(page, name)).toBeVisible();
  await expect(sceneButton(page)).toHaveCount(0);
  await expect(page.locator("[data-photo-offer]")).toHaveCount(0);
});

/** Selects `words` in the newest reply but `back`, as a drag over them does. */
async function selectWords(page: Page, words: string, back = 0) {
  await page
    .locator('[data-message][data-role="assistant"] [data-prose]')
    .nth(-1 - back)
    .evaluate((prose, words) => {
      const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = node.textContent?.indexOf(words) ?? -1;
        if (at === -1) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + words.length);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);
        return;
      }
      throw new Error("the words are not in the reply");
    }, words);
}

const passageButton = (page: Page) =>
  page.getByRole("button", { name: "Picture this passage", exact: true });

for (const width of [390, 1440]) {
  test(`a passage selected in an earlier reply is pictured beside it, from the story up to it, at ${width}`, async ({
    comfy,
    page,
    request,
  }) => {
    test.setTimeout(60_000);
    // Low enough that the story scrolls.
    await page.setViewportSize({ width, height: 640 });
    await comfy({ mode: "plain" });
    const base = keptBase();
    const early = `Over the bridge ${mark(base, "steer")}`;
    const name = await sceneChat(page, request, early);
    const late = `Down to the ferry ${crypto.randomUUID().slice(0, 8)}`;
    await send(page, late);
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
    await expect(passageButton(page)).toHaveCount(0);

    // Fewer words than a passage, and the owner's own line, offer nothing.
    await selectWords(page, "Reply", 1);
    await letPass(500);
    await expect(passageButton(page)).toHaveCount(0);
    await selectWords(page, "Over the bridge", 1);
    await expect(passageButton(page)).toBeInViewport({ ratio: 1 });
    expect(await seriousAxeViolations(page)).toEqual([]);
    // It hangs from the words, wherever the story is scrolled to.
    const gap = () =>
      page.evaluate(() => {
        const words = document.getSelection()?.getRangeAt(0).getBoundingClientRect();
        const offer = [...document.querySelectorAll("button")]
          .find((button) => button.textContent === "Picture this passage")
          ?.getBoundingClientRect();
        return words && offer ? Math.round(offer.top - words.bottom) : null;
      });
    const at = await gap();
    const moved = await page
      .locator('[role="log"] > div')
      .first()
      .evaluate((story) => {
        const from = story.scrollTop;
        story.scrollTop = from - 30;
        return from - story.scrollTop;
      });
    expect(moved).toBe(30);
    await expect.poll(gap).toBe(at);
    await passageButton(page).click();
    await expect(passageButton(page)).toHaveCount(0);
    expect(await page.evaluate(() => document.getSelection()?.toString())).toBe("");

    await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
    const [call, ...more] = await sceneCalls(early);
    expect(more).toEqual([]);
    expect(call?.messages[0]?.content).toBe(sceneMetaprompt("h3", "subject", { passage: true }));
    const source = call?.messages.at(-1)?.content ?? "";
    expect(source).toContain("<passage>\nOver the bridge\n</passage>");
    expect(source).not.toContain(late);
    // It stands with the reply it is a passage of, not with the newest.
    await expect(lastReply(page).locator("[data-scene]")).toHaveCount(0);
    const replies = page.locator('[data-message][data-role="assistant"]');
    if (width === 1440) await expect(replies.nth(-2).locator("[data-scene]")).toHaveCount(1);
    else await expect(page.locator("li[data-scene] + li[data-message]")).toContainText(late);
  });
}

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("the newest reply's words can be selected and pictured, though it swipes", async ({
    comfy,
    page,
    request,
  }) => {
    test.setTimeout(60_000);
    await comfy({ mode: "plain" });
    const name = await sceneChat(page, request, `At the lock ${mark(keptBase(), "steer")}`);
    // More than one reply, so the newest one drags.
    await page.getByRole("button", { name: "New reply", exact: true }).click();
    await expect(page.getByText("2 / 2")).toBeVisible();
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
    await expect(lastReply(page).locator("[data-prose]")).toHaveCount(1);
    await selectWords(page, "At the lock");
    await expect(passageButton(page)).toBeInViewport({ ratio: 1 });
    // At a fractional position the box reads a hair under its 44px.
    expect((await passageButton(page).boundingBox())?.height).toBeCloseTo(44, 2);
    await passageButton(page).tap();
    await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  });
});

test("a selection offers nothing while a reply is written, nor over a line of the owner's", async ({
  comfy,
  page,
  request,
}) => {
  await comfy({ mode: "plain" });
  await sceneChat(page, request, `By the quay ${mark(keptBase(), "steer")}`);
  await page.locator('[data-role="user"] [data-prose]').evaluate((line) => {
    document.getSelection()?.selectAllChildren(line);
  });
  await letPass(500);
  await expect(passageButton(page)).toHaveCount(0);
  await selectWords(page, "By the quay");
  await expect(passageButton(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(passageButton(page)).toHaveCount(0);
  await chooseModel(page, "mock-slow");
  await send(page, "And then?");
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  await selectWords(page, "By the quay", 1);
  await letPass(500);
  await expect(passageButton(page)).toHaveCount(0);
});

test("only a reply's own words can be pictured: not why it ended, and not a selection that moved on", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain" });
  await sceneChat(page, request, `By the forge ${mark(keptBase(), "steer")}`);
  await send(page, "And then, for a while? [e2e-finish:length]");
  const note = lastReply(page).locator("[data-reply-note]");
  await expect(note).toContainText("Cut off at the output limit.");
  const select = (from: string, to: string) =>
    lastReply(page).evaluate(
      (reply, [from, to]) => {
        const at = (path: string, end: boolean) => {
          const element = reply.querySelector(path);
          if (element === null) throw new Error(`nothing at ${path}`);
          return [element, end ? element.childNodes.length : 0] as const;
        };
        document.getSelection()?.setBaseAndExtent(...at(from, false), ...at(to, true));
      },
      [from, to] as const,
    );
  for (const from of ["[data-reply-note]", "[data-prose] p"]) {
    await select(from, "[data-reply-note]");
    await letPass(500);
    await expect(passageButton(page)).toHaveCount(0);
  }

  // Nor any word of a reply the provider filtered, which no picture can be told from.
  await send(page, "Go on, all of it, now [e2e-finish:filter]");
  await expect(lastReply(page).locator("[data-reply-note]")).toContainText("content filter");
  await selectWords(page, "Go on, all of it");
  await letPass(500);
  await expect(passageButton(page)).toHaveCount(0);

  // The offer came for some words; the selection then moved on to others before the press.
  await selectWords(page, "By the forge", 2);
  await expect(passageButton(page)).toBeVisible();
  const asked = page.waitForRequest("**/api/scene");
  await page.evaluate(() => {
    const offer = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Picture this passage",
    );
    const reply = [...document.querySelectorAll('[data-role="assistant"] [data-prose] p')].find(
      (words) => words.textContent?.includes("By the forge"),
    );
    if (reply === undefined || offer === undefined) throw new Error("no reply or no offer");
    document.getSelection()?.selectAllChildren(reply);
    offer.click();
  });
  const { source } = (await asked).postDataJSON() as { source: string };
  expect(/<passage>\n([\s\S]*)\n<\/passage>$/.exec(source)?.[1]).toMatch(
    /^Reply: By the forge kept-/,
  );
});

test("the pictures of a chat are one album, stepped through by buttons and arrow keys, and opened from More", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await comfy({ mode: "plain" });
  const name = await sceneChat(page, request, `At the mill ${mark(keptBase(), "steer")}`);
  const more = page.getByRole("button", { name: "More", exact: true });
  const pictures = page.getByRole("menuitem", { name: /^Pictures in this chat/ });
  const menu = page.getByRole("menu", { name: "Chat actions" });
  await more.click();
  // Open before its lack of pictures says anything, and before Escape has something to close.
  await expect(menu).toBeFocused();
  await expect(pictures).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await sceneButton(page).click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  const larger = page.getByRole("button", { name: `Scene with ${name}: show larger`, exact: true });

  // One picture has nothing to step to.
  await larger.click();
  const viewer = page.getByRole("dialog", { name: `Scene with ${name}` });
  await expect(viewer.getByRole("img")).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Next picture" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);

  await send(page, "And the millpond?");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await sceneButton(page).click();
  await expect(scenePicture(page, name)).toHaveCount(2, { timeout: ART_TIMEOUT });

  // From the earlier picture, forward to the later one and back, where the way ends.
  await larger.first().click();
  await expect(viewer).toContainText("1 / 2");
  await expect(viewer.getByRole("button", { name: "Previous picture" })).toBeDisabled();
  await viewer.getByRole("button", { name: "Next picture" }).click();
  await expect(viewer).toContainText("2 / 2");
  await expect(viewer.getByRole("img")).toBeVisible();
  await expect(viewer.getByRole("status")).toHaveText(`Scene with ${name}, 2 of 2`);
  await page.keyboard.press("ArrowRight");
  await expect(viewer).toContainText("2 / 2");
  await page.keyboard.press("ArrowLeft");
  await expect(viewer).toContainText("1 / 2");
  expect(await seriousAxeViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(larger.first()).toBeFocused();

  await more.click();
  await expect(pictures).toHaveText("Pictures in this chat2");
  await pictures.click();
  await expect(viewer).toContainText("2 / 2");
  await viewer.getByRole("button", { name: "Close the pictures" }).click();
  await expect(viewer).toHaveCount(0);
  await expect(more).toBeFocused();

  await clearChat(page);
  await more.click();
  await expect(menu).toBeVisible();
  await expect(pictures).toHaveCount(0);
});
