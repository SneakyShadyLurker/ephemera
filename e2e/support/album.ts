import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { type Album, albumSchema } from "../../packages/core/src/album/album.ts";
import { keptBase, mark } from "./creator-fixtures.ts";
import { createCharacterViaApi } from "./entities.ts";
import { expect, unsafe } from "./test.ts";

/*
 * A character's album as the owner meets it (e2e/album.spec.ts,
 * e2e/scene-retention.spec.ts).
 */

/** The album as the server keeps it. */
export async function storedAlbum(request: APIRequestContext, characterId: string): Promise<Album> {
  const response = await request.get(`/api/album/characters/${characterId}`);
  expect(response.status()).toBe(200);
  return albumSchema.parse(await response.json());
}

/** Paints a picture of the character by the scene route, as a chat asks for it; its id in the album. */
export async function paintInto(request: APIRequestContext, characterId: string): Promise<string> {
  const picture = crypto.randomUUID();
  const response = await request.post("/api/scene", {
    headers: unsafe(),
    data: {
      model: "mock-fast",
      characterId,
      picture,
      kind: "subject",
      source: `By the lamp ${mark(keptBase(), "steer")}`,
    },
  });
  expect(response.status()).toBe(200);
  await response.body();
  return picture;
}

/** A character whose album holds `count` pictures; the test has a mock ComfyUI (`comfy`). */
export async function albumWith(request: APIRequestContext, name: string, count: number) {
  const characterId = await createCharacterViaApi(request, name);
  await Promise.all(Array.from({ length: count }, () => paintInto(request, characterId)));
  expect((await storedAlbum(request, characterId)).pictures).toHaveLength(count);
  return characterId;
}

export async function openAlbum(page: Page, characterId: string) {
  await page.goto(`/characters/${characterId}/album`);
  await expect(page.getByRole("heading", { name: "Album", level: 1 })).toBeVisible();
}

/** The prints on the album's pages. */
export const prints = (page: Page) => page.locator("button[data-picture]");

/** The viewer over the album, whatever picture it shows. */
export const viewer = (page: Page) => page.locator("[data-portrait-viewer]");

/** Whether an image has arrived whole, at its own size. */
export const drawnWidth = (image: Locator) =>
  image.evaluate((node: HTMLImageElement) => (node.complete ? node.naturalWidth : 0));
