import type { Page } from "@playwright/test";
import { defaultPromptPreset, type PromptPreset } from "../packages/core/src/preset/prompt.ts";
import { defaultSamplerPreset } from "../packages/core/src/preset/sampler.ts";
import { jsonUpload, uniqueName } from "./support/cards.ts";
import { lastReply, openChat, send, upstreamRecords } from "./support/chat.ts";
import {
  choose,
  closeSession,
  createPresetViaApi,
  expectNoOverflow,
  FORM_FACTORS,
  openSession,
  saved,
  seriousAxeViolations,
} from "./support/entities.ts";
import { canary } from "./support/env.ts";
import { expect, test } from "./support/test.ts";

const importFile = (page: Page, name: string, content: unknown) =>
  page.locator('input[type="file"]').setInputFiles(jsonUpload(name, content));

const presetLink = (page: Page, kind: "Prompt" | "Sampler", name: string) =>
  page.getByRole("region", { name: `${kind} presets` }).getByRole("link", { name });

test("a prompt preset's blocks are switched, moved, added, placed in the chat and restored", async ({
  page,
}) => {
  await page.goto("/presets");
  await page.getByRole("button", { name: "New prompt preset" }).click();
  await expect(page).toHaveURL(/\/presets\/prompt\/[0-9a-f-]{36}$/);
  const name = page.getByRole("textbox", { name: "Name" });
  // The placeholder name is selected, ready to be typed over.
  await expect(name).toBeFocused();
  await page.keyboard.type("Slow burn");
  await expect(name).toHaveValue("Slow burn");

  await page.getByRole("switch", { name: "Send Persona description" }).click();
  await page.getByRole("button", { name: /^Example dialogue:/ }).click();
  await page.getByRole("button", { name: "Move Example dialogue earlier" }).click();

  // A template without its placeholder would drop the text: it is said, and never saved.
  const description = page.locator('[data-block="charDescription"]');
  await description.locator("[aria-expanded]").click();
  const template = description.getByRole("textbox", { name: "Template", exact: true });
  await template.fill("Missing placeholder");
  await expect(template).toHaveAttribute("aria-invalid", "true");
  await template.fill("[Scene: {{content}}]");

  await page.getByRole("button", { name: "Add block" }).click();
  await page.locator('input[name="block-name"]').fill("Stay in scene");
  await page.getByRole("button", { name: "Inside the chat" }).click();
  await page.getByRole("button", { name: "Send Stay in scene one message later" }).click();
  await page.getByRole("button", { name: "More for Stay in scene" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  const inChat = page.getByRole("list", { name: "Blocks inside the chat" });
  await expect(inChat).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(inChat).toContainText("Stay in scene");
  await saved(page);

  const id = page.url().split("/").at(-1);
  const response = await page.request.get(`/api/presets/prompt/${id}`);
  const { blocks } = ((await response.json()) as { preset: PromptPreset }).preset;
  const find = (block: string) => blocks.find((candidate) => candidate.id === block);
  expect(find("personaDescription")).toMatchObject({ enabled: false });
  expect(find("charDescription")).toMatchObject({ template: "[Scene: {{content}}]" });
  expect(blocks.filter((block) => "name" in block && block.name === "Stay in scene")).toEqual([
    expect.objectContaining({ depth: 3 }),
  ]);
  const order = blocks.map((block) => block.id);
  expect(order.indexOf("dialogueExamples")).toBe(order.indexOf("lorebookAfter") - 1);
  await page.reload();
  await expect(name).toHaveValue("Slow burn");
  await expect(inChat).toContainText("Stay in scene");
});

test("a SillyTavern preset imports as one preset of each kind with a report; other files say why not", async ({
  page,
}) => {
  const name = uniqueName("Harbourlight");
  await page.goto("/presets");
  await importFile(page, `${name}.json`, {
    temperature: 0.85,
    top_k: 40,
    prompts: [
      { identifier: "main", role: "user", content: "Write.", injection_position: 1 },
      { identifier: "nsfw", content: "Stay grounded." },
    ],
  });
  const report = page.getByRole("status").filter({ hasText: `Imported ${name}` });
  await expect(report).toContainText("as a prompt preset and a sampler preset");
  await report.getByRole("button", { name: "Show details" }).click();
  await expect(report).toContainText("The auxiliary prompt became the custom block");
  await expect(presetLink(page, "Sampler", name)).toContainText("Imported");
  await presetLink(page, "Prompt", name).click();
  await expect(page.getByRole("button", { name: /^Main prompt: User, 4 messages/ })).toBeVisible();

  await page.goto("/presets");
  await importFile(page, "card.json", { spec: "chara_card_v2", data: { name: "Mara" } });
  await expect(page.getByText("card.json was not imported:")).toBeVisible();
});

test("a preset exports as a file that imports as the same preset", async ({ page }) => {
  const preset = defaultPromptPreset(uniqueName("Native"));
  preset.actions = { continue: "Continue gently.", writeForMe: "Write a short response." };
  const id = await createPresetViaApi(page.request, "prompt", preset);
  await page.goto(`/presets/prompt/${id}`);
  await page.getByRole("button", { name: "More actions" }).click();
  const item = page.getByRole("menuitem", { name: "Export as JSON" });
  const href = (await item.getAttribute("href")) ?? "";
  const download = page.waitForEvent("download");
  await item.click();
  expect((await download).suggestedFilename()).toBe(`${preset.name}.json`);
  // A browser download carries none of the test's sign-in headers, so its link is read with them.
  const file = await (await page.request.get(href)).json();

  await page.goto("/presets");
  await importFile(page, "another-name.json", file);
  await expect(presetLink(page, "Prompt", preset.name)).toHaveCount(2);
  const { presets } = (await (await page.request.get("/api/presets/prompt")).json()) as {
    presets: (PromptPreset & { id: string })[];
  };
  const copy = presets.find((other) => other.name === preset.name && other.id !== id);
  expect(copy).toMatchObject(preset);
});

test("a sampler preset sends what it sets; Session's own model and effort win over it", async ({
  page,
}) => {
  const name = uniqueName("Balanced");
  await page.goto("/presets");
  await page.getByRole("button", { name: "New sampler preset" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await choose(page, "Model", "mock-fast");
  await page.getByRole("button", { name: "Set Temperature" }).click();
  await page.getByRole("textbox", { name: "Temperature" }).fill("0.7");
  await page.getByRole("button", { name: "Set Reply length" }).click();
  await choose(page, "Reasoning", "Low");
  await saved(page);

  const sent = async () => {
    const text = canary("in");
    await send(page, text);
    await expect(lastReply(page)).toHaveAttribute("data-status", "complete");
    const [record] = await upstreamRecords(text);
    return { model: record?.model, ...record?.sampling };
  };
  await openChat(page, "mock-slow");
  await openSession(page);
  await choose(page, "Sampler preset", name);
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toHaveText("mock-fast");
  await closeSession(page);
  const values = { temperature: 0.7, max_tokens: 1024 };
  expect(await sent()).toEqual({ model: "mock-fast", ...values, reasoning_effort: "low" });

  await openSession(page);
  await choose(page, "Model", "mock-slow");
  await choose(page, "Reasoning", "High");
  await closeSession(page);
  expect(await sent()).toEqual({ model: "mock-slow", ...values, reasoning_effort: "high" });
});

test("the preset screens fit every form factor and pass axe", async ({ page }) => {
  const prompt = await createPresetViaApi(page.request, "prompt", defaultPromptPreset("Layout"));
  const sampler = await createPresetViaApi(page.request, "sampler", {
    ...defaultSamplerPreset("Layout"),
    values: { ...defaultSamplerPreset().values, temperature: 0.9 },
  });
  for (const path of ["/presets", `/presets/prompt/${prompt}`, `/presets/sampler/${sampler}`]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    for (const { width, height, scheme } of FORM_FACTORS) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await expectNoOverflow(page);
      expect(await seriousAxeViolations(page), path).toEqual([]);
    }
  }
});
