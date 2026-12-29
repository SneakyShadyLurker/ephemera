import { deflateSync } from "node:zlib";
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { pngChunk } from "../apps/server/test/image-fixtures.ts";
import { TINT_CAP } from "../apps/web/src/portraits/tint-cap.ts";
import {
  CONTRAST_FLOORS,
  PALETTE_ROLES,
  paletteProperty,
  WASH_OPACITY,
} from "../packages/core/src/palettes.ts";
import { defaultSamplerPreset } from "../packages/core/src/preset/sampler.ts";
import { importCards, pngCard, uniqueName, v3 } from "./support/cards.ts";
import {
  browserStorage,
  characterRow,
  chatMenuButton,
  chooseCharacter,
  chooseModel,
  clearChat,
  focusInChatMenu,
  headerAction,
  lastReply,
  messages,
  moreAction,
  openChat,
  replyActions,
  replyCounter,
  send,
  turns,
} from "./support/chat.ts";
import { releaseGate } from "./support/collection-rework.ts";
import { createCard, KEEP_WITHOUT_PORTRAIT } from "./support/creator.ts";
import { cardName, keptBase, ownerDescription, portraitPng } from "./support/creator-fixtures.ts";
import {
  closeSession,
  createCharacterViaApi,
  createLorebookViaApi,
  createPersonaViaApi,
  createPresetViaApi,
  expectNoOverflow,
  FORM_FACTORS,
  linkLorebookViaApi,
  loreEntry,
  openSession,
  patchSettings,
  seriousAxeViolations,
  setLorebookViaApi,
  setPortraitViaApi,
  tabTo,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { illustrationFile } from "./support/illustration.ts";
import { expect, test, unsafe } from "./support/test.ts";
import { MOCK_SLOW_REPEATS } from "./support/upstream.ts";
import { letPass } from "./support/waits.ts";

/** Ordinary resting settlement, without revealing a target or writing scroll state. */
async function settleReading(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
    const started = performance.now();
    let changed = started;
    let previous = "";
    await new Promise<void>((resolve) => {
      const sample = () => {
        const node = document.querySelector('[role="log"] > div');
        const state = node ? `${node.scrollTop}|${node.scrollHeight}|${node.clientHeight}` : "";
        const moving = document
          .getAnimations()
          .some(
            (animation) =>
              animation.playState === "running" &&
              animation.effect?.getComputedTiming().iterations !== Infinity &&
              animation.timeline === document.timeline,
          );
        if (state !== previous || moving) changed = performance.now();
        previous = state;
        if (performance.now() - changed >= 120 || performance.now() - started > 6000) resolve();
        else requestAnimationFrame(sample);
      };
      sample();
    });
  });
}

test.describe("public phone send arrival", () => {
  test.use({ hasTouch: true });
  for (const { width, reducedMotion, submission } of [
    { width: 360, reducedMotion: "no-preference" as const, submission: "tap" as const },
  ]) {
    test(`T1 resting tail ${width}/${reducedMotion}/${submission}`, async ({ page, request }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 780 });
      await page.emulateMedia({ reducedMotion });
      const name = "Maren Holt";
      const id = await createCharacterViaApi(request, name, {
        description:
          "Maren Holt is a 38-year-old archivist who keeps the harbour records in a slate town on the northern coast. She is patient, dry-humoured and exact, and she has worked the reading room for twelve years. Her younger colleague, Elin Varga, runs the map room next door.",
        firstMessage:
          '*The reading room smells of salt and old paper. Maren looks up from the ledger and sets her pencil down.*\n\n"You\'re late for the tide tables," she says, not unkindly. "Sit. The lamp is warm and the kettle is nearly there."',
        tags: ["drama", "slice of life", "coastal"],
      });
      await setPortraitViaApi(request, id, portraitPng("Maren"));
      await patchSettings(request, {
        characterId: null,
        model: "mock-fast",
        castModel: "mock-cast",
      });
      await page.goto("/characters");
      await page.getByRole("button", { name: `Chat with ${name}`, exact: true }).tap();
      await expect(messages(page)).toHaveCount(1);
      await settleReading(page);
      const view = scroller(page);
      const field = page.getByLabel("Message", { exact: true });
      await field.tap();
      await field.fill(
        '*I hang my wet coat by the door.* "Sorry. The ferry was slow. What are we looking for tonight?"',
      );
      if (submission === "tap") {
        const target = page.getByRole("button", { name: "Send", exact: true });
        await target.tap();
      } else await field.press("Enter");
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      await expect(messages(page)).toHaveCount(3);
      await settleReading(page);
      const gap = await view.evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
      );
      expect(gap).toBeLessThanOrEqual(0.5);
      await expect(page.getByRole("button", { name: "Latest", exact: true })).toBeHidden();
      await expect(field).toBeFocused();
    });
  }
});

test("bounded script alignment across display widths", async ({ page, request }) => {
  const id = await createCharacterViaApi(request, uniqueName("Bounded"), {
    firstMessage: "The lamp lights the quay.",
  });
  await setPortraitViaApi(request, id, portraitPng("Bounded"));
  await patchSettings(request, { characterId: id, model: "mock-fast", theme: "light" });
  await page.goto("/");
  await send(page, "Keep both voices together.");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const toggle = page.getByRole("button", { name: "Session", exact: true });
  for (const size of [
    { width: 390, height: 844 },
    { width: 820, height: 1180 },
    { width: 1440, height: 900 },
    { width: 2560, height: 1440 },
    { width: 3840, height: 2160 },
  ]) {
    await page.setViewportSize(size);
    for (const docked of size.width >= 1440 ? [false, true] : [false]) {
      if (((await toggle.getAttribute("aria-pressed")) === "true") !== docked) await toggle.click();
      if (docked) await expect(page.locator("[data-session-dock]")).toBeVisible();
      else await expect(page.locator("[data-session-dock]")).toHaveCount(0);
      await settleReading(page);
      const frames = await page.evaluate(() => {
        const root = document.documentElement;
        const rem = Number.parseFloat(getComputedStyle(root).fontSize);
        const token = (name: string) =>
          Number.parseFloat(getComputedStyle(root).getPropertyValue(name)) * rem;
        const cap = [
          "--container-portrait",
          "--gap-presence",
          "--container-story",
          "--inset-story-start",
          "--inset-story-end",
        ].reduce((sum, name) => sum + token(name), 0);
        const frameNodes = [
          ...document.querySelectorAll<HTMLElement>('[class*="max-w-(--container-script)"]'),
        ];
        return {
          cap,
          frames: frameNodes.map((node) => {
            const rect = node.getBoundingClientRect();
            const parent = node.parentElement?.getBoundingClientRect();
            return {
              left: rect.left,
              right: rect.right,
              width: rect.width,
              parentLeft: parent?.left ?? 0,
              parentRight: parent?.right ?? 0,
              prose: [...node.querySelectorAll(".prose-turn")].map(
                (prose) => prose.getBoundingClientRect().width,
              ),
            };
          }),
          measure: token("--container-story"),
        };
      });
      expect(frames.frames.length).toBeGreaterThanOrEqual(3);
      const reference = frames.frames[0];
      for (const frame of frames.frames) {
        expect(frame.width).toBeLessThanOrEqual(frames.cap + 1);
        expect(frame.left).toBeCloseTo(reference?.left ?? NaN, 0);
        expect(frame.right).toBeCloseTo(reference?.right ?? NaN, 0);
        expect(frame.left - frame.parentLeft).toBeCloseTo(frame.parentRight - frame.right, 0);
        for (const prose of frame.prose) expect(prose).toBeLessThanOrEqual(frames.measure + 1);
      }
      if (size.width >= 2560) expect(reference?.width).toBeCloseTo(frames.cap, 0);
      await expectNoOverflow(page);
    }
  }
});

for (const hasTouch of [true]) {
  test.describe(`two-line tile captions touch=${hasTouch}`, () => {
    test.use({ hasTouch });
    for (const width of [360]) {
      test(`gallery captions reserve equal rows ${width}`, async ({ page, request }) => {
        await page.setViewportSize({ width, height: 844 });
        const names = [
          "A long northern harbour character name",
          "A long northern harbour character twin",
        ];
        for (const [at, name] of names.entries())
          await createCharacterViaApi(request, name, {
            tags: at === 0 ? ["drama", "slice of life", "comedy"] : [],
          });
        await page.goto("/characters");
        const rows = [];
        for (const name of names) {
          const chat = page.getByRole("button", { name: `Chat with ${name}`, exact: true });
          const edit = page.getByRole("link", { name: `Edit ${name}`, exact: true });
          await expect(chat).toHaveAccessibleDescription(
            name === names[0] ? "drama, slice of life, comedy" : "",
          );
          const geometry = await chat.evaluate((node) => {
            const caption = document.getElementById(node.getAttribute("aria-describedby") ?? "");
            const row = caption?.parentElement;
            const style = caption && getComputedStyle(caption);
            return {
              chat: node.getBoundingClientRect().toJSON(),
              row: row?.getBoundingClientRect().toJSON(),
              caption: caption?.getBoundingClientRect().toJSON(),
              line: Number.parseFloat(style?.lineHeight ?? "0"),
              clamp: style?.webkitLineClamp,
            };
          });
          expect(geometry.clamp).toBe("2");
          expect(geometry.row?.height).toBeGreaterThanOrEqual(2 * geometry.line);
          const editBox = await edit.boundingBox();
          expect(editBox?.width).toBe(hasTouch ? 44 : 32);
          expect(editBox?.height).toBe(hasTouch ? 44 : 32);
          expect(editBox?.y).toBeGreaterThanOrEqual(geometry.chat.bottom);
          expect(geometry.caption?.right ?? Infinity).toBeLessThanOrEqual(editBox?.x ?? 0);
          rows.push(geometry.row?.height);
        }
        expect(rows[0]).toBe(rows[1]);
        const persona = "A long northern harbour persona name";
        await createPersonaViaApi(request, persona);
        await page.goto("/personas");
        const link = page.getByRole("link", { name: persona, exact: true });
        await expect(link).toBeVisible();
        await expect(link).not.toHaveAttribute("aria-describedby");
        const action = link.locator("xpath=..").getByRole("button", { name: "Make default" });
        const nameBox = await link.locator("span").last().boundingBox();
        expect((await action.boundingBox())?.y).toBeCloseTo(
          (nameBox?.y ?? NaN) + (nameBox?.height ?? NaN),
          0,
        );
        await expectNoOverflow(page);
      });
    }
  });
}

test("reply actions keep their origin and keyboard owner across alternate counts", async ({
  page,
}) => {
  // A hundred replies measured at every width take most of the default budget on an idle machine.
  test.setTimeout(90_000);
  await openChat(page, "mock-fast");
  await send(page, canary("stable-actions"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const widths = [360, 390, 820, 1440, 2560];
  const origins = new Map<number, number[]>();
  const geometry = async (width: number, count: number) => {
    await page.setViewportSize({ width, height: 1000 });
    await settleReading(page);
    const row = replyActions(page).locator(":scope > div");
    const measured = await row.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return {
        row: bounds.toJSON(),
        buttons: [...element.querySelectorAll("button")].map((button) => ({
          name: button.getAttribute("aria-label") ?? button.textContent?.trim(),
          ...button.getBoundingClientRect().toJSON(),
        })),
      };
    });
    expect(measured.row.height).toBe(44);
    for (const button of measured.buttons) {
      expect(button.width).toBeGreaterThanOrEqual(44);
      expect(button.height).toBe(44);
      expect(button.y).toBe(measured.buttons[0]?.y);
      expect(button.right).toBeLessThanOrEqual(measured.row.right + 0.5);
    }
    const leading = measured.buttons.slice(0, 3).map((button) => button.x);
    if (count === 1 && !origins.has(width)) origins.set(width, leading);
    else expect(leading).toEqual(origins.get(width));
    return measured;
  };
  const checkGeometry = async (count: number) => {
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion });
      for (const width of widths) await geometry(width, count);
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });
  };
  const previous = replyActions(page).getByRole("button", { name: "Previous reply" });
  const next = replyActions(page).getByRole("button", { name: "Next reply" });
  const checkCounterWidth = async (count: number) => {
    const counter = replyCounter(page).locator(":scope > span");
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion });
      const before = (await counter.boundingBox())?.width;
      await previous.click();
      await expect(replyCounter(page)).toContainText(`${count - 1} / ${count}`);
      expect((await counter.boundingBox())?.width).toBe(before);
      await next.click();
      await expect(replyCounter(page)).toContainText(`${count} / ${count}`);
      expect((await counter.boundingBox())?.width).toBe(before);
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });
  };
  await checkGeometry(1);
  const newReply = () => replyActions(page).getByRole("button", { name: "New reply", exact: true });
  await newReply().focus();
  await page.keyboard.press("Enter");
  await expect(replyCounter(page)).toContainText("2 / 2");
  await expect(newReply()).toBeFocused();
  await checkGeometry(2);
  await previous.focus();
  await page.keyboard.press("Enter");
  await expect(replyCounter(page)).toContainText("1 / 2");
  await expect(previous).toBeFocused();
  await expect(previous).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Tab");
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(replyCounter(page)).toContainText("2 / 2");
  await expect(next).toBeFocused();
  await expect(next).toHaveAttribute("aria-disabled", "true");
  // Reach the three-digit branch (`count >= 100` in TurnActions.tsx) quickly with an instant
  // local SSE stub, then unroute before exercising real streaming below.
  const fastReply = [
    { type: "start" },
    { type: "text-start", id: "r" },
    { type: "text-delta", id: "r", delta: "Reply." },
    { type: "text-end", id: "r" },
    { type: "finish", finishReason: "stop" },
  ]
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("");
  await page.route("**/api/chat", (route) =>
    route.fulfill({ contentType: "text/event-stream", body: fastReply }),
  );
  try {
    for (let count = 3; count <= 100; count++) {
      await newReply().click();
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      await expect(replyCounter(page)).toContainText(`${count} / ${count}`);
      if (count === 10) {
        await checkGeometry(10);
        await checkCounterWidth(10);
      }
    }
  } finally {
    await page.unroute("**/api/chat");
  }
  await checkGeometry(100);
  await checkCounterWidth(100);
  await chooseModel(page, "mock-slow");
  await newReply().focus();
  await page.keyboard.press("Enter");
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.focus();
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  await expect(message).toBeFocused();
  await newReply().click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  await expect(newReply()).not.toBeFocused();
});

/**
 * The page clips what overflows, so the composer is measured against the
 * viewport, and the last reply's actions keep each divider between two groups
 * on one line, never leading a line of its own.
 */
async function expectComposerAndActionsFit(page: Page, width: number) {
  const composer = await page.getByLabel("Message", { exact: true }).locator("..").boundingBox();
  expect(composer?.x).toBeGreaterThanOrEqual(0);
  expect((composer?.x ?? 0) + (composer?.width ?? Infinity)).toBeLessThanOrEqual(width);
  const strays = await page.locator("[data-reply-actions]").evaluate((bar) => {
    const buttons = [...bar.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
    return [...bar.querySelectorAll<HTMLElement>('[aria-hidden="true"]')]
      .map((el) => el.getBoundingClientRect())
      .filter((d) => d.width > 0 && d.width <= 1)
      .filter(
        (d) => !buttons.some((b) => b.right <= d.left && b.bottom > d.top && b.top < d.bottom),
      ).length;
  });
  expect(strays).toBe(0);
  const layout = await page.locator("[data-reply-actions]").evaluate((bar) => {
    const bounds = bar.getBoundingClientRect();
    const buttons = [...bar.querySelectorAll("button")].map((button) => {
      const rect = button.getBoundingClientRect();
      return {
        label: button.getAttribute("aria-label") ?? button.textContent,
        x: rect.x,
        right: rect.right,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      };
    });
    return { left: bounds.left, right: bounds.right, buttons };
  });
  for (const button of layout.buttons) {
    expect(button.x, `${button.label} left edge`).toBeGreaterThanOrEqual(layout.left);
    expect(button.right, `${button.label} right edge`).toBeLessThanOrEqual(layout.right);
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(button.width).toBeGreaterThanOrEqual(44);
    expect(button.y).toBe(layout.buttons[0]?.y);
  }
}

test("the reply pager and actions fit one row at 320px and 360px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await replyActions(page).getByRole("button", { name: "New reply" }).click();
  await expect(replyCounter(page)).toContainText("2 / 2");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expectComposerAndActionsFit(page, 320);
  const continueButton = replyActions(page).getByRole("button", {
    name: "Continue",
    exact: true,
  });
  const nextIcon = await replyActions(page)
    .getByRole("button", { name: "Next reply", exact: true })
    .locator("svg")
    .innerHTML();
  expect(await continueButton.locator("svg").innerHTML()).not.toBe(nextIcon);
  await chooseModel(page, "mock-slow");
  await replyActions(page).getByRole("button", { name: "Continue", exact: true }).click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  const reserved = await lastReply(page)
    .locator("[data-reply-actions-reserved]")
    .evaluate((row) => {
      const rect = row.getBoundingClientRect();
      return {
        status: row.closest("[data-message]")?.getAttribute("data-status"),
        left: rect.left,
        right: rect.right,
        height: rect.height,
        buttons: row.querySelectorAll("button").length,
      };
    });
  expect(reserved.status).toBe("streaming");
  expect(reserved.height).toBeGreaterThanOrEqual(44);
  expect(reserved.left).toBeGreaterThanOrEqual(0);
  expect(reserved.right).toBeLessThanOrEqual(320);
  expect(reserved.buttons).toBe(0);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  await expectComposerAndActionsFit(page, 320);
  await page.setViewportSize({ width: 360, height: 800 });
  await expectComposerAndActionsFit(page, 360);
});

for (const { name, width, height } of [FORM_FACTORS[0], FORM_FACTORS[2]]) {
  test(`the ${name} layout fits, and navigation and Session are reachable`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openChat(page, "mock-fast");
    await send(page, canary("in"));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expectComposerAndActionsFit(page, width);

    if (name === "phone") {
      await page.getByRole("button", { name: "Open navigation" }).click();
      const sheet = page.getByRole("dialog", { name: "Ephemera" });
      // Headed like every sheet: its title, then the close control.
      await sheet.getByRole("button", { name: "Close navigation" }).click();
      await expect(sheet).toHaveCount(0);
      await page.getByRole("button", { name: "Open navigation" }).click();
      await sheet.getByRole("link", { name: "Characters" }).click();
      await expect(sheet).toHaveCount(0);
    } else {
      await page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: "Characters" })
        .click();
    }
    await expect(page.getByRole("heading", { level: 1, name: "Characters" })).toBeVisible();
    await page.goBack();
    // Returning to the chat keeps it: the chat lives in memory, not in the route.
    await expect(messages(page)).toHaveCount(2);

    const toggle = page.getByRole("button", { name: "Session", exact: true });
    // The docked panel stays open after choosing the model; sheets close.
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    const session =
      name === "desktop"
        ? page.getByRole("complementary", { name: "Session" })
        : page.getByRole("dialog", { name: "Session" });
    await expect(session.getByRole("combobox", { name: "Model", exact: true })).toHaveText(
      "mock-fast",
    );
    if (name === "desktop") {
      // Closed, the docked panel leaves rather than vanishing: it stays a moment, inert and
      // marked leaving while it slides back and fades, then goes.
      const aside = page.locator("aside[aria-labelledby=session-title]");
      const leaving = aside.evaluate(
        (node) =>
          new Promise<boolean>((resolve) => {
            new MutationObserver(() => {
              if (node.hasAttribute("data-leaving"))
                resolve(node instanceof HTMLElement && node.inert);
            }).observe(node, { attributes: true });
          }),
      );
      await session.getByRole("button", { name: "Close Session" }).click();
      expect(await leaving).toBe(true);
      await expect(aside).toHaveCount(0);
      await expect(toggle).toBeFocused();
    }
  });
}

test("focus in the Session sheet stays in Session when it docks on a wider window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openChat(page, "mock-fast");
  await page.getByRole("button", { name: "Session", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Session" });
  const model = sheet.getByRole("combobox", { name: "Model", exact: true });
  await model.focus();
  await expect(model).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 900 });
  const dock = page.getByRole("complementary", { name: "Session" });
  await expect(dock).toBeVisible();
  const focusInDock = () =>
    page.evaluate(() => (document.activeElement?.closest("[data-session-dock]") ?? null) !== null);
  await expect.poll(focusInDock).toBe(true);
  // Still there once the sheet's own focus return has had its turn.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  expect(await focusInDock()).toBe(true);
});

