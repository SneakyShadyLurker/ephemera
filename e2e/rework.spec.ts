import type { Page } from "@playwright/test";
import { uniqueName } from "./support/cards.ts";
import { expectUpstreamAborted, upstreamRecords } from "./support/chat.ts";
import {
  createCharacterViaApi,
  expectNoOverflow,
  saved,
  seriousAxeViolations,
  setLorebookViaApi,
} from "./support/entities.ts";
import {
  changes,
  chooseReworkModel,
  composer,
  createReworkCharacter,
  dock,
  openRework,
  submitRework,
} from "./support/rework.ts";
import {
  ANCHOR_ONE,
  ANCHOR_TWO,
  CONVERTED_DESCRIPTION,
  ownerRequest,
  reworkBook,
} from "./support/rework-fixtures.ts";
import { expect, test } from "./support/test.ts";

/**
 * AI Rework of one card against the mock upstream. Reading, placing and
 * deciding changes is proven in packages/core and apps/web/src/rework; what
 * must never persist, in rework-retention.spec.ts.
 */

/** A base of the test's own for its request; accepted changes persist, so it is no canary. */
const baseOf = (label: string) => `${label}-${crypto.randomUUID().slice(0, 8)}`;

const description = (page: Page) => page.getByRole("textbox", { name: "Description", exact: true });

/** Opens a new character's sheet, holding the fixture card marked from `base`; returns its id. */
async function openSheet(page: Page, base: string, options?: { portrait: boolean }) {
  const id = await createReworkCharacter(page.request, base, options);
  await page.goto(`/characters/${id}`);
  await expect(description(page)).toBeVisible();
  return id;
}

async function storedCard(page: Page, id: string) {
  const response = await page.request.get(`/api/characters/${id}`);
  return (
    (await response.json()) as {
      card: { description: string; lorebook?: { entries: { content: string }[] } };
    }
  ).card;
}

test("a request is reviewed, partly rejected and applied; Undo leaves what was typed since", async ({
  page,
}) => {
  const base = baseOf("rwflow");
  const id = await openSheet(page, base);
  await openRework(page);
  await submitRework(page, { request: ownerRequest(base, "kept-flow"), model: "mock-fast" });

  const bar = dock(page);
  await expect(bar).toContainText("3 changes to apply");
  await expect(bar.getByText("1 change won't apply")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Creator notes", exact: true })).toHaveAttribute(
    "aria-readonly",
    "true",
  );
  const review = page.getByRole("group", { name: "Description, under review" });
  await expect(review.locator("del").first()).toContainText(ANCHOR_ONE);
  await expect(review.locator("ins").first()).toContainText("Replaced one kept-flow-acc.");
  await page.getByRole("button", { name: "Reject change 2 of 3" }).press("Enter");
  // The keyboard stays on the change it decided.
  await expect(page.getByRole("button", { name: "Restore change 2 of 3" })).toBeFocused();

  await bar.getByRole("button", { name: "Apply 2 changes" }).click();
  await expect(bar).toContainText("Applied 2 changes.");
  await saved(page);
  const card = await storedCard(page, id);
  expect(card.description).toContain("Replaced one kept-flow-acc.");
  expect(card.description).toContain(ANCHOR_TWO);
  expect(card.lorebook?.entries[0]?.content).toContain("kept-flow-lore");

  await description(page).evaluate((field: HTMLTextAreaElement) =>
    field.setSelectionRange(field.value.length, field.value.length),
  );
  await description(page).pressSequentially(" More.");
  await bar.getByRole("button", { name: "Undo untouched fields" }).click();
  await expect(description(page)).toHaveValue(/kept-flow-acc.* More\.$/s);
  await expect
    .poll(async () => (await storedCard(page, id)).lorebook, { timeout: 15_000 })
    .toMatchObject(reworkBook());
});

