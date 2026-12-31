import type { Page } from "@playwright/test";
import {
  chooseCharacter,
  clearChat,
  headerAction,
  lastReply,
  turns,
  upstreamRecords,
} from "./support/chat.ts";
import { expectNoOverflow, FORM_FACTORS, seriousAxeViolations } from "./support/entities.ts";
import {
  episodeRows,
  exchange,
  FOLDED_LINE,
  heldLine,
  memoryChat,
  memoryMark,
  openMemory,
  rememberNow,
  seam,
  settledSeamLine,
  storedMemory,
} from "./support/memory.ts";
import {
  MEMORY_CAST_NAME,
  MEMORY_FACT,
  MEMORY_OPENING,
  MEMORY_OPENING_SCENE,
  MEMORY_SITUATION,
  MEMORY_TITLE,
  REGENERATED_OPENING,
} from "./support/memory-fixtures.ts";
import { expect, test, unsafe } from "./support/test.ts";

/*
 * Memory: a character remembers its story across chats. Every test runs as a
 * user of its own with memory's smallest sizes, and the mock upstream answers
 * memory calls with fixed text (e2e/support/memory-fixtures.ts). What a
 * memory may hold, core and the server's route prove; what is never kept,
 * e2e/memory-retention.spec.ts.
 */

const STORY = "The story so far";
const unique = (text: string) => `${text} ${crypto.randomUUID().slice(0, 8)}`;
const greeting = (page: Page) => page.locator("[data-message][data-greeting]");
const episodeEditor = (page: Page) => page.getByRole("dialog", { name: "Edit the memory" });
const memorySwitch = (page: Page) => page.getByRole("switch", { name: "Remember the story" });

/** Two short exchanges: with the newest message kept out, three turns to remember. */
async function twoExchanges(page: Page) {
  const first = unique("We walked along the old road.");
  await exchange(page, first);
  await exchange(page, unique("The rain kept falling."));
  return first;
}

/** What the request `line` went out in told the model, message by message. */
async function sentWith(line: string) {
  const [record] = await upstreamRecords(line);
  const contents = record?.messages.map(({ content }) => content) ?? [];
  expect(contents.length).toBeGreaterThan(0);
  return { contents, story: contents.find((content) => content.startsWith(STORY)) };
}

async function forgetEverything(page: Page) {
  await page.getByRole("button", { name: "Memory actions" }).click();
  await page.getByRole("menuitem", { name: "Forget everything" }).click();
  await page
    .getByRole("alertdialog", { name: /^Forget everything/ })
    .getByRole("button", { name: "Forget everything" })
    .click();
  await expect(page.getByRole("heading", { name: "Nothing remembered yet" })).toBeVisible();
}

test("a growing chat is remembered by itself, and its oldest turns fold once the window fills", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  // mock-fold's window is small enough for a few long exchanges to fill it.
  const { characterId } = await memoryChat(request, { model: "mock-fold" });
  await page.goto("/");
  await expect(memoryMark(page)).toBeVisible();
  const long = (text: string) =>
    `${unique(text)} ${"Quiet rain fell on the old road. ".repeat(150)}`;
  const first = long("First");
  await exchange(page, first);
  await expect(seam(page)).toHaveCount(0);
  // Past the span: remembered, but its turns are still sent whole.
  await exchange(page, unique("Second"));
  await expect(seam(page).getByRole("status")).toHaveText(heldLine(3));
  await expect(turns(page)).toHaveCount(4);
  const third = unique("Third");
  await exchange(page, third);
  expect((await sentWith(third)).contents.join("\n")).toContain(first.slice(0, 14));

  let last = third;
  for (let sent = 0; sent < 10 && !(await seam(page).textContent())?.includes("folded"); sent++) {
    last = long("Onward");
    await exchange(page, last);
    await settledSeamLine(page);
  }
  await expect(seam(page).getByRole("status")).toHaveText(FOLDED_LINE);
  const { contents, story } = await sentWith(last.slice(0, 15));
  expect(contents.join("\n")).not.toContain(first.slice(0, 14));
  expect(story).toContain(MEMORY_TITLE);
  await seam(page).getByRole("button", { name: "Show the folded turns" }).click();
  await expect(turns(page).first()).toContainText(first.slice(0, 14));
  expect((await storedMemory(request, characterId)).state?.notebook.facts).toContain(MEMORY_FACT);
});

