import { upstreamRecords } from "./support/chat.ts";
import {
  collectionDock,
  createCollection,
  dockLine,
  editViaApi,
  openCollectionRework,
  releaseGate,
  review,
  row,
  rowButton,
  rows,
  storedCharacter,
  submitCollection,
} from "./support/collection-rework.ts";
import { expectNoOverflow, seriousAxeViolations } from "./support/entities.ts";
import { ownerRequest } from "./support/rework-fixtures.ts";
import { expect, test } from "./support/test.ts";

/*
 * AI Rework over the whole collection, against the mock upstream: each card
 * names how its precise call is answered (e2e/support/collection-rework-fixtures.ts).
 * Scheduling, failures and the write passes are proven in
 * apps/web/src/rework/collection/store.test.ts.
 */

/** A request base of the test's own, so its upstream records and gate are apart. */
const baseOf = (label: string) => `${label}${crypto.randomUUID().slice(0, 8)}`;

test("the shown characters are reworked, reviewed and applied, and Undo restores them", async ({
  page,
}) => {
  const [mara = "", nils = "", odo = "", pia = ""] = await createCollection(page.request, [
    { name: "Mara", script: "two", tags: ["shoal"] },
    { name: "Nils", script: "two", tags: ["shoal"] },
    { name: "Odo", script: "none", tags: ["shoal"] },
    { name: "Pia", script: "two", tags: ["shoal"] },
    { name: "Quin", script: "two", tags: ["inland"] },
  ]);
  const cardOf = async (id: string) => (await storedCharacter(page.request, id)).card;
  const before = { mara: await cardOf(mara), nils: await cardOf(nils), odo: await cardOf(odo) };
  const base = baseOf("rcwalk");
  await page.goto("/characters");
  await page.getByRole("searchbox", { name: "Search characters" }).fill("shoal");
  await openCollectionRework(page);
  await submitCollection(page, {
    request: ownerRequest(base, "kept-walk"),
    model: "mock-fast",
    count: 4,
  });

  await expect(dockLine(page)).toHaveText("6 changes in 3 characters to apply");
  // The run ended untouched: the list shows the changed cards.
  await expect(rows(page)).toHaveCount(3);
  await rowButton(page, "Mara").click();
  await expect(review(page, "Mara")).toContainText(`Summary ${base}-sum.`);
  await review(page, "Mara").getByRole("button", { name: "Reject change 2 of 2" }).click();
  await rowButton(page, "Nils").click();
  await review(page, "Nils").getByRole("button", { name: "Reject all changes" }).click();
  await expect(dockLine(page)).toHaveText("3 changes in 2 characters to apply, 3 rejected");

  // Edited in another tab since it was read: skipped, never overwritten.
  await editViaApi(page.request, pia, { creatorNotes: "Edited in another tab." });
  const edited = await cardOf(pia);
  await collectionDock(page).getByRole("button", { name: "Apply" }).click();
  await expect(dockLine(page)).toHaveText("Saved 1 change in 1 character.");
  await expect(row(page, "Pia")).toContainText("Edited since, skipped");
  expect(await cardOf(mara)).toEqual({ ...before.mara, name: "Mara kept-walk-acc" });
  expect(await cardOf(nils)).toEqual(before.nils);
  expect(await cardOf(odo)).toEqual(before.odo);
  expect(await cardOf(pia)).toEqual(edited);

  await collectionDock(page).getByRole("button", { name: "Undo" }).click();
  await expect(dockLine(page)).toHaveText("Undo restored 1 change in 1 character.");
  expect(await cardOf(mara)).toEqual(before.mara);
  await collectionDock(page).getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("button", { name: "Chat with Mara", exact: true })).toBeVisible();
});

test("Stop keeps what arrived, Rework remaining reads the rest, and leaving asks first", async ({
  page,
}) => {
  // A stalled card's first attempt stops after its first change and holds the stream open.
  await createCollection(page.request, [
    { name: "Fern", script: "stall" },
    { name: "Gus", script: "stall" },
    { name: "Hal", script: "stall" },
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
  await expect(dockLine(page)).toHaveText("3 changes in 3 characters to apply");
  await expect
    .poll(async () => (await upstreamRecords(`${base}-req`)).map((record) => record.aborted))
    .toEqual([true, true, true]);

  await page.getByRole("button", { name: "Rework remaining 4" }).click();
  await expect(dockLine(page)).toHaveText("8 changes in 4 characters to apply");

  await page.locator("main header").getByRole("link", { name: "Characters" }).click();
  await page
    .getByRole("alertdialog", { name: "Leave and drop this rework?" })
    .getByRole("button", { name: "Stay" })
    .click();
  await expect(rows(page)).toHaveCount(4);
});

test("every phase fits a phone and passes axe", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await createCollection(page.request, [
    { name: "Lark", script: "two", gate: true },
    { name: "Moss", script: "two" },
  ]);
  const base = baseOf("rcphone");
  const fits = async () => {
    // The dock's rise is a script animation, which the axe helper does not wait for.
    const dock = collectionDock(page);
    if ((await dock.count()) > 0) await expect(dock).toHaveCSS("opacity", "1");
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  };
  await page.goto("/characters");
  await openCollectionRework(page);
  await fits();
  await submitCollection(page, {
    request: ownerRequest(base, "kept-phone"),
    model: "mock-fast",
    count: 2,
  });
  await expect(row(page, "Moss")).toContainText("2 changes");
  await expect(collectionDock(page).getByRole("button", { name: "Stop" })).toBeInViewport();
  await fits();
  await releaseGate(base);
  await expect(dockLine(page)).toHaveText("4 changes in 2 characters to apply");
  await rowButton(page, "Moss").click();
  await expect(review(page, "Moss")).toBeVisible();
  await fits();
});
