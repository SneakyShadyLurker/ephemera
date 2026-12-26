import type { Page } from "@playwright/test";
import { lastReply, openChat, send } from "./support/chat.ts";
import { releaseGate } from "./support/collection-rework.ts";
import { createCharacterViaApi, createPersonaViaApi, patchSettings } from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

/*
 * Typing on a phone. The suite runs Chromium, so what iPhone Safari does
 * differently is played here: the page shortened to the keyboard by a smaller
 * viewport, and Safari's order of layout, scroll events and observers by
 * scripts that force that order.
 */
test.use({ hasTouch: true, isMobile: true, viewport: { width: 402, height: 714 } });

/** What an iPhone 17 leaves of the page over its keyboard. */
const KEYBOARD = { width: 402, height: 384 };
const FULL = { width: 402, height: 714 };

const story = (page: Page) => page.locator('[role="log"] > div').first();
const message = (page: Page) => page.getByLabel("Message", { exact: true });
const latest = (page: Page) => page.getByRole("button", { name: "Latest" });
/** What the story has left below the view. */
const gap = (page: Page) =>
  story(page).evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);

/** Makes the app take the browser for an iPhone's, the one engine with this property. */
const asApple = (page: Page) =>
  page.addInitScript(() => {
    const real = CSS.supports.bind(CSS);
    CSS.supports = ((property: string, value?: string) =>
      property === "-webkit-touch-callout" ||
      (value === undefined ? real(property) : real(property, value))) as typeof CSS.supports;
  });

/** Raises the keyboard over a field just tapped. */
async function raiseKeyboard(page: Page) {
  await page.setViewportSize(KEYBOARD);
  await expect(page.locator("html[data-soft-keyboard]")).toHaveCount(1);
}

test("over the keyboard Return writes a new line and Send sends, then the keyboard leaves", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  await message(page).tap();
  await raiseKeyboard(page);
  const text = canary("in");
  await message(page).pressSequentially("First line");
  await message(page).press("Enter");
  await message(page).pressSequentially(text);
  await expect(message(page)).toHaveValue(`First line\n${text}`);

  await page.getByRole("button", { name: "Send" }).tap();
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect(message(page)).not.toBeFocused();
  await expect(message(page)).toHaveValue("");
});

test("with a hardware keyboard Return still sends", async ({ page }) => {
  await openChat(page, "mock-fast");
  await message(page).tap();
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
});

