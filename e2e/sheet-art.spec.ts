import { ART_TIMEOUT, expectBatch, portraits, recordArt } from "./support/creator.ts";
import { keptBase } from "./support/creator-fixtures.ts";
import { expectNoOverflow, patchSettings, seriousAxeViolations } from "./support/entities.ts";
import {
  asStoredPortrait,
  createArtCharacter,
  newArt,
  openStudio,
  sheetNewArt,
  sheetPortrait,
  storedPortrait,
  studio,
  useAsPortrait,
} from "./support/sheet-art.ts";
import { expect, test } from "./support/test.ts";

/* New art for a saved character (docs/PRODUCT.md, Characters). */

test.beforeEach(async ({ request }) => {
  await patchSettings(request, { model: "mock-fast" });
});

test("New art paints four, and the one picked becomes the portrait", async ({
  comfy,
  page,
  request,
}) => {
  const scope = await comfy({ distinct: true });
  const id = await createArtCharacter(request, keptBase(), { portrait: "plain" });
  const before = await storedPortrait(request, id);
  const art = await recordArt(page);
  await openStudio(page, id);
  await newArt(page).click();
  await expectBatch(page);
  const third = portraits(page).getByRole("radio").nth(2);
  await third.click();
  // Closing loses neither the candidates nor the choice.
  await page.keyboard.press("Escape");
  await expect(studio(page)).toHaveCount(0);
  await sheetNewArt(page).click();
  await expectBatch(page);
  await expect(third).toHaveAttribute("aria-checked", "true");

  await useAsPortrait(page);
  const after = await storedPortrait(request, id);
  expect(after.version).not.toBe(before.version);
  await expect(sheetPortrait(page)).toHaveAttribute("src", new RegExp(`v=${after.version}$`));
  // Byte for byte what the server makes of that candidate.
  const picked = art.images()[2] ?? Buffer.alloc(0);
  expect(after.png.equals(await asStoredPortrait(picked))).toBe(true);
  await sheetNewArt(page).click();
  await expect(studio(page)).toBeVisible();
  await expect(portraits(page)).toHaveCount(0);
  await scope.expectClean();
});

test("a failed run can be tried again, and closing the studio ends one", async ({
  comfy,
  page,
  request,
}) => {
  const scope = await comfy({ fail: true });
  const id = await createArtCharacter(request, keptBase());
  await openStudio(page, id);
  await newArt(page).click();
  await expect(studio(page).getByText("Portraits unavailable.")).toBeVisible({
    timeout: ART_TIMEOUT,
  });
  await scope.expectClean();
  await scope.configure({ stall: true });
  await newArt(page).click();
  await expect.poll(async () => (await scope.state()).running, { timeout: ART_TIMEOUT }).toBe(true);
  await page.keyboard.press("Escape");
  await expect(studio(page)).toHaveCount(0);
  await scope.expectClean();
  expect((await scope.state()).interrupted).toBe(1);
});

test("the studio fits desktop and phone layouts and passes axe", async ({
  comfy,
  page,
  request,
}) => {
  await comfy();
  const id = await createArtCharacter(request, keptBase(), { portrait: "plain" });
  for (const { width, height, colorScheme } of [
    { width: 1440, height: 900, colorScheme: "dark" },
    { width: 390, height: 600, colorScheme: "light" },
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    await openStudio(page, id);
    await newArt(page).click();
    await expectBatch(page);
    for (const action of ["Use as portrait", "New art"])
      await expect(studio(page).getByRole("button", { name: action })).toBeInViewport({ ratio: 1 });
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  }
});
