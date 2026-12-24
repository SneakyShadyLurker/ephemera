import { expect, type Locator, type Page } from "@playwright/test";
import { choose, closeSession, openSession, patchSettings } from "./entities.ts";
import { UPSTREAM_PORT } from "./env.ts";
import type { MockCall, MockModel, UpstreamRecordView } from "./upstream.ts";

/** Chooses the model in Session; a Session sheet is closed again, a docked panel stays. */
export async function chooseModel(page: Page, model: MockModel) {
  await openSession(page);
  await choose(page, "Model", model);
  await closeSession(page);
}

/**
 * Confirming the dialogs that close a chat without remembering its ending:
 * the one action they have, or, while they offer to remember the ending
 * (memory on, its ending unremembered), the way out without it.
 */
const START_WITHOUT_REMEMBERING = /^Start new (chat|without remembering)$/;
const CLEAR_WITHOUT_REMEMBERING = /^Clear( without remembering)?$/;

/** Session's Character row, which opens the gallery. */
export const characterRow = (page: Page) =>
  page.getByRole("link", { name: /^Character .+ (Change|Choose)$/ });

/** A gallery card's button that starts the chat: Continue once the character has a story, else Chat. */
export const chatButton = (page: Page, name: string) =>
  page
    .getByRole("button", { name: `Chat with ${name}`, exact: true })
    .or(page.getByRole("button", { name: `Continue with ${name}`, exact: true }));

/** The row under a gallery card's name: its caption and its Edit. */
export const captionRow = (page: Page, name: string) =>
  page.getByRole("link", { name: `Edit ${name}`, exact: true }).locator("..");

/**
 * Chooses the chat's character as the owner does: Session's Character row
 * opens the gallery, where the card's Chat or Continue starts the chat; "Remove character" is
 * Session's own action. `confirm` answers the "Start a new chat" question that
 * a non-empty chat asks; leave it out when none is expected. Declined, the
 * owner goes back to the chat from the gallery.
 */
export async function chooseCharacter(
  page: Page,
  name: string,
  { confirm }: { confirm?: boolean } = {},
) {
  await openSession(page);
  const none = name === "No character";
  if (none) {
    await page.getByRole("button", { name: "Remove character", exact: true }).click();
  } else {
    await characterRow(page).click();
    await chatButton(page, name).click();
  }
  if (confirm !== undefined) {
    const dialog = page.getByRole("alertdialog", { name: /^Start a new chat/ });
    await dialog
      .getByRole("button", { name: confirm ? START_WITHOUT_REMEMBERING : "Keep chatting" })
      .click();
    await expect(dialog).toHaveCount(0);
    if (!confirm && !none) await page.goBack();
  }
  await page.waitForURL((url) => url.pathname === "/");
  await closeSession(page);
}

/**
 * Opens the chat with `model`. The test's user is its own, so the other
 * choices are the seeded baseline's until the test changes them.
 */