test("a chat remembered as it is cleared goes on in the next one, also after a reload", async ({
  page,
  request,
}) => {
  const { name } = await memoryChat(request, { card: { firstMessage: "The shop bell rings." } });
  await page.goto("/");
  const first = await twoExchanges(page);
  await headerAction(page, "Clear chat");
  await page.getByRole("button", { name: "Remember and clear" }).click();
  const rest = page.getByRole("region", { name: "The story rests here" });
  await expect(rest).toContainText(MEMORY_TITLE);
  await expect(page.getByText(first)).toHaveCount(0);
  // The ending is remembered whole, its newest turn included.
  expect(await upstreamRecords(first, "memory")).toHaveLength(1);
  expect(await seriousAxeViolations(page)).toEqual([]);

  await page.reload();
  await expect(turns(page)).toHaveCount(0);
  const opening = MEMORY_OPENING_SCENE.replace("{{user}}", "User");
  const shelf = page.getByRole("region", { name: "Pick up a story" });
  await shelf.getByRole("button", { name: `Continue with ${name}` }).click();
  await expect(greeting(page)).toContainText(opening);
  await expect(page.locator("[data-previously]")).toContainText(MEMORY_TITLE);
  const onward = unique("Morning again.");
  await exchange(page, onward);
  const { contents, story } = await sentWith(onward);
  expect(story).toContain(MEMORY_TITLE);
  expect(story).toContain(MEMORY_SITUATION);
  expect(contents.join("\n")).toContain(MEMORY_CAST_NAME);
  expect(contents.some((content) => content.includes(first))).toBe(false);

  // The card's own greeting is still there to begin anew.
  await clearChat(page);
  await chooseCharacter(page, name);
  await expect(greeting(page)).toContainText(opening);
  await page.getByRole("button", { name: "Next greeting" }).click();
  await expect(lastReply(page)).toContainText("The shop bell rings.");
});

test("a memory's edit is saved on the way back to the chat, and Forget there undoes the memory", async ({
  page,
  request,
}) => {
  const { characterId } = await memoryChat(request);
  await page.goto("/");
  const first = await twoExchanges(page);
  await rememberNow(page);
  await expect(seam(page).getByRole("status")).toHaveText(heldLine(3));
  await openMemory(page);
  await episodeRows(page).click();
  const title = unique("The quay at dusk");
  await episodeEditor(page).getByRole("textbox", { name: "Title" }).fill(title);
  // Back at once, well inside the autosave's pause.
  await page.goBack();
  await expect(seam(page)).toContainText(title);
  expect((await storedMemory(request, characterId)).episodes[0]?.title).toBe(title);

  await seam(page).hover();
  await seam(page).getByRole("button", { name: "Forget", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "Forget this memory?" })
    .getByRole("button", { name: "Forget", exact: true })
    .click();
  await expect(seam(page)).toHaveCount(0);
  const { state, episodes } = await storedMemory(request, characterId);
  expect(episodes).toEqual([]);
  expect(state?.notebook).toMatchObject({ situation: "", facts: [], cast: [] });
  const next = unique("Next");
  await exchange(page, next);
  const { contents, story } = await sentWith(next);
  expect(story).toBeUndefined();
  expect(contents.some((content) => content.includes(first))).toBe(true);
});

test("with memory off nothing is remembered or told, and Forget everything erases what was", async ({
  page,
  request,
}) => {
  const { characterId } = await memoryChat(request);
  await page.goto("/");
  await twoExchanges(page);
  await rememberNow(page);
  await expect(seam(page).getByRole("status")).toHaveText(heldLine(3));
  await openMemory(page);
  const situation = unique("They wait at the quay.");
  const field = page.getByRole("textbox", { name: "Situation" });
  await field.click();
  await field.fill(situation);
  // Off at once: the edit on its way is saved first.
  await memorySwitch(page).click();
  await expect(memorySwitch(page)).not.toBeChecked();
  await expect
    .poll(async () => (await storedMemory(request, characterId)).state)
    .toMatchObject({ enabled: false, notebook: { situation } });
  await page.goBack();
  await expect(memoryMark(page)).toHaveCount(0);
  await expect(seam(page)).toHaveCount(0);
  await expect(turns(page)).toHaveCount(4);
  // Past the size a memory is written at.
  const long = `${unique("Long")} ${"Quiet rain fell on the old road. ".repeat(200)}`;
  await exchange(page, long);
  const after = unique("After");
  await exchange(page, after);
  expect((await sentWith(after)).story).toBeUndefined();
  expect(await upstreamRecords(long.slice(0, 13), "memory")).toEqual([]);

  await page.goto(`/characters/${characterId}/memory`);
  await memorySwitch(page).click();
  await expect(episodeRows(page)).toHaveCount(1);
  await forgetEverything(page);
  await expect(page.getByRole("textbox", { name: "Situation" })).toHaveValue("");
  expect(await storedMemory(request, characterId)).toMatchObject({
    state: { enabled: true, notebook: { situation: "", facts: [], cast: [] }, opening: "" },
    episodes: [],
  });
});

