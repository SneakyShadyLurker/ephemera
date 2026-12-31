import type { Page } from "@playwright/test";
import { tile } from "./support/cards.ts";
import {
  ART_TIMEOUT,
  BRAINSTORM_COPY,
  brainstorm,
  COPY,
  createCard,
  expectBatch,
  IMAGES,
  ideaRows,
  KEEP_BEFORE_PORTRAITS,
  KEEP_WITHOUT_PORTRAIT,
  kindControl,
  listCharacters,
  openArtOptions,
  portraits,
} from "./support/creator.ts";
import {
  brainstormIdea,
  brainstormRequest,
  cardName,
  keptBase,
  mark,
  ownerDescription,
} from "./support/creator-fixtures.ts";
import {
  choose,
  expectNoOverflow,
  patchSettings,
  seriousAxeViolations,
} from "./support/entities.ts";
import { holds } from "./support/scan.ts";
import { expect, test } from "./support/test.ts";

/*
 * AI card creation against the mock upstream and the mock ComfyUI. Stop,
 * Rewrite, Discard, the second draft and a failing model run in
 * creator-retention.spec.ts.
 */

const heading = (page: Page, name: string) => page.getByRole("heading", { name, level: 2 });

/** The gallery opened on its note about the card just kept. */
async function expectKept(page: Page, name: string) {
  const note = page.getByRole("status").filter({ hasText: `Kept ${name}` });
  await expect(note).toBeVisible({ timeout: ART_TIMEOUT });
  await expect(page).toHaveURL(/\/characters$/);
}

/** The body of the next request the page posts to a creator route. */
const posted = async (page: Page, route: "card" | "art") => {
  const request = await page.waitForRequest(
    (sent) => new URL(sent.url()).pathname === `/api/creator/${route}` && sent.method() === "POST",
  );
  return request.postDataJSON();
};

test("a Subject is written and painted, and Keep saves it with the portrait picked", async ({
  comfy,
  page,
  request,
}) => {
  const scope = await comfy();
  const base = keptBase();
  const name = cardName("subject", base);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expect(heading(page, name)).toBeVisible();
  await expect(page.locator("main")).toContainText(mark(base, "card"));
  await expectBatch(page);
  const radios = portraits(page).getByRole("radio");
  await radios.first().focus();
  for (const at of [1, 2]) {
    await page.keyboard.press("ArrowRight");
    await expect(radios.nth(at)).toHaveAttribute("aria-checked", "true");
  }

  const label = `Portrait of ${name}, option 3 of 4`;
  await page.getByRole("button", { name: `${label}: show larger` }).click();
  const viewer = page.getByRole("dialog", { name: label });
  await expect(viewer.getByRole("img", { name: label })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);

  // Only an intercepted request shows a file it uploads.
  let sent: Buffer = Buffer.alloc(0);
  await page.route("**/api/characters/*/portrait", async (route) => {
    sent = route.request().postDataBuffer() ?? sent;
    await route.continue();
  });
  await page.getByRole("button", { name: COPY.subject.keep }).click();
  await expectKept(page, name);
  expect(IMAGES.filter((image) => holds(sent, mark(base, image)))).toEqual(["img2"]);
  await expect(tile(page, name).locator("img")).toHaveAttribute("src", /\/portrait\/image/);
  const kept = (await listCharacters(request)).filter((character) => character.name === name);
  expect(kept).toEqual([expect.objectContaining({ portrait: expect.any(Number) })]);
  await scope.expectClean();
});

