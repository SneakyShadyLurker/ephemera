import type { APIRequestContext, Page } from "@playwright/test";
import { toPortrait } from "../apps/server/src/images.ts";
import { expectUpstreamAborted, upstreamRecords } from "./support/chat.ts";
import {
  ART_TIMEOUT,
  BRAINSTORM_COPY,
  brainstorm,
  COPY,
  type ComfyScope,
  expectBatch,
  ideaRows,
  listCharacters,
  portraits,
  recordArt,
  showcaseAction,
} from "./support/creator.ts";
import {
  brainstormIdea,
  brainstormRequest,
  cardName,
  keptBase,
  mark,
  noisyPortraitPng,
  ownerDescription,
} from "./support/creator-fixtures.ts";
import { choose, patchSettings } from "./support/entities.ts";
import { CANARY_MARKER, canary, integrationHeaders } from "./support/env.ts";
import {
  expectFieldsClean,
  expectOnServers,
  expectPageWithout,
  journey,
  recordClass,
  type ServerContent,
} from "./support/retention.ts";
import { FRAGMENT_OFFSETS, holds, imageFragments } from "./support/scan.ts";
import {
  asStoredPortrait,
  createArtCharacter,
  newArt,
  openStudio,
  storedPortrait,
  studio,
  useAsPortrait,
} from "./support/sheet-art.ts";
import { appOrigin, expect, test } from "./support/test.ts";
import type { MockModel } from "./support/upstream.ts";
import { letPass } from "./support/waits.ts";

/**
 * Creation's rows of the retention matrix (e2e/retention-matrix.ts). Every
 * mark of a draft derives from one canary: the description, the card, the
 * image prompt, the portraits, a direction, a brainstorm's request and ideas
 * (e2e/support/creator-fixtures.ts). ComfyUI must hold nothing of a run
 * afterwards.
 */

/** Writes a Subject card from a canary of `label`. */
async function writeCard(
  page: Page,
  label: string,
  model: MockModel = "mock-fast",
  script?: "retry",
) {
  const base = canary(label);
  if (new URL(page.url()).pathname !== "/characters/create") await page.goto("/characters/create");
  await page
    .getByRole("textbox", { name: COPY.subject.field })
    .fill(ownerDescription(base, script));
  await choose(page, "Model", model);
  await page.getByRole("button", { name: COPY.subject.create }).click();
  return base;
}

/** No field holds a draft; a new document starts at an empty description. */
async function expectCreatorEmpty(page: Page) {
  await expectFieldsClean(page);
  await expect(portraits(page)).toHaveCount(0);
  if (new URL(page.url()).pathname === "/characters/create")
    await expect(page.getByRole("textbox", { name: COPY.subject.field })).toHaveValue("");
}

