import type { Page } from "@playwright/test";
import { uniqueName } from "./support/cards.ts";
import {
  chooseCharacter,
  chooseModel,
  clearChat,
  headerAction,
  lastReply,
  messages,
  moreAction,
  openChat,
  replyActions,
  replyCounter,
  send,
  upstreamRecords,
} from "./support/chat.ts";
import {
  choose,
  closeSession,
  createCharacterViaApi,
  createPresetViaApi,
  expectNoOverflow,
  FORM_FACTORS,
  openSession,
  seriousAxeViolations,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

const composer = (page: Page) => page.getByLabel("Message", { exact: true });
const complete = (page: Page) =>
  expect(lastReply(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });

/** A character whose card opens on three greetings. */
async function greeter(page: Page) {
  const name = uniqueName("Greeter");
  await createCharacterViaApi(page.request, name, {
    firstMessage: "Hello, {{user}}. First greeting.",
    alternateGreetings: ["Second greeting for {{user}}.", "Third greeting."],
  });
  return name;
}

test("a character's greetings open the chat, and the one picked is sent; Clear closes the character", async ({
  page,
}) => {
  const name = await greeter(page);
  await openChat(page, "mock-fast");
  await chooseCharacter(page, name);
  await expect(lastReply(page)).toContainText("Hello, User. First greeting.");
  await page.getByRole("button", { name: "Next greeting" }).click();
  await expect(lastReply(page)).toContainText("Second greeting for User.");

  // An open edit of the greeting is the user's: Clear asks. A greeting nobody touched is not.
  await moreAction(page, replyActions(page), "Edit");
  const field = lastReply(page).getByRole("textbox", { name: /^Edit / });
  await field.fill(canary("in"));
  await clearChat(page, false);
  await lastReply(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(field).toHaveCount(0);
  await headerAction(page, "Clear chat");
  await expect(messages(page)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Choose a character" })).toBeVisible();

  await chooseCharacter(page, name);
  await page.getByRole("button", { name: "Greeting 1 of 3" }).click();
  await page.getByRole("menuitemradio", { name: /Third greeting/ }).click();
  await expect(page.getByRole("button", { name: "Next greeting" })).toBeDisabled();
  const line = canary("in");
  await send(page, line);
  await complete(page);
  const [record] = await upstreamRecords(line);
  expect(record?.messages).toContainEqual({ role: "assistant", content: "Third greeting." });
});

test("a greeting that did not load says so and never shows half filled; Try again fills it once", async ({
  page,
}) => {
  const suffix = crypto.randomUUID().slice(0, 6);
  const [name, sampler] = [`Clockmaker ${suffix}`, `Short replies ${suffix}`];
  await createCharacterViaApi(page.request, name, {
    firstMessage: "Hello{{incvar::n}} from {{model}}: {{maxResponseTokens}}.",
  });
  await createPresetViaApi(page.request, "sampler", {
    name: sampler,
    values: {
      model: null,
      maxOutputTokens: 1_024,
      temperature: null,
      topP: null,
      frequencyPenalty: null,
      presencePenalty: null,
      seed: null,
      reasoning: "provider-default",
    },
  });
  await openChat(page, "mock-fast");
  const unavailable = "**/api/presets/sampler/*";
  await page.route(unavailable, (route) =>
    route.request().method() === "GET" ? route.fulfill({ status: 503 }) : route.fallback(),
  );
  await openSession(page);
  await choose(page, "Sampler preset", sampler);
  await closeSession(page);
  await chooseCharacter(page, name);
  const failed = page.getByRole("status").filter({ hasText: "The greeting didn't load" });
  await expect(failed).toBeVisible();
  await expect(messages(page)).toHaveCount(0);

  await page.unroute(unavailable);
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(messages(page).first()).toContainText("Hello1 from mock-fast: 1024.");
  await expect(failed).toHaveCount(0);
  // The greeting's variable is the chat's: a sent message reads it, filled once.
  const line = canary("in");
  await send(page, `Count {{getvar::n}} ${line}`);
  await complete(page);
  await expect(messages(page).nth(1)).toContainText(`Count 1 ${line}`);
});

test("replies: another, back and forth by button and key, replaced, continued, deleted and undone", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  const line = canary("in");
  await send(page, line);
  await complete(page);
  await expect(replyCounter(page)).toHaveCount(0);
  const actions = replyActions(page);
  await actions.getByRole("button", { name: "New reply" }).click();
  await expect(replyCounter(page)).toContainText("2 / 2");
  await complete(page);
  await actions.getByRole("button", { name: "Previous reply" }).click();
  await expect(replyCounter(page)).toContainText("1 / 2");
  // Left and Right step while the composer is empty.
  await composer(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect(replyCounter(page)).toContainText("2 / 2");
  await moreAction(page, actions, "Replace this reply");
  await expect.poll(async () => (await upstreamRecords(line)).length).toBe(3);
  await complete(page);
  await expect(replyCounter(page)).toContainText("2 / 2");

  await actions.getByRole("button", { name: "Continue" }).click();
  await expect(lastReply(page)).toContainText(line.replace("-in-", "-cont-"));
  await expect(lastReply(page)).toContainText(line.replace("-in-", "-out-"));
  await complete(page);

  await moreAction(page, actions, "Delete this alternate");
  await expect(replyCounter(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(replyCounter(page)).toContainText("2 / 2");

  await page.getByRole("button", { name: "Write for me" }).click();
  await expect(composer(page)).toHaveValue(new RegExp(line.replace("-in-", "-imp-")));
  await expect(messages(page)).toHaveCount(2);
  await composer(page).press("Enter");
  await expect(messages(page)).toHaveCount(4);
});

test("messages are edited and deleted by keyboard, an open edit survives leaving, and the next request has them", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  const first = canary("in");
  await send(page, first);
  await complete(page);
  const mine = page.getByRole("textbox", { name: "Edit your message" });

  await composer(page).press("ArrowUp");
  const reply = page.getByRole("textbox", { name: /^Edit .*'s reply$/ });
  await expect(reply).toBeFocused();
  await reply.press("Escape");
  await expect(composer(page)).toBeFocused();
  await composer(page).press("ControlOrMeta+ArrowUp");
  await expect(mine).toBeFocused();
  const edited = canary("in");
  await mine.fill(edited);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Characters" })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Characters" })).toBeVisible();
  await page.goBack();
  await expect(mine).toHaveValue(edited);
  await mine.press("ControlOrMeta+Enter");
  await expect(messages(page).first()).toContainText(edited);

  await moreAction(page, messages(page).first(), "Delete from here");
  await expect(messages(page)).toHaveCount(0);
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeFocused();
  await undo.click();
  await expect(messages(page)).toHaveCount(2);

  const next = canary("in");
  await send(page, next);
  await complete(page);
  const [record] = await upstreamRecords(next);
  expect(record?.messages.map((message) => message.content)).toContain(edited);
  expect(JSON.stringify(record?.messages)).not.toContain(first);
});

test("the context meter says when history is left out, and hides without a known window", async ({
  page,
}) => {
  await openChat(page, "mock-fast");
  const meter = page.getByRole("meter", { name: "Context" });
  await send(page, canary("in"));
  await complete(page);
  await expect(meter).toHaveAttribute("aria-valuetext", /^About [\d,]+ of 131,072 tokens/);
  // A turn this long, echoed by the mock, leaves no room for both it and its reply.
  await send(page, `${canary("in")} ${"word ".repeat(90_000)}`);
  await complete(page);
  await expect(meter).toHaveAttribute("aria-valuetext", /^Context window full/);
  await expect(page.locator("[data-trim-marker]")).toContainText("left out");
  await chooseModel(page, "mock-nowindow");
  await expect(meter).toHaveCount(0);
});

for (const { name: formFactor, width, height, scheme } of [FORM_FACTORS[0], FORM_FACTORS[2]]) {
  test(`the chat fits the ${formFactor} without serious axe violations`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    const character = await greeter(page);
    await openChat(page, "mock-fast");
    await chooseCharacter(page, character);
    await page.getByRole("button", { name: "Greeting 1 of 3" }).click();
    // The greeting picker: a menu, or a sheet on phones.
    const second = page
      .getByRole("dialog", { name: "Greetings" })
      .getByRole("button", { name: /Second greeting/ })
      .or(page.getByRole("menuitemradio", { name: /Second greeting/ }));
    await expect(second).toBeVisible();
    expect(await seriousAxeViolations(page)).toEqual([]);
    await second.click();
    await expect(lastReply(page)).toContainText("Second greeting");

    const line = canary("in");
    await send(page, line);
    await complete(page);
    // The reasoning stays closed until it is asked for.
    const thought = lastReply(page).getByText(line.replace("-in-", "-think-"));
    await expect(thought).toBeHidden();
    await lastReply(page).locator("summary").click();
    await expect(thought).toBeVisible();
    await expectNoOverflow(page);
    expect(await seriousAxeViolations(page)).toEqual([]);
  });
}

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("dragging the last reply sideways swipes it, and past the last writes another", async ({
    page,
  }) => {
    const features = page.waitForResponse(
      (response) => response.url().includes("motion-features") && response.ok(),
    );
    await openChat(page, "mock-fast");
    const line = canary("in");
    await send(page, line);
    await complete(page);
    // The drag's code loads on its own; it is mounted once the reply takes a drag.
    await features;
    await expect(lastReply(page).locator("[data-swipe]")).toHaveAttribute("draggable", "false");
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    const prose = lastReply(page).locator("[data-prose] p").first();
    const drag = async (dx: number) => {
      // The thread scrolls as the actions row appears: measure once the reply has stopped moving.
      await expect(replyActions(page)).toBeVisible();
      let last = "";
      await expect
        .poll(async () => {
          const now = JSON.stringify(await prose.boundingBox());
          const settled = now === last;
          last = now;
          return settled;
        })
        .toBe(true);
      const box = await prose.boundingBox();
      if (box === null) throw new Error("no reply");
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y, { steps: 8 });
      await page.mouse.up();
    };
    await drag(-160);
    await expect(replyCounter(page)).toContainText("2 / 2");
    await complete(page);
    await drag(160);
    await expect(replyCounter(page)).toContainText("1 / 2");
    expect(await upstreamRecords(line)).toHaveLength(2);
  });
});
