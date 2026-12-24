import { expect, type Page } from "@playwright/test";
import { cardChunk, plainPng, pngWithText } from "../../apps/server/test/image-fixtures.ts";

/** Uploadable file payload for Playwright `setInputFiles` / `setFiles`, built in memory. */
export interface UploadFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

export type CardFile = UploadFile;

export function jsonUpload(name: string, payload: unknown, pretty = false): UploadFile {
  return {
    name,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(payload, null, pretty ? 2 : undefined)),
  };
}

export const uniqueName = (base: string) => `${base} ${crypto.randomUUID().slice(0, 6)}`;

export function v3(data: Record<string, unknown>) {
  return { spec: "chara_card_v3", spec_version: "3.0", data };
}

export async function pngCard(
  file: string,
  card: unknown,
  width = 60,
  height = 90,
): Promise<CardFile> {
  // A real image with the card in its ccv3 chunk, as SillyTavern writes it.
  const base = pngWithText({ ccv3: cardChunk(card) }, width, height);
  return { name: file, mimeType: "image/png", buffer: Buffer.from(base) };
}

export function jsonCard(file: string, card: unknown): CardFile {
  return jsonUpload(file, card);
}

export async function imageFile(file: string): Promise<CardFile> {
  return { name: file, mimeType: "image/png", buffer: await plainPng(60, 90) };
}

/** Imports through the gallery's file picker, as the owner would. */
export async function importCards(page: Page, files: CardFile[]) {
  if (!page.url().endsWith("/characters")) await page.goto("/characters");
  await page.locator('input[type="file"]').setInputFiles(files);
  await expect(page.getByRole("button", { name: "Dismiss" })).toBeVisible();
}

/** A character's card in the gallery: its portrait, name and caption, and its Edit. */
export const tile = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Characters" })
    .getByRole("listitem")
    .filter({
      has: page
        .getByRole("button", { name: `Chat with ${name}`, exact: false })
        .or(page.getByRole("button", { name: `Continue with ${name}`, exact: false })),
    });

/** A card's Edit, which opens the character's sheet; the rest of the card starts a chat. */
export const editTile = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Characters" })
    .getByRole("link", { name: `Edit ${name}`, exact: false });

/**
 * Opens the character's sheet from the gallery's search. `navigate` reaches
 * the gallery through the main navigation, which keeps the open chat in the
 * tab; otherwise the gallery is loaded anew.
 */
export async function openSheet(page: Page, name: string, { navigate = false } = {}) {
  if (navigate) {
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Characters", exact: true })
      .click();
  } else {
    await page.goto("/characters");
  }
  await page.getByRole("searchbox", { name: "Search characters" }).fill(name);
  await editTile(page, name).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
}