test.describe("on a touch phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("reduced-motion sheets declare only fades while opening and closing", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openChat(page, "mock-fast");
    await openSession(page);
    const sheet = page.getByRole("dialog", { name: "Session", exact: true });
    const opening = await sheet.evaluate((node) => getComputedStyle(node).transitionProperty);
    const closing = sheet.evaluate(
      (node) =>
        new Promise<string[]>((resolve) => {
          const properties: string[] = [];
          const sample = () => {
            if (!node.isConnected) return resolve(properties);
            properties.push(getComputedStyle(node).transitionProperty);
            requestAnimationFrame(sample);
          };
          sample();
        }),
    );
    await sheet.getByRole("button", { name: "Close Session" }).click();
    expect({ opening, closing: [...new Set(await closing)] }).toEqual({
      opening: "opacity",
      closing: ["opacity"],
    });
  });

  test("the composer and reply actions fit with touch-sized controls", async ({ page }) => {
    await openChat(page, "mock-fast");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    await send(page, canary("in"));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
    await expectComposerAndActionsFit(page, 390);
    await page.setViewportSize({ width: 480, height: 844 });
    await expectComposerAndActionsFit(page, 480);
    for (const name of ["New reply", "Continue"]) {
      const padding = await replyActions(page)
        .getByRole("button", { name, exact: true })
        .evaluate((button) => {
          const style = getComputedStyle(button);
          return [Number.parseFloat(style.paddingLeft), Number.parseFloat(style.paddingRight)];
        });
      expect(
        padding.every((side) => side > 0),
        `${name} label has side padding`,
      ).toBe(true);
    }
  });

  test("the story's tail stays in view when the viewport shrinks", async ({ page }) => {
    await openChat(page, "mock-long");
    await send(page, canary("in"));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
    const thread = scroller(page);
    const gap = () =>
      thread.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
    await expect.poll(gap).toBeLessThan(4);
    const lastLine = lastReply(page).locator("[data-prose] p").last();
    const tailInView = async () => {
      const line = await lastLine.boundingBox();
      const view = await thread.boundingBox();
      return (line?.y ?? Number.NaN) + (line?.height ?? 0) - ((view?.y ?? 0) + (view?.height ?? 0));
    };
    // The on-screen keyboard takes 300px of the window, as `resizes-content` reports it.
    await page.setViewportSize({ width: 390, height: 544 });
    await expect.poll(() => thread.evaluate((node) => node.clientHeight)).toBeLessThan(500);
    await expect.poll(tailInView).toBeLessThanOrEqual(1);
    await expect.poll(gap).toBeLessThan(4);
    // Closing it keeps the bottom.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(gap).toBeLessThan(4);
    await expect.poll(tailInView).toBeLessThanOrEqual(1);
  });

  test("a story scrolled up a little keeps its place when the viewport shrinks", async ({
    page,
  }) => {
    await openChat(page, "mock-long");
    await send(page, canary("in"));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
    const thread = scroller(page);
    const gap = () =>
      thread.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
    await expect.poll(gap).toBeLessThan(4);
    // Less than the near-bottom margin, so the story still counts as at the bottom.
    await thread.evaluate((node) => {
      node.scrollTop -= 40;
    });
    const kept = await thread.evaluate((node) => node.scrollTop);
    await expect.poll(gap).toBeGreaterThan(30);
    await page.setViewportSize({ width: 390, height: 544 });
    await expect.poll(() => thread.evaluate((node) => node.clientHeight)).toBeLessThan(500);
    // A frame for any snap to land, then the owner's place is where they left it.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    expect(Math.abs((await thread.evaluate((node) => node.scrollTop)) - kept)).toBeLessThan(2);
  });

  test("back at the bottom through Latest, the story keeps its tail when the viewport shrinks", async ({
    page,
  }) => {
    await openChat(page, "mock-long");
    await send(page, canary("in"));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
    const thread = scroller(page);
    const gap = () =>
      thread.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
    await expect.poll(gap).toBeLessThan(4);
    // Well away from the bottom, then back through Latest.
    await thread.evaluate((node) => {
      node.scrollTop -= 600;
    });
    const latest = page.getByRole("button", { name: /Latest/ });
    await expect(latest).toBeVisible();
    // Pressed where it is: a pointer click would first scroll the thread to reach it.
    await latest.evaluate((button: HTMLButtonElement) => button.click());
    await expect.poll(gap).toBeLessThan(4);
    await expect(latest).toBeHidden();
    await page.setViewportSize({ width: 390, height: 544 });
    await expect.poll(() => thread.evaluate((node) => node.clientHeight)).toBeLessThan(500);
    await expect.poll(gap).toBeLessThan(4);
  });

  test("a lorebook's description and a linked book's name are 44px tall to the finger", async ({
    page,
  }) => {
    const character = uniqueName("Reach");
    const characterId = await createCharacterViaApi(page.request, character);
    const book = uniqueName("Harbour lore");
    const id = await createLorebookViaApi(page.request, book, {
      description: "Tides and bells.",
      entries: [],
    });
    await linkLorebookViaApi(page.request, id, characterId);
    // The hit box: the element's own box, and what a finger at its top and bottom edges lands on.
    const hitBox = (target: Locator) =>
      target.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const x = box.left + Math.min(box.width / 2, 8);
        const misses = [box.top + 1, box.bottom - 1].flatMap((y) => {
          const hit = document.elementFromPoint(x, y);
          return node.contains(hit) ? [] : [`${hit?.tagName} ${hit?.className}`];
        });
        return { tall: box.height >= 44, misses };
      });

    await page.goto(`/lorebooks/${id}`);
    const description = page.getByRole("button", { name: "Edit description: Tides and bells." });
    await expect(description).toBeVisible();
    await expect.poll(() => hitBox(description)).toEqual({ tall: true, misses: [] });

    await page.goto(`/characters/${characterId}`);
    const link = page
      .getByRole("list", { name: "Linked lorebooks" })
      .getByRole("link", { name: book });
    await link.scrollIntoViewIfNeeded();
    await expect.poll(() => hitBox(link)).toEqual({ tall: true, misses: [] });
  });

  test("the sheet's compact portrait groups its name and art actions, with full-width tags below", async ({
    page,
  }) => {
    const id = await createCharacterViaApi(page.request, uniqueName("Plate"));
    await setPortraitViaApi(page.request, id, solidPng([90, 110, 130]));
    await page.goto(`/characters/${id}`);
    const identity = page.locator("#s-identity");
    const portrait = identity.locator('img[src*="/portrait/image"]');
    const newArt = identity.getByRole("button", { name: "New art" });
    const more = identity.getByRole("button", { name: "Portrait actions" });
    await expect(portrait).toBeVisible();
    await expect(more).toBeVisible();
    const [frame, art, actions] = await Promise.all(
      [portrait, newArt, more].map(async (target) => {
        const box = await target.boundingBox();
        if (box === null) throw new Error("not laid out");
        return box;
      }),
    );
    if (frame === undefined || art === undefined || actions === undefined)
      throw new Error("no box");
    // A compact portrait row, so the name, the tags and Description start sooner.
    expect(frame.width).toBeCloseTo(88, 0);
    const middle = (box: { y: number; height: number }) => box.y + box.height / 2;
    expect(Math.abs(middle(art) - middle(actions))).toBeLessThanOrEqual(2);
    expect(actions.height).toBeGreaterThanOrEqual(44);
    // Both beside the portrait, level with its foot.
    expect(art.x).toBeGreaterThan(frame.x + frame.width);
    expect(art.y + art.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
    expect(art.y + art.height).toBeGreaterThan(frame.y + frame.height - 12);
    // The name shares the portrait's row, above the art actions.
    const name = await identity.getByRole("textbox", { name: "Name", exact: true }).boundingBox();
    expect(name?.x ?? 0).toBeGreaterThan(frame.x + frame.width);
    expect(name?.y ?? 999).toBeLessThan(art.y);
    expect(Math.abs((name?.y ?? 999) - frame.y)).toBeLessThanOrEqual(8);
    // The tags read as the nameplate's chips: no visible word, the field still named.
    const tags = identity.getByRole("textbox", { name: "Tags" });
    await expect(tags).toBeVisible();
    const tagBox = await tags.locator("..").boundingBox();
    expect(tagBox?.y ?? 0).toBeGreaterThan(frame.y + frame.height);
    expect(tagBox?.x ?? 999).toBeLessThanOrEqual(frame.x + 12);
    expect((tagBox?.x ?? 0) + (tagBox?.width ?? 0)).toBeGreaterThanOrEqual(
      (name?.x ?? 0) + (name?.width ?? 0),
    );
  });
});

for (const hasTouch of [true]) {
  test.describe(`portrait action rows with ${hasTouch ? "coarse" : "fine"} pointer`, () => {
    test.use({ hasTouch });

    test("character and persona actions stay on one row at every sheet width", async ({ page }) => {
      const id = await createCharacterViaApi(page.request, uniqueName("Portrait row"), {
        tags: ["lighthouse", "harbour", "lantern", "fog", "letters", "tides", "island"],
      });
      const png = solidPng([90, 110, 130]);
      await setPortraitViaApi(page.request, id, png);
      const persona = await createPersonaViaApi(page.request, uniqueName("Portrait persona"));
      for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/characters/${id}`);
        const identity = page.locator("#s-identity");
        const portrait = identity.locator('img[src*="/portrait/image"]');
        const art = identity.getByRole("button", { name: "New art", exact: true });
        const more = identity.getByRole("button", { name: "Portrait actions", exact: true });
        await expect(portrait).toBeVisible();
        await expect(more).toBeVisible();
        const frame = await portrait.boundingBox();
        const artBox = await art.boundingBox();
        const moreBox = await more.boundingBox();
        expect(frame?.width).toBe(width < 720 ? 88 : 112);
        expect(
          Math.abs(
            (artBox?.y ?? 0) +
              (artBox?.height ?? 0) / 2 -
              (moreBox?.y ?? Infinity) -
              (moreBox?.height ?? 0) / 2,
          ),
        ).toBeLessThanOrEqual(2);
        if (width >= 720) {
          expect(artBox?.x).toBe(frame?.x);
          expect(artBox?.y).toBeGreaterThanOrEqual((frame?.y ?? 0) + (frame?.height ?? 0));
        }
        const name = identity.getByRole("textbox", { name: "Name", exact: true });
        await name.focus();
        await page.keyboard.press("Tab");
        await expect(art).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(more).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(
          identity.getByRole("button", { name: "Remove tag lighthouse", exact: true }),
        ).toBeFocused();
        await tabTo(page, identity.getByRole("textbox", { name: "Tags", exact: true }));
        await expect(identity.getByRole("textbox", { name: "Tags", exact: true })).toBeFocused();
        await expectNoOverflow(page);

        await page.goto(`/personas/${persona}`);
        const personal = page.getByRole("region", { name: "Identity", exact: true });
        if (width === 360) {
          await expect(
            personal.getByRole("button", { name: "Add portrait", exact: true }),
          ).toBeVisible();
          await personal.locator('input[type="file"]').setInputFiles({
            name: "portrait.png",
            mimeType: "image/png",
            buffer: png,
          });
        }
        const replace = personal.getByRole("button", { name: "Replace", exact: true });
        const remove = personal.getByRole("button", { name: "Remove portrait", exact: true });
        await expect(replace).toBeVisible();
        const replaceBox = await replace.boundingBox();
        const removeBox = await remove.boundingBox();
        expect(
          Math.abs(
            (replaceBox?.y ?? 0) +
              (replaceBox?.height ?? 0) / 2 -
              (removeBox?.y ?? Infinity) -
              (removeBox?.height ?? 0) / 2,
          ),
        ).toBeLessThanOrEqual(2);
        const image = await personal.locator('img[src*="/portrait/image"]').boundingBox();
        expect(image?.width).toBe(width < 720 ? 120 : 112);
        expect((removeBox?.x ?? 0) + (removeBox?.width ?? Infinity)).toBeLessThanOrEqual(width);
        await expectNoOverflow(page);
      }
    });
  });
}

/** The computed type of the first element `selector` matches inside `scope`. */
const typeOf = (scope: Locator, selector: string) =>
  scope
    .locator(selector)
    .first()
    .evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        family: style.fontFamily,
        size: style.fontSize,
        leading: style.lineHeight,
        color: style.color,
      };
    });

/** A palette token resolved to the computed colour it paints in the current scheme. */
const tokenColor = (page: Page, token: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);

for (const { name, width, height, story } of [
  { ...FORM_FACTORS[2], story: { size: "18px", leading: "30px" } },
]) {
  test(`the character speaks in the story face and the owner in the interface sans (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await openChat(page, "mock-fast");
    await send(page, `${canary("in")} *leans closer*`);
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");

    const reply = lastReply(page).locator('[data-prose][data-voice="story"]');
    const line = page
      .locator('[data-message][data-role="user"]')
      .last()
      .locator('[data-prose][data-voice="line"]');
    const told = await tokenColor(page, "--ink-narration");
    const narration = await tokenColor(page, "--narration");
    const ink = await tokenColor(page, "--ink");

    // The lazy Markdown renderer can replace its plain-text fallback after the reply completes.
    // Read and assert every property together, retrying if that handoff detaches the element.
    await expect
      .poll(() => typeOf(reply, "p"))
      .toMatchObject({
        family: expect.stringMatching(/^"Atkinson Hyperlegible Next Variable"/),
        ...story,
        // The mock's reply is unmarked narration, in the scene's narration ink.
        color: told,
      });

    await expect
      .poll(() => typeOf(line, "p"))
      .toMatchObject({
        family: expect.stringMatching(/^"Geist Variable"/),
        size: "16px",
        leading: "26px",
        color: ink,
      });
    // The owner's narration is a step quieter than what they say.
    await expect.poll(async () => (await typeOf(line, "em")).color).toBe(narration);

    // Told apart at a glance: the owner's line is a slip on the surface at the trailing
    // edge of the story, the character's prose open on the canvas from its leading edge.
    const [slip, open, turn] = await Promise.all([
      line.boundingBox(),
      reply.boundingBox(),
      lastReply(page).boundingBox(),
    ]);
    if (!slip || !open || !turn) throw new Error("turns are not laid out");
    expect(Math.abs(slip.x + slip.width - (turn.x + turn.width))).toBeLessThan(1);
    expect(slip.x).toBeGreaterThan(turn.x + 24);
    expect(Math.abs(open.x - turn.x)).toBeLessThan(1);
    const fill = (locator: typeof line) =>
      locator.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(await fill(line)).not.toBe("rgba(0, 0, 0, 0)");
    expect(await fill(reply)).toBe("rgba(0, 0, 0, 0)");

    // The face itself arrived: the story face is Atkinson Hyperlegible Next, not a fallback.
    const face = await page.evaluate(async () => {
      await document.fonts.ready;
      return {
        // check() is also true when no face of the family exists, so a loaded face is required too.
        loaded: [...document.fonts].some(
          (f) =>
            f.family.replaceAll('"', "") === "Atkinson Hyperlegible Next Variable" &&
            f.status === "loaded",
        ),
        ready: document.fonts.check('18px "Atkinson Hyperlegible Next Variable"'),
      };
    });
    expect(face).toEqual({ loaded: true, ready: true });

    // Editing the reply keeps its voice: the field is set as the prose it holds.
    await moreAction(page, page.locator("[data-reply-actions]"), "Edit");
    const field = await typeOf(lastReply(page), "textarea");
    expect(field).toMatchObject({
      family: expect.stringMatching(/^"Atkinson Hyperlegible Next Variable"/),
      size: story.size,
      leading: story.leading,
    });
  });
}

test("the tablet rail's labels sit inside their rows with room to spare", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto("/");
  const rows = page.getByRole("navigation", { name: "Main" }).getByRole("link");
  // Chat, Characters, Personas, Lorebooks, Presets and Settings.
  await expect(rows).toHaveCount(6);
  // Measured in Geist, not the fallback face shown while it loads.
  const loaded = await page.evaluate(
    async () => (await document.fonts.load('500 11px "Geist Variable"')).length,
  );
  expect(loaded).toBeGreaterThan(0);
  const gaps = await rows.evaluateAll((links) =>
    links.map((link) => {
      const box = link.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(link);
      const words = [...text.getClientRects()].filter((r) => r.height < 20).at(-1);
      return words ? Math.min(words.left - box.left, box.right - words.right) : -1;
    }),
  );
  for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(4);
});

test("the app icon is served and follows the color scheme", async ({ page }) => {
  const inkByScheme: Record<string, number[]> = {};
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto("/");
    const hrefs = await page
      .locator('link[rel="icon"], link[rel="apple-touch-icon"]')
      .evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""));
    expect(hrefs).toHaveLength(3);
    for (const href of hrefs) expect((await page.request.get(href)).ok()).toBe(true);
    // A point inside the crescent's thick left side.
    inkByScheme[colorScheme] = await page.evaluate(async () => {
      const image = new Image();
      image.src = document.querySelector<HTMLLinkElement>('link[type="image/svg+xml"]')?.href ?? "";
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const context = canvas.getContext("2d");
      context?.drawImage(image, 0, 0, 64, 64);
      return [...(context?.getImageData(7, 33, 1, 1).data ?? [])];
    });
  }
  expect(inkByScheme).toEqual({ light: [0x2a, 0x23, 0x1e, 255], dark: [0xed, 0xe4, 0xd6, 255] });
});

/**
 * The one dripping mark, at the top of the interface: the rail's mark, or on
 * a phone the mark that opens navigation, which keeps dripping alone while
 * the sheet is open.
 */
async function navigationMark(page: Page, phone: boolean) {
  await page.goto("/");
  const marks = page.locator(".lamplight-mark");
  await expect(marks).toHaveCount(1);
  if (phone) {
    const button = page.getByRole("button", { name: "Open navigation" });
    // Found by CSS, since the open sheet hides the header from the accessibility tree.
    const mark = page.locator("header .lamplight-mark");
    await expect(button.locator(".lamplight-mark")).toHaveCount(1);
    // At the top of the screen, in the header row.
    const box = await mark.boundingBox();
    expect((box?.y ?? Infinity) + (box?.height ?? 0) / 2).toBeLessThan(56);
    await button.click();
    const sheet = page.getByRole("dialog", { name: "Ephemera" });
    await expect(sheet.getByRole("link", { name: "Characters" })).toBeVisible();
    await expect(sheet.locator(".lamplight-mark")).toHaveCount(0);
    await expect(marks).toHaveCount(1);
    return mark;
  }
  const navigation = page.getByRole("navigation", { name: "Main" });
  const mark = navigation.locator(".lamplight-mark");
  await expect(mark).toHaveCount(1);
  // In the navigation, above its destinations.
  const above = await navigation.evaluate((nav) => {
    const drawing = nav.querySelector(".lamplight-mark")?.getBoundingClientRect();
    const first = nav.querySelector("a")?.getBoundingClientRect();
    return drawing && first ? drawing.y + drawing.height < first.y : false;
  });
  expect(above).toBe(true);
  return mark;
}