journey(
  "a card with its portraits",
  async ({ comfy, leave, page, row }) => {
    const art = await recordArt(page);
    let batches = 0;
    const main = page.locator("main");
    /** The description reached the model, the card and four portraits the tab, the prompt ComfyUI. */
    const showcase = async (scope: ComfyScope, label: string) => {
      const base = await writeCard(page, label);
      await expect(main).toContainText(mark(base, "card"));
      expect(await upstreamRecords(mark(base, "desc"))).toHaveLength(1);
      await art.expectPortraits(base, ++batches);
      await expectBatch(page);
      expect((await scope.state(mark(base, "prompt"))).containing).toBe(4);
      await scope.expectClean();
      return base;
    };

    const plain = await comfy({ mode: "plain" });
    await row("crok", async () => {
      const base = await showcase(plain, "crok");
      // A direction for new art reaches the model, and a second batch follows from it.
      const direction = page.getByRole("textbox", { name: "Direction for the next art" });
      await direction.fill(`At dusk ${mark(base, "steer")}`);
      await direction.press("Enter");
      await art.expectPortraits(base, ++batches);
      expect(await upstreamRecords(mark(base, "steer"))).toHaveLength(1);
      await plain.expectClean();
    });
    await leave();
    await row("crreload", async () => {
      await showcase(plain, "crreload");
      await page.reload();
      await expectCreatorEmpty(page);
      await expectPageWithout(page);
    });

    const worker = await comfy({ mode: "private" });
    await row("crdiscard", async () => {
      const base = await showcase(worker, "crdiscard");
      // The recording reads each stream to its end, which would hide a departure from the server.
      await page.unroute("**/api/creator/art");
      await showcaseAction(page, "Rewrite");
      await expect.poll(async () => (await upstreamRecords(mark(base, "desc"))).length).toBe(2);
      await expect(main).toContainText(mark(base, "card"));
      await showcaseAction(page, "Discard");
      // Back at the description, which is kept; the card and its portraits are gone.
      await expect(page.getByRole("textbox", { name: COPY.subject.field })).toHaveValue(
        ownerDescription(base),
      );
      await expect(portraits(page)).toHaveCount(0);
      await expect(main).not.toContainText(mark(base, "card"));
      await worker.expectClean();
    });
    await leave();

    const failing = await comfy({ mode: "private", fail: true });
    await row("crcomfy", async () => {
      const base = await writeCard(page, "crcomfy");
      await expect(main).toContainText(mark(base, "card"));
      await expect(main).toContainText("Portraits unavailable.", { timeout: ART_TIMEOUT });
      expect((await failing.state(mark(base, "prompt"))).containing).toBe(1);
      await failing.expectClean();
    });
    await leave();

    const stalling = await comfy({ mode: "plain", stall: true });
    await row("crnav", async () => {
      const base = await writeCard(page, "crnav");
      await expect(main).toContainText(mark(base, "card"));
      await expect
        .poll(() => stalling.state(mark(base, "prompt")), { timeout: ART_TIMEOUT })
        .toMatchObject({ containing: 1, running: true });
      await main.getByRole("link", { name: "Characters", exact: true }).click();
      const leaving = page.getByRole("alertdialog", { name: "Leave and lose it?" });
      await leaving.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(/\/characters$/);
      // Leaving aborted the art request: ComfyUI interrupted the run and holds nothing of it.
      await stalling.expectClean();
      expect((await stalling.state()).interrupted).toBe(1);
    });
  },
  expectCreatorEmpty,
);

journey(
  "a card's text and a brainstorm",
  async ({ leave, page, row }) => {
    const main = page.locator("main");
    await row("crretry", async () => {
      // The first draft has no opening, so it goes back to the model, which writes the card again.
      const base = await writeCard(page, "crretry", "mock-fast", "retry");
      await expect(main).toContainText(mark(base, "card"));
      const calls = await upstreamRecords(mark(base, "desc"));
      expect(calls).toHaveLength(2);
      expect(JSON.stringify(calls[1]?.messages)).toContain(mark(base, "draft"));
      await expectPageWithout(page, mark(base, "draft"));
    });
    await leave();
    await row("crstop", async () => {
      const base = await writeCard(page, "crstop", "mock-slow");
      await expect(main).toContainText(mark(base, "card"));
      await page.getByRole("button", { name: "Stop" }).click();
      await expect(main).toContainText("Stopped. What was written is kept");
      await expectUpstreamAborted(mark(base, "desc"));
    });
    await leave();
    await row("crerr", async () => {
      // The mock's error body echoes the description; the app must not pass it on anywhere.
      const base = await writeCard(page, "crerr", "mock-error");
      await expect(main).toContainText("The model stopped before the card was complete.");
      expect(await upstreamRecords(mark(base, "desc"))).toHaveLength(1);
      await expectPageWithout(page, mark(base, "desc"));
    });
    await leave();
    await row("crbrain", async () => {
      const base = canary("crbrain");
      const ask = brainstormRequest(base, { kind: "scenario" });
      const ideas = ideaRows(page);
      const feedback = page.getByRole("textbox", { name: BRAINSTORM_COPY.feedback });
      await brainstorm(page, { request: ask, model: "mock-fast" });
      await expect(ideas).toHaveCount(10);
      await feedback.fill(`Make them darker. ${mark(base, "tune")}`);
      await page.getByRole("button", { name: "Send adjustment", exact: true }).first().click();
      await expect(ideas.first()).toContainText(brainstormIdea("scenario", base, 2, 1).pitch);
      // The classifier and both lists got the request, the second list the feedback too.
      const calls = await upstreamRecords(mark(base, "ask"));
      expect(calls).toHaveLength(3);
      expect(JSON.stringify(calls.at(-1)?.messages)).toContain(mark(base, "tune"));

      await feedback.fill(`Keep 2. ${mark(base, "tune")}`);
    });
    // Leaving the screen with feedback unsent drops the session; it cannot reappear on return.
    await main.getByRole("link", { name: "Characters", exact: true }).click();
    await expect(page).toHaveURL(/\/characters$/);
    await page.getByRole("button", { name: "Create with AI" }).first().click();
    await page.locator('[data-stage="brainstorm"]').click();
    await expect(page.getByRole("textbox", { name: BRAINSTORM_COPY.field })).toHaveValue("");
    await expectPageWithout(page);
  },
  expectCreatorEmpty,
);