export async function openChat(page: Page, model: MockModel) {
  await patchSettings(page.request, { model });
  const settingsReady = page.waitForResponse(async (response) => {
    if (
      response.frame() !== page.mainFrame() ||
      new URL(response.url()).pathname !== "/api/settings" ||
      response.request().method() !== "GET" ||
      !response.ok()
    ) {
      return false;
    }
    const body = (await response.json().catch(() => null)) as {
      settings?: { model?: string | null };
    } | null;
    return body?.settings?.model === model;
  });
  await page.goto("/");
  await settingsReady;
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  await expect(
    page.locator("[data-model-notice]").filter({ hasText: "Choose a model to begin" }),
  ).toHaveCount(0);
  await expect(page.locator("[data-model-notice]")).toHaveCount(model === "mock-nowindow" ? 1 : 0);
  // Wait one frame after the settings payload and notice check so React state has committed `model`.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

export async function send(page: Page, text: string) {
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.getByLabel("Message", { exact: true }).press("Enter");
}

/**
 * Lets a test take away the connection a chat reply streams over, as a phone
 * does when it suspends its browser. `break` fails the page's read and
 * cancels the request; `stall` leaves the connection open and silent, the
 * way a phone can hand it back without an error. Either way the server may
 * still be writing. Called once the page is open; a navigation undoes it.
 */
export async function severableReplies(
  page: Page,
): Promise<(how: "break" | "stall") => Promise<void>> {
  await page.evaluate(() => {
    const hooks = window as unknown as { __severReply?: (how: "break" | "stall") => void };
    const real = window.fetch;
    const severable = async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await real(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname !== "/api/chat" || response.body === null) return response;
      const reader = response.body.getReader();
      let severed = false;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          hooks.__severReply = (how) => {
            severed = true;
            if (how === "stall") return;
            controller.error(new TypeError("Load failed"));
            void reader.cancel();
          };
        },
        async pull(controller) {
          const { done, value } = await reader.read();
          // Severed, nothing more is passed on: a stalled read stays open for good.
          if (severed) return;
          if (done) controller.close();
          else controller.enqueue(value);
        },
        cancel: (reason) => reader.cancel(reason),
      });
      return new Response(body, response);
    };
    window.fetch = Object.assign(severable, real);
  });
  return (how) =>
    page.evaluate(
      (mode) =>
        (window as unknown as { __severReply?: (how: "break" | "stall") => void }).__severReply?.(
          mode,
        ),
      how,
    );
}

/** Tells the page it was hidden or shown again, as switching apps on a phone does. */
export async function setPageHidden(page: Page, hidden: boolean) {
  await page.evaluate(
    (state) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => state === "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    },
    hidden ? "hidden" : "visible",
  );
}

export const messages = (page: Page) => page.locator("[data-message]");

/** The chat's turns without a card's greeting, which a new chat may open on. */
export const turns = (page: Page) => page.locator("[data-message]:not([data-greeting])");

export const lastReply = (page: Page) =>
  page.locator('[data-message][data-role="assistant"]').last();

/** The last reply's row: New reply, Continue, More, and the pager once there are alternates. */
export const replyActions = (page: Page) => page.locator("[data-reply-actions]");

/** The last reply's pager. */
export const replyCounter = (page: Page) =>
  replyActions(page).getByRole("group", { name: "Replies" });

/**
 * Picks `item` from a More menu: a turn's own, or the last reply's in its
 * actions row (`[data-reply-actions]`). Edit and Delete live there.
 */
