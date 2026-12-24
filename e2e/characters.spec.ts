import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { pngText, svg } from "../apps/server/test/image-fixtures.ts";
import { FOLDED_SENTENCE } from "../packages/core/src/card/import.ts";
import { CARD_LIMITS } from "../packages/core/src/card/limits.ts";
import {
  editTile,
  importCards,
  jsonCard,
  openSheet,
  pngCard,
  tile,
  uniqueName,
  v3,
} from "./support/cards.ts";
import {
  captionRow,
  chooseCharacter,
  chooseModel,
  lastReply,
  messages,
  openChat,
  send,
} from "./support/chat.ts";
import {
  createCharacterViaApi,
  expectNoOverflow,
  FORM_FACTORS,
  patchSettings,
  saved,
  seriousAxeViolations,
  tabTo,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { illustrationFile } from "./support/illustration.ts";
import { expect, test } from "./support/test.ts";

const card = (name: string, extra: Record<string, unknown> = {}) =>
  v3({
    name,
    description: `${name} keeps the lantern lit.`,
    first_mes: `*${name} looks up.*`,
    alternate_greetings: ["Rain.", "Morning."],
    tags: ["lantern"],
    creator: "E2E",
    extensions: { other_app: { kept: true } },
    ...extra,
  });

for (const [reducedMotion, delayed] of [
  ["no-preference", false],
  ["reduce", true],
] as const) {
  test(`loaded gallery chat accepts keyboard typing once (${reducedMotion}, delayed=${delayed})`, async ({
    page,
    request,
  }) => {
    await page.emulateMedia({ reducedMotion });
    const name = uniqueName("Arrival");
    await createCharacterViaApi(request, name, {
      firstMessage: "The harbour lamp is lit.",
      alternateGreetings: ["The morning tide is in."],
    });
    await patchSettings(request, { model: "mock-fast", characterId: null });
    // SPA navigation keeps the model catalog loaded. page.goto would reset that precondition.
    const models = page.waitForResponse("**/api/models");
    await page.goto("/");
    await models;
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Characters", exact: true }).click();
    const arrivalFocus = await page.evaluateHandle(() => {
      const calls: { preventScroll: boolean; before: number[]; after: number[] }[] = [];
      const focus = HTMLElement.prototype.focus;
      HTMLElement.prototype.focus = function (options) {
        const scroll = () => {
          const positions = [window.scrollY];
          for (let node: HTMLElement | null = this; node; node = node.parentElement)
            positions.push(node.scrollTop);
          return positions;
        };
        const before = scroll();
        focus.call(this, options);
        if (this.matches("textarea[data-composer]"))
          calls.push({ preventScroll: options?.preventScroll === true, before, after: scroll() });
      };
      return calls;
    });
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    if (delayed) {
      // A new character's record is a public route read; no app state is injected.
      await page.route("**/api/characters/*", async (route) => {
        if (route.request().method() !== "GET" || route.request().url().includes("/portrait/"))
          return route.continue();
        held.resolve();
        await release.promise;
        await route.continue();
      });
    }
    const start = page.getByRole("button", { name: `Chat with ${name}`, exact: true });
    await start.focus();
    await page.keyboard.press("Enter");
    if (delayed) {
      await held.promise;
      release.resolve();
    }
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(page).toHaveURL(/\/$/);
    await expect(message).toBeFocused();
    const focusCalls = await arrivalFocus.evaluate((calls) => calls);
    expect(focusCalls).toHaveLength(1);
    expect(focusCalls[0]?.preventScroll).toBe(true);
    expect(focusCalls[0]?.after).toEqual(focusCalls[0]?.before);
    await page.keyboard.type("The lamp answers.");
    await expect(message).toHaveValue("The lamp answers.");
    await expect(messages(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Next greeting" })).toBeVisible();
    await tabTo(page, page.getByRole("button", { name: "Next greeting" }), { backward: true });
    await expect(page.getByRole("button", { name: "Next greeting" })).toBeFocused();
    // Starting the same character resumes this draft and does not request arrival focus.
    await page.getByRole("link", { name: "Characters", exact: true }).click();
    await start.click();
    await expect(message).toHaveValue("The lamp answers.");
    await expect(message).not.toBeFocused();
    await page.goBack();
    await page.goForward();
    await expect(message).not.toBeFocused();
  });
}

test("a model blocker drops new-chat focus permanently", async ({ page, request }) => {
  const name = uniqueName("Blocked arrival");
  await createCharacterViaApi(request, name, { firstMessage: "The lamp waits." });
  await patchSettings(request, { model: null, characterId: null });
  await page.goto("/characters");
  await page.getByRole("button", { name: `Chat with ${name}`, exact: true }).click();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toBeVisible();
  await expect(message).not.toBeFocused();
  // Choosing elsewhere removes the blocker without re-publishing an arrival request.
  await chooseModel(page, "mock-fast");
  await expect(page.getByText("Choose a model to begin", { exact: true })).toHaveCount(0);
  await expect(message).not.toBeFocused();
});

test("a delayed model catalog drops arrival without a later focus attempt", async ({
  page,
  request,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const name = uniqueName("Delayed model arrival");
  await createCharacterViaApi(request, name, { firstMessage: "The lamp waits." });
  await patchSettings(request, { model: "mock-fast", characterId: null });
  const release = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  await page.route("**/api/models", async (route) => {
    held.resolve();
    await release.promise;
    await route.continue();
  });
  await page.goto("/characters");
  await page.getByRole("button", { name: `Chat with ${name}`, exact: true }).click();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  try {
    await held.promise;
    await expect(message).toBeVisible();
    await expect(message).not.toBeFocused();
  } finally {
    release.resolve();
  }
  await expect(messages(page)).toHaveCount(1);
  await expect(message).not.toBeFocused();
  await page.getByRole("button", { name: "Light", exact: true }).click();
  await expect(message).not.toBeFocused();
});

test.describe("touch new chat arrival", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("a gallery start leaves Message unfocused", async ({ page, request }) => {
    const name = uniqueName("Touch arrival");
    await createCharacterViaApi(request, name, { firstMessage: "The lamp waits." });
    await patchSettings(request, { model: "mock-fast", characterId: null });
    await page.goto("/characters");
    await page.getByRole("button", { name: `Chat with ${name}`, exact: true }).tap();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).not.toBeFocused();
  });
});

test("a newer gallery choice supersedes the start waiting for personas", async ({
  page,
  request,
}) => {
  const earlier = uniqueName("Earlier arrival");
  const newer = uniqueName("Newer arrival");
  for (const name of [earlier, newer])
    await createCharacterViaApi(request, name, { firstMessage: `${name} waits.` });
  await patchSettings(request, { model: "mock-fast", characterId: null });
  // The chosen model's window comes from the catalog, which the app asks for as it loads. An
  // arrival that finds it still loading drops its focus for good, so the catalog answers first.
  const models = page.waitForResponse("**/api/models");
  await page.goto("/characters");
  await models;
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/api/personas", async (route) => {
    held.resolve();
    await release.promise;
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: `Chat with ${earlier}`, exact: true }).click();
    await held.promise;
    await page.getByRole("button", { name: `Chat with ${newer}`, exact: true }).click();
  } finally {
    release.resolve();
  }
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toHaveAttribute("placeholder", `Write to ${newer}`);
  await expect(message).toBeFocused();
  await page.keyboard.type("Only the newer choice.");
  await expect(message).toHaveValue("Only the newer choice.");
});

