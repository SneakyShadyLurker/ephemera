import type { APIRequestContext, Page } from "@playwright/test";
import { openSheet, uniqueName } from "./support/cards.ts";
import {
  castEntry,
  castPanel,
  castRecord,
  castStatus,
  chooseCastModel,
  editRecord,
  openRecord,
  recordValue,
} from "./support/cast.ts";
import {
  KEEPER_MAN,
  KEEPER_WOMAN_GIVEN,
  KEEPER_WOMAN_OUTFIT,
  keeperWoman,
  MET_CARD,
  MET_TIE,
  SHEET_MAN,
  SHEET_WOMAN,
} from "./support/cast-fixtures.ts";
import { lastReply, send, upstreamRecords } from "./support/chat.ts";
import { ART_TIMEOUT } from "./support/creator.ts";
import { portraitPng } from "./support/creator-fixtures.ts";
import {
  createCharacterViaApi,
  expectNoOverflow,
  patchSettings,
  saved,
  seriousAxeViolations,
  setPortraitViaApi,
} from "./support/entities.ts";
import { expect, test } from "./support/test.ts";

/*
 * The cast register against the mock upstream's cast model, `mock-cast`,
 * whose keeper names a woman from the newest turn's `-in-` mark and marks a
 * man present, and whose sheet call answers two fixed principals
 * (e2e/support/cast-fixtures.ts). What the keeper may change is proven in
 * packages/core, when it runs in the chat store's tests.
 */

test.use({ viewport: { width: 1440, height: 900 } });

/** The woman the keeper seeds from a greeting, which carries no mark. */
const SEEDED = keeperWoman([]);

/** A line whose mark the keeper names a woman after, and that woman. */
function arrival() {
  const id = crypto.randomUUID();
  const mark = (turn: string) => `k${id.slice(0, 6)}-${turn}-${id.slice(9, 13)}`;
  return { line: `Up the stairs ${mark("in")}`, woman: `${KEEPER_WOMAN_GIVEN} ${mark("cast")}` };
}

