import type { Page } from "@playwright/test";
import { type CardFile, uniqueName } from "./support/cards.ts";
import {
  chooseCharacter,
  headerAction,
  lastReply,
  openChat,
  send,
  upstreamRecords,
} from "./support/chat.ts";
import {
  createCharacterViaApi,
  createLorebookViaApi,
  expectNoOverflow,
  linkLorebookViaApi,
  loreEntry,
  saved,
  seriousAxeViolations,
  setLorebookViaApi,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { notALorebookFile, worldInfoFile } from "./support/lorebook-files.ts";
import { expect, test, unsafe } from "./support/test.ts";

/** A library book's row: its link, named by the book's name and then its counts; its More menu. */
const bookRow = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Lorebooks", exact: true })
    .getByRole("listitem")
    .filter({ hasText: name });
const linkedBooks = (page: Page) => page.getByRole("list", { name: "Linked lorebooks" });
const linkedCharacters = (page: Page) => page.getByRole("region", { name: "Linked characters" });
const nameField = (page: Page) => page.getByRole("textbox", { name: "Name", exact: true });

async function libraryIds(page: Page) {
  const response = await page.request.get("/api/lorebooks");
  const { lorebooks } = (await response.json()) as { lorebooks: { id: string }[] };
  return lorebooks.map(({ id }) => id);
}

test("a new library book is linked to a character and read with its chat", async ({ page }) => {
  const character = uniqueName("Lamplighter");
  const characterId = await createCharacterViaApi(page.request, character);
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Lorebooks" })
    .click();
  await page.getByRole("button", { name: "New lorebook" }).first().click();
  // The new book opens with its placeholder name selected, ready to be typed over.
  await expect(nameField(page)).toBeFocused();
  await page.keyboard.type("Harbour almanac");
  await page.getByRole("button", { name: "Add the first entry" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Fog horn");
  const keywords = page.getByLabel("Keywords", { exact: true });
  await keywords.fill("bell");
  await keywords.press("Enter");
  await page.getByLabel("Text", { exact: true }).fill("The fog horn answers the bell.");
  await saved(page);

  await linkedCharacters(page).getByRole("button", { name: "Manage characters" }).click();
  const picker = page.getByRole("dialog", { name: "Characters linked to Harbour almanac" });
  await picker.getByRole("searchbox", { name: "Find a character" }).fill(character);
  await picker.getByRole("checkbox", { name: character }).click();
  await expect(picker.getByRole("checkbox", { name: character })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(linkedCharacters(page)).toContainText("Linked to 1 character.");

  // The inspector names an entry's book once more than one was read: the card has one too.
  await setLorebookViaApi(page.request, characterId, {
    entries: [loreEntry({ comment: "Card bell", keys: ["bell"], content: "The card's bell." })],
  });
  await openChat(page, "mock-fast");
  await chooseCharacter(page, character);
  const line = `The bell rings ${canary("in")}`;
  await send(page, line);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const [record] = await upstreamRecords(line);
  expect(JSON.stringify(record?.messages)).toContain("The fog horn answers the bell.");
  expect(JSON.stringify(record?.messages)).toContain("The card's bell.");
  await headerAction(page, "Prompt");
  await page.getByRole("link", { name: "Harbour almanac: edit Fog horn" }).click();
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Fog horn");
  await expect(nameField(page)).toHaveValue("Harbour almanac");
});

test("a World Info file imports with its report, and its export imports again", async ({
  page,
}) => {
  const name = uniqueName("Solm almanac");
  const refused = uniqueName("shopping");
  const importFiles = async (files: CardFile[]) => {
    const response = page.waitForResponse(
      (answer) => answer.url().endsWith("/api/lorebooks/import") && answer.status() === 201,
    );
    await page.locator('input[type="file"]').setInputFiles(files);
    return ((await (await response).json()) as { id: string }).id;
  };
  const storedEntries = async (id: string) =>
    (
      (await (await page.request.get(`/api/lorebooks/${id}`)).json()) as {
        book: { entries: object[] };
      }
    ).book.entries;
  await page.goto("/lorebooks");
  const id = await importFiles([worldInfoFile(name), notALorebookFile(refused)]);
  const report = page.getByRole("status").filter({ hasText: `Imported ${name}.` });
  await report.getByRole("button", { name: "Show details" }).click();
  await report.locator("summary").filter({ hasText: "unsupported or omitted" }).click();
  await expect(report).toContainText("automation");
  await expect(
    page.getByRole("status").filter({ hasText: `${refused}.json was not imported` }),
  ).toContainText("it isn't an Ephemera lorebook");
  await expect(bookRow(page, name)).toContainText("2 entries, all on");

  await page.getByRole("button", { name: `More for ${name}` }).click();
  const item = page.getByRole("menuitem", { name: "Export as JSON" });
  const href = (await item.getAttribute("href")) ?? "";
  const download = page.waitForEvent("download");
  await item.click();
  expect((await download).suggestedFilename()).toBe(`${name}.json`);
  // A browser download carries none of the proxy's headers here, so the file is fetched with them.
  const buffer = await (await page.request.get(href)).body();
  const copy = await importFiles([{ name: "again.json", mimeType: "application/json", buffer }]);
  expect(await storedEntries(copy)).toEqual(await storedEntries(id));
});

test("a card's book is copied to the library once, linked from a sheet and deleted from both", async ({
  page,
}) => {
  const character = uniqueName("Mira");
  const characterId = await createCharacterViaApi(page.request, character);
  await setLorebookViaApi(page.request, characterId, { entries: [loreEntry({ comment: "Lamp" })] });
  // The first copy is stored, but its answer never reaches the tab.
  let lost = false;
  await page.route("**/api/lorebooks", async (route) => {
    if (lost || route.request().method() !== "POST") return route.continue();
    lost = true;
    const data = route.request().postDataJSON();
    await page.request.post("/api/lorebooks", { headers: unsafe(), data });
    return route.abort();
  });
  await page.goto("/lorebooks");
  const before = await libraryIds(page);
  const copy = page.getByRole("button", { name: `Copy to library: ${character}'s lorebook` });
  await copy.click();
  await expect(page.getByRole("alert").filter({ hasText: "Not copied:" })).toBeVisible();
  await copy.click();
  await expect(nameField(page)).toHaveValue(`${character}'s lorebook`);
  expect(await libraryIds(page)).toHaveLength(before.length + 1);

  await page.goto(`/characters/${characterId}`);
  await page.getByRole("button", { name: "Link a lorebook" }).click();
  await page.getByRole("button", { name: `Link ${character}'s lorebook`, exact: true }).click();
  await expect(linkedBooks(page).getByRole("listitem")).toHaveCount(1);

  await page.goto("/lorebooks");
  await page.getByRole("button", { name: `More for ${character}'s lorebook` }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(`1 character loses it: ${character}.`);
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Deleted" })).toBeVisible();
  expect(await libraryIds(page)).toEqual(before);
  await page.goto(`/characters/${characterId}`);
  await expect(page.getByRole("button", { name: "Link a lorebook" })).toBeEnabled();
  await expect(linkedBooks(page)).toHaveCount(0);
});

test("the library and a book fit desktop and phone and pass axe", async ({ page }) => {
  const characterId = await createCharacterViaApi(page.request, uniqueName("Fitted keeper"));
  await setLorebookViaApi(page.request, characterId, { entries: [loreEntry({ comment: "Lamp" })] });
  const book = uniqueName("A rather long library lorebook name that must truncate gracefully");
  const id = await createLorebookViaApi(page.request, book, {
    description: "Tides, bells and the lamp room.",
    entries: [loreEntry({ comment: "Bell", keys: ["bell"] })],
  });
  await linkLorebookViaApi(page.request, id, characterId);
  const checkLayouts = async () => {
    for (const { width, height, scheme } of [
      { width: 1440, height: 900, scheme: "light" },
      { width: 390, height: 844, scheme: "dark" },
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await expectNoOverflow(page);
      expect(await seriousAxeViolations(page)).toEqual([]);
    }
  };
  await page.goto("/lorebooks");
  await expect(bookRow(page, book)).toContainText("Linked to 1 character");
  await checkLayouts();
  await page.goto(`/lorebooks/${id}`);
  await expect(linkedCharacters(page)).toContainText("Linked to 1 character.");
  await checkLayouts();
});