/** On a zoomed page a view's place has fractions, and its height is read without them. */
for (const scale of [1, 1.35]) {
  test.describe(`on a page at zoom ${scale}`, () => {
    test.use({ deviceScaleFactor: scale });
    test("the story is followed through typing, the keyboard closing and the reply's final render", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        // Safari tells a view moved by the page growing before any resize observer hears of the size;
        // `late` holds the observers back for the moment the keyboard closes.
        const Observer = window.ResizeObserver;
        window.ResizeObserver = class extends Observer {
          constructor(callback: ResizeObserverCallback) {
            super((entries, observer) => {
              if (!document.documentElement.hasAttribute("data-test-late"))
                callback(entries, observer);
              else setTimeout(() => callback(entries, observer), 60);
            });
          }
        };
        // It lays the story out between a finished reply's blocks leaving and their render arriving.
        const remove = Node.prototype.removeChild;
        Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
          const removed = remove.call(this, child) as T;
          if (this instanceof Element)
            void this.closest('[role="log"]')?.firstElementChild?.scrollTop;
          return removed;
        };
        // And it measures a field that grows with its text at one line first, on every keystroke.
        document.addEventListener("input", ({ target }) => {
          if (!(target instanceof HTMLTextAreaElement)) return;
          target.style.setProperty("height", "44px", "important");
          void document.querySelector('[role="log"] > div')?.scrollTop;
          target.style.removeProperty("height");
        });
      });
      await openChat(page, "mock-long");
      await page.evaluate((zoom) => {
        document.documentElement.style.zoom = String(zoom);
      }, scale);
      const first = `follow-${crypto.randomUUID().slice(0, 8)}`;
      await send(page, `${canary("in")} [e2e-gate:${first}]`);
      await expect
        .poll(() => story(page).evaluate((node) => node.scrollHeight))
        .toBeGreaterThan(1_500);
      await releaseGate(first);
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      await expect.poll(() => gap(page)).toBeLessThan(4);

      await message(page).tap();
      await raiseKeyboard(page);
      await expect.poll(() => gap(page)).toBeLessThan(4);
      for (const key of ["a", "Enter", "b", "Enter", "c", "d"]) {
        await message(page).press(key);
        await expect.poll(() => gap(page)).toBeLessThan(4);
      }
      await expect(latest(page)).toHaveCount(0);
      // A finger that has just pushed the story down to its end, and the next key at once.
      await story(page).evaluate((node) => {
        const touch = (type: string, y: number) => {
          const finger = new Touch({ identifier: 1, target: node, clientX: 200, clientY: y });
          const touches = type === "touchend" ? [] : [finger];
          node.dispatchEvent(
            new TouchEvent(type, { bubbles: true, touches, changedTouches: [finger] }),
          );
        };
        touch("touchstart", 200);
        touch("touchmove", 150);
        touch("touchend", 150);
      });
      await message(page).press("e");
      await expect.poll(() => gap(page)).toBeLessThan(4);
      await expect(latest(page)).toHaveCount(0);

      const second = `follow-${crypto.randomUUID().slice(0, 8)}`;
      await message(page).pressSequentially(`${canary("in")} [e2e-gate:${second}]`);
      try {
        await page.getByRole("button", { name: "Send" }).tap();
        await expect(lastReply(page).locator("p").nth(5)).toBeAttached();
        // The keyboard goes while the reply is being written.
        const late = (on: boolean) =>
          page.evaluate(
            (held) => document.documentElement.toggleAttribute("data-test-late", held),
            on,
          );
        // The reply rests at its gate, with the view at its very end.
        await expect
          .poll(() =>
            story(page).evaluate(async (node) => {
              const before = node.scrollHeight;
              await new Promise((resolve) => setTimeout(resolve, 150));
              return node.scrollHeight - before;
            }),
          )
          .toBe(0);
        await expect.poll(() => gap(page)).toBeLessThan(4);
        await late(true);
        // More of it arrives in the very moment the view grows, before the page hears of either.
        await story(page).evaluate((node) => {
          addEventListener(
            "resize",
            () => {
              void node.scrollTop;
              const more = document.createElement("div");
              more.style.height = "135px";
              node.firstElementChild?.append(more);
            },
            { once: true },
          );
        });
        await page.setViewportSize(FULL);
        await expect(page.locator("html[data-soft-keyboard]")).toHaveCount(0);
        await expect.poll(() => gap(page)).toBeLessThan(4);
        await late(false);
      } finally {
        await releaseGate(second);
      }
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      await expect.poll(() => gap(page)).toBeLessThan(4);
      await expect(latest(page)).toHaveCount(0);
    });
  });
}

