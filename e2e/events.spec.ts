import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { EVENT_DIRECTION } from "../packages/core/src/events/event.ts";
import { eventsResponseSchema } from "../packages/core/src/responses.ts";
import { uniqueName } from "./support/cards.ts";
import { headerAction, lastReply, send, upstreamRecords } from "./support/chat.ts";
import {
  createCharacterViaApi,
  createEventViaApi,
  expectNoOverflow,
  patchSettings,
  seriousAxeViolations,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

/* Chance 100 always fires and 0 never does, so nothing here is left to chance. */

/** The Events row on the Lorebooks screen arrives closed: open it. */
async function openEvents(page: Page) {
  await page.goto("/lorebooks");
  await page.getByRole("button", { name: /^Events: / }).click();
}

async function storedEvents(request: APIRequestContext) {
  const response = await request.get("/api/events");
  return eventsResponseSchema.parse(await response.json()).events;
}

const instruction = (scope: Page | Locator) =>
  scope.getByRole("textbox", { name: "Instruction", exact: true });

test("an event made on the Lorebooks screen fires in the chat, rests, and is deleted with Undo", async ({
  page,
  request,
}) => {
  const characterId = await createCharacterViaApi(request, uniqueName("Eventful"));
  await patchSettings(request, { model: "mock-fast", characterId });
  await openEvents(page);
  await page.getByRole("button", { name: "New event" }).click();
  await expect(instruction(page)).toBeFocused();
  await instruction(page).fill("A storm breaks");
  await page.getByText("Advanced", { exact: true }).click();
  for (const [name, value] of [
    ["Chance per reply in percent", "100"],
    ["Quiet afterwards in replies", "1"],
  ] as const) {
    await page.getByRole("textbox", { name }).fill(value);
    await page.getByRole("textbox", { name }).press("Tab");
  }
  await expect
    .poll(async () => storedEvents(request), { timeout: 15_000 })
    .toMatchObject([{ text: "A storm breaks", chance: 100, cooldown: 1, enabled: true }]);

  await page.goto("/");
  /** The directions one exchange sent the model. */
  const exchange = async () => {
    const line = canary("in");
    await send(page, line);
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
    const [record] = await upstreamRecords(line);
    return record?.messages.filter(({ content }) => content.startsWith(EVENT_DIRECTION.lead));
  };
  expect(await exchange()).toMatchObject([
    { content: expect.stringContaining("A storm breaks."), role: "system" },
  ]);
  // The chat shows nothing of it; the inspector does.
  await expect(page.locator("[data-message]").getByText("A storm breaks")).toHaveCount(0);
  await headerAction(page, "Prompt");
  const prompt = page.getByRole("dialog", { name: "Prompt" });
  await prompt.getByRole("button", { name: /Chat history/ }).click();
  await expect(prompt.getByText("Event", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(prompt).toHaveCount(0);
  expect(await exchange()).toEqual([]);
  expect(await exchange()).toHaveLength(1);

  await openEvents(page);
  await page.getByRole("button", { name: "A storm breaks", exact: true }).click();
  await page.getByRole("button", { name: "Delete event" }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toBeFocused();
  expect(await storedEvents(request)).toEqual([]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: "A storm breaks", exact: true })).toBeFocused();
  expect(await storedEvents(request)).toMatchObject([{ text: "A storm breaks", cooldown: 1 }]);
});

test("closing the chat's Events saves the last edit, and asks when it cannot", async ({
  page,
  request,
}) => {
  await createEventViaApi(request, "The door opens.");
  await page.goto("/");
  const open = page.getByRole("button", { name: "Events", exact: true });
  const sheet = page.getByRole("dialog", { name: "Events", exact: true });
  await open.click();
  await sheet.getByRole("button", { name: "The door opens.", exact: true }).click();
  await instruction(sheet).fill("The door opens slowly.");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  expect((await storedEvents(request))[0]?.text).toBe("The door opens slowly.");

  await page.route("**/api/events/*", (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.fallback(),
  );
  await open.click();
  await sheet.getByRole("button", { name: "The door opens slowly.", exact: true }).click();
  await instruction(sheet).fill("The door slams.");
  await page.keyboard.press("Escape");
  const warning = page.getByRole("alertdialog", { name: "Leave without saving?" });
  await warning.getByRole("button", { name: "Stay" }).click();
  await expect(instruction(sheet)).toHaveValue("The door slams.");
});

test("a new event on a phone and an open one on the Lorebooks screen fit and pass axe", async ({
  page,
  request,
}) => {
  const check = async () => {
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  };
  // The phone's chat menu goes straight to a new event.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "New event", exact: true }).click();
  await expect(
    instruction(page.getByRole("dialog", { name: "Events", exact: true })),
  ).toBeFocused();
  await check();

  await createEventViaApi(
    request,
    "The harbour lantern dims as the keeper crosses the reading room, then brightens when they open the northern window and hear footsteps on the quay.",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await openEvents(page);
  await page.getByRole("button", { name: /^The harbour lantern/ }).click();
  await expect(instruction(page)).toBeVisible();
  await check();
});
