import type { Page } from "@playwright/test";
import { upstreamRecords } from "./support/chat.ts";
import {
  collectionDock,
  createCollection,
  dockLine,
  editViaApi,
  openCollectionRework,
  releaseGate,
  review,
  reworkEntry,
  row,
  rowButton,
  rows,
  showFilter,
  storedCharacter,
  submitCollection,
} from "./support/collection-rework.ts";
import { longName } from "./support/collection-rework-fixtures.ts";
import { expectNoOverflow, seriousAxeViolations } from "./support/entities.ts";
import { ownerRequest } from "./support/rework-fixtures.ts";
import { expect, test } from "./support/test.ts";

/*
 * AI Rework over the whole collection, against the mock upstream: each card
 * names how its precise call is answered (e2e/support/collection-rework-fixtures.ts).
 */

/** A request base of the test's own, so its upstream records and gate are apart. */
const baseOf = (label: string) => `${label}${crypto.randomUUID().slice(0, 8)}`;

/** The screen's scroller, where the run's list lives. */
const scroller = (page: Page) => page.locator("main [data-skip-target]");

/** Axe once the dock's rise (a script animation, which the axe helper does not wait for) has ended. */
async function axeSettled(page: Page) {
  if ((await collectionDock(page).count()) > 0) {
    await expect(collectionDock(page)).toHaveCSS("opacity", "1");
  }
  return seriousAxeViolations(page);
}

/** The page is no wider than the viewport, nor is the screen's scroller. */
async function expectNarrow(page: Page) {
  await expectNoOverflow(page);
  expect(
    await scroller(page).evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(0);
}

test("the entry: in the header from tablet up, beside Filter and order on phones, absent without characters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/characters");
  await expect(page.getByRole("heading", { name: "No characters yet" })).toBeVisible();
  await expect(reworkEntry(page)).toHaveCount(0);
  // Opened directly with no character, the screen says so and leads back.
  await page.goto("/characters/rework");
  await expect(page.getByRole("heading", { name: "Nothing to rework yet" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "What should change?" })).toHaveCount(0);
  await page.getByRole("link", { name: "Back to Characters" }).click();
  await expect(page).toHaveURL(/\/characters$/);

  await createCollection(page.request, [
    { name: "Wren", script: "none" },
    { name: "Yara", script: "none" },
  ]);
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto("/characters");
  const header = page.locator("main header");
  await expect(header.getByRole("button", { name: "AI Rework", exact: true })).toBeVisible();
  await expect(reworkEntry(page)).toHaveCount(1);
  await openCollectionRework(page);
  // No filter: every character, and no choice of scope.
  await expect(page.getByRole("button", { name: "Rework 2 characters" })).toBeDisabled();
  await expect(page.getByRole("radiogroup", { name: "Characters" })).toHaveCount(0);
  await expect(
    page.getByText(
      "2 characters, one model call each. Review the changes, then choose Apply to save.",
    ),
  ).toBeVisible();

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/characters");
  const filter = page.getByRole("button", { name: /^Filter and order/ });
  await expect(filter).toBeVisible();
  await expect(header.getByRole("button", { name: "AI Rework", exact: true })).toHaveCount(0);
  await expect(reworkEntry(page)).toHaveText("AI Rework");
  const filterBox = await filter.boundingBox();
  const entryBox = await reworkEntry(page).boundingBox();
  expect(Math.abs((entryBox?.y ?? 0) - (filterBox?.y ?? Infinity))).toBeLessThanOrEqual(1);
  expect(entryBox?.x).toBeGreaterThanOrEqual((filterBox?.x ?? 0) + (filterBox?.width ?? 0));
  expect((entryBox?.x ?? 0) + (entryBox?.width ?? Infinity)).toBeLessThanOrEqual(360);
  await openCollectionRework(page);
});

