import type { Page } from "@playwright/test";
import { uniqueName } from "./support/cards.ts";
import { lastReply, openChat, send, turns, upstreamRecords } from "./support/chat.ts";
import { portraitPng } from "./support/creator-fixtures.ts";
import {
  createCharacterViaApi,
  expectNoOverflow,
  FORM_FACTORS,
  patchSettings,
  readSettings,
  saved,
  seriousAxeViolations,
  setPortraitViaApi,
} from "./support/entities.ts";
import { APP_SERVER, boundHeaders, canary, freshUser, swagHeaders } from "./support/env.ts";
import { expire, notice, sendExpired, signInThroughPortal } from "./support/signin.ts";
import { appOrigin, expect, test } from "./support/test.ts";
import { codeArrived } from "./support/waits.ts";

/*
 * What a tab does when its session or the server's build changes under it
 * (PRINCIPLES.md 2): the chat lives in the tab alone, so nothing may reload
 * it. The expired session answers as SWAG does, with a mock portal on another
 * origin (e2e/support/signin.ts).
 */

/** Marks the document, so a reload shows; answers whether it is still the same one. */
async function sameDocument(page: Page) {
  await page.evaluate(() => Object.assign(window, { kept: true }));
  return () => page.evaluate(() => "kept" in window);
}
const main = (page: Page) => page.getByRole("navigation", { name: "Main" });

test("a message sent into an expired session waits, and goes out once when the session is back", async ({
  page,
  context,
}) => {
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await codeArrived(page);
  const kept = await sameDocument(page);

  const line = canary("in");
  const routes = await sendExpired(page, context, line);
  await expect(lastReply(page)).toHaveAttribute("data-status", "waiting");
  await expect(notice(page)).toContainText("Your message is kept");
  for (const { width, height, scheme } of [FORM_FACTORS[0], FORM_FACTORS[2]]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  }
  // The other screens still open, and the chat and a new draft are there on the way back.
  const message = page.getByLabel("Message", { exact: true });
  const draft = canary("draft");
  await message.fill(draft);
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  for (const name of ["Characters", "Settings"]) {
    await main(page).getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  }
  await main(page).getByRole("link", { name: "Chat" }).click();

  await signInThroughPortal(page, context);
  await expect(notice(page)).toContainText("Your message was sent");
  await expect(lastReply(page)).toContainText(line.replace("-in-", "-out-"));
  expect(routes.chat()).toBe(1);
  expect(await upstreamRecords(line)).toHaveLength(1);
  await expect(turns(page)).toHaveCount(4);
  await expect(message).toHaveValue(draft);
  expect(await kept()).toBe(true);
});

test("edits made while signed out are saved once the session is back, and an export stays in the tab", async ({
  page,
  context,
  request,
}) => {
  const id = await createCharacterViaApi(request, uniqueName("Signed out"));
  await page.goto(`/characters/${id}`);
  await saved(page);
  await codeArrived(page);
  const kept = await sameDocument(page);
  await expire(context);
  const description = "Written while signed out.";
  await page.getByRole("textbox", { name: "Description" }).fill(description);
  await expect(notice(page)).toContainText("Your edits are kept in this tab");
  const exportJson = async () => {
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Export as JSON" }).click();
  };
  await exportJson();
  await expect(page.locator("header").getByText("Not saved: signed out")).toBeVisible();

  await signInThroughPortal(page, context);
  await expect(notice(page)).toContainText("Your edits are saved.");
  const stored = await request.get(`/api/characters/${id}`);
  expect((await stored.json()).card.description).toBe(description);
  const download = page.waitForEvent("download");
  await exportJson();
  await download;
  expect(await kept()).toBe(true);
});

