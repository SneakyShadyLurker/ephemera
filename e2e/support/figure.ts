import { expect, type Locator, type Page } from "@playwright/test";
import {
  type CastSheetResponse,
  castSheetResponseSchema,
} from "../../packages/core/src/cast/index.ts";

/*
 * Drives a card's figure as the owner does (apps/web/src/figure): the plate
 * carries its state as `data-figure`, "building", "ready" or "failed".
 */

/** The window the figure stands in, or says why it does not. */
export const plate = (page: Page) => page.locator("[data-figure]");

/** The facts one person's figure rests on. */
export const factsOf = (page: Page, name: string): Locator => page.getByRole("region", { name });

export async function openFigure(page: Page, characterId: string) {
  await page.goto(`/characters/${characterId}/figure`);
  await expect(page.getByRole("heading", { name: "Figure", exact: true })).toBeVisible();
}

/** Changes what the page reads of a card's cast, as another card would have had it read. */
export async function withCast(page: Page, change: (cast: CastSheetResponse) => void) {
  await page.route("**/api/cast/sheets/**", async (route) => {
    const response = await route.fetch();
    const cast = castSheetResponseSchema.parse(await response.json());
    change(cast);
    await route.fulfill({ response, json: cast });
  });
}
