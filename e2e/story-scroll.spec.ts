import type { Page } from "@playwright/test";
import { uniqueName } from "./support/cards.ts";
import { lastReply, messages, openChat, send } from "./support/chat.ts";
import { releaseGate } from "./support/collection-rework.ts";
import { createCharacterViaApi, createPersonaViaApi, patchSettings } from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

/* The story follows its newest text until the reader scrolls away, and again once they return. */

const story = (page: Page) => page.getByRole("log").locator(":scope > div").first();
const latest = (page: Page) => page.getByRole("button", { name: "Latest", exact: true });
const message = (page: Page) => page.getByLabel("Message", { exact: true });

/** What the story has left below the view. */
const below = (page: Page) =>
  story(page).evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);

async function expectAtEnd(page: Page) {
  await expect.poll(() => below(page)).toBeLessThan(4);
  await expect(latest(page)).toBeHidden();
}

const expectComplete = (page: Page) =>
  expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });

/** A long reply that waits partway, several views tall, until the returned function lets it finish. */
async function pausedReply(page: Page) {
  const key = `story-${crypto.randomUUID().slice(0, 8)}`;
  await send(page, `${canary("in")} [e2e-gate:${key}]`);
  await expect(lastReply(page)).toContainText("Line 40 of");
  return () => releaseGate(key);
}

