import { describe, expect, it } from "vitest";
import { CREATOR_LIMITS } from "./creator/limits.ts";
import {
  CONTEXT_WINDOW_RANGE,
  type ContextLimits,
  type ContextWindows,
  contextLimitsSchema,
  contextWindowsSchema,
  creatorOutputTokens,
  DEFAULT_CONTEXT_LIMIT,
  effectiveWindow,
  effortFor,
  type ModelInfo,
  modelsFromCatalog,
  offeredEfforts,
} from "./models.ts";

/** A representative CLIProxyAPI catalog for `/v1/models?client_version=` (fields trimmed). */
const catalog = {
  models: [
    {
      slug: "kimi-k3",
      display_name: "Kimi K3",
      context_window: 1_048_576,
      max_context_window: 1_048_576,
      supported_reasoning_levels: [
        { effort: "none", description: "No reasoning" },
        { effort: "low", description: "Fast responses" },
        { effort: "high", description: "Greater depth" },
        { effort: "max", description: "Maximum" },
        { effort: "ultra", description: "Listed, but the chat endpoint refuses it" },
      ],
      base_instructions: "long text the parser ignores",
      visibility: "list",
    },
    {
      slug: "glm-flash-low",
      context_window: 262_144,
      supported_reasoning_levels: [{ effort: "low", description: "Fast" }],
    },
    { slug: "no-window", supported_reasoning_levels: [] },
    { slug: "zero-window", context_window: 0 },
    { slug: "odd-window", context_window: "272000", supported_reasoning_levels: "high" },
  ],
};

describe("model catalog", () => {
  it("reads each model's context window and the reasoning efforts Ephemera can send", () => {
    const models = modelsFromCatalog(catalog);
    expect(models).toEqual([
      {
        id: "glm-flash-low",
        contextWindow: 262_144,
        outputLimit: null,
        reasoning: ["low"],
        images: null,
      },
      {
        id: "kimi-k3",
        contextWindow: 1_048_576,
        outputLimit: null,
        reasoning: ["none", "low", "high", "max"],
        images: null,
      },
      { id: "no-window", contextWindow: null, outputLimit: null, reasoning: [], images: null },
      { id: "odd-window", contextWindow: null, outputLimit: null, reasoning: null, images: null },
      { id: "zero-window", contextWindow: null, outputLimit: null, reasoning: null, images: null },
    ]);
  });

  it("leaves out entries the catalog hides", () => {
    const models = modelsFromCatalog({
      models: [
        { slug: "image-model", context_window: 8_192, visibility: "hide" },
        { slug: "odd-visibility", context_window: 8_192, visibility: 3 },
        catalog.models[1],
      ],
    });
    expect(models?.map((model) => model.id)).toEqual(["glm-flash-low", "odd-visibility"]);
  });

  it("reads the standard model list, with nothing reported beyond each id", () => {
    const models = modelsFromCatalog({
      object: "list",
      data: [
        { id: "zeta", object: "model", owned_by: "someone" },
        { id: "alpha", object: "model" },
        { id: "alpha", context_window: 8_192 },
        { object: "model" },
        { id: "x".repeat(201) },
      ],
    });
    expect(models).toEqual([
      { id: "alpha", contextWindow: null, outputLimit: null, reasoning: null, images: null },
      { id: "zeta", contextWindow: null, outputLimit: null, reasoning: null, images: null },
    ]);
    expect(modelsFromCatalog({ data: [{ id: "kimi-k3" }] })).toEqual([
      { id: "kimi-k3", contextWindow: null, outputLimit: null, reasoning: null, images: null },
    ]);
  });

  it("reads the rich fields a standard list entry carries", () => {
    const models = modelsFromCatalog({
      object: "list",
      data: [
        {
          id: "vision",
          context_window: 65_536,
          supported_reasoning_levels: [{ effort: "high" }],
          input_modalities: ["text", "image"],
        },
        { id: "hidden", visibility: "hide" },
      ],
    });
    expect(models).toEqual([
      { id: "vision", contextWindow: 65_536, outputLimit: null, reasoning: ["high"], images: true },
    ]);
  });

  it("refuses a standard list with more entries than any real one", () => {
    const data = Array.from({ length: 2_001 }, (_, i) => ({ id: `m${i}` }));
    expect(modelsFromCatalog({ object: "list", data })).toBeUndefined();
  });

  it("falls back to a valid standard list when a rich list is oversized", () => {
    const oversized = Array.from({ length: 2_001 }, (_, i) => ({ slug: `m${i}` }));
    expect(modelsFromCatalog({ models: oversized, data: [{ id: "kimi-k3" }] })).toEqual([
      { id: "kimi-k3", contextWindow: null, outputLimit: null, reasoning: null, images: null },
    ]);
  });

  it("returns undefined for a response that is not a catalog", () => {
    expect(modelsFromCatalog({ object: "list" })).toBeUndefined();
    expect(modelsFromCatalog({ data: "kimi-k3" })).toBeUndefined();
    expect(modelsFromCatalog({ list: [{ id: "kimi-k3" }] })).toBeUndefined();
    expect(modelsFromCatalog("nope")).toBeUndefined();
  });

  it("skips a malformed entry and keeps the others", () => {
    const models = modelsFromCatalog({
      models: [{ display_name: "no slug" }, { slug: "x".repeat(201) }, catalog.models[1]],
    });
    expect(models?.map((model) => model.id)).toEqual(["glm-flash-low"]);
  });

  it("reads whether a model takes images from its input modalities", () => {
    const models = modelsFromCatalog({
      models: [
        { slug: "vision", input_modalities: ["text", "image"] },
        { slug: "text-only", input_modalities: ["text"] },
        { slug: "silent" },
        { slug: "odd-modalities", input_modalities: "text,image" },
        { slug: "odd-items", input_modalities: ["text", 3] },
      ],
    });
    expect(models?.map(({ id, images }) => [id, images])).toEqual([
      ["odd-items", null],
      ["odd-modalities", null],
      ["silent", null],
      ["text-only", false],
      ["vision", true],
    ]);
  });

  it("keeps one entry per id", () => {
    const twice = { models: [catalog.models[0], { ...catalog.models[0], context_window: 5 }] };
    expect(modelsFromCatalog(twice)).toHaveLength(1);
  });
});