test("a Scenario is kept without a portrait while its first is still being made", async ({
  comfy,
  page,
  request,
}) => {
  const scope = await comfy({ stall: true });
  const base = keptBase();
  const name = cardName("scenario", base);
  await createCard(page, {
    kind: "scenario",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expect(heading(page, name)).toBeVisible();
  await expect.poll(async () => (await scope.state()).running, { timeout: ART_TIMEOUT }).toBe(true);
  await page.getByRole("button", { name: KEEP_BEFORE_PORTRAITS }).click();
  await expectKept(page, name);
  const kept = (await listCharacters(request)).filter((character) => character.name === name);
  expect(kept).toEqual([expect.objectContaining({ portrait: null })]);
  await scope.expectClean();
});

test("a failed batch and a failed portrait upload are both made good", async ({
  comfy,
  page,
  request,
}) => {
  const scope = await comfy({ fail: true, after: 2 });
  const base = keptBase();
  const name = cardName("subject", base);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expect(page.getByText("2 of 4 portraits arrived before the art failed.")).toBeVisible({
    timeout: ART_TIMEOUT,
  });
  await expect(portraits(page).getByRole("radio")).toHaveCount(2);
  await scope.expectClean();
  await scope.configure({});
  await page.getByRole("button", { name: "New art" }).click();
  await expectBatch(page);

  const uploads = "**/api/characters/*/portrait";
  await page.route(uploads, (route) => route.fulfill({ status: 500, json: { error: "internal" } }));
  await page.getByRole("button", { name: COPY.subject.keep }).click();
  await expect(page.getByRole("alert")).toContainText(`Kept ${name} without its portrait.`, {
    timeout: ART_TIMEOUT,
  });
  await page.unroute(uploads);
  await page.getByRole("button", { name: "Try the portrait again" }).click();
  await expectKept(page, name);
  const kept = (await listCharacters(request)).filter((character) => character.name === name);
  expect(kept).toEqual([expect.objectContaining({ portrait: expect.any(Number) })]);
});

test("the choices in Describe and under New art reach the card and its art", async ({
  comfy,
  page,
}) => {
  const scope = await comfy();
  await page.goto("/characters/create");
  await page.getByRole("textbox", { name: COPY.subject.field }).fill(ownerDescription(keptBase()));
  await choose(page, "Model", "mock-fast");
  await choose(page, "Reasoning", "Extra high");
  await choose(page, "Look", "Vintage film");
  await page
    .getByRole("group", { name: "Composition", exact: true })
    .getByRole("button", { name: "Diptych", exact: true })
    .click();
  const first = Promise.all([posted(page, "card"), posted(page, "art")]);
  await page.getByRole("button", { name: COPY.subject.create }).click();
  const chosen = { model: "mock-fast", reasoning: "xhigh" };
  expect(await first).toEqual([
    expect.objectContaining(chosen),
    expect.objectContaining({ ...chosen, composition: "diptych", look: "film" }),
  ]);
  await expectBatch(page);

  await openArtOptions(page);
  await choose(page, "Prompt model", "mock-lowonly");
  await choose(page, "Look", "Auto");
  const next = posted(page, "art");
  const direction = page.getByRole("textbox", { name: "Direction for the next art" });
  await direction.fill("Golden hour on a rooftop");
  await direction.press("Enter");
  const body = await next;
  // The model offers low reasoning alone, the nearest level under the card's.
  expect(body).toMatchObject({
    model: "mock-lowonly",
    reasoning: "low",
    composition: "diptych",
    direction: "Golden hour on a rooftop",
  });
  expect(body).not.toHaveProperty("look");
  await expect(page.getByRole("button", { name: "New art" })).toBeEnabled({
    timeout: ART_TIMEOUT,
  });
  await scope.expectClean();
});

test("leaving with a card not kept asks first", async ({ page, request }) => {
  const base = keptBase();
  const name = cardName("group", base);
  await createCard(page, {
    kind: "group",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expect(heading(page, name)).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Characters", exact: true }).click();
  const guard = page.getByRole("alertdialog", { name: "Leave and lose it?" });
  await expect(guard).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(guard).toHaveCount(0);
  await expect(heading(page, name)).toBeVisible();
  // Without a ComfyUI address the card is kept alone.
  await page.getByRole("button", { name: KEEP_WITHOUT_PORTRAIT }).click();
  await expectKept(page, name);
  expect((await listCharacters(request)).map((character) => character.name)).toContain(name);
});

test("a brainstorm is adjusted, switched and picked into Describe, then written as a card", async ({
  page,
}) => {
  const base = keptBase();
  await brainstorm(page, {
    request: brainstormRequest(base, { kind: "scenario" }),
    model: "mock-fast",
  });
  const rows = ideaRows(page);
  const idea = (round: number, n: number) =>
    brainstormIdea(round === 3 ? "subject" : "scenario", base, round, n);
  const settled = page.getByRole("status").filter({ hasText: BRAINSTORM_COPY.complete });
  await expect(settled).toBeVisible();
  await kindControl(page).expectSelected("scenario");
  await expect(rows).toHaveCount(10);

  // Feedback keeps 3 word for word; the rest are fresh.
  await page.getByRole("textbox", { name: BRAINSTORM_COPY.feedback }).fill("Keep 3, darker.");
  await page.getByRole("button", { name: "Send adjustment", exact: true }).first().click();
  await expect(rows.first()).toContainText(idea(2, 1).pitch);
  await expect(rows.nth(2)).toContainText(idea(1, 3).pitch);
  await expect(settled).toBeVisible();

  await kindControl(page).choose("subject");
  await expect(rows.first()).toContainText(idea(3, 1).pitch);
  await expect(settled).toBeVisible();
  const describe = page.getByRole("textbox", { name: COPY.subject.field });
  await rows.nth(2).getByRole("button").click();
  await expect(describe).toHaveValue(idea(3, 3).brief);
  await page.getByRole("button", { name: BRAINSTORM_COPY.back }).click();
  await rows.nth(4).getByRole("button").click();
  await expect(describe).toHaveValue(idea(3, 5).brief);
  await choose(page, "Model", "mock-fast");
  await page.getByRole("button", { name: COPY.subject.create }).click();
  await expect(heading(page, cardName("subject", base))).toBeVisible();
});

test("Describe and a painted card fit desktop and phone layouts and pass axe", async ({
  comfy,
  page,
  request,
}) => {
  const expectFit = async (primary: string) => {
    for (const { width, height, colorScheme } of [
      { width: 1440, height: 900, colorScheme: "dark" },
      { width: 360, height: 780, colorScheme: "light" },
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      const action = page.getByRole("button", { name: primary });
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeInViewport({ ratio: 1 });
      await expectNoOverflow(page);
      expect(await seriousAxeViolations(page)).toEqual([]);
    }
  };
  await comfy();
  await patchSettings(request, { model: "mock-fast" });
  await page.goto("/characters/create");
  await page.getByRole("textbox", { name: COPY.subject.field }).fill(ownerDescription(keptBase()));
  await expectFit(COPY.subject.create);
  await page.getByRole("button", { name: COPY.subject.create }).click();
  await expectBatch(page);
  await expectFit(COPY.subject.keep);
});