test("scope follows the search, rows keep name order as answers arrive out of order, and a late answer moves neither focus nor scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  // Created out of name order, so the gallery's recent order differs from the run's.
  await createCollection(page.request, [
    { name: "Cora", script: "none", tags: ["shoal"] },
    { name: "Bram", script: "whole", creator: "Elm", tags: ["shoal"] },
    { name: "Abel", script: "two", gate: true, tags: ["shoal"] },
    { name: "Eve", script: "none", tags: ["inland"] },
    { name: "Bram", script: "two", creator: "Ash", tags: ["shoal"] },
    { name: "Dov", script: "none", tags: ["inland"] },
  ]);
  await page.goto("/characters");
  await page.getByRole("searchbox", { name: "Search characters" }).fill("shoal");
  await openCollectionRework(page);

  const scope = page.getByRole("radiogroup", { name: "Characters" });
  await expect(scope.getByRole("radio", { name: "Shown 4" })).toBeChecked();
  await expect(page.getByRole("button", { name: "Rework 4 characters" })).toBeVisible();
  await scope.getByRole("radio", { name: "All 6" }).click();
  await expect(page.getByRole("button", { name: "Rework 6 characters" })).toBeVisible();
  await scope.getByRole("radio", { name: "Shown 4" }).click();

  const base = baseOf("rcscope");
  await submitCollection(page, {
    request: ownerRequest(base, "kept-scope"),
    model: "mock-fast",
    count: 4,
  });
  await expect(dockLine(page)).toBeFocused();
  await expect(dockLine(page)).toContainText("of 4 finished");

  // Exactly the shown cards, in name order, the repeated name told apart by its creator.
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page)).toContainText(["Abel", "Bram", "Bram", "Cora"]);
  await expect(row(page, "Ash")).toContainText("Bram");
  await expect(row(page, "Elm")).toContainText("Bram");
  await expect(row(page, "Dov")).toHaveCount(0);
  await expect(row(page, "Eve")).toHaveCount(0);

  // Abel waits at the mock while the cards after it finish.
  await expect(row(page, "Ash")).toContainText("2 changes");
  await expect(row(page, "Elm")).toContainText("2 changes");
  await expect(row(page, "Cora")).toContainText("No changes suggested");
  await expect(row(page, "Abel")).toContainText("Reading");
  await expect(rows(page)).toContainText(["Abel", "Bram", "Bram", "Cora"]);
  for (const name of ["All 4", "Changed 2", "Unchanged 1", "Failed 0"]) {
    await expect(showFilter(page, name)).toBeVisible();
  }
  await expect(showFilter(page, "All 4")).toBeChecked();

  // The summary-only card opens on its summary.
  await rowButton(page, "Cora").click();
  await expect(review(page, "Cora")).toContainText(
    `The request does not apply to this card. ${base}-sum.`,
  );
  await expect(
    review(page, "Cora").getByRole("button", { name: "Reject all changes" }),
  ).toHaveCount(0);

  // An open row, focus on it and the list scrolled: Abel's late answer moves none of them.
  await rowButton(page, "Ash").click();
  await expect(review(page, "Bram, Ash")).toBeVisible();
  await expect(rowButton(page, "Ash")).toBeFocused();
  const room = await scroller(page).evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  expect(room).toBeGreaterThan(60);
  await scroller(page).evaluate((element) => {
    element.scrollTop = 40;
  });
  await releaseGate(base);
  await expect(row(page, "Abel")).toContainText("2 changes");
  await expect(rowButton(page, "Ash")).toBeFocused();
  expect(await scroller(page).evaluate((element) => element.scrollTop)).toBe(40);
  // The owner opened rows, so the filter stays where it was.
  await expect(showFilter(page, "All 4")).toBeChecked();
  await expect(showFilter(page, "Changed 3")).toBeVisible();
  await expect(rows(page)).toContainText(["Abel", "Bram", "Bram", "Cora"]);
  await expect(collectionDock(page)).toContainText("6 changes in 3 characters to apply");
});