/** Trimmed `/models` answers in the shapes each provider documents. */
describe("model catalogs of other providers", () => {
  const only = (body: unknown) => {
    const models = modelsFromCatalog(body);
    expect(models).toHaveLength(1);
    return models?.[0];
  };

  it("reads OpenRouter's window, output limit, image input and efforts", () => {
    expect(
      only({
        data: [
          {
            id: "vendor/model",
            context_length: 200_000,
            top_provider: { context_length: 128_000, max_completion_tokens: 32_000 },
            architecture: { input_modalities: ["text", "image"] },
            reasoning: { supported_efforts: ["low", "high", "ultra"] },
            supported_parameters: ["reasoning", "include_reasoning"],
          },
        ],
      }),
    ).toEqual({
      id: "vendor/model",
      contextWindow: 200_000,
      outputLimit: 32_000,
      reasoning: ["low", "high"],
      images: true,
    });
  });

  it("falls back to OpenRouter's top provider window", () => {
    expect(only({ data: [{ id: "m", top_provider: { context_length: 128_000 } }] })).toEqual({
      id: "m",
      contextWindow: 128_000,
      outputLimit: null,
      reasoning: null,
      images: null,
    });
  });

  it("reads a detailed list with top-level reasoning efforts", () => {
    expect(
      only({
        object: "list",
        data: [
          {
            id: "m",
            context_length: 131_072,
            capabilities: { vision: true, reasoning: true },
            reasoning_efforts: ["medium", "xhigh"],
          },
        ],
      }),
    ).toEqual({
      id: "m",
      contextWindow: 131_072,
      outputLimit: null,
      reasoning: ["medium", "xhigh"],
      images: true,
    });
  });

  it("invents no efforts from a bare reasoning flag", () => {
    expect(only({ data: [{ id: "m", capabilities: { reasoning: true } }] })).toEqual({
      id: "m",
      contextWindow: null,
      outputLimit: null,
      reasoning: null,
      images: null,
    });
  });

  it("reads a model that reports no reasoning as offering none", () => {
    expect(only({ data: [{ id: "m", capabilities: { reasoning: false } }] })).toEqual({
      id: "m",
      contextWindow: null,
      outputLimit: null,
      reasoning: [],
      images: null,
    });
  });

  it("reads Together AI's bare array", () => {
    expect(only([{ id: "m", context_length: 32_768, type: "chat" }])).toEqual({
      id: "m",
      contextWindow: 32_768,
      outputLimit: null,
      reasoning: null,
      images: null,
    });
  });

  it("reads Groq's window", () => {
    expect(
      only({ object: "list", data: [{ id: "m", context_window: 131_072 }] })?.contextWindow,
    ).toBe(131_072);
  });

  it("reads Mistral's window and a vision flag that says no", () => {
    expect(
      only({ data: [{ id: "m", max_context_length: 32_768, capabilities: { vision: false } }] }),
    ).toEqual({
      id: "m",
      contextWindow: 32_768,
      outputLimit: null,
      reasoning: null,
      images: false,
    });
  });

  it("reads DeepSeek's window, modalities and effort levels", () => {
    expect(
      only({
        data: [
          {
            id: "m",
            context_window: 128_000,
            input_modalities: ["text"],
            effort: { supported_levels: ["high"] },
          },
        ],
      }),
    ).toEqual({
      id: "m",
      contextWindow: 128_000,
      outputLimit: null,
      reasoning: ["high"],
      images: false,
    });
  });

  it("uses max_tokens only as a last resort in rich entries with a serving window", () => {
    const rich = { slug: "m", context_window: 65_536, max_tokens: 4_096 };
    expect(only({ models: [rich] })?.outputLimit).toBe(4_096);
    expect(only({ models: [{ ...rich, max_output_tokens: 2_048 }] })?.outputLimit).toBe(2_048);
    expect(only({ models: [{ ...rich, context_window: 0 }] })?.outputLimit).toBeNull();
    expect(only({ models: [{ ...rich, max_tokens: "4096" }] })?.outputLimit).toBeNull();
    expect(only({ data: [{ id: "m", ...rich }] })?.outputLimit).toBeNull();
    expect(only([{ id: "m", ...rich }])?.outputLimit).toBeNull();
  });

  it("reports the strongest explicitly advertised structured format and leaves unknown models sparse", () => {
    const model = (entry: Record<string, unknown>) => only({ data: [{ id: "m", ...entry }] });
    expect(model({ supported_parameters: ["response_format"] })?.structuredOutput).toBe("json");
    expect(
      model({ supported_parameters: ["response_format", "structured_outputs"] })?.structuredOutput,
    ).toBe("schema");
    expect(model({ capabilities: { json_schema: true } })?.structuredOutput).toBe("schema");
    expect(model({ structured_outputs: true })?.structuredOutput).toBe("schema");
    expect(model({ supported_parameters: ["json_schema"] })?.structuredOutput).toBe("schema");
    expect(
      model({ capabilities: { response_format: true, structured_outputs: false } })
        ?.structuredOutput,
    ).toBe("json");
    expect(model({ response_format: false })?.structuredOutput).toBe("text");
    expect(model({ capabilities: { json_schema: false } })?.structuredOutput).toBe("text");
    expect(model({ structured_outputs: false, response_format: true })?.structuredOutput).toBe(
      "json",
    );
    expect(model({ supported_parameters: ["tools"] })).not.toHaveProperty("structuredOutput");
    expect(
      model({
        structured_outputs: "true",
        capabilities: { json_schema: "false" },
        supported_parameters: "response_format",
      }),
    ).not.toHaveProperty("structuredOutput");
  });

  it("reads an output limit from a top-level max_completion_tokens or max_output_tokens", () => {
    expect(only({ data: [{ id: "m", max_completion_tokens: 8_192 }] })?.outputLimit).toBe(8_192);
    expect(only({ data: [{ id: "m", max_output_tokens: 65_536 }] })?.outputLimit).toBe(65_536);
  });

  it("takes the first well-formed output limit", () => {
    const limit = (entry: Record<string, unknown>) =>
      only({ data: [{ id: "m", ...entry }] })?.outputLimit;
    expect(
      limit({
        max_completion_tokens: 4_096,
        top_provider: { max_completion_tokens: 8_192 },
        max_output_tokens: 16_384,
      }),
    ).toBe(4_096);
    expect(
      limit({ top_provider: { max_completion_tokens: 8_192 }, max_output_tokens: 16_384 }),
    ).toBe(8_192);
    expect(
      limit({
        max_completion_tokens: "4096",
        top_provider: { max_completion_tokens: null },
        max_output_tokens: 16_384,
      }),
    ).toBe(16_384);
    expect(limit({ max_completion_tokens: 0, max_output_tokens: 1.5 })).toBeNull();
  });

  it("reads vLLM's serving limit", () => {
    expect(only({ data: [{ id: "m", max_model_len: 65_536 }] })?.contextWindow).toBe(65_536);
  });

  it("never reads llama.cpp's training context as the window", () => {
    expect(only({ data: [{ id: "m", meta: { n_ctx_train: 131_072 } }] })).toEqual({
      id: "m",
      contextWindow: null,
      outputLimit: null,
      reasoning: null,
      images: null,
    });
  });

  it("reads DeepInfra's metadata window and vision tag", () => {
    expect(
      only({
        data: [{ id: "m", metadata: { context_length: 16_384, tags: ["vision", "reasoning"] } }],
      }),
    ).toEqual({ id: "m", contextWindow: 16_384, outputLimit: null, reasoning: null, images: true });
    expect(only({ data: [{ id: "m", metadata: { tags: ["reasoning"] } }] })?.images).toBeNull();
  });

  it("reads xAI's reasoning efforts", () => {
    expect(
      only({ data: [{ id: "m", capabilities: { reasoning_effort: ["low", "high"] } }] })?.reasoning,
    ).toEqual(["low", "high"]);
  });

  it("reads Ollama's list with nothing reported beyond each id", () => {
    expect(
      only({
        object: "list",
        data: [{ id: "llama3:8b", object: "model", created: 1_700_000_000, owned_by: "library" }],
      }),
    ).toEqual({
      id: "llama3:8b",
      contextWindow: null,
      outputLimit: null,
      reasoning: null,
      images: null,
    });
  });

  it("takes the first well-formed field and treats malformed ones as not reported", () => {
    expect(
      only({
        data: [
          {
            id: "m",
            context_window: "big",
            max_model_len: 0,
            context_length: 8_192,
            input_modalities: "text,image",
            capabilities: { vision: "yes" },
            metadata: { tags: ["vision"] },
            supported_reasoning_levels: "high",
            effort: { supported_levels: ["medium"] },
          },
        ],
      }),
    ).toEqual({
      id: "m",
      contextWindow: 8_192,
      outputLimit: null,
      reasoning: ["medium"],
      images: true,
    });
    expect(only({ data: [{ id: "m", top_provider: "x", metadata: [] }] })).toEqual({
      id: "m",
      contextWindow: null,
      outputLimit: null,
      reasoning: null,
      images: null,
    });
  });

  it("refuses a bare array with more entries than any real one", () => {
    expect(
      modelsFromCatalog(Array.from({ length: 2_001 }, (_, i) => ({ id: `m${i}` }))),
    ).toBeUndefined();
  });
});