test("cancelling a gallery switch returns focus to its tile and leaves the draft", async ({
  page,
  request,
}) => {
  const first = uniqueName("Current arrival");
  const next = uniqueName("Cancelled arrival");
  for (const name of [first, next])
    await createCharacterViaApi(request, name, { firstMessage: `${name} waits.` });
  await patchSettings(request, { model: "mock-fast", characterId: null });
  const models = page.waitForResponse("**/api/models");
  await page.goto("/");
  await models;
  await page.getByRole("link", { name: "Characters", exact: true }).click();
  await page.getByRole("button", { name: `Chat with ${first}`, exact: true }).click();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toBeFocused();
  await page.keyboard.type("Keep this draft.");
  await page.getByRole("link", { name: "Characters", exact: true }).click();
  const start = page.getByRole("button", { name: `Chat with ${next}`, exact: true });
  await start.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("alertdialog", { name: /^Start a new chat/ });
  await dialog.getByRole("button", { name: "Keep chatting", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(start).toBeFocused();
  await page.goBack();
  await expect(message).toHaveValue("Keep this draft.");
  await expect(message).not.toBeFocused();
});

test("navigation opened during a start owns focus through arrival and close", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const name = uniqueName("Navigation arrival");
  await createCharacterViaApi(request, name, { firstMessage: "The lamp waits." });
  await patchSettings(request, { model: "mock-fast", characterId: null });
  await page.goto("/characters");
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/api/personas", async (route) => {
    held.resolve();
    await release.promise;
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: `Chat with ${name}`, exact: true }).click();
    await held.promise;
    await page.getByRole("button", { name: "Open navigation", exact: true }).click();
    await expect(page.getByRole("button", { name: "Close navigation", exact: true })).toBeVisible();
  } finally {
    release.resolve();
  }
  await expect(page).toHaveURL(/\/$/);
  // The modal navigation correctly removes the background field from role queries.
  const message = page.locator("textarea[data-composer]");
  await expect(message).toHaveCount(1);
  await expect(message).not.toBeFocused();
  const close = page.getByRole("button", { name: "Close navigation", exact: true });
  await close.click();
  await expect(close).toHaveCount(0);
  await expect(message).not.toBeFocused();
});

test("sending during a pending start keeps the generation and its newer focus owner", async ({
  page,
  request,
}) => {
  const name = uniqueName("Superseded by writing");
  await createCharacterViaApi(request, name, { firstMessage: "The lamp waits." });
  await patchSettings(request, { model: "mock-slow", characterId: null });
  await page.goto("/characters");
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/api/personas", async (route) => {
    held.resolve();
    await release.promise;
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: `Chat with ${name}`, exact: true }).click();
    await held.promise;
    await page.getByRole("link", { name: "Chat", exact: true }).click();
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("The current chat starts writing instead.");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await message.press("Enter");
    await expect(lastReply(page)).toHaveAttribute("data-status", "streaming");
    await page.getByRole("button", { name: "Light", exact: true }).click();
  } finally {
    release.resolve();
  }
  const light = page.getByRole("button", { name: "Light", exact: true });
  await expect(light).toBeFocused();
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 15_000 });
  await expect(light).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).not.toHaveAttribute(
    "placeholder",
    `Write to ${name}`,
  );
});

test("imports PNG and JSON cards, reports each file and shows their portraits", async ({
  page,
}) => {
  const withArt = uniqueName("Wren");
  const withoutArt = uniqueName("Keeper");
  await importCards(page, [
    await pngCard("wren.png", card(withArt)),
    jsonCard("keeper.json", card(withoutArt)),
    jsonCard("notes.json", { hello: "world" }),
  ]);
  await expect(page.getByRole("status").filter({ hasText: "Imported 2 cards." })).toContainText(
    "notes.json was not imported: it is not a character card.",
  );

  const art = tile(page, withArt).locator("img");
  await expect(art).toHaveJSProperty("complete", true);
  expect(await art.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(60);
  const src = await art.getAttribute("src");
  expect(src).toMatch(/^\/api\/characters\/[0-9a-f-]+\/portrait\/image\?size=thumb&v=\d+$/);
  const response = await page.request.get(src ?? "");
  expect(response.headers()["content-type"]).toBe("image/webp");
  expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  expect(response.headers()["cache-control"]).toBe("private, no-cache, no-transform");
  const etag = response.headers().etag ?? "";
  expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
  const revalidated = await page.request.get(src ?? "", { headers: { "If-None-Match": etag } });
  expect(revalidated.status()).toBe(304);

  // Without art, the cover keeps the mark alone; the caption names the character.
  await expect(tile(page, withoutArt).locator("img")).toHaveCount(0);
  await expect(tile(page, withoutArt).locator("svg[data-icon='Mark']")).toBeVisible();
});

/** The pixels a tile's portrait is drawn from, against the device pixels it covers. */
const artPixels = (page: Page, name: string) =>
  tile(page, name)
    .locator("img")
    .evaluate((img: HTMLImageElement) => ({
      natural: { width: img.naturalWidth, height: img.naturalHeight },
      covered: {
        width: img.clientWidth * devicePixelRatio,
        height: img.clientHeight * devicePixelRatio,
      },
    }));

test.describe("on a large dense screen", () => {
  test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 });

  test("a gallery tile draws its portrait from at least the pixels it covers", async ({ page }) => {
    const name = uniqueName("Wren");
    await importCards(page, [await pngCard("wren.png", card(name), 1024, 1536)]);
    const art = tile(page, name).locator("img");
    await expect(art).toHaveAttribute("src", /\/portrait\/image\?size=medium&v=\d+$/);
    await expect(art).toHaveJSProperty("complete", true);
    const { natural, covered } = await artPixels(page, name);
    // The thumbnail's 256 pixels would be stretched over nearly twice as many.
    expect(covered.width).toBeGreaterThan(400);
    expect(natural.width).toBeGreaterThanOrEqual(covered.width - 1);
    expect(natural.height).toBeGreaterThanOrEqual(covered.height - 1);
    const response = await page.request.get((await art.getAttribute("src")) ?? "");
    expect(response.headers()["content-type"]).toBe("image/webp");
    expect(response.headers()["cache-control"]).toBe("private, no-cache, no-transform");

    // Opened again, the gallery asks for that one image and never for the thumbnail under it.
    const asked: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/portrait/image")) asked.push(url.searchParams.get("size") ?? "");
    });
    await page.reload();
    await expect(art).toHaveJSProperty("complete", true);
    await expect(art).toHaveAttribute("src", /size=medium/);
    expect(new Set(asked)).toEqual(new Set(["medium"]));
  });
});

test("square art in a small tile trades its thumbnail for the pixels the tile's height needs", async ({
  page,
}) => {
  const name = uniqueName("Wren");
  await importCards(page, [await pngCard("wren.png", card(name), 800, 800)]);
  const art = tile(page, name).locator("img");
  // The tile is within the thumbnail's width, so that loads first; filled from its 256 rows, it falls short.
  await expect(art).toHaveAttribute("src", /\/portrait\/image\?size=medium&v=\d+$/);
  await expect(art).toHaveJSProperty("complete", true);
  const { natural, covered } = await artPixels(page, name);
  expect(covered.width).toBeLessThanOrEqual(256);
  expect(natural.height).toBeGreaterThanOrEqual(covered.height - 1);
});

