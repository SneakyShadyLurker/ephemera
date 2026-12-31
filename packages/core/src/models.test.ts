import { describe, expect, it } from "vitest";
import { CREATOR_LIMITS } from "./creator/limits.ts";
import {
  creatorOutputTokens,
  DEFAULT_CONTEXT_LIMIT,
  effectiveWindow,
  effortFor,
  type ModelInfo,
  modelsFromCatalog,
  offeredEfforts,
} from "./models.ts";

const unknown = { contextWindow: null, outputLimit: null, reasoning: null, images: null };
const model = (facts: Partial<ModelInfo> = {}): ModelInfo => ({ id: "m", ...unknown, ...facts });

describe("a provider's model list", () => {
  const read = (entry: object) => modelsFromCatalog({ data: [{ id: "m", ...entry }] })?.[0];

  it("reads the rich catalog, without hidden, malformed and repeated entries", () => {
    const models = [
      {
        slug: "zeta",
        context_window: 262_144,
        max_tokens: 4_096,
        supported_reasoning_levels: [{ effort: "low" }, { effort: "max" }, { effort: "ultra" }],
      },
      { slug: "zeta", context_window: 5 },
      { slug: "image-model", visibility: "hide" },
      { display_name: "no slug" },
      { slug: "alpha", context_window: "272000", supported_reasoning_levels: "high" },
    ];
    expect(modelsFromCatalog({ models })).toEqual([
      model({ id: "alpha" }),
      {
        ...{ id: "zeta", contextWindow: 262_144, outputLimit: 4_096, images: null },
        // The chat endpoint refuses "ultra", listed or not.
        reasoning: ["low", "max"],
      },
    ]);
  });

  it.each<[string, object, Partial<ModelInfo>]>([
    [
      "OpenRouter",
      {
        top_provider: { context_length: 128_000, max_completion_tokens: 32_000 },
        architecture: { input_modalities: ["text", "image"] },
        reasoning: { supported_efforts: ["low", "high"] },
      },
      { contextWindow: 128_000, outputLimit: 32_000, reasoning: ["low", "high"], images: true },
    ],
    [
      "Mistral",
      { max_context_length: 32_768, capabilities: { vision: false } },
      { contextWindow: 32_768, images: false },
    ],
    [
      "DeepSeek",
      {
        context_window: 128_000,
        input_modalities: ["text"],
        effort: { supported_levels: ["high"] },
      },
      { contextWindow: 128_000, images: false, reasoning: ["high"] },
    ],
    ["vLLM", { max_model_len: 65_536 }, { contextWindow: 65_536 }],
    [
      "DeepInfra",
      { metadata: { context_length: 16_384, tags: ["vision"] } },
      { contextWindow: 16_384, images: true },
    ],
    ["xAI", { capabilities: { reasoning_effort: ["low"] } }, { reasoning: ["low"] }],
    ["a detailed list", { reasoning_efforts: ["medium"] }, { reasoning: ["medium"] }],
    ["a model that does not reason", { capabilities: { reasoning: false } }, { reasoning: [] }],
    // A wrong window fails replies where an unknown one asks the owner.
    ["llama.cpp's training context", { meta: { n_ctx_train: 131_072 } }, {}],
    ["a bare reasoning flag", { capabilities: { reasoning: true } }, {}],
    [
      "a field that is malformed, then one that is not",
      { context_window: "big", max_model_len: 0, context_length: 8_192, max_output_tokens: 1.5 },
      { contextWindow: 8_192 },
    ],
  ])("reads what %s reports, and nothing it does not", (_provider, entry, facts) => {
    expect(read(entry)).toEqual(model(facts));
  });

  it("reads the strongest answer format a model advertises", () => {
    const format = (entry: object) => read(entry)?.structuredOutput;
    expect(format({ supported_parameters: ["response_format", "structured_outputs"] })).toBe(
      "schema",
    );
    expect(format({ capabilities: { response_format: true, json_schema: false } })).toBe("json");
    expect(format({ response_format: false })).toBe("text");
    expect(format({ supported_parameters: ["tools"] })).toBeUndefined();
  });

  it("takes a bare array, and refuses what is no list or longer than any real one", () => {
    expect(modelsFromCatalog([{ id: "m" }])).toEqual([model()]);
    expect(modelsFromCatalog({ data: "m" })).toBeUndefined();
    const long = Array.from({ length: 2_001 }, (_, index) => ({ id: `m${index}` }));
    expect(modelsFromCatalog(long)).toBeUndefined();
  });
});

it("asks the creator's model for no more than it can write", () => {
  expect(creatorOutputTokens(undefined)).toBe(CREATOR_LIMITS.maxOutputTokens);
  expect(creatorOutputTokens(model({ outputLimit: 32_000 }))).toBe(32_000);
});

describe("reasoning effort", () => {
  it("offers what the model reports, and everything when it reports nothing", () => {
    expect(offeredEfforts(model({ reasoning: ["low", "high"] }))).toEqual([
      "provider-default",
      "low",
      "high",
    ]);
    expect(offeredEfforts(undefined)).toContain("max");
  });

  it.each<[ModelInfo["reasoning"], Parameters<typeof effortFor>[1], string]>([
    [["low", "high"], "high", "high"],
    [["low", "high"], "medium", "low"],
    [["medium", "high"], "low", "provider-default"],
    // Reasoning is never turned off in place of an effort.
    [["none", "high"], "low", "provider-default"],
    [null, "xhigh", "xhigh"],
  ])("of a model offering %j, sends for %s: %s", (reasoning, chosen, sent) => {
    expect(effortFor(model({ reasoning }), chosen)).toBe(sent);
  });
});

describe("the window a prompt is fitted to", () => {
  const WIDE = 262_144;
  it.each([
    ["the model's own, up to the default limit", WIDE, {}, {}, [DEFAULT_CONTEXT_LIMIT, "default"]],
    ["the owner's limit", WIDE, {}, { m: 16_384 }, [16_384, "owner"]],
    ["never past the model's window", 65_536, {}, { m: 200_000 }, [65_536, null]],
    ["the reported window over the owner's", 65_536, { m: 8_192 }, {}, [65_536, null]],
    ["the owner's window when none is reported", null, { m: 32_768 }, {}, [32_768, null]],
  ] as const)("is %s", (_case, contextWindow, contextWindows, contextLimits, [tokens, limit]) => {
    const window = effectiveWindow("m", [model({ contextWindow })], {
      contextWindows,
      contextLimits,
    });
    expect(window).toMatchObject({ tokens, limit });
  });

  it("is unknown rather than guessed, also for an id every object has", () => {
    const settings = { contextWindows: {}, contextLimits: { m: 8_192 } };
    expect(effectiveWindow("m", [model()], settings)).toBeNull();
    expect(effectiveWindow("constructor", undefined, settings)).toBeNull();
  });
});