for (const { name, width, height } of [FORM_FACTORS[2]]) {
  test(`the mark has no halo: its lamp's light drips down the trail in a seamless loop, and holds still under reduced motion (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const mark = await navigationMark(page, false);
    // Nothing is drawn beside the drawing: no halo, no wrapper of its own.
    expect(await mark.evaluate((svg) => svg.parentElement?.children.length)).toBe(1);
    const loop = await mark.evaluate(async (svg) => {
      const lamp = svg.querySelector("[data-lamp]");
      const dots = [...svg.querySelectorAll(".lamplight-drip")];
      const [dot] = dots;
      const [animation] = dot?.getAnimations() ?? [];
      const effect = animation?.effect;
      const frames = effect instanceof KeyframeEffect ? effect.getKeyframes() : [];
      const at = (offset: number) => frames.find((f) => f.computedOffset === offset);
      // It runs by itself: the timeline advances across a few frames.
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const started = Number(animation?.currentTime);
      for (let i = 0; i < 5; i++) await frame();
      const advanced = Number(animation?.currentTime) - started;
      const playState = animation?.playState;
      // The dot sampled with the loop paused at a given moment of its cycle (after its delay).
      const delay = Number(effect?.getTiming().delay);
      const sample = (ms: number) => {
        if (animation) {
          animation.pause();
          animation.currentTime = delay + ms;
        }
        const style = dot ? getComputedStyle(dot) : undefined;
        return { fill: style?.fill, opacity: style?.opacity };
      };
      return {
        dots: dots.length,
        lampAnimations: lamp?.getAnimations().length,
        animations: svg.getAnimations({ subtree: true }).length,
        name: animation instanceof CSSAnimation ? animation.animationName : "",
        duration: effect?.getComputedTiming().duration,
        iterations: effect?.getComputedTiming().iterations,
        delay,
        playState,
        advanced,
        first: { fill: at(0)?.fill, opacity: at(0)?.opacity },
        last: { fill: at(1)?.fill, opacity: at(1)?.opacity },
        rest: sample(0),
        lit: sample(300),
        lamp: lamp ? getComputedStyle(lamp).fill : null,
      };
    });
    // The interface's small cut has one trail dot; it drips 0.18 s after the lamp.
    expect(loop).toMatchObject({
      dots: 1,
      lampAnimations: 0,
      animations: 1,
      name: "lamplight-drip",
      duration: 6000,
      iterations: Infinity,
      delay: 180,
      playState: "running",
    });
    expect(loop.advanced).toBeGreaterThan(0);
    // No seam: the loop ends where it starts, at the crescent's colour, dimmed.
    expect(loop.first).toEqual(loop.last);
    expect(loop.rest.opacity).toBe("0.6");
    // For a beat the dot takes the lamp's light, at full strength.
    expect(loop.lit).toEqual({ fill: loop.lamp, opacity: "1" });

    await page.emulateMedia({ reducedMotion: "reduce" });
    const still = await (await navigationMark(page, false)).evaluate((svg) => {
      const dot = svg.querySelector(".lamplight-drip");
      return {
        animations: svg.getAnimations({ subtree: true }).length,
        opacity: dot ? getComputedStyle(dot).opacity : null,
      };
    });
    // Still, at the loop's resting frame, so switching the preference never jumps.
    expect(still).toEqual({ animations: 0, opacity: "0.6" });
  });
}

test("reduced motion removes movement and keeps fades short", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openChat(page, "mock-slow");
  await send(page, canary("in"));
  await expect(lastReply(page)).toContainText("Reply:");
  const motion = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const caret = document.querySelector('[data-status="streaming"] .caret-after > :last-child');
    return {
      rise: root.getPropertyValue("--rise").trim(),
      panelShift: root.getPropertyValue("--panel-shift").trim(),
      pressScale: root.getPropertyValue("--press-scale").trim(),
      swipeShift: root.getPropertyValue("--swipe-shift").trim(),
      // A badge arrives at its own size, and a brainstorm's rows fill at once.
      arriveScale: root.getPropertyValue("--arrive-scale").trim(),
      revealGap: Number.parseFloat(root.getPropertyValue("--reveal-gap")),
      // Siblings arrive together and what follows another arrival does not wait.
      staggerStep: Number.parseFloat(root.getPropertyValue("--stagger-step")),
      delayFollow: Number.parseFloat(root.getPropertyValue("--delay-follow")),
      caretAnimation: caret ? getComputedStyle(caret, "::after").animationName : "missing",
    };
  });
  expect(motion).toEqual({
    rise: "0px",
    panelShift: "0px",
    pressScale: "1",
    swipeShift: "0px",
    arriveScale: "1",
    revealGap: 0,
    staggerStep: 0,
    delayFollow: 0,
    caretAnimation: "none",
  });
  // The context level jumps to its new place: a level, like words, appears at once.
  const fill = page.getByRole("meter", { name: "Context" }).locator("[style*='scaleX']");
  await expect(fill).toHaveCSS("transition-property", "none");
  // Streamed words appear at once.
  const word = page.locator('[data-status="streaming"] [data-sd-animate]').first();
  await expect(word).toHaveCSS("animation-name", "none");
});

const focusRing = (target: Locator) =>
  target.evaluate((node) => {
    const style = getComputedStyle(node);
    return `${style.outlineStyle} ${style.outlineWidth}`;
  });

test("every action works by keyboard alone, with visible focus", async ({ page }) => {
  await page.goto("/");
  const message = page.getByLabel("Message", { exact: true });
  await expect(message).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(message).toBeFocused();

  // Session by Tab, the model by arrow keys, Escape to close.
  const toggle = page.getByRole("button", { name: "Session", exact: true });
  await tabTo(page, toggle, { backward: true });
  expect(await focusRing(toggle)).toBe("solid 2px");
  await page.keyboard.press("Enter");
  const session = page.getByRole("dialog", { name: "Session" });
  const model = session.getByRole("combobox", { name: "Model", exact: true });
  await tabTo(page, model);
  expect(await focusRing(model)).toBe("solid 2px");
  await page.keyboard.press("Enter");
  const option = page.getByRole("option", { name: "mock-slow", exact: true });
  await expect(option).toBeVisible();
  while (!(await option.evaluate((node) => node.hasAttribute("data-highlighted")))) {
    await page.keyboard.press("ArrowDown");
  }
  await page.keyboard.press("Enter");
  await expect(model).toHaveText("mock-slow");
  await page.keyboard.press("Escape");
  await expect(session).toHaveCount(0);

  // The shortcut toggles Session too.
  await page.keyboard.press("Control+.");
  await expect(session).toBeVisible();
  // Escape goes where focus is, so it waits for focus to land in Session.
  await expect.poll(() => session.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(session).toHaveCount(0);

  // Send with Enter, stop with Escape.
  await tabTo(page, message);
  await page.keyboard.type(canary("in"));
  await page.keyboard.press("Enter");
  await expect(lastReply(page)).toContainText("Reply:");
  await page.keyboard.press("Escape");
  await expect(lastReply(page)).toHaveAttribute("data-status", "stopped");

  // Stop from its button hands focus back to the message field.
  await page.keyboard.type(canary("in"));
  await page.keyboard.press("Enter");
  const stop = page.getByRole("button", { name: "Stop" });
  await expect(stop).toBeEnabled();
  await tabTo(page, stop);
  await page.keyboard.press("Enter");
  await expect(lastReply(page)).toHaveAttribute("data-status", "stopped");
  await expect(message).toBeFocused();

  // Clear, from the chat menu and confirmed by keyboard, leaves focus in the message field.
  const more = chatMenuButton(page);
  await tabTo(page, more, { backward: true });
  expect(await focusRing(more)).toBe("solid 2px");
  await page.keyboard.press("Enter");
  const clear = page.getByRole("menuitem", { name: "Clear chat", exact: true });
  await expect(clear).toBeVisible();
  await focusInChatMenu(page);
  await page.keyboard.press("End");
  await expect(clear).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("alertdialog", { name: "Clear this chat?" });
  await expect(dialog.getByRole("button", { name: "Keep chatting" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(turns(page)).toHaveCount(0);
  await expect(message).toBeFocused();

  // Theme and navigation from the rail, reached by Tab.
  const dark = page.getByRole("button", { name: "Dark" });
  await tabTo(page, page.getByRole("button", { name: "Match system" }));
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(dark).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  const presets = page.getByRole("link", { name: "Presets" });
  await tabTo(page, presets, { backward: true });
  expect(await focusRing(presets)).toBe("solid 2px");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Presets" })).toBeVisible();
});

/** The thread's scroll container, owned by the Conversation component. */
const scroller = (page: Page) => page.getByRole("log").locator(":scope > div").first();

/** No scrolling to satisfy this assertion: the Conversation owner must reveal the whole row. */
async function expectFollowedReply(page: Page) {
  const view = scroller(page);
  await expect
    .poll(() => view.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight))
    .toBeLessThan(4);
  await expect(page.getByRole("button", { name: "Latest", exact: true })).toBeHidden();
  const actions = await replyActions(page).boundingBox();
  const bounds = await view.boundingBox();
  const composer = await page.getByLabel("Message", { exact: true }).boundingBox();
  expect(actions).not.toBeNull();
  expect(actions?.y).toBeGreaterThanOrEqual(bounds?.y ?? Infinity);
  expect((actions?.y ?? Infinity) + (actions?.height ?? 0)).toBeLessThanOrEqual(
    Math.min((bounds?.y ?? 0) + (bounds?.height ?? 0), composer?.y ?? 0) + 1,
  );
}

for (const [width, theme] of [
  [390, "light"],
  [1440, "dark"],
] as const) {
  test(`story top edge hands identity to the header at half readability ${width}/${theme}`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: theme === "light" ? "no-preference" : "reduce" });
    const name = uniqueName("Name at the edge");
    const characterId = await createCharacterViaApi(request, name, {
      firstMessage: Array.from({ length: 40 }, () => "The lamp lights the quay.").join("\n\n"),
    });
    await patchSettings(request, { characterId, model: "mock-fast", theme });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/chat", async (route) => {
      await held;
      await route.continue();
    });
    try {
      await page.goto("/");
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      await send(
        page,
        Array.from({ length: 60 }, () => "I watch the far side of the harbour.").join("\n\n"),
      );
      const view = scroller(page);
      await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
      const edge = page.locator(".story-top-edge");
      const edgeGeometry = await edge.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const root = node.parentElement?.querySelector(":scope > div");
        return {
          top: box.top,
          scrollTop: root?.getBoundingClientRect().top,
          height: box.height,
          rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
          pointer: getComputedStyle(node).pointerEvents,
          position: getComputedStyle(node).position,
          hidden: node.getAttribute("aria-hidden"),
          animation: getComputedStyle(node).animationName,
        };
      });
      expect(edgeGeometry.top).toBe(edgeGeometry.scrollTop);
      expect(edgeGeometry.height).toBe(edgeGeometry.rem * 0.75);
      expect(edgeGeometry).toMatchObject({
        pointer: "none",
        position: "absolute",
        hidden: "true",
        animation: "none",
      });
      for (const palette of [
        "tokyo-night",
        "lamplight",
        "catppuccin",
        "rose-pine",
        "nord",
        "gruvbox",
      ]) {
        const colors = await edge.evaluate((node, palette) => {
          document.documentElement.dataset.palette = palette;
          const canvas = getComputedStyle(document.documentElement).backgroundColor;
          return { canvas, gradient: getComputedStyle(node).backgroundImage };
        }, palette);
        expect(colors.gradient).toContain(colors.canvas);
        expect(colors.gradient).toMatch(/rgba?\([^)]*(?:0\)|\/ 0\))/);
      }
      const start = await view.evaluate((node) => {
        const turn = node.querySelector('[data-role="assistant"]');
        const heading = turn?.querySelector(".nameplate-name");
        return (
          node.scrollTop +
          (turn?.getBoundingClientRect().bottom ?? 0) -
          node.getBoundingClientRect().top -
          (heading?.getBoundingClientRect().height ?? 0) -
          Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.75 -
          20
        );
      });
      const samples = [];
      for (let offset = 0; offset <= 60; offset += 2) {
        samples.push(
          await view.evaluate(async (node, top) => {
            node.scrollTop = top;
            const names = [
              ...node.querySelectorAll(
                '[data-message][data-role="assistant"] [data-speaker][data-voice="story"] .nameplate-name',
              ),
            ];
            // Wait for an observable intersection delivery at this edge,
            // then read all names together with the production observer's state.
            await new Promise<void>((resolve, reject) => {
              const deadline = window.setTimeout(() => {
                observer.disconnect();
                reject(new Error("Name readability observer did not deliver"));
              }, 2000);
              const observer = new IntersectionObserver(
                () => {
                  observer.disconnect();
                  clearTimeout(deadline);
                  requestAnimationFrame(() => resolve());
                },
                {
                  root: node,
                  rootMargin: `-${Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.75}px 0px 0px 0px`,
                  threshold: [0, 0.5],
                },
              );
              for (const name of names) observer.observe(name);
            });
            const readableTop =
              node.getBoundingClientRect().top +
              Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.75;
            const fractions = names.map((element) => {
              const name = element.getBoundingClientRect();
              return (
                Math.max(
                  0,
                  Math.min(name.bottom, node.getBoundingClientRect().bottom) -
                    Math.max(name.top, readableTop),
                ) / name.height
              );
            });
            return {
              fraction: fractions[0] ?? 0,
              fractions,
              names: names.map((name) => name.getBoundingClientRect().toJSON()),
              shown: node.closest("main")?.hasAttribute("data-name-shown"),
            };
          }, start + offset),
        );
      }
      expect(samples.some(({ fraction }) => fraction > 0 && fraction < 0.5)).toBe(true);
      await test.info().attach("name-readability-edges", {
        body: JSON.stringify(samples, null, 2),
        contentType: "application/json",
      });
      for (const sample of samples)
        expect(sample.shown, JSON.stringify(sample)).toBe(
          sample.fractions.some((fraction) => fraction >= 0.5),
        );
      await expect(page.getByRole("heading", { name, level: 1 })).toHaveCSS("opacity", "1");
      release();
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      const more = page
        .locator('[data-message][data-role="assistant"]')
        .first()
        .getByRole("button", { name: /^More actions/ });
      await more.focus();
      const focus = await more.boundingBox();
      const viewport = await view.boundingBox();
      expect(focus?.y).toBeGreaterThanOrEqual((viewport?.y ?? Infinity) + edgeGeometry.height);
      await expect(more).toBeFocused();
    } finally {
      release();
    }
  });
}

for (const scenario of [
  { width: 360, height: 780, reducedMotion: "no-preference", theme: "light", palette: "rose-pine" },
  { width: 1440, height: 900, reducedMotion: "reduce", theme: "dark", palette: "tokyo-night" },
] as const) {
  test(`reply follow survives portrait reparenting and settlement ${scenario.width}/${scenario.reducedMotion}`, async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(scenario);
    await page.emulateMedia({ reducedMotion: scenario.reducedMotion });
    const characterId = await createCharacterViaApi(request, uniqueName("Tail"), {
      firstMessage: Array.from(
        { length: 45 },
        (_, at) => `The harbour light crosses the water ${at}.`,
      ).join("\n\n"),
    });
    await setPortraitViaApi(request, characterId, portraitPng("Tail"));
    await patchSettings(request, {
      characterId,
      model: "mock-fast",
      theme: scenario.theme,
      palette: scenario.palette,
    });
    let release = () => {};
    const portrait = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrived = false;
    await page.route("**/portrait/image?**", async (route) => {
      arrived = true;
      await portrait;
      await route.continue();
    });
    try {
      await page.goto("/");
      await expect.poll(() => arrived).toBe(true);
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      await send(page, "A short reply follows the long greeting.");
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      await expectFollowedReply(page);
      release();
      await expect(page.locator("[data-presence] img")).toBeVisible();
      await expectFollowedReply(page);
      await replyActions(page).getByRole("button", { name: "Continue", exact: true }).click();
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      await expectFollowedReply(page);
      await replyActions(page).getByRole("button", { name: "New reply", exact: true }).click();
      await expect(replyCounter(page)).toContainText("2 / 2");
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      await expectFollowedReply(page);
      await chooseModel(page, "mock-long");
      await send(page, "A long reply follows.");
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
      await expectFollowedReply(page);
      await send(page, "Stopped reply.");
      await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
      await page.getByRole("button", { name: "Stop", exact: true }).click();
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      await expectFollowedReply(page);
      await chooseModel(page, "mock-error");
      await send(page, "Failed reply.");
      await expect(lastReply(page)).toHaveAttribute("data-status", "failed");
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      await expectFollowedReply(page);
    } finally {
      release();
    }
  });
}

test("one pixel stays escaped inside the near-bottom margin through a reasoning collapse at 360", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const characterId = await createCharacterViaApi(request, uniqueName("One pixel"), {
    firstMessage: "The lamp lights the harbour.",
  });
  await patchSettings(request, { characterId, model: "mock-slow", reasoningOpen: true });
  await page.goto("/");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const shortView = scroller(page);
  expect(await shortView.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
  await shortView.evaluate((node) => {
    node.setAttribute("tabindex", "-1");
    (node as HTMLElement).focus({ preventScroll: true });
  });
  await page.keyboard.press("PageUp");
  await expect(page.getByRole("button", { name: "Latest", exact: true })).toBeHidden();
  await send(
    page,
    Array.from({ length: 35 }, () => "The long quay runs beside the water.").join(" "),
  );
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  await expectFollowedReply(page);
  const view = scroller(page);
  const before = await view.evaluate((node) => node.scrollTop);
  await view.evaluate((node) => {
    node.scrollTop -= 1;
  });
  await expect.poll(() => view.evaluate((node) => node.scrollTop)).toBe(before - 1);
  const latest = page.getByRole("button", { name: "Latest", exact: true });
  await expect(latest).toBeVisible();
  expect(
    await view.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight),
  ).toBeLessThan(4);
  const details = lastReply(page).locator("details").first();
  await expect(details).toHaveAttribute("open", "");
  await details.locator("summary").evaluate((node: HTMLElement) => node.click());
  await expect(details).not.toHaveAttribute("open");
  await expect(latest).toBeVisible();
  await page.setViewportSize({ width: 360, height: 480 });
  await expect(latest).toBeVisible();
  await expect(page.getByLabel("Message", { exact: true })).toBeFocused();
});

for (const { escapePath, width } of [
  { escapePath: "one pixel" as const, width: 360 },
  { escapePath: "touch" as const, width: 390 },
]) {
  test(`a ${escapePath} escape survives completion and keyboard-sized shrink at ${width}`, async ({
    page,
    request,
    context,
  }) => {
    test.setTimeout(45_000);
    await page.setViewportSize({ width, height: width === 360 ? 780 : 844 });
    await page.emulateMedia({ reducedMotion: width === 360 ? "reduce" : "no-preference" });
    const characterId = await createCharacterViaApi(request, uniqueName("Escape"), {
      firstMessage: "The light crosses the water.",
    });
    await patchSettings(request, { characterId, model: "mock-long" });
    await page.goto("/");
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
    await send(page, "Keep my reading position.");
    const view = scroller(page);
    await expect.poll(() => view.evaluate((node) => node.scrollTop)).toBeGreaterThan(800);
    const message = page.getByLabel("Message", { exact: true });
    if (escapePath === "one pixel")
      await view.evaluate((node) => {
        node.scrollTop -= 1;
      });
    else {
      const client = await context.newCDPSession(page);
      await client.send("Emulation.setTouchEmulationEnabled", { enabled: true });
      const bounds = await view.boundingBox();
      const x = (bounds?.x ?? 0) + 30;
      const y = (bounds?.y ?? 0) + 80;
      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y }],
      });
      for (const dy of [40, 100, 180])
        await client.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: y + dy }],
        });
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await client.detach();
    }
    await expect(page.getByRole("button", { name: "Latest", exact: true })).toBeVisible();
    // Touch native scrolling can finish its own motion; then freeze the observed place.
    if (escapePath === "touch") {
      await view.evaluate(
        (node) =>
          new Promise<void>((resolve) => {
            let top = node.scrollTop;
            let stable = 0;
            const settled = () => {
              stable = node.scrollTop === top ? stable + 1 : 0;
              top = node.scrollTop;
              if (stable >= 3) resolve();
              else requestAnimationFrame(settled);
            };
            requestAnimationFrame(settled);
          }),
      );
    }
    await expect
      .poll(() => view.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight))
      .toBeGreaterThan(1);
    if (escapePath === "one pixel") await expect(message).toBeFocused();
    const focused = await page.evaluateHandle(() => document.activeElement);
    await page.setViewportSize({ width, height: 480 });
    const kept = await view.evaluate((node) => node.scrollTop);
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Latest", exact: true })).toBeVisible();
    expect(await view.evaluate((node) => node.scrollTop)).toBeCloseTo(kept, 0);
    expect(await page.evaluate((element) => document.activeElement === element, focused)).toBe(
      true,
    );
    await focused.dispose();
    await page
      .getByRole("button", { name: "Latest", exact: true })
      .evaluate((node: HTMLButtonElement) => node.click());
    await expectFollowedReply(page);
  });
}

for (const by of ["wheel", "finger"] as const)
  test(`a reader back at the end by ${by} while the story still grows follows it again`, async ({
    page,
    context,
  }) => {
    await openChat(page, "mock-long");
    await send(page, canary("in"));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
    const thread = scroller(page);
    const gap = () =>
      thread.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
    await expect.poll(gap).toBeLessThan(1);
    await thread.hover();
    await page.mouse.wheel(0, -400);
    await expect.poll(gap).toBe(400);
    // The story grows a little every frame, as it does under a streaming reply, until told to stop.
    const growth = await thread.evaluateHandle((node) => {
      const last = node.querySelector<HTMLElement>("[data-message]:last-of-type");
      if (!last) throw new Error("Missing turn");
      let grown = 0;
      let frame = 0;
      const grow = () => {
        grown += 1;
        last.style.paddingBottom = `${grown}px`;
        frame = requestAnimationFrame(grow);
      };
      frame = requestAnimationFrame(grow);
      return { grown: () => grown, stop: () => cancelAnimationFrame(frame) };
    });
    const grown = () => growth.evaluate((value) => value.grown());
    try {
      if (by === "wheel") await page.mouse.wheel(0, 2_000);
      else {
        const client = await context.newCDPSession(page);
        await client.send("Emulation.setTouchEmulationEnabled", { enabled: true });
        const bounds = await thread.boundingBox();
        const x = (bounds?.x ?? 0) + 30;
        const y = (bounds?.y ?? 0) + (bounds?.height ?? 0) - 20;
        const touch = (type: "touchStart" | "touchMove" | "touchEnd", up = 0) =>
          client.send("Input.dispatchTouchEvent", {
            type,
            touchPoints: type === "touchEnd" ? [] : [{ x, y: y - up }],
          });
        await touch("touchStart");
        for (const up of [40, 160, 280, 400, 480, 520]) await touch("touchMove", up);
        await expect.poll(gap).toBeLessThan(60);
        // The finger rests on the end while more arrives: nothing moves under it until it lifts.
        const top = () => thread.evaluate((node) => node.scrollTop);
        let held = Number.NaN;
        await expect
          .poll(async () => {
            const before = held;
            held = await top();
            return held === before;
          })
          .toBe(true);
        const from = await grown();
        await expect.poll(grown, { intervals: [50] }).toBeGreaterThan(from + 20);
        expect(await top()).toBe(held);
        await touch("touchEnd");
        await client.detach();
      }
      await expect.poll(gap).toBeLessThan(4);
      // Still there after much more has arrived than the near-end margin would forgive.
      const from = await grown();
      await expect.poll(grown, { intervals: [50] }).toBeGreaterThan(from + 100);
      expect(await gap()).toBeLessThan(4);
    } finally {
      await growth.evaluate((value) => value.stop());
      await growth.dispose();
    }
    await expect.poll(gap).toBeLessThan(1);
    await expect(page.getByRole("button", { name: "Latest", exact: true })).toBeHidden();
  });

/** A finished long reply, its story at the end. */
async function longStory(page: Page) {
  await openChat(page, "mock-long");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  const thread = scroller(page);
  const gap = () =>
    thread.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
  await expect.poll(gap).toBeLessThan(2);
  return { thread, gap, latest: page.getByRole("button", { name: "Latest", exact: true }) };
}

test("a line that arrives with the reader's small step down does not hide their return", async ({
  page,
}) => {
  const { thread, gap, latest } = await longStory(page);
  await thread.hover();
  await page.mouse.wheel(0, -40);
  await expect.poll(gap).toBe(40);
  await expect(latest).toBeVisible();
  // Each part of the step finds a little more arrived below than it took away.
  await thread.evaluate((node) => {
    const last = node.querySelector<HTMLElement>("[data-message]:last-of-type");
    const from = node.scrollTop;
    const grow = () => {
      const moved = node.scrollTop - from;
      if (moved > 20) window.removeEventListener("scroll", grow, true);
      else if (last) last.style.paddingBottom = `${moved + 1}px`;
    };
    window.addEventListener("scroll", grow, true);
  });
  await page.mouse.wheel(0, 20);
  await expect.poll(gap).toBeLessThan(1);
  await expect(latest).toBeHidden();
});

test("a wheel that a message under edit passes on to the story brings the reader back", async ({
  page,
}) => {
  const { thread, gap, latest } = await longStory(page);
  await moreAction(page, lastReply(page), "Edit");
  const field = lastReply(page).getByRole("textbox");
  const left = () =>
    field.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);
  await expect.poll(() => field.evaluate((n) => n.scrollHeight > n.clientHeight + 200)).toBe(true);
  await latest.evaluate((button: HTMLButtonElement) => button.click());
  await expect.poll(gap).toBeLessThan(1);
  await thread.evaluate((node) => {
    node.scrollTop -= 60;
  });
  await expect.poll(gap).toBe(60);
  await field.evaluate((node) => {
    node.scrollTop = node.scrollHeight - node.clientHeight - 100;
  });
  const box = await field.boundingBox();
  await page.mouse.move(
    (box?.x ?? 0) + (box?.width ?? 0) / 2,
    (box?.y ?? 0) + (box?.height ?? 0) / 2,
  );
  // Its own text first: the story stays with the reader.
  await page.mouse.wheel(0, 60);
  await expect.poll(left).toBe(40);
  expect(await gap()).toBe(60);
  await page.mouse.wheel(0, 40);
  await expect.poll(left).toBe(0);
  expect(await gap()).toBe(60);
  // A pause ends the gesture the field held on to; the next one is the story's.
  await letPass(1_000);
  await page.mouse.wheel(0, 40);
  await expect.poll(gap).toBeLessThan(1);
  await expect(latest).toBeHidden();
});

test("a story that grows above a reader near its end holds their place and stays theirs", async ({
  page,
}) => {
  const { thread, gap, latest } = await longStory(page);
  await thread.hover();
  await page.mouse.wheel(0, -40);
  await expect.poll(gap).toBe(40);
  await expect(latest).toBeVisible();
  // As an earlier picture does when it develops, then as a reply does.
  const grow = (selector: string, side: "marginBottom" | "paddingBottom") =>
    thread.evaluate(
      async (node, [selector, side]) => {
        const turn = node.querySelector<HTMLElement>(selector);
        if (!turn) throw new Error("Missing turn");
        const from = node.scrollTop;
        turn.style[side] = "300px";
        for (let frame = 0; frame < 30; frame++)
          await new Promise((resolve) => requestAnimationFrame(resolve));
        return node.scrollTop - from;
      },
      [selector, side] as const,
    );
  expect(await grow('[data-role="user"]', "marginBottom")).toBe(300);
  expect(await gap()).toBe(40);
  expect(await grow("[data-message]:last-of-type", "paddingBottom")).toBe(0);
  expect(await gap()).toBe(340);
  await expect(latest).toBeVisible();
});

test.describe("on a screen of two device pixels to one", () => {
  test.use({ deviceScaleFactor: 2 });

  test("a zoom or a sideways drag at the end is no return", async ({ page, context }) => {
    const { thread, gap } = await longStory(page);
    await thread.hover();
    await page.mouse.wheel(0, -1);
    await expect.poll(gap).toBe(1);
    await thread.dispatchEvent("wheel", { deltaY: 40, ctrlKey: true, bubbles: true });
    const client = await context.newCDPSession(page);
    await client.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    const bounds = await thread.boundingBox();
    const x = (bounds?.x ?? 0) + (bounds?.width ?? 0) / 2;
    const y = (bounds?.y ?? 0) + (bounds?.height ?? 0) / 2;
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", left = 0) =>
      client.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: x - left, y: y - left / 10 }],
      });
    await touch("touchStart");
    for (const left of [10, 20, 30, 40]) await touch("touchMove", left);
    await touch("touchEnd");
    await client.detach();
    await thread.evaluate(async (node) => {
      const last = node.querySelector<HTMLElement>("[data-message]:last-of-type");
      if (last) last.style.paddingBottom = "300px";
      for (let frame = 0; frame < 30; frame++)
        await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(await gap()).toBe(301);
  });

  test("a pixel up and a pixel down again is a return, whatever arrives with it", async ({
    page,
  }) => {
    const { thread, gap, latest } = await longStory(page);
    await thread.hover();
    await page.mouse.wheel(0, -1);
    await expect.poll(gap).toBe(1);
    const grow = (by: number) =>
      thread.evaluate((node, by) => {
        const last = node.querySelector<HTMLElement>("[data-message]:last-of-type");
        if (last) last.style.paddingBottom = `${by}px`;
      }, by);
    await thread.evaluate((node) => {
      const last = node.querySelector<HTMLElement>("[data-message]:last-of-type");
      const arrive = () => {
        if (last) last.style.paddingBottom = "30px";
      };
      window.addEventListener("scroll", arrive, { capture: true, once: true });
    });
    await page.mouse.wheel(0, 1);
    await expect.poll(gap).toBeLessThan(1);
    await grow(400);
    await expect.poll(gap).toBeLessThan(1);
    await expect(latest).toBeHidden();
  });
});

test.describe("where a CSS pixel is not a device pixel", () => {
  test.use({ deviceScaleFactor: 1.25 });

  test("a story brought back to its end comes to rest there", async ({ page }) => {
    const { thread, gap, latest } = await longStory(page);
    await page.evaluate(() => {
      document.documentElement.style.zoom = "1.25";
    });
    // Counts what is written to the story's position from here on.
    const writes = await thread.evaluateHandle((node) => {
      const top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
      let count = 0;
      Object.defineProperty(node, "scrollTop", {
        configurable: true,
        get: () => top?.get?.call(node),
        set: (value: number) => {
          count++;
          top?.set?.call(node, value);
        },
      });
      return { count: () => count };
    });
    const gaps: number[] = [];
    for (const height of [600, 607, 614, 621, 628]) {
      await page.setViewportSize({ width: 811, height });
      await thread.hover();
      await page.mouse.wheel(0, -300);
      await expect(latest).toBeVisible();
      await page.mouse.wheel(0, 2_000);
      await expect(latest).toBeHidden();
      // At rest nothing moves the story any more: as many writes after ten frames as before them.
      await expect
        .poll(async () => {
          const before = await writes.evaluate((value) => value.count());
          await page.evaluate(async () => {
            for (let frame = 0; frame < 10; frame++)
              await new Promise((resolve) => requestAnimationFrame(resolve));
          });
          return (await writes.evaluate((value) => value.count())) - before;
        })
        .toBe(0);
      gaps.push(await gap());
    }
    // The case this is about came up: the browser's true end reads as more than a pixel short.
    expect(Math.max(...gaps)).toBeGreaterThan(1);
    await writes.dispose();
  });

  test("a zoom that wraps the story onto more lines keeps its end", async ({ page }) => {
    const { thread, gap, latest } = await longStory(page);
    await send(page, `${canary("in")} ${"and on it went ".repeat(40)}`);
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
    // Narrow enough that the zoomed page wraps that line anew.
    await page.setViewportSize({ width: 811, height: 700 });
    const slips: boolean[] = [];
    // Ends a pixel apart: the zoom rounds the position up from some of them, down from others.
    // It comes as Ctrl and the wheel over the words, whose way in counts as up.
    for (const extra of [0, 1, 2, 3, 4]) {
      await thread.evaluate(async (node, extra) => {
        document.documentElement.style.zoom = "";
        const last = node.querySelector<HTMLElement>("[data-message]:last-of-type");
        if (last) last.style.paddingBottom = `${extra}px`;
        for (let frame = 0; frame < 5; frame++)
          await new Promise((resolve) => requestAnimationFrame(resolve));
      }, extra);
      await expect.poll(gap).toBeLessThan(2);
      slips.push(
        await thread.evaluate((node) => {
          const { scrollTop, scrollHeight } = node;
          node
            .querySelector("[data-prose]")
            ?.dispatchEvent(
              new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true }),
            );
          document.documentElement.style.zoom = "1.25";
          return node.scrollTop < scrollTop && node.scrollHeight > scrollHeight;
        }),
      );
      await expect.poll(gap).toBeLessThan(2);
      await expect(latest).toBeHidden();
    }
    expect(slips).toContain(true);
  });

  test("a return to just short of the end settles at once under reduced motion", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { thread } = await longStory(page);
    await page.evaluate(() => {
      document.documentElement.style.zoom = "1.25";
    });
    const rounded: boolean[] = [];
    for (const height of [600, 607, 614, 621, 628]) {
      await page.setViewportSize({ width: 811, height });
      const settled = await thread.evaluate(async (node) => {
        const frames = async (count: number) => {
          for (let frame = 0; frame < count; frame++)
            await new Promise((resolve) => requestAnimationFrame(resolve));
        };
        await frames(5);
        node.scrollTop -= 200;
        await frames(5);
        // Where the library aims, which the browser can only hold a part of a pixel short.
        const aim = node.scrollHeight - node.clientHeight - 3;
        node.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 1 }));
        node.scrollTop = aim;
        const short = node.scrollTop < aim;
        await frames(10);
        const top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
        let writes = 0;
        Object.defineProperty(node, "scrollTop", {
          configurable: true,
          get: () => top?.get?.call(node),
          set: (value: number) => {
            writes++;
            top?.set?.call(node, value);
          },
        });
        await frames(10);
        Reflect.deleteProperty(node, "scrollTop");
        return { short, writes, below: node.scrollHeight - node.clientHeight - node.scrollTop };
      });
      rounded.push(settled.short);
      expect(settled.writes).toBe(0);
      expect(settled.below).toBeLessThan(2);
    }
    expect(rounded).toContain(true);
  });

  test("the slightest drag of the scrollbar up leaves the end while text arrives", async ({
    page,
  }) => {
    const { thread } = await longStory(page);
    const moved = await thread.evaluate(async (node) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const last = node.querySelector<HTMLElement>("[data-message]:last-of-type");
      if (!last) throw new Error("Missing turn");
      // Headless Chromium draws no scrollbar to hold: its press lands on the story's own edge.
      const edge = node.getBoundingClientRect().right - 2;
      node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: edge }));
      const from = node.scrollTop;
      node.addEventListener(
        "scroll",
        () => {
          last.style.paddingBottom = "60px";
        },
        { once: true },
      );
      node.scrollTop = from - 1;
      for (let count = 0; count < 10; count++) await frame();
      node.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: edge }));
      return node.scrollTop - from;
    });
    expect(moved).toBeLessThan(0);
    expect(moved).toBeGreaterThan(-3);
  });
});

test("scrolling stays anchored while a reply streams", async ({ page }) => {
  await openChat(page, "mock-long");
  const gateKey = `anchor-${crypto.randomUUID().slice(0, 8)}`;
  await send(page, `${canary("in")} [e2e-gate:${gateKey}]`);
  const thread = scroller(page);
  const gap = () =>
    thread.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
  try {
    await expect
      .poll(() => thread.evaluate((node) => node.scrollHeight > node.clientHeight * 2), {
        intervals: [30, 50, 100],
      })
      .toBe(true);

    // At the bottom, the view follows the new text.
    await expect.poll(gap).toBeLessThan(4);

    // Scrolled up, the visible line keeps its place while text keeps arriving.
    await thread.hover();
    const beforeWheel = await thread.evaluate((node) => node.scrollTop);
    await page.mouse.wheel(0, -600);
    // Latest describes hidden content, so wait for the actual wheel escape too.
    await expect.poll(() => thread.evaluate((node) => node.scrollTop)).toBeLessThan(beforeWheel);
    await thread.evaluate(
      (node) =>
        new Promise<{ top: number; samples: number[] }>((resolve, reject) => {
          const deadline = performance.now() + 2_000;
          const samples: number[] = [];
          let previous = node.scrollTop;
          let stable = 0;
          const sample = () => {
            const top = node.scrollTop;
            samples.push(top);
            stable = top === previous ? stable + 1 : 0;
            previous = top;
            if (stable >= 3) resolve({ top, samples });
            else if (performance.now() >= deadline)
              reject(new Error(`Wheel did not settle: ${JSON.stringify(samples)}`));
            else requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        }),
    );
    await expect(page.getByRole("button", { name: "Latest" })).toBeVisible();
    // Read in one step inside the page: the finished reply replaces its paragraphs once, and a
    // paragraph found before that would have no position after it.
    const place = () =>
      lastReply(page).evaluate(
        (reply) => reply.querySelectorAll("p")[3]?.getBoundingClientRect().y ?? Number.NaN,
      );
    const before = await place();
    const heightBefore = await thread.evaluate((node) => node.scrollHeight);
    await releaseGate(gateKey);
    await expect
      .poll(() => thread.evaluate((node) => node.scrollHeight))
      .toBeGreaterThan(heightBefore + 100);
    expect(await place()).toBeCloseTo(before, 0);
    // And once it is complete.
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
    expect(await place()).toBeCloseTo(before, 0);
  } finally {
    await releaseGate(gateKey);
  }

  const following = await thread.evaluateHandle((node) => {
    const stages: { top: number; height: number; client: number; gap: number }[] = [];
    const sample = () => {
      stages.push({
        top: node.scrollTop,
        height: node.scrollHeight,
        client: node.clientHeight,
        gap: node.scrollHeight - node.clientHeight - node.scrollTop,
      });
      if (stages.length > 24) stages.shift();
    };
    node.addEventListener("scroll", sample);
    sample();
    return {
      stop: () => {
        node.removeEventListener("scroll", sample);
        sample();
        return stages;
      },
    };
  });
  try {
    await page.getByRole("button", { name: "Latest" }).click();
    await expect.poll(gap).toBeLessThan(4);
    await expect(page.getByRole("button", { name: "Latest" })).toHaveCount(0);
  } finally {
    await following.evaluate((value) => value.stop());
    await following.dispose();
  }
});

test("sending from a scrolled-away story brings the view back to the new reply", async ({
  page,
}) => {
  await openChat(page, "mock-long");
  await send(page, canary("in"));
  const thread = scroller(page);
  await expect
    .poll(() => thread.evaluate((node) => node.scrollHeight > node.clientHeight * 2), {
      intervals: [30, 50, 100],
    })
    .toBe(true);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);

  await thread.hover();
  await page.mouse.wheel(0, -1200);
  const latest = page.getByRole("button", { name: "Latest" });
  await expect(latest).toBeVisible();

  // The owner's own line and the reply to it come into view and are followed again.
  await chooseModel(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect
    .poll(() => thread.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight))
    .toBeLessThan(4);
  await expect(latest).toHaveCount(0);
});

test("returning to a story mid-reply lands on the newest text without sliding through it", async ({
  page,
}) => {
  await openChat(page, "mock-long");
  const gateKey = `midreply-${crypto.randomUUID().slice(0, 8)}`;
  await send(page, `${canary("in")} [e2e-gate:${gateKey}]`);
  const thread = scroller(page);
  try {
    await expect
      .poll(() => thread.evaluate((node) => node.scrollHeight > node.clientHeight * 2), {
        intervals: [30, 50, 100],
      })
      .toBe(true);
    const nav = page.getByRole("navigation", { name: "Main" });
    await nav.getByRole("link", { name: "Presets" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Presets" })).toBeVisible();

    // Distinguish traversal through existing history from text arriving before the next frame.
    await page.evaluate(() => {
      const measurement = {
        initialBottom: null as number | null,
        samples: [] as { top: number; gap: number; growth: number }[],
      };
      let container: HTMLElement | null = null;
      let previousHeight = 0;
      const observer = new MutationObserver(() => {
        if (container) return;
        container = document.querySelector<HTMLElement>('[role="log"] > div');
        if (!container) return;
        previousHeight = container.scrollHeight;
        measurement.initialBottom = previousHeight - container.clientHeight;
      });
      observer.observe(document.body, { childList: true, subtree: true });
      const onScroll = ({ target }: Event) => {
        if (target !== container || !container) return;
        const height = container.scrollHeight;
        measurement.samples.push({
          top: container.scrollTop,
          gap: height - container.scrollTop - container.clientHeight,
          growth: Math.max(0, height - previousHeight),
        });
        previousHeight = height;
      };
      document.addEventListener("scroll", onScroll, true);
      (
        window as unknown as { __finishScrollMeasurement: () => typeof measurement }
      ).__finishScrollMeasurement = () => {
        observer.disconnect();
        document.removeEventListener("scroll", onScroll, true);
        return measurement;
      };
    });
    await nav.getByRole("link", { name: "Chat" }).click();
    await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
    await releaseGate(gateKey);
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
    await expect
      .poll(() => thread.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight))
      .toBeLessThan(4);
    const measurement = await page.evaluate(() =>
      (
        window as unknown as {
          __finishScrollMeasurement: () => {
            initialBottom: number | null;
            samples: { top: number; gap: number; growth: number }[];
          };
        }
      ).__finishScrollMeasurement(),
    );
    expect(measurement.samples.length).toBeGreaterThan(0);
    expect(measurement.initialBottom).not.toBeNull();
    expect(measurement.samples[0]?.top).toBeGreaterThanOrEqual(
      (measurement.initialBottom ?? Number.POSITIVE_INFINITY) - 4,
    );
    expect(
      Math.max(...measurement.samples.map(({ gap, growth }) => Math.max(0, gap - growth))),
    ).toBeLessThan(4);
  } finally {
    await releaseGate(gateKey);
  }
});

test("streaming removes the previous reply's actions once, leaves its prose untouched and shifts no layout", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await chooseModel(page, "mock-long");

  await page.evaluate(() => {
    const record = window as unknown as {
      __mutations: number;
      __actionsRemoved: number;
      __shift: number;
      __shifted: string[];
    };
    record.__mutations = 0;
    record.__actionsRemoved = 0;
    record.__shift = 0;
    record.__shifted = [];
    for (const turn of document.querySelectorAll("[data-message]")) {
      new MutationObserver((changes) => {
        for (const change of changes) {
          const removed = change.removedNodes[0];
          // The actions now follow their reply inside the turn. Sending retires
          // exactly that row; no prose, name, attribute or other child may change.
          if (
            change.type === "childList" &&
            change.addedNodes.length === 0 &&
            change.removedNodes.length === 1 &&
            removed instanceof HTMLElement &&
            removed.hasAttribute("data-reply-actions")
          ) {
            record.__actionsRemoved += 1;
          } else {
            record.__mutations += 1;
          }
        }
      }).observe(turn, { subtree: true, childList: true, characterData: true, attributes: true });
    }
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as {
        value: number;
        hadRecentInput: boolean;
        sources: {
          node: Node | null;
          previousRect: DOMRectReadOnly;
          currentRect: DOMRectReadOnly;
        }[];
      }[]) {
        if (entry.hadRecentInput) continue;
        // The meter's count changes digits inside its fixed box by design; an entry whose every
        // source is that box, unmoved, is the only one not counted.
        const meterOnly =
          entry.sources.length > 0 &&
          entry.sources.every(({ node, previousRect: from, currentRect: to }) => {
            const element = node instanceof Element ? node : node?.parentElement;
            return (
              element?.closest("[data-meter-count]") != null &&
              from.x === to.x &&
              from.y === to.y &&
              from.width === to.width &&
              from.height === to.height
            );
          });
        if (!meterOnly) record.__shift += entry.value;
        // What moved, for the failure message.
        for (const { node, previousRect: from, currentRect: to } of entry.sources) {
          const element = node instanceof Element ? node : node?.parentElement;
          record.__shifted.push(
            `${element?.tagName ?? "?"}.${String(element?.className).slice(0, 60)} "${(element?.textContent ?? "").slice(0, 30)}" ${from.x},${from.y},${from.width}x${from.height} -> ${to.x},${to.y},${to.width}x${to.height}`,
          );
        }
      }
    }).observe({ type: "layout-shift" });
  });

  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  const measured = await page.evaluate(() => {
    const record = window as unknown as {
      __mutations: number;
      __actionsRemoved: number;
      __shift: number;
      __shifted: string[];
    };
    return {
      mutations: record.__mutations,
      actionsRemoved: record.__actionsRemoved,
      shift: record.__shift,
      shifted: record.__shifted,
    };
  });
  expect(
    {
      mutations: measured.mutations,
      actionsRemoved: measured.actionsRemoved,
      shift: measured.shift,
    },
    measured.shifted.join("\n"),
  ).toEqual({ mutations: 0, actionsRemoved: 1, shift: 0 });
});

test("turns moved by a deletion and its Undo keep their own text, and the next reply streams into its own", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  const lines = [canary("in"), canary("in"), canary("in")];
  for (const line of lines) {
    await send(page, line);
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  }
  const said = page.locator('[data-message][data-role="user"] [data-prose]');
  const replies = page.locator('[data-message][data-role="assistant"] [data-prose]');
  await expect(said).toHaveText(lines);
  const answered = await replies.allInnerTexts();
  expect(answered).toHaveLength(3);

  // Every later turn moves up one place, and still shows itself.
  await moreAction(page, turns(page).first(), "Delete");
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible();
  await expect(said).toHaveText(lines.slice(1));
  await expect(replies).toHaveText(answered, { useInnerText: true });
  await undo.click();
  await expect(said).toHaveText(lines);
  await expect(replies).toHaveText(answered, { useInnerText: true });

  const next = canary("in");
  await send(page, next);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect(said).toHaveText([...lines, next]);
  await expect(replies).toHaveCount(4);
  expect((await replies.allInnerTexts()).slice(0, 3)).toEqual(answered);
});

/** A card with art and no greeting, imported as the owner would. */
async function characterWithArt(page: Page) {
  const name = uniqueName("Wren");
  await importCards(page, [
    await pngCard("wren.png", { spec: "chara_card_v3", spec_version: "3.0", data: { name } }),
  ]);
  return name;
}

for (const { name, width, height, portrait } of [
  { ...FORM_FACTORS[0], portrait: 96 },
  { ...FORM_FACTORS[2], portrait: 160 },
]) {
  test(`the character is present once, at the latest reply, above it on a phone and beside it as it scrolls past on desktop (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const character = await characterWithArt(page);
    await openChat(page, "mock-long");
    await chooseCharacter(page, character);
    await send(page, canary("in"));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });

    // One portrait at the latest reply: above its prose on phones, floated beside it elsewhere.
    const presence = page.locator("[data-presence]");
    await expect(presence).toHaveCount(1);
    const image = presence.locator("img");
    await expect(image).toHaveJSProperty("complete", true);
    expect((await image.boundingBox())?.width).toBe(portrait);
    await expect(lastReply(page).locator("[data-presence] img")).toHaveCount(1);
    if (name !== "phone") {
      // The header names the character, giving way while the reply's nameplate shows it.
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(character);
    }
    const thread = scroller(page);
    expect(await thread.evaluate((node) => node.scrollHeight > node.clientHeight + 1_200)).toBe(
      true,
    );
    const scrollTo = (top: number) =>
      thread.evaluate((node, to) => node.scrollTo({ top: to }), top);
    const top = async () => (await image.boundingBox())?.y ?? Number.NaN;

    // Deep inside the long reply, its nameplate is still there, 12px below the story's top edge.
    const view = await thread.evaluate((node) => {
      const reply = [...node.querySelectorAll('[data-role="assistant"]')].at(-1);
      const edge = node.getBoundingClientRect().top;
      return { edge, reply: (reply?.getBoundingClientRect().top ?? 0) - edge + node.scrollTop };
    });
    await scrollTo(view.reply + 600);
    const nameplate = lastReply(page).locator("[data-speaker]");
    await expect(nameplate).toContainText(character);
    await expect
      .poll(async () => ((await nameplate.boundingBox())?.y ?? Number.NaN) - view.edge)
      .toBeCloseTo(12, 0);

    if (name === "phone") {
      // The band scrolls away with the story; the header's portrait takes over only once the
      // band's portrait has left the view, never while any of it shows.
      const header = page.locator("header [data-presence-header]");
      const opacity = () => header.evaluate((node) => Number(getComputedStyle(node).opacity));
      await scrollTo(0);
      await expect.poll(opacity).toBe(0);
      const band = await image.boundingBox();
      const scrollerTop = (await thread.boundingBox())?.y ?? 0;
      const bandBottom = (band?.y ?? 0) + (band?.height ?? 0) - scrollerTop;
      // Halfway out: still in view, so the header's portrait is not yet whole.
      await scrollTo(bandBottom - (band?.height ?? 0) / 2);
      await expect.poll(opacity).toBeLessThan(1);
      await scrollTo(bandBottom + 600);
      await expect.poll(opacity).toBe(1);
      expect(await top()).toBeLessThan(scrollerTop - (band?.height ?? 0));
      // In the header row, 32 by 48.
      const small = await header.locator("img").boundingBox();
      expect(small).toMatchObject({ width: 32, height: 48 });
      expect((small?.y ?? Infinity) + (small?.height ?? 0)).toBeLessThanOrEqual(56);
    } else {
      // It stays under the stuck name while the long reply scrolls past, whole.
      await scrollTo(view.reply + 1_200);
      await expect
        .poll(async () => {
          const plate = await nameplate.boundingBox();
          return (await top()) - ((plate?.y ?? 0) + (plate?.height ?? 0));
        })
        .toBeGreaterThanOrEqual(0);
      const held = await top();
      await scrollTo(view.reply + 600);
      await expect.poll(top).toBeCloseTo(held, 0);
      // The prose keeps a column of its own: no line runs under the portrait, beside it or below.
      await scrollTo(1_000_000);
      const wrap = await lastReply(page).evaluate((turn) => {
        const art = turn.querySelector("[data-presence] img")?.getBoundingClientRect();
        const lines = [...turn.querySelectorAll('[data-prose][data-voice="story"] p')].map(
          (paragraph) => {
            const range = document.createRange();
            range.selectNodeContents(paragraph);
            const first = range.getClientRects()[0];
            return { x: first?.left ?? Number.NaN, y: first?.top ?? Number.NaN };
          },
        );
        return { art, lines };
      });
      if (wrap.art === undefined) throw new Error("the portrait is not in the latest reply");
      const art = wrap.art;
      expect(wrap.lines.length).toBeGreaterThan(20);
      for (const line of wrap.lines) expect(line.x).toBeGreaterThan(art.right);
      // Nothing in the header repeats the portrait; the title names the character.
      await expect(page.locator("header [data-presence-header]")).toHaveCount(0);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(character);
    }
    if (name === "desktop") {
      // Tablet width uses the intermediate 112px portrait.
      await page.setViewportSize({ width: FORM_FACTORS[1].width, height: FORM_FACTORS[1].height });
      await expect.poll(async () => (await image.boundingBox())?.width).toBe(112);
      await page.setViewportSize({ width, height });
      await expect.poll(async () => (await image.boundingBox())?.width).toBe(160);
      // With the docked Session closed the chat column is wide: the portrait grows into the
      // width the prose's measure leaves, within the shared natural frame.
      await page.getByRole("button", { name: "Session", exact: true }).click();
      await expect.poll(async () => (await image.boundingBox())?.width).toBeGreaterThan(160);
      expect((await image.boundingBox())?.width).toBeLessThanOrEqual(320);
      const column = await thread.boundingBox();
      const turn = await lastReply(page).boundingBox();
      if (!column || !turn) throw new Error("the story is not laid out");
      const expected = await thread.evaluate((node) => {
        const frame = node.querySelector<HTMLElement>('[class*="--container-script"]');
        if (!frame) throw new Error("Missing script frame");
        const style = getComputedStyle(frame);
        return (
          frame.getBoundingClientRect().width -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight)
        );
      });
      expect(turn.width).toBeCloseTo(expected, 0);
    }
    // A new pending reply takes the same-sized slot before its first streamed words.
    await chooseModel(page, "mock-stall");
    const previousWidth = (await image.boundingBox())?.width;
    await send(page, canary("next"));
    await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
    await expect(lastReply(page).locator("[data-presence] img")).toHaveCount(1);
    expect((await image.boundingBox())?.width).toBe(previousWidth);
    await expect(presence).toHaveCSS("opacity", "1");
    await expect(lastReply(page)).toHaveCSS("opacity", "1");
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(lastReply(page)).toHaveAttribute("data-status", "stopped");
  });
}

