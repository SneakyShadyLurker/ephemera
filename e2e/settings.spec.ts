import type { Page } from "@playwright/test";
import { uniqueName } from "./support/cards.ts";
import { chooseCharacter, lastReply, send, turns, upstreamRecords } from "./support/chat.ts";
import {
  choose,
  createCharacterViaApi,
  createPersonaViaApi,
  expectNoOverflow,
  openSession,
  patchSettings,
  readSettings,
  seriousAxeViolations,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { openSettings, settingsTab } from "./support/settings.ts";
import { expect, test } from "./support/test.ts";
import { codeArrived } from "./support/waits.ts";

const canvas = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);

test("the model and persona chosen in Settings are used, and come back after a reload with an empty chat", async ({
  page,
  request,
}) => {
  const [character, persona] = [uniqueName("Restored"), uniqueName("Default")];
  await createCharacterViaApi(request, character);
  await createPersonaViaApi(request, persona);
  await openSettings(page, "chat");
  await choose(page, "Default persona", persona);
  const model = page.getByRole("combobox", { name: "Reply model", exact: true });
  await model.click();
  const find = page.getByRole("combobox", { name: "Find a model", exact: true });
  await find.fill("FAST");
  await expect(page.getByRole("option", { name: "mock-fast", exact: true })).toHaveAttribute(
    "data-highlighted",
    "",
  );
  await find.press("Enter");
  await expect(model).toHaveText("mock-fast");

  await page.getByRole("link", { name: "Chat", exact: true }).first().click();
  await chooseCharacter(page, character);
  const line = canary("in");
  await send(page, line);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  expect(await upstreamRecords(line)).toMatchObject([{ model: "mock-fast" }]);

  page.on("dialog", (dialog) => dialog.accept());
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(character);
  await expect(turns(page)).toHaveCount(0);
  await openSession(page);
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toHaveText("mock-fast");
  await expect(
    page
      .locator("[data-session-dock], [data-session-sheet]")
      .getByRole("combobox", { name: "Persona" }),
  ).toContainText(persona);
});

test("a change that could not be saved stays listed until it is", async ({ page, request }) => {
  await page.clock.install();
  await openSettings(page, "chat");
  let blocked = true;
  await page.route("**/api/settings", (route) =>
    blocked && route.request().method() === "PATCH" ? route.abort() : route.fallback(),
  );
  await choose(page, "Reply model", "mock-long");
  const alert = page.getByRole("alert").filter({ hasText: "Not saved" });
  // Retried first, then reported.
  await expect(alert).toBeVisible({ timeout: 20_000 });
  // Another screen, for longer than the query cache keeps what nobody looks at.
  await page.getByRole("link", { name: "Characters", exact: true }).first().click();
  await page.clock.fastForward(301_000);
  await page.getByRole("link", { name: "Settings", exact: true }).first().click();
  await expect(settingsTab(page, "Appearance")).toHaveAttribute("aria-selected", "true");
  await expect(alert).toBeVisible();
  blocked = false;
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(alert).toHaveCount(0);
  await expect.poll(async () => (await readSettings(request)).model).toBe("mock-long");
});

test("a setting changed right before leaving the page is still saved", async ({
  page,
  context,
  request,
}) => {
  await openSettings(page);
  const held = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  await context.route("**/api/settings", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    held.resolve();
    await released.promise;
    await route.continue().catch(() => undefined);
  });
  try {
    await page
      .getByRole("radiogroup", { name: "Palette", exact: true })
      .getByRole("radio", { name: "Nord" })
      .click();
    await held.promise;
    await page.reload();
    released.resolve();
    await expect.poll(async () => (await readSettings(request)).palette).toBe("nord");
  } finally {
    released.resolve();
    await context.unrouteAll({ behavior: "ignoreErrors" });
  }
});

test("a custom palette paints the app as it is made and after a reload, until it is deleted", async ({
  page,
}) => {
  const [NORD_DAY, NORD_NIGHT] = ["rgb(229, 233, 240)", "rgb(46, 52, 64)"];
  const BROWN = "rgb(58, 47, 40)";
  const own = page.getByRole("radiogroup", { name: "Your palettes" });
  await page.emulateMedia({ colorScheme: "light" });
  await openSettings(page);
  await codeArrived(page);
  await page.getByRole("button", { name: /^Your palettes/ }).click();
  await page.getByRole("button", { name: "New palette" }).click();
  await page.getByRole("menuitem", { name: "Nord" }).click();
  const editor = page.getByRole("region", { name: "New palette" });
  await expect.poll(() => canvas(page)).toBe(NORD_DAY);
  await editor.getByRole("textbox", { name: "Name", exact: true }).fill("Harbour");
  await editor
    .getByRole("group", { name: "Editing scheme" })
    .getByRole("button", { name: "Night" })
    .click();
  await expect.poll(() => canvas(page)).toBe(NORD_NIGHT);
  await editor.getByRole("textbox", { name: "Background, hex", exact: true }).fill("#3a2f28");
  await expect.poll(() => canvas(page)).toBe(BROWN);
  await editor.getByRole("button", { name: "Save palette" }).click();
  await expect(editor).toBeHidden();
  await expect(own.getByRole("radio", { name: "Harbour" })).toBeChecked();

  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  // The page's own stylesheet paints it, before any script does.
  expect(await canvas(page)).toBe(BROWN);

  await codeArrived(page);
  await expect(own.getByRole("radio", { name: "Harbour" })).toBeChecked();
  await page.getByRole("button", { name: "Edit Harbour" }).click();
  await page
    .getByRole("region", { name: "Edit Harbour" })
    .getByRole("button", { name: "Delete" })
    .click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(own.getByRole("radio", { name: "Harbour" })).toHaveCount(0);
  await expect.poll(() => canvas(page)).toBe(NORD_NIGHT);
});

test("a model without a known context window can't be sent to until one is set", async ({
  page,
  request,
}) => {
  await patchSettings(request, { model: "mock-nowindow" });
  await page.goto("/");
  const notice = page.getByRole("status").filter({ hasText: "Context window unknown" });
  await page.getByLabel("Message", { exact: true }).fill("Hello.");
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  await notice.getByRole("link", { name: "Set a context window" }).click();
  const field = page.getByRole("textbox", { name: "Context window for mock-nowindow" });
  await expect(field).toBeFocused();
  await field.fill("16384");
  await field.press("Tab");
  // Steps as quick as a held key each count, from the one before.
  await field.focus();
  for (let step = 0; step < 3; step++) await page.keyboard.press("ArrowUp");
  await expect(field).toHaveValue("19,456");
  await expect
    .poll(async () => (await readSettings(request)).contextWindows)
    .toEqual({ "mock-nowindow": 19_456 });

  await page.getByRole("link", { name: "Chat", exact: true }).first().click();
  await expect(notice).toHaveCount(0);
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
});

test("Settings fits a desktop and a phone and has no serious accessibility issue", async ({
  page,
}) => {
  const passes = async () => {
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await openSettings(page, "chat");
  await expect(settingsTab(page, "Chat")).toHaveAttribute("aria-selected", "true");
  await passes();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await openSettings(page);
  const row = page
    .getByRole("navigation", { name: "Settings categories" })
    .getByRole("link", { name: /^Memory & cast / });
  await passes();
  await row.click();
  await expect(page.getByRole("heading", { level: 1, name: "Memory & cast" })).toBeVisible();
  await passes();
  await page.getByRole("button", { name: "Back to settings" }).click();
  await expect(row).toBeVisible();
});