async function exchange(page: Page, line: string) {
  await send(page, line);
  await expect(lastReply(page)).toContainText(line.replace("-in-", "-out-"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
}

/** What the narrator was sent with `line`: every message in one text. */
const narrated = async (line: string) =>
  (await upstreamRecords(line))[0]?.messages.map(({ content }) => content).join("\n") ?? "";

/** The user chats with a new character whose card has a greeting; the cast calls go to mock-cast. */
async function castChat(request: APIRequestContext) {
  const name = uniqueName("Keeper");
  const characterId = await createCharacterViaApi(request, name, {
    description: `${name} keeps the lighthouse with her brother.`,
    firstMessage: `The lamp room is warm. ${name} looks up from the log.`,
  });
  await patchSettings(request, { model: "mock-fast", castModel: "mock-cast", characterId });
  return characterId;
}

test("the cast follows the story, and the owner's corrections reach the narrator", async ({
  page,
  request,
}) => {
  await castChat(request);
  await page.goto("/");
  await expect(castEntry(page, SEEDED)).toHaveAttribute("data-present", "true");
  await expect(castPanel(page)).toContainText(`${SHEET_WOMAN} away`);
  // The men are tracked, never listed.
  await expect(castPanel(page)).not.toContainText(KEEPER_MAN);
  await expect(castPanel(page)).not.toContainText(SHEET_MAN);

  const { line, woman } = arrival();
  await exchange(page, line);
  await expect(castEntry(page, woman)).toBeVisible();

  const record = await editRecord(page, SEEDED, {
    hair: "short silver hair",
    outfit: "a red scarf",
  });
  expect(await seriousAxeViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(record).toHaveCount(0);
  await expect(castEntry(page, SEEDED)).toBeFocused();

  const next = `The lamp turns ${crypto.randomUUID()}`;
  await exchange(page, next);
  const sent = await narrated(next);
  for (const known of [woman, KEEPER_MAN, SHEET_MAN, "short silver hair", "a red scarf"])
    expect(sent).toContain(known);

  // The keeper named her again: the story takes her clothes over, never her looks.
  await openRecord(page, SEEDED);
  await expect(await recordValue(record, "outfit")).toContainText(KEEPER_WOMAN_OUTFIT);
  await expect(await recordValue(record, "hair")).toContainText("short silver hair");
  await record.getByRole("button", { name: "Revert hair" }).click();
  await expect(await recordValue(record, "hair")).toContainText("long copper-red hair");
});

test("a failed update keeps the last cast, and Try again runs with the model chosen since", async ({
  page,
  request,
}) => {
  await castChat(request);
  await page.goto("/");
  await expect(castEntry(page, SEEDED)).toBeVisible();
  await chooseCastModel(page, "mock-error");
  const { line, woman } = arrival();
  await exchange(page, line);
  const again = castPanel(page).getByRole("button", { name: "Try again to update the cast" });
  await expect(again).toBeVisible();
  await expect(castEntry(page, SEEDED)).toBeVisible();

  await chooseCastModel(page, "mock-cast");
  await again.click();
  await expect(castEntry(page, woman)).toBeVisible();
  await expect(again).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

  test("the whole cast is one tap away beside the portrait, to read, remove and bring back", async ({
    page,
    request,
  }) => {
    const characterId = await castChat(request);
    await setPortraitViaApi(request, characterId, portraitPng("cast-phone"));
    await page.goto("/");
    await expect(castEntry(page, SEEDED)).toBeVisible();
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);

    await page.getByRole("button", { name: "Show the cast", exact: true }).click();
    const roster = castRecord(page, "Cast");
    await expect(roster).toContainText(KEEPER_WOMAN_OUTFIT);
    expect(await seriousAxeViolations(page)).toEqual([]);
    await roster
      .getByRole("navigation", { name: "Go to someone" })
      .getByRole("button", { name: SHEET_WOMAN })
      .click();
    const away = roster.getByRole("region", { name: "Away" });
    await away.getByRole("button", { name: "Remove from cast", exact: true }).click();
    await expect(roster).toHaveCount(0);

    const undo = castPanel(page).getByRole("button", { name: `Undo removing ${SHEET_WOMAN}` });
    await expect(undo).toBeFocused();
    await undo.click();
    await expect(castPanel(page).getByRole("button", { name: /away/ })).toBeVisible();
    await castEntry(page, SEEDED).click();
    await expect(castRecord(page, SEEDED)).toBeVisible();
  });
});

test("a first chat asks for a model in place, and the cast loads once it is chosen", async ({
  page,
  request,
}) => {
  await castChat(request);
  await patchSettings(request, { model: null, castModel: null });
  await page.goto("/");
  await expect(castStatus(page)).toHaveText("Choose a model to load the cast.");
  const field = page.getByLabel("Message", { exact: true });
  await field.fill("Good evening");
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();

  await page.getByRole("combobox", { name: "Chat model", exact: true }).click();
  await page.getByRole("option", { name: "mock-cast", exact: true }).click();
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  await expect(field).toHaveValue("Good evening");
  await expect(castEntry(page, SEEDED)).toBeVisible();
});

test("an edited card is read once as its sheet is left, and no chat pays for it again", async ({
  page,
  request,
}) => {
  const name = uniqueName("Read ahead");
  const characterId = await createCharacterViaApi(request, name, {
    description: `${name} is a lighthouse.`,
    firstMessage: `The lamp room of ${name} is warm. ${SHEET_WOMAN} waves {{user}} in.`,
  });
  await patchSettings(request, { model: "mock-fast", castModel: "mock-cast", characterId });
  const calls = async () => [
    (await upstreamRecords(name, "castSheet")).length,
    (await upstreamRecords(name, "cast")).length,
  ];
  await openSheet(page, name);
  await page
    .getByRole("textbox", { name: "Description", exact: true })
    .fill(`${MET_CARD} ${name} is a lighthouse, and ${SHEET_WOMAN} keeps it.`);
  await saved(page);
  expect(await calls()).toEqual([0, 0]);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Characters", exact: true })
    .click();
  // The people first, then how the greeting places them, with no chat open.
  await expect.poll(calls).toEqual([1, 1]);

  await page.goto("/");
  await expect(castEntry(page, SEEDED)).toBeVisible();
  await castPanel(page).locator("summary").click();
  const record = await openRecord(page, SHEET_WOMAN);
  await expect(await recordValue(record, "relationship")).toContainText(MET_TIE);
  expect(await calls()).toEqual([1, 1]);
});

test("the character sheet shows the cast read from the card, and reads a changed card again", async ({
  page,
  request,
}) => {
  const name = uniqueName("Sheet cast");
  await createCharacterViaApi(request, name, { description: `${name} tends the lamp.` });
  await patchSettings(request, { model: "mock-fast", castModel: "mock-cast" });
  await openSheet(page, name);
  const section = page.locator("#s-cast");
  await section.getByRole("button", { name: "Read the cast now", exact: true }).click();
  await expect(section.getByRole("listitem")).toHaveText([
    `${SHEET_WOMAN} (29)`,
    `${SHEET_MAN} (34)`,
  ]);
  await section.getByText("Inspect saved details").click();
  await expect(section).toContainText("60kg");

  await page
    .getByRole("textbox", { name: "Description", exact: true })
    .fill(`${name} mends the nets.`);
  await saved(page);
  const changed = section.getByText("The card changed since this was read.");
  await expect(changed).toBeVisible();
  await section.getByRole("button", { name: "Regenerate the cast", exact: true }).click();
  await expect(changed).toHaveCount(0);
  await expect.poll(async () => (await upstreamRecords(name, "castSheet")).length).toBe(2);
});

test("someone of the cast is pictured from what the player knows of her alone", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(60_000);
  await comfy({ mode: "plain" });
  await castChat(request);
  await page.goto("/");
  const record = await openRecord(page, SEEDED);
  const asked = page.waitForRequest("**/api/scene");
  await record.getByRole("button", { name: `Picture ${SEEDED}`, exact: true }).click();
  const portrait = record.getByRole("img", { name: `Portrait of ${SEEDED}`, exact: true });
  await expect(portrait).toBeVisible({ timeout: ART_TIMEOUT });
  const { source } = (await asked).postDataJSON() as { source: string };
  expect(source).toContain(`outfit: ${KEEPER_WOMAN_OUTFIT}`);
  expect(source).not.toContain(SEEDED);
  expect(source).not.toContain("lamp room");
  // Hers, not the story's.
  await expect(page.locator("[role=log] [data-scene]")).toHaveCount(0);
  await record.getByRole("button", { name: "Remove picture", exact: true }).click();
  await expect(portrait).toHaveCount(0);
});