test("a SillyTavern card's personality, scenario, examples and prompts fold into its description, and the report says so", async ({
  page,
}) => {
  const name = uniqueName("Odile");
  await importCards(page, [
    jsonCard(
      "odile.json",
      card(name, {
        personality: "Curious.",
        scenario: "A library at night.",
        mes_example:
          "<START>\n{{user}}: Hi\n{{char}}: Welcome back.\n<START>\n{{user}}: Bye\n{{char}}: Mind the steps.",
        system_prompt: "Stay in the archive.",
        post_history_instructions: "Keep it short.",
      }),
    ),
  ]);
  const report = page.getByRole("status").filter({ hasText: `Imported ${name}.` });
  await expect(report).toContainText("Some settings changed or were left out.");
  await report.getByRole("button", { name: "Show details" }).click();
  await expect(report).toContainText(FOLDED_SENTENCE);

  await openSheet(page, name);
  await expect(page.getByLabel("Description", { exact: true })).toHaveValue(
    [
      `${name} keeps the lantern lit.`,
      "<scenario>\nA library at night.\n</scenario>",
      "<personality>\nCurious.\n</personality>",
      "<example_dialogue>\n{{user}}: Hi\n{{char}}: Welcome back.\n\n---\n\n{{user}}: Bye\n{{char}}: Mind the steps.\n</example_dialogue>",
      "<instructions>\nStay in the archive.\n\nKeep it short.\n</instructions>",
    ].join("\n\n"),
  );
  for (const removed of ["Personality", "Scenario", "Examples", "System prompt"])
    await expect(page.getByRole("textbox", { name: removed, exact: true })).toHaveCount(0);
});

