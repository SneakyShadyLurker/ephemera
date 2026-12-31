import type { Page } from "@playwright/test";
import { clearChat, turns, upstreamRecords } from "./support/chat.ts";
import { createCharacterViaApi, patchSettings } from "./support/entities.ts";
import { CANARY_MARKER, canary } from "./support/env.ts";
import {
  exchange,
  FOLDED_LINE,
  rememberNow,
  seam,
  settledSeamLine,
  storedMemory,
} from "./support/memory.ts";
import { MEMORY_OPENING, MEMORY_OPENING_SCENE, MEMORY_TITLE } from "./support/memory-fixtures.ts";
import { chatWith, journey } from "./support/retention.ts";
import { expect } from "./support/test.ts";

/** Memory's rows of the retention matrix (e2e/retention-matrix.ts). */

const HELD_LINE = /^Remembered\. \d+ turns still sent\.$/;

/** What fills `mock-fold`'s window after a few exchanges; it holds no canary. */
const filler = () => `${crypto.randomUUID()} ${"Quiet rain fell on the old road. ".repeat(150)}`;

/** Three exchanges, the first on `line`: the newest four messages stay out, so the span to remember is that line and its reply. */
async function chatFrom(page: Page, line: string) {
  for (const text of [line, `Onward ${crypto.randomUUID()}`, `Further ${crypto.randomUUID()}`])
    await exchange(page, text);
}

journey("what memory reads", async ({ leave, nowhere, offBrowser, page, request, row, stored }) => {
  const id = await createCharacterViaApi(request, "Keeper", { firstMessage: "Welcome in." });

  await patchSettings(request, { memoryModel: "mock-error", castModel: "mock-fast" });
  await chatWith(page, request, id);
  await row("memerr", async () => {
    // The mock's error body echoes the span; the app must not pass it on anywhere.
    const line = canary("memerr");
    await chatFrom(page, line);
    await rememberNow(page);
    // The seam moves to the top of the chat, the old one leaving as it goes.
    const failed = "The memory was not written: the memory model's answer failed.";
    await expect(seam(page).filter({ hasText: failed }).first()).toBeVisible();
    expect(await upstreamRecords(line, "memory")).toHaveLength(1);
  });
  // mock-slow holds the memory answer until the caller leaves.
  await leave({ memoryModel: "mock-slow" });
  await row("memclear", async () => {
    const line = canary("memclear");
    await chatFrom(page, line);
    await rememberNow(page);
    await expect(seam(page)).toHaveAttribute("data-status", "remembering");
    await expect.poll(async () => (await upstreamRecords(line, "memory")).length).toBe(1);
    await clearChat(page);
    await expect(turns(page)).toHaveCount(0);
    await expect(seam(page)).toHaveCount(0);
    await expect
      .poll(async () => (await upstreamRecords(line, "memory"))[0])
      .toMatchObject({ aborted: true, answer: null });
  });
  expect((await storedMemory(request, id)).episodes).toEqual([]);

  await patchSettings(request, { memoryModel: "mock-fast" });
  await chatWith(page, request, id, "mock-fold");
  const line = `${canary("mem")} ${canary("memfold")} ${filler()}`.trim();
  await row("mem", async () => {
    await chatFrom(page, line);
    await rememberNow(page);
    await expect(seam(page).getByRole("status")).toHaveText(HELD_LINE);
    // The span reached the memory call, and nothing of it came back.
    const [call, ...more] = await upstreamRecords(line.slice(0, 60), "memory");
    expect(more).toEqual([]);
    expect(call?.messages.at(-1)?.content).toContain(line);
    expect(JSON.stringify(await storedMemory(request, id))).not.toContain(CANARY_MARKER);
  });
  // Positive controls: what the call wrote is the character's, in the servers' data alone.
  const { episodes, state } = await storedMemory(request, id);
  stored.summary = [episodes[0]?.summary ?? ""];
  stored.episode = [episodes[0]?.id ?? ""];
  expect(state?.opening).toBe(MEMORY_OPENING);
  stored.opening = ["{{user}} waits by the shuttered window"];

  await row("memfold", async () => {
    // Held, its turns still reach the model; then a request folds them into the story block.
    const carries = async (sent: string, text: string) =>
      (await upstreamRecords(sent.slice(0, 36)))[0]?.messages.some((message) =>
        message.content.includes(text),
      );
    const still = `Still ${crypto.randomUUID()}`;
    await exchange(page, still);
    expect(await carries(still, CANARY_MARKER)).toBe(true);
    let last = still;
    for (let sent = 0; sent < 10; sent++) {
      last = filler();
      await exchange(page, last);
      if ((await settledSeamLine(page)).includes("folded")) break;
    }
    await expect(seam(page).getByRole("status")).toHaveText(FOLDED_LINE);
    expect(await carries(last, CANARY_MARKER)).toBe(false);
    expect(await carries(last, MEMORY_TITLE)).toBe(true);
  });
  await leave();

  // The next chat opens on what was stored, filled for the persona in play: that is chat content.
  const filled = MEMORY_OPENING_SCENE.replace("{{user}}", "User");
  offBrowser.push(filled);
  nowhere.filled = [filled];
  await expect(page.locator("[data-greeting]").getByText(filled, { exact: true })).toBeVisible();
  const after = `After the opening ${crypto.randomUUID()}`;
  await exchange(page, after);
  expect(JSON.stringify(await upstreamRecords(after))).toContain(filled);
});
