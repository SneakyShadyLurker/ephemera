import type { APIRequestContext } from "@playwright/test";
import { plainPng } from "../apps/server/test/image-fixtures.ts";
import { uniqueName } from "./support/cards.ts";
import { FIGURE_CARD, SHEET_MAN, SHEET_WOMAN } from "./support/cast-fixtures.ts";
import { chatMenuButton, openChat, upstreamRecords } from "./support/chat.ts";
import {
  createCharacterViaApi,
  patchSettings,
  readSettings,
  setPortraitViaApi,
} from "./support/entities.ts";
import { editorOf, factsOf, openFigure, plate, withCast } from "./support/figure.ts";
import { expectSoundOnDevices } from "./support/layout.ts";
import { openSettings } from "./support/settings.ts";
import { expect, test, unsafe } from "./support/test.ts";

/*
 * A card's figure around its picture (docs/FIGURE.md): who has one, what it
 * rests on, and how it is edited. This browser has no graphics device;
 * e2e/figure-studio.spec.ts draws on a real one.
 */

/** A card of `kind`, read into the mock's cast of a woman and a man unless `read` is false. */
async function cardOf(request: APIRequestContext, kind: string, read = true) {
  await patchSettings(request, { castModel: "mock-cast" });
  const name = uniqueName("Harbour");
  const id = await createCharacterViaApi(request, name, {
    description: FIGURE_CARD,
    tags: [kind],
  });
  if (read) {
    const response = await request.post(`/api/cast/sheets/${id}`, {
      headers: unsafe(),
      data: { model: "mock-cast" },
    });
    expect(response.status()).toBe(200);
    await response.body();
  }
  return { id, name };
}

test("a group card leads to its people's figures, which fit and read well at every size", async ({
  page,
  request,
}) => {
  const { id } = await cardOf(request, "Multiple Subjects");
  await page.goto(`/characters/${id}`);
  await page.locator("#s-figure").getByRole("link", { name: "Open figures" }).click();

  await expect(plate(page)).toContainText("gives no WebGPU");
  const woman = factsOf(page, SHEET_WOMAN);
  await expect(woman.locator("div").filter({ hasText: "168 cm" })).not.toContainText("estimated");
  // The card gives no cup size, so the figure says that its own is a guess.
  await expect(woman.locator("div").filter({ hasText: "EU " })).toContainText("estimated");
  await expect(factsOf(page, SHEET_MAN)).toContainText("185 cm");
  await expectSoundOnDevices(page);
  await page.getByRole("button", { name: SHEET_MAN }).click();
  await expect(woman).toBeHidden();
});

test("an unread card is read by the cast's model, and its anatomy by the figure's, once", async ({
  page,
  request,
}) => {
  const { id, name } = await cardOf(request, "Subject", false);
  await patchSettings(request, { figureModel: "mock-fast", figureReasoning: "low" });
  await openFigure(page, id);
  await page.getByRole("button", { name: "Read the card" }).click();
  await expect(editorOf(page)).toBeVisible();
  const sheets = await upstreamRecords(name, "castSheet");
  expect(sheets.map(({ model }) => model)).toEqual(["mock-cast"]);
  const readings = () => upstreamRecords(name, "figureExtract");
  expect(await readings()).toMatchObject([
    { model: "mock-fast", sampling: { reasoning_effort: "low" } },
  ]);
  await page.reload();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("168 cm");
  expect(await readings()).toHaveLength(1);
  await page.getByRole("button", { name: "Refresh anatomy" }).click();
  await expect.poll(readings).toHaveLength(2);
});