test("review, Apply and Undo: exactly the accepted changes are saved and undone, an edited card is skipped and left", async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const [mara, nils, odo, pia, quin] = await createCollection(page.request, [
    { name: "Mara", script: "two" },
    { name: "Nils", script: "whole" },
    { name: "Odo", script: "none" },
    { name: "Pia", script: "two" },
    { name: "Quin", script: "two" },
  ]);
  const ids = { mara, nils, odo, pia, quin } as Record<string, string>;
  const before = Object.fromEntries(
    await Promise.all(
      Object.entries(ids).map(async ([key, id]) => [key, await storedCharacter(page.request, id)]),
    ),
  ) as Record<string, Awaited<ReturnType<typeof storedCharacter>>>;
  const base = baseOf("rcwalk");
  await page.goto("/characters");
  await openCollectionRework(page);
  await submitCollection(page, {
    request: ownerRequest(base, "kept-walk"),
    model: "mock-fast",
    count: 5,
  });

  await test.step("review: reject one change and one card whole", async () => {
    await expect(dockLine(page)).toHaveText("8 changes in 4 characters to apply");
    // The run ended untouched: the filter moved to the changed cards.
    await expect(showFilter(page, "Changed 4")).toBeChecked();
    await expect(rows(page)).toHaveCount(4);
    await rowButton(page, "Mara").click();
    const maraReview = review(page, "Mara");
    await expect(maraReview).toContainText(`Summary ${base}-sum.`);
    await maraReview.getByRole("button", { name: "Reject change 2 of 2" }).click();
    await expect(row(page, "Mara")).toContainText("1 of 2 accepted");
    await rowButton(page, "Nils").click();
    await review(page, "Nils").getByRole("button", { name: "Reject all changes" }).click();
    await expect(
      review(page, "Nils").getByRole("button", { name: "Restore all changes" }),
    ).toBeVisible();
    await expect(row(page, "Nils")).toContainText("0 of 2 accepted");
    await expect(dockLine(page)).toHaveText("5 changes in 3 characters to apply, 3 rejected");
  });

  await test.step("Apply: a card edited since it was read is skipped", async () => {
    await editViaApi(page.request, pia as string, { creatorNotes: "Edited in another tab." });
    await collectionDock(page).getByRole("button", { name: "Apply" }).click();
    await expect(dockLine(page)).toHaveText("Saved 3 changes in 2 characters.");
    await expect(collectionDock(page)).toContainText("1 edited since, skipped.");
    await expect(collectionDock(page).getByRole("button", { name: "Undo" })).toBeFocused();
    await expect(row(page, "Mara")).toContainText("Saved");
    await expect(row(page, "Quin")).toContainText("Saved");
    await expect(row(page, "Pia")).toContainText("Edited since, skipped");
  });

  // A second page of the same user, so this tab keeps its Undo.
  const other = await context.newPage();
  const maraName = `${before.mara?.card.name} kept-walk-acc`;
  await test.step("the sheets and the gallery hold exactly the accepted text", async () => {
    const stored = async (key: string) =>
      (await storedCharacter(page.request, ids[key] as string)).card;
    expect(await stored("mara")).toEqual({ ...before.mara?.card, name: maraName });
    expect(await stored("nils")).toEqual(before.nils?.card);
    expect(await stored("odo")).toEqual(before.odo?.card);
    expect(await stored("pia")).toEqual({
      ...before.pia?.card,
      creatorNotes: "Edited in another tab.",
    });
    expect((await stored("quin")).description).toContain(`Replaced two ${base}-rej.`);

    await other.goto("/characters");
    await expect(other.getByRole("button", { name: `Chat with ${maraName}` })).toBeVisible();
    await expect(other.getByRole("button", { name: "Chat with Nils" })).toBeVisible();
    await other.goto(`/characters/${mara}`);
    await expect(other.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(maraName);
    await expect(other.getByRole("textbox", { name: "Description", exact: true })).toHaveValue(
      before.mara?.card.description ?? "",
    );
    await other.goto(`/characters/${nils}`);
    await expect(other.getByRole("textbox", { name: "Description", exact: true })).toHaveValue(
      before.nils?.card.description ?? "",
    );
  });

  await test.step("Undo restores every saved card but one edited since, which it names", async () => {
    await editViaApi(page.request, quin as string, { creatorNotes: "Edited after Apply." });
    await collectionDock(page).getByRole("button", { name: "Undo" }).click();
    await expect(dockLine(page)).toHaveText("Undo restored 1 change in 1 character.");
    await expect(collectionDock(page)).toContainText("1 edited since, left as it is.");
    await expect(row(page, "Mara")).toContainText("Restored");
    await expect(row(page, "Quin")).toContainText("Edited since, left as it is");
    await expect(collectionDock(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
    await expect(collectionDock(page).getByRole("button", { name: "Done" })).toBeFocused();

    expect((await storedCharacter(page.request, mara as string)).card).toEqual(before.mara?.card);
    const quinNow = (await storedCharacter(page.request, quin as string)).card;
    expect(quinNow.creatorNotes).toBe("Edited after Apply.");
    expect(quinNow.name).toBe(`${before.quin?.card.name} kept-walk-acc`);
    await other.goto("/characters");
    await expect(other.getByRole("button", { name: "Chat with Mara" })).toBeVisible();
    await expect(other.getByRole("button", { name: `Chat with ${maraName}` })).toHaveCount(0);
    await other.goto(`/characters/${mara}`);
    await expect(other.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Mara");
  });

  await test.step("Done returns to the gallery, focus on its AI Rework", async () => {
    await collectionDock(page).getByRole("button", { name: "Done" }).click();
    await expect(page).toHaveURL(/\/characters$/);
    await expect(reworkEntry(page)).toBeFocused();
    await expect(collectionDock(page)).toHaveCount(0);
  });
});

test("a provider cooldown survives an early timer and resumes only the unfinished card", async ({
  page,
}) => {
  const start = Date.now();
  await page.clock.install({ time: start });
  await createCollection(page.request, [
    { name: "Fern", script: "two" },
    { name: "Gus", script: "two" },
  ]);
  await page.goto("/characters");
  await openCollectionRework(page);
  const calls: string[] = [];
  await page.route("**/api/creator/rework", async (route) => {
    const { characterId } = route.request().postDataJSON();
    calls.push(characterId);
    if (calls.length > 1) return route.continue();
    // Both cards must be in flight when the first response pauses dispatch.
    await expect.poll(() => calls.length).toBe(2);
    await route.fulfill({
      contentType: "application/x-ndjson",
      body: `${JSON.stringify({ type: "error", code: "upstream_busy", retryAfterS: 60 })}\n`,
    });
  });
  await submitCollection(page, {
    request: ownerRequest(baseOf("rccooldown"), "cooldown"),
    model: "mock-fast",
    count: 2,
  });
  const resume = page.getByRole("button", { name: "Rework remaining 1" });
  await expect(resume).toBeDisabled();
  await expect(dockLine(page)).toHaveText("2 changes in 1 character to apply");
  // The timer fires on schedule, but the wall clock has moved backwards.
  await page.clock.setSystemTime(start - 120_000);
  await page.clock.fastForward(61_000);
  await expect(resume).toBeDisabled();
  await page.clock.fastForward(150_000);
  await expect(resume).toBeEnabled();
  await resume.click();
  await expect(dockLine(page)).toHaveText("4 changes in 2 characters to apply");
  expect(calls).toHaveLength(3);
  expect(calls[0]).not.toBe(calls[1]);
  expect(calls[2]).toBe(calls[0]);
});

test("Stop keeps what arrived and Rework remaining reads the rest", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // A stalled card's first attempt stops after its first change and holds the stream open.
  await createCollection(page.request, [
    { name: "Fern", script: "stall" },
    { name: "Gus", script: "stall" },
    { name: "Hal", script: "stall" },
    // Never read before Stop, so read in full on its first attempt.
    { name: "Ivo", script: "two" },
  ]);
  const base = baseOf("rcstop");
  await page.goto("/characters");
  await openCollectionRework(page);
  await submitCollection(page, {
    request: ownerRequest(base, "kept-stop"),
    model: "mock-fast",
    count: 4,
  });
  for (const name of ["Fern", "Gus", "Hal"]) {
    await expect(row(page, name)).toContainText("Reading, 1 change");
  }
  await expect(row(page, "Ivo")).toContainText("Waiting");
  await collectionDock(page).getByRole("button", { name: "Stop" }).click();

  await expect(page.getByText("Stopped. 1 character was not read.")).toBeVisible();
  await expect(dockLine(page)).toHaveText("3 changes in 3 characters to apply");
  await expect(showFilter(page, "Changed 3")).toBeChecked();
  for (const name of ["Fern", "Gus", "Hal"]) {
    await expect(row(page, name)).toContainText("Stopped, 1 change");
  }
  await expect
    .poll(async () => (await upstreamRecords(`${base}-req`)).map((record) => record.aborted))
    .toEqual([true, true, true]);

  await page.getByRole("button", { name: "Rework remaining 4" }).click();
  await expect(dockLine(page)).toBeFocused();
  await expect(dockLine(page)).toHaveText("8 changes in 4 characters to apply");
  for (const name of ["Fern", "Gus", "Hal", "Ivo"]) {
    await expect(row(page, name)).toContainText("2 changes");
  }
  await expect(page.getByRole("button", { name: /^Rework remaining/ })).toHaveCount(0);
  expect(await upstreamRecords(`${base}-req`)).toHaveLength(7);
});

test("leaving asks first: Stay keeps the run, Leave drops it without a trace", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createCollection(page.request, [
    { name: "Juno", script: "two" },
    { name: "Kit", script: "two" },
  ]);
  const base = baseOf("rcleave");
  const request = ownerRequest(base, "kept-leave");
  await page.goto("/characters");
  await openCollectionRework(page);
  await submitCollection(page, { request, model: "mock-fast", count: 2 });
  await expect(dockLine(page)).toHaveText("4 changes in 2 characters to apply");

  const back = page.locator("main header").getByRole("link", { name: "Characters" });
  const leave = page.getByRole("alertdialog", { name: "Leave and drop this rework?" });
  await back.click();
  await leave.getByRole("button", { name: "Stay" }).click();
  await expect(leave).toHaveCount(0);
  await expect(page).toHaveURL(/\/characters\/rework$/);
  await expect(rows(page)).toHaveCount(2);
  await expect(dockLine(page)).toHaveText("4 changes in 2 characters to apply");

  await back.click();
  await leave.getByRole("button", { name: "Leave" }).click();
  await expect(page).toHaveURL(/\/characters$/);
  await expect(page.getByRole("heading", { level: 1, name: /Characters/ })).toBeVisible();
  await expect(collectionDock(page)).toHaveCount(0);
  for (const mark of ["req", "rej", "why", "sum"]) {
    expect(await page.content()).not.toContain(`${base}-${mark}`);
  }
  // The request went with the run.
  await openCollectionRework(page);
  await expect(page.getByRole("textbox", { name: "What should change?" })).toHaveValue("");
  await expect(rows(page)).toHaveCount(0);
});

test("Apply refuses a selection that breaks a field limit: no save, the card opens on the field", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const zed = longName("Zed");
  const [abby] = await createCollection(page.request, [
    { name: "Abby", script: "two" },
    { name: zed, script: "long" },
  ]);
  const abbyBefore = await storedCharacter(page.request, abby as string);
  const base = baseOf("rclong");
  await page.goto("/characters");
  await openCollectionRework(page);
  await submitCollection(page, {
    request: ownerRequest(base, "kept-long"),
    model: "mock-fast",
    count: 2,
  });
  await expect(dockLine(page)).toHaveText("4 changes in 2 characters to apply");
  // Without the change that cuts the name's tail (second in the name), the title's growth makes it too long.
  await rowButton(page, "Zed").click();
  await review(page, zed).getByRole("button", { name: "Reject change 2 of 2" }).click();
  await rowButton(page, "Zed").click();
  await expect(rowButton(page, "Zed")).toHaveAttribute("aria-expanded", "false");

  const patches: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH") patches.push(request.url());
  });
  await collectionDock(page).getByRole("button", { name: "Apply" }).click();
  await expect(dockLine(page)).toHaveText("1 character can't be applied as selected.");
  await expect(rowButton(page, "Zed")).toHaveAttribute("aria-expanded", "true");
  await expect(
    review(page, zed).getByText(
      "Apply would make Name too long. Restore or reject a change in it.",
    ),
  ).toBeFocused();
  expect(patches).toEqual([]);
  await expect(row(page, "Abby")).toContainText("2 changes");
  expect((await storedCharacter(page.request, abby as string)).card).toEqual(abbyBefore.card);
});