export async function moreAction(page: Page, scope: Locator, item: string) {
  await scope.hover();
  await scope.getByRole("button", { name: /^More actions/ }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

/** The chat's More menu, which holds Prompt and Clear chat, and Events too on phones. */
export const chatMenuButton = (page: Page) =>
  page.getByRole("button", { name: "More", exact: true });

/** Runs one of the chat header's actions: Memory's own link, else the More menu's item. */
export async function headerAction(page: Page, name: "Clear chat" | "Prompt" | "Memory") {
  if (name === "Memory") {
    await page.locator("[data-memory-mark]").click();
    return;
  }
  await chatMenuButton(page).click();
  await page
    .getByRole("menu", { name: "Chat actions" })
    .getByRole("menuitem", { name, exact: true })
    .click();
}

/** The open chat menu holds the focus: it shows a moment before, and a key pressed then goes elsewhere. */
export const focusInChatMenu = (page: Page) =>
  expect
    .poll(() =>
      page
        .getByRole("menu", { name: "Chat actions" })
        .evaluate((menu) => menu.contains(document.activeElement)),
    )
    .toBe(true);

/** Whether the chat menu's Clear can be used now; the menu is closed again. */
export async function expectClearable(page: Page, clearable: boolean) {
  await chatMenuButton(page).click();
  const item = page.getByRole("menu", { name: "Chat actions" }).getByRole("menuitem", {
    name: "Clear chat",
    exact: true,
  });
  if (clearable) await expect(item).toBeEnabled();
  else await expect(item).toBeDisabled();
  await focusInChatMenu(page);
  await page.keyboard.press("Escape");
  await expect(item).toHaveCount(0);
}

/** Clear through its confirmation dialog, never remembering the ending. */
export async function clearChat(page: Page, confirm = true) {
  await headerAction(page, "Clear chat");
  const dialog = page.getByRole("alertdialog", { name: "Clear this chat?" });
  await dialog
    .getByRole("button", { name: confirm ? CLEAR_WITHOUT_REMEMBERING : "Keep chatting" })
    .click();
  await expect(dialog).toHaveCount(0);
}

/**
 * Sets the replies `mock-scripted` gives, in order. The queue is one for the
 * whole mock upstream, so only the serial prompt behavior spec uses it.
 */
export async function scriptReplies(replies: string[]) {
  const response = await fetch(`http://127.0.0.1:${UPSTREAM_PORT}/__script`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(replies),
  });
  expect(response.status).toBe(204);
}

/**
 * What the mock upstream saw for requests whose last user turn (a card's
 * first, a memory or keeper call's message) contains `text`: without
 * `call`, the chat's and creator's own requests only; with `call`, only
 * fixture calls of that kind (memory, chapter, opening, cast, castSheet).
 */
export async function upstreamRecords(
  text: string,
  call?: MockCall,
): Promise<UpstreamRecordView[]> {
  const query = new URLSearchParams({ contains: text, ...(call === undefined ? {} : { call }) });
  const response = await fetch(`http://127.0.0.1:${UPSTREAM_PORT}/__records?${query}`);
  return (await response.json()) as UpstreamRecordView[];
}

/** The hostile URLs the mock upstream was asked for; any entry means untrusted content reached the network. */
export async function beacons(): Promise<string[]> {
  return (await (await fetch(`http://127.0.0.1:${UPSTREAM_PORT}/__beacons`)).json()) as string[];
}

export async function expectUpstreamAborted(text: string) {
  await expect
    .poll(async () => (await upstreamRecords(text)).map((record) => record.aborted))
    .toEqual([true]);
}

/**
 * Every browser storage surface the page can see, serialized for canary
 * search. A surface the browser does not expose reads `"unverified: ..."`,
 * which no expectation of an empty surface accepts (PRINCIPLES.md 1).
 */
export async function browserStorage(page: Page) {
  return await page.evaluate(async () => {
    const unverified = (surface: string) => `unverified: ${surface} is not available`;
    /** Every entry path in the origin private file system, directories included. */
    async function opfsEntries(dir: FileSystemDirectoryHandle, prefix: string): Promise<string[]> {
      const names: string[] = [];
      const iterable = dir as FileSystemDirectoryHandle & {
        entries(): AsyncIterable<[string, FileSystemHandle]>;
      };
      for await (const [name, handle] of iterable.entries()) {
        names.push(`${prefix}${name}`);
        if (handle.kind === "directory") {
          names.push(
            ...(await opfsEntries(handle as FileSystemDirectoryHandle, `${prefix}${name}/`)),
          );
        }
      }
      return names;
    }
    const buckets = (navigator as Navigator & { storageBuckets?: { keys(): Promise<string[]> } })
      .storageBuckets;
    const navigation = (
      window as Window & {
        navigation?: { entries(): { url: string | null; getState(): unknown }[] };
      }
    ).navigation;
    return {
      localStorage: Object.entries(localStorage),
      sessionStorage: Object.entries(sessionStorage),
      indexedDB:
        "databases" in indexedDB
          ? (await indexedDB.databases()).map((db) => db.name)
          : unverified("indexedDB.databases()"),
      cookies: document.cookie,
      cacheStorage: await caches.keys(),
      serviceWorkers: (await navigator.serviceWorker.getRegistrations()).length,
      opfs:
        "getDirectory" in navigator.storage
          ? await opfsEntries(await navigator.storage.getDirectory(), "")
          : unverified("navigator.storage.getDirectory()"),
      storageBuckets:
        buckets === undefined ? unverified("navigator.storageBuckets") : await buckets.keys(),
      url: location.href,
      historyState: JSON.stringify(history.state),
      navigationEntries:
        navigation === undefined
          ? unverified("navigation.entries()")
          : navigation.entries().map((entry) => ({
              url: entry.url,
              state: JSON.stringify(entry.getState()),
            })),
      windowName: window.name,
    };
  });
}
