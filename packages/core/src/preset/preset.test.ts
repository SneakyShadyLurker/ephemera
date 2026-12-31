import { describe, expect, it } from "vitest";
import { plainPromptPreset } from "../../test-fixtures/preset.ts";
import { upgradeLegacyPromptPreset } from "../imports/prompt-upgrade.ts";
import {
  DEFAULT_AUTHORS_NOTE,
  defaultPromptPreset,
  defaultSamplerPreset,
  PRESET_LIMITS,
  type PromptBlock,
  promptPresetPatchRequestSchema,
  promptPresetSchema,
  samplerPresetSchema,
} from "./index.ts";

const custom = (overrides: object = {}) => ({
  kind: "custom",
  id: crypto.randomUUID(),
  name: "Tone",
  role: "system",
  content: "Keep the pace slow.",
  enabled: true,
  depth: null,
  ...overrides,
});

describe("prompt presets", () => {
  const preset = plainPromptPreset();
  const accepts = (blocks: unknown[]) =>
    promptPresetSchema.safeParse({ ...preset, blocks }).success;
  const without = (id: string) => preset.blocks.filter((block) => block.id !== id);

  it("hold each built-in block once, the cast's at most once", () => {
    expect(promptPresetSchema.parse(defaultPromptPreset())).toEqual(defaultPromptPreset());
    expect(accepts(without("chatHistory"))).toBe(false);
    expect(accepts([...preset.blocks, preset.blocks[0]])).toBe(false);
    expect(accepts(without("castAnchors"))).toBe(true);
  });

  it("hold custom blocks up to their limit, each under its own id", () => {
    const blocks = (count: number) => Array.from({ length: count }, () => custom({ depth: 0 }));
    const block = custom();
    expect(accepts([...preset.blocks, ...blocks(PRESET_LIMITS.customBlocks)])).toBe(true);
    expect(accepts([...preset.blocks, ...blocks(PRESET_LIMITS.customBlocks + 1)])).toBe(false);
    expect(accepts([...preset.blocks, block, block])).toBe(false);
  });

  it("refuse a source template that would drop the block's text", () => {
    const templated = (template: string) =>
      preset.blocks.map((block) => (block.kind === "source" ? { ...block, template } : block));
    expect(accepts(templated("[{{content}}]"))).toBe(true);
    expect(accepts(templated("[{{description}}]"))).toBe(false);
  });

  it("without an Author's Note read as the default one, which a patch never brings back", () => {
    const { authorsNote: _note, ...noteless } = preset;
    expect(promptPresetSchema.parse(noteless).authorsNote).toEqual(DEFAULT_AUTHORS_NOTE);
    expect(promptPresetPatchRequestSchema.parse({ name: "Renamed", revision: 1 })).toEqual({
      name: "Renamed",
      revision: 1,
    });
  });
});

it("a new sampler preset overrides nothing, and values outside a range are refused", () => {
  const { reasoning, ...sent } = defaultSamplerPreset().values;
  expect(Object.values(sent).every((value) => value === null)).toBe(true);
  expect(reasoning).toBe("provider-default");
  const accepts = (temperature: number) =>
    samplerPresetSchema.safeParse({ name: "P", values: { ...sent, reasoning, temperature } })
      .success;
  expect([accepts(0.7), accepts(9)]).toEqual([true, false]);
});

it("upgrades a stored preset's wrappers once: templates where they hold the text, blocks where not", () => {
  const { actions: _actions, ...preset } = plainPromptPreset();
  const wide = "x".repeat(PRESET_LIMITS.blockText);
  const upgraded = upgradeLegacyPromptPreset({
    ...preset,
    blocks: [...preset.blocks, custom({ content: `<BOT>${wide}` })],
    formats: {
      persona: "[<BOT>: {{persona}}]",
      lorebook: "Remember the harbour.",
      newChat: "[Start a new Chat]",
      continueNudge: "Go on, <BOT>.",
      impersonation: "Write <USER>.",
    },
  });
  const find = (id: PromptBlock["id"]) => upgraded.blocks.find((block) => block.id === id);
  expect(find("personaDescription")).toMatchObject({ template: "[{{char}}: {{content}}]" });
  expect(find("lorebookBefore")).toMatchObject({ enabled: false });
  expect(
    upgraded.blocks.flatMap((block) => (block.kind === "custom" ? [block.content] : [])),
  ).toEqual(["Remember the harbour.", "Remember the harbour.", `{{char}}${wide}`]);
  expect(upgraded.actions).toEqual({ continue: "Go on, {{char}}.", writeForMe: "Write {{user}}." });
  expect(upgradeLegacyPromptPreset(upgraded)).toEqual(upgraded);
});