test("at 360px every phase fits the screen and passes axe", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await createCollection(page.request, [
    { name: "Lark", script: "two", gate: true },
    { name: "Moss", script: "two" },
  ]);
  const base = baseOf("rcphone");
  await page.goto("/characters");
  await openCollectionRework(page);

  await test.step("composing", async () => {
    await expectNarrow(page);
    expect(await axeSettled(page)).toEqual([]);
  });
  await submitCollection(page, {
    request: ownerRequest(base, "kept-phone"),
    model: "mock-fast",
    count: 2,
  });

  await test.step("running", async () => {
    await expect(row(page, "Moss")).toContainText("2 changes");
    await expect(row(page, "Lark")).toContainText("Reading");
    await expect(collectionDock(page).getByRole("button", { name: "Stop" })).toBeVisible();
    await expectNarrow(page);
    const box = await collectionDock(page).boundingBox();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(360);
    expect(await axeSettled(page)).toEqual([]);
    // Choosing the filter already checked still counts as choosing.
    await expect(showFilter(page, "All 2")).toBeChecked();
    await showFilter(page, "All 2").click();
  });

  await releaseGate(base);
  await test.step("review with an open card", async () => {
    await expect(dockLine(page)).toHaveText("4 changes in 2 characters to apply");
    // A card changed, and the owner's choice of All stays.
    await expect(showFilter(page, "Changed 2")).toBeVisible();
    await expect(showFilter(page, "All 2")).toBeChecked();
    await rowButton(page, "Moss").click();
    await expect(review(page, "Moss")).toContainText(`Summary ${base}-sum.`);
    await expectNarrow(page);
    expect(await axeSettled(page)).toEqual([]);
  });

  await test.step("applied", async () => {
    await collectionDock(page).getByRole("button", { name: "Apply" }).click();
    await expect(dockLine(page)).toHaveText("Saved 4 changes in 2 characters.");
    await expectNarrow(page);
    expect(await axeSettled(page)).toEqual([]);
  });
});
