import { describe, expect, it } from "vitest";
import mossTemplate from "../../../../apps/server/test/fixtures/workflows/moss-fixture.json" with {
  type: "json",
};
import { detectWorkflow } from "./detect.ts";
import { finalizeWorkflow } from "./finalize.ts";
import { WORKFLOW_LIMITS, type WorkflowGraph } from "./graph.ts";
import type { NodeMeta, NodeMetaMap } from "./meta.ts";
import { normalizeWorkflow } from "./normalize.ts";
import type { WorkflowChoices } from "./slots.ts";

const metaOf = (entries: Record<string, Partial<NodeMeta>>): NodeMetaMap =>
  new Map(
    Object.entries(entries).map(([classType, meta]) => [
      classType,
      { outputNode: false, inputs: {}, ...meta },
    ]),
  );

/** Normalized and detected, as the server inspects a file; a refusal throws. */
function inspect(graph: WorkflowGraph, meta?: NodeMetaMap) {
  const normalized = normalizeWorkflow(
    graph,
    meta,
    (classType) => classType === "SaveImageWebsocket",
    (classType) => classType === "SaveLatent",
  );
  const result = detectWorkflow(normalized, meta);
  if (!result.ok) throw new Error(result.refusal.error);
  return { normalized, detection: result.detection };
}
const detectionOf = (graph: WorkflowGraph, meta?: NodeMetaMap) => inspect(graph, meta).detection;

function finalize(graph: WorkflowGraph, choices: WorkflowChoices = {}, meta?: NodeMetaMap) {
  const { normalized, detection } = inspect(graph, meta);
  return finalizeWorkflow(normalized, detection, choices, meta);
}
function templateOf(graph: WorkflowGraph, choices: WorkflowChoices = {}, meta?: NodeMetaMap) {
  const result = finalize(graph, choices, meta);
  if (!result.ok) throw new Error(result.refusal.error);
  return result;
}

const encoder = (text: unknown) => ({ class_type: "CLIPTextEncode", inputs: { text } });

/** An SDXL export: one checkpoint, a positive and a longer negative encoder, a saver and a preview. */
function sdxl(edits: Record<string, Record<string, unknown>> = {}): WorkflowGraph {
  const graph: WorkflowGraph = {
    "3": {
      class_type: "KSampler",
      inputs: {
        model: ["4", 0],
        positive: ["6", 0],
        negative: ["7", 0],
        latent_image: ["5", 0],
        seed: 42,
      },
    },
    "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sd_xl_base.safetensors" } },
    "5": { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 1024, batch_size: 1 } },
    "6": encoder("a cat"),
    "7": encoder("blurry, low quality, watermark"),
    "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "ComfyUI" } },
    "12": { class_type: "PreviewImage", inputs: { images: ["8", 0] } },
  };
  for (const [id, inputs] of Object.entries(edits)) Object.assign(graph[id]?.inputs ?? {}, inputs);
  return graph;
}

/** A Flux graph: custom sampling, guidance between the encoder and the guider. */
const flux = (): WorkflowGraph => ({
  "1": { class_type: "UNETLoader", inputs: { unet_name: "flux1-dev.safetensors" } },
  "6": encoder("a fox in snow"),
  "26": { class_type: "FluxGuidance", inputs: { conditioning: ["6", 0], guidance: 3.5 } },
  "22": { class_type: "BasicGuider", inputs: { model: ["1", 0], conditioning: ["26", 0] } },
  "25": { class_type: "RandomNoise", inputs: { noise_seed: 7 } },
  "17": { class_type: "Ideogram4Scheduler", inputs: { steps: 12, width: 1024, height: 1024 } },
  "27": { class_type: "EmptySD3LatentImage", inputs: { width: 1024, height: 1024, batch_size: 1 } },
  "13": {
    class_type: "SamplerCustomAdvanced",
    inputs: { noise: ["25", 0], guider: ["22", 0], sigmas: ["17", 0], latent_image: ["27", 0] },
  },
  "8": { class_type: "VAEDecode", inputs: { samples: ["13", 0] } },
  "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "flux" } },
});

