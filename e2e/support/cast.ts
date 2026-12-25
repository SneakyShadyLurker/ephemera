import { expect, type Locator, type Page } from "@playwright/test";
import type { CastAnchorField, CastStateField } from "../../packages/core/src/cast/index.ts";
import { choose } from "./entities.ts";
import { settingsTab } from "./settings.ts";

/*
 * Drive the cast panel as the owner does, through its test hooks
 * (apps/web/src/chat/Cast.tsx): `data-cast` on the panel,
 * `data-cast-status` on its status line, `data-cast-updating` on
 * "Updating…" and `data-cast-drift` on the light along its hairline while
 * the cast updates, `data-cast-entry` (with
 * `data-present`) on each roster entry, `data-cast-field="<field>"` on a
 * record's field (its field while it is corrected), `data-cast-edit` on
 * the value pressed to correct it and `data-cast-corrected` on a corrected one. The panel
 * lists women only; a man the register holds has no entry.
 */

/** A field of a record: an anchor or state text field. */
export type CastField = CastAnchorField | CastStateField;

/** The cast panel on screen: the float's roster, or the phone band's. */
export const castPanel = (page: Page) => page.locator("[data-cast]").filter({ visible: true });

/** The panel's status line ("Reading the card", "Cast couldn't update.", ...). */
export const castStatus = (page: Page) => castPanel(page).locator("[data-cast-status]");

/** "Updating…" beside the panel's "Cast" while the cast updates. */
export const castUpdating = (page: Page) => castPanel(page).locator("[data-cast-updating]");

/** The roster entry of the NPC named `name`, present or away. */
export const castEntry = (page: Page, name: string) =>
  castPanel(page).locator("[data-cast-entry]").filter({ hasText: name });

/** The open record surface (popover or drawer) whose heading names `name`. */
export const castRecord = (page: Page, name: string) =>
  page.getByRole("dialog").filter({ has: page.getByRole("heading", { name }) });

/** Opens the record of the entry named `name` from the roster; returns its surface. */
export async function openRecord(page: Page, name: string): Promise<Locator> {
  await castEntry(page, name).click();
  const record = castRecord(page, name);
  await expect(record).toBeVisible();
  return record;
}

/** On touch a record reads as text until its "Correct details" is pressed; nothing to press under a pointer. */
export async function correctDetails(record: Locator) {
  const control = record.getByRole("button", { name: "Correct details", exact: true });
  if ((await control.count()) > 0) await control.click();
}

/**
 * The value of `field` in an open record, as the owner presses it to correct
 * it: where it stands, or under "More details" while it is not recorded.
 */
export async function recordValue(record: Locator, field: CastField): Promise<Locator> {
  await correctDetails(record);
  const value = record.locator(`[data-cast-edit="${field}"]`);
  if (!(await value.isVisible())) {
    await value.locator("xpath=ancestor::details[1]").locator("summary").click();
  }
  return value;
}

/**
 * Opens the record of `name` and corrects each of `fields` where it stands:
 * presses the value, writes the new one and saves it with Enter; returns the
 * record.
 */
export async function editRecord(
  page: Page,
  name: string,
  fields: Partial<Record<CastField, string>>,
): Promise<Locator> {
  const record = await openRecord(page, name);
  for (const [field, value] of Object.entries(fields) as [CastField, string][]) {
    await (await recordValue(record, field)).click();
    const box = record.locator(`textarea[data-cast-field="${field}"]`);
    await expect(box).toBeFocused();
    await box.fill(value);
    await box.press("Enter");
    await expect(box).toHaveCount(0);
  }
  return record;
}

/**
 * Chooses the cast model in Settings (`label`: a model, or "Memory's model")
 * and comes back, through the main navigation, so the open chat stays in the tab.
 */
export async function chooseCastModel(page: Page, label: string) {
  await chooseCastSetting(page, "Cast model", label);
}

export async function chooseCastFrequency(
  page: Page,
  label: "Every reply" | "Every two replies" | "Off",
) {
  await chooseCastSetting(page, "Cast updates", label);
}

async function chooseCastSetting(page: Page, setting: string, label: string) {
  const main = page.getByRole("navigation", { name: "Main" });
  await main.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await settingsTab(page, "Memory & cast").click();
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/settings" &&
      response.request().method() === "PATCH" &&
      response.ok(),
  );
  await choose(page, setting, label);
  await saved;
  await main.getByRole("link", { name: "Chat", exact: true }).click();
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
}