for (const { name, width, height } of [FORM_FACTORS[2]]) {
  test(`the portrait opens at full size and lays back in its place by Close, a click beside it or Escape (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const character = await characterWithArt(page);
    await openChat(page, "mock-fast");
    await chooseCharacter(page, character);

    // A CSS locator, as the modal viewer hides the rest of the page from the accessibility tree.
    const trigger = page.locator(`button[aria-label="Portrait of ${character}: show larger"]`);
    const viewer = page.getByRole("dialog", { name: `Portrait of ${character}` });
    const open = async () => {
      await trigger.click();
      await expect(viewer).toBeVisible();
      // Its place stays empty while the art is out.
      await expect(trigger).toHaveCSS("visibility", "hidden");
    };
    const closed = async () => {
      await expect(viewer).toHaveCount(0);
      await expect(trigger).toHaveCSS("visibility", "visible");
      await expect(trigger).toBeFocused();
    };

    // The art travels between its place and the viewer: one morph out, one back.
    await page.evaluate(() => {
      const record = window as unknown as { __morphs: string[] };
      record.__morphs = [];
      let last: Animation | undefined;
      const watch = () => {
        const morph = document.documentElement
          .getAnimations({ subtree: true })
          .find(
            (animation) =>
              animation.effect instanceof KeyframeEffect &&
              animation.effect.pseudoElement === "::view-transition-group(portrait-viewer)",
          );
        if (morph !== undefined && morph !== last) record.__morphs.push(morph.playState);
        last = morph;
        requestAnimationFrame(watch);
      };
      watch();
    });
    const morphs = () =>
      page.evaluate(() => (window as unknown as { __morphs: string[] }).__morphs.length);

    await open();
    await expect.poll(morphs).toBe(1);
    const full = viewer.locator('img[src*="size=full"]');
    await expect(full).toHaveJSProperty("complete", true);
    expect(await full.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    // Larger than its place, within the view.
    const box = await full.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThan(height / 2);
    expect((box?.y ?? -1) >= 0 && (box?.y ?? 0) + (box?.height ?? Infinity) <= height).toBe(true);
    // A click on the art itself keeps it open.
    await full.click();
    await expect(viewer).toBeVisible();
    await viewer.getByRole("button", { name: "Close the portrait" }).click();
    await closed();
    await expect.poll(morphs).toBe(2);

    await open();
    await page.mouse.click(4, height - 4);
    await closed();

    await open();
    await page.keyboard.press("Escape");
    await closed();

    // Session's shortcut waits while the viewer is open.
    await open();
    await page.keyboard.press("Control+.");
    await expect(page.getByRole("dialog", { name: "Session" })).toHaveCount(0);
    await expect(viewer).toBeVisible();
    await page.keyboard.press("Escape");
    await closed();
  });
}

test("an open portrait stays open, and keeps focus, when the greeting arrives beneath it (desktop)", async ({
  page,
}) => {
  const { width, height } = FORM_FACTORS[2];
  await page.setViewportSize({ width, height });
  const character = uniqueName("Wren");
  await importCards(page, [
    await pngCard("wren.png", v3({ name: character, first_mes: "The lamp turns overhead." })),
  ]);
  await openChat(page, "mock-fast");
  // The greeting waits for the whole card, the portrait only for the gallery's list: the card
  // waits until the viewer is open.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/characters/*", async (route) => {
    await held;
    await route.continue();
  });
  await chooseCharacter(page, character);
  const greeting = messages(page).first();
  const trigger = page.locator(`button[aria-label="Portrait of ${character}: show larger"]`);
  const viewer = page.getByRole("dialog", { name: `Portrait of ${character}` });
  await trigger.click();
  await expect(viewer).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.closest("[data-portrait-viewer]") != null),
    )
    .toBe(true);
  await expect(messages(page)).toHaveCount(0);
  release();
  await expect(greeting).toContainText("The lamp turns overhead.");
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(trigger).toBeFocused();
  // Once focus leaves it, it takes its place at the head of the greeting.
  await expect(greeting.locator("[data-presence]")).toHaveCount(0);
  await page.getByLabel("Message", { exact: true }).focus();
  await expect(greeting.locator("[data-presence]")).toHaveCount(1);
  await expect(page.locator("[data-presence]")).toHaveCount(1);
});

for (const { name, width, height } of [FORM_FACTORS[2]]) {
  test(`the portrait opens a lone greeting level with its first line, its text beside it (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const character = uniqueName("Wren");
    await importCards(page, [
      await pngCard("wren.png", v3({ name: character, first_mes: "The lamp turns overhead." })),
    ]);
    await openChat(page, "mock-fast");
    await chooseCharacter(page, character);
    const greeting = messages(page).first();
    await expect(greeting).toContainText("The lamp turns overhead.");
    const image = greeting.locator("[data-presence] img");
    await expect(image).toHaveJSProperty("complete", true);
    await image.evaluate((node: HTMLImageElement) => node.decode());
    await page.evaluate(() => document.fonts.ready);
    const sample = () =>
      greeting.evaluate((turn) => {
        // Query inside this evaluation: the plain-text fallback may be replaced
        // by Markdown between a locator's resolution and its evaluation.
        const node = turn.querySelector('[data-prose][data-voice="story"] p');
        const image = turn.querySelector<HTMLImageElement>("[data-presence] img");
        const range = document.createRange();
        if (node) range.selectNodeContents(node);
        const rects = Array.from(range.getClientRects(), (rect) => rect.toJSON());
        const ancestors = [];
        const animations = [];
        for (let element = node; element; element = element.parentElement) {
          const style = getComputedStyle(element);
          ancestors.push({
            tag: element.tagName,
            visibility: style.visibility,
            display: style.display,
            opacity: style.opacity,
            contentVisibility: style.contentVisibility,
          });
          for (const animation of element.getAnimations())
            if (animation.effect?.getComputedTiming().endTime !== Infinity)
              animations.push({ state: animation.playState, time: animation.currentTime });
        }
        const box = range.getBoundingClientRect();
        return {
          text: node?.textContent,
          rects,
          ancestors,
          animations,
          decoded: image?.complete && image.naturalWidth > 0,
          art: image?.getBoundingClientRect().toJSON(),
          prose: { x: box.left, y: box.top },
          ready:
            node?.isConnected &&
            rects.some((rect) => rect.width > 0 && rect.height > 0) &&
            ancestors.every(
              (style) =>
                style.display !== "none" &&
                style.visibility === "visible" &&
                Number(style.opacity) > 0 &&
                style.contentVisibility !== "hidden",
            ) &&
            animations.every((animation) => animation.state === "finished"),
        };
      });
    // Rendered text, rather than textContent or the image's network completion,
    // is the precondition. The beside/level geometry is asserted only afterwards.
    await expect.poll(async () => (await sample()).ready).toBe(true);
    const measured = await sample();
    const { art, prose } = measured;
    if (!art) throw new Error("the portrait is not laid out");
    expect(prose.x).toBeGreaterThan(art.x + art.width);
    expect(Math.abs(art.y - prose.y)).toBeLessThanOrEqual(8);
  });
}