describe("importing a graph", () => {
  it("leaves out a second saver with what only it used, so its file reader refuses nothing", () => {
    const graph: WorkflowGraph = {
      ...sdxl(),
      "9": { class_type: "SaveImageWebsocket", inputs: { images: ["8", 0] } },
      "20": { class_type: "LoadImage", inputs: { image: "before.png" } },
      "21": { class_type: "ImageScale", inputs: { image: ["20", 0] } },
      "22": { class_type: "SaveImage", inputs: { images: ["21", 0], filename_prefix: "before" } },
    };
    const { normalized } = inspect(graph);
    expect(Object.keys(normalized.graph)).toEqual(["3", "4", "5", "6", "7", "8", "9"]);
    expect(normalized.skipped).toHaveLength(4);
  });

  it("leaves out what named the chosen saver's file, which it no longer writes", () => {
    const graph: WorkflowGraph = {
      ...sdxl({ "9": { filename_prefix: ["30", 0] } }),
      "30": { class_type: "DateString", inputs: {} },
      "31": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "copy" } },
    };
    expect(Object.keys(templateOf(graph, { output: "9" }).template)).not.toContain("30");
  });

  it("turns an export back into its template, the picture scaled to the asked size before the save", () => {
    const exported: WorkflowGraph = structuredClone(mossTemplate);
    Object.assign(exported["4"]?.inputs ?? {}, { text: "a lighthouse at dusk" });
    Object.assign(exported["6"]?.inputs ?? {}, { width: 1024, height: 1536, batch_size: 1 });
    Object.assign(exported["7"]?.inputs ?? {}, { seed: 1234567 });
    expect(detectionOf(exported)).toMatchObject({
      prompt: { chosen: [{ node: "4", input: "text" }] },
      latent: { chosen: "6" },
      seed: [{ node: "7", input: "seed" }],
      output: { chosen: "9" },
      familyGuess: "moss",
    });
    const { template, slots, skipped } = templateOf(exported);
    const { 13: scale, ...rest } = template;
    expect(scale).toMatchObject({
      class_type: "ImageScale",
      inputs: { image: ["8", 0], width: "{{width}}", height: "{{height}}" },
    });
    expect(rest).toEqual({
      ...mossTemplate,
      9: { class_type: "SaveImageWebsocket", inputs: { images: ["13", 0] } },
    });
    expect(slots.output).toBe("9");
    expect(skipped).toEqual([]);
    // Imported again, the scale it already has is enough.
    expect(templateOf(template).template).toEqual(template);
  });

  it("sends the saver's picture to Ephemera, drops the preview and reports both", () => {
    const { template, changed, skipped } = templateOf(sdxl());
    expect(template["9"]?.class_type).toBe("SaveImageWebsocket");
    expect(template["12"]).toBeUndefined();
    expect(changed).toContain(
      "SaveImage (node 9) now sends the picture to Ephemera instead of a file.",
    );
    expect(skipped).toEqual(["PreviewImage (node 12), nothing depended on it."]);
  });

  it("follows guidance to the prompt and sizes an Ideogram schedule with its latent", () => {
    const { template } = templateOf(flux());
    expect(template["6"]?.inputs.text).toBe("{{prompt}}");
    expect(template["25"]?.inputs.noise_seed).toBe("{{seed}}");
    for (const id of ["17", "27"]) {
      expect(template[id]?.inputs).toMatchObject({ width: "{{width}}", height: "{{height}}" });
    }
  });

  it("seeds every sampler, and with meta every input the UI randomizes", () => {
    const graph = sdxl();
    graph["11"] = {
      class_type: "KSamplerAdvanced",
      inputs: { positive: ["6", 0], latent_image: ["3", 0], noise_seed: 9 },
    };
    graph["30"] = { class_type: "NoiseMaker", inputs: { noise: 5, strength: 2 } };
    const meta = metaOf({
      NoiseMaker: {
        inputs: { noise: { kind: "INT", controlAfterGenerate: true }, strength: { kind: "INT" } },
      },
    });
    const samplers = [
      { node: "3", input: "seed" },
      { node: "11", input: "noise_seed" },
    ];
    expect(detectionOf(graph).seed).toEqual(samplers);
    expect(detectionOf(graph, meta).seed).toEqual([...samplers, { node: "30", input: "noise" }]);
  });

  it("writes the prompt to every encoder combined into the positive", () => {
    const graph = sdxl({ "3": { positive: ["14", 0] } });
    graph["13"] = { class_type: "CLIPTextEncodeSDXL", inputs: { text_g: "dusk", text_l: "dusk" } };
    graph["14"] = {
      class_type: "ConditioningCombine",
      inputs: { conditioning_1: ["6", 0], conditioning_2: ["13", 0] },
    };
    expect(templateOf(graph).slots.prompt).toEqual([
      { node: "6", input: "text" },
      { node: "13", input: "text_g" },
      { node: "13", input: "text_l" },
    ]);
  });

  it("asks for the prompt when an unknown node hides it, longest text first", () => {
    const graph = sdxl({ "3": { positive: ["20", 0] } });
    graph["20"] = { class_type: "ControlNetApply", inputs: { conditioning: ["6", 0] } };
    const { prompt } = detectionOf(graph);
    expect(prompt.chosen).toBeNull();
    expect(prompt.candidates.map(({ node, preview }) => [node, preview])).toEqual([
      ["7", "blurry, low quality, watermark"],
      ["6", "a cat"],
    ]);
    expect(finalize(graph)).toMatchObject({ refusal: { error: "no_prompt_slot" } });
    expect(templateOf(graph, { prompt: ["6"] }).template["6"]?.inputs.text).toBe("{{prompt}}");
  });

  it("asks which of two outputs to keep and drops the other with what only it used", () => {
    const graph = sdxl();
    graph["10"] = { class_type: "ImageScaleBy", inputs: { image: ["8", 0], scale_by: 2 } };
    graph["13"] = { class_type: "SaveImage", inputs: { images: ["10", 0] } };
    expect(detectionOf(graph).output.chosen).toBeNull();
    expect(finalize(graph)).toMatchObject({ refusal: { error: "no_output" } });
    const { template, skipped } = templateOf(graph, { output: "9" });
    expect(template).not.toHaveProperty("10");
    expect(template).not.toHaveProperty("13");
    expect(skipped).toEqual([
      "PreviewImage (node 12), nothing depended on it.",
      "SaveImage (node 13), not the chosen output.",
      "ImageScaleBy (node 10), nothing kept uses it.",
    ]);
  });

  it("takes the prompt from the chosen output's branch, where the other's may be the negative", () => {
    const graph = sdxl();
    graph["21"] = {
      class_type: "KSampler",
      inputs: { ...graph["3"]?.inputs, positive: ["7", 0], negative: ["6", 0] },
    };
    graph["22"] = { class_type: "VAEDecode", inputs: { samples: ["21", 0] } };
    graph["23"] = { class_type: "SaveImage", inputs: { images: ["22", 0] } };
    const { template, slots } = templateOf(graph, { output: "9" });
    expect(slots.prompt).toEqual([{ node: "6", input: "text" }]);
    expect(template["7"]?.inputs.text).toBe("blurry, low quality, watermark");
  });

  it("keeps an output node another node takes from, so no link is left dangling", () => {
    const graph = sdxl({ "3": { model: ["10", 0] } });
    graph["10"] = { class_type: "ModelAttentionBackend", inputs: { model: ["4", 0] } };
    const meta = metaOf({ ModelAttentionBackend: { outputNode: true } });
    expect(templateOf(graph, {}, meta).template["10"]).toBeDefined();
  });

  it("drops the text node a linked prompt comes from, so its text is never stored", () => {
    const graph = sdxl({ "6": { text: ["20", 0] } });
    graph["20"] = { class_type: "PrimitiveStringMultiline", inputs: { value: "SECRET TEXT" } };
    const { template } = templateOf(graph);
    expect(template["6"]?.inputs.text).toBe("{{prompt}}");
    expect(JSON.stringify(template)).not.toContain("SECRET");
    // The negative reads the same text, so it cannot go.
    Object.assign(graph["7"]?.inputs ?? {}, { text: ["20", 0] });
    expect(finalize(graph)).toEqual({
      ok: false,
      refusal: { error: "linked_prompt", nodes: ["20"] },
    });
  });

  it.each([
    ["MOSS-Image-v1.safetensors", "moss"],
    ["minimax-h3-base.safetensors", "h3"],
    ["Ideogram-4.6-dev.safetensors", "ideogram"],
    ["sdxl-portrait-h3.safetensors", "general"],
  ])("guesses the family of %s", (ckpt_name, family) => {
    expect(detectionOf(sdxl({ "4": { ckpt_name } })).familyGuess).toBe(family);
  });
});