test("search, tag filter and order narrow the gallery; a tag filter or order glides the cards, a search applies at once", async ({
  page,
}) => {
  const tag = `t${crypto.randomUUID().slice(0, 6)}`;
  const [alpha, beta, gamma] = ["Alpha", "Beta", "Gamma"].map(uniqueName);
  await importCards(page, [
    jsonCard("a.json", card(alpha ?? "", { tags: [tag, "shared"] })),
    jsonCard("b.json", card(beta ?? "", { tags: [tag], creator: "Findable" })),
    jsonCard("c.json", card(gamma ?? "", { tags: ["other"] })),
  ]);

  // Every view transition the page starts, counted.
  await page.evaluate(() => {
    const start = document.startViewTransition.bind(document);
    Object.assign(window, { transitions: 0 });
    document.startViewTransition = ((update?: ViewTransitionUpdateCallback) => {
      (window as unknown as { transitions: number }).transitions++;
      return start(update);
    }) as typeof document.startViewTransition;
  });
  const transitions = () =>
    page.evaluate(() => (window as unknown as { transitions: number }).transitions);

  const search = page.getByRole("searchbox", { name: "Search characters" });
  await search.fill("findable");
  await expect(tile(page, beta ?? "")).toBeVisible();
  await expect(tile(page, alpha ?? "")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/\d+ of \d+/);
  await search.fill("");
  await expect(tile(page, alpha ?? "")).toBeVisible();
  expect(await transitions()).toBe(0);

  await page.getByRole("button", { name: "Tags" }).click();
  await page.getByRole("searchbox", { name: "Find a tag" }).fill(tag);
  await page.getByRole("checkbox", { name: new RegExp(tag) }).check();
  await page.keyboard.press("Escape");
  await expect(tile(page, alpha ?? "")).toBeVisible();
  await expect(tile(page, beta ?? "")).toBeVisible();
  await expect(tile(page, gamma ?? "")).toHaveCount(0);
  const filtered = await transitions();
  expect(filtered).toBeGreaterThan(0);
  const shownNames = async () =>
    (await page.getByRole("list", { name: "Characters" }).getByRole("button").allInnerTexts()).map(
      (text) => text.split("\n")[0],
    );
  const before = await shownNames();

  await page.getByRole("button", { name: /^Order:/ }).click();
  await page.getByRole("menuitemradio", { name: "Name" }).click();
  await expect.poll(shownNames).toEqual([alpha, beta]);
  // Cards that moved glided there.
  if (before.join() !== [alpha, beta].join()) {
    expect(await transitions()).toBeGreaterThan(filtered);
  }

  await page.getByRole("button", { name: `Remove tag filter ${tag}` }).click();
  await expect(tile(page, gamma ?? "")).toBeVisible();

  await search.fill("no character is called this");
  await expect(page.getByText("No characters match.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toHaveValue("");
});

test("a new character is saved once named, and every field and greeting persists", async ({
  page,
}) => {
  const name = uniqueName("Tobias");
  await page.goto("/characters");
  await page.locator("header").getByRole("button", { name: "New character" }).click();
  await expect(page.getByText("Add a name to save")).toBeVisible();

  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await expect(page).toHaveURL(/\/characters\/[0-9a-f-]{36}$/);
  await expect(page.locator("header").getByText("Saved", { exact: true })).toBeVisible();
  const nameSave = page
    .getByRole("textbox", { name: "Name", exact: true })
    .locator("..")
    .locator("[data-inline-save]");
  await expect(nameSave).toHaveText("Saved");

  // The optional details wait in Card details, after the portrait, name and tags.
  await page.getByText("Card details", { exact: true }).click();
  const fields: [string, string][] = [
    ["Nickname", "Toby"],
    ["Creator", "E2E"],
    ["Version", "2"],
    ["Description", "An archivist."],
    ["First message", "*He closes the book.*"],
    ["Creator notes", "For testing."],
  ];
  for (const [label, value] of fields) await page.getByLabel(label, { exact: true }).fill(value);
  // A field's own saved feedback stays still while another field is edited.
  await expect(nameSave).toHaveText("Saved");
  await page.getByRole("textbox", { name: "Tags" }).fill("mystery");
  await page.getByRole("textbox", { name: "Tags" }).press("Enter");

  const addAlternate = page.getByRole("button", { name: "Add alternate" });
  for (const text of ["One", "Two", "Three"]) {
    await addAlternate.click();
    await page.getByRole("textbox", { name: /^Alternate \d+$/ }).fill(text);
  }
  // Alternate 3 is open: move it earlier, then to the first position.
  await page.getByRole("button", { name: "Move Alternate 3 earlier" }).click();
  await page.getByRole("button", { name: "More for Alternate 2" }).click();
  await page.getByRole("menuitem", { name: "Move to position" }).click();
  await page.getByRole("spinbutton", { name: "Move to position" }).fill("1");
  await page.getByRole("button", { name: "Move", exact: true }).click();
  // Now: Three, One, Two. Remove "One" and undo, then use "Two" as the first message.
  await page.getByRole("button", { name: /^Alternate 2: One/ }).click();
  await page.getByRole("button", { name: "More for Alternate 2" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: /^Alternate 3: Two/ }).click();
  await page.getByRole("button", { name: "More for Alternate 3" }).click();
  await page.getByRole("menuitem", { name: "Use as first message" }).click();

  const id = page.url().split("/").at(-1) ?? "";
  const stored = async () => (await (await page.request.get(`/api/characters/${id}`)).json()).card;
  await expect.poll(stored, { timeout: 10_000 }).toMatchObject({
    name,
    nickname: "Toby",
    creator: "E2E",
    characterVersion: "2",
    description: "An archivist.",
    firstMessage: "Two",
    alternateGreetings: ["Three", "One", "*He closes the book.*"],
    creatorNotes: "For testing.",
    tags: ["mystery"],
  });
  const card = await stored();
  for (const removed of [
    "personality",
    "scenario",
    "exampleDialogue",
    "systemPrompt",
    "postHistoryInstructions",
  ])
    expect(card).not.toHaveProperty(removed);

  // Back to the gallery and in again, without a reload: the sheet shows the saved character.
  await page.getByRole("link", { name: "Characters" }).first().click();
  await page.getByRole("searchbox", { name: "Search characters" }).fill(name);
  await editTile(page, name).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
  await expect(page.getByLabel("First message", { exact: true })).toHaveValue("Two");

  await page.reload();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
  await expect(page.getByLabel("First message", { exact: true })).toHaveValue("Two");
});

test("a character just created, duplicated, is itself again on Back", async ({ page }) => {
  const name = uniqueName("Rowan");
  await page.goto("/characters");
  await page.locator("header").getByRole("button", { name: "New character" }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await expect(page).toHaveURL(/\/characters\/[0-9a-f-]{36}$/);
  await expect(page.locator("header").getByText("Saved", { exact: true })).toBeVisible();
  const created = page.url();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    `${name} (copy)`,
  );
  // Not a blank "new" sheet at the created character's address.
  await page.goBack();
  await expect(page).toHaveURL(created);
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
});

test("the gallery comes back where it was left, by its link and by Back", async ({ page }) => {
  const stem = uniqueName("Shelf");
  await Promise.all(
    Array.from({ length: 36 }, (_, at) => createCharacterViaApi(page.request, `${stem} ${at}`)),
  );
  await page.goto("/characters");
  await page.getByRole("searchbox", { name: "Search characters" }).fill(stem);
  const cast = page.getByRole("list", { name: "Characters" }).getByRole("link");
  await expect(cast).toHaveCount(36);
  const scroller = page.locator("main [data-skip-target]");
  const far = cast.last();
  await far.scrollIntoViewIfNeeded();
  // Where the gallery stood at the click itself: a click may first scroll its target into view.
  await page.evaluate(() =>
    document.addEventListener(
      "click",
      () => {
        const at = document.querySelector("main [data-skip-target]")?.scrollTop;
        document.body.dataset.left = String(at);
      },
      { capture: true },
    ),
  );
  const left = () => page.evaluate(() => Number(document.body.dataset.left));
  const now = () => scroller.evaluate((element) => element.scrollTop);

  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await far.click();
  await expect(name).toBeVisible();
  const first = await left();
  expect(first).toBeGreaterThan(0);
  await page.getByRole("link", { name: "Characters" }).first().click();
  await expect(far).toBeInViewport();
  expect(await now()).toBeCloseTo(first, 0);

  await far.click();
  await expect(name).toBeVisible();
  const second = await left();
  await page.goBack();
  await expect(far).toBeInViewport();
  expect(await now()).toBeCloseTo(second, 0);
});

test("a failed save says so and retries; leaving with it unsaved asks", async ({ page }) => {
  const name = uniqueName("Mara");
  await importCards(page, [jsonCard("m.json", card(name))]);
  await openSheet(page, name);

  await page.route("**/api/characters/*", (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.continue(),
  );
  await page.getByLabel("Creator notes", { exact: true }).fill("Sceptical.");
  await expect(page.getByText("Not saved: can't reach Ephemera. Retrying").first()).toBeVisible();

  await page.getByRole("link", { name: "Characters" }).first().click();
  const leave = page.getByRole("alertdialog", { name: "Leave without saving?" });
  await expect(leave).toBeVisible();
  await leave.getByRole("button", { name: "Stay" }).click();

  await page.unroute("**/api/characters/*");
  await expect(page.locator("header").getByText("Saved", { exact: true })).toBeVisible({
    timeout: 15_000,
  });
});

test("duplicate, export and delete, with a chat draft that is never at risk", async ({ page }) => {
  const name = uniqueName("Ines");
  await importCards(page, [await pngCard("ines.png", card(name))]);
  // A chat draft makes any page navigation ask; exports must not navigate.
  await page.goto("/");
  await page.getByLabel("Message", { exact: true }).fill(canary("draft"));
  let dialogs = 0;
  page.on("dialog", (dialog) => {
    dialogs++;
    void dialog.dismiss();
  });
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Characters" })
    .click();
  await page.getByRole("searchbox", { name: "Search characters" }).fill(name);
  await editTile(page, name).click();

  for (const format of ["PNG", "JSON"] as const) {
    await page.getByRole("button", { name: "More actions" }).click();
    const item = page.getByRole("menuitem", { name: `Export as ${format}` });
    const href = (await item.getAttribute("href")) ?? "";
    const download = page.waitForEvent("download");
    await item.click();
    // The browser downloads rather than navigates, under the card's own name.
    const file = await download;
    expect(file.suggestedFilename()).toBe(`${name}.${format.toLowerCase()}`);
    // Playwright sends neither extraHTTPHeaders nor routes with browser downloads, so the
    // download itself meets the owner boundary (SWAG adds the headers in production). The
    // same link is fetched with the owner headers to check what it exports.
    const response = await page.request.get(href);
    expect(response.headers()["content-disposition"]).toContain("attachment;");
    const bytes = Buffer.from(await response.body());
    const exported =
      format === "PNG"
        ? JSON.parse(Buffer.from(pngText(bytes).ephemera ?? "", "base64").toString("utf8"))
        : JSON.parse(bytes.toString("utf8"));
    expect(exported).toMatchObject({
      format: "ephemera.character",
      version: 2,
      data: { name },
    });
    expect(exported.data).not.toHaveProperty("extensions");
    if (format === "PNG") {
      expect(pngText(bytes)).not.toHaveProperty("ccv3");
      expect(pngText(bytes)).not.toHaveProperty("chara");
    }
  }
  expect(dialogs).toBe(0);

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    `${name} (copy)`,
  );
  await expect(page.locator("#s-identity img")).toHaveJSProperty("complete", true);
  // Back is the character it was copied from, loaded again; Forward is the copy.
  await page.goBack();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
  await page.goForward();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    `${name} (copy)`,
  );

  const copyId = page.url().split("/").at(-1) ?? "";
  const { portrait } = await (await page.request.get(`/api/characters/${copyId}`)).json();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const confirm = page.getByRole("alertdialog", { name: `Delete ${name} (copy)?` });
  await expect(confirm.getByRole("button", { name: "Keep it" })).toBeFocused();
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/characters$/);
  expect((await page.request.get(`/api/characters/${copyId}`)).status()).toBe(404);
  expect(
    (await page.request.get(`/api/characters/${copyId}/portrait/image?v=${portrait}`)).status(),
  ).toBe(404);
  await page.getByRole("searchbox", { name: "Search characters" }).fill(name);
  await expect(page.getByRole("list", { name: "Characters" }).getByRole("link")).toHaveCount(1);

  // The chat draft survived all of it.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Chat" }).click();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue(/draft/);
});

