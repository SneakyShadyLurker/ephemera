import type { Locator, Page } from "@playwright/test";
import { SCENE_METAPROMPTS, sceneMetaprompt } from "../packages/core/src/creator/prompts.ts";
import { clearChat, lastReply, send } from "./support/chat.ts";
import { ART_TIMEOUT } from "./support/creator.ts";
import { keptBase, mark } from "./support/creator-fixtures.ts";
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
import { expect, test } from "./support/test.ts";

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

/** The button's top sits at or below the portrait's foot, inside the same column. */
async function expectUnder(button: Locator, portrait: Locator) {
  await expect
    .poll(async () => {
      const [art, under] = await Promise.all([portrait.boundingBox(), button.boundingBox()]);
      return {
        portrait: art,
        button: under,
        below: art !== null && under !== null && under.y >= art.y + art.height,
        aligned: art !== null && under !== null && Math.abs(under.x - art.x) <= 1,
      };
    })
    .toMatchObject({ below: true, aligned: true });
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

  // Under the portrait that floats at the head of the latest reply.
  const button = lastReply(page).locator("[data-presence]").getByRole("button", {
    name: "Picture this scene",
    exact: true,
  });
  await expect(button).toBeEnabled();
  await expectUnder(button, chatPortrait(page, name));

  const scene = await recordScene(page);
  await button.click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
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
  // The picture stays with the message it followed.
  await expect(scenePicture(page, name)).toHaveCount(1);

  await clearChat(page);
  await expect(sceneItems(page)).toHaveCount(0);
  await expect(page.locator("canvas")).toHaveCount(0);
});

test("on a phone the button sits under the band's portrait and paints there too", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await comfy({ mode: "plain" });
  const name = await sceneChat(page, request, `On the stairs ${mark(keptBase(), "steer")}`);
  // The phone band opens the latest reply, with scene painting below its portrait.
  await expect(lastReply(page).locator("[data-presence]")).toHaveCount(1);
  const band = page.locator("[data-presence]");
  await expect(band).toHaveCount(1);
  await expectUnder(sceneButton(band), chatPortrait(page, name));
  await sceneButton(band).click();
  await expect(scenePicture(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  await expect(sceneItems(page)).toHaveCount(1);
});

const photoOffer = (page: Page) =>
  page.getByRole("button", { name: "Develop this selfie", exact: true });

test("a turn about a selfie offers to develop it, and the picture takes the offer's place", async ({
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
  await expect(page.getByRole("img", { name: `Photo of ${name}`, exact: true })).toBeVisible({
    timeout: ART_TIMEOUT,
  });
  await expect(photoOffer(page)).toHaveCount(0);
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
  await expect(photoOffer(page)).toHaveCount(0);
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
  const plate = sceneItems(page).getByRole("group", { name: "Picture", exact: true });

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
