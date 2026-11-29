import { type APIRequestContext, expect, type Page } from "@playwright/test";
import { type CollectionScript, collectionCharacter } from "./collection-rework-fixtures.ts";
import { choose, createCharacterViaApi } from "./entities.ts";
import { UPSTREAM_PORT } from "./env.ts";
import { unsafe } from "./test.ts";
import type { MockModel } from "./upstream.ts";

/** AI Rework over the whole collection as the owner drives it (e2e/rework-collection.spec.ts). */

/** A saved character answered by `script` (collection-rework-fixtures.ts); returns its id. */
export async function createCollectionCharacter(
  request: APIRequestContext,
  card: Parameters<typeof collectionCharacter>[0],
): Promise<string> {
  const { name, ...fields } = collectionCharacter(card);
  return createCharacterViaApi(request, name, fields);
}

/** Several of them, one after another so the gallery's recent order follows; returns their ids. */
export async function createCollection(
  request: APIRequestContext,
  cards: {
    name: string;
    script: CollectionScript;
    gate?: boolean;
    creator?: string;
    tags?: string[];
  }[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const card of cards) ids.push(await createCollectionCharacter(request, card));
  return ids;
}

/** A stored character's card fields and revision, read through the API. */
export async function storedCharacter(request: APIRequestContext, id: string) {
  const response = await request.get(`/api/characters/${id}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as {
    card: Record<string, unknown> & { name: string; description: string };
    revision: number;
  };
}

/** Edits a character through the API, as another tab would; returns the new revision. */
export async function editViaApi(
  request: APIRequestContext,
  id: string,
  patch: Record<string, unknown>,
): Promise<number> {
  const { revision } = await storedCharacter(request, id);
  const response = await request.patch(`/api/characters/${id}`, {
    headers: unsafe(),
    data: { ...patch, revision },
  });
  expect(response.status()).toBe(200);
  return ((await response.json()) as { revision: number }).revision;
}

/** Lets every precise call held by the run of `requestBase` answer. */
export async function releaseGate(requestBase: string) {
  const response = await fetch(`http://127.0.0.1:${UPSTREAM_PORT}/__release`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: requestBase }),
  });
  expect(response.status).toBe(204);
}

/** The gallery's AI Rework: the header action from tablet up, beside Filter and order on phones. */
export const reworkEntry = (page: Page) =>
  page.getByRole("button", { name: "AI Rework", exact: true });

/** Opens the screen from the gallery; the request field has focus on a fine pointer. */
export async function openCollectionRework(page: Page) {
  await reworkEntry(page).click();
  await expect(page).toHaveURL(/\/characters\/rework$/);
  await expect(page.getByRole("textbox", { name: "What should change?" })).toBeVisible();
}

/** The bar under the screen's scroller. */
export const collectionDock = (page: Page) => page.getByRole("region", { name: "AI Rework" });

/** The dock's status line: the bar's first paragraph, which takes focus when a run starts. */
export const dockLine = (page: Page) => collectionDock(page).locator("p").first();

/** The run's rows, in order. */
export const rows = (page: Page) =>
  page.getByRole("list", { name: "Characters" }).getByRole("listitem");

/** The row holding `text`: a name, or a creator caption where names repeat. */
export const row = (page: Page, text: string) => rows(page).filter({ hasText: text });

/** A row's disclosure: the button named by its name, caption and status. */
export const rowButton = (page: Page, text: string) =>
  row(page, text).locator("button[aria-expanded]").first();

/** A card's review, labelled by its name (and caption where names repeat). */
export const review = (page: Page, label: string) =>
  page.getByRole("group", { name: label, exact: true });

/** The review filter's radio, named with its count. */
export const showFilter = (page: Page, name: string) =>
  page.getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name, exact: true });

/** Writes the request, picks the model and sends it; the dock's line then has focus. */
export async function submitCollection(
  page: Page,
  { request, model, count }: { request: string; model: MockModel; count: number },
) {
  await page.getByRole("textbox", { name: "What should change?" }).fill(request);
  await choose(page, "Model", model);
  await page
    .getByRole("button", { name: `Rework ${count} character${count === 1 ? "" : "s"}` })
    .click();
  await expect(collectionDock(page)).toBeVisible();
}
