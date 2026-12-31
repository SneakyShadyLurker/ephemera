import type { Locator, Page } from "@playwright/test";
import { pngText, svg } from "../apps/server/test/image-fixtures.ts";
import {
  editTile,
  imageFile,
  importCards,
  jsonCard,
  openSheet,
  pngCard,
  tile,
  uniqueName,
  v3,
} from "./support/cards.ts";
import { chatButton, lastReply, messages, openChat, send } from "./support/chat.ts";
import {
  createCharacterViaApi,
  expectNoOverflow,
  FORM_FACTORS,
  saved,
  seriousAxeViolations,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

const card = (name: string, extra: Record<string, unknown> = {}) =>
  v3({
    name,
    description: `${name} keeps the lantern lit.`,
    first_mes: `${name} waits.`,
    ...extra,
  });

const nameField = (page: Page) => page.getByRole("textbox", { name: "Name", exact: true });

/** The stored card of the sheet that is open. */
async function storedCard(page: Page) {
  const id = page.url().split("/").at(-1);
  return (await (await page.request.get(`/api/characters/${id}`)).json()).card;
}

async function moreAction(page: Page, action: string) {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: action }).click();
}

/** Puts focus and the caret at the end of a field's text (Chromium on macOS has no key that does). */
const focusEnd = (field: Locator) =>
  field.evaluate((node: HTMLTextAreaElement) => {
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  });

test("a new character saves its fields, portrait and reordered greetings", async ({ page }) => {
  const name = uniqueName("Tobias");
  await page.goto("/characters");
  await page.locator("header").getByRole("button", { name: "New character" }).click();
  await nameField(page).fill(name);
  await expect(page).toHaveURL(/\/characters\/[0-9a-f-]{36}$/);
  await page.getByText("Card details", { exact: true }).click();
  for (const [label, value] of [
    ["Nickname", "Toby"],
    ["Description", "An archivist."],
    ["First message", "*He closes the book.*"],
    ["Creator notes", "For testing."],
  ] as const)
    await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole("textbox", { name: "Tags" }).fill("mystery");
  await page.getByRole("textbox", { name: "Tags" }).press("Enter");

  for (const text of ["One", "Two", "Three"]) {
    await page.getByRole("button", { name: "Add alternate" }).click();
    await page.getByRole("textbox", { name: /^Alternate \d+$/ }).fill(text);
  }
  await page.getByRole("button", { name: "Move Alternate 3 earlier" }).click();
  // Now One, Three, Two. Remove "Three" and undo, then open the chat with "Two".
  await page.getByRole("button", { name: "More for Alternate 2" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: /^Alternate 3: Two/ }).click();
  await page.getByRole("button", { name: "More for Alternate 3" }).click();
  await page.getByRole("menuitem", { name: "Use as first message" }).click();

  const picker = page.locator('#s-identity input[type="file"]');
  await picker.setInputFiles({ name: "p.png", mimeType: "image/png", buffer: Buffer.from(svg) });
  await expect(page.getByRole("alert").filter({ hasText: "PNG, JPEG or WebP" })).toBeVisible();
  await picker.setInputFiles(await imageFile("p.png"));
  await expect(page.locator("#s-identity img")).toBeVisible();

  await expect
    .poll(() => storedCard(page), { timeout: 10_000 })
    .toMatchObject({
      name,
      nickname: "Toby",
      description: "An archivist.",
      firstMessage: "Two",
      alternateGreetings: ["One", "Three", "*He closes the book.*"],
      creatorNotes: "For testing.",
      tags: ["mystery"],
    });
  await page.reload();
  await expect(nameField(page)).toHaveValue(name);
  await expect(page.getByLabel("First message", { exact: true })).toHaveValue("Two");
  await expect(page.locator("#s-identity img")).toBeVisible();
});