test("a portrait upload accepts PNG and refuses SVG", async ({ page }) => {
  const name = uniqueName("Kestrel");
  await importCards(page, [jsonCard("k.json", card(name))]);
  await openSheet(page, name);
  const picker = page.locator('#s-identity input[type="file"]');

  await picker.setInputFiles({ name: "evil.png", mimeType: "image/png", buffer: Buffer.from(svg) });
  await expect(
    page.getByRole("alert").filter({ hasText: "Use a PNG, JPEG or WebP image." }),
  ).toBeVisible();

  const png = await pngCard("p.png", card("ignored"), 40, 60);
  await picker.setInputFiles(png);
  await expect(page.locator("#s-identity img")).toHaveJSProperty("complete", true);
  await expect(page.getByRole("button", { name: "Portrait actions" })).toBeVisible();
});

test("the chat speaks as the chosen character, and switching asks first", async ({ page }) => {
  const [first, second] = [uniqueName("Seraphina"), uniqueName("Mara")];
  await importCards(page, [
    await pngCard("s.png", card(first ?? "")),
    jsonCard("m.json", card(second ?? "")),
  ]);

  await page.setViewportSize({ width: 1440, height: 900 });
  await openChat(page, "mock-fast");
  await chooseCharacter(page, first ?? "");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(first ?? "");
  // The card's first message opens the chat.
  await expect(lastReply(page)).toContainText(`${first} looks up.`);
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  // The character is present once at the latest reply, resizing across desktop, tablet and phone.
  const presence = page.locator("[data-presence]");
  const portrait = presence.locator("img");
  for (const [width, expectedWidth] of [
    [1440, 160],
    [820, 112],
    [390, 96],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await expect(presence).toHaveCount(1);
    await expect(lastReply(page).locator("[data-presence]")).toHaveCount(1);
    await expect(portrait).toHaveJSProperty("complete", true);
    await expect.poll(async () => (await portrait.boundingBox())?.width).toBe(expectedWidth);
    await expect(messages(page).locator("img")).toHaveCount(1);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // Who speaks opens the turn, read once with its colon by assistive technology.
  expect(await lastReply(page).evaluate((turn) => turn.textContent)).toMatch(
    new RegExp(`^${first}: `),
  );

  await chooseCharacter(page, second ?? "", { confirm: false });
  await expect(messages(page)).toHaveCount(3);
  await chooseCharacter(page, second ?? "", { confirm: true });
  await expect(messages(page)).toHaveCount(1);
  await expect(lastReply(page)).toContainText(`${second} looks up.`);

  await chooseCharacter(page, "No character");
  await send(page, canary("in"));
  await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
  await expect(page.locator("[data-presence]")).toHaveCount(0);
  expect(await lastReply(page).evaluate((turn) => turn.textContent)).toMatch(/^Model: /);
});

/** How shown a card's Edit is: its plate's opacity, settled. */
const editShown = (page: Page, name: string) =>
  editTile(page, name).evaluate((link) => getComputedStyle(link.parentElement as Element).opacity);

test("with a hover, a card's portrait starts the chat and its Edit is shown without one", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = uniqueName("Hover");
  await createCharacterViaApi(page.request, name, { firstMessage: `${name} looks up.` });
  await page.goto("/characters");
  const card = tile(page, name);
  const edit = editTile(page, name);
  await expect(card).toBeVisible();
  // No Chat beside the caption: the card itself is the chat.
  await expect(card.getByRole("button")).toHaveCount(1);
  // Found without hovering: shown with the pointer away, and still with it over the portrait.
  await page.mouse.move(0, 0);
  await expect.poll(() => editShown(page, name)).toBe("1");
  await expect(edit).toBeVisible();
  const portrait = await card.locator("img, svg[data-icon='Mark']").first().boundingBox();
  await page.mouse.move(
    (portrait?.x ?? 0) + (portrait?.width ?? 0) / 2,
    (portrait?.y ?? 0) + (portrait?.height ?? 0) / 2,
  );
  await expect.poll(() => editShown(page, name)).toBe("1");
  await expect(edit).toHaveAccessibleName(`Edit ${name}`);

  await edit.click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
  await page.goBack();
  await card.getByRole("button", { name: `Chat with ${name}`, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
  await expect(lastReply(page)).toContainText(`${name} looks up.`);
});

test.describe("on touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("a card's Edit stays shown as its pen, a 44px target clear of the chat's button, and a tap on the portrait starts the chat", async ({
    page,
  }) => {
    const name = uniqueName("Touch");
    await createCharacterViaApi(page.request, name, { firstMessage: `${name} looks up.` });
    await page.goto("/characters");
    const edit = editTile(page, name);
    await expect(edit).toBeVisible();
    await expect.poll(() => editShown(page, name)).toBe("1");
    // The word is read, not drawn: the pen alone, a 44px target trailing the metadata.
    await expect(edit).toHaveAccessibleName(`Edit ${name}`);
    const chat = tile(page, name).getByRole("button", { name: `Chat with ${name}`, exact: true });
    const editBox = await edit.boundingBox();
    const chatBox = await chat.boundingBox();
    expect({ width: editBox?.width, height: editBox?.height }).toEqual({ width: 44, height: 44 });
    // Edit trails the metadata below the portrait and full-width name, with no overlapping target.
    expect((editBox?.y ?? 0) >= (chatBox?.y ?? 0) + (chatBox?.height ?? 0)).toBe(true);

    // The portrait answers as the chat's button, and a tap on it starts the chat.
    const portrait = await tile(page, name)
      .locator("img, svg[data-icon='Mark']")
      .first()
      .boundingBox();
    const x = (portrait?.x ?? 0) + (portrait?.width ?? 0) / 2;
    const y = (portrait?.y ?? 0) + (portrait?.height ?? 0) / 2;
    await expect
      .poll(() =>
        page.evaluate(
          ({ px, py }) => document.elementFromPoint(px, py)?.closest("button")?.ariaLabel ?? null,
          { px: x, py: y },
        ),
      )
      .toBe(`Chat with ${name}`);
    await page.touchscreen.tap(x, y);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
    await expect(lastReply(page)).toContainText(`${name} looks up.`);
  });
});

test("an empty library invites an import on the populated gallery's edges", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createCharacterViaApi(page.request, uniqueName("Edges"));
  const header = page.locator("main header");
  const edges = async () => {
    const title = await header.getByRole("heading", { level: 1 }).boundingBox();
    // The last action: AI Rework with a character to rework, Create with AI without one.
    const last = await header.getByRole("button").last().boundingBox();
    return { left: title?.x ?? Number.NaN, right: (last?.x ?? 0) + (last?.width ?? 0) };
  };
  await page.goto("/characters");
  await expect(page.getByRole("list", { name: "Characters" })).toBeVisible();
  const populated = await edges();

  await page.route("**/api/characters", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { characters: [] } })
      : route.continue(),
  );
  await page.reload();
  const heading = page.getByRole("heading", { name: "No characters yet" });
  await expect(heading).toBeVisible();
  // One container: the header keeps its edges, and the empty state starts on them.
  const empty = await edges();
  expect(Math.abs(empty.left - populated.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(empty.right - populated.right)).toBeLessThanOrEqual(1);
  expect(Math.abs(((await heading.boundingBox())?.x ?? 0) - populated.left)).toBeLessThanOrEqual(1);
  // Import and both quiet creation paths sit together in the empty state.
  const body = page.locator("main [data-skip-target]");
  await expect(body).toContainText(
    "Import a PNG or JSON card, or drop cards on this page, start a new one, or create one with AI. Characters are saved; chats are not.",
  );
  await expect(body.getByRole("button")).toHaveCount(3);
  await expect(body.getByRole("button", { name: "Import", exact: true })).toBeVisible();
  await expect(body.getByRole("button", { name: "Create with AI" })).toBeVisible();
});

