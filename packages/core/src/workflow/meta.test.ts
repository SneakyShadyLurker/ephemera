import { expect, it } from "vitest";
import { nodeMetaFrom, objectInfoSchema } from "./meta.ts";

/** One class's meta as read from its `/object_info` entry. */
const read = (required: Record<string, unknown>, rest: Record<string, unknown> = {}) =>
  nodeMetaFrom(objectInfoSchema.parse({ Node: { input: { required }, ...rest } })).get("Node");

it("reads each input's kind, a combo in both forms and the seed controls", () => {
  const node = read({
    model: ["MODEL"],
    size: ["INT", { forceInput: true }],
    seed: ["INT", {}],
    noise_seed: ["INT", { control_after_generate: false }],
    sampler_name: [["euler", "dpmpp_2m"]],
    crop: ["COMBO", { options: ["disabled"] }],
  });
  expect(node?.inputs).toEqual({
    model: { kind: "LINK" },
    size: { kind: "LINK" },
    seed: { kind: "INT", controlAfterGenerate: true },
    noise_seed: { kind: "INT" },
    sampler_name: { kind: "COMBO", choices: ["euler", "dpmpp_2m"] },
    crop: { kind: "COMBO", choices: ["disabled"] },
  });
});

it("orders inputs by input_order, since saved values are positional", () => {
  const node = read(
    { batch_size: ["INT"], width: ["INT"], height: ["INT"] },
    { input_order: { required: ["width", "height", "batch_size"] } },
  );
  expect(Object.keys(node?.inputs ?? {})).toEqual(["width", "height", "batch_size"]);
});

it("reads a dynamic group as the `<group>.<row>.<field>` inputs a graph submits", () => {
  const template = { required: { lora_name: [["a.safetensors"], {}], strength: ["FLOAT", {}] } };
  const node = read({ loras: ["COMFY_DYNAMICGROUP_V3", { template, max: 2 }] });
  expect(Object.keys(node?.inputs ?? {})).toEqual([
    "loras.0.lora_name",
    "loras.0.strength",
    "loras.1.lora_name",
    "loras.1.strength",
  ]);
  expect(node?.growing).toEqual({ loras: { kind: "unreadable" } });
});

it("leaves out classes and inputs whose names no graph may hold, keeping the rest", () => {
  const info = JSON.parse(
    '{"Image Blank": {"input": {}}, "K": {"input": {"required": {"__proto__": ["INT"], "a b": ["INT"], "steps": ["INT"]}}}}',
  );
  const meta = nodeMetaFrom(objectInfoSchema.parse(info));
  expect([...meta.keys()]).toEqual(["K"]);
  expect(Object.keys(meta.get("K")?.inputs ?? {})).toEqual(["steps"]);
});
