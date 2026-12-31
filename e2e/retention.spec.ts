import type { Page } from "@playwright/test";
import { defaultPromptPreset } from "../packages/core/src/preset/prompt.ts";
import {
  chooseModel,
  clearChat,
  expectUpstreamAborted,
  headerAction,
  lastReply,
  moreAction,
  openChat,
  replyActions,
  send,
  setPageHidden,
  severableReplies,
  turns,
  upstreamRecords,
} from "./support/chat.ts";
import {
  createCharacterViaApi,
  createEventViaApi,
  createLorebookViaApi,
  createPersonaViaApi,
  createPresetViaApi,
  linkLorebookViaApi,
  loreEntry,
  patchSettings,
  setLorebookViaApi,
} from "./support/entities.ts";
import { CANARY_MARKER, canary } from "./support/env.ts";
import {
  chatWith,
  expectChatEmpty,
  expectPageWithout,
  journey,
  previewCarrying,
  recordClass,
} from "./support/retention.ts";
import { notice, sendExpired, signInThroughPortal } from "./support/signin.ts";
import { expect, test, unsafe } from "./support/test.ts";
import { MOCK_SLOW_REPEATS } from "./support/upstream.ts";
import { letPass } from "./support/waits.ts";

/** The chat's rows of the retention matrix (e2e/retention-matrix.ts). */

// The oversized row sends a 9 MiB request, which a trace would keep.
test.use({ trace: "off" });

const composer = (page: Page) => page.getByLabel("Message", { exact: true });
const lastUser = (page: Page) => page.locator('[data-message][data-role="user"]').last();
const inspector = (page: Page) => page.getByRole("dialog", { name: "Prompt" });
async function closeInspector(page: Page) {
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
}
const replied = (page: Page, status = "complete") =>
  expect(lastReply(page)).toHaveAttribute("data-status", status, { timeout: 30_000 });
/** The tab's next generation request. */
const generation = (page: Page) =>
  page.waitForRequest((request) => new URL(request.url()).pathname === "/api/chat");
/** A key that matches the canaries of `label`: book data, so it holds none itself. */
const keyFor = (label: string) => `/${CANARY_MARKER.slice(0, 4)}\\w+-${label}-\\w+/`;