test("a refused run, a failed one and a stopped one leave the card as it was", async ({ page }) => {
  const base = baseOf("rwstop");
  const id = await openSheet(page, base);
  const before = await storedCard(page, id);
  const request = ownerRequest(base, "kept-stop");

  await openRework(page);
  await submitRework(page, { request, model: "mock-nowindow", refused: true });
  // Refused before the model saw it: the composer is back with the request.
  await expect(composer(page)).toContainText("mock-nowindow reports no context window.");
  await expect(composer(page).getByRole("textbox", { name: "What should change?" })).toHaveValue(
    request,
  );

  await submitRework(page, { request, model: "mock-error" });
  await expect(dock(page).getByText("The model stopped before it finished.").first()).toBeVisible();
  await dock(page).getByRole("button", { name: "Discard", exact: true }).click();
  await expect(description(page)).not.toHaveAttribute("aria-readonly");

  const slow = baseOf("rwslow");
  await openRework(page);
  await submitRework(page, { request: ownerRequest(slow, "kept-slow"), model: "mock-slow" });
  await expect(changes(page)).toHaveCount(1, { timeout: 15_000 });
  await dock(page).getByRole("button", { name: "Stop" }).click();
  await expectUpstreamAborted(`${slow}-req`);
  // What arrived stays reviewable, and nothing is written until Apply.
  await expect(dock(page).getByRole("button", { name: "Apply 1 change" })).toBeEnabled();
  expect(await storedCard(page, id)).toEqual(before);
});

test("a rework started after the saved book changed elsewhere builds on the newer book", async ({
  page,
}) => {
  const base = baseOf("rwbook");
  const newer = `${base}-newer-entry`;
  const id = await openSheet(page, base);
  const lorebook = page.locator("#s-lorebook");
  await expect(lorebook).toContainText("1 entry, 1 enabled");

  // Another tab adds an entry; this tab's saved copy catches up when the page is shown again.
  const { entries } = reworkBook();
  await setLorebookViaApi(page.request, id, {
    entries: [...entries, ...entries.map((entry) => ({ ...entry, content: newer }))],
  });
  const refetched = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" && response.url().endsWith(`/api/characters/${id}`),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await refetched;

  await openRework(page);
  await submitRework(page, { request: ownerRequest(base, "kept-book"), model: "mock-fast" });
  await expect(lorebook).toContainText("2 entries, 2 enabled");
  await dock(page).getByRole("button", { name: "Apply 3 changes" }).click();
  expect(await upstreamRecords(newer)).toHaveLength(1);
  // The other tab's save came after this sheet's revision: the save waits, and the dock says so.
  await expect(dock(page)).toContainText("Not saved: changed in another tab.", { timeout: 15_000 });
  await page.locator("[data-conflict]").getByRole("button", { name: "Keep mine" }).click();
  await expect
    .poll(async () => (await storedCard(page, id)).lorebook?.entries.map((one) => one.content), {
      timeout: 15_000,
    })
    .toEqual([expect.stringContaining("kept-book-lore"), newer]);
});

test("the sheet offers to convert blocks folded in from an older card format", async ({ page }) => {
  const folded =
    "Ada keeps the placeholder archive in Testtown.\n\n<scenario>\nA library at night.\n</scenario>";
  const id = await createCharacterViaApi(page.request, uniqueName("Ada Reed"), {
    description: folded,
  });
  await page.goto(`/characters/${id}`);
  const offer = page.getByRole("button", { name: "Rework this card", exact: true });
  await offer.click();
  await expect(composer(page).getByRole("textbox", { name: "What should change?" })).toHaveValue(
    /^Convert the folded <scenario>/,
  );
  await chooseReworkModel(page, "mock-fast");
  await composer(page).getByRole("button", { name: "Rework", exact: true }).click();
  await dock(page).getByRole("button", { name: "Apply 1 change" }).click();

  // The converted card reads as sections; Text holds the answer whole.
  await expect(page.getByRole("textbox", { name: "Personality", exact: true })).toHaveValue(
    "Curious and exact.",
  );
  await page.getByRole("radio", { name: "Text", exact: true }).click();
  await expect(description(page)).toHaveValue(CONVERTED_DESCRIPTION);
  await expect(offer).toHaveCount(0);
  await dock(page).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(description(page)).toHaveValue(folded);
  await expect(offer).toBeEnabled();
});

test("the composer and the review fit a phone and a desktop and pass axe", async ({ page }) => {
  const base = baseOf("rwfit");
  await page.setViewportSize({ width: 360, height: 780 });
  await openSheet(page, base, { portrait: true });
  const fits = async () => {
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  };
  await openRework(page);
  await expect(
    composer(page).getByRole("button", { name: "Rework", exact: true }),
  ).toBeInViewport();
  await fits();
  await submitRework(page, { request: ownerRequest(base, "kept-fit"), model: "mock-fast" });
  const apply = dock(page).getByRole("button", { name: "Apply 3 changes" });
  await expect(apply).toBeInViewport({ ratio: 1 });
  await expect(changes(page).first()).toBeInViewport();
  await fits();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(apply).toBeInViewport({ ratio: 1 });
  await fits();
  await dock(page).getByRole("button", { name: "Discard", exact: true }).click();
  await openRework(page);
  await fits();
});