journey(
  "new art for a saved character",
  async ({ comfy, leave, nowhere, offBrowser, page, request, row, stored }) => {
    await patchSettings(request, { model: "mock-fast" });
    const scope = await comfy({ mode: "plain", distinct: true });
    const art = await recordArt(page);
    const id = await createArtCharacter(request, keptBase(), { portrait: "noisy" });
    let batches = 0;
    /** The direction reached the model, the image prompt ComfyUI and the four the tab. */
    const paint = async (label: string) => {
      const base = canary(label);
      await openStudio(page, id);
      const direction = studio(page).getByRole("textbox", { name: "Direction for the next art" });
      await direction.fill(`At dusk ${mark(base, "steer")}`);
      await newArt(page).click();
      await art.expectPortraits(base, ++batches);
      await expectBatch(page);
      expect((await scope.state(mark(base, "prompt"))).containing).toBe(4);
      await scope.expectClean();
      const [sent, ...more] = await upstreamRecords(mark(base, "steer"));
      expect(more).toEqual([]);
      return { sent, candidates: art.images() };
    };

    await row("saok", async () => {
      await paint("saok");
    });
    await leave();
    await row("sause", async () => {
      const { sent, candidates } = await paint("sause");
      await portraits(page).getByRole("radio").nth(3).click();
      await useAsPortrait(page);
      await expectPageWithout(page);
      // The chosen one is character data now, byte for byte the server's rebuild of it.
      const [chosen = Buffer.alloc(0)] = candidates.splice(3);
      const portrait = await asStoredPortrait(chosen);
      expect((await storedPortrait(request, id)).png.equals(portrait)).toBe(true);
      stored.portrait = await imageFragments(portrait, FRAGMENT_OFFSETS.png);
      // The others are nowhere, nor is the JPEG copy of the old portrait the model was sent.
      nowhere.unchosen = (
        await Promise.all(candidates.map((png) => imageFragments(png, FRAGMENT_OFFSETS.png)))
      ).flat();
      nowhere.reference = await sentImage(sent?.imageData);
      offBrowser.push(...nowhere.unchosen, ...nowhere.reference);
    });
  },
  async (page) => {
    await expect(page.getByRole("textbox", { name: "Description", exact: true })).toBeVisible();
    await expect(studio(page)).toHaveCount(0);
    await expectFieldsClean(page);
  },
);

/** Fragments of the JPEG the server sent the model, from its data URL. */
async function sentImage(url: string | null | undefined): Promise<Buffer[]> {
  expect(url).toMatch(/^data:image\/jpeg;base64,/);
  return imageFragments(Buffer.from(url?.split(",")[1] ?? "", "base64"), FRAGMENT_OFFSETS.jpeg, {
    "sent.json": JSON.stringify({ image_url: { url } }),
  });
}

/**
 * An image card request as Atelier's server makes it: an image whose text
 * chunk, notes and direction carry canaries of `label`. No tab is part of
 * it, so only the servers' hops are scanned.
 */
function imageCard(label: string, user: string, keep?: string) {
  const base = canary(label);
  const id = crypto.randomUUID();
  const png = noisyPortraitPng(`${base}-src`);
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "image.png");
  form.set("id", id);
  form.set("notes", `An archivist. ${mark(base, "desc")} ${keep ? mark(keep, "keep") : ""}`);
  form.set("direction", `A retired sea captain. ${mark(base, "steer")}`);
  const post = (signal: AbortSignal | null = null) =>
    fetch(`${appOrigin()}/api/creator/card/from-image`, {
      method: "POST",
      headers: { ...integrationHeaders(user), Origin: appOrigin(), Accept: "application/x-ndjson" },
      body: form,
      signal,
    });
  return { base, id, png, post };
}