test("the empty phone gallery wraps its actions and New opens the existing character editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/characters");
  const body = page.locator("main [data-skip-target]");
  const actions = body.getByRole("button");
  await expect(actions).toHaveText(["Import", "New", "Create with AI"]);
  for (const action of await actions.all()) {
    const box = await action.boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(360);
  }
  await actions.nth(0).focus();
  await page.keyboard.press("Tab");
  const manual = body.getByRole("button", { name: "New character", exact: true });
  await expect(manual).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(body.getByRole("button", { name: "Create with AI", exact: true })).toBeFocused();
  await manual.click();
  await expect(page).toHaveURL(/\/characters\/new$/);
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toBeVisible();
});

test("the phone Filter and order label keeps its checked count and drawer choices", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await createCharacterViaApi(page.request, uniqueName("Tagged"), { tags: ["harbour"] });
  await page.goto("/characters");
  const trigger = page.getByRole("button", { name: /^Filter and order/ });
  await expect(trigger).toHaveText("Filter and order");
  await trigger.click();
  const drawer = page.getByRole("dialog", { name: "Filter and order", exact: true });
  await drawer.getByRole("checkbox", { name: /harbour/ }).check();
  await drawer.getByRole("radio", { name: "Name", exact: true }).check();
  await drawer.getByRole("button", { name: "Close filter and order" }).click();
  await expect(trigger).toHaveText("Filter and order1");
  await expect(trigger).toHaveAccessibleName("Filter and order, 1 tags checked");
  await trigger.click();
  await expect(drawer.getByRole("checkbox", { name: /harbour/ })).toBeChecked();
  await expect(drawer.getByRole("radio", { name: "Name", exact: true })).toBeChecked();
});

for (const width of [320, 360, 390, 1440]) {
  test(`a card's caption is its pitch as plain text, in two lines at ${width}px, and the orders fit`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const told = uniqueName("Told");
    const tagged = uniqueName("Tagged");
    await createCharacterViaApi(page.request, told, {
      creatorNotes: `<img src="/x.png"> [{{char}}](https://example.org) looks for {{user}} ${"by the long harbour wall ".repeat(12)}.`,
      tags: ["harbour"],
    });
    await createCharacterViaApi(page.request, tagged, { tags: ["harbour"] });
    await page.goto("/characters");
    const chat = tile(page, told).getByRole("button");
    await expect(chat).toHaveAccessibleDescription(
      new RegExp(`^${told} looks for you by the long harbour wall .*…$`),
    );
    await expect(tile(page, tagged).getByRole("button")).toHaveAccessibleDescription("harbour");
    // Markup in the notes draws nothing: the card's one link is its Edit.
    await expect(tile(page, told).getByRole("link")).toHaveCount(1);
    await expect(tile(page, told).locator("img")).toHaveCount(0);
    const heights = await Promise.all(
      [told, tagged].map(async (name) => (await captionRow(page, name).boundingBox())?.height),
    );
    expect(heights[0]).toBe(heights[1]);
    // The tag still finds the character whose caption no longer shows it.
    await page.getByRole("searchbox", { name: "Search characters" }).fill("harbour");
    await expect(tile(page, told)).toBeVisible();
    await expectNoOverflow(page);
    if (width >= 720) return;

    await page.getByRole("button", { name: /^Filter and order/ }).click();
    const drawer = page.getByRole("dialog", { name: "Filter and order", exact: true });
    for (const order of ["Recently edited", "Name", "Recent stories"]) {
      const segment = drawer.getByRole("radio", { name: order, exact: true });
      const fits = await segment.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const box = node.getBoundingClientRect();
        const words = range.getBoundingClientRect();
        return (
          range.getClientRects().length === 1 &&
          words.left >= box.left &&
          words.right <= box.right &&
          box.right <= window.innerWidth
        );
      });
      expect(fits, order).toBe(true);
    }
    await drawer.getByRole("radio", { name: "Recent stories", exact: true }).check();
    await expect(drawer.getByRole("radio", { name: "Recent stories" })).toBeChecked();
  });
}

test("collection actions share the phone toolbar below the full gallery title", async ({
  page,
}) => {
  await createCharacterViaApi(page.request, uniqueName("Once"));
  const header = page.locator("main header");
  const body = page.locator("main [data-skip-target]");
  for (const width of [320, 390, 820]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/characters");
    await expect(page.getByRole("list", { name: "Characters" })).toBeVisible();
    await expect(header.getByRole("button", { name: "Import cards" })).toBeVisible();
    await expect(header.getByRole("button", { name: "New character" })).toBeVisible();
    await expect(header.getByRole("button", { name: "Create with AI" })).toHaveCount(1);
    await expect(body.getByRole("button", { name: "Create with AI" })).toHaveCount(0);
    const toolbar = header.getByRole("toolbar", { name: "Collection actions" });
    if (width < 720) {
      await expect(toolbar.getByRole("button")).toHaveText(["Import", "New", "Create with AI"]);
      const title = await header.getByRole("heading", { level: 1 }).boundingBox();
      const row = await toolbar.boundingBox();
      expect(row?.y).toBeGreaterThanOrEqual((title?.y ?? 0) + (title?.height ?? 0));
      for (const action of await toolbar.getByRole("button").all()) {
        const box = await action.boundingBox();
        if (!box) throw new Error("Missing collection action");
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(844);
      }
    } else {
      await expect(toolbar).toHaveCount(0);
    }
  }
});

test("an empty gallery shows its engraving, loaded from the app itself", async ({ page }) => {
  await page.goto("/characters");
  await expect(page.getByRole("heading", { name: "No characters yet" })).toBeVisible();
  const art = page.locator('[data-illustration="empty-characters"]');
  await expect(art).toBeVisible();
  await expect(art).toHaveAttribute("aria-hidden", "true");
  // Bundled and same-origin, so the policy lets it load (the fixture fails on any violation).
  await expect
    .poll(() => illustrationFile(art))
    .toEqual({ file: expect.stringMatching(/^empty-characters-/), sameOrigin: true, status: 200 });
});

test("a card without a portrait names its character once, below the cover", async ({ page }) => {
  const name = uniqueName("Unpainted");
  await createCharacterViaApi(page.request, name);
  await page.goto("/characters");
  const card = tile(page, name);
  await expect(card).toBeVisible();
  // The card still says the character's name, and the cover holds no second one.
  const chat = card.getByRole("button", { name: `Chat with ${name}`, exact: true });
  expect(await chat.evaluate((button, text) => button.textContent?.split(text).length, name)).toBe(
    2,
  );
  await expect(card.locator("svg[data-icon='Mark']")).toBeVisible();
});