describe("creator output tokens", () => {
  const model = (outputLimit: number | null) => ({
    id: "m",
    contextWindow: 262_144,
    outputLimit,
    reasoning: null,
    images: null,
  });

  it("asks for the creator's full output when the model reports no lower limit", () => {
    expect(creatorOutputTokens(undefined)).toBe(CREATOR_LIMITS.maxOutputTokens);
    expect(creatorOutputTokens(model(null))).toBe(CREATOR_LIMITS.maxOutputTokens);
    expect(creatorOutputTokens(model(1_000_000))).toBe(CREATOR_LIMITS.maxOutputTokens);
  });

  it("never asks for more than the model can write", () => {
    expect(creatorOutputTokens(model(32_000))).toBe(32_000);
  });
});

describe("offered reasoning efforts", () => {
  it("narrows to the model's reported efforts, after the model default", () => {
    expect(
      offeredEfforts({
        id: "a",
        contextWindow: 1,
        outputLimit: null,
        reasoning: ["low", "high"],
        images: null,
      }),
    ).toEqual(["provider-default", "low", "high"]);
  });

  it("offers max where the catalog reports it, and never ultra", () => {
    const [kimi] = modelsFromCatalog({ models: [catalog.models[0]] }) ?? [];
    expect(offeredEfforts(kimi)).toEqual(["provider-default", "none", "low", "high", "max"]);
    expect(offeredEfforts(kimi)).not.toContain("ultra");
  });

  it("offers only the model default when the model reports no reasoning", () => {
    expect(
      offeredEfforts({ id: "a", contextWindow: 1, outputLimit: null, reasoning: [], images: null }),
    ).toEqual(["provider-default"]);
  });

  it("offers every effort when support is not reported, or the model is unknown", () => {
    const all = ["provider-default", "none", "minimal", "low", "medium", "high", "xhigh", "max"];
    expect(
      offeredEfforts({
        id: "a",
        contextWindow: 1,
        outputLimit: null,
        reasoning: null,
        images: null,
      }),
    ).toEqual(all);
    expect(offeredEfforts(undefined)).toEqual(all);
  });

  describe("the effort sent for a chosen one", () => {
    const offering = (...reasoning: NonNullable<ModelInfo["reasoning"]>): ModelInfo => ({
      id: "a",
      contextWindow: 1,
      outputLimit: null,
      reasoning,
      images: null,
    });

    it("is the chosen effort when the model offers it", () => {
      expect(effortFor(offering("low"), "low")).toBe("low");
      expect(effortFor(offering("none", "high"), "none")).toBe("none");
      expect(effortFor(offering("low"), "provider-default")).toBe("provider-default");
    });

    it("is the nearest lower effort the model offers for one it lacks", () => {
      expect(effortFor(offering("low"), "xhigh")).toBe("low");
      expect(effortFor(offering("low", "high"), "medium")).toBe("low");
      expect(effortFor(offering("low", "high"), "max")).toBe("high");
      expect(effortFor(offering("minimal", "low", "medium", "max"), "xhigh")).toBe("medium");
    });

    it("is the model default when the model offers nothing lower", () => {
      expect(effortFor(offering("medium", "high"), "low")).toBe("provider-default");
      expect(effortFor(offering("low"), "none")).toBe("provider-default");
      expect(effortFor(offering(), "high")).toBe("provider-default");
    });

    it("never turns reasoning off in place of an effort", () => {
      expect(effortFor(offering("none", "high"), "low")).toBe("provider-default");
      expect(effortFor(offering("none", "low", "high", "max"), "minimal")).toBe("provider-default");
      expect(effortFor(offering("none", "low", "high", "max"), "medium")).toBe("low");
    });

    it("is the chosen effort when support is not reported, or the model is unknown", () => {
      expect(effortFor({ ...offering(), reasoning: null }, "xhigh")).toBe("xhigh");
      expect(effortFor(undefined, "xhigh")).toBe("xhigh");
    });
  });
});