test("anatomy edits persist across a reload and reset to the card", async ({ page, request }) => {
  const { id } = await cardOf(request, "Subject");
  await openFigure(page, id);
  const facts = factsOf(page, SHEET_WOMAN);
  await expect(facts).toContainText("168 cm");
  const editor = editorOf(page);
  await editor.locator("summary").click();
  await editor.getByRole("button", { name: /^Waist & abdomen/ }).click();
  const waist = editor.getByLabel(`${SHEET_WOMAN} waist in cm`, { exact: true });
  const previousWaist = await waist.inputValue();
  const weight = editor.getByLabel(`${SHEET_WOMAN} weight in kg`, { exact: true });
  await editor.getByRole("button", { name: /^Breasts/ }).click();
  const ribs = editor.getByLabel(`${SHEET_WOMAN} underbust in cm`, { exact: true });
  await editor.getByRole("button", { name: `Increase ${SHEET_WOMAN} underbust in cm` }).click();
  await expect(ribs).toHaveValue("76");
  await ribs.clear();
  await ribs.press("Tab");
  const volume = editor.getByLabel(`${SHEET_WOMAN} volume per breast in mL`, { exact: true });
  await volume.press("Tab");
  await expect(editor.getByRole("button", { name: "Apply" })).toBeDisabled();
  await weight.fill("80");
  await weight.press("Tab");
  await expect(waist).not.toHaveValue(previousWaist);
  await waist.fill(previousWaist);
  await waist.press("Tab");
  const firmness = editor.getByRole("slider", { name: "Firmness", exact: true });
  const contour = editor.getByRole("combobox", { name: "Breast shape" });
  await contour.click();
  await page.getByRole("option", { name: "Augmented", exact: true }).click();
  await expect(firmness).toHaveValue("0.94");
  await editor.getByRole("button", { name: /^Pelvis & grooming/ }).click();
  const shape = editor.getByRole("combobox", { name: "Vulva shape" });
  const original = await shape.innerText();
  const selected = original === "Butterfly" ? "Horseshoe" : "Butterfly";
  await shape.click();
  await page.getByRole("option", { name: selected, exact: true }).click();
  await firmness.press("Home");
  await firmness.press("ArrowRight");
  await editor.getByRole("button", { name: "About Firmness" }).hover();
  await expect(page.getByRole("dialog", { name: "Firmness" })).toBeVisible();
  await page.keyboard.press("Escape");
  await volume.fill("25000");
  await volume.press("Tab");
  await editor.getByRole("button", { name: /^Hair / }).click();
  const crown = editor.getByRole("slider", { name: "Crown length", exact: true });
  const sides = editor.getByRole("slider", { name: "Side length", exact: true });
  await sides.press("Home");
  await sides.press("ArrowRight");
  await sides.press("ArrowRight");
  await crown.press("Home");
  await crown.press("ArrowRight");
  await editor.getByRole("button", { name: `Increase ${SHEET_WOMAN} height in cm` }).click();
  await editor.getByRole("button", { name: "Apply" }).click();
  await expect(facts.locator("div").filter({ hasText: "169 cm" })).toContainText("edited");

  await page.reload();
  await expect(facts.locator("div").filter({ hasText: "169 cm" })).toContainText("edited");
  await expect(facts).toContainText("25000 mL per side");
  await editor.locator("summary").click();
  await editor.getByRole("button", { name: /^Waist & abdomen/ }).click();
  await expect(waist).toHaveValue(previousWaist);
  await editor.getByRole("button", { name: /^Breasts/ }).click();
  await expect(firmness).toHaveValue("0.11");
  await editor.getByRole("button", { name: /^Pelvis & grooming/ }).click();
  await expect(shape).toHaveText(selected);
  await editor.getByRole("button", { name: /^Hair / }).click();
  await expect(sides).toHaveValue("0.01");
  await crown.press("End");
  await expect(sides).toHaveValue("0.02");
  await editor.getByRole("button", { name: "Discard" }).click();
  await editor.getByRole("button", { name: "Reset to card" }).click();
  await expect(shape).toHaveText(original);
  await expect(facts).not.toContainText("25000 mL per side");
  await expect(facts.locator("div").filter({ hasText: "168 cm" })).not.toContainText("edited");
});

test("the chat's menu opens the figure, and Back returns to the unsent message", async ({
  page,
  request,
}) => {
  const { id } = await cardOf(request, "Subject");
  await patchSettings(request, { characterId: id });
  await openChat(page, "mock-fast");
  const message = page.getByLabel("Message", { exact: true });
  await message.fill("The lamp is lit.");
  await chatMenuButton(page).click();
  await page.getByRole("menuitem", { name: "Figure" }).click();
  await expect(plate(page)).toBeVisible();
  await page.getByRole("link", { name: "Back to chat" }).click();
  await expect(message).toHaveValue("The lamp is lit.");
});

test("the view chosen for the chat is kept, and shows the portrait where no figure can be drawn", async ({
  page,
  request,
}) => {
  const { id } = await cardOf(request, "Subject");
  await setPortraitViaApi(request, id, await plainPng(400, 600));
  await patchSettings(request, { characterId: id });
  const loaded: string[] = [];
  page.on("request", (sent) => loaded.push(new URL(sent.url()).pathname));
  await openSettings(page, "appearance");
  const views = page.getByRole("radiogroup", { name: "Character in chat" });
  await expect(views.getByRole("radio", { name: /^Portrait The card/ })).toBeChecked();
  await expect(views).toHaveAccessibleDescription(/can’t draw 3D figures/);
  await views.getByRole("radio", { name: /^Figure/ }).click();
  await expect.poll(async () => (await readSettings(request)).chatView).toBe("figure");

  await openChat(page, "mock-fast");
  await expect(page.locator("[data-presence] img")).toBeVisible();
  await expect(page.locator("[data-stage]")).toHaveCount(0);
  expect(loaded.filter((path) => /\.gnm|\.avif/.test(path))).toEqual([]);
});

test("nobody is drawn whose card does not establish an adult", async ({ page, request }) => {
  const { id } = await cardOf(request, "Multiple Subjects");
  await withCast(page, ({ sheet }) => {
    const [woman, man] = sheet?.entries ?? [];
    if (woman) woman.anchor.age = "17";
    if (man) man.anchor.age = "";
  });
  await openFigure(page, id);
  await expect(plate(page)).toHaveAttribute("data-figure", "unavailable");
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("17");
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(editorOf(page)).toHaveCount(0);
});