test("a memory whose answer was lost says so, keeps its turns, and Try again recovers that one", async ({
  page,
  request,
}) => {
  const { characterId } = await memoryChat(request);
  await page.goto("/");
  const first = await twoExchanges(page);
  // The first call is written by Ephemera, but its answer never reaches the tab.
  let calls = 0;
  await page.route("**/api/memory/remember", async (route) => {
    calls += 1;
    if (calls > 1) return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await headerAction(page, "Clear chat");
  const dialog = page.getByRole("alertdialog", { name: "Clear this chat?" });
  await dialog.getByRole("button", { name: "Remember and clear" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Could not confirm the memory was written");
  await dialog.getByRole("button", { name: "Keep chatting" }).click();
  await expect(turns(page)).toHaveCount(4);
  await turns(page).first().hover();
  await expect(turns(page).getByRole("button", { name: /^More actions/ })).toHaveCount(0);

  await seam(page).getByRole("button", { name: "Try again" }).click();
  await expect(seam(page).getByRole("status")).toHaveText(heldLine(4));
  expect(await upstreamRecords(first, "memory")).toHaveLength(1);
  expect((await storedMemory(request, characterId)).episodes).toHaveLength(1);
});

test("text in an open memory survives another memory landing meanwhile", async ({
  page,
  request,
}) => {
  const { characterId } = await memoryChat(request);
  await page.goto("/");
  await twoExchanges(page);
  await rememberNow(page);
  await expect(seam(page).getByRole("status")).toHaveText(heldLine(3));
  await twoExchanges(page);
  await openMemory(page);
  const landing = Promise.withResolvers<void>();
  await page.route("**/api/memory/remember", async (route) => {
    await landing.promise;
    await route.continue();
  });
  await page.getByRole("button", { name: "Remember now" }).click();
  await episodeRows(page).click();
  const title = unique("The ferry before the fog");
  const field = episodeEditor(page).getByRole("textbox", { name: "Title" });
  await field.fill(title);
  landing.resolve();
  await expect(page.locator("button[data-episode]")).toHaveCount(2);
  await expect(field).toHaveValue(title);
  await episodeEditor(page).getByRole("button", { name: "Done" }).click();
  await expect(episodeEditor(page)).toHaveCount(0);
  expect((await storedMemory(request, characterId)).episodes.map((own) => own.title)).toEqual([
    title,
    MEMORY_TITLE,
  ]);
});

test("the memory screen fits a phone and a desktop, and saves what is written on it", async ({
  page,
  request,
}) => {
  const { characterId } = await memoryChat(request);
  const saved = async () => (await storedMemory(request, characterId)).state;
  // A long unbroken cue, as a model may write one.
  await page.goto("/");
  await twoExchanges(page);
  await rememberNow(page);
  await expect(seam(page).getByRole("status")).toHaveText(heldLine(3));
  const [episode] = (await storedMemory(request, characterId)).episodes;
  const patched = await request.patch(`/api/memory/episodes/${episode?.id}`, {
    headers: unsafe(),
    data: { cues: ["x".repeat(60)], revision: episode?.revision },
  });
  expect(patched.status()).toBe(200);
  for (const { width, height, scheme } of FORM_FACTORS) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`/characters/${characterId}/memory`);
    await expect(episodeRows(page)).toContainText("xxx");
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  }

  await page.getByRole("button", { name: "Add a fact" }).click();
  const fact = unique("The lamp is lit.");
  await page.keyboard.type(fact);
  await expect.poll(async () => (await saved())?.notebook.facts).toContain(fact);
  await page.getByRole("button", { name: "Add a person" }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Tomas Weller");
  await page.getByRole("textbox", { name: "Age", exact: true }).fill("40");
  await expect
    .poll(async () => (await saved())?.notebook.cast.at(-1))
    .toBe(JSON.stringify({ name: "Tomas Weller", gender: "female", age: "40" }));

  const opening = page.getByRole("textbox", { name: "Next chat opens with" });
  await page.getByRole("button", { name: "Regenerate" }).click();
  await expect(opening).toHaveValue(REGENERATED_OPENING);
  await expect.poll(async () => (await saved())?.opening).toBe(REGENERATED_OPENING);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await saved())?.opening).toBe(MEMORY_OPENING);
});