describe("effective context window", () => {
  const reported = {
    id: "a",
    contextWindow: 262_144,
    outputLimit: null,
    reasoning: null,
    images: null,
  };
  const missing = {
    id: "b",
    contextWindow: null,
    outputLimit: null,
    reasoning: null,
    images: null,
  };

  const settings = (
    contextWindows: ContextWindows = {},
    contextLimits: ContextLimits = {},
  ): { contextWindows: ContextWindows; contextLimits: ContextLimits } => ({
    contextWindows,
    contextLimits,
  });
  const unlimited = { a: 262_144, b: 262_144, c: 262_144 };

  it("uses the reported window, whatever the owner set", () => {
    expect(effectiveWindow("a", [reported], settings({ a: 8_192 }, unlimited))).toEqual({
      tokens: 262_144,
      source: "catalog",
      model: 262_144,
      limit: null,
    });
  });

  it("uses the owner's window only when none is reported", () => {
    expect(effectiveWindow("b", [missing], settings({ b: 32_768 }))).toEqual({
      tokens: 32_768,
      source: "owner",
      model: 32_768,
      limit: null,
    });
    expect(effectiveWindow("c", [reported], settings({ c: 16_384 }))).toEqual({
      tokens: 16_384,
      source: "owner",
      model: 16_384,
      limit: null,
    });
    expect(effectiveWindow("c", undefined, settings({ c: 16_384 }))).toEqual({
      tokens: 16_384,
      source: "owner",
      model: 16_384,
      limit: null,
    });
  });

  it("caps a larger reported window at the default limit", () => {
    expect(effectiveWindow("a", [reported], settings())).toEqual({
      tokens: DEFAULT_CONTEXT_LIMIT,
      source: "catalog",
      model: 262_144,
      limit: "default",
    });
    expect(DEFAULT_CONTEXT_LIMIT).toBe(131_072);
  });

  it("fits to a stored limit below the window", () => {
    expect(effectiveWindow("a", [reported], settings({}, { a: 16_384 }))).toEqual({
      tokens: 16_384,
      source: "catalog",
      model: 262_144,
      limit: "owner",
    });
  });

  it("clamps a stored limit above the window to the window", () => {
    const small = {
      id: "a",
      contextWindow: 65_536,
      outputLimit: null,
      reasoning: null,
      images: null,
    };
    expect(effectiveWindow("a", [small], settings({}, { a: 200_000 }))).toEqual({
      tokens: 65_536,
      source: "catalog",
      model: 65_536,
      limit: null,
    });
  });

  it("caps the owner's window the same way", () => {
    expect(effectiveWindow("b", [missing], settings({ b: 1_000_000 }))).toEqual({
      tokens: DEFAULT_CONTEXT_LIMIT,
      source: "owner",
      model: 1_000_000,
      limit: "default",
    });
    expect(effectiveWindow("b", [missing], settings({ b: 1_000_000 }, { b: 8_192 }))).toEqual({
      tokens: 8_192,
      source: "owner",
      model: 1_000_000,
      limit: "owner",
    });
  });

  it("says which limit reduced the window: the owner's, the default, or none", () => {
    expect(effectiveWindow("a", [reported], settings())?.limit).toBe("default");
    expect(effectiveWindow("a", [reported], settings({}, { a: 131_072 }))?.limit).toBe("owner");
    // A limit at or above the window reduces nothing.
    expect(effectiveWindow("a", [reported], settings({}, unlimited))?.limit).toBeNull();
    const exact = {
      id: "a",
      contextWindow: DEFAULT_CONTEXT_LIMIT,
      outputLimit: null,
      reasoning: null,
      images: null,
    };
    expect(effectiveWindow("a", [exact], settings())?.limit).toBeNull();
  });

  it("reads only the model's own entries, whatever its id", () => {
    const inherited = {
      id: "constructor",
      contextWindow: 262_144,
      outputLimit: null,
      reasoning: null,
      images: null,
    };
    expect(effectiveWindow("constructor", [inherited], settings())).toEqual({
      tokens: DEFAULT_CONTEXT_LIMIT,
      source: "catalog",
      model: 262_144,
      limit: "default",
    });
    expect(effectiveWindow("constructor", undefined, settings())).toBeNull();
    expect(effectiveWindow("toString", [missing], settings())).toBeNull();
  });

  it("is null when neither exists, whatever the limit: never a guessed budget", () => {
    expect(effectiveWindow("b", [missing], settings())).toBeNull();
    expect(effectiveWindow("b", undefined, settings())).toBeNull();
    expect(effectiveWindow("b", [missing], settings({}, { b: 8_192 }))).toBeNull();
  });
});

