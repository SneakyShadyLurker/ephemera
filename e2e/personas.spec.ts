import type { Page } from "@playwright/test";
import { imageFile, uniqueName } from "./support/cards.ts";
import { chooseCharacter, messages, openChat, send } from "./support/chat.ts";
import {
  choose,
  closeSession,
  createCharacterViaApi,
  createPersonaViaApi,
  expectNoOverflow,
  FORM_FACTORS,
  openSession,
  saved,
  seriousAxeViolations,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

const card = (page: Page, name: string) =>
  page.getByRole("list", { name: "Personas" }).getByRole("link", { name });

test("a persona is created, given a portrait, duplicated and deleted", async ({ page }) => {
  const name = uniqueName("Aria");
  await page.goto("/personas");
  await page.locator("header").getByRole("button", { name: "New persona" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.getByLabel("Description").fill("A cartographer's apprentice.");
  await expect(page).toHaveURL(/\/personas\/[0-9a-f-]{36}$/);
  await page.locator('input[type="file"]').setInputFiles(await imageFile("me.png"));
  const portrait = page.locator('img[src*="/api/personas/"]');
  await expect(portrait).toBeVisible();
  await saved(page);
  await page.reload();
  await expect(page.getByLabel("Description")).toHaveValue("A cartographer's apprentice.");

  const more = async (action: string) => {
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: action }).click();
  };
  await more("Duplicate");
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue(`${name} (copy)`);
  await expect(portrait).toBeVisible();
  await more("Delete");
  await page
    .getByRole("alertdialog", { name: `Delete ${name} (copy)?` })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(card(page, name)).toHaveCount(1);
  await expect(card(page, `${name} (copy)`)).toHaveCount(0);
});

test("a new chat starts as the character's persona, else the default; turns keep theirs", async ({
  page,
}) => {
  const [captain, aria] = [uniqueName("Captain"), uniqueName("Aria")];
  const [mara, wren] = [uniqueName("Mara"), uniqueName("Wren")];
  const captainId = await createPersonaViaApi(page.request, captain);
  await createPersonaViaApi(page.request, aria);
  await createCharacterViaApi(page.request, mara);
  await createCharacterViaApi(page.request, wren);

  await page.goto("/personas");
  const tile = card(page, aria).locator("..");
  await tile.getByRole("button", { name: "Make default", exact: true }).click();
  await expect(tile.getByText("Default", { exact: true })).toBeVisible();
  await page.goto(`/personas/${captainId}`);
  await page.getByRole("button", { name: "Add character" }).click();
  await page.getByRole("checkbox", { name: mara }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("list", { name: "Characters" })).toContainText(mara);

  await openChat(page, "mock-fast");
  const persona = page
    .locator("[data-session-dock], [data-session-sheet]")
    .getByRole("combobox", { name: "Persona" });
  await chooseCharacter(page, mara);
  await openSession(page);
  await expect(persona).toContainText(captain);
  await closeSession(page);
  await chooseCharacter(page, wren);
  await openSession(page);
  await expect(persona).toContainText(aria);
  await closeSession(page);
  await send(page, canary("in"));
  await expect(messages(page)).toHaveCount(2);

  // Another persona speaks from the next turn on, and may be kept for this character.
  await openSession(page);
  await choose(page, "Persona", captain);
  await page.getByRole("checkbox", { name: `Always use with ${wren}` }).click();
  await closeSession(page);
  await expect(messages(page).first()).toContainText(aria);
  await page.goto("/personas");
  await expect(card(page, captain).locator("..")).toContainText(wren);
});

test("the persona screens fit every form factor and pass axe", async ({ page }) => {
  const id = await createPersonaViaApi(page.request, uniqueName("Aria"), "Who I am.");
  for (const [path, landmark] of [
    ["/personas", page.getByRole("list", { name: "Personas" })],
    [`/personas/${id}`, page.getByRole("switch", { name: "Default persona" })],
  ] as const) {
    await page.goto(path);
    await expect(landmark).toBeVisible();
    for (const { width, height, scheme } of FORM_FACTORS) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await expectNoOverflow(page);
      expect(await seriousAxeViolations(page), path).toEqual([]);
    }
  }
});
