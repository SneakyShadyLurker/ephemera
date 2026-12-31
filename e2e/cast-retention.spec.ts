import type { CastSheetResponse } from "../packages/core/src/cast/index.ts";
import { castEntry, castPanel, castStatus, chooseCastModel, editRecord } from "./support/cast.ts";
import { keeperWoman, SHEET_WOMAN } from "./support/cast-fixtures.ts";
import {
  clearChat,
  headerAction,
  lastReply,
  send,
  turns,
  upstreamRecords,
} from "./support/chat.ts";
import { createCharacterViaApi, patchSettings } from "./support/entities.ts";
import { CANARY_MARKER, canary } from "./support/env.ts";
import { exchange, storedMemory } from "./support/memory.ts";
import { chatWith, expectPageWithout, journey, previewCarrying } from "./support/retention.ts";
import { expect, unsafe } from "./support/test.ts";
import { letPass } from "./support/waits.ts";

/**
 * The cast's rows of the retention matrix (e2e/retention-matrix.ts). The mock
 * keeper names a woman after the newest turn's canary, `-in-` turned to
 * `-cast-` (e2e/support/cast-fixtures.ts).
 */

/** The woman the keeper adds from turns without a canary. */
const UNMARKED = keeperWoman([]);

/** The `<cast>` block of the chat's own request carrying `text`. */
const castBlock = async (text: string) =>
  (await upstreamRecords(text))[0]?.messages.find(({ content }) => content.startsWith("<cast>"))
    ?.content;

journey("the cast register", async ({ nowhere, offBrowser, page, request, row, stored }) => {
  const ferry = async () => {
    const name = `Ferry ${crypto.randomUUID().slice(0, 8)}`;
    const id = await createCharacterViaApi(request, name, {
      description: `${name} keeps the ferry.`,
      firstMessage: "Welcome aboard.",
    });
    const sheet = async () => {
      const response = await request.get(`/api/cast/sheets/${id}`);
      return ((await response.json()) as CastSheetResponse).sheet;
    };
    return { name, id, sheet };
  };
  // A caller that leaves mid-job: mock-slow holds the sheet's answer, and the job outlives the caller.
  const abandoned = await ferry();
  const left = request.post(`/api/cast/sheets/${abandoned.id}`, {
    headers: unsafe(),
    data: { model: "mock-slow" },
    timeout: 1_500,
  });
  await expect(left).rejects.toThrow();

  const { id, name, sheet } = await ferry();
  await patchSettings(request, { castModel: "mock-cast" });
  await chatWith(page, request, id);
  const said = canary("in");
  const sheeted = canary("castsheet");
  const line = `${said} ${sheeted}`;
  await row("castsheet", async () => {
    // The chat reaches the keeper beside the sheet, and never the sheet.
    await send(page, line);
    await expect(lastReply(page)).toContainText(sheeted);
    await expect(castEntry(page, SHEET_WOMAN)).toHaveAttribute("data-present", "false");
    await expect.poll(async () => (await upstreamRecords(line, "cast")).length).toBe(1);
    expect(await upstreamRecords(name, "castSheet")).toHaveLength(1);
    expect(JSON.stringify(await sheet())).not.toContain(CANARY_MARKER);
  });
  await row("cast", async () => {
    const woman = keeperWoman([{ role: "user", content: `<turn>\n${line}\n</turn>` }]);
    expect(woman).toContain(said.replace("-in-", "-cast-"));
    await expect(castEntry(page, woman)).toBeVisible();
    // The next generation sends her in the <cast> block, which the inspector shows.
    const next = `Onward ${crypto.randomUUID()}`;
    await exchange(page, next);
    expect(await castBlock(next)).toContain(woman);
    await headerAction(page, "Prompt");
    const inspector = page.getByRole("dialog", { name: "Prompt" });
    await expect(inspector).toContainText(woman);
    await page.keyboard.press("Escape");
    await expect(inspector).toHaveCount(0);
  });
  // mock-slow holds the keeper's answer until the caller leaves.
  await chooseCastModel(page, "mock-slow");
  await row("castclear", async () => {
    const held = canary("castclear");
    await exchange(page, held);
    await expect.poll(async () => (await upstreamRecords(held, "cast")).length).toBe(1);
    await clearChat(page);
    await expect(turns(page)).toHaveCount(0);
    await expect
      .poll(async () => (await upstreamRecords(held, "cast"))[0])
      .toMatchObject({ aborted: true, answer: null });
    // Clear takes the register, and no late answer brings it back.
    await letPass(500);
    await expect(page.locator("[data-cast]")).toHaveCount(0);
    await expectPageWithout(page);
  });

  await patchSettings(request, { castModel: "mock-cast" });
  await chatWith(page, request, id);
  await exchange(page, `Before the edit ${crypto.randomUUID()}`);
  await row("castedit", async () => {
    const hair = canary("castedit");
    const record = await editRecord(page, UNMARKED, { hair });
    await expect(record.locator('[data-cast-field="hair"]')).toContainText(hair);
    await page.keyboard.press("Escape");
    await expect(record).toHaveCount(0);
    // The correction goes out in the preview and in the next request.
    const draft = `After the edit ${crypto.randomUUID()}`;
    const previewed = previewCarrying(page, hair);
    await page.getByLabel("Message", { exact: true }).fill(draft);
    await previewed;
    await exchange(page, draft);
    expect(await castBlock(draft)).toContain(hair);
  });
  await row("memcast", async () => {
    const [source, state] = [canary("memcast"), canary("memcast")];
    const result = await request.post("/api/memory/remember", {
      headers: unsafe(),
      data: {
        characterId: id,
        model: "mock-fast",
        turns: [
          { role: "user", content: source },
          { role: "assistant", content: state },
        ],
        episodes: [],
        held: [],
        attempt: crypto.randomUUID(),
      },
    });
    expect(result.status()).toBe(200);
    const [call] = await upstreamRecords(source, "memory");
    expect(call?.messages.at(-1)?.content).toContain(state);
    // The notebook's anchor is character data, without the scene's state; the turns are not.
    const memory = await storedMemory(request, id);
    expect(JSON.stringify(memory)).not.toContain(CANARY_MARKER);
    const anchor = JSON.parse(memory.state?.notebook.cast[0] ?? "") as { hair: string };
    for (const field of ["id", "aka", "state", "present", "outfit", "activity"])
      expect(anchor).not.toHaveProperty(field);
    stored.anchor = [anchor.hair];
    offBrowser.push(anchor.hair);
    nowhere.turns = [source, state];
  });
  await chooseCastModel(page, "mock-error");
  await row("casterr", async () => {
    // The mock's error body echoes the keeper's turns; the app must not pass it on anywhere.
    const failed = canary("casterr");
    await exchange(page, failed);
    await expect(castStatus(page)).toHaveText("Cast couldn't update.");
    await expect(castPanel(page).getByRole("button", { name: /^Try again/ })).toBeVisible();
    expect(await upstreamRecords(failed, "cast")).toMatchObject([{ answer: null }]);
    await expect(castEntry(page, UNMARKED)).toBeVisible();
    await expectPageWithout(page, "failed on");
  });
  // Positive control: a sheet is character data.
  await expect.poll(async () => (await abandoned.sheet()) !== null, { timeout: 30_000 }).toBe(true);
  stored.sheet = [(await abandoned.sheet())?.entries[0]?.id ?? ""];
});