test("the portrait moves to each new reply as it starts, and stays above an Undo (desktop)", async ({
  page,
}) => {
  const { width, height } = FORM_FACTORS[2];
  await page.setViewportSize({ width, height });
  const character = uniqueName("Wren");
  await importCards(page, [
    await pngCard("wren.png", v3({ name: character, first_mes: "The lamp turns overhead." })),
  ]);
  await openChat(page, "mock-slow");
  await chooseCharacter(page, character);
  const presence = page.locator("[data-presence]");
  await expect(messages(page).first().locator("[data-presence] img")).toHaveJSProperty(
    "complete",
    true,
  );
  await send(page, canary("in"));
  // While the reply streams the portrait already heads it, and only it.
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  await expect(lastReply(page).locator("[data-presence]")).toHaveCount(1);
  await expect(presence).toHaveCount(1);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 30_000 });
  await expect(lastReply(page).locator("[data-presence]")).toHaveCount(1);

  // The Undo a deleted alternate leaves below the reply does not take it.
  const actions = page.locator("[data-reply-actions]");
  await actions.getByRole("button", { name: "New reply" }).click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 30_000 });
  await actions.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete this alternate" }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(presence).toHaveCount(1);
  await expect(lastReply(page).locator("[data-presence]")).toHaveCount(1);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(actions.getByRole("button", { name: "More actions", exact: true })).toBeFocused();
  await expect(presence).toHaveCount(1);
});

test("a single greeting has no actions row; its own More holds Edit and Delete by keyboard", async ({
  page,
}) => {
  const character = uniqueName("Wren");
  await importCards(page, [
    await pngCard("wren.png", v3({ name: character, first_mes: "The lamp turns overhead." })),
  ]);
  await openChat(page, "mock-fast");
  await chooseCharacter(page, character);
  await expect(messages(page).first()).toContainText("The lamp turns overhead.");
  await expect(page.locator("[data-reply-actions]")).toHaveCount(0);
  const more = page.getByRole("button", { name: `More actions, ${character}'s greeting` });
  await page.getByLabel("Message", { exact: true }).focus();
  await tabTo(page, more, { backward: true });
  expect(await focusRing(more)).toBe("solid 2px");
  // Revealed by focus on fine pointers.
  await expect(more.locator("..")).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Edit", exact: true })).toBeFocused();
  await expect(page.getByRole("menuitem", { name: "Delete", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
});

test("on a short window a long greeting menu scrolls within the window, its last greeting in reach", async ({
  page,
}) => {
  const character = uniqueName("Wren");
  const greetings = Array.from({ length: 12 }, (_, at) => `Greeting line ${at + 1} by the lamp.`);
  await importCards(page, [
    await pngCard(
      "wren.png",
      v3({ name: character, first_mes: greetings[0], alternate_greetings: greetings.slice(1) }),
    ),
  ]);
  await openChat(page, "mock-fast");
  await chooseCharacter(page, character);
  const { width } = page.viewportSize() ?? FORM_FACTORS[2];
  await page.setViewportSize({ width, height: 320 });

  const trigger = page.getByRole("button", { name: "Greeting 1 of 12" });
  await trigger.click();
  const menu = page.getByRole("menu", { name: "Greetings" });
  await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.y ?? 0) + (box?.height ?? Infinity)).toBeLessThanOrEqual(320);
  await menu.getByRole("menuitemradio", { name: /line 12 by/ }).click();
  await expect(messages(page).first()).toContainText("Greeting line 12 by the lamp.");
  await expect(page.getByRole("button", { name: "Greeting 12 of 12" })).toBeVisible();
});

test("without a character the empty chat invites the first line, then offers a character, and the composer says nothing is kept", async ({
  page,
  request,
}) => {
  await createCharacterViaApi(request, `Offered ${crypto.randomUUID().slice(0, 6)}`);
  await openChat(page, "mock-fast");
  const story = page.getByRole("log", { name: "Story" });
  await expect(story.getByRole("link", { name: "Choose a character" })).toBeVisible();
  await expect(story.getByRole("button", { name: "Latest" })).toBeHidden();
  const said = await story.evaluate((node) =>
    // What the story shows: Latest waits hidden while the story is at its end.
    [...node.querySelectorAll("p, button, a")]
      .filter((element) => element.closest("[hidden]") === null)
      .map((element) => element.textContent?.trim() ?? "")
      .filter((text) => text !== ""),
  );
  expect(said).toEqual(["Write the first line, or choose a character.", "Choose a character"]);
  // The invitation is the story's voice: the reading sans.
  await expect(story.getByText("Write the first line, or choose a character.")).toHaveCSS(
    "font-family",
    /^"Atkinson Hyperlegible Next Variable"/,
  );
  // The retention note sits by the composer, just above it.
  const note = page.getByText(
    "This conversation isn't saved. Refreshing or closing this tab clears it.",
  );
  const noteBox = await note.boundingBox();
  const fieldBox = await page.getByLabel("Message", { exact: true }).locator("..").boundingBox();
  if (!noteBox || !fieldBox) throw new Error("the composer is not laid out");
  expect(fieldBox.y - (noteBox.y + noteBox.height)).toBeGreaterThanOrEqual(0);
  expect(fieldBox.y - (noteBox.y + noteBox.height)).toBeLessThanOrEqual(16);
  const message = page.getByLabel("Message", { exact: true });
  await expect(message).toHaveAttribute("placeholder", "Write the first line");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect(message).toHaveAttribute("placeholder", "Write your reply");
  await expect(note).toHaveCount(0);
});

test("Choose a character opens the gallery, where a card's Chat starts the chat, and a Session sheet does not come back over it", async ({
  page,
  request,
}) => {
  const name = uniqueName("Chosen");
  await createCharacterViaApi(request, name, { firstMessage: `${name} looks up.` });
  await page.setViewportSize({ width: 390, height: 844 });
  await openChat(page, "mock-fast");
  await page
    .getByRole("log", { name: "Story" })
    .getByRole("link", { name: "Choose a character" })
    .click();
  await expect(page.getByRole("heading", { name: /^Characters/, level: 1 })).toBeVisible();
  await page.getByRole("button", { name: `Chat with ${name}`, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
  await expect(lastReply(page)).toContainText(`${name} looks up.`);

  // Session's row leads to the gallery too; its sheet closes on the way and stays closed.
  await openSession(page);
  const sheet = page.getByRole("dialog", { name: "Session" });
  await expect(characterRow(page)).toContainText(name);
  await characterRow(page).click();
  await expect(sheet).toHaveCount(0);
  // Chat with the character already chosen goes straight back to the open chat.
  await page.getByRole("button", { name: `Chat with ${name}`, exact: true }).click();
  await expect(lastReply(page)).toContainText(`${name} looks up.`);
  await expect(sheet).toHaveCount(0);
});

test("the first run asks for a model first, in the empty story, and once it is chosen the rest stays put", async ({
  page,
}) => {
  await page.goto("/");
  const story = page.getByRole("log", { name: "Story" });
  const geometry = await story.evaluateHandle((node) => {
    const scroll = node.firstElementChild;
    if (!(scroll instanceof HTMLElement)) throw new Error("Story has no scroller");
    const samples: unknown[] = [];
    let finished = false;
    const rect = (element: Element | null | undefined) => {
      if (!element) return null;
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const label = (element: Element | null) =>
      element && `${element.tagName} ${element.getAttribute("aria-label") ?? element.className}`;
    const read = (kind: string, detail?: unknown) => {
      const invitation = [...node.querySelectorAll("p")].find((element) =>
        element.textContent?.startsWith("Write the first line, or"),
      );
      const welcome = invitation?.parentElement;
      const room = invitation?.previousElementSibling;
      const notice = node.querySelector("[data-model-notice]");
      const message = document.querySelector("[data-composer]");
      const form = message?.closest("form");
      const ancestors = [];
      for (
        let element: Element | null = invitation ?? null;
        element;
        element = element.parentElement
      ) {
        const style = getComputedStyle(element);
        ancestors.push({
          element: label(element),
          rect: rect(element),
          transform: style.transform,
          translate: style.translate,
          font: style.font,
          animations: element.getAnimations().map((animation) => ({
            name: animation instanceof CSSAnimation ? animation.animationName : animation.id,
            state: animation.playState,
            time: animation.currentTime,
            timing: animation.effect?.getComputedTiming(),
          })),
        });
      }
      const sample = {
        kind,
        detail,
        at: performance.now(),
        invitation: rect(invitation),
        scroll: {
          rect: rect(scroll),
          top: scroll.scrollTop,
          height: scroll.scrollHeight,
          client: scroll.clientHeight,
          windowY: window.scrollY,
        },
        content: rect(scroll.firstElementChild),
        welcome: rect(welcome),
        room: { rect: rect(room), min: room ? getComputedStyle(room).minHeight : null },
        notice: { rect: rect(notice), inert: notice?.hasAttribute("inert") },
        status: rect(notice?.firstElementChild),
        illustration: rect(node.querySelector("[data-illustration]")),
        gallery: rect(welcome?.querySelector('a[href="/characters"]')),
        picker: rect(node.querySelector('[role="combobox"]')),
        message: rect(message),
        composer: rect(form),
        rows: form?.parentElement
          ? [...form.parentElement.querySelectorAll("p, form > div > div")].map((element) => ({
              element: label(element),
              rect: rect(element),
              text: element.textContent?.slice(0, 180),
            }))
          : [],
        active: label(document.activeElement),
        fonts: {
          status: document.fonts.status,
          faces: [...document.fonts].map((font) => ({
            family: font.family,
            status: font.status,
          })),
        },
        images: [...document.images].map((image) => ({
          src: image.currentSrc,
          complete: image.complete,
          width: image.naturalWidth,
          rect: rect(image),
        })),
        ancestors,
      };
      if (!finished && samples.length < 800) samples.push(sample);
      return sample;
    };
    const restore: (() => void)[] = [];
    const ownTop = Object.getOwnPropertyDescriptor(scroll, "scrollTop");
    let owner: object | null = scroll;
    while (owner && !Object.getOwnPropertyDescriptor(owner, "scrollTop"))
      owner = Object.getPrototypeOf(owner);
    const top = owner && Object.getOwnPropertyDescriptor(owner, "scrollTop");
    if (!top?.get || !top.set) throw new Error("scrollTop has no native accessor");
    Object.defineProperty(scroll, "scrollTop", {
      configurable: true,
      get() {
        return top.get?.call(this);
      },
      set(value: number) {
        read("scrollTop:before", { value, stack: new Error().stack });
        top.set?.call(this, value);
        read("scrollTop:after", { value });
      },
    });
    restore.push(() => {
      if (ownTop) Object.defineProperty(scroll, "scrollTop", ownTop);
      else Reflect.deleteProperty(scroll, "scrollTop");
    });
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (options) {
      read("focus:before", { target: label(this), options });
      focus.call(this, options);
      read("focus:after", { target: label(this) });
    };
    restore.push(() => {
      HTMLElement.prototype.focus = focus;
    });
    const scrollTo = Element.prototype.scrollTo;
    Element.prototype.scrollTo = function (
      ...args: [options?: ScrollToOptions | undefined] | [number, number]
    ) {
      read("scrollTo:before", { target: label(this), args, stack: new Error().stack });
      Reflect.apply(scrollTo, this, args);
      read("scrollTo:after");
    };
    restore.push(() => {
      Element.prototype.scrollTo = scrollTo;
    });
    const intoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (options) {
      read("scrollIntoView:before", { target: label(this), options });
      intoView.call(this, options);
      read("scrollIntoView:after");
    };
    restore.push(() => {
      Element.prototype.scrollIntoView = intoView;
    });
    const event = (event: Event) =>
      read(event.type, {
        target: event.target instanceof Element ? label(event.target) : null,
        trusted: event.isTrusted,
      });
    for (const type of [
      "pointerdown",
      "click",
      "focusin",
      "scroll",
      "transitionend",
      "animationend",
    ])
      document.addEventListener(type, event, true);
    const fonts = () => read("fonts:done");
    document.fonts.addEventListener("loadingdone", fonts);
    void document.fonts.ready.then(() => read("fonts:ready"));
    let present = !!node.querySelector('[role="status"]');
    const observer = new MutationObserver(() => {
      const next = !!node.querySelector('[role="status"]:not([aria-hidden])');
      if (next !== present) {
        present = next;
        read("step:departure");
      }
    });
    observer.observe(node, { subtree: true, childList: true, attributes: true });
    let frame = 0;
    let readinessFrame = 0;
    const deadline = performance.now() + 8000;
    const sample = () => {
      read("frame");
      if (performance.now() < deadline && samples.length < 800)
        frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
    read("installed");
    return {
      read,
      ready: async () => {
        let fontsReady = false;
        let imagesReady = false;
        void document.fonts.ready.then(() => {
          fontsReady = true;
        });
        void Promise.all([...document.images].map((image) => image.decode())).then(
          () => {
            imagesReady = true;
          },
          () => {},
        );
        const deadline = performance.now() + 6000;
        let previous = "";
        return new Promise<ReturnType<typeof read>>((resolve, reject) => {
          const settled = () => {
            const current = read("readiness");
            const notice = node.querySelector<HTMLElement>("[data-model-notice]");
            // Measure the script-driven spring's full content and picker bounds in this
            // frame, allowing only subpixel rounding; finite CSS entrances must finish too.
            const entering =
              !notice ||
              notice.closest("[inert]") !== null ||
              getComputedStyle(notice).opacity !== "1" ||
              [current.status, current.picker].some(
                (box) =>
                  !box ||
                  !current.notice.rect ||
                  box.width <= 0 ||
                  box.height <= 0 ||
                  box.x < current.notice.rect.x - 0.5 ||
                  box.y < current.notice.rect.y - 0.5 ||
                  box.x + box.width > current.notice.rect.x + current.notice.rect.width + 0.5 ||
                  box.y + box.height > current.notice.rect.y + current.notice.rect.height + 0.5,
              ) ||
              node.getAnimations({ subtree: true }).some((animation) => {
                const timing = animation.effect?.getComputedTiming();
                return animation.playState === "running" && timing?.iterations !== Infinity;
              });
            const layout = JSON.stringify([
              current.invitation,
              current.scroll,
              current.content,
              current.room,
              current.gallery,
              current.composer,
              current.rows,
            ]);
            if (fontsReady && imagesReady && !entering && layout === previous) {
              resolve(read("baseline"));
              return;
            }
            previous = fontsReady && imagesReady && !entering ? layout : "";
            if (performance.now() >= deadline) {
              reject(new Error("First-run fonts, images, entrance or layout did not settle"));
              return;
            }
            readinessFrame = requestAnimationFrame(settled);
          };
          readinessFrame = requestAnimationFrame(settled);
        });
      },
      finish: () => {
        read("finally");
        finished = true;
        cancelAnimationFrame(frame);
        cancelAnimationFrame(readinessFrame);
        observer.disconnect();
        for (const type of [
          "pointerdown",
          "click",
          "focusin",
          "scroll",
          "transitionend",
          "animationend",
        ])
          document.removeEventListener(type, event, true);
        document.fonts.removeEventListener("loadingdone", fonts);
        for (const undo of restore.reverse()) undo();
        return samples;
      },
    };
  });
  try {
    const step = story.getByRole("status").filter({ hasText: "Choose a model to begin" });
    await expect(step).toBeVisible();
    // One composition: the model's step comes first, then the invitation and the character.
    // An empty library: the way forward is the gallery.
    await expect(story.getByRole("link", { name: "Create a character" })).toBeVisible();
    await expect(story.getByRole("button", { name: "Latest" })).toBeHidden();
    const said = await story.evaluate((node) =>
      // What the story shows: Latest waits hidden while the story is at its end.
      [...node.querySelectorAll("p, button, a")]
        .filter((element) => element.closest("[hidden]") === null)
        .map((element) => element.textContent?.trim() ?? "")
        .filter((text) => text !== ""),
    );
    expect(said[0]).toBe("Choose a model to begin");
    expect(said.slice(-2)).toEqual([
      "Write the first line, or choose a character.",
      "Create a character",
    ]);
    // The story holds the step, so no notice over the composer repeats it.
    await expect(page.locator("[data-model-notice]")).toHaveCount(1);
    const invitation = story.getByText("Write the first line, or choose a character.");
    // The old baseline preceded NoticeSlot's entry completion. Locator reveal then
    // changed the scroll origin before the native picker click, before any choice.
    const baseline = await geometry.evaluate((trace) => trace.ready());
    const before = await invitation.boundingBox();
    const picker = story.getByRole("combobox", { name: "Chat model", exact: true });
    await picker.click();
    await geometry.evaluate((trace) => trace.read("picker:open"));
    await page.getByRole("option", { name: "mock-fast", exact: true }).click();
    await expect(step).toHaveCount(0);
    await expect(page.getByLabel("Message", { exact: true })).toBeFocused();
    // A hidden outgoing status is absent from the role tree before its slot has left.
    await expect(page.locator("[data-model-notice]")).toHaveCount(0);
    const settled = await geometry.evaluate((trace) => trace.read("settled"));
    expect(await invitation.boundingBox()).toEqual(before);
    expect(settled.invitation).toEqual(baseline.invitation);
    expect(settled.gallery).toEqual(baseline.gallery);
    expect(settled.illustration).toEqual(baseline.illustration);
    await expect(story.getByRole("link", { name: "Create a character" })).toBeVisible();
  } finally {
    const samples = await geometry.evaluate((trace) => trace.finish());
    await test.info().attach("first-run-geometry.json", {
      body: JSON.stringify(samples),
      contentType: "application/json",
    });
    await geometry.dispose();
  }
});

test("with no characters saved, the empty story and Session both lead to the gallery", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  const story = page.getByRole("log", { name: "Story" });
  await expect(story.getByRole("link", { name: "Choose a character" })).toHaveCount(0);
  await openSession(page);
  const session = page
    .getByRole("complementary", { name: "Session" })
    .or(page.getByRole("dialog", { name: "Session" }));
  await expect(session.getByText("No characters yet. Add one in Characters.")).toBeVisible();
  await expect(session.getByRole("link", { name: "Characters", exact: true })).toHaveAttribute(
    "href",
    "/characters",
  );
  await closeSession(page);
  await story.getByRole("link", { name: "Create a character" }).click();
  await expect(page).toHaveURL(/\/characters$/);
  await expect(page.getByRole("heading", { name: "Characters", level: 1 })).toBeVisible();
});

test("a long unbroken word in the owner's line wraps inside its slip and leaves the story's width alone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const before = await lastReply(page).boundingBox();
  await send(page, "o".repeat(240));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const after = await lastReply(page).boundingBox();
  expect(after?.width).toBe(before?.width);
  const slip = await page.locator('[data-prose][data-voice="line"]').last().boundingBox();
  if (!slip || !after) throw new Error("turns are not laid out");
  expect(slip.x).toBeGreaterThan(after.x);
  expect(Math.abs(slip.x + slip.width - (after.x + after.width))).toBeLessThan(1);
  const thread = scroller(page);
  expect(await thread.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test("on a phone the story and the composer keep 20px margins", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openChat(page, "mock-long");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  const composer = await page.getByLabel("Message", { exact: true }).locator("..").boundingBox();
  expect(composer?.x).toBe(20);
  expect((composer?.x ?? 0) + (composer?.width ?? 0)).toBe(370);
  // The story starts at the leading margin; the owner's slip ends at the trailing one.
  for (const prose of await page.locator('[data-prose][data-voice="story"]').all()) {
    expect((await prose.boundingBox())?.x).toBe(20);
  }
  for (const slip of await page.locator('[data-prose][data-voice="line"]').all()) {
    const box = await slip.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBe(370);
    expect(box?.x).toBeGreaterThanOrEqual(20);
  }
});

/**
 * What the activity light shows at a moment: the mark's drip, the floating
 * portrait's rim, the last reply's hairline pass and the streamed words.
 */
async function activity(page: Page) {
  return page.evaluate(() => {
    const [drip] =
      document.querySelector(".lamplight-mark")?.getAnimations({ subtree: true }) ?? [];
    const rim = document.querySelector("[data-presence] .lamplight-rim");
    const lap = rim?.querySelector("g");
    const [lapping] = (lap?.getAnimations() ?? []).filter((a) => a instanceof CSSAnimation);
    const ring = rim?.querySelector('[data-rim="ring"]');
    const reply = [...document.querySelectorAll('[data-role="assistant"]')].at(-1);
    const pass = reply?.querySelector("[data-speaker] .lamplight-edge");
    const [passing] = pass?.getAnimations({ subtree: true }) ?? [];
    const words = [...document.querySelectorAll("[data-sd-animate]")];
    const newest = words.at(-1);
    return {
      dripRate: drip?.playbackRate,
      dripTime: Number(drip?.currentTime),
      rims: document.querySelectorAll(".lamplight-rim").length,
      rim: rim ? (rim.getAttribute("data-lamplight") ?? "idle") : null,
      lap: lapping
        ? {
            duration: lapping.effect?.getComputedTiming().duration,
            state: lapping.playState,
            shown: lap ? getComputedStyle(lap).display !== "none" : false,
          }
        : null,
      ring: ring ? Number(getComputedStyle(ring).opacity) : null,
      pass: passing
        ? {
            name: passing instanceof CSSAnimation ? passing.animationName : "",
            duration: passing.effect?.getComputedTiming().duration,
            state: passing.playState,
          }
        : null,
      words: words.length,
      newest: newest
        ? {
            name: getComputedStyle(newest).animationName,
            duration: getComputedStyle(newest).animationDuration,
          }
        : null,
    };
  });
}

/**
 * Watches the portrait's rim for its next ending and reports how it went:
 * whether the tail closed onto the head (a stroke-dasharray animation to a
 * full ring) and whether the light faded.
 */
async function watchEnding(page: Page) {
  await page.evaluate(() => {
    const rim = document.querySelector("[data-presence] .lamplight-rim");
    const store = window as unknown as { ending?: Promise<{ closed: boolean; faded: boolean }> };
    store.ending = new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (rim?.getAttribute("data-lamplight") !== "ending") return;
        observer.disconnect();
        // Once the component's effect has started the ending.
        setTimeout(() => {
          const tail = rim.querySelector('[data-rim="tail"]');
          const closed = (tail?.getAnimations() ?? []).some((animation) =>
            animation.effect instanceof KeyframeEffect
              ? animation.effect.getKeyframes().some(
                  (frame) =>
                    String(frame.strokeDasharray)
                      .match(/[\d.]+/g)
                      ?.map(Number)
                      .join() === "100,0",
                )
              : false,
          );
          const faded = (rim.querySelector("g")?.getAnimations() ?? []).some(
            (animation) => !(animation instanceof CSSAnimation),
          );
          resolve({ closed, faded });
        }, 60);
      });
      if (rim) observer.observe(rim, { attributes: true, attributeFilter: ["data-lamplight"] });
    });
  });
  return () =>
    page.evaluate(
      () => (window as unknown as { ending: Promise<{ closed: boolean; faded: boolean }> }).ending,
    );
}

test("a desktop reply lights the portrait's rim, not the hairline: its lap runs, the mark's drip quickens in place, and a finished reply closes the ring", async ({
  page,
}) => {
  await page.setViewportSize({ width: FORM_FACTORS[2].width, height: FORM_FACTORS[2].height });
  const character = await characterWithArt(page);
  await openChat(page, "mock-slow");
  await chooseCharacter(page, character);
  await expect(page.locator("[data-presence] .lamplight-rim")).toHaveCount(1);

  // At rest: the drip at its own pace, the rim dark.
  const rest = await activity(page);
  expect(rest).toMatchObject({ dripRate: 1, rims: 1, rim: "idle", ring: 0, words: 0 });

  // Listening: text in the focused composer shows a still, faint ring.
  const field = page.getByLabel("Message", { exact: true });
  const input = canary("in");
  await field.fill(input);
  await expect.poll(async () => (await activity(page)).ring).toBeCloseTo(0.25, 2);
  expect(await activity(page)).toMatchObject({ dripRate: 1, rim: "idle" });

  // In flight: one light, on the rim; the nameplate's hairline stays still.
  await field.press("Enter");
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  await expect.poll(async () => (await activity(page)).dripRate).toBeCloseTo(5 / 3, 5);
  await expect.poll(async () => (await activity(page)).words).toBeGreaterThan(0);
  await expect
    .poll(async () => (await activity(page)).newest)
    .toEqual({ name: "sd-fadeIn", duration: "0.12s" });
  const writing = await activity(page);
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  expect(writing).toMatchObject({
    rim: "busy",
    lap: { duration: 6000, state: "running", shown: true },
    pass: null,
  });
  // The rate changed without restarting the drip.
  expect(writing.dripTime).toBeGreaterThan(rest.dripTime);

  // Done: the tail closes onto the head, the ring fades, and the drip returns to rest.
  const ending = await watchEnding(page);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  expect(await ending()).toEqual({ closed: true, faded: true });
  await expect.poll(async () => (await activity(page)).rim).toBe("idle");
  const done = await activity(page);
  expect(done).toMatchObject({ dripRate: 1, words: 0, lap: { state: "paused" } });
  expect(done.dripTime).toBeGreaterThan(writing.dripTime);
  await expect(lastReply(page).locator("[data-prose]")).toHaveText(
    `Reply: ${input.replace("-in-", "-out-")}${" more".repeat(MOCK_SLOW_REPEATS)}`,
  );
});

test("Stop fades the portrait's rim without closing it", async ({ page }) => {
  await page.setViewportSize({ width: FORM_FACTORS[2].width, height: FORM_FACTORS[2].height });
  const character = await characterWithArt(page);
  await openChat(page, "mock-slow");
  await chooseCharacter(page, character);
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  await expect.poll(async () => (await activity(page)).rim).toBe("busy");
  const ending = await watchEnding(page);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "stopped");
  expect(await ending()).toEqual({ closed: false, faded: true });
  await expect.poll(async () => (await activity(page)).rim).toBe("idle");
});

