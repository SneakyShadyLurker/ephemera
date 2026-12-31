import type { Page } from "@playwright/test";
import { uniqueName } from "./support/cards.ts";
import {
  createCharacterViaApi,
  expectNoOverflow,
  saved,
  seriousAxeViolations,
} from "./support/entities.ts";
import { expect, test } from "./support/test.ts";

/** A sheet's autosave in the browser; its rules are proven in apps/web/src/sheet/autosave.test.ts. */

const description = (page: Page) => page.getByRole("textbox", { name: "Description", exact: true });

async function storedCard(page: Page, id: string) {
  const response = await page.request.get(`/api/characters/${id}`);
  return ((await response.json()) as { card: Record<string, unknown> }).card;
}

test("a sheet saves by itself, retries a failed save and asks before leaving unsaved edits", async ({
  page,
}) => {
  const id = await createCharacterViaApi(page.request, uniqueName("Mara"));
  await page.goto(`/characters/${id}`);
  await description(page).fill("Keeps the lamp.");
  await saved(page);
  expect(await storedCard(page, id)).toMatchObject({ description: "Keeps the lamp." });

  let reachable = false;
  await page.route(`**/api/characters/${id}`, (route) =>
    reachable || route.request().method() !== "PATCH" ? route.fallback() : route.abort(),
  );
  await description(page).fill("Keeps the light.");
  await expect(page.getByText("Not saved: can't reach Ephemera. Retrying").first()).toBeVisible();
  await page.getByRole("link", { name: "Characters" }).first().click();
  await page
    .getByRole("alertdialog", { name: "Leave without saving?" })
    .getByRole("button", { name: "Stay" })
    .click();
  await expect(description(page)).toHaveValue("Keeps the light.");

  reachable = true;
  await saved(page);
  expect(await storedCard(page, id)).toMatchObject({ description: "Keeps the light." });
});

test("an edit made during a reorder, while a save is in flight, is saved with the new order", async ({
  page,
}) => {
  const id = await createCharacterViaApi(page.request, uniqueName("Reordered"), {
    firstMessage: "Opening.",
    alternateGreetings: ["One", "Two"],
  });
  // The first save is held in flight until the reorder and the next edit have landed.
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(`**/api/characters/${id}`, async (route) => {
    if (route.request().method() === "PATCH") {
      started.resolve();
      await release.promise;
    }
    return route.fallback();
  });
  await page.goto(`/characters/${id}`);
  const opening = page.getByLabel("First message", { exact: true });
  await opening.fill("Opening, edited.");
  await started.promise;
  await page.getByRole("button", { name: /^Alternate 2:/ }).click();
  await page.getByRole("button", { name: "Move Alternate 2 earlier" }).click();
  await opening.fill("Opening, edited again.");
  await expect(opening).toHaveValue("Opening, edited again.");
  release.resolve();
  await expect
    .poll(() => storedCard(page, id), { timeout: 15_000 })
    .toMatchObject({ firstMessage: "Opening, edited again.", alternateGreetings: ["Two", "One"] });
});

test("a save another tab overtook is refused, and Keep mine or Reload resolves it", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await createCharacterViaApi(page.request, uniqueName("Two tabs"));
  const other = await context.newPage();
  await page.goto(`/characters/${id}`);
  await other.goto(`/characters/${id}`);
  const notice = (tab: Page) => tab.locator("[data-conflict]");

  await expect(description(page)).toBeVisible();
  await description(other).fill("The other tab's text.");
  await saved(other);
  await description(page).fill("This tab's text.");
  await expect(notice(page)).toBeVisible({ timeout: 15_000 });
  await expectNoOverflow(page);
  expect(await seriousAxeViolations(page)).toEqual([]);
  expect(await storedCard(page, id)).toMatchObject({ description: "The other tab's text." });
  await notice(page).getByRole("button", { name: "Keep mine" }).click();
  await expect(notice(page)).toHaveCount(0);
  await saved(page);
  expect(await storedCard(page, id)).toMatchObject({ description: "This tab's text." });

  // Now the other tab is behind. A Reload that cannot fetch drops nothing.
  await description(other).fill("A later edit.");
  await expect(notice(other)).toBeVisible({ timeout: 15_000 });
  const reload = notice(other).getByRole("button", { name: "Reload" });
  await other.route(`**/api/characters/${id}`, (route) =>
    route.request().method() === "GET" ? route.abort() : route.fallback(),
  );
  await reload.click();
  await expect(reload).toBeEnabled({ timeout: 15_000 });
  await expect(description(other)).toHaveValue("A later edit.");

  await other.unroute(`**/api/characters/${id}`);
  await reload.click();
  await expect(notice(other)).toHaveCount(0);
  await expect(description(other)).toHaveValue("This tab's text.");
  await description(other).fill("Saved after the reload.");
  await expect
    .poll(() => storedCard(page, id), { timeout: 15_000 })
    .toMatchObject({ description: "Saved after the reload." });
});
