import {
  clearChat,
  expectClearable,
  lastReply,
  messages,
  openChat,
  replyCounter,
  send,
  upstreamRecords,
} from "./support/chat.ts";
import { APP_SERVER, canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

test("a reply is stopped with its text kept; a failed one says why and is tried again in place", async ({
  page,
}) => {
  await openChat(page, "mock-slow");
  await send(page, canary("in"));
  await expect(lastReply(page)).toContainText("Reply:");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "stopped");
  await expect(lastReply(page).locator("[data-prose]")).toContainText(/Reply:.*Stopped\./s);

  await openChat(page, "mock-fast");
  let refused = false;
  await page.route("**/api/chat", async (route) => {
    if (refused) return route.continue();
    refused = true;
    return route.abort("connectionfailed");
  });
  const line = canary("in");
  await send(page, line);
  await expect(lastReply(page)).toHaveAttribute("data-status", "failed");
  const failure = lastReply(page).getByRole("alert");
  await expect(failure).toContainText("the server couldn't be reached");
  await failure.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect(lastReply(page)).toContainText(line.replace("-in-", "-out-"));
  await expect(replyCounter(page)).toHaveCount(0);
  await expect(messages(page)).toHaveCount(2);
  expect(await upstreamRecords(line)).toHaveLength(1);
});

test("Clear and leaving ask before a chat goes; pagehide empties it at once", async ({ page }) => {
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await clearChat(page, false);
  await expect(messages(page)).toHaveCount(2);
  await clearChat(page);
  await expect(messages(page)).toHaveCount(0);
  await expectClearable(page, false);

  const composer = page.getByLabel("Message", { exact: true });
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await composer.fill(canary("draft"));
  // Counted in the event's own task: a back/forward cache snapshot taken right after it must
  // already be empty.
  const after = await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    return {
      messages: document.querySelectorAll("[data-message]").length,
      draft: document.querySelector("textarea")?.value,
    };
  });
  expect(after).toEqual({ messages: 0, draft: "" });

  await composer.fill(canary("draft"));
  const dialog = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  expect((await dialog).type()).toBe("beforeunload");
  await (await dialog).dismiss();
});

test("every response is no-store and every request stays on the app origin", async ({ page }) => {
  const requests: string[] = [];
  const responses: { url: URL; cacheControl: string | undefined; etag: string | undefined }[] = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("response", async (response) => {
    const { "cache-control": cacheControl, etag } = await response.allHeaders();
    responses.push({ url: new URL(response.url()), cacheControl, etag });
  });
  await openChat(page, "mock-fast");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect(page.locator("html")).toHaveAttribute("translate", "no");
  await expect(page.getByLabel("Message", { exact: true })).toHaveAttribute("autocomplete", "off");

  const paths = responses.map(({ url }) => url.pathname);
  expect(paths).toEqual(expect.arrayContaining(["/", "/api/models", "/api/chat"]));
  for (const kind of [".js", ".css"]) expect(paths.some((path) => path.endsWith(kind))).toBe(true);
  // The one exception (PRINCIPLES.md 1): a portrait addressed by its current version,
  // revalidated on every use against a validator bound to the requester.
  const portrait = /^\/api\/(characters|personas)\/[^/]+\/portrait\/image$/;
  for (const { url, cacheControl, etag } of responses) {
    if (portrait.test(url.pathname) && url.searchParams.has("v")) {
      expect(cacheControl, url.href).toBe("private, no-cache, no-transform");
      expect(etag, url.href).toMatch(/^"[0-9a-f]{32}"$/);
    } else expect(cacheControl, url.href).toBe("no-store, no-transform");
  }
  for (const url of requests) expect(new URL(url).origin).toBe(APP_SERVER.origin);
});