test("a stopped Write for me fades the rim without closing it, though the reply shown is complete", async ({
  page,
}) => {
  await page.setViewportSize({ width: FORM_FACTORS[2].width, height: FORM_FACTORS[2].height });
  const character = await characterWithArt(page);
  await openChat(page, "mock-slow");
  await chooseCharacter(page, character);
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  await expect.poll(async () => (await activity(page)).rim).toBe("idle");
  await page.getByRole("button", { name: "Write for me" }).click();
  await expect.poll(async () => (await activity(page)).rim).toBe("busy");
  const ending = await watchEnding(page);
  await page.getByRole("button", { name: "Stop" }).click();
  expect(await ending()).toEqual({ closed: false, faded: true });
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
});

test("a tablet's floating portrait is a small frame: its rim draws 1px strokes and no bloom, unlike the desktop's", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: FORM_FACTORS[1].width, height: FORM_FACTORS[1].height });
  const character = await characterWithArt(page);
  await openChat(page, "mock-slow");
  await chooseCharacter(page, character);
  const rim = page.locator("[data-presence] .lamplight-rim");
  const strokes = () =>
    rim.evaluate((node) =>
      Object.fromEntries(
        [...node.querySelectorAll("[data-rim]")].map((stroke) => [
          stroke.getAttribute("data-rim"),
          getComputedStyle(stroke).display === "none"
            ? "none"
            : getComputedStyle(stroke).strokeWidth,
        ]),
      ),
    );
  await expect(rim).toHaveCount(1);
  expect(await strokes()).toEqual({ ring: "1px", bloom: "none", tail: "1px", head: "1px" });
  await page.setViewportSize({ width: FORM_FACTORS[2].width, height: FORM_FACTORS[2].height });
  await expect.poll(strokes).toEqual({ ring: "1.5px", bloom: "4px", tail: "1.5px", head: "2px" });
});

test("a phone reply passes a light along the nameplate's hairline and draws no rim", async ({
  page,
}) => {
  await page.setViewportSize({ width: FORM_FACTORS[0].width, height: FORM_FACTORS[0].height });
  const character = await characterWithArt(page);
  await openChat(page, "mock-slow");
  await chooseCharacter(page, character);
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  await expect
    .poll(async () => (await activity(page)).pass)
    .toEqual({ name: "lamplight-pass", duration: 3600, state: "running" });
  // Neither the band's portrait nor the header's carries a rim.
  expect(await activity(page)).toMatchObject({ rims: 0, rim: null });
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  expect((await activity(page)).pass).toBeNull();
});

test("under reduced motion a reply in flight shows a still ring with no lap, no drip and words at once; lifting it brings the drip back at the writing pace", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const character = await characterWithArt(page);
  await openChat(page, "mock-slow");
  await chooseCharacter(page, character);
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  await expect.poll(async () => (await activity(page)).ring).toBeCloseTo(0.4, 2);
  await expect.poll(async () => (await activity(page)).words).toBeGreaterThan(0);
  const writing = await activity(page);
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  expect(writing).toMatchObject({
    rim: "busy",
    // The lap is not drawn, so it does not run.
    lap: null,
    dripRate: undefined,
    newest: { name: "none" },
  });

  // Lifting the preference mid-reply brings the drip back at the writing pace, and the lap.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(async () => (await activity(page)).dripRate).toBeCloseTo(5 / 3, 5);
  const resumed = await activity(page);
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  expect(resumed.lap).toMatchObject({ state: "running", shown: true });
});

test("Continue streams on without fading the reply's earlier words out and back in", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await chooseModel(page, "mock-slow");
  await page.locator("[data-reply-actions]").getByRole("button", { name: "Continue" }).click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  await expect(lastReply(page)).toContainText("more");
  expect(await lastReply(page).locator("[data-sd-animate]").count()).toBe(0);
  await page.getByRole("button", { name: "Stop" }).click();
});

test("turns open with a visible nameplate in their own voice and carry no portrait", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const said = await messages(page).evaluateAll((turns) =>
    turns.map((turn) => {
      const speaker = turn.querySelector("[data-speaker]");
      // The name itself, without the hidden colon, drawn at full size and opacity.
      const name = speaker?.firstElementChild;
      const style = name ? getComputedStyle(name) : undefined;
      return {
        start: turn.textContent?.slice(0, turn.textContent.indexOf(": ") + 2),
        first: turn.firstElementChild === speaker,
        visible:
          name !== undefined &&
          name !== null &&
          name.getBoundingClientRect().height >= 20 &&
          style?.clipPath === "none" &&
          style.opacity === "1",
        face: style?.fontFamily.split(",")[0]?.replaceAll('"', ""),
        images: turn.querySelectorAll("img").length,
      };
    }),
  );
  expect(said).toEqual([
    { start: "You: ", first: true, visible: true, face: "Geist Variable", images: 0 },
    {
      start: "Model: ",
      first: true,
      visible: true,
      face: "Atkinson Hyperlegible Next Variable",
      images: 0,
    },
  ]);
  // Without a character there is no presence.
  await expect(page.locator("[data-presence]")).toHaveCount(0);
});

test("a nameplate passing behind Latest never covers it", async ({ page }) => {
  await openChat(page, "mock-long");
  for (const label of ["first", "second"]) {
    await send(page, canary(label));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  }
  // Scrolled up by the wheel (which lets go of the end), until the second turn's nameplate
  // sits level with Latest.
  const thread = scroller(page);
  await thread.hover();
  await page.mouse.wheel(0, -100_000);
  await expect.poll(() => thread.evaluate((node) => node.scrollTop)).toBe(0);
  const latest = page.getByRole("button", { name: "Latest" });
  await expect(latest).toBeVisible();
  const nameplate = turns(page).nth(2).locator("[data-speaker]");
  const middle = (box: { y: number; height: number } | null) =>
    (box?.y ?? Number.NaN) + (box?.height ?? 0) / 2;
  const by = middle(await nameplate.boundingBox()) - middle(await latest.boundingBox());
  await thread.evaluate((node, top) => node.scrollBy({ top }), by);
  await expect
    .poll(async () =>
      Math.abs(middle(await nameplate.boundingBox()) - middle(await latest.boundingBox())),
    )
    .toBeLessThan(4);
  // What a click at Latest's centre reaches is Latest.
  const reached = await latest.evaluate((button) => {
    const box = button.getBoundingClientRect();
    return button.contains(
      document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
    );
  });
  expect(reached).toBe(true);
});

test("a long name keeps its nameplate to two lines and still reads in full", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const name = `${uniqueName("Wren")} ${"of the Long Harbour Light ".repeat(6).trim()}`;
  await createCharacterViaApi(page.request, name, { firstMessage: "The lamp is lit." });
  await openChat(page, "mock-fast");
  await chooseCharacter(page, name);
  const nameplate = lastReply(page).locator("[data-speaker]");
  await expect(nameplate).toContainText(name);
  expect((await nameplate.boundingBox())?.height).toBeLessThanOrEqual(48);
});

test("focus in a turn lands clear of the nameplate stuck above it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 520 });
  await openChat(page, "mock-fast");
  for (const label of ["first", "second", "third"]) {
    await send(page, canary(label));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  }
  const thread = scroller(page);
  await thread.hover();
  await page.mouse.wheel(0, -100_000);
  await expect.poll(() => thread.evaluate((node) => node.scrollTop)).toBe(0);
  // The first reply 24px past the top: its nameplate sticks over its reasoning's summary.
  await thread.evaluate((node) => {
    const reply = node.querySelector('[data-role="assistant"]');
    node.scrollTop +=
      (reply?.getBoundingClientRect().top ?? 0) - node.getBoundingClientRect().top + 24;
  });
  const reply = page.locator('[data-message][data-role="assistant"]').first();
  const nameplate = reply.locator("[data-speaker]");
  const summary = reply.locator("summary");
  const below = async () => {
    const box = await nameplate.boundingBox();
    return (box?.y ?? Number.NaN) + (box?.height ?? 0);
  };
  expect((await summary.boundingBox())?.y).toBeLessThan(await below());
  await summary.focus();
  await expect
    .poll(async () => ((await summary.boundingBox())?.y ?? Number.NaN) - (await below()))
    .toBeGreaterThanOrEqual(0);
});

test("on a wide window the character's prose keeps to its measure, and the portrait takes the width it leaves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = await characterInColour(page, "Measure", [120, 110, 140]);
  await openChat(page, "mock-long");
  await chooseCharacter(page, name);
  // The docked Session closed, so the chat column takes the window.
  const session = page.getByRole("button", { name: "Session", exact: true });
  if ((await session.getAttribute("aria-pressed")) === "true") await session.click();
  for (const label of ["first", "second"]) {
    await send(page, canary(label));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  }
  const laid = await page.evaluate(() => {
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const story = document.querySelector("[data-presence]")?.parentElement?.closest(".flow-root");
    const prose = [...document.querySelectorAll('[data-role="assistant"] .prose-turn')].map(
      (element) => element.getBoundingClientRect(),
    );
    const portrait = document.querySelector("[data-presence]")?.getBoundingClientRect();
    const leaf = document
      .querySelector('[data-presence] button[aria-label$=": show larger"]')
      ?.getBoundingClientRect();
    return {
      measure:
        Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--container-story"),
        ) * rem,
      story: story?.getBoundingClientRect().width ?? 0,
      widest: Math.max(...prose.map((box) => box.width)),
      latestLeft: prose.at(-1)?.left ?? 0,
      portraitRight: portrait?.right ?? Number.NaN,
      portraitWidth: portrait?.width ?? 0,
      minimum: 10 * rem,
      leafHeight: leaf?.height ?? Number.NaN,
      window: innerHeight,
    };
  });
  // No reply's prose runs past the measure, though the story is wider.
  expect(laid.story).toBeGreaterThan(laid.measure + laid.portraitWidth);
  expect(laid.widest).toBeLessThanOrEqual(laid.measure + 0.5);
  // The portrait grew past its narrowest column, and the latest reply keeps a column beside it.
  expect(laid.portraitWidth).toBeGreaterThan(laid.minimum);
  expect(laid.latestLeft).toBeGreaterThan(laid.portraitRight);
  // It is never taller than about half the window, so a short reply stays in view beside it.
  expect(laid.leafHeight).toBeLessThanOrEqual(0.46 * laid.window + 1);
});

test("while a character's nameplate shows in the story, stuck or not, the header's title gives way and stays the heading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  const name = uniqueName("Plate");
  await createCharacterViaApi(page.request, name);
  await openChat(page, "mock-long");
  await chooseCharacter(page, name);
  const title = page.getByRole("heading", { level: 1, name });
  // No greeting: nothing in the story names her yet, so the header does.
  await expect(title).toHaveCSS("opacity", "1");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  const thread = scroller(page);
  // Wheel input cancels the scroll owner's in-flight follow before reading from the top.
  await thread.hover();
  await page.mouse.wheel(0, -100_000);
  await expect.poll(() => thread.evaluate((node) => node.scrollTop)).toBe(0);
  // Her reply's nameplate in view, not stuck: the title still gives way.
  await expect(title).toHaveCSS("opacity", "0");
  // The reply 80px past the top: its nameplate sticks under the header.
  await thread.evaluate((node) => {
    const reply = node.querySelector('[data-role="assistant"]');
    node.scrollTop +=
      (reply?.getBoundingClientRect().top ?? 0) - node.getBoundingClientRect().top + 80;
  });
  await expect(title).toHaveCSS("opacity", "0");
  await expect(title).toHaveAccessibleName(name);
});

