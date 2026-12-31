import type { Page } from "@playwright/test";
import { uniqueName } from "./support/cards.ts";
import {
  chooseCharacter,
  headerAction,
  lastReply,
  openChat,
  send,
  upstreamRecords,
} from "./support/chat.ts";
import {
  choose,
  createCharacterViaApi,
  expectNoOverflow,
  loreEntry,
  saved,
  seriousAxeViolations,
  setLorebookViaApi,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

/** The book in the character's card, as the API returns it. */
async function cardBook(page: Page, id: string) {
  const response = await page.request.get(`/api/characters/${id}`);
  const { card } = (await response.json()) as {
    card: { lorebook?: { recursiveScanning?: boolean; entries: Record<string, unknown>[] } };
  };
  return card.lorebook;
}

const entries = (page: Page) => page.getByRole("list", { name: "Entries in prompt order" });
const edit = (page: Page, title: string) =>
  entries(page).getByRole("button", { name: `Edit ${title}` });
const entryEditor = (page: Page) => page.locator("section[aria-labelledby='entry-title']");

test("a lorebook written on the character's sheet reaches the reply, and the inspector says why", async ({
  page,
}) => {
  const name = uniqueName("Keeper");
  const id = await createCharacterViaApi(page.request, name, { description: "Keeps the light." });
  await page.goto(`/characters/${id}`);
  await page.getByRole("link", { name: "Create lorebook" }).click();
  const write = async (title: string, keyword: string, content: string) => {
    await expect(page.getByRole("textbox", { name: "Title" })).toBeFocused();
    await page.getByRole("textbox", { name: "Title" }).fill(title);
    await page.getByLabel("Keywords", { exact: true }).fill(keyword);
    await page.getByLabel("Keywords", { exact: true }).press("Enter");
    await page.getByLabel("Text", { exact: true }).fill(content);
  };
  await page.getByRole("button", { name: "Add the first entry" }).click();
  await write("Grey Lantern", "lantern", "The lamp {{char}} trims by hand.");
  await page.getByRole("button", { name: "Placement and order" }).click();
  await choose(page, "Placement", "After the character");
  await page.getByRole("button", { name: "Add entry" }).click();
  await write("Bell", "bell", "Bell lore.");
  await saved(page);
  await page.reload();
  await expect(edit(page, "Bell")).toBeVisible();
  expect((await cardBook(page, id))?.entries).toMatchObject([
    { comment: "Grey Lantern", keys: ["lantern"], settings: { placement: "after" } },
    { comment: "Bell", keys: ["bell"], content: "Bell lore." },
  ]);

  await openChat(page, "mock-fast");
  await chooseCharacter(page, name);
  const line = `The LANTERN is out ${canary("in")}`;
  await send(page, line);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const [record] = await upstreamRecords(line);
  const sent = record?.messages.map((message) => message.content) ?? [];
  const lore = sent.indexOf(`The lamp ${name} trims by hand.`);
  expect(lore).toBeGreaterThan(sent.findIndex((content) => content.includes("Keeps the light.")));
  expect(sent).not.toContain("Bell lore.");

  await headerAction(page, "Prompt");
  const report = page
    .getByRole("dialog", { name: "Prompt" })
    .getByRole("region", { name: "Lorebook" });
  await expect(report.getByRole("list", { name: "Lorebook entries sent" })).toContainText(
    "After the character, matched LANTERN",
  );
  await report.getByRole("button", { name: "Other entries: 1 not matched" }).click();
  await expect(report).toContainText("Bell");
});

test("an entry's settings are saved as set and stay after a reload", async ({ page }) => {
  const id = await createCharacterViaApi(page.request, uniqueName("Settings"));
  await setLorebookViaApi(page.request, id, {
    entries: [loreEntry({ comment: "Gull omen", keys: ["gull"], settings: { delay: 2 } })],
  });
  await page.goto(`/characters/${id}/lorebook?entry=0`);
  const row = (name: string) => page.getByRole("button", { name: new RegExp(`^${name}: `) });
  const option = (group: string, name: string) =>
    page.getByRole("group", { name: group }).getByRole("button", { name, exact: true });
  const setNumber = async (name: string, value: string) => {
    const field = entryEditor(page).getByRole("textbox", { name, exact: true });
    await field.fill(value);
    await field.press("Tab");
  };

  await page
    .getByRole("button", { name: "Add words the messages must also have, or must not have" })
    .click();
  const secondary = page.getByLabel("Secondary keywords", { exact: true });
  await secondary.fill("storm");
  await secondary.press("Enter");
  await choose(page, "Secondary keyword condition", "also have all of");
  await row("Placement and order").click();
  await choose(page, "Placement", "In the chat");
  await setNumber("Depth", "3");
  await row("Timing").click();
  await setNumber("Sticky", "2");
  await row("Chaining").click();
  await option("Can go in through", "Its keywords only").click();
  await row("Matching").click();
  await option("Whole words", "Off").click();
  await row("Event pool").click();
  const pools = page.getByLabel("Pool names", { exact: true });
  await pools.fill("Weather");
  await pools.press("Enter");
  await option("Goes in", "By chance").click();
  await setNumber("Chance in percent", "25");
  await page.locator("summary").filter({ hasText: "Book settings" }).click();
  await page.getByRole("switch", { name: "Chaining" }).click();
  await saved(page);

  await page.reload();
  await expect(option("Goes in", "By chance")).toHaveAttribute("aria-pressed", "true");
  await expect(edit(page, "Gull omen")).toContainText("By chance, 25%");
  expect(await cardBook(page, id)).toMatchObject({
    recursiveScanning: true,
    entries: [
      {
        constant: true,
        secondaryKeys: ["storm"],
        settings: {
          delay: 2,
          logic: "andAll",
          placement: "depth",
          depth: 3,
          sticky: 2,
          excludeRecursion: true,
          wholeWords: false,
          poolNames: ["Weather"],
          useProbability: true,
          probability: 25,
        },
      },
    ],
  });
});

test("the list works by keyboard, Undo restores a removed entry and the book can go", async ({
  page,
}) => {
  const id = await createCharacterViaApi(page.request, uniqueName("Rover"));
  await setLorebookViaApi(page.request, id, {
    entries: ["First", "Second", "Third"].map((comment, at) =>
      loreEntry({ comment, keys: [comment], insertionOrder: at }),
    ),
  });
  await page.goto(`/characters/${id}/lorebook`);
  await edit(page, "First").focus();
  await page.keyboard.press("ArrowDown");
  await expect(edit(page, "Second")).toBeFocused();
  await page.keyboard.press(" ");
  await expect(page.getByRole("switch", { name: "Second enabled" })).not.toBeChecked();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Second");

  await page.getByRole("button", { name: "More for Second" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(edit(page, "Second")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(edit(page, "Second")).toBeVisible();
  await saved(page);
  expect((await cardBook(page, id))?.entries).toMatchObject([
    { comment: "First", enabled: true },
    { comment: "Second", enabled: false },
    { comment: "Third", enabled: true },
  ]);

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Remove lorebook" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove lorebook" }).click();
  await expect(page.getByRole("link", { name: "Create lorebook" })).toBeVisible();
  expect(await cardBook(page, id)).toBeUndefined();
});

test("the lorebook fits desktop and phone and passes axe", async ({ page }) => {
  const id = await createCharacterViaApi(page.request, uniqueName("Fitted"));
  await setLorebookViaApi(page.request, id, {
    entries: [
      loreEntry({ comment: "A rather long entry title that must truncate gracefully" }),
      loreEntry({ comment: "Bell", keys: ["bell", "/(?<=old )chapel/"], secondaryKeys: ["dusk"] }),
    ],
  });
  await page.goto(`/characters/${id}/lorebook?entry=1`);
  const check = async () => {
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  };
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(entries(page)).toBeVisible();
  // The keyword that can never match says so.
  await expect(entryEditor(page).getByText(/uses lookaround/)).toBeVisible();
  await check();

  // On a phone the entry replaces the list, and Back returns to it.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(entries(page)).toBeHidden();
  await check();
  await page.getByRole("button", { name: "Entries", exact: true }).click();
  await expect(entries(page)).toBeVisible();
  await check();
});