test("a tapped line of a long field clears the keyboard, and the window never stays scrolled", async ({
  page,
}) => {
  await asApple(page);
  const lines = Array.from({ length: 24 }, (_, i) => `Line ${i + 1} of the persona.`);
  const id = await createPersonaViaApi(page.request, "Ines", lines.join("\n"));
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
    .toBeLessThan(KEYBOARD.height - 20);

  // Safari scrolls the window to reveal the field, though the page already ends at the keyboard.
  await page.evaluate(() => {
    document.body.style.minHeight = "200vh";
    window.scrollTo(0, 98);
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test("a reply edited over the keyboard has the page to itself until it is saved", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await page.getByRole("button", { name: "More actions" }).last().tap();
  await page
    .getByRole("button", { name: "Edit", exact: true })
    .or(page.getByRole("menuitem", { name: "Edit" }))
    .tap();
  const edit = page.getByRole("textbox", { name: /^Edit/ });
  await expect(edit).toBeFocused();
  await expect(message(page)).toBeVisible();
  await raiseKeyboard(page);
  await expect(message(page)).toBeHidden();
  await page.getByRole("button", { name: "Save", exact: true }).tap();
  await expect(edit).toHaveCount(0);
  await expect(message(page)).toBeVisible();
});

test("a phone on its side keeps the choices in the message's row, and its last line for the field", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  await page.setViewportSize({ width: 874, height: 338 });
  // Both at once: the choices grow as their names arrive, and push the field along.
  await expect
    .poll(() =>
      message(page).evaluate((node) => {
        const field = node.getBoundingClientRect();
        const choices = document.querySelector(".chat-choices")?.getBoundingClientRect();
        if (choices === undefined) return "no choices";
        const middle = (box: DOMRect) => box.top + box.height / 2;
        if (choices.right > field.left + 1) return "the choices reach into the field";
        return Math.abs(middle(choices) - middle(field)) < 4 ? "one row" : "two rows";
      }),
    )
    .toBe("one row");

  await page.setViewportSize({ width: 874, height: 46 });
  await expect(page.locator("header")).toBeHidden();
  const typed = await message(page).boundingBox();
  expect(typed?.y).toBeGreaterThanOrEqual(-1);
  expect((typed?.y ?? 0) + (typed?.height ?? 0)).toBeLessThanOrEqual(47);
});

for (const height of [46, 144]) {
  test(`a turn edited on a sideways phone shows its last line on a page ${height}px tall`, async ({
    page,
  }) => {
    await asApple(page);
    // A name of two lines, stuck over the turn, would take the page for itself.
    const characterId = await createCharacterViaApi(page.request, "Commander Thessaly ".repeat(6));
    await patchSettings(page.request, { characterId });
    await openChat(page, "mock-fast");
    // A turn after it leaves room to scroll the edited one clean away.
    for (const text of [canary("in"), canary("in")]) {
      await send(page, text);
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
    }
    await page.setViewportSize({ width: 874, height: 338 });
    const turn = page.locator('[data-message][data-role="assistant"]').first();
    await turn.getByRole("button", { name: "More actions" }).last().tap();
    await page.getByRole("menuitem", { name: "Edit" }).tap();
    const edit = page.getByRole("textbox", { name: /^Edit/ });
    await expect(edit).toBeFocused();
    await page.setViewportSize({ width: 874, height });
    // The caret stands at the end: nothing lies over the field's last line.
    await expect
      .poll(() =>
        edit.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const foot = Math.min(box.bottom, innerHeight);
          const free = (x: number) =>
            [12, 20, 28].every((up) => document.elementFromPoint(x, foot - up) === node);
          return free(box.left + 40) && free(box.left + box.width / 2);
        }),
      )
      .toBe(true);
  });
}

test("on a sideways phone long choices leave the message its room and Send its place", async ({
  page,
}) => {
  const personaId = await createPersonaViaApi(
    page.request,
    "A name that goes on ".repeat(4).trim(),
  );
  await patchSettings(page.request, { personaId });
  await openChat(page, "mock-fast");
  await page.setViewportSize({ width: 874, height: 338 });
  const field = await message(page).boundingBox();
  expect(field?.width).toBeGreaterThan(120);
  await expect(page.getByRole("button", { name: "Send" })).toBeInViewport({ ratio: 1 });
});

test.describe("with a mouse", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1280, height: 900 } });

  test("a window made shorter is no keyboard: Enter sends and the field keeps focus", async ({
    page,
  }) => {
    await openChat(page, "mock-fast");
    await message(page).click();
    await page.setViewportSize({ width: 1280, height: 650 });
    await send(page, canary("in"));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
    await expect(message(page)).toBeFocused();
    await expect(page.locator("html[data-soft-keyboard]")).toHaveCount(0);
  });

  test("a turn far above opened by its key stays in view, and a scroll away outlasts a keystroke", async ({
    page,
  }) => {
    await openChat(page, "mock-long");
    await send(page, canary("in"));
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
    await expect.poll(() => gap(page)).toBeLessThan(4);

    // The reader's wheel lands between a keystroke and the frame that answers it.
    const moved = await message(page).evaluate(async (field: HTMLTextAreaElement) => {
      const story = document.querySelector<HTMLElement>('[role="log"] > div');
      if (!story) throw new Error("no story");
      const before = story.scrollTop;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      story.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
      story.scrollTop -= 300;
      for (let i = 0; i < 4; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
      return before - story.scrollTop;
    });
    expect(moved).toBeGreaterThan(280);
    await latest(page).click();
    await expect.poll(() => gap(page)).toBeLessThan(4);

    await message(page).press("Control+ArrowUp");
    const edit = page.getByRole("textbox", { name: /^Edit/ });
    await expect(edit).toBeFocused();
    await expect(edit).toBeInViewport({ ratio: 1 });
    await edit.press("x");
    await expect(edit).toBeInViewport({ ratio: 1 });
  });
});