journey("a chat that is left", async ({ leave, nowhere, offBrowser, page, request, row }) => {
  const id = await createCharacterViaApi(request, "Retention", { firstMessage: "Welcome in." });
  const note = "Keep the lamp lit.";
  const entry = (content: string) => ({
    entries: [loreEntry({ comment: "Lore", keys: [keyFor("lore")], content })],
  });
  await setLorebookViaApi(request, id, entry("Lore of the card."));
  const { revision } = await (await request.get(`/api/characters/${id}`)).json();
  const noted = await request.patch(`/api/characters/${id}`, {
    headers: unsafe(),
    data: { characterNote: { prompt: note, depth: 0, role: "system" }, revision },
  });
  expect(noted.status()).toBe(200);
  const book = await createLorebookViaApi(request, "Library", entry("Lore of the library."));
  await linkLorebookViaApi(request, book, id);
  await patchSettings(request, { personaId: await createPersonaViaApi(request, "Visitor") });
  await chatWith(page, request, id);

  const said = canary("in");
  const lore = canary("lore");
  const others = ["cnote", "prompt", "swipe", "bf"].map(canary).join(" ");
  const line = `${said} ${lore} ${others}`;
  await row("in", async () => {
    await send(page, line);
    await expect(lastUser(page)).toContainText(line);
    await replied(page);
    expect(await upstreamRecords(line)).toHaveLength(1);
  });
  const [record] = await upstreamRecords(line);
  // The chat's cache affinity id reaches the upstream and is no content, so it is looked for by value.
  const affinity = record?.affinity ?? "";
  expect(affinity).toMatch(/^[0-9a-f-]{36}$/);
  offBrowser.push(affinity);
  nowhere.affinity = [affinity];

  await row("out", () =>
    expect(lastReply(page)).toContainText(`Reply: ${said.replace("-in-", "-out-")}`),
  );
  await row("think", async () => {
    await lastReply(page).locator("summary").click();
    await expect(lastReply(page)).toContainText(said.replace("-in-", "-think-"));
  });
  await row("cnote", async () => {
    // Depth 0: the note follows the line sent.
    expect(record?.messages.slice(-2)).toEqual([
      expect.objectContaining({ role: "user", content: line }),
      expect.objectContaining({ role: "system", content: note }),
    ]);
  });
  await row("lore", async () => {
    const prompt = JSON.stringify(record?.messages);
    expect(prompt).toContain("Lore of the card.");
    expect(prompt).toContain("Lore of the library.");
    await headerAction(page, "Prompt");
    const sent = inspector(page).getByRole("list", { name: "Lorebook entries sent" });
    await expect(sent.getByRole("listitem").filter({ hasText: `matched ${lore}` })).toHaveCount(2);
    // To the library book and back with the chat open.
    await inspector(page).getByRole("link", { name: "Library: edit Lore" }).click();
    await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Lore");
    await page.goBack();
    await expect(lastReply(page)).toContainText(lore);
    await closeInspector(page);
  });
  await row("prompt", async () => {
    const draft = canary("prompt");
    await composer(page).fill(draft);
    await headerAction(page, "Prompt");
    const history = inspector(page).getByRole("button", { name: /Chat history/ });
    await expect(inspector(page)).toContainText("Sent to mock-fast");
    await history.click();
    await expect(inspector(page).getByText(line, { exact: true })).toBeVisible();
    await inspector(page)
      .getByRole("radio", { name: "Preview" })
      .or(inspector(page).getByRole("button", { name: "Preview" }))
      .click();
    await expect(inspector(page)).toContainText("Preview for mock-fast.");
    await history.click();
    await expect(inspector(page).getByText(draft, { exact: true })).toBeVisible();
    await closeInspector(page);
    await composer(page).fill("");
  });
  await row("swipe", async () => {
    await replyActions(page).getByRole("button", { name: "New reply" }).click();
    await expect(replyActions(page)).toContainText("2 / 2");
    await replied(page);
    await expect(lastReply(page)).toContainText(/-swipe-/);
  });
  await row("cont", async () => {
    await replyActions(page).getByRole("button", { name: "Continue" }).click();
    await expect(lastReply(page)).toContainText(said.replace("-in-", "-cont-"));
    await replied(page);
  });
  await row("imp", async () => {
    await page.getByRole("button", { name: "Write for me" }).click();
    await expect(composer(page)).toHaveValue(new RegExp(said.replace("-in-", "-imp-")));
    await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
  });
  await row("draft", async () => {
    const draft = canary("draft");
    const previewed = previewCarrying(page, draft);
    await composer(page).fill(draft);
    await previewed;
    await expect(composer(page)).toHaveValue(draft);
  });
  await row("edit", async () => {
    const edit = canary("edit");
    await moreAction(page, lastUser(page), "Edit");
    await page.getByRole("textbox", { name: "Edit your message" }).fill(edit);
    const previewed = previewCarrying(page, edit);
    await page.keyboard.press("Control+Enter");
    await expect(lastUser(page)).toContainText(edit);
    await previewed;
    // A deletion keeps the turn for Undo, in memory only.
    await moreAction(page, lastUser(page), "Delete");
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  });
  await row("bf", async () => {
    await expect(lastReply(page)).toContainText(/-bf-/);
    await leave();
  });
});