describe("owner-set context windows", () => {
  it("accepts windows within range for model ids", () => {
    expect(contextWindowsSchema.parse({ "kimi-k3": 32_768 })).toEqual({ "kimi-k3": 32_768 });
  });

  it("rejects out-of-range, fractional and oversized maps", () => {
    const { min, max } = CONTEXT_WINDOW_RANGE;
    expect(contextWindowsSchema.safeParse({ a: min - 1 }).success).toBe(false);
    expect(contextWindowsSchema.safeParse({ a: max + 1 }).success).toBe(false);
    expect(contextWindowsSchema.safeParse({ a: 4_096.5 }).success).toBe(false);
    expect(contextWindowsSchema.safeParse({ ["x".repeat(201)]: 4_096 }).success).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`m${i}`, 4_096]));
    expect(contextWindowsSchema.safeParse(many).success).toBe(false);
  });

  it("accepts context limits within range for model ids", () => {
    expect(contextLimitsSchema.parse({ "kimi-k3": 16_384 })).toEqual({ "kimi-k3": 16_384 });
  });

  it("rejects out-of-range, fractional and oversized maps of context limits", () => {
    const { min, max } = CONTEXT_WINDOW_RANGE;
    expect(contextLimitsSchema.safeParse({ a: min - 1 }).success).toBe(false);
    expect(contextLimitsSchema.safeParse({ a: max + 1 }).success).toBe(false);
    expect(contextLimitsSchema.safeParse({ a: 4_096.5 }).success).toBe(false);
    expect(contextLimitsSchema.safeParse({ ["x".repeat(201)]: 4_096 }).success).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`m${i}`, 4_096]));
    expect(contextLimitsSchema.safeParse(many).success).toBe(false);
  });
});