/** Scrolls up by the wheel and waits until the story rests. */
async function scrollUp(page: Page, by: number) {
  await story(page).hover();
  await page.mouse.wheel(0, -by);
  await expect(latest(page)).toBeVisible();
  await story(page).evaluate(async (node) => {
    let top = Number.NaN;
    while (top !== node.scrollTop) {
      top = node.scrollTop;
      for (let frame = 0; frame < 3; frame++)
        await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
}

test("a reply is followed until the reader scrolls up; Latest, a send or coming back from another screen follow it again", async ({
  page,
}) => {
  await openChat(page, "mock-long");
  const finish = await pausedReply(page);
  await expectAtEnd(page);

  await scrollUp(page, 600);
  const place = () =>
    lastReply(page).evaluate((reply) => reply.querySelectorAll("p")[3]?.getBoundingClientRect().y);
  const held = (await place()) ?? Number.NaN;
  await finish();
  await expectComplete(page);
  expect(await place()).toBeCloseTo(held, 0);
  await latest(page).click();
  await expectAtEnd(page);

  await scrollUp(page, 600);
  const finishNext = await pausedReply(page);
  await expectAtEnd(page);
  const navigation = page.getByRole("navigation", { name: "Main" });
  await navigation.getByRole("link", { name: "Presets" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Presets" })).toBeVisible();
  await navigation.getByRole("link", { name: "Chat" }).click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
  await expectAtEnd(page);
  await finishNext();
  await expectComplete(page);
  await expectAtEnd(page);
});

test("a reader who comes back to the end by wheel or finger follows a growing story again", async ({
  page,
  context,
}) => {
  await openChat(page, "mock-long");
  await (await pausedReply(page))();
  await expectComplete(page);
  // The story grows a little every frame, as under a streaming reply.
  await story(page).evaluate((node) => {
    const last = node.querySelector<HTMLElement>("[data-message]:last-of-type");
    let grown = 0;
    const grow = () => {
      if (last) last.style.paddingBottom = `${++grown}px`;
      requestAnimationFrame(grow);
    };
    grow();
  });
  /** Still at the end after more has arrived than the near-end margin would forgive. */
  const expectFollowing = async () => {
    await expectAtEnd(page);
    const height = () => story(page).evaluate((node) => node.scrollHeight);
    const from = await height();
    await expect.poll(height).toBeGreaterThan(from + 100);
    await expectAtEnd(page);
  };

  await test.step("by wheel", async () => {
    await story(page).hover();
    await page.mouse.wheel(0, -400);
    await expect.poll(() => below(page)).toBeGreaterThan(350);
    await page.mouse.wheel(0, 2_000);
    await expectFollowing();
  });

  await test.step("by finger", async () => {
    await page.mouse.wheel(0, -300);
    await expect.poll(() => below(page)).toBeGreaterThan(250);
    const client = await context.newCDPSession(page);
    await client.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    const box = await story(page).boundingBox();
    if (!box) throw new Error("the story is not laid out");
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", up = 0) =>
      client.send("Input.dispatchTouchEvent", {
        type,
        touchPoints:
          type === "touchEnd" ? [] : [{ x: box.x + 30, y: box.y + box.height - 20 - up }],
      });
    await touch("touchStart");
    for (const up of [40, 160, 280, 400, 480, 520]) await touch("touchMove", up);
    await expect.poll(() => below(page)).toBeLessThan(60);
    await touch("touchEnd");
    await expectFollowing();
  });
});

test("a story that changes size near its end leaves a reader who scrolled up in their place", async ({
  page,
}) => {
  await openChat(page, "mock-long");
  await (await pausedReply(page))();
  await expectComplete(page);
  await scrollUp(page, 40);
  /** How far the view moves while a turn grows by 300px. */
  const movedBy = (selector: string, side: "marginBottom" | "paddingBottom") =>
    story(page).evaluate(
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
  // A picture developing above the view, then a reply growing below it.
  expect(await movedBy('[data-role="user"]', "marginBottom")).toBe(300);
  expect(await movedBy("[data-message]:last-of-type", "paddingBottom")).toBe(0);
  await expect(latest(page)).toBeVisible();
});

test("Undo of a deletion in the history gives every turn its text and the reader their place", async ({
  page,
  request,
}) => {
  const lines = (count: number) => Array.from({ length: count }, () => "The lamp is lit.");
  const characterId = await createCharacterViaApi(request, uniqueName("Undo"), {
    firstMessage: lines(30).join("\n\n"),
  });
  await patchSettings(request, { characterId });
  await openChat(page, "mock-fast");
  await expect(messages(page)).toHaveCount(1);
  for (const said of ["First.", "Second."]) {
    await send(page, [said, ...lines(24)].join("\n\n"));
    await expectComplete(page);
  }
  const texts = () => messages(page).locator("[data-prose]").allInnerTexts();
  const written = await texts();

  // The second line, near the lower edge of the view.
  const target = messages(page).nth(3);
  const place = () =>
    target.evaluate((node) => {
      const view = node.closest('[role="log"]')?.firstElementChild?.getBoundingClientRect();
      return (view?.bottom ?? Number.NaN) - node.getBoundingClientRect().top;
    });
  await story(page).hover();
  await page.mouse.wheel(0, 120 - (await place()));
  await expect.poll(async () => Math.abs((await place()) - 120)).toBeLessThan(20);
  const before = await place();
  const more = target.getByRole("button", { name: /^More actions/ });
  await more.evaluate((button: HTMLButtonElement) => button.click());
  await page.getByRole("menuitem", { name: "Delete from here", exact: true }).click();
  await expect(messages(page)).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(messages(page)).toHaveCount(5);
  expect(await texts()).toEqual(written);
  await expect(more).toBeFocused();
  await expect.poll(async () => Math.abs((await place()) - before)).toBeLessThanOrEqual(28);
});

test.describe("on a phone", () => {
  const FULL = { width: 402, height: 714 };
  /** What an iPhone 17 leaves of the page over its keyboard. */
  const OVER_KEYBOARD = { width: 402, height: 384 };
  test.use({ hasTouch: true, isMobile: true, viewport: FULL });

  /** Raises the keyboard over a field just tapped. */
  async function raiseKeyboard(page: Page) {
    await page.setViewportSize(OVER_KEYBOARD);
    await expect(page.locator("html[data-soft-keyboard]")).toHaveCount(1);
  }

  test("the composer and the story's end stay above the keyboard while typing, sending and closing it", async ({
    page,
  }) => {
    // Chromium playing iPhone Safari's order of layout, scroll events and resize observers.
    await page.addInitScript(() => {
      const layOut = () => void document.querySelector('[role="log"] > div')?.scrollTop;
      const Observer = window.ResizeObserver;
      // A view moved by the page growing is told before any observer hears of the size.
      window.ResizeObserver = class extends Observer {
        constructor(callback: ResizeObserverCallback) {
          super((entries, observer) => {
            if (document.documentElement.hasAttribute("data-test-late"))
              setTimeout(() => callback(entries, observer), 60);
            else callback(entries, observer);
          });
        }
      };
      // The story is laid out between a finished reply's blocks leaving and their render arriving.
      const remove = Node.prototype.removeChild;
      Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
        const removed = remove.call(this, child) as T;
        if (this instanceof Element && this.closest('[role="log"]')) layOut();
        return removed;
      };
      // A field that grows with its text is first measured at one line, on every keystroke.
      document.addEventListener("input", ({ target }) => {
        if (!(target instanceof HTMLTextAreaElement)) return;
        target.style.setProperty("height", "44px", "important");
        layOut();
        target.style.removeProperty("height");
      });
    });
    await openChat(page, "mock-long");
    await (await pausedReply(page))();
    await expectComplete(page);
    await expectAtEnd(page);

    await message(page).tap();
    await raiseKeyboard(page);
    await expectAtEnd(page);
    // Return writes a new line over the keyboard.
    for (const key of ["a", "Enter", "b", "Enter", "c"]) {
      await message(page).press(key);
      await expect.poll(() => below(page)).toBeLessThan(4);
    }
    await expect(message(page)).toHaveValue("a\nb\nc");
    await expect(message(page)).toBeInViewport({ ratio: 1 });
    const sendButton = page.getByRole("button", { name: "Send" });
    await expect(sendButton).toBeInViewport({ ratio: 1 });

    const key = `keyboard-${crypto.randomUUID().slice(0, 8)}`;
    await message(page).fill(`${canary("in")} [e2e-gate:${key}]`);
    await sendButton.tap();
    await expect(message(page)).not.toBeFocused();
    await expect(lastReply(page)).toContainText("Line 40 of");
    await expectAtEnd(page);
    // The keyboard goes while the reply is being written.
    const late = (on: boolean) =>
      page.evaluate((on) => document.documentElement.toggleAttribute("data-test-late", on), on);
    await late(true);
    await page.setViewportSize(FULL);
    await expect(page.locator("html[data-soft-keyboard]")).toHaveCount(0);
    await expectAtEnd(page);
    await late(false);
    await releaseGate(key);
    await expectComplete(page);
    await expectAtEnd(page);

    // On its side the keyboard leaves one line of the page, which is the field's.
    await message(page).tap();
    await page.setViewportSize({ width: 874, height: 338 });
    await page.setViewportSize({ width: 874, height: 46 });
    await expect(page.locator("header")).toBeHidden();
    await expect(message(page)).toBeInViewport({ ratio: 0.9 });
  });

  test("a tapped line of a long field clears the keyboard, and the window never stays scrolled", async ({
    page,
    request,
  }) => {
    // The app takes the one engine with this property for an iPhone's.
    await page.addInitScript(() => {
      const real = CSS.supports.bind(CSS);
      CSS.supports = ((property: string, value?: string) =>
        property === "-webkit-touch-callout" ||
        (value === undefined ? real(property) : real(property, value))) as typeof CSS.supports;
    });
    const lines = Array.from({ length: 24 }, (_, at) => `Line ${at + 1} of the persona.`);
    const id = await createPersonaViaApi(request, "Ines", lines.join("\n"));
    await page.goto(`/personas/${id}`);
    const field = page.getByLabel("Description", { exact: true });
    // Near its foot, where the keyboard will be.
    const height = await field.evaluate((node) => node.clientHeight);
    await field.tap({ position: { x: 60, y: height - 24 } });
    await expect(field).toBeFocused();
    const depth = await field.evaluate((node) => node.scrollTop + node.clientHeight - 24);
    await raiseKeyboard(page);
    await expect
      .poll(() =>
        field.evaluate(
          (node, down) => node.getBoundingClientRect().top + down - node.scrollTop,
          depth,
        ),
      )
      .toBeLessThan(OVER_KEYBOARD.height - 20);

    // Safari scrolls the window to reveal the field, though the page already ends at the keyboard.
    await page.evaluate(() => {
      document.body.style.minHeight = "200vh";
      window.scrollTo(0, 98);
    });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  });
});