journey("what a chat keeps beside its messages", async ({ page, request, row }) => {
  const lore = "Lore that stays a while.";
  const libraryLore = "Library lore that stays a while.";
  const sticky = (content: string) => ({
    entries: [loreEntry({ keys: [keyFor("timed")], content, settings: { sticky: 6 } })],
  });
  const id = await createCharacterViaApi(request, "Keeper", { firstMessage: "Welcome in." });
  await setLorebookViaApi(request, id, sticky(lore));
  await linkLorebookViaApi(
    request,
    await createLorebookViaApi(request, "Library", sticky(libraryLore)),
    id,
  );
  // The templates are the owner's data and persist; what they expand to is chat content.
  await createEventViaApi(request, "Keep {{lastUserMessage}} in mind", { cooldown: 1_000 });
  const preset = defaultPromptPreset();
  preset.blocks.unshift({
    kind: "custom",
    id: crypto.randomUUID(),
    name: "Variables",
    role: "system",
    enabled: true,
    depth: null,
    content: "LOCAL=[{{getvar::kept}}] GLOBAL=[{{getglobalvar::kept}}]",
  });
  const promptPresetId = await createPresetViaApi(request, "prompt", { ...preset, name: "Kept" });
  await patchSettings(request, { promptPresetId });

  /** Sends `line`; `mark` in it finds what the tab's request carried and what the model was sent. */
  const exchange = async (line: string, mark = line) => {
    const sent = generation(page);
    await send(page, line);
    await replied(page);
    const [record] = await upstreamRecords(mark);
    return {
      carried: (await sent).postDataJSON() as Record<string, unknown>,
      prompt: record?.messages.map(({ content }) => content).join("\n") ?? "",
    };
  };
  /** The state exists: a second message without canaries carries it and still shows it. */
  const start = async () => {
    const [timed, event, local, global] = [
      canary("timed"),
      canary("event"),
      canary("macro"),
      canary("macro"),
    ] as const;
    const mark = `${timed} ${event}`;
    const line = `{{setvar::kept::${local}}}{{setglobalvar::kept::${global}}}${mark}`;
    const previewed = previewCarrying(page, timed);
    await composer(page).fill(line);
    await previewed;
    const first = await exchange(line, mark);
    // The preview evaluated a copy: the send after it carries no state of it.
    expect(first.carried.lorebookState ?? first.carried.eventsState).toBeUndefined();
    const again = await exchange(`Still here ${crypto.randomUUID()}`);
    for (const { prompt } of [first, again]) {
      expect(prompt).toContain(lore);
      expect(prompt).toContain(libraryLore);
      expect(prompt).toContain(`LOCAL=[${local}] GLOBAL=[${global}]`);
    }
    expect(first.prompt).toContain(`Keep ${mark} in mind`);
    expect(again.prompt).not.toContain("in mind. Work it into the scene");
    expect(again.carried.lorebookState).toBeDefined();
    expect(again.carried.eventsState).toBeDefined();
    return again.carried.cacheKey;
  };
  /** Numbers and ids are no text a scan could find, so their absence shows in what is sent next. */
  const expectForgotten = async (before: unknown) => {
    await expectChatEmpty(page);
    const { carried, prompt } = await exchange(`Nothing kept ${crypto.randomUUID()}`);
    expect(carried.lorebookState ?? carried.eventsState).toBeUndefined();
    expect(prompt).toContain("LOCAL=[] GLOBAL=[]");
    expect(prompt).not.toContain("stays a while");
    expect(prompt).not.toContain(CANARY_MARKER);
    expect(carried.cacheKey).not.toBe(before);
  };

  await chatWith(page, request, id);
  let before: unknown;
  await row(["timed", "event", "macro"], async () => {
    before = await start();
  });
  await test.step("Clear forgets it", async () => {
    await clearChat(page);
    await expectForgotten(before);
  });
  await chatWith(page, request, id);
  await row("reload", async () => {
    before = await start();
    const line = canary("reload");
    await exchange(line);
    await expect(lastReply(page)).toContainText(line);
    await composer(page).fill(canary("reload"));
    await page.reload();
    await expectChatEmpty(page);
    await expectPageWithout(page);
    await expect(page.locator("[data-message][data-greeting]")).toHaveCount(1);
    await expectForgotten(before);
  });
  await chatWith(page, request, id);
  await test.step("pagehide forgets it", async () => {
    before = await start();
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
    );
    await expectForgotten(before);
  });
});

journey("a reply that is refused, fails, stops or is cleared", async ({ leave, page, row }) => {
  await openChat(page, "mock-fold");
  await row("big", async () => {
    // A request over the 8 MiB chat body limit, sent by the page: answered 413, without echo.
    const oversized = canary("big");
    const sent = generation(page);
    const answer = await page.evaluate(async (text) => {
      const content = `${text} ${"x".repeat(9 * 1024 * 1024)}`;
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "mock-fast", messages: [{ role: "user", content }] }),
      });
      return { status: response.status, body: await response.text() };
    }, oversized);
    expect((await sent).postDataBuffer()?.includes(oversized)).toBe(true);
    expect(answer).toEqual({ status: 413, body: JSON.stringify({ error: "payload_too_large" }) });
    // A message past the model's window: refused before anything goes upstream.
    const long = canary("big");
    await send(page, `${long} ${"word ".repeat(20_000)}`);
    await expect(lastUser(page)).toContainText(long);
    await expect(lastReply(page)).toContainText("don't fit the model's context window");
    expect(await upstreamRecords(long)).toEqual([]);
  });
  await leave({ model: "mock-error" });
  await row("err", async () => {
    // The mock's error body echoes the prompt; the app must not pass it on anywhere.
    const line = canary("err");
    await send(page, line);
    await expect(lastUser(page)).toContainText(line);
    await replied(page, "failed");
    expect(await upstreamRecords(line)).toHaveLength(1);
  });
  await chooseModel(page, "mock-slow");
  await row("stop", async () => {
    const line = canary("stop");
    await send(page, line);
    await expect(lastReply(page)).toContainText(line);
    await page.getByRole("button", { name: "Stop" }).click();
    await replied(page, "stopped");
    await expect(lastReply(page)).toContainText(line);
    await expectUpstreamAborted(line);
  });
  await leave();

  await row("clear", async () => {
    const line = canary("clear");
    await send(page, line);
    await expect(lastReply(page)).toContainText(line);
    await clearChat(page);
    await expect(turns(page)).toHaveCount(0);
    await expectUpstreamAborted(line);
    // A late chunk of the aborted stream must not bring the reply back.
    await letPass(500);
    await expectChatEmpty(page);
    await expectPageWithout(page);
  });
});

