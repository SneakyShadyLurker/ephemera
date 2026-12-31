import { expect, it } from "vitest";
import { DEFAULT_AUTHORS_NOTE, PRESET_LIMITS, type PromptBlock } from "./index.ts";
import { fromSillyTavern } from "./sillytavern.ts";

let counter = 0;
const newId = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;

const marker = (identifier: string, name: string) => ({
  identifier,
  name,
  system_prompt: true,
  marker: true,
});

/**
 * A SillyTavern Chat Completion preset, synthetic, built from the documented
 * field names and the default preset's shape.
 */
function stPreset(overrides: Record<string, unknown> = {}) {
  return {
    chat_completion_source: "custom",
    custom_model: "kimi-k3",
    openai_model: "gpt-4-turbo",
    temperature: 0.85,
    frequency_penalty: 0.1,
    presence_penalty: 0,
    top_p: 0.95,
    top_k: 40,
    top_a: 0,
    min_p: 0.05,
    repetition_penalty: 1,
    openai_max_context: 32_768,
    openai_max_tokens: 1_200,
    seed: -1,
    reasoning_effort: "max",
    stream_openai: true,
    names_behavior: 0,
    personality_format: "[{{char}}'s personality: {{personality}}]",
    scenario_format: "[Scenario: {{scenario}}]",
    new_chat_prompt: "[Start a new Chat]",
    new_example_chat_prompt: "[Example Chat]",
    continue_nudge_prompt: "[Keep going, {{char}}.]",
    impersonation_prompt: "[Write as {{user}}.]",
    continue_postfix: "\n",
    continue_prefill: false,
    assistant_impersonation: "",
    wi_format: "{0}",
    prompts: [
      {
        identifier: "main",
        name: "Main Prompt",
        system_prompt: true,
        role: "system",
        content: "Write {{char}}'s next reply.",
      },
      {
        identifier: "nsfw",
        name: "Auxiliary Prompt",
        system_prompt: true,
        role: "system",
        content: "Keep it grounded.",
      },
      marker("dialogueExamples", "Chat Examples"),
      {
        identifier: "jailbreak",
        name: "Post-History Instructions",
        system_prompt: true,
        role: "system",
        content: "Two paragraphs.",
        forbid_overrides: true,
      },
      marker("chatHistory", "Chat History"),
      marker("worldInfoAfter", "World Info (after)"),
      marker("worldInfoBefore", "World Info (before)"),
      {
        identifier: "enhanceDefinitions",
        name: "Enhance Definitions",
        system_prompt: true,
        role: "system",
        content: "Add lore.",
      },
      marker("charDescription", "Char Description"),
      marker("charPersonality", "Char Personality"),
      marker("scenario", "Scenario"),
      marker("personaDescription", "Persona Description"),
      {
        identifier: "a1b2",
        name: "Stay in scene",
        system_prompt: false,
        role: "system",
        content: "Keep the storm present.",
        injection_position: 1,
        injection_depth: 4,
        injection_order: 100,
      },
      {
        identifier: "c3d4",
        name: "Voice",
        system_prompt: false,
        role: "user",
        content: "Short lines.",
        injection_position: 0,
        injection_depth: 4,
      },
    ],
    prompt_order: [
      {
        character_id: 100000,
        order: [{ identifier: "main", enabled: true }],
      },
      {
        character_id: 100001,
        order: [
          { identifier: "main", enabled: true },
          { identifier: "worldInfoBefore", enabled: true },
          { identifier: "personaDescription", enabled: true },
          { identifier: "charDescription", enabled: true },
          { identifier: "charPersonality", enabled: true },
          { identifier: "scenario", enabled: true },
          { identifier: "enhanceDefinitions", enabled: false },
          { identifier: "nsfw", enabled: true },
          { identifier: "c3d4", enabled: true },
          { identifier: "worldInfoAfter", enabled: true },
          { identifier: "dialogueExamples", enabled: true },
          { identifier: "chatHistory", enabled: true },
          { identifier: "a1b2", enabled: true },
          { identifier: "jailbreak", enabled: true },
        ],
      },
    ],
    ...overrides,
  };
}

const options = { newId, models: ["kimi-k3", "qwen3.8-max"] };

function imported(overrides: Record<string, unknown> = {}) {
  const result = fromSillyTavern(stPreset(overrides), "Harbourlight", options);
  if (!result.ok) throw new Error(`not imported: ${result.reason}`);
  return result;
}

const ids = (blocks: PromptBlock[]) =>
  blocks.map((block) => (block.kind === "custom" ? block.name : block.id));

