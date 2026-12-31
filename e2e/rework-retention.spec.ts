import type { Page, Route } from "@playwright/test";
import { expectUpstreamAborted, upstreamRecords } from "./support/chat.ts";
import {
  review as cardReview,
  collectionDock,
  createCollectionCharacter,
  dockLine,
  openCollectionRework,
  rowButton,
  rows,
  submitCollection,
} from "./support/collection-rework.ts";
import { CANARY_MARKER, canary } from "./support/env.ts";
import { expectFieldsClean, expectPageWithout, journey } from "./support/retention.ts";
import {
  changes,
  createReworkCharacter,
  dock,
  openRework,
  submitRework,
} from "./support/rework.ts";
import { ownerRequest } from "./support/rework-fixtures.ts";
import { expect } from "./support/test.ts";
import type { MockModel } from "./support/upstream.ts";

/**
 * Rework's rows of the retention matrix (e2e/retention-matrix.ts). The
 * request, the reasons, the rejected change and the summary carry marks of
 * one canary (`-req`, `-why`, `-rej`, `-sum`); an accepted change writes a
 * `kept-` text, which persists by design (e2e/support/rework-fixtures.ts).
 */

const request = (page: Page) => page.getByRole("textbox", { name: "What should change?" });
const sheet = (page: Page) => page.getByRole("textbox", { name: "Description", exact: true });
/** Every mark but the request's, which Discard keeps in the tab. */
const proposed = (base: string) => ["rej", "why", "sum"].map((mark) => `${base}-${mark}`);

/** What Apply persisted: the accepted change, and nothing of the rejected one or the request. */
async function expectApplied(page: Page, id: string, accepted: string) {
  const stored = async () => (await page.request.get(`/api/characters/${id}`)).text();
  await expect.poll(stored).toContain(accepted);
  expect(await stored()).not.toContain(CANARY_MARKER);
}

journey(
  "the rework of a card",
  async ({ leave, page, row }) => {
    const id = await createReworkCharacter(page.request, "kept-card");
    await page.goto(`/characters/${id}`);
    /** The sheet's rework sent to `model`; the request reached it. */
    const rework = async (label: string, model: MockModel) => {
      const base = canary(label);
      await expect(sheet(page)).toBeVisible();
      await openRework(page);
      await submitRework(page, { request: ownerRequest(base, `kept-${label}`), model });
      await expect.poll(async () => (await upstreamRecords(`${base}-req`)).length).toBe(1);
      return base;
    };
    /** Answered in full and under review. */
    const review = async (label: string) => {
      // The summary is not shown beside changes: the stream the tab reads is its proof.
      let stream = "";
      const record = async (route: Route) => {
        const response = await route.fetch();
        stream = await response.text();
        await route.fulfill({ response, body: stream });
      };
      await page.route("**/api/creator/rework", record, { times: 1 });
      const base = await rework(label, "mock-fast");
      await expect(dock(page).getByRole("status")).toHaveText("3 changes to apply");
      await expect(page.locator("main")).toContainText(`${base}-rej`);
      await expect(page.locator("main")).toContainText(`${base}-why`);
      expect(stream).toContain(`${base}-sum`);
      return base;
    };

    await row("rwok", async () => {
      await review("rwok");
    });
    await leave();
    await row("rwreload", async () => {
      await review("rwreload");
      await page.reload();
      await expect(sheet(page)).toBeVisible();
      await expect(dock(page)).toHaveCount(0);
      await expectPageWithout(page);
    });
    await row("rwnav", async () => {
      await review("rwnav");
      await page.getByRole("link", { name: "Characters" }).first().click();
      await expect(page.getByRole("heading", { level: 1, name: "Characters" })).toBeVisible();
      await page.goBack();
      // Leaving the sheet ended the review: nothing of it comes back with the sheet.
      await expect(sheet(page)).toBeVisible();
      await expect(dock(page)).toHaveCount(0);
      await expectPageWithout(page);
    });
    await row("rwdiscard", async () => {
      const base = await review("rwdiscard");
      await dock(page).getByRole("button", { name: "Discard" }).click();
      await expect(dock(page)).toHaveCount(0);
      await expectPageWithout(page, ...proposed(base));
      // The request stays in tab memory while the sheet is shown.
      await openRework(page);
      await expect(request(page)).toHaveValue(ownerRequest(base, "kept-rwdiscard"));
    });
    await leave();
    await row("rwstop", async () => {
      const base = await rework("rwstop", "mock-stall");
      await expect(changes(page)).toHaveCount(1);
      await dock(page).getByRole("button", { name: "Stop" }).click();
      await expect(dock(page)).toContainText("Stopped. 1 change arrived.");
      await expectUpstreamAborted(`${base}-req`);
    });
    await leave();
    await row("rwerr", async () => {
      // The mock's error body echoes the request; the app must not pass it on anywhere.
      const base = await rework("rwerr", "mock-error");
      await expect(dock(page)).toContainText("The model stopped before it finished.");
      await expectPageWithout(page, `${base}-req`);
    });
    await leave();
    await row("rwapply", async () => {
      await review("rwapply");
      await page.getByRole("button", { name: "Reject change 2 of 3" }).click();
      await dock(page).getByRole("button", { name: "Apply 2 changes" }).click();
      await expect(dock(page)).toContainText("Applied 2 changes.");
      await expectApplied(page, id, "kept-rwapply-lore");
    });
  },
  async (page) => {
    await expectFieldsClean(page);
    await expect(dock(page)).toHaveCount(0);
  },
);

