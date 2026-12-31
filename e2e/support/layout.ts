import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect } from "./test.ts";

/** A phone at night and a desktop by day: the two ends of the layout and both schemes. */
export const DEVICES = [
  { name: "phone", viewport: { width: 390, height: 844 }, colorScheme: "dark" },
  { name: "desktop", viewport: { width: 1440, height: 900 }, colorScheme: "light" },
] as const;

/** Waits until nothing moves but what never ends, so what is measured stands still. */
async function settled(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        await new Promise(requestAnimationFrame);
        return document
          .getAnimations()
          .filter(
            ({ timeline, playState, pending, effect }) =>
              timeline === document.timeline &&
              (playState === "running" || pending) &&
              effect?.getTiming().iterations !== Infinity,
          ).length;
      }),
    )
    .toBe(0);
}

/** The controls the window cuts off, but for those in a row that scrolls sideways by design. */
const cutControls = (page: Page) =>
  page.evaluate(() => {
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

/** What the page shows fits its window and has no serious accessibility issue. */
export async function expectSound(page: Page) {
  await settled(page);
  const overflow = () => document.documentElement.scrollWidth - innerWidth;
  expect(await page.evaluate(overflow), "the page scrolls sideways").toBeLessThanOrEqual(0);
  expect(await cutControls(page), "controls the window cuts off").toEqual([]);
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations.filter(({ impact }) => impact === "serious" || impact === "critical");
  expect(serious.map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target)}`)).toEqual([]);
}

/** The same on a phone and on a desktop. */
export async function expectSoundOnDevices(page: Page) {
  for (const { viewport, colorScheme } of DEVICES) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme });
    await expectSound(page);
  }
}
