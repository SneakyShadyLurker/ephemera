import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { chooseModel, lastReply, send, turns, upstreamRecords } from "./support/chat.ts";
import { comfyScope, createCard } from "./support/creator.ts";
import { mark, ownerDescription } from "./support/creator-fixtures.ts";
import { patchSettings } from "./support/entities.ts";
import { appServer, CREATOR_RESTART, canary, E2E_DIR, RESTART_PORT } from "./support/env.ts";
import { stopServer } from "./support/own-server.ts";
import {
  expectBackForwardRestoresNothing,
  expectFieldsClean,
  expectHopClean,
  expectNoPageFaults,
  expectProfileClean,
  expectStorageEmpty,
  expectUrlsClean,
  openProfile,
  recordClass,
} from "./support/retention.ts";
import { expect, test } from "./support/test.ts";
import type { MockModel } from "./support/upstream.ts";

/**
 * The restart rows of the retention matrix (e2e/retention-matrix.ts): a
 * server of the test's own goes, in order or killed, while one tab reads a
 * reply, one has a card written and one has portraits painted. What it held
 * lived in that process alone. Its files and log are scanned here, the
 * repository by e2e/server-writes.check.ts.
 */
for (const [signal, server] of [
  ["SIGTERM", appServer(RESTART_PORT, `${E2E_DIR}restart/`)],
  ["SIGKILL", CREATOR_RESTART],
] as const) {
  test(`retention: a server restart by ${signal}`, async ({
    browserName,
    ownServer,
    playwright,
    user,
  }) => {
    test.setTimeout(120_000);
    await rm(server.dir, { recursive: true, force: true });
    await mkdir(server.tmp, { recursive: true });
    await mkdir(server.home, { recursive: true });
    const log = createWriteStream(server.log, { flags: "a" });
    const first = await ownServer(server, log);
    const comfy = await comfyScope({ mode: "plain", stall: true });
    const profile = await openProfile(playwright[browserName], server.origin, user);
    const { context, page: chat } = profile;
    try {
      await patchSettings(context.request, { comfyuiBaseUrl: comfy.address }, server.origin);
      const [painter, writer] = [await context.newPage(), await context.newPage()];
      const line = canary("rst");
      /** The reply arrived but stays open, so an orderly stop cannot finish it. */
      const chatting = async () => {
        await chat.goto("/");
        await chooseModel(chat, "mock-stall");
        await send(chat, line);
        await expect(lastReply(chat)).toContainText(line);
      };
      /** A card whose text has begun to arrive. */
      const writing = async (page: Page, model: MockModel) => {
        const base = canary("crrst");
        await createCard(page, { kind: "subject", description: ownerDescription(base), model });
        await expect(page.locator("main")).toContainText(mark(base, "card"));
        expect(await upstreamRecords(mark(base, "desc"))).toHaveLength(1);
        return base;
      };
      const painting = async () => {
        const base = await writing(painter, "mock-fast");
        await expect
          .poll(() => comfy.state(mark(base, "prompt")))
          .toMatchObject({ containing: 1, running: true });
      };
      await Promise.all([chatting(), painting()]);
      // An orderly stop lets a card's text finish.
      if (signal === "SIGKILL") await writing(writer, "mock-slow");
      await recordClass("rst");
      await recordClass("crrst");

      await stopServer(first, signal);
      await expect(lastReply(chat)).toContainText("Connection lost. Reconnecting.");
      await expect(painter.locator("main")).toContainText("Portraits unavailable.");
      if (signal === "SIGTERM") {
        // The stop ended the run and waited for its cleanup: ComfyUI holds nothing of it.
        await comfy.expectClean();
        expect((await comfy.state()).interrupted).toBe(1);
      } else {
        await expect(writer.locator("main")).toContainText("The model stopped before the card");
        // PRINCIPLES.md 1, ComfyUI: a plain instance keeps the prompt of a run whose client
        // was killed until it restarts. The stated residual risk, shown rather than hidden.
        expect(await comfy.state()).toMatchObject({ clean: false, running: true });
      }
      // The server that comes back holds no reply; the chat stays in the tab.
      const second = await ownServer(server, log);
      await expect(lastReply(chat)).toHaveAttribute("data-status", "failed", { timeout: 30_000 });
      await expect(turns(chat).filter({ hasText: line })).toHaveCount(2);

      for (const page of signal === "SIGKILL" ? [chat, painter, writer] : [chat, painter]) {
        await expectStorageEmpty(page);
        await expectUrlsClean(page);
        await expectBackForwardRestoresNothing(page, page === chat ? undefined : expectFieldsClean);
      }
      await context.close();
      expectNoPageFaults(profile);
      await expectProfileClean(profile.dir);
      await stopServer(second, "SIGTERM");
      await new Promise<void>((resolve) => log.end(resolve));
      for (const hop of ["S-data", "S-tmp", "S-log", "S-home"] as const)
        await expectHopClean(hop, [server]);
      // Both starts were captured.
      expect((await readFile(server.log, "utf8")).split('"event":"listening"')).toHaveLength(3);
    } finally {
      await context.close();
      log.end();
      await rm(profile.dir, { recursive: true, force: true });
      await comfy.remove();
    }
  });
}