test("on desktop the sheet's optional details wait in Card details", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = uniqueName("Details");
  await createCharacterViaApi(page.request, name, { creator: "Archive", characterVersion: "3" });
  await openSheet(page, name);
  const identity = page.locator("#s-identity");
  const nickname = identity.getByRole("textbox", { name: "Nickname" });
  await expect(identity.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
  await expect(nickname).toBeHidden();
  // Closed, its summary says what is set.
  const summary = identity.getByText("Card details", { exact: true });
  await expect(identity.locator("summary")).toContainText("Archive, version 3");
  await summary.click();
  await expect(nickname).toBeVisible();
  await expect(identity.getByRole("textbox", { name: "Creator" })).toHaveValue("Archive");
});

test("the gallery and sheet fit phone and desktop layouts and pass axe", async ({ page }) => {
  const name = uniqueName("Layout");
  await importCards(page, [await pngCard("l.png", card(name))]);
  for (const open of [() => page.goto("/characters"), () => openSheet(page, name)]) {
    await open();
    for (const { width, height } of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      expect(await seriousAxeViolations(page)).toEqual([]);
    }
  }
});

test("the gallery and sheet work from the keyboard", async ({ page }) => {
  const name = uniqueName("Keys");
  await importCards(page, [jsonCard("k.json", card(name))]);
  await page.goto("/characters");
  const search = page.getByRole("searchbox", { name: "Search characters" });
  await search.focus();
  await page.keyboard.type(name);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Tags" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Filter by tag" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Tags" })).toBeFocused();

  // A card's Chat comes first, and its keyboard focus shows the Edit; Tab reaches it.
  const edit = editTile(page, name);
  await tile(page, name)
    .getByRole("button", { name: `Chat with ${name}` })
    .focus();
  await expect.poll(() => editShown(page, name)).toBe("1");
  await page.keyboard.press("Tab");
  await expect(edit).toBeFocused();
  await expect.poll(() => editShown(page, name)).toBe("1");
  await page.keyboard.press("Enter");
  const nameField = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(nameField).toHaveValue(name);
  await page.getByRole("button", { name: "More actions" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Duplicate" })).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Alternate 1:/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Alternate 1" })).toBeVisible();
});

test("an imported portrait surfaces, and only fades under reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const name = uniqueName("Motion");
  await importCards(page, [await pngCard("m.png", card(name))]);
  const transition = await tile(page, name)
    .locator("img")
    .evaluate((img) => getComputedStyle(img).transitionProperty);
  expect(transition).toBe("opacity");

  await page.emulateMedia({ reducedMotion: "no-preference" });
  const second = uniqueName("Motion");
  await importCards(page, [await pngCard("n.png", card(second))]);
  const full = await tile(page, second)
    .locator("img")
    .evaluate((img) => getComputedStyle(img).transitionProperty);
  expect(full).toContain("filter");
});

test("going to the last section keeps the app in place, the sheet header in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  const id = await createCharacterViaApi(page.request, uniqueName("Jump"));
  await page.goto(`/characters/${id}`);
  await page.getByRole("button", { name: "Sections", exact: true }).click();
  await page.getByRole("menuitem", { name: "Creator notes" }).click();
  await expect(page.getByRole("textbox", { name: "Creator notes" })).toBeFocused();
  // Only the sheet scrolls; the app around it never moves, so its header stays at the top.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const moved: number[] = [];
        let element = document.querySelector("[data-skip-target]")?.parentElement ?? null;
        for (; element !== null; element = element.parentElement) moved.push(element.scrollTop);
        return moved.filter((top) => top !== 0);
      }),
    )
    .toEqual([]);
  const header = await page.getByRole("button", { name: "Sections", exact: true }).boundingBox();
  expect(header?.y).toBeGreaterThanOrEqual(0);
});

test("the sheet index marks the section you went to and the one you are editing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = await createCharacterViaApi(page.request, uniqueName("Index"));
  await page.goto(`/characters/${id}`);
  const index = page.getByRole("navigation", { name: "On this sheet" });
  const current = index.locator('[aria-current="location"]');
  await index.getByRole("link", { name: "Character's Note" }).click();
  await expect(current).toHaveText("Character's Note");
  await index.getByRole("link", { name: "Description" }).click();
  await expect(current).toHaveText("Description");
  // Editing a field marks its section, even one the band has not reached.
  await page.getByRole("textbox", { name: "Creator notes" }).focus();
  await expect(current).toHaveText("Creator notes");
});

/** Two people as the creator writes them, with uneven white space and line ends an edit must leave alone. */
const TWO_PEOPLE = [
  "<mara_voss>",
  "<backgroundstory>\nMara keeps the lamp.\r\nShe has no deputy.\n</backgroundstory>",
  "<appearance>Tall, grey eyes.</appearance>\r",
  "  <personality>\n\nCalm.\n</personality>",
  "<vocabulary>Short sentences.</vocabulary>",
  "</mara_voss>\r\n",
  "<bo_lind><appearance>Broad.</appearance></bo_lind>",
  "",
].join("\n");

const storedDescription = async (request: APIRequestContext, id: string) =>
  (
    (await (await request.get(`/api/characters/${id}`)).json()) as {
      card: { description: string };
    }
  ).card.description;

const descriptionView = (page: Page, view: "Sections" | "Text") =>
  page.getByRole("radiogroup", { name: "Show as" }).getByRole("radio", { name: view });

/** Puts focus and the caret at the end of a field's text (Chromium on macOS has no key that does). */
const focusEnd = (field: Locator) =>
  field.evaluate((node: HTMLTextAreaElement) => {
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  });

test("a tagged description opens as titled sections: an edit saves its own characters alone and keeps focus and caret", async ({
  page,
  request,
}) => {
  const name = uniqueName("Mara Voss");
  const id = await createCharacterViaApi(request, name, { description: TWO_PEOPLE });
  expect(await storedDescription(request, id)).toBe(TWO_PEOPLE);
  await page.goto(`/characters/${id}`);
  const section = page.locator("#s-description");
  await expect(section.getByRole("heading", { level: 3 })).toHaveText(["Mara Voss", "Bo Lind"]);
  await expect(section.getByRole("textbox")).toHaveCount(5);
  await expect(section).toContainText(`Who ${name} is.`);
  const background = page.getByRole("textbox", { name: "Mara Voss Background", exact: true });
  await expect(background).toHaveValue("Mara keeps the lamp.\nShe has no deputy.");

  // Typed in the middle, an end-of-line space included, across a save and a refetch of the card.
  await background.evaluate((field: HTMLTextAreaElement) => {
    field.focus();
    field.setSelectionRange(19, 19);
  });
  await page.keyboard.type(" lit ");
  await saved(page);
  await expect(background.locator("..").locator("[data-inline-save]")).toHaveText("Saved");
  const refetched = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" && response.url().endsWith(`/api/characters/${id}`),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await refetched;
  await expect(background).toBeFocused();
  await page.keyboard.type("now");
  await expect(background).toHaveValue("Mara keeps the lamp lit now.\nShe has no deputy.");
  const edited = TWO_PEOPLE.replace("lamp.", "lamp lit now.");
  await expect.poll(() => storedDescription(request, id)).toBe(edited);

  // White space typed at a section's end stays in its field.
  const bo = page.getByRole("textbox", { name: "Bo Lind Appearance", exact: true });
  await focusEnd(bo);
  await page.keyboard.type(" ");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Loud.");
  await expect(bo).toHaveValue("Broad. \nLoud.");
  const both = edited.replace("Broad.", "Broad. \nLoud.");
  await expect.poll(() => storedDescription(request, id)).toBe(both);

  // Text is the same field, raw; the choice holds while the sheet is open and Sections returns.
  await descriptionView(page, "Text").click();
  const raw = page.getByRole("textbox", { name: "Description", exact: true });
  await expect(raw).toHaveValue(both.replaceAll(/\r\n?/g, "\n"));
  await expect(section.getByRole("textbox")).toHaveCount(1);
  await page.getByRole("textbox", { name: "Creator notes" }).fill("Kept.");
  await saved(page);
  await expect(raw).toBeVisible();
  expect(await storedDescription(request, id)).toBe(both);
  await descriptionView(page, "Sections").click();
  await expect(bo).toHaveValue("Broad. \nLoud.");
});

