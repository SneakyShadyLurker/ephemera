import type { Locator, Page } from "@playwright/test";
import { defaultSamplerPreset } from "../packages/core/src/preset/sampler.ts";
import { uniqueName } from "./support/cards.ts";
import {
  chatMenuButton,
  focusInChatMenu,
  headerAction,
  lastReply,
  openChat,
  replyActions,
  replyCounter,
  send,
  turns,
} from "./support/chat.ts";
import { portraitPng } from "./support/creator-fixtures.ts";
import {
  closeSession,
  createCharacterViaApi,
  createLorebookViaApi,
  createPersonaViaApi,
  createPresetViaApi,
  expectNoOverflow,
  loreEntry,
  openSession,
  patchSettings,
  seriousAxeViolations,
  setLorebookViaApi,
  setPortraitViaApi,
  tabTo,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

/**
 * The screen on show fits its window and passes axe. The shell clips what
 * overflows, so every control is measured against the window too, but for
 * those in a row that scrolls sideways by design.
 */
async function expectSound(page: Page) {
  await expectNoOverflow(page);
  const cut = await page.evaluate(() => {
    const scrollsSideways = (node: Element | null): boolean =>
      node !== null &&
      ((/auto|scroll/.test(getComputedStyle(node).overflowX) &&
        node.scrollWidth > node.clientWidth &&
        node.scrollHeight <= node.clientHeight) ||
        scrollsSideways(node.parentElement));
    return [...document.querySelectorAll("button, a[href], input, textarea, [role=combobox]")]
      .filter((node) => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .filter((node) => {
        const { width, left, right } = node.getBoundingClientRect();
        return width > 1 && (left < -0.5 || right > innerWidth + 0.5) && !scrollsSideways(node);
      })
      .map((node) => node.outerHTML.slice(0, 160));
  });
  expect(cut).toEqual([]);
  expect(await seriousAxeViolations(page)).toEqual([]);
}

for (const { device, width, height, scheme } of [
  { device: "phone", width: 360, height: 780, scheme: "dark" },
  { device: "desktop", width: 1440, height: 900, scheme: "light" },
] as const) {
  const phone = device === "phone";
  test.describe(`on a ${device}`, () => {
    test.use({ viewport: { width, height }, hasTouch: phone, colorScheme: scheme });

    test("every main screen fits and has no serious accessibility issue", async ({
      page,
      request,
    }) => {
      test.setTimeout(120_000);
      const long = "of the Long Harbour Light ".repeat(3).trim();
      const name = uniqueName(`Wren ${long}`);
      const characterId = await createCharacterViaApi(request, name, {
        description: "A lighthouse keeper.",
        firstMessage: "The lamp turns overhead.",
        alternateGreetings: ["The tide is out."],
        tags: ["drama", "slice of life", "coastal"],
      });
      const book = {
        entries: [
          loreEntry({ comment: `The lantern ${long}`, keys: ["lantern", "lamp"], content: "Lit." }),
        ],
      };
      await setLorebookViaApi(request, characterId, book);
      await setPortraitViaApi(request, characterId, portraitPng("Wren"));
      const personaId = await createPersonaViaApi(request, `Ines ${long}`, "A sailor.");
      const lorebookId = await createLorebookViaApi(request, `Harbour ${long}`, book);
      const samplerPresetId = await createPresetViaApi(
        request,
        "sampler",
        defaultSamplerPreset(`Steady ${long}`),
      );
      await patchSettings(request, { characterId, personaId, samplerPresetId });

      await test.step("the chat, its panels and its portrait", async () => {
        await openChat(page, "mock-hostile");
        await send(page, `${canary("in")} the lantern ${"o".repeat(240)}`);
        await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
        await replyActions(page).getByRole("button", { name: "New reply" }).click();
        await expect(replyCounter(page)).toContainText("2 / 2");
        await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
        await expectSound(page);

        // The portrait stands once, at the latest reply, and opens at full size.
        await expect(page.locator("[data-presence]")).toHaveCount(1);
        const portrait = lastReply(page).getByRole("button", {
          name: `Portrait of ${name}: show larger`,
        });
        await portrait.click();
        const viewer = page.getByRole("dialog", { name: `Portrait of ${name}` });
        await expect(viewer.locator('img[src*="size=full"]')).toHaveJSProperty("complete", true);
        await expectSound(page);
        await page.keyboard.press("Escape");
        await expect(viewer).toHaveCount(0);
        await expect(portrait).toBeFocused();

        await headerAction(page, "Prompt");
        const prompt = page.getByRole("dialog", { name: "Prompt", exact: true });
        await expect(prompt.getByRole("region", { name: "Lorebook" })).toContainText("lantern");
        await expectSound(page);
        await page.keyboard.press("Escape");
        await expect(prompt).toHaveCount(0);

        await openSession(page);
        await expect(
          page
            .getByRole(phone ? "dialog" : "complementary", { name: "Session" })
            .getByRole("combobox", { name: "Model", exact: true }),
        ).toBeVisible();
        await expectSound(page);
        await closeSession(page);
      });

      if (phone)
        await test.step("the navigation", async () => {
          await page.getByRole("button", { name: "Open navigation" }).click();
          const sheet = page.getByRole("dialog", { name: "Ephemera" });
          await expect(sheet.getByRole("link", { name: "Settings" })).toBeVisible();
          await expectSound(page);
          await sheet.getByRole("link", { name: "Characters" }).click();
          await expect(sheet).toHaveCount(0);
          await expect(page.getByRole("heading", { level: 1, name: /^Characters/ })).toBeVisible();
        });

      const title = (name: string) =>
        page.getByRole("heading", { level: 1, name: new RegExp(`^${name}`) });
      const nameField = page.getByRole("textbox", { name: "Name", exact: true });
      const screens: [path: string, ready: Locator][] = [
        ["/characters", page.getByRole("list", { name: "Characters" })],
        ["/characters/create", page.getByRole("textbox", { name: "Who do you want to meet?" })],
        [`/characters/${characterId}`, nameField],
        [
          `/characters/${characterId}/lorebook?entry=0`,
          page.getByRole("textbox", { name: "Title", exact: true }),
        ],
        [`/characters/${characterId}/memory`, title("Memory")],
        ["/personas", title("Personas")],
        [`/personas/${personaId}`, nameField],
        ["/lorebooks", title("Lorebooks")],
        [`/lorebooks/${lorebookId}`, page.getByRole("button", { name: /^Edit The lantern/ })],
        ["/presets", title("Presets")],
        [`/presets/sampler/${samplerPresetId}`, nameField],
        ["/settings?section=appearance", page.getByRole("tabpanel")],
        ["/settings?section=setup", page.getByRole("tabpanel")],
        ["/nowhere", title("Not found")],
      ];
      for (const [path, ready] of screens)
        await test.step(path, async () => {
          await page.goto(path);
          await expect(ready).toBeVisible();
          await expectSound(page);
        });
      await page.getByRole("link", { name: "Back to the story" }).click();
      await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
    });
  });
}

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