test("on a phone a turn's More sits in its nameplate's row and opens the same menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openChat(page, "mock-fast");
  for (const label of ["first", "second"]) {
    await send(page, canary(label));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  }
  for (const [turn, label] of [
    [turns(page).nth(0), "More actions, your message"],
    [turns(page).nth(1), "More actions, Model's reply"],
  ] as const) {
    const plate = await turn.locator("[data-speaker]").boundingBox();
    const more = turn.locator("[data-speaker]").getByRole("button", { name: label });
    await expect(more).toBeVisible();
    const box = await more.boundingBox();
    if (!plate || !box) throw new Error("the nameplate is not laid out");
    // In the row: centred on the name's line, at the row's end.
    expect(Math.abs(box.y + box.height / 2 - (plate.y + plate.height / 2))).toBeLessThan(2);
    expect(Math.abs(box.x + box.width - (plate.x + plate.width))).toBeLessThan(8);
    // No row of its own after the turn: the prose ends it.
    await expect(
      turn.locator(":scope > :last-child").getByRole("button", { name: label }),
    ).toHaveCount(0);
  }
  // The latest reply's More stays in its own row of actions, not in the nameplate.
  await expect(lastReply(page).locator("[data-speaker]").getByRole("button")).toBeHidden();
  // The same menu, by keyboard too.
  const more = turns(page).nth(0).getByRole("button", { name: "More actions, your message" });
  await more.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["Edit", "Delete", "Delete from here"]);
  await menu.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Edit your message" })).toBeFocused();
});

test("on a phone the chat menu holds Prompt and Clear chat, and both work", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openChat(page, "mock-fast");
  const header = page.locator("header");
  // The header keeps the name and Session; the rest is in the menu.
  await expect(header.getByRole("button", { name: "Prompt", exact: true })).toHaveCount(0);
  await expect(header.getByRole("button", { name: "Clear chat" })).toHaveCount(0);
  await expect(header.getByRole("button", { name: "Session", exact: true })).toBeVisible();
  const menuButton = chatMenuButton(page);
  await menuButton.click();
  const menu = page.getByRole("menu", { name: "Chat actions" });
  // Nothing written yet: Clear is there, disabled, as the header's is.
  await expect(menu.getByRole("menuitem", { name: "Session", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Clear chat" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(menuButton).toBeFocused();

  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await headerAction(page, "Prompt");
  const inspector = page.getByRole("dialog", { name: "Prompt" });
  await expect(inspector).toBeVisible();
  await inspector.getByRole("button", { name: "Close prompt" }).click();
  await expect(inspector).toHaveCount(0);

  await clearChat(page);
  await expect(messages(page)).toHaveCount(0);
});

test("a single reply shows no pager, and Edit and Delete are reachable through More by keyboard", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const row = page.locator("[data-reply-actions]");
  await expect(row.getByRole("group", { name: "Replies" })).toHaveCount(0);
  await expect(row.getByRole("button")).toHaveText(["New reply", "Continue", ""]);
  const story = page.getByRole("log", { name: "Story" });
  for (const action of ["Edit", "Delete"]) {
    await expect(story.getByRole("button", { name: action, exact: true })).toHaveCount(0);
  }

  // Edit: Tab to More, open it, and the first item is Edit.
  const more = row.getByRole("button", { name: "More actions" });
  await page.getByLabel("Message", { exact: true }).focus();
  await tabTo(page, more, { backward: true });
  expect(await focusRing(more)).toBe("solid 2px");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Edit", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  const field = page.getByRole("textbox", { name: /^Edit .*'s reply$/ });
  await expect(field).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();

  // Delete: down the menu by arrow keys.
  await page.keyboard.press("Enter");
  const remove = page.getByRole("menuitem", { name: "Delete", exact: true });
  await expect(page.getByRole("menuitem", { name: "Edit", exact: true })).toBeFocused();
  for (
    let step = 0;
    step < 6 && !(await remove.evaluate((node) => node === document.activeElement));
    step++
  ) {
    await page.keyboard.press("ArrowDown");
  }
  await expect(remove).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "reply was deleted" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toBeFocused();
});

test("no serious accessibility issues across desktop and phone schemes", async ({ page }) => {
  await openChat(page, "mock-hostile");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await page.getByLabel("Message", { exact: true }).fill(canary("draft"));
  for (const { width, height, scheme } of [
    { width: 1440, height: 900, scheme: "light" },
    { width: 1440, height: 900, scheme: "dark" },
    { width: 390, height: 844, scheme: "dark" },
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    // Measure settled colors, not a crossfade in progress.
    await expect
      .poll(() =>
        page.evaluate(
          () => document.getAnimations().filter((a) => a instanceof CSSTransition).length,
        ),
      )
      .toBe(0);

    const { violations } = await new AxeBuilder({ page }).analyze();
    const serious = violations
      .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      .map(
        (violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(", ")}`,
      );
    expect(serious).toEqual([]);
  }
  await clearChat(page);
});

test("the header shows no meter figures while the window has room, and keeps its actions in place", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  const more = chatMenuButton(page);
  const figures = page.locator("header [data-meter-figures]");
  // At rest only the actions show, each with its word; the figures keep their room, hidden, before them.
  await expect(figures).toBeHidden();
  await expect(page.locator("header")).not.toContainText(" of ", { useInnerText: true });
  const session = page.getByRole("button", { name: "Session", exact: true });
  for (const [action, word] of [
    [page.getByRole("button", { name: "Events", exact: true }), "Events"],
    [more, "More"],
    [session, "Session"],
  ] as const)
    await expect(action).toHaveText(word);
  await page.evaluate(() => document.fonts.ready);
  const before = await more.boundingBox();
  const events = await page.getByRole("button", { name: "Events", exact: true }).boundingBox();
  // Events, More and Session are one group, 4px apart.
  expect((before?.x ?? 0) - ((events?.x ?? 0) + (events?.width ?? 0))).toBe(4);
  const sessionBox = await session.boundingBox();
  expect((sessionBox?.x ?? 0) - ((before?.x ?? 0) + (before?.width ?? 0))).toBe(4);
  // Open, Session shows its pressed ground; found by CSS, since an open sheet hides the header
  // from the accessibility tree.
  const toggle = page.locator("header button[aria-pressed]");
  const ground = () => toggle.evaluate((node) => getComputedStyle(node).backgroundColor);
  const rest = await ground();
  await session.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(0, 0);
  await expect.poll(ground).not.toBe(rest);
  await closeSession(page);
  if ((await toggle.getAttribute("aria-pressed")) === "true") await session.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await send(page, `${"word ".repeat(1_100)}${canary("in")}`);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect(figures).toBeHidden();
  expect(await more.boundingBox()).toEqual(before);
  // Prompt in the menu always carries the figures.
  await more.click();
  await expect(page.getByRole("menuitem", { name: "Prompt" })).toContainText(/\d+K? of 131K/);
});

test("the header names the character beside a docked Session once their nameplate is out of view", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = uniqueName("Mara Voss");
  await createCharacterViaApi(request, name, { firstMessage: "At the wheel." });
  await openChat(page, "mock-long");
  await chooseCharacter(page, name);
  await send(page, "Tell me everything.");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await page.getByRole("button", { name: "Session", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Session" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const title = page.locator("header").getByRole("heading", { level: 1 });
  const roomFor = await title.evaluate((node) => {
    const probe = document.createElement("canvas").getContext("2d");
    if (probe === null) return 0;
    probe.font = getComputedStyle(node).font;
    return node.clientWidth / probe.measureText("Mara Voss").width;
  });
  expect(roomFor).toBeGreaterThanOrEqual(1);
});

test("reduced motion switched on under an open sheet stops reordered rows from gliding", async ({
  page,
  request,
}) => {
  const id = await createCharacterViaApi(request, `Glide ${crypto.randomUUID().slice(0, 6)}`, {
    firstMessage: "Opening.",
    alternateGreetings: ["One", "Two"],
  });
  await page.goto(`/characters/${id}`);
  await page.getByRole("button", { name: /^Alternate 2:/ }).click();
  // The preference changes while the sheet stays open.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Move Alternate 2 earlier" }).click();
  // A glide would still be moving the row a frame later (a 240 ms spring).
  const transforms = await page.evaluate(
    () =>
      new Promise<string[]>((resolve) =>
        requestAnimationFrame(() =>
          resolve(
            [...document.querySelectorAll<HTMLElement>("[data-key]")].map(
              (row) => row.style.transform,
            ),
          ),
        ),
      ),
  );
  expect(transforms.every((transform) => transform === "" || transform === "none")).toBe(true);
});

/** A native book with placement, timing, matching and recursion settings. */
const WORLD_INFO_BOOK = {
  scanDepth: 4,
  entries: [
    loreEntry({
      comment: "The Grey Lantern",
      keys: ["lantern", "lamp"],
      secondaryKeys: ["storm", "/(?<=old )squall/"],
      selective: true,
      content: "The lamp {{char}} trims by hand is older than the tower.",
      insertionOrder: 40,
      settings: {
        placement: "after",
        logic: "andAll",
        sticky: 3,
        cooldown: 2,
        delay: 4,
        scanDepth: 6,
        caseSensitive: true,
        wholeWords: false,
        probability: 50,
        useProbability: true,
      },
    }),
    loreEntry({ comment: "The harbour", keys: ["harbour"], insertionOrder: 60 }),
    loreEntry({ comment: "Keeper's log", keys: ["log"], settings: { placement: "examplesTop" } }),
    loreEntry({ comment: "Fog manner", keys: ["fog"], settings: { placement: "anBottom" } }),
    loreEntry({
      comment: "Gull omen",
      keys: ["gull"],
      settings: { placement: "depth", depth: 4, role: "system", recursiveOnly: true, sticky: 2 },
    }),
    loreEntry({ comment: "Wreck notes", keys: ["wreck"], enabled: false }),
    loreEntry({
      comment: "Contradiction",
      keys: ["rope"],
      enabled: false,
      settings: { excludeRecursion: true, recursiveOnly: true },
    }),
  ],
};

test("the lorebook's native controls fit and pass axe on desktop light and phone dark", async ({
  page,
}) => {
  const layouts = [
    { width: 1440, height: 900, scheme: "light" },
    { width: 390, height: 844, scheme: "dark" },
  ] as const;
  const checkLayouts = async () => {
    for (const { width, height, scheme } of layouts) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await expectNoOverflow(page);
      expect(await seriousAxeViolations(page)).toEqual([]);
    }
  };
  const id = await createCharacterViaApi(page.request, `World ${crypto.randomUUID().slice(0, 6)}`);
  await setLorebookViaApi(page.request, id, WORLD_INFO_BOOK);

  // The list with every group.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/characters/${id}/lorebook`);
  const list = page.getByRole("list", { name: "Entries in prompt order" });
  await expect(list.getByRole("button", { name: "Edit Wreck notes" })).toBeVisible();
  await checkLayouts();

  // The editor with every row open.
  await page.setViewportSize({ width: 1440, height: 900 });
  await list.getByRole("button", { name: "Edit The Grey Lantern" }).click();
  for (const row of ["Placement and order", "Timing", "Chaining", "Matching"]) {
    const button = page.getByRole("button", { name: new RegExp(`^${row}: `) });
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
  }
  await expect(
    page.getByRole("region", { name: "The Grey Lantern" }).getByRole("textbox", {
      name: "Scan depth",
    }),
  ).toBeVisible();
  await checkLayouts();

  // An in-chat entry reveals depth and role.
  await page.getByRole("button", { name: "Entries", exact: true }).click();
  await list.getByRole("button", { name: "Edit Gull omen" }).click();
  await page.getByRole("button", { name: /^Placement and order: / }).click();
  await expect(page.getByRole("combobox", { name: "Role" })).toBeVisible();
  await checkLayouts();
});

/** A book whose first send explains every kind of line the inspector's lorebook section has. */
const INSPECTED_BOOK = {
  scanDepth: 1,
  recursiveScanning: true,
  entries: [
    loreEntry({
      comment: "The Grey Lantern and the long habit of trimming it before the storm comes in",
      keys: ["lantern"],
      secondaryKeys: ["storm", "squall"],
      selective: true,
      content: "The lamp is trimmed nightly.",
      settings: { logic: "andAll", sticky: 4 },
    }),
    loreEntry({ comment: "Lamp room", keys: ["lamp"], content: "Lamp room lore." }),
    loreEntry({
      comment: "Gull omen",
      keys: ["gull"],
      content: "Gull omen lore.",
      settings: { placement: "depth", depth: 1, role: "system" },
    }),
    loreEntry({
      comment: "Harbour without weather",
      keys: ["harbour"],
      secondaryKeys: ["fog", "sleet"],
      selective: true,
      content: "Harbour lore.",
      settings: { logic: "notAny" },
    }),
    loreEntry({
      comment: "Wreck",
      keys: ["wreck"],
      content: "Wreck lore.",
      settings: { delay: 4 },
    }),
    loreEntry({
      comment: "Rope",
      keys: ["rope"],
      secondaryKeys: ["storm"],
      selective: true,
      content: "Rope lore.",
      settings: { logic: "notAny" },
    }),
  ],
};

test("the inspector's lorebook lines wrap, fit and pass axe on desktop light and phone dark", async ({
  page,
}) => {
  const character = `Inspected ${crypto.randomUUID().slice(0, 6)}`;
  const id = await createCharacterViaApi(page.request, character);
  await setLorebookViaApi(page.request, id, INSPECTED_BOOK);
  await openChat(page, "mock-fast");
  await chooseCharacter(page, character);
  await send(
    page,
    `The lantern in the storm and squall, a gull, a wreck, a rope, the harbour ${canary("in")}`,
  );
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");

  await headerAction(page, "Prompt");
  const dialog = page.getByRole("dialog", { name: "Prompt" });
  const section = dialog.getByRole("region", { name: "Lorebook" });
  await expect(section).toContainText("with storm and squall");
  await expect(section).toContainText("matched harbour, without fog or sleet");
  await section.getByRole("button", { name: /^Other entries/ }).click();
  await expect(section).toContainText("Wreck, until 4 messages");
  await dialog.getByRole("button", { name: /Chat history/ }).click();
  await expect(
    dialog.getByRole("list", { name: "Chat history as sent" }).getByText(/^Lorebook, in the chat/),
  ).toBeVisible();
  for (const { width, height, scheme } of [
    { width: 1440, height: 900, scheme: "light" },
    { width: 390, height: 844, scheme: "dark" },
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    // The reason wraps under the title; nothing is cut off.
    const clipped = await section
      .getByRole("list", { name: "Lorebook entries sent" })
      .locator("li > span > span:last-child")
      .evaluateAll(
        (lines) => lines.filter((line) => line.scrollWidth > line.clientWidth + 1).length,
      );
    expect(clipped).toBe(0);
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  }
});

test("reduced motion keeps the lorebook's rows to fades", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const id = await createCharacterViaApi(page.request, `Still ${crypto.randomUUID().slice(0, 6)}`);
  await setLorebookViaApi(page.request, id, WORLD_INFO_BOOK);
  await page.goto(`/characters/${id}/lorebook?entry=0`);
  const button = page.getByRole("button", { name: /^Placement and order: / });
  await button.click();
  const motion = await button.evaluate((node) => {
    const panel = document.getElementById(node.getAttribute("aria-controls") ?? "");
    const chevron = node.querySelector("svg");
    const thumb = document.querySelector('[data-slot="switch-thumb"]');
    return {
      panel: panel ? getComputedStyle(panel).transitionProperty : "missing",
      chevron: chevron ? getComputedStyle(chevron).transitionProperty : "missing",
      thumb: thumb ? getComputedStyle(thumb).transitionProperty : "missing",
    };
  });
  expect(motion).toEqual({ panel: "opacity", chevron: "none", thumb: "background-color" });
});

/** How `property` transitions on `node` now: its duration in seconds and its curve. */
const transitionOf = (target: Locator, property: string) =>
  target.evaluate((node, property) => {
    const style = getComputedStyle(node);
    const properties = style.transitionProperty.split(", ");
    const durations = style.transitionDuration.split(", ");
    const curves = style.transitionTimingFunction.split(/, (?![^(]*\))/);
    const at = properties.indexOf(property);
    return at === -1
      ? null
      : {
          duration: Number.parseFloat(durations[at % durations.length] ?? "0"),
          curve: curves[at % curves.length],
        };
  }, property);

const tokenSeconds = (page: Page, token: string) =>
  page.evaluate((token) => {
    const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    return Number.parseFloat(value) / (value.endsWith("ms") ? 1000 : 1);
  }, token);

test("hovered rows ease their ground on the tint timing, and a palette tile presses and springs back", async ({
  page,
}) => {
  const character = uniqueName("Hover");
  const characterId = await createCharacterViaApi(page.request, character, {
    firstMessage: "Opening.",
    alternateGreetings: ["One"],
  });
  const book = uniqueName("Hover lore");
  await createLorebookViaApi(page.request, book);
  await page.goto(`/characters/${characterId}`);
  const tint = await tokenSeconds(page, "--duration-tint");
  expect(tint).toBeGreaterThan(0);

  // A greetings row.
  const greeting = page.getByRole("button", { name: /^Alternate 1:/ });
  await greeting.hover();
  expect(await transitionOf(greeting, "background-color")).toMatchObject({ duration: tint });

  // The explicit Link action in the character's single-add picker.
  await page.locator("#s-lorebook").getByRole("button", { name: "Link a lorebook" }).click();
  const label = page.getByRole("button", { name: `Link ${book}`, exact: true });
  await label.hover();
  expect(await transitionOf(label, "background-color")).toMatchObject({ duration: tint });
  await page.keyboard.press("Escape");

  // A palette tile, pressed and let go away from it so the setting stays.
  await page.goto("/settings");
  const tile = page
    .getByRole("radiogroup", { name: "Palette", exact: true })
    .locator("label")
    .first();
  const pressScale = await page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--press-scale")),
  );
  // Its edge, ground and ring ease on the tint timing, as a button's colours do.
  for (const property of ["background-color", "border-color", "box-shadow"]) {
    expect((await transitionOf(tile, property))?.duration).toBe(tint);
  }
  await tile.hover();
  await page.mouse.down();
  await expect
    .poll(() => tile.evaluate((node) => Number.parseFloat(getComputedStyle(node).scale)))
    .toBe(pressScale);
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await expect.poll(() => tile.evaluate((node) => getComputedStyle(node).scale)).toBe("none");
  // Let go, it springs back on the release timing.
  const release = await transitionOf(tile, "scale");
  expect(release?.duration).toBe(await tokenSeconds(page, "--duration-release"));
  expect(release?.curve).toMatch(/^linear\(/);
});

/** A PNG of one solid colour, built in memory. */
function solidPng([r, g, b]: readonly [number, number, number], width = 60, height = 90): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const row = Buffer.concat([
    Buffer.of(0),
    Buffer.alloc(width * 3).map((_, i) => [r, g, b][i % 3] ?? 0),
  ]);
  const rows = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", new Uint8Array()),
  ]);
}

/** A character with a portrait of one colour, given through the portrait upload. */
async function characterInColour(page: Page, base: string, rgb: readonly [number, number, number]) {
  const name = uniqueName(base);
  const id = await createCharacterViaApi(page.request, name);
  await setPortraitViaApi(page.request, id, solidPng(rgb));
  return name;
}

/**
 * The room as it settles: whether the root carries the atmosphere, its canvas
 * in OKLCH beside the palette's own, and the contrast of ink on it.
 */
async function room(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.getAnimations().length))
    .toBe(0);
  return page.evaluate(() => {
    const resolve = (color: string) => {
      const probe = document.createElement("span");
      probe.style.color = color;
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value.match(/-?[\d.]+(e-?\d+)?/g)?.map(Number) ?? [];
    };
    const root = document.documentElement;
    const canvas = getComputedStyle(root).backgroundColor;
    const [l = 0, , h = 0] = resolve(`oklch(from ${canvas} l c h)`);
    const [l0 = 0] = resolve("oklch(from var(--canvas-base) l c h)");
    const luminance = (color: string) => {
      const [r = 0, g = 0, b = 0] = resolve(`color(from ${color} srgb r g b)`).map((v) =>
        v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [ink, ground] = [luminance("var(--ink)"), luminance(canvas)];
    const bytes = (color: string) =>
      resolve(`color(from ${color} srgb r g b)`).map((v) => Math.round(v * 255));
    const own = bytes("var(--canvas-base)");
    const hue = Number.parseFloat(root.style.getPropertyValue("--tint-h"));
    return {
      atmosphere: root.dataset.atmosphere !== undefined,
      tinted: bytes(canvas).join() !== own.join(),
      lightness: l - l0,
      // How far the canvas moved, summed over its three channels of 255.
      shift: bytes(canvas).reduce((sum, v, i) => sum + Math.abs(v - (own[i] ?? 0)), 0),
      // Degrees between the canvas's hue and the portrait's.
      towardPortrait: Math.abs(((((h - hue) % 360) + 540) % 360) - 180),
      contrast: (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05),
      hue: root.style.getPropertyValue("--tint-h"),
    };
  });
}

test("the room takes the portrait's hue, keeps its lightness and keeps the hue in memory across schemes", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ colorScheme: "light" });
  const [warm, cool, grey] = await Promise.all([
    characterInColour(page, "Ember", [190, 60, 40]),
    characterInColour(page, "Tide", [30, 130, 210]),
    characterInColour(page, "Ash", [128, 128, 128]),
  ]);
  await patchSettings(page.request, { atmosphere: true });
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await openChat(page, "mock-fast");
  const root = page.locator("html");
  const untinted = { atmosphere: false, tinted: false };

  // No character: the palette's own room.
  expect(await room(page)).toMatchObject(untinted);

  const seen: string[] = [];
  for (const name of [warm, cool]) {
    const before = await root.evaluate((node) => node.style.getPropertyValue("--tint-h"));
    await chooseCharacter(page, name);
    await expect(root).toHaveAttribute("data-atmosphere", "");
    await expect
      .poll(() => root.evaluate((node) => node.style.getPropertyValue("--tint-h")))
      .not.toBe(before);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      // The strength follows the scheme a render later, then fades to it: read until it has settled.
      await expect(async () => {
        const tinted = await room(page);
        expect(tinted).toMatchObject({ atmosphere: true, tinted: true });
        expect(Math.abs(tinted.lightness)).toBeLessThan(0.005);
        // Plain to see, even where the portrait's blue meets the palette's.
        expect(tinted.shift).toBeGreaterThanOrEqual(6);
        expect(tinted.towardPortrait).toBeLessThan(45);
        expect(tinted.contrast).toBeGreaterThanOrEqual(7);
        seen.push(tinted.hue);
      }).toPass({ timeout: 10_000 });
    }
    await page.emulateMedia({ colorScheme: "light" });
  }

  // Leaving the chat fades the room back; returning brings the tint again.
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Characters" })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Characters" })).toBeVisible();
  await expect(root).not.toHaveAttribute("data-atmosphere");
  expect(await room(page)).toMatchObject(untinted);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Chat" }).click();
  await expect(root).toHaveAttribute("data-atmosphere", "");
  expect(await room(page)).toMatchObject({ atmosphere: true, tinted: true });

  // A grey portrait and No character leave the room untinted.
  await chooseCharacter(page, grey);
  await expect(root).not.toHaveAttribute("data-atmosphere");
  expect(await room(page)).toMatchObject(untinted);
  await chooseCharacter(page, cool);
  await expect(root).toHaveAttribute("data-atmosphere", "");
  await chooseCharacter(page, "No character");
  await expect(root).not.toHaveAttribute("data-atmosphere");
  expect(await room(page)).toMatchObject(untinted);

  // The hue was never written anywhere the browser keeps or sends.
  const kept = JSON.stringify(await browserStorage(page));
  // Built assets are named after their modules (an `atmosphere-*.js` chunk), not by the room.
  const sent = requests.filter((url) => !new URL(url).pathname.startsWith("/assets/")).join("\n");
  expect(seen.every((hue) => hue !== "")).toBe(true);
  for (const value of [...seen, "tint", "atmosphere"]) {
    expect(kept).not.toContain(value);
    expect(sent).not.toContain(value);
  }
});