test("a tag typed into a section hands the whole text to the raw field, caret and all", async ({
  page,
  request,
}) => {
  const description =
    "<ada>\n<appearance>\nTall.\n</appearance>\n<vocabulary>Dry.</vocabulary>\n</ada>";
  const id = await createCharacterViaApi(request, uniqueName("Ada"), { description });
  await page.goto(`/characters/${id}`);
  const section = page.locator("#s-description");
  const choice = page.getByRole("radiogroup", { name: "Show as" });
  // One subject needs no name beside its parts.
  const appearance = page.getByRole("textbox", { name: "Appearance", exact: true });
  await focusEnd(appearance);
  // Markup that is no part of the structure is prose.
  await page.keyboard.type(" <i>Very</i> </appearance>");
  const raw = page.getByRole("textbox", { name: "Description", exact: true });
  await expect(raw).toBeFocused();
  await expect(choice).toHaveCount(0);
  await expect(section.getByRole("status").filter({ hasText: "Nothing was lost." })).toBeVisible();
  await page.keyboard.type("!");
  const broken = description.replace("Tall.", "Tall. <i>Very</i> </appearance>!");
  await expect(raw).toHaveValue(broken);
  await expect.poll(() => storedDescription(request, id)).toBe(broken);

  // Repaired, the choice is back and the raw field keeps the caret.
  for (let at = 0; at < " </appearance>!".length; at++) await page.keyboard.press("Backspace");
  await expect(choice).toBeVisible();
  await expect(descriptionView(page, "Text")).toBeChecked();
  await expect(section.getByText("Nothing was lost.")).toHaveCount(0);
  await expect(raw).toBeFocused();
  await descriptionView(page, "Sections").click();
  await expect(appearance).toHaveValue("Tall. <i>Very</i>");
  const repaired = description.replace("Tall.", "Tall. <i>Very</i>");
  await expect.poll(() => storedDescription(request, id)).toBe(repaired);
});

test("sections typed into the raw field do not take it away; the next visit opens on them", async ({
  page,
  request,
}) => {
  const id = await createCharacterViaApi(request, uniqueName("Ada"), { description: "Ada." });
  await page.goto(`/characters/${id}`);
  const raw = page.getByRole("textbox", { name: "Description", exact: true });
  await expect(page.getByRole("radiogroup", { name: "Show as" })).toHaveCount(0);
  await raw.fill("<ada><appearance>Tall.</appearance></ada>");
  await expect(descriptionView(page, "Text")).toBeChecked();
  await expect(raw).toBeFocused();
  await saved(page);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Appearance", exact: true })).toHaveValue("Tall.");
});

test("a section takes what the rest of the description leaves of its limit", async ({
  page,
  request,
}) => {
  const wrap = (background: string, voice: string) =>
    `<ada><backgroundstory>${background}</backgroundstory><vocabulary>${voice}</vocabulary></ada>`;
  const left = 10;
  const filler = "a".repeat(CARD_LIMITS.textLength - wrap("", "Dry.").length - left);
  const id = await createCharacterViaApi(request, uniqueName("Ada"), {
    description: wrap(filler, "Dry."),
  });
  await page.goto(`/characters/${id}`);
  const voice = page.getByRole("textbox", { name: "Voice", exact: true });
  await focusEnd(voice);
  await page.keyboard.insertText("b".repeat(left + 5));
  await expect(voice).toHaveValue(`Dry.${"b".repeat(left)}`);
  await saved(page);
  await expect
    .poll(() => storedDescription(request, id))
    .toBe(wrap(filler, `Dry.${"b".repeat(left)}`));
});

test("a new line in a section with old line breaks fits where one character is left", async ({
  page,
  request,
}) => {
  const wrap = (voice: string) =>
    `<ada><backgroundstory>${"a".repeat(CARD_LIMITS.textLength - 88)}</backgroundstory><vocabulary>${voice}</vocabulary></ada>`;
  const voice = "Dry.\r\nShort.";
  const spare = CARD_LIMITS.textLength - wrap(voice).length;
  const full = `${voice}${"b".repeat(spare - 1)}`;
  const id = await createCharacterViaApi(request, uniqueName("Ada"), { description: wrap(full) });
  await page.goto(`/characters/${id}`);
  await focusEnd(page.getByRole("textbox", { name: "Voice", exact: true }));
  await page.keyboard.press("Enter");
  await saved(page);
  await expect.poll(() => storedDescription(request, id)).toBe(wrap(`${full}\n`));
});

test("the sheet index goes to the description's first section", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = await createCharacterViaApi(request, uniqueName("Index"), { description: TWO_PEOPLE });
  await page.goto(`/characters/${id}`);
  const index = page.getByRole("navigation", { name: "On this sheet" });
  await index.getByRole("link", { name: "Description" }).click();
  await expect(index.locator('[aria-current="location"]')).toHaveText("Description");
  await expect(
    page.getByRole("textbox", { name: "Mara Voss Background", exact: true }),
  ).toBeFocused();
});

test.describe("description sections on touch", () => {
  test.use({ hasTouch: true });
  test("sections fit phone, tablet and desktop, with full touch targets and no axe violations", async ({
    page,
    request,
  }, testInfo) => {
    const id = await createCharacterViaApi(request, uniqueName("Mara Voss"), {
      description: TWO_PEOPLE.replace("Calm.", "Calm, slow to trust and exact. ".repeat(40)),
    });
    for (const { name, width, height, scheme } of FORM_FACTORS) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.goto(`/characters/${id}`);
      const section = page.locator("#s-description");
      const boxes = section.getByRole("textbox");
      await expect(boxes).toHaveCount(5);
      for (const target of [...(await boxes.all()), ...(await section.getByRole("radio").all())])
        expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      // Long prose grows with its text instead of scrolling inside.
      expect(
        await page
          .getByRole("textbox", { name: "Mara Voss Personality", exact: true })
          .evaluate((field) => field.scrollHeight - field.clientHeight),
      ).toBeLessThanOrEqual(1);
      await expectNoOverflow(page);
      expect(await seriousAxeViolations(page)).toEqual([]);
      await section.screenshot({ path: testInfo.outputPath(`sections-${name}.png`) });
    }
  });
});
