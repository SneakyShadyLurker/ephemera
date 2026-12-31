import type { Locator } from "@playwright/test";
import { uniqueName } from "./support/cards.ts";
import {
  chatMenuButton,
  focusInChatMenu,
  lastReply,
  openChat,
  replyActions,
  replyCounter,
  send,
  turns,
} from "./support/chat.ts";
import { closeSession, createCharacterViaApi, openSession, tabTo } from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

test("a new user chooses a model in the empty story, then writes or finds a character", async ({
  page,
}) => {
  await page.goto("/");
  const story = page.getByRole("log", { name: "Story" });
  await expect(story.getByText("Choose a model to begin")).toBeVisible();
  await story.getByRole("combobox", { name: "Chat model", exact: true }).click();
  await page.getByRole("option", { name: "mock-fast", exact: true }).click();
  await expect(story.getByText("Choose a model to begin")).toHaveCount(0);
  await expect(page.getByLabel("Message", { exact: true })).toBeFocused();
  await story.getByRole("link", { name: "Create a character" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Characters" })).toBeVisible();
  await page.goBack();
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
});

test("the chat works by keyboard alone: dialogs hold the focus and give it back", async ({
  page,
}) => {
  await openChat(page, "mock-slow");
  const message = page.getByLabel("Message", { exact: true });
  const holdsFocus = (dialog: Locator) =>
    expect.poll(() => dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(message).toBeFocused();

  const toggle = page.getByRole("button", { name: "Session", exact: true });
  await tabTo(page, toggle, { backward: true });
  await expect(toggle).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  const session = page.getByRole("dialog", { name: "Session" });
  await holdsFocus(session);
  // Backward from its first control, round to its last.
  for (let step = 0; step < 3; step++) await page.keyboard.press("Shift+Tab");
  await holdsFocus(session);
  await page.keyboard.press("Escape");
  await expect(session).toHaveCount(0);
  await expect(toggle).toBeFocused();

  await tabTo(page, message);
  await page.keyboard.type(canary("in"));
  await page.keyboard.press("Enter");
  await expect(lastReply(page)).toContainText("Reply:");
  await page.keyboard.press("Escape");
  await expect(lastReply(page)).toHaveAttribute("data-status", "stopped");

  await tabTo(page, chatMenuButton(page), { backward: true });
  await page.keyboard.press("Enter");
  await focusInChatMenu(page);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("alertdialog", { name: "Clear this chat?" });
  // The safe answer first.
  await expect(dialog.getByRole("button", { name: "Keep chatting" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(turns(page)).toHaveCount(0);
  await expect(message).toBeFocused();
});

test("under reduced motion nothing travels", async ({ page }) => {
  // Records every property that moves or resizes something in a running animation.
  await page.addInitScript(() => {
    const travel =
      /^(transform|translate|scale|rotate|width|height|blockSize|inlineSize|top|left|right|bottom|margin.*)$/;
    const moved = new Set<string>();
    Object.assign(window, { moved: () => [...moved] });
    const sample = () => {
      for (const { effect, playState, timeline } of document.getAnimations()) {
        if (playState !== "running" || timeline !== document.timeline) continue;
        if (!(effect instanceof KeyframeEffect)) continue;
        if (effect.getComputedTiming().activeDuration === 0) continue;
        const frames = effect.getKeyframes();
        for (const property of new Set(frames.flatMap((frame) => Object.keys(frame)))) {
          // A distance of 0px and `none` are the same place.
          const places = frames.map((frame) =>
            String(frame[property])
              .replaceAll(/(?<![\d.])0px|none/g, "")
              .trim(),
          );
          if (travel.test(property) && new Set(places).size > 1)
            moved.add(`${property} ${effect.pseudoElement ?? effect.target?.className}`);
        }
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const moved = () => page.evaluate(() => (window as unknown as { moved: () => string[] }).moved());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await replyActions(page).getByRole("button", { name: "New reply" }).click();
  await expect(replyCounter(page)).toContainText("2 / 2");
  await chatMenuButton(page).click();
  await focusInChatMenu(page);
  await page.keyboard.press("Escape");
  await openSession(page);
  await closeSession(page);
  const navigation = page.getByRole("navigation", { name: "Main" });
  await navigation.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: /^Your palettes/ }).click();
  await expect(page.getByRole("button", { name: "New palette" })).toBeVisible();
  expect(await moved()).toEqual([]);

  // The same sheet travels otherwise, so the record above was not blind.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await navigation.getByRole("link", { name: "Chat" }).click();
  await openSession(page);
  await expect.poll(moved).not.toEqual([]);
});

test("what is leaving takes no second press and is gone afterwards", async ({ page, request }) => {
  const id = await createCharacterViaApi(request, uniqueName("Leaving"));

  await test.step("a confirmation", async () => {
    let deletions = 0;
    await page.route(`**/api/characters/${id}`, (route) => {
      if (route.request().method() === "DELETE") deletions++;
      return route.continue();
    });
    await page.goto(`/characters/${id}`);
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    const confirm = page.locator('[role="alertdialog"]');
    const remove = confirm.getByRole("button", { name: "Delete", exact: true });
    await expect.poll(() => confirm.evaluate((node) => node.getAnimations().length)).toBe(0);
    const box = await remove.boundingBox();
    if (!box) throw new Error("the confirmation is not laid out");
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await expect(confirm).toHaveCount(0);
    await expect(page).toHaveURL(/\/characters$/);
    expect(deletions).toBe(1);
  });

  await test.step("a docked panel, turned round halfway", async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openChat(page, "mock-fast");
    const toggle = page.getByRole("button", { name: "Session", exact: true });
    const panel = page.locator("aside[aria-labelledby=session-title]");
    for (let press = 0; press < 3; press++) await toggle.click();
    await expect(panel).toHaveCount(1);
    await panel.getByRole("button", { name: "Close Session" }).click();
    await expect(panel).toHaveCount(0);
    await expect(toggle).toBeFocused();
  });
});

test("a sheet keeps what is typed while its first save opens its address, and takes nothing once it is on its way out", async ({
  page,
}) => {
  /** Holds the next read of a character other than `known` until the returned function is called. */
  const holdRead = async (known?: string) => {
    const gate = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    await page.route("**/api/characters/*", async (route) => {
      const read = route.request().method() === "GET";
      if (read && !(known !== undefined && route.request().url().endsWith(known))) {
        asked.resolve();
        await gate.promise;
      }
      await route.continue();
    });
    return { asked: asked.promise, release: gate.resolve };
  };
  const name = page.getByRole("textbox", { name: "Name", exact: true });

  await page.goto("/characters/new");
  const first = await holdRead();
  await name.fill("First save");
  await first.asked;
  await expect(name).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type(" keeps typing");
  first.release();
  await expect(page).toHaveURL(/\/characters\/[0-9a-f-]{36}$/);
  await expect(name).toBeFocused();
  await expect(page.locator("header").getByText("Saved", { exact: true })).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
  await page.reload();
  await expect(name).toHaveValue("First save keeps typing");

  const next = await holdRead(new URL(page.url()).pathname);
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await next.asked;
  await expect.poll(() => name.evaluate((node) => node.closest("[inert]") !== null)).toBe(true);
  await page.locator("header").getByRole("link", { name: "Characters", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Characters/ })).toBeVisible();
  next.release();
});
