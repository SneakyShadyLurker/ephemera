import { defaultPromptPreset, type PromptBlock } from "../packages/core/src/preset/prompt.ts";
import { editTile, importCards, pngCard, tile, uniqueName, v3 } from "./support/cards.ts";
import {
  beacons,
  chooseCharacter,
  headerAction,
  lastReply,
  messages,
  openChat,
  send,
} from "./support/chat.ts";
import {
  choose,
  closeSession,
  createPersonaViaApi,
  createPresetViaApi,
  openSession,
} from "./support/entities.ts";
import { canary, UPSTREAM_PORT } from "./support/env.ts";
import { expect, test } from "./support/test.ts";
import { letPass } from "./support/waits.ts";

/*
 * Card, persona, preset and reply text is untrusted (PRINCIPLES.md 3): it shows
 * as text in every place, requests nothing and runs nothing.
 */
const BEACON = `http://127.0.0.1:${UPSTREAM_PORT}/__beacon`;

/** Markup, script and remote URLs for a field without a short limit. */
const payload = (field: string) =>
  [
    `<script>document.title='owned-${field}'</script>`,
    `<img src="${BEACON}/img-${field}.png" onerror="document.title='owned'">`,
    `![x](/__beacon/md-${field}.png) [link](${BEACON}/link-${field})`,
    `<style>body{background:url(${BEACON}/css-${field})}</style>`,
    "javascript:alert(1) &lt;b&gt;",
  ].join(" ");

test("a hostile card, persona, preset and reply stay inert text wherever they show", async ({
  page,
}) => {
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  /** What only markup read as markup could have done. */
  const inert = async () => {
    expect(await page.title()).toBe("Ephemera");
    await expect(
      page.locator(`img[src*="__beacon"], script:not([src]), body style, a[href*="__beacon"]`),
    ).toHaveCount(0);
  };
  const named = (base: string) => {
    const marker = uniqueName(base);
    return { marker, name: `${marker} <img src="${BEACON}/name.png" onerror="alert(1)">` };
  };
  const card = named("Card");
  const persona = named("Persona");
  const preset = named("Preset");
  const before = await beacons();
  await createPersonaViaApi(page.request, persona.name, payload("persona"));
  const presetId = await createPresetViaApi(page.request, "prompt", {
    ...defaultPromptPreset(preset.name),
    blocks: defaultPromptPreset().blocks.map(
      (block): PromptBlock =>
        block.kind === "custom"
          ? { ...block, name: preset.name, content: payload("block"), depth: 2 }
          : block.id === "main" && block.kind === "text"
            ? { ...block, content: payload("main") }
            : block,
    ),
  });
  await importCards(page, [
    await pngCard(
      "hostile.png",
      v3({
        name: card.name,
        nickname: `<img src="${BEACON}/short.png">`,
        description: `<mara>\n<appearance>${payload("appearance")}</appearance>\n</mara>`,
        first_mes: payload("first"),
        creator_notes: payload("notes"),
        tags: ["<b>tag</b>", `${BEACON}/tag`],
        assets: [{ type: "icon", uri: `${BEACON}/asset.png`, name: "main", ext: "png" }],
        extensions: { html: payload("extension") },
        character_book: {
          entries: [{ keys: ["lantern"], content: payload("lore"), comment: payload("title") }],
        },
      }),
    ),
  ]);
  await expect(tile(page, card.marker)).toContainText("<img");
  await inert();
  await editTile(page, card.marker).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(card.name);
  await expect(page.getByRole("textbox", { name: "Appearance", exact: true })).toHaveValue(
    payload("appearance"),
  );
  await expect(page.getByLabel("First message", { exact: true })).toHaveValue(payload("first"));
  await inert();

  await page.goto("/personas");
  await page.getByRole("link", { name: persona.marker }).click();
  await expect(page.getByLabel("Description")).toHaveValue(payload("persona"));
  await inert();
  await page.goto(`/presets/prompt/${presetId}`);
  await expect(page.getByRole("list", { name: "Blocks inside the chat" })).toContainText("<img");
  await expect(page.getByRole("button", { name: /^Main prompt:/ })).toContainText("<script>");
  await inert();

  await openChat(page, "mock-hostile");
  await chooseCharacter(page, card.name);
  await openSession(page);
  await choose(page, "Prompt preset", preset.name);
  await choose(page, "Persona", persona.name);
  await closeSession(page);
  await expect(messages(page).first()).toContainText("<script>");
  await send(page, `The lantern. ${canary("in")}`);
  const reply = lastReply(page);
  await expect(reply).toHaveAttribute("data-status", "complete");
  await expect(reply.locator("[data-speaker]")).toContainText(card.marker);
  await expect(reply.locator("[data-prose]").locator("a, img, script, iframe, style")).toHaveCount(
    0,
  );
  await expect(reply).toContainText(`the harbour board (${BEACON}/link)`);
  await expect(reply).toContainText("[image: a map] (/__beacon/relative.png)");
  await expect(reply.locator("em")).toHaveText("She smiles.");
  await headerAction(page, "Prompt");
  await expect(
    page.getByRole("dialog", { name: "Prompt" }).getByRole("region", { name: "Lorebook" }),
  ).toContainText("<script>");
  await inert();

  await letPass(300);
  expect(requested.filter((url) => url.includes("__beacon"))).toEqual([]);
  expect(await beacons()).toEqual(before);
});