test("retention: image cards", async ({ request, user }) => {
  test.setTimeout(120_000);
  const content: ServerContent = { stored: {}, nowhere: {} };
  /** The notes, direction and image reached the model; neither draft of the image may persist. */
  const sent = async (label: string, { base, png }: ReturnType<typeof imageCard>, calls = 1) => {
    expect(await upstreamRecords(mark(base, "steer"))).toHaveLength(calls);
    const records = await upstreamRecords(mark(base, "desc"));
    content.nowhere[`${label} sent`] = await sentImage(records[0]?.imageData);
    const rebuilt = Buffer.from((await toPortrait(new Uint8Array(png))).png);
    return { records, rebuilt, fragments: await imageFragments(rebuilt, FRAGMENT_OFFSETS.png) };
  };
  const events = async (response: Response) => {
    const text = await response.text();
    expect(text).not.toContain(CANARY_MARKER);
    return text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as { type: string; code?: string });
  };
  const expectNoCharacter = async (api: APIRequestContext, id: string) =>
    expect((await api.get(`/api/characters/${id}`)).status()).toBe(404);

  await test.step("icok", async () => {
    await patchSettings(request, { model: "mock-fast" });
    const keep = `imagecard-${crypto.randomUUID().slice(0, 8)}`;
    const card = imageCard("icok", user, keep);
    const name = cardName("subject", keep);
    expect((await events(await card.post())).at(-1)).toEqual({ type: "result", id: card.id, name });
    const { rebuilt, fragments } = await sent("icok", card);
    const listed = (await listCharacters(request)).find(({ id }) => id === card.id);
    expect(listed).toMatchObject({ name, portrait: expect.any(Number) });
    // The rebuild here is byte for byte the server's portrait, which the other rows rely on.
    const { png } = await storedPortrait(request, card.id);
    expect(png.equals(rebuilt)).toBe(true);
    expect(holds(png, `${card.base}-src`)).toBe(false);
    content.stored.portrait = fragments;
    content.stored.card = [mark(keep, "card")];
    content.nowhere.notes = [mark(keep, "keep")];
    await recordClass("icok");
  });
  for (const [label, model, code, calls] of [
    // The mock's error body echoes the notes and the direction.
    ["icerr", "mock-error", "upstream", 1],
    // Both answers lack the creator notes: the validator accepts them, the strict bar does not.
    ["icinvalid", "mock-badcard", "invalid_card", 2],
  ] as const) {
    await test.step(label, async () => {
      await patchSettings(request, { model });
      const card = imageCard(label, user);
      expect((await events(await card.post())).at(-1)).toEqual({ type: "error", code });
      const { records, fragments } = await sent(label, card, calls);
      if (label === "icinvalid")
        for (const { answer } of records) expect(answer).toContain(mark(card.base, "card"));
      content.nowhere[`${label} portrait`] = fragments;
      await expectNoCharacter(request, card.id);
      await recordClass(label);
    });
  }
  await test.step("icstop", async () => {
    // mock-stall answers up to its first `-card` chunk, then holds the stream open.
    await patchSettings(request, { model: "mock-stall" });
    const card = imageCard("icstop", user);
    const caller = new AbortController();
    const reading = card
      .post(caller.signal)
      .then((response) => response.text())
      .catch(() => undefined);
    await expect
      .poll(async () => (await upstreamRecords(mark(card.base, "desc")))[0]?.answer)
      .toContain(mark(card.base, "card"));
    // On loopback a flushed frame reaches the server at once; this lets it read it into the draft.
    await letPass(300);
    caller.abort();
    await reading;
    await expectUpstreamAborted(mark(card.base, "desc"));
    const { records, fragments } = await sent("icstop", card);
    expect(records[0]?.completed).toBe(false);
    content.nowhere["icstop portrait"] = fragments;
    await expectNoCharacter(request, card.id);
    await recordClass("icstop");
  });
  await expectOnServers(content);
});