test("Atmosphere starts off, Settings turns it on and off, and a neutral palette takes the portrait's hue", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ colorScheme: "dark" });
  // A palette of pure greys: no hue of its own for the tint to keep.
  const scheme = (ground: string, ink: string) =>
    Object.fromEntries(PALETTE_ROLES.map((role) => [role, role === "ink" ? ink : ground]));
  const light = scheme("#eeeeee", "#111111");
  const dark = scheme("#111111", "#eeeeee");
  const saved = await page.request.post("/api/palettes/1", {
    headers: unsafe(),
    data: {
      name: uniqueName("Greys"),
      base: "tokyo-night",
      light,
      dark,
      origin: { light, dark },
      handSet: { light: [], dark: [] },
    },
  });
  expect(saved.status()).toBe(200);
  await patchSettings(page.request, { palette: "custom-1" });
  const cool = await characterInColour(page, "Tide", [30, 130, 210]);
  const root = page.locator("html");
  const atmosphere = page.getByRole("switch", { name: "Atmosphere", exact: true });
  // In-app navigation keeps the tab's memory, the portrait's pixels included.
  const toSettings = async () => {
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Settings" })
      .click();
    await expect(atmosphere).toBeVisible();
  };
  const toChat = async () => {
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Chat" })
      .click();
    await expect(page.getByRole("button", { name: `Portrait of ${cool}` })).toBeVisible();
  };

  await openChat(page, "mock-fast");
  await chooseCharacter(page, cool);
  await toSettings();
  await expect(atmosphere).toHaveAccessibleDescription(
    "The chat's background leans faintly toward the character portrait's colour.",
  );
  // Off by default.
  await expect(atmosphere).not.toBeChecked();
  await atmosphere.click();
  await expect(atmosphere).toBeChecked();
  await toChat();
  await expect(root).toHaveAttribute("data-atmosphere", "");
  const tinted = await room(page);
  expect(tinted).toMatchObject({ atmosphere: true, tinted: true });
  // The grey's restated hue is rounding noise; the lean carries the portrait's own hue.
  const canvasHue = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = `oklch(from ${getComputedStyle(document.documentElement).backgroundColor} l c h)`;
    document.body.append(probe);
    const hue = Number(getComputedStyle(probe).color.match(/-?[\d.]+/g)?.[2]);
    probe.remove();
    return hue;
  });
  const portraitHue = Number(tinted.hue);
  expect(Math.abs(((canvasHue - portraitHue + 540) % 360) - 180)).toBeLessThan(2);

  // Off again: the portrait's pixels are held in memory now, so a room that
  // ignored the setting would lean again on the chat's first frame.
  await toSettings();
  await atmosphere.click();
  await expect(atmosphere).not.toBeChecked();
  await toChat();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await expect(root).not.toHaveAttribute("data-atmosphere");
  expect(await room(page)).toMatchObject({ atmosphere: false, tinted: false });
});

/**
 * Core's floors with each role as the custom property the page resolves: an
 * ink as the palette sets it, a ground as the page draws it, under any tint.
 */
const PAGE_FLOORS = CONTRAST_FLOORS.map(({ role, grounds, floor }) => ({
  token: paletteProperty(role),
  grounds: grounds.map((ground) => ({ token: `--${ground.role}`, wash: ground.wash })),
  floor,
  role,
}));

test("every palette keeps its text readable in light and dark, under the strongest tint of any hue", async ({
  page,
}) => {
  await page.goto("/settings");
  const swatches = page
    .getByRole("radiogroup", { name: "Palette", exact: true })
    .locator("[data-palette]");
  // Each swatch's day and night halves carry its palette.
  await expect(swatches).toHaveCount(12);
  const ids = await swatches.evaluateAll((all) => [
    ...new Set(all.map((half) => half.getAttribute("data-palette"))),
  ]);
  expect(ids).toHaveLength(6);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const canvases = new Set<string>();
    for (const id of ids) {
      // Only the root's attribute, never the saved setting, which other tests share.
      const { canvas, lowest, tinted } = await page.evaluate(
        ({ id, floors, wash, cap }) => {
          const root = document.documentElement;
          root.style.transition = "none";
          delete root.dataset.atmosphere;
          if (id === "tokyo-night") delete root.dataset.palette;
          else if (id !== null) root.dataset.palette = id;
          // Every colour as `color(srgb r g b)`, channels 0 to 1, whatever its own form.
          const srgb = (color: string) => {
            const probe = document.createElement("span");
            probe.style.color = `color(from ${color} srgb r g b)`;
            document.body.append(probe);
            const value = getComputedStyle(probe).color;
            probe.remove();
            return (value.match(/-?[\d.]+(e-?\d+)?/g) ?? []).slice(0, 3).map(Number);
          };
          const luminance = (color: string) => {
            const [r = 0, g = 0, b = 0] = srgb(color).map((c) =>
              c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
            );
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const measure = (name: string) =>
            floors.map(({ token, grounds, floor, role }) => {
              const ink = luminance(`var(${token})`);
              const least = Math.min(
                ...grounds.map((ground) => {
                  const under = ground.wash
                    ? `color-mix(in srgb, var(${token}) ${wash}%, var(${ground.token}))`
                    : `var(${ground.token})`;
                  const back = luminance(under);
                  return (Math.max(ink, back) + 0.05) / (Math.min(ink, back) + 0.05);
                }),
              );
              return { token: `${role}${name}`, least, floor };
            });
          const lowest = measure("");
          root.dataset.atmosphere = "";
          root.style.setProperty("--tint-mix", `${cap}%`);
          for (let hue = 0; hue < 360; hue += 30) {
            root.style.setProperty("--tint-h", String(hue));
            lowest.push(...measure(` at hue ${hue}`));
          }
          const tinted = srgb("var(--canvas)").join() !== srgb("var(--canvas-base)").join();
          return { canvas: srgb("var(--canvas-base)").join(), lowest, tinted };
        },
        { id, floors: PAGE_FLOORS, wash: WASH_OPACITY * 100, cap: TINT_CAP[scheme] },
      );
      // The sweep read what the page draws, not the palette under it.
      expect(tinted, `${id} ${scheme}`).toBe(true);
      for (const { token, least, floor } of lowest) {
        expect(least, `${id} ${scheme}: ${token}`).toBeGreaterThanOrEqual(floor);
      }
      canvases.add(canvas);
    }
    // Each palette applied its own colours, rather than falling back to the default's.
    expect(canvases.size).toBe(ids.length);
  }
});

/** A locator's left and right edges, inside its padding when `content` is set. */
const edges = (target: Locator, content = false) =>
  target.evaluate((el, inner) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const left = inner ? Number.parseFloat(style.paddingLeft) : 0;
    const right = inner ? Number.parseFloat(style.paddingRight) : 0;
    return { left: box.left + left, right: box.right - right };
  }, content);

/**
 * A scroller holds its content: it does not scroll sideways, and nothing in
 * it reaches past its own right edge or the window's. The shell clips what
 * overflows, so the document never scrolls sideways and only measuring the
 * scroller and each element in it shows content cut off.
 */
async function expectContained(scroller: Locator) {
  const { sideways, past } = await scroller.evaluate((root) => {
    const box = root.getBoundingClientRect();
    const edge = Math.min(box.left + root.clientLeft + root.clientWidth, window.innerWidth);
    return {
      sideways: root.scrollWidth - root.clientWidth,
      past: [...root.querySelectorAll("*")]
        .map((el) => el.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.right > edge + 0.5).length,
    };
  });
  expect(sideways).toBeLessThanOrEqual(0);
  expect(past).toBe(0);
}

/** The gallery's column tracks; auto-fill keeps empty ones, so the count holds with few cards. */
const galleryColumns = (page: Page) =>
  page
    .getByRole("list", { name: "Characters" })
    .evaluate((list) => getComputedStyle(list).gridTemplateColumns.split(" ").length);

test("the interface scales with the display and fills the gallery across screen sizes", async ({
  page,
}) => {
  const sizes = [
    { width: 1440, height: 900, root: "16px", columns: 5 },
    // A portrait screen: the width keys the scale, so the root stays at the default.
    { width: 1440, height: 2560, root: "16px", columns: 5 },
    { width: 1920, height: 1080, root: "16px", columns: 6 },
    { width: 2560, height: 1440, root: "18px", columns: 6 },
    { width: 3840, height: 2160, root: "20px", columns: 8 },
  ];
  // A long name with art: the portrait beside the story, and a Session field that must truncate it.
  const character = uniqueName("Mira of the Northern Observatory");
  await importCards(page, [
    await pngCard("mira.png", {
      spec: "chara_card_v3",
      spec_version: "3.0",
      data: { name: character },
    }),
  ]);
  await openChat(page, "mock-fast");
  await chooseCharacter(page, character);
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect(page.locator("[data-presence] img")).toBeVisible();
  const toggle = page.getByRole("button", { name: "Session", exact: true });
  for (const { width, height, root } of sizes) {
    await page.setViewportSize({ width, height });
    await expectContained(scroller(page));
    const size = await page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
    expect(Number.parseFloat(size)).toBeCloseTo(Number.parseFloat(root), 1);
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    const fields = page.getByRole("complementary", { name: "Session" }).locator(":scope > div");
    await expect(fields).toContainText(character);
    expect(await fields.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  }
  await page.goto("/characters");
  await expect(page.getByRole("list", { name: "Characters" })).toBeVisible();
  for (const { width, height, columns } of sizes) {
    await page.setViewportSize({ width, height });
    await expectContained(page.locator("main [data-skip-target]"));
    expect(await galleryColumns(page)).toBe(columns);
  }
});

test.describe("on a dense screen", () => {
  test.use({ deviceScaleFactor: 3 });

  test("the chat's portrait keeps its art while a narrowed window waits for the size it then draws", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const characterId = await createCharacterViaApi(request, uniqueName("Tail"), {
      firstMessage: "The harbour light crosses the water.",
    });
    await setPortraitViaApi(request, characterId, portraitPng("Tail"));
    await patchSettings(request, { characterId, model: "mock-fast" });
    await page.goto("/");
    const art = page.locator("[data-presence] img");
    await expect(art).toHaveAttribute("src", /size=full/);
    await expect(art).toHaveJSProperty("complete", true);

    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let asked = false;
    await page.route("**/portrait/image?size=medium**", async (route) => {
      asked = true;
      await held;
      await route.continue();
    });
    try {
      // Below the desktop width the portrait fits its leaf, which the thumbnail cannot fill here.
      await page.setViewportSize({ width: 1000, height: 900 });
      await expect.poll(() => asked).toBe(true);
      await expect(art).toHaveCount(1);
      await expect(art).toHaveAttribute("src", /size=full/);
      expect(await art.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    } finally {
      release();
    }
    await expect(art).toHaveAttribute("src", /size=medium/);
    await expect(art).toHaveJSProperty("complete", true);
  });
});

test("on a large display the header's controls sit on the edges of the body they act on", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const header = page.locator("main header");
  const expectOn = async (
    [first, last]: [Locator, Locator],
    body: { left: number; right: number },
  ) => {
    expect(Math.abs((await edges(first)).left - body.left)).toBeLessThanOrEqual(2);
    expect(Math.abs((await edges(last)).right - body.right)).toBeLessThanOrEqual(2);
  };

  // The presets list: the title over the first list, the import over the second.
  await page.goto("/presets");
  const sampler = page.getByRole("region", { name: "Sampler presets" });
  const prompt = page.getByRole("region", { name: "Prompt presets" });
  await expect(prompt).toBeVisible();
  await expectOn(
    [
      header.getByRole("heading", { level: 1, name: "Presets" }),
      header.getByRole("button", { name: "Import preset" }),
    ],
    { left: (await edges(sampler)).left, right: (await edges(prompt)).right },
  );

  // A character sheet: Back on the form's left edge, its last action on the index's right.
  const id = await createCharacterViaApi(page.request, uniqueName("Edges"));
  await page.goto(`/characters/${id}`);
  const form = page.getByRole("form", { name: "Character sheet" });
  const index = page.getByRole("navigation", { name: "On this sheet" });
  await expect(index).toBeVisible();
  await expectOn(
    [
      header.getByRole("link", { name: "Characters" }),
      header.getByRole("button", { name: "More actions" }),
    ],
    { left: (await edges(form)).left, right: (await edges(index)).right },
  );
});

test("on a large display the lorebook's editor starts beside its list, under the header's actions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const id = await createCharacterViaApi(page.request, uniqueName("Workspace"));
  await setLorebookViaApi(page.request, id, {
    entries: [loreEntry({ keys: ["harbor"], content: "The harbor.", comment: "Harbor bells" })],
  });
  await page.goto(`/characters/${id}/lorebook`);
  await page
    .getByRole("list", { name: "Entries in prompt order" })
    .getByRole("button", { name: "Edit Harbor bells" })
    .click();
  const editor = page.getByRole("region", { name: "Harbor bells" });
  await expect(editor).toBeVisible();
  const list = page.locator("main [data-skip-target]");
  expect(Math.abs((await edges(editor)).left - (await edges(list)).right)).toBeLessThanOrEqual(2);
  const actions = page.locator("main header").getByRole("button", { name: "More actions" });
  expect(
    Math.abs((await edges(actions)).right - (await edges(editor, true)).right),
  ).toBeLessThanOrEqual(2);
});

test("on a phone nothing in the gallery reaches past the screen's edge", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createCharacterViaApi(page.request, uniqueName("Narrow"));
  await page.goto("/characters");
  await expect(page.getByRole("list", { name: "Characters" })).toBeVisible();
  const gallery = page.locator("main [data-skip-target]");
  await expectContained(gallery);
  // The toolbar's controls all show, inside the scroller.
  const frame = await gallery.boundingBox();
  for (const control of [
    gallery.getByRole("searchbox", { name: "Search characters" }),
    gallery.getByRole("button", { name: "Filter and order" }),
  ]) {
    await expect(control).toBeVisible();
    const box = await control.boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(frame?.x ?? Infinity);
    expect((box?.x ?? Infinity) + (box?.width ?? 0)).toBeLessThanOrEqual(
      (frame?.x ?? 0) + (frame?.width ?? 0),
    );
  }
  const collection = page.getByRole("toolbar", { name: "Collection actions" });
  await expectContained(collection);
  await expect(collection.getByRole("button", { name: "Create with AI" })).toBeVisible();
  // Its sheet closes like every sheet: an X in the header, named for what it closes.
  await gallery.getByRole("button", { name: "Filter and order" }).click();
  const sheet = page.getByRole("dialog", { name: "Filter and order" });
  await sheet.getByRole("button", { name: "Close filter and order" }).click();
  await expect(sheet).toHaveCount(0);
});

test("at 360px the kept note keeps its words on one line and Chat with Dismiss together", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const base = keptBase();
  const name = cardName("subject", base);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await page.getByRole("button", { name: KEEP_WITHOUT_PORTRAIT }).click();
  const note = page.getByRole("status").filter({ hasText: `Kept ${name}` });
  await expect(note).toBeVisible({ timeout: 20_000 });
  // The note rises into place: measure its parts once it has settled, not mid-rise.
  await expect
    .poll(() => note.evaluate((element) => element.getAnimations({ subtree: true }).length))
    .toBe(0);
  const words = note.getByText(`Kept ${name}`, { exact: true });
  const chat = note.getByRole("button", { name: "Chat" });
  const dismiss = note.getByRole("button", { name: "Dismiss" });
  const box = async (part: Locator) => {
    const laid = await part.boundingBox();
    if (laid === null) throw new Error("A part of the kept note is not laid out");
    return laid;
  };
  const text = await box(words);
  const chatBox = await box(chat);
  const dismissBox = await box(dismiss);
  const leading = await words.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).lineHeight),
  );
  expect(Math.round(text.height / leading)).toBe(1);
  // One row: the outlined Chat is taller than the text-only Dismiss, so compare their middles.
  expect(dismissBox.y + dismissBox.height / 2).toBeCloseTo(chatBox.y + chatBox.height / 2, 0);
  expect(chatBox.y).toBeGreaterThanOrEqual(text.y + text.height);
});

test("an engraving follows the scheme: the night file by night, the print by day", async ({
  page,
}) => {
  await page.goto("/personas");
  const art = page.locator('[data-illustration="empty-personas"]');
  await expect(art).toBeVisible();
  await page.getByRole("button", { name: "Dark" }).click();
  await expect
    .poll(async () => (await illustrationFile(art)).file)
    .toMatch(/^empty-personas-night-/);
  await page.getByRole("button", { name: "Light" }).click();
  await expect
    .poll(() => illustrationFile(art))
    .toMatchObject({
      file: expect.stringMatching(/^empty-personas-day-/),
      status: 200,
    });
});

test("an address that leads nowhere says so and leads back to the story", async ({ page }) => {
  await page.goto("/nowhere-at-all");
  await expect(page.getByRole("heading", { level: 1, name: "Not found" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Nothing lives at this address" })).toBeVisible();
  await expect(page.locator('main [data-illustration="not-found"]')).toBeVisible();
  await page.getByRole("link", { name: "Back to the story" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
});

test("at 360px and 1280px a sheet's header title rises in once the name scrolls away and never rests half faded", async ({
  page,
}) => {
  const name = uniqueName("Title");
  const id = await createCharacterViaApi(page.request, name, {
    description: Array.from(
      { length: 80 },
      (_, line) => `Line ${line} of a long description.`,
    ).join("\n"),
  });
  await page.goto(`/characters/${id}`);
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
  const title = page.locator("header h1", { hasText: name });
  const opacity = () => title.evaluate((node) => Number(getComputedStyle(node).opacity));
  const scrollTo = (top: number) =>
    page.evaluate((y) => {
      const scroller = [...document.querySelectorAll<HTMLElement>("main *")].find((node) =>
        getComputedStyle(node).scrollTimelineName.includes("--thread"),
      );
      if (scroller === undefined) throw new Error("No sheet scroller");
      scroller.scrollTo({ top: y, behavior: "instant" });
      // Two frames, so scroll-linked styles reflect the new position before a read.
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, top);
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await scrollTo(0);
    await expect.poll(opacity).toBe(0);
    // Resting anywhere around the threshold, where a scroll-linked fade would sit part way.
    for (let top = 40; top <= 120; top += 8) {
      await scrollTo(top);
      await expect.poll(async () => [0, 1].includes(await opacity())).toBe(true);
    }
    await scrollTo(400);
    await expect.poll(opacity).toBe(1);
    const status = page.locator("header").getByText("Saved", { exact: true });
    await expect(status).toHaveCount(1);
    await expect(status).toBeVisible();
    const fit = await title.evaluate((node) => {
      const row = node.closest("header")?.firstElementChild?.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      return !!row && rect.top >= row.top && rect.bottom <= row.bottom;
    });
    expect(fit).toBe(true);
    await scrollTo(0);
    await expect.poll(opacity).toBe(0);
  }
});

for (const { name: formFactor, width, height, touch } of [
  { name: "phone", width: 390, height: 844, touch: true },
  { name: "desktop", width: 1440, height: 900, touch: false },
]) {
  test.describe(`the composer's choices on a ${formFactor}`, () => {
    test.use({ hasTouch: touch, isMobile: touch, viewport: { width, height } });
    test("persona and sampler stand together at the row's start, as wide as their words", async ({
      page,
    }) => {
      await openChat(page, "mock-fast");
      const persona = page.getByRole("combobox", { name: "Persona", exact: true });
      const sampler = page.getByRole("combobox", { name: "Sampler", exact: true });
      await expect(persona).toContainText("You");
      const [first, second, field] = await Promise.all(
        [persona, sampler, page.getByLabel("Message", { exact: true })].map((control) =>
          control.boundingBox(),
        ),
      );
      if (!first || !second || !field) throw new Error("the composer is not laid out");
      expect(second.y).toBe(first.y);
      expect(first.x - field.x).toBeLessThan(12);
      expect(second.x - (first.x + first.width)).toBeLessThan(12);
      // The persona's short name leaves the rest of the row to nothing, not to the picker.
      expect(first.width).toBeLessThan(width / 3);
      if (touch) {
        expect(first.height).toBeGreaterThanOrEqual(44);
        expect(second.height).toBeGreaterThanOrEqual(44);
      }
    });
  });
}

for (const width of [320, 390]) {
  test(`a long choice in the composer leaves the one beside it its room at ${width}px`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const long = `The Lamplighter of the Northern Quay and all the Drowned Bells ${"of the Coast ".repeat(6)}`;
    const longPersona = await createPersonaViaApi(request, long.trim());
    const persona = page.getByRole("combobox", { name: "Persona", exact: true });
    const sampler = page.getByRole("combobox", { name: "Sampler", exact: true });
    const whole = (picker: Locator) =>
      picker.evaluate((node) =>
        // The caption is for screen readers alone here, one pixel wide.
        [...node.querySelectorAll("*")].every(
          (part) => part.clientWidth <= 1 || part.scrollWidth <= part.clientWidth + 1,
        ),
      );
    const apart = async (short: Locator) => {
      const [first, second] = await Promise.all([persona.boundingBox(), sampler.boundingBox()]);
      if (!first || !second) throw new Error("the composer is not laid out");
      expect(first.x + first.width).toBeLessThanOrEqual(second.x);
      expect(second.x + second.width).toBeLessThanOrEqual(width);
      // Whole, or with its half of the line where even that is too short for it.
      const row = await page.locator(".chat-choices").boundingBox();
      const own = await short.boundingBox();
      expect((await whole(short)) || (own?.width ?? 0) >= (row?.width ?? width) / 2 - 8).toBe(true);
    };
    await patchSettings(request, { personaId: longPersona });
    await openChat(page, "mock-fast");
    await expect(persona).toContainText("Lamplighter");
    // The long one gives way; half the line is the most it takes.
    expect((await persona.boundingBox())?.width ?? width).toBeLessThanOrEqual(width / 2);
    expect(await whole(persona)).toBe(false);
    await apart(sampler);
    const preset = await createPresetViaApi(request, "sampler", defaultSamplerPreset(long.trim()));
    await patchSettings(request, { personaId: null, samplerPresetId: preset });
    await openChat(page, "mock-fast");
    await expect(sampler).toContainText("Lamplighter");
    await apart(persona);
  });
}
