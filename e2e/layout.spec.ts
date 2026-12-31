import { defaultPromptPreset } from "../packages/core/src/preset/prompt.ts";
import { defaultSamplerPreset } from "../packages/core/src/preset/sampler.ts";
import { uniqueName } from "./support/cards.ts";
import { headerAction, lastReply, openChat, replyActions, send } from "./support/chat.ts";
import { portraitPng } from "./support/creator-fixtures.ts";
import {
  closeSession,
  createCharacterViaApi,
  createLorebookViaApi,
  createPersonaViaApi,
  createPresetViaApi,
  loreEntry,
  openSession,
  patchSettings,
  setLorebookViaApi,
  setPortraitViaApi,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { DEVICES, expectSound } from "./support/layout.ts";
import { expect, test } from "./support/test.ts";

/**
 * Every main screen fits a phone and a desktop and has no serious
 * accessibility issue, with names long enough to wrap. What a screen shows
 * only on the way through a task (an open editor, a review) is checked by the
 * spec of that task.
 */
const LONG = "of the Long Harbour Light ".repeat(3).trim();
const BOOK = {
  entries: [
    loreEntry({ comment: `The lantern ${LONG}`, keys: ["lantern", "lamp"], content: "Lit." }),
  ],
};

for (const { name: device, viewport, colorScheme } of DEVICES) {
  const phone = device === "phone";
  test.describe(`on a ${device}`, () => {
    test.use({ viewport, hasTouch: phone, colorScheme });

    test("the chat, its panels and its portrait", async ({ page, request }) => {
      const name = uniqueName(`Wren ${LONG}`);
      const characterId = await createCharacterViaApi(request, name, {
        firstMessage: "The lamp turns overhead.",
        alternateGreetings: ["The tide is out."],
      });
      await setLorebookViaApi(request, characterId, BOOK);
      await setPortraitViaApi(request, characterId, portraitPng("Wren"));
      const personaId = await createPersonaViaApi(request, `Ines ${LONG}`, "A sailor.");
      await patchSettings(request, { characterId, personaId });
      await openChat(page, "mock-hostile");
      await send(page, `${canary("in")} the lantern ${"o".repeat(240)}`);
      await replyActions(page).getByRole("button", { name: "New reply" }).click();
      await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
      await expectSound(page);

      const portrait = lastReply(page).getByRole("button", {
        name: `Portrait of ${name}: show larger`,
      });
      await portrait.click();
      const viewer = page.getByRole("dialog", { name: `Portrait of ${name}` });
      await expect(viewer.locator('img[src*="size=full"]')).toHaveJSProperty("complete", true);
      await expectSound(page);
      await page.keyboard.press("Escape");
      await expect(portrait).toBeFocused();

      await headerAction(page, "Prompt");
      const prompt = page.getByRole("dialog", { name: "Prompt", exact: true });
      await expect(prompt.getByRole("region", { name: "Lorebook" })).toContainText("lantern");
      await expectSound(page);
      await page.keyboard.press("Escape");

      await openSession(page);
      const session = page.getByRole(phone ? "dialog" : "complementary", { name: "Session" });
      await expect(session.getByRole("combobox", { name: "Model", exact: true })).toBeVisible();
      await expectSound(page);
      await closeSession(page);

      if (phone) {
        await page.getByRole("button", { name: "Open navigation" }).click();
        await expect(page.getByRole("dialog", { name: "Ephemera" })).toBeVisible();
        await expectSound(page);
      }
    });

    test("the characters, their sheets and books", async ({ page, request }) => {
      const characterId = await createCharacterViaApi(request, uniqueName(`Wren ${LONG}`), {
        description: "A lighthouse keeper.",
        creatorNotes: "Waits by the wall. ".repeat(12),
        tags: ["drama", "slice of life", "coastal"],
      });
      await setLorebookViaApi(request, characterId, BOOK);
      const lorebookId = await createLorebookViaApi(request, `Harbour ${LONG}`, BOOK);
      for (const [path, ready] of [
        ["/characters", page.getByRole("list", { name: "Characters" })],
        ["/characters/create", page.getByRole("textbox", { name: "Who do you want to meet?" })],
        [`/characters/${characterId}`, page.getByRole("textbox", { name: "Name", exact: true })],
        [
          `/characters/${characterId}/lorebook?entry=0`,
          page.getByRole("textbox", { name: "Title", exact: true }),
        ],
        [`/characters/${characterId}/memory`, page.getByRole("heading", { name: /^Memory/ })],
        ["/lorebooks", page.getByRole("heading", { level: 1, name: /^Lorebooks/ })],
        [`/lorebooks/${lorebookId}`, page.getByRole("button", { name: /^Edit The lantern/ })],
      ] as const)
        await test.step(path, async () => {
          await page.goto(path);
          await expect(ready.first()).toBeVisible();
          await expectSound(page);
        });
    });

    test("personas, presets and settings", async ({ page, request }) => {
      const personaId = await createPersonaViaApi(request, `Ines ${LONG}`, "A sailor.");
      const prompt = defaultPromptPreset(`Steady ${LONG}`);
      const promptId = await createPresetViaApi(request, "prompt", prompt);
      const sampler = defaultSamplerPreset(`Steady ${LONG}`);
      const samplerId = await createPresetViaApi(request, "sampler", sampler);
      const nameField = page.getByRole("textbox", { name: "Name", exact: true });
      for (const [path, ready] of [
        ["/personas", page.getByRole("list", { name: "Personas" })],
        [`/personas/${personaId}`, nameField],
        ["/presets", page.getByRole("heading", { level: 1, name: /^Presets/ })],
        [`/presets/prompt/${promptId}`, nameField],
        [`/presets/sampler/${samplerId}`, nameField],
        ["/settings", page.getByRole("heading", { level: 1 })],
        ["/settings?section=appearance", page.getByRole("tabpanel")],
        ["/settings?section=setup", page.getByRole("tabpanel")],
        ["/nowhere", page.getByRole("heading", { level: 1, name: "Not found" })],
      ] as const)
        await test.step(path, async () => {
          await page.goto(path);
          await expect(ready.first()).toBeVisible();
          await expectSound(page);
        });
    });
  });
}
