import type { APIRequestContext } from "@playwright/test";
import { emptyNotebook } from "../packages/core/src/memory/memory.ts";
import { uniqueName } from "./support/cards.ts";
import { FIGURE_CARD, SHEET_MAN, SHEET_WOMAN } from "./support/cast-fixtures.ts";
import { chatMenuButton, openChat, upstreamRecords } from "./support/chat.ts";
import {
  choose,
  createCharacterViaApi,
  expectNoOverflow,
  FORM_FACTORS,
  patchSettings,
  readSettings,
  seriousAxeViolations,
} from "./support/entities.ts";
import { factsOf, openFigure, plate, withCast } from "./support/figure.ts";
import { openSettings, settingsTab } from "./support/settings.ts";
import { expect, test, unsafe } from "./support/test.ts";

/*
 * A card's figure around its picture (docs/FIGURE.md): who has one, what it
 * rests on, and what the page says where it cannot be drawn. This browser
 * has no graphics device; e2e/figure-studio.spec.ts draws on a real one.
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

test("a group card leads to its people's figures and says what each rests on", async ({
  page,
  request,
}) => {
  const { id, name } = await cardOf(request, "Multiple Subjects");
  await page.goto(`/characters/${id}`);
  await page.locator("#s-figure").getByRole("link", { name: "Open figures" }).click();

  await expect(plate(page)).toHaveAttribute("data-figure", "failed");
  await expect(plate(page)).toContainText("gives no WebGPU");
  const woman = factsOf(page, SHEET_WOMAN);
  await expect(woman).toContainText("168 cm");
  await expect(woman).toContainText("60 kg");
  await expect(woman.locator("div").filter({ hasText: "168 cm" })).not.toContainText("estimated");
  // The card gives no cup size, so the figure says that its own is a guess.
  await expect(woman.locator("div").filter({ hasText: "EU " })).toContainText("estimated");
  await expect(factsOf(page, SHEET_MAN)).toContainText("185 cm");

  await page.getByRole("button", { name: SHEET_MAN }).click();
  await expect(factsOf(page, SHEET_MAN)).toBeVisible();
  await expect(factsOf(page, SHEET_WOMAN)).toBeHidden();

  await page.getByRole("link", { name, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/characters/${id}$`));
});

test("without a configured model the local fit is reused across reloads and story changes", async ({
  page,
  request,
}) => {
  const { id } = await cardOf(request, "Multiple Subjects");
  await patchSettings(request, { castModel: null, memoryModel: null, model: null });
  const url = `/api/figure/${id}`;
  const attempts: unknown[] = [];
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === `${url}/analyze`) attempts.push(req.postDataJSON());
  });
  // The card facts are visible while the first local reading is being saved.
  const firstSave = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `${url}/analyze` &&
      response.request().method() === "POST",
  );
  await openFigure(page, id);
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("168 cm");
  expect((await firstSave).status()).toBe(200);
  expect(attempts).toEqual([{}]);
  const saved = await (await request.get(url)).json();
  expect(saved).toMatchObject({ current: true, profile: { revision: 1 } });
  await page.reload();
  await expect(factsOf(page, SHEET_MAN)).toContainText("185 cm");
  expect(attempts).toEqual([{}]);
  expect(await (await request.get(url)).json()).toEqual(saved);

  // The saved fit stays put when the story changes, ends, or is disabled.
  const current = async (revision: number, facts: string[], enabled = true) => {
    const updated = await request.patch(`/api/memory/characters/${id}`, {
      headers: unsafe(),
      data: { revision, enabled, notebook: { ...emptyNotebook(), facts } },
    });
    expect(updated.status()).toBe(200);
    await page.reload();
    await expect(factsOf(page, SHEET_WOMAN)).toContainText("168 cm");
    expect((await (await request.get(url)).json()).profile).toEqual(saved.profile);
  };
  const editor = page.locator("details").filter({ hasText: "Adjust anatomy" }).first();
  const volume = editor.getByLabel(`${SHEET_WOMAN} volume per breast in mL`, { exact: true });
  await editor.locator("summary").click();
  const savedVolume = await volume.inputValue();
  const permanent = `${SHEET_WOMAN} had breast augmentation with 350 mL implants per side.`;
  await current(0, [permanent, `${SHEET_WOMAN} is 24 weeks pregnant.`]);
  const woman = factsOf(page, SHEET_WOMAN);
  await expect(woman).toContainText("24 weeks");
  await expect(woman).toContainText("Breast augmentation");
  await expect(factsOf(page, SHEET_MAN)).not.toContainText("24 weeks");
  await editor.locator("summary").click();
  await expect(volume).toHaveValue(savedVolume);
  await current(1, [permanent, `${SHEET_WOMAN} gave birth.`]);
  await expect(woman).not.toContainText("Pregnancy");
  await expect(woman).toContainText("Breast augmentation");
  await current(2, [permanent], false);
  await expect(woman).not.toContainText("Breast augmentation");
  expect(attempts).toEqual([{}]);
});

test("anatomy edits persist across reload and reset cleanly to the card", async ({
  page,
  request,
}) => {
  const { id } = await cardOf(request, "Subject");
  await openFigure(page, id);
  const woman = factsOf(page, SHEET_WOMAN);
  await expect(woman).toContainText("168 cm");

  const editor = page.locator("details").filter({ hasText: "Adjust anatomy" }).first();
  await editor.locator("summary").click();
  const width = editor.getByRole("slider", { name: "Hip width" });
  const originalWidth = await width.inputValue();
  await width.press(originalWidth === "2" ? "Home" : "End");
  const editedWidth = originalWidth === "2" ? "-2" : "2";
  await expect(width).toHaveValue(editedWidth);
  await editor.getByRole("combobox", { name: "Hairstyle" }).click();
  await page.getByRole("option", { name: "Sleek lob" }).click();
  const shape = editor.getByRole("combobox", { name: "Vulva shape" });
  const original = await shape.innerText();
  const selected = original === "Butterfly" ? "Horseshoe" : "Butterfly";
  await shape.click();
  await page.getByRole("option", { name: selected, exact: true }).click();
  const volume = editor.getByLabel(`${SHEET_WOMAN} volume per breast in mL`, { exact: true });
  await volume.fill("25000");
  await volume.press("Tab");
  await editor.getByRole("button", { name: `Increase ${SHEET_WOMAN} height in cm` }).click();
  await editor.getByRole("button", { name: `Increase ${SHEET_WOMAN} height in cm` }).click();
  await editor.getByRole("button", { name: "Apply" }).click();

  await expect(woman.locator("div").filter({ hasText: "170 cm" })).toContainText("edited");
  await page.reload();
  const womanAfterReload = factsOf(page, SHEET_WOMAN);
  await expect(womanAfterReload.locator("div").filter({ hasText: "170 cm" })).toContainText(
    "edited",
  );
  await expect(womanAfterReload).toContainText("Sleek lob");
  await expect(womanAfterReload).toContainText("25000 mL per side");

  const editorAfterReload = page.locator("details").filter({ hasText: "Adjust anatomy" }).first();
  await editorAfterReload.locator("summary").click();
  await expect(editorAfterReload.getByRole("combobox", { name: "Hairstyle" })).toHaveText(
    "Sleek lob",
  );
  await expect(shape).toHaveText(selected);
  await expect(width).toHaveValue(editedWidth);
  await editorAfterReload.getByRole("button", { name: "Reset to card" }).click();
  await expect(shape).toHaveText(original);
  await expect(width).toHaveValue(originalWidth);
  await expect(womanAfterReload).not.toContainText("Sleek lob");
  await expect(womanAfterReload).not.toContainText("25000 mL per side");
  await expect(womanAfterReload.locator("div").filter({ hasText: "168 cm" })).not.toContainText(
    "edited",
  );
});

test("a Scenario card has no figure, on its sheet, in its chat or by its address", async ({
  page,
  request,
}) => {
  const { id } = await cardOf(request, "Scenario");
  await page.goto(`/characters/${id}`);
  await expect(page.locator("#s-cast")).toBeVisible();
  await expect(page.locator("#s-figure")).toHaveCount(0);

  await openFigure(page, id);
  await expect(page.getByRole("heading", { name: "A scenario has no figure" })).toBeVisible();
  await expect(plate(page)).toHaveCount(0);

  await patchSettings(request, { characterId: id });
  await openChat(page, "mock-fast");
  await chatMenuButton(page).click();
  await expect(page.getByRole("menuitem", { name: "Prompt" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Figure" })).toHaveCount(0);
});

test("the chat's menu opens the figure, and Back returns to the chat", async ({
  page,
  request,
}) => {
  const { id } = await cardOf(request, "Subject");
  await patchSettings(request, { characterId: id });
  await openChat(page, "mock-fast");
  await page.getByLabel("Message", { exact: true }).fill("The lamp is lit.");
  await chatMenuButton(page).click();
  await page.getByRole("menuitem", { name: "Figure" }).click();
  await expect(plate(page)).toBeVisible();
  await page.getByRole("link", { name: "Back to chat" }).click();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("The lamp is lit.");
});

test("an unread card uses the cast model for its sheet and the chosen figure model for anatomy", async ({
  page,
  request,
}) => {
  const { id, name } = await cardOf(request, "Subject", false);
  await openSettings(page, "memory");
  await expect(page.getByRole("combobox", { name: "Figure extraction model" })).toHaveCount(0);
  await settingsTab(page, "3D").click();
  await choose(page, "Default pose", "Standing");
  await choose(page, "Starting view", "Face");
  await choose(page, "Figure extraction model", "mock-fast");
  await choose(page, "Figure reasoning effort", "Low");
  await expect
    .poll(() => readSettings(request))
    .toMatchObject({
      castModel: "mock-cast",
      castReasoning: null,
      figureModel: "mock-fast",
      figureReasoning: "low",
      figureMotion: "standing",
      figureView: "face",
    });

  await openFigure(page, id);
  await expect(plate(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Read the card" }).click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("168 cm");
  await expect(page.locator("details").filter({ hasText: "Adjust anatomy" }).first()).toBeVisible();
  expect((await upstreamRecords(name, "castSheet")).map((call) => call.model)).toEqual([
    "mock-cast",
  ]);
  const readings = () => upstreamRecords(name, "figureExtract");
  expect(await readings()).toMatchObject([
    { model: "mock-fast", sampling: { reasoning_effort: "low" } },
  ]);

  await openSettings(page, "3d");
  await expect(page.getByRole("combobox", { name: "Default pose" })).toContainText("Standing");
  await expect(page.getByRole("combobox", { name: "Starting view" })).toContainText("Face");
  await choose(page, "Starting view", "Automatic");
  await choose(page, "Figure extraction model", "Same as cast");
  await choose(page, "Figure reasoning effort", "Same as cast");
  await expect
    .poll(() => readSettings(request))
    .toMatchObject({
      castModel: "mock-cast",
      figureModel: null,
      figureReasoning: null,
      figureMotion: "standing",
      figureView: null,
    });
  await openFigure(page, id);
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("168 cm");
  expect(await readings()).toHaveLength(1);
  await page.getByRole("button", { name: "Refresh anatomy" }).click();
  await expect.poll(readings).toHaveLength(2);
  const refreshed = (await readings())[1];
  expect(refreshed?.model).toBe("mock-cast");
  expect(refreshed?.sampling.reasoning_effort).toBeUndefined();
});

test("a card that changed since it was read draws nobody until it is read again", async ({
  page,
  request,
}) => {
  const { id } = await cardOf(request, "Multiple Subjects");
  let changed = true;
  await withCast(page, (cast) => {
    cast.current = !changed;
  });
  await openFigure(page, id);
  await expect(
    page.getByRole("heading", { name: "The card changed since it was read" }),
  ).toBeVisible();
  await expect(plate(page)).toHaveCount(0);
  await expect(factsOf(page, SHEET_WOMAN)).toHaveCount(0);
  changed = false;
  await page.getByRole("button", { name: "Read the card again" }).click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("168 cm");
});

test("a reading that fails says why on the figure's page", async ({ page, request }) => {
  const { id } = await cardOf(request, "Subject", false);
  await page.route("**/api/cast/sheets/**", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 502, json: { error: "cast_failed" } })
      : route.continue(),
  );
  await openFigure(page, id);
  await page.getByRole("button", { name: "Read the card" }).click();
  await expect(page.getByRole("alert")).toContainText("the cast model's answer failed");
});

test("age estimates remain text only when no cast entry establishes adulthood", async ({
  page,
  request,
}) => {
  const { id } = await cardOf(request, "Multiple Subjects");
  await withCast(page, ({ sheet }) => {
    const [woman, man] = sheet?.entries ?? [];
    if (woman) woman.anchor.age = "17";
    if (man) man.anchor.age = "";
  });
  await openFigure(page, id);
  await expect(plate(page)).toBeVisible();
  await expect(plate(page)).toHaveAttribute("data-figure", "unavailable");
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(page.getByText("Adjust anatomy", { exact: true })).toHaveCount(0);
  const womanAge = factsOf(page, SHEET_WOMAN).locator("div").filter({ hasText: "Age" });
  await expect(womanAge).toContainText("17");
  await expect(womanAge).toContainText("18");
  await expect(womanAge).toContainText("estimated");
  const manAge = factsOf(page, SHEET_MAN).locator("div").filter({ hasText: "Age" });
  await expect(manAge).toContainText("30");
  await expect(manAge).toContainText("estimated");
});

test("a copied age waits for a successful reading and can be retried", async ({
  page,
  request,
}) => {
  const { id } = await cardOf(request, "Multiple Subjects");
  await withCast(page, ({ sheet }) => {
    for (const entry of sheet?.entries ?? []) entry.known = { age: entry.anchor.age };
  });
  await page.route(
    `**/api/figure/${id}/analyze`,
    (route) =>
      route.fulfill({
        status: 200,
        json: { error: "figure_failed", accounting: { calls: [], truncated: false } },
      }),
    { times: 1 },
  );
  await openFigure(page, id);
  await expect(page.getByRole("heading", { name: "Apparent age needed" })).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(page.getByText("Adjust anatomy", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Retry reading" }).click();
  await expect(factsOf(page, SHEET_WOMAN)).toContainText("168 cm");
  await expect(factsOf(page, SHEET_MAN)).toContainText("185 cm");
});

test("a conflicting apparent age stops analysis without showing the local fallback", async ({
  page,
  request,
}) => {
  const { id } = await cardOf(request, "Multiple Subjects");
  await page.route(`**/api/figure/${id}/analyze`, (route) =>
    route.fulfill({
      status: 200,
      json: { error: "figure_age_conflict", accounting: { calls: [], truncated: false } },
    }),
  );
  await openFigure(page, id);
  await expect(page.getByRole("heading", { name: "Conflicting age information" })).toBeVisible();
  await expect(plate(page)).toHaveCount(0);
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(page.getByText("Adjust anatomy", { exact: true })).toHaveCount(0);
});

for (const { name, width, height, scheme } of FORM_FACTORS) {
  test(`the figure's page fits and reads well on a ${name}`, async ({ page, request }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    const { id } = await cardOf(request, "Multiple Subjects");
    await openFigure(page, id);
    await expect(factsOf(page, SHEET_MAN)).toBeVisible();
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  });
}