it("keeps the prompt order, texts, roles, states and places", () => {
  const { prompt, report } = imported();
  expect(prompt.name).toBe("Harbourlight");
  expect(ids(prompt.blocks)).toEqual([
    "main",
    "lorebookBefore",
    "personaDescription",
    "charDescription",
    "Enhance Definitions",
    "Auxiliary Prompt",
    "Voice",
    "lorebookAfter",
    "dialogueExamples",
    "chatHistory",
    "Stay in scene",
    "postHistory",
  ]);
  const find = (name: string) => prompt.blocks[ids(prompt.blocks).indexOf(name)];
  expect(find("main")).toEqual({
    kind: "text",
    id: "main",
    enabled: true,
    content: "Write {{char}}'s next reply.",
  });
  expect(find("Enhance Definitions")).toMatchObject({ content: "Add lore.", enabled: false });
  expect(find("Stay in scene")).toMatchObject({ role: "system", depth: 4 });
  expect(find("Voice")).toMatchObject({ role: "user", depth: null });
  expect(prompt.actions).toEqual({
    continue: "[Keep going, {{char}}.]",
    writeForMe: "[Write as {{user}}.]",
  });
  expect(prompt.authorsNote).toEqual(DEFAULT_AUTHORS_NOTE);
  // Cards hold no personality or scenario and lock nothing here: left out, and said so.
  const skipped = report.skipped.join("\n");
  expect(skipped).toContain("Prompts left out: Char Personality, Scenario.");
  expect(skipped).toMatch(/formats were left out/);
  expect(skipped).toMatch(/locks were left out/);
});

it("maps the sampler, and names every setting it leaves out", () => {
  const { sampler, report } = imported();
  expect(sampler).toEqual({
    name: "Harbourlight",
    values: {
      model: "kimi-k3",
      maxOutputTokens: 1_200,
      temperature: 0.85,
      topP: 0.95,
      frequencyPenalty: 0.1,
      presencePenalty: 0,
      seed: null,
      reasoning: "max",
    },
  });
  const skipped = report.skipped.join("\n");
  for (const name of ["Top K, Top A, Min P, Repetition penalty", "Context size", "stream_openai"])
    expect(skipped).toContain(name);
});

it("leaves out sampler values it cannot use and a model the provider lacks", () => {
  const { sampler, report } = imported({
    temperature: 3,
    top_p: "high",
    seed: 42,
    custom_model: "not-offered",
    // Looked up in a table: an inherited name is no entry of it.
    reasoning_effort: "constructor",
  });
  expect(sampler.values).toMatchObject({
    temperature: null,
    topP: null,
    seed: 42,
    model: null,
    reasoning: "provider-default",
  });
  const skipped = report.skipped.join("\n");
  expect(skipped).toContain("Temperature, Top-p, Reasoning: outside");
  expect(skipped).toContain("not-offered");
});

it("keeps an edited main prompt's role, place, order and triggers", () => {
  const prompts = stPreset().prompts.map((prompt) =>
    prompt.identifier === "main"
      ? {
          ...prompt,
          role: "assistant",
          injection_position: 1,
          injection_depth: 2,
          injection_order: 50,
          injection_trigger: ["swipe", "unknown"],
        }
      : prompt,
  );
  const { prompt, report } = imported({ prompts });
  expect(prompt.blocks[0]).toMatchObject({
    role: "assistant",
    depth: 2,
    order: 50,
    triggers: ["swipe"],
  });
  expect(report.changed.join("\n")).toMatch(/Unknown generation triggers/);
});

it("without a prompt order takes the prompts' own, and adds a built-in the file lacks", () => {
  const prompts = stPreset().prompts.filter((prompt) => prompt.identifier !== "personaDescription");
  const { prompt, report } = imported({ prompts, prompt_order: undefined });
  expect(ids(prompt.blocks).slice(0, 2)).toEqual(["main", "Auxiliary Prompt"]);
  expect(prompt.blocks.at(-1)).toMatchObject({ id: "personaDescription", enabled: true });
  expect(report.changed.join("\n")).toMatch(/Persona description was not in the preset's order/);
});

it("fills the custom block limit with ordered prompts first, then unused ones switched off", () => {
  const prompts = Array.from({ length: PRESET_LIMITS.customBlocks + 2 }, (_, index) => ({
    identifier: `p${index}`,
    name: `Prompt ${index}`,
    content: "Text.",
  }));
  const last = prompts.at(-1)?.identifier;
  const { prompt, report } = imported({
    prompts,
    prompt_order: [{ character_id: 100_001, order: [{ identifier: last, enabled: true }] }],
    // A wrapper that is an instruction of its own takes one of the places.
    new_chat_prompt: "Begin at midnight.",
  });
  const customs = prompt.blocks.filter((block) => block.kind === "custom");
  expect(customs).toHaveLength(PRESET_LIMITS.customBlocks);
  expect(customs.map((block) => block.content)).toContain("Begin at midnight.");
  expect(customs.filter((block) => block.name.startsWith("Prompt "))[0]).toMatchObject({
    name: `Prompt ${prompts.length - 1}`,
    enabled: true,
  });
  expect(customs.filter((block) => !block.enabled)).toHaveLength(PRESET_LIMITS.customBlocks - 2);
  expect(report.skipped.join("\n")).toMatch(
    /Prompts left out: Prompt \d+, Prompt \d+, Prompt \d+\./,
  );
});

it.each([
  ["a character card", { spec: "chara_card_v2", data: { name: "Mara" } }, "not_a_preset"],
  ["a text completion preset", { temp: 0.7, rep_pen: 1.1 }, "not_a_preset"],
  [
    "a prompt past the text limit",
    { prompts: [{ identifier: "main", content: "x".repeat(PRESET_LIMITS.blockText + 1) }] },
    "too_large",
  ],
])("refuses %s", (_label, file, reason) => {
  expect(fromSillyTavern(file, "X", options)).toEqual({ ok: false, reason });
});