test("imported cards show their portraits, what changed and which files were refused", async ({
  page,
}) => {
  const [wren, odile] = [uniqueName("Wren"), uniqueName("Odile")];
  await importCards(page, [
    await pngCard("wren.png", card(wren)),
    jsonCard("odile.json", card(odile, { personality: "Curious." })),
    jsonCard("notes.json", { hello: "world" }),
  ]);
  const report = page.getByRole("status").filter({ hasText: "Imported 2 cards." });
  await expect(report).toContainText("notes.json was not imported: it is not a character card.");
  await report.getByRole("button", { name: "Show details" }).click();
  await expect(report).toContainText("were folded into the description");

  const art = tile(page, wren).locator("img");
  await expect(art).toHaveJSProperty("complete", true);
  expect(await art.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(tile(page, odile).locator("img")).toHaveCount(0);
  await editTile(page, odile).click();
  await expect(page.getByLabel("Description", { exact: true })).toHaveValue(
    `${odile} keeps the lantern lit.\n\n<personality>\nCurious.\n</personality>`,
  );
});

test("search, tags and order narrow the gallery until cleared", async ({ page, request }) => {
  await createCharacterViaApi(request, "Alpha", { tags: ["harbour"] });
  await createCharacterViaApi(request, "Beta", { tags: ["harbour"], creator: "Findable" });
  await createCharacterViaApi(request, "Gamma", { tags: ["other"] });
  await page.goto("/characters");
  const names = page.getByRole("list", { name: "Characters" }).getByRole("link");
  await expect(names).toHaveCount(3);
  const search = page.getByRole("searchbox", { name: "Search characters" });
  await search.fill("findable");
  await expect(names).toHaveCount(1);
  await expect(names).toHaveAccessibleName("Edit Beta");
  await search.fill("");

  await page.getByRole("button", { name: "Tags" }).click();
  await page.getByRole("checkbox", { name: /harbour/ }).check();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Order:/ }).click();
  await page.getByRole("menuitemradio", { name: "Name" }).click();
  await expect(names).toHaveCount(2);
  await expect(names.first()).toHaveAccessibleName("Edit Alpha");

  await search.fill("no character is called this");
  await expect(page.getByText("No characters match.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).first().click();
  await expect(names).toHaveCount(3);
});

test("a gallery card starts the chat ready to type; switching asks before a draft or chat is lost", async ({
  page,
  request,
}) => {
  const [mara, wren] = [uniqueName("Mara"), uniqueName("Wren")];
  for (const name of [mara, wren])
    await createCharacterViaApi(request, name, { firstMessage: `${name} waits.` });
  await openChat(page, "mock-fast");
  const gallery = page.getByRole("link", { name: "Characters", exact: true });
  await gallery.click();
  await chatButton(page, mara).focus();
  await page.keyboard.press("Enter");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toBeFocused();
  await expect(lastReply(page)).toContainText(`${mara} waits.`);
  await page.keyboard.type("Keep this draft.");
  await expect(message).toHaveValue("Keep this draft.");

  await gallery.click();
  await chatButton(page, wren).click();
  const ask = page.getByRole("alertdialog", { name: /^Start a new chat/ });
  await ask.getByRole("button", { name: "Keep chatting", exact: true }).click();
  await page.goBack();
  await expect(message).toHaveValue("Keep this draft.");
  await send(page, canary("in"));
  await expect(messages(page)).toHaveCount(3);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");

  await gallery.click();
  await chatButton(page, wren).click();
  await ask.getByRole("button", { name: /^Start new/ }).click();
  await expect(messages(page)).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(wren);
});

test("a character exports, duplicates and is deleted while a chat draft stays", async ({
  page,
}) => {
  const name = uniqueName("Ines");
  await importCards(page, [await pngCard("ines.png", card(name))]);
  await page.goto("/");
  await page.getByLabel("Message", { exact: true }).fill(canary("draft"));
  // An export that navigated would ask to leave the draft behind.
  let asked = 0;
  page.on("dialog", (dialog) => {
    asked++;
    void dialog.dismiss();
  });
  await openSheet(page, name, { navigate: true });
  for (const format of ["PNG", "JSON"] as const) {
    await page.getByRole("button", { name: "More actions" }).click();
    const item = page.getByRole("menuitem", { name: `Export as ${format}` });
    const href = (await item.getAttribute("href")) ?? "";
    const download = page.waitForEvent("download");
    await item.click();
    expect((await download).suggestedFilename()).toBe(`${name}.${format.toLowerCase()}`);
    // A browser download carries none of the test's sign-in headers, so its link is read with them.
    const bytes = await (await page.request.get(href)).body();
    const text =
      format === "PNG"
        ? Buffer.from(pngText(bytes).ephemera ?? "", "base64").toString()
        : bytes.toString();
    expect(JSON.parse(text)).toMatchObject({ format: "ephemera.character", data: { name } });
  }
  expect(asked).toBe(0);

  await moreAction(page, "Duplicate");
  await expect(nameField(page)).toHaveValue(`${name} (copy)`);
  await expect(page.locator("#s-identity img")).toBeVisible();
  await page.goBack();
  await expect(nameField(page)).toHaveValue(name);
  await page.goForward();
  await expect(nameField(page)).toHaveValue(`${name} (copy)`);
  await moreAction(page, "Delete");
  await page
    .getByRole("alertdialog", { name: `Delete ${name} (copy)?` })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(editTile(page, name)).toHaveCount(1);
  await page.getByRole("link", { name: "Chat", exact: true }).click();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue(/draft/);
});

test("a save that fails says so, asks before leaving, and goes through once it can", async ({
  page,
  request,
}) => {
  const id = await createCharacterViaApi(request, uniqueName("Mara"));
  await page.goto(`/characters/${id}`);
  await page.route("**/api/characters/*", (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.continue(),
  );
  await page.getByLabel("Creator notes", { exact: true }).fill("Sceptical.");
  await expect(page.getByText("Not saved: can't reach Ephemera. Retrying").first()).toBeVisible();
  await page.getByRole("link", { name: "Characters" }).first().click();
  await page
    .getByRole("alertdialog", { name: "Leave without saving?" })
    .getByRole("button", { name: "Stay" })
    .click();
  await page.unroute("**/api/characters/*");
  await saved(page);
  expect(await storedCard(page)).toMatchObject({ creatorNotes: "Sceptical." });
});

test("a tagged description edits as sections and loses nothing when the tags break", async ({
  page,
  request,
}) => {
  const description = [
    "<mara>",
    "<backgroundstory>\nMara keeps the lamp.\r\nShe has no deputy.\n</backgroundstory>",
    "<vocabulary>Short sentences.</vocabulary>",
    "</mara>\r\n",
    "<bo><appearance>Broad.</appearance></bo>",
  ].join("\n");
  const id = await createCharacterViaApi(request, uniqueName("Two"), { description });
  await page.goto(`/characters/${id}`);
  const stored = async () => (await storedCard(page)).description;
  const background = page.getByRole("textbox", { name: "Mara Background", exact: true });
  await expect(background).toHaveValue("Mara keeps the lamp.\nShe has no deputy.");
  await focusEnd(background);
  await page.keyboard.type(" Yet.");
  const edited = description.replace("deputy.", "deputy. Yet.");
  await expect.poll(stored).toBe(edited);

  // A tag of the structure typed as prose hands the whole text to the raw field, caret and all.
  const appearance = page.getByRole("textbox", { name: "Bo Appearance", exact: true });
  await focusEnd(appearance);
  await page.keyboard.type(" </appearance>");
  const raw = page.getByRole("textbox", { name: "Description", exact: true });
  await expect(raw).toBeFocused();
  await expect(page.getByText("Nothing was lost.")).toBeVisible();
  await page.keyboard.type("!");
  // The whole text in one field takes the browser's plain line breaks.
  const plain = edited.replaceAll("\r\n", "\n");
  await expect.poll(stored).toBe(plain.replace("Broad.", "Broad. </appearance>!"));
  for (let at = 0; at < " </appearance>!".length; at++) await page.keyboard.press("Backspace");
  await page.getByRole("radio", { name: "Sections" }).click();
  await expect(appearance).toHaveValue("Broad.");
  await expect.poll(stored).toBe(plain);
});

test("the gallery and a sheet fit every form factor and pass axe", async ({ page }) => {
  const name = uniqueName("Layout");
  await importCards(page, [
    await pngCard("l.png", card(name, { creator_notes: "Waits by the wall. ".repeat(12) })),
  ]);
  for (const open of [() => page.goto("/characters"), () => openSheet(page, name)]) {
    await open();
    for (const { width, height, scheme } of FORM_FACTORS) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await expectNoOverflow(page);
      expect(await seriousAxeViolations(page)).toEqual([]);
    }
  }
});