journey("a reply whose connection or sign-in is lost", async ({ context, page, row }) => {
  await openChat(page, "mock-slow");
  await row("drop", async () => {
    const sever = await severableReplies(page);
    /** The tab's asking for its reply does not reach the server. */
    const unreachable = () =>
      page.route("**/api/chat/resume", (route) => route.abort("internetdisconnected"));
    // A phone that switches apps mid-reply: the page is hidden and its connection is cut.
    const away = canary("drop");
    const sent = generation(page);
    await send(page, away);
    const { streamId } = (await sent).postDataJSON() as { streamId: string };
    await expect(lastReply(page)).toContainText(away);
    await unreachable();
    await setPageHidden(page, true);
    await sever("break");
    // The server writes the reply to its end meanwhile; back in the app the rest arrives, once.
    await expect.poll(async () => (await upstreamRecords(away))[0]?.completed).toBe(true);
    await replied(page, "streaming");
    await page.unroute("**/api/chat/resume");
    await setPageHidden(page, false);
    await replied(page);
    await expect(lastReply(page).locator("[data-prose]")).toHaveText(
      `Reply: ${away}${" more".repeat(MOCK_SLOW_REPEATS)}`,
    );
    // Read to its end, the reply is forgotten: nothing answers for its stream any more.
    const held = () =>
      page.evaluate(async (id) => {
        const response = await fetch("/api/chat/resume", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ streamId: id, offset: 0 }),
        });
        return response.status;
      }, streamId);
    await expect.poll(held).toBe(404);

    // Stop while reconnecting ends the reply on the server too.
    const stopped = canary("drop");
    await send(page, stopped);
    await expect(lastReply(page)).toContainText(stopped);
    await unreachable();
    await sever("break");
    await expect(lastReply(page)).toContainText("Connection lost. Reconnecting.");
    await page.getByRole("button", { name: "Stop" }).click();
    await replied(page, "stopped");
    await expectUpstreamAborted(stopped);
    await page.unroute("**/api/chat/resume");
  });
  await chooseModel(page, "mock-fast");
  await row("expiry", async () => {
    const line = canary("expiry");
    const routes = await sendExpired(page, context, line);
    await replied(page, "waiting");
    await expect(notice(page)).toContainText("Your sign-in has expired");
    await composer(page).fill(canary("expiry"));
    await signInThroughPortal(page, context);
    await replied(page);
    await expect(lastReply(page)).toContainText(line);
    expect(routes.chat()).toBe(1);
    expect(await upstreamRecords(line)).toHaveLength(1);
  });
});

test("retention: malformed requests are refused without an echo", async ({ request }) => {
  // Server hops only: a malformed request never comes from the page.
  for (const path of ["/api/chat", "/api/chat/preview"]) {
    for (const [type, body, status] of [
      ["application/json", `{"model":"mock-fast","messages":[{"content":"${canary("bad")}"`, 400],
      ["application/json", JSON.stringify({ model: 42, messages: canary("bad") }), 400],
      ["text/plain", canary("bad"), 415],
    ] as const) {
      const response = await request.post(path, {
        headers: { ...unsafe(), "Content-Type": type },
        data: body,
      });
      expect(response.status()).toBe(status);
      expect(await response.text()).not.toContain(CANARY_MARKER);
    }
  }
  await recordClass("bad");
});