/** The collection screen shows nothing a run held. */
async function expectCollectionEmpty(page: Page) {
  await expectFieldsClean(page);
  await expect(collectionDock(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(0);
}

journey(
  "the rework of a collection",
  async ({ leave, page, row }) => {
    const id = await createCollectionCharacter(page.request, { name: "Rook", script: "two" });
    await page.goto("/characters");
    await openCollectionRework(page);
    /** The one card's rework answered in full, its row open under review. */
    const review = async (label: string) => {
      const base = canary(label);
      await submitCollection(page, {
        request: ownerRequest(base, `kept-${label}`),
        model: "mock-fast",
        count: 1,
      });
      await expect(dockLine(page)).toHaveText("2 changes in 1 character to apply");
      expect(await upstreamRecords(`${base}-req`)).toHaveLength(1);
      await rowButton(page, "Rook").click();
      for (const text of proposed(base)) await expect(cardReview(page, "Rook")).toContainText(text);
      return base;
    };

    await row("rcok", async () => {
      await review("rcok");
    });
    await leave();
    await row("rcreload", async () => {
      await review("rcreload");
      await page.reload();
      await expect(request(page)).toBeVisible();
      await expectCollectionEmpty(page);
      await expectPageWithout(page);
    });
    await row("rcnav", async () => {
      await review("rcnav");
      await page.locator("main header").getByRole("link", { name: "Characters" }).click();
      await page
        .getByRole("alertdialog", { name: "Leave and drop this rework?" })
        .getByRole("button", { name: "Leave" })
        .click();
      await expect(page).toHaveURL(/\/characters$/);
      await expect(page.getByRole("heading", { level: 1, name: /Characters/ })).toBeVisible();
      await page.goBack();
      // Leaving the screen ended the run: nothing of it comes back with the screen.
      await expect(request(page)).toBeVisible();
      await expectCollectionEmpty(page);
      await expectPageWithout(page);
    });
    await row("rcdiscard", async () => {
      const base = await review("rcdiscard");
      await collectionDock(page).getByRole("button", { name: "Discard" }).click();
      await expect(collectionDock(page)).toHaveCount(0);
      await expectPageWithout(page, ...proposed(base));
      await expect(request(page)).toHaveValue(ownerRequest(base, "kept-rcdiscard"));
    });
    await leave();
    await row("rcapply", async () => {
      await review("rcapply");
      const card = cardReview(page, "Rook");
      await card.getByRole("button", { name: "Reject change 2 of 2" }).click();
      await collectionDock(page).getByRole("button", { name: "Apply" }).click();
      await expect(dockLine(page)).toHaveText("Saved 1 change in 1 character.");
      await expectApplied(page, id, "kept-rcapply-acc");
    });
  },
  expectCollectionEmpty,
);
