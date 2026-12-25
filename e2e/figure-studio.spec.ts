import type { Page } from "@playwright/test";
import { uniqueName } from "./support/cards.ts";
import { SHEET_MAN, SHEET_WOMAN } from "./support/cast-fixtures.ts";
import { createCharacterViaApi, patchSettings } from "./support/entities.ts";
import { factsOf, openFigure, plate } from "./support/figure.ts";
import { expect, test, unsafe } from "./support/test.ts";

/*
 * The figure drawn for real: full Chromium, whose headless mode gives the
 * page the machine's own graphics device. The page keeps the production
 * policy, which the fixtures watch: no worker, no WebAssembly, no eval.
 */
test.use({ channel: "chromium" });

/**
 * How much of each half of the plate differs from its own top corner, the
 * backdrop, from 0 to 1, and how high up the first of it stands.
 */
async function halves(page: Page): Promise<{ covered: number; top: number }[]> {
  const picture = await plate(page).screenshot();
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const { width, height } = bitmap;
    const context = new OffscreenCanvas(width, height).getContext("2d");
    if (context === null) return [];
    context.drawImage(bitmap, 0, 0);
    // Above the bar at the foot.
    const rows = height - 70;
    const { data } = context.getImageData(0, 0, width, rows);
    const corner = 4 * (width * 40 + width - 40);
    const half = Math.floor(width / 2);
    return [0, 1].map((side) => {
      let other = 0;
      let top = rows;
      for (let y = 20; y < rows; y++) {
        let row = 0;
        for (let x = side * half + 20; x < (side + 1) * half - 20; x++) {
          const i = 4 * (y * width + x);
          const away = [0, 1, 2].map((k) => Math.abs((data[i + k] ?? 0) - (data[corner + k] ?? 0)));
          if (Math.max(...away) > 40) row++;
        }
        other += row;
        if (row > 8) top = Math.min(top, y);
      }
      return { covered: other / (half * rows), top };
    });
  }, picture.toString("base64"));
}
const covered = async (page: Page): Promise<number> =>
  (await halves(page)).reduce((sum, half) => sum + half.covered / 2, 0);

test("a group stands side by side, and one of them alone", async ({ page, request }) => {
  await patchSettings(request, { castModel: "mock-cast" });
  const id = await createCharacterViaApi(request, uniqueName("Harbour"), {
    description: "Two people who keep a harbour light.",
    tags: ["Multiple Subjects"],
  });
  const read = await request.post(`/api/cast/sheets/${id}`, {
    headers: unsafe(),
    data: { model: "mock-cast" },
  });
  expect(read.status()).toBe(200);
  await read.body();

  await openFigure(page, id);
  await expect(plate(page)).toHaveAttribute("data-figure", "ready", { timeout: 40_000 });
  await expect(
    page.getByRole("img", { name: `Figures of ${SHEET_WOMAN} and ${SHEET_MAN}` }),
  ).toBeVisible();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText(/Waist \d\d cm, hips \d\d+ cm/);
  // Each half holds one of them, and the taller man reaches higher.
  await expect
    .poll(async () => {
      const [woman, man] = await halves(page);
      if (!woman || !man) return false;
      return woman.covered > 0.05 && man.covered > 0.05 && man.top < woman.top - 10;
    })
    .toBe(true);

  await page.getByRole("button", { name: SHEET_WOMAN }).click();
  await expect(plate(page)).toHaveAttribute("data-figure", "ready");
  await page.getByRole("button", { name: "Face", exact: true }).click();
  // Her head fills far more of the window than two whole people did.
  await expect.poll(() => covered(page)).toBeGreaterThan(0.25);
  await page.getByRole("button", { name: "Turn left" }).click();
  await expect(page.getByRole("button", { name: "Face", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});