describe("refusing a graph", () => {
  const without = (...ids: string[]) =>
    Object.fromEntries(Object.entries(sdxl()).filter(([id]) => !ids.includes(id)));

  it.each<[string, () => WorkflowGraph]>([
    ["no_output", () => without("9", "12")],
    ["no_prompt_slot", () => without("6", "7")],
    ["no_size_slot", () => without("5")],
    [
      "no_seed_slot",
      () => {
        const graph = sdxl();
        delete graph["3"]?.inputs.seed;
        return graph;
      },
    ],
    [
      "too_many_targets",
      () => {
        const graph = sdxl();
        for (let i = 0; i < WORKFLOW_LIMITS.targetsPerPlace; i++) {
          graph[`5${i}`] = { class_type: "KSampler", inputs: { seed: 1 } };
        }
        return graph;
      },
    ],
  ])("%s", (error, graph) => {
    expect(() => detectionOf(graph())).toThrow(error);
  });

  it("names a node chosen that is no candidate, and one holding placeholder text", () => {
    expect(finalize(sdxl(), { prompt: ["3"] })).toEqual({
      ok: false,
      refusal: { error: "not_a_candidate", nodes: ["3"] },
    });
    expect(finalize(sdxl({ "7": { text: "blurry, {{char}}" } }))).toEqual({
      ok: false,
      refusal: { error: "embedded_placeholder", nodes: ["7"] },
    });
  });
});
