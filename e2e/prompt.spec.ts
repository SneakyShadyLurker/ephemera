import type { Page } from "@playwright/test";
import { DEFAULT_AUTHORS_NOTE, defaultPromptPreset } from "../packages/core/src/preset/prompt.ts";
import { uniqueName } from "./support/cards.ts";
import {
  chooseCharacter,
  clearChat,
  headerAction,
  lastReply,
  openChat,
  send,
  upstreamRecords,
} from "./support/chat.ts";
import {
  choose,
  closeSession,
  createCharacterViaApi,
  createPersonaViaApi,
  createPresetViaApi,
  expectNoOverflow,
  FORM_FACTORS,
  openSession,
  saved,
  seriousAxeViolations,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

const inspector = (page: Page) => page.getByRole("dialog", { name: "Prompt" });
const lastSent = (page: Page) => inspector(page).getByRole("button", { name: "Last sent" });

async function openInspector(page: Page) {
  await headerAction(page, "Prompt");
  await expect(inspector(page)).toBeVisible();
}

/** Every message the inspector lists, the chat's included, as its full text. */
async function shownContents(page: Page): Promise<string[]> {
  const band = inspector(page).getByRole("button", { name: /Chat history/ });
  if ((await band.getAttribute("aria-expanded")) !== "true") await band.click();
  // Each opened message loses its button, so always open the first one left.
  const more = inspector(page).getByRole("button", { name: "Show all" });
  while ((await more.count()) > 0) await more.first().click();
  return await inspector(page)
    .getByRole("list", { name: "Prompt in send order" })
    .locator("p.font-mono")
    .allTextContents();
}

test("the inspector shows exactly the prompt the model received, then the draft's, until Clear", async ({
  page,
}) => {
  const [character, persona] = [uniqueName("Inspected"), uniqueName("Inspector")];
  await createCharacterViaApi(page.request, character);
  await createPersonaViaApi(page.request, persona, `${persona} keeps a ledger.`);
  await openChat(page, "mock-fast");
  await chooseCharacter(page, character);
  await openSession(page);
  await choose(page, "Persona", persona);
  await closeSession(page);
  const line = canary("in");
  await send(page, line);
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");

  await openInspector(page);
  await expect(inspector(page)).toContainText("Sent to mock-fast at");
  await expect(inspector(page)).toContainText("the model counted");
  const [record] = await upstreamRecords(line);
  const contents = await shownContents(page);
  expect(contents).toEqual(record?.messages.map((message) => message.content));
  expect(contents.join("\n")).toContain(`${persona} keeps a ledger.`);
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);

  await clearChat(page);
  const draft = canary("draft");
  await page.getByLabel("Message", { exact: true }).fill(draft);
  await openInspector(page);
  await expect(lastSent(page)).toBeDisabled();
  await expect(inspector(page)).toContainText("Preview for mock-fast.");
  await expect.poll(() => shownContents(page)).toContain(draft);
  await expect(inspector(page)).not.toContainText(line);
});

test("a preset edited in its editor reaches the open chat's next prompt, which says where it changed", async ({
  page,
}) => {
  // The note is preset text and persists, so it carries no canary.
  const name = uniqueName("Cached");
  await createPresetViaApi(page.request, "prompt", {
    name,
    blocks: defaultPromptPreset().blocks,
    authorsNote: { ...DEFAULT_AUTHORS_NOTE, position: "afterMain", text: "Keep the fog thick." },
  });
  await openChat(page, "mock-fast");
  await openSession(page);
  await choose(page, "Prompt preset", name);
  await closeSession(page);
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");

  await openSession(page);
  await page.getByRole("link", { name: `Edit ${name}` }).click();
  await page.getByRole("textbox", { name: "Author's Note" }).fill("Keep the lamp lit.");
  await saved(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Chat" }).click();
  // Session comes back open, as it was left.
  await expect(page.getByRole("dialog", { name: "Session" })).toBeVisible();
  await closeSession(page);
  const line = canary("in");
  await page.getByLabel("Message", { exact: true }).fill(line);
  await openInspector(page);
  await inspector(page)
    .getByRole("radio", { name: "Preview" })
    .or(inspector(page).getByRole("button", { name: "Preview" }))
    .click();
  await expect(inspector(page)).toContainText("Keep the lamp lit.");
  await expect(inspector(page)).toContainText("it first differs at “Author's Note");
  await page.keyboard.press("Escape");
  await page.getByLabel("Message", { exact: true }).press("Enter");
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect.poll(async () => (await upstreamRecords(line)).length).toBe(1);
  const [record] = await upstreamRecords(line);
  expect(JSON.stringify(record?.messages)).toContain("Keep the lamp lit.");
  expect(JSON.stringify(record?.messages)).not.toContain("Keep the fog thick.");
});

test("the inspector fits desktop and phone and passes axe", async ({ page }) => {
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await openInspector(page);
  await inspector(page)
    .getByRole("button", { name: /Chat history/ })
    .click();
  for (const { width, height, scheme } of [FORM_FACTORS[2], FORM_FACTORS[0]]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  }
});