test("after a deploy, a screen whose code is gone keeps the chat until the owner reloads", async ({
  page,
  context,
}) => {
  // The Settings screen's chunk is the one with its copy; its name changes with every build.
  let gone = true;
  await context.route(`${APP_SERVER.origin}/assets/settings-*.js`, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (gone && body.includes("Starting a chat")) return route.abort();
    return route.fulfill({ response, body });
  });
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  const kept = await sameDocument(page);
  await context.route(`${APP_SERVER.origin}/api/characters`, async (route) => {
    const response = await route.fetch();
    const headers = { ...response.headers(), "x-ephemera-build": "a-later-build" };
    return route.fulfill({ response, headers });
  });
  const update = page.locator("[data-update-notice]");
  await expect(update).toHaveCount(0);
  await main(page).getByRole("link", { name: "Characters" }).click();
  await expect(update.getByRole("button", { name: "Reload" })).toBeVisible();

  await main(page).getByRole("link", { name: "Settings" }).click();
  const reload = page.getByRole("button", { name: "Reload and end the chat" });
  await expect(reload).toBeVisible();
  // The unload guard asks first; refusing it keeps the chat.
  page.once("dialog", (dialog) => dialog.dismiss());
  await reload.click();
  await page.getByRole("link", { name: "Back to the story" }).click();
  await expect(turns(page)).toHaveCount(2);
  expect(await kept()).toBe(true);

  await main(page).getByRole("link", { name: "Settings" }).click();
  gone = false;
  page.once("dialog", (dialog) => dialog.accept());
  await reload.click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  expect(await kept()).toBe(false);
});

test("a tab whose browser signs in as someone else sends nothing and reloads as them", async ({
  page,
  context,
  playwright,
}) => {
  const [first, second] = [freshUser(), freshUser()];
  const as = (user: string) =>
    playwright.request.newContext({ baseURL: appOrigin(), extraHTTPHeaders: boundHeaders(user) });
  const [asFirst, asSecond] = [await as(first), await as(second)];
  try {
    const name = uniqueName("Theirs");
    const characterId = await createCharacterViaApi(asFirst, name, { firstMessage: "She waves." });
    await setPortraitViaApi(asFirst, characterId, portraitPng(name));
    await patchSettings(asFirst, { model: "mock-fast", characterId });
    // SWAG's headers alone: the tab's own binding goes out as it is.
    await context.setExtraHTTPHeaders(swagHeaders(first));
    await page.goto("/characters");
    const portrait = page.locator(`[data-character="${characterId}"] img`);
    await expect(portrait).toHaveJSProperty("complete", true);
    const src = (await portrait.getAttribute("src")) ?? "";
    await main(page).getByRole("link", { name: "Chat" }).click();
    await expect(page.getByText("She waves.")).toBeVisible();

    // No dialog may hold the reload up: the chat is the other user's.
    page.on("dialog", () => expect.soft("a dialog").toBe("none"));
    const line = canary("in");
    const message = page.getByLabel("Message", { exact: true });
    // The draft's preview goes out as the first user, so the send is what meets the second.
    const previewed = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/chat/preview") &&
        (response.request().postData() ?? "").includes(line) &&
        response.ok(),
    );
    await message.fill(line);
    await previewed;
    await context.setExtraHTTPHeaders(swagHeaders(second));
    await message.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-user", second);
    await expect(message).toHaveValue("");
    await expect(turns(page)).toHaveCount(0);
    await expect(page.getByText(name)).toHaveCount(0);
    expect(await upstreamRecords(line)).toEqual([]);
    expect(await readSettings(asSecond)).toMatchObject({ characterId: null, model: null });

    // The browser's cache holds the first user's portrait, and asks the server before showing it.
    const shown = await page.evaluate(
      (url) =>
        new Promise<string>((resolve) => {
          const image = new Image();
          image.onload = () => resolve("shown");
          image.onerror = () => resolve("refused");
          image.src = url;
        }),
      src,
    );
    expect(shown).toBe("refused");
  } finally {
    await asFirst.dispose();
    await asSecond.dispose();
  }
});
