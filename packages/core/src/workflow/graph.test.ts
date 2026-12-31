import { describe, expect, it } from "vitest";
import { apiGraphSchema, WORKFLOW_LIMITS, walkDepth } from "./graph.ts";

const accepts = (graph: unknown) => apiGraphSchema.safeParse(graph).success;
const graphOf = (inputs: Record<string, unknown>) => ({ 1: { class_type: "KSampler", inputs } });

describe("apiGraphSchema", () => {
  it("accepts ComfyUI's ids, links, literals and nested values", () => {
    const inputs = { seed: 1.5, model: ["4", 0], loras: { on: true, strength: [1, null] } };
    expect(accepts({ "12:3": { class_type: "CLIPTextEncode", inputs } })).toBe(true);
  });

  it.each(["__proto__", "constructor", "prototype"])(
    "refuses %s as a key at every level",
    (key) => {
      // JSON.parse keeps `__proto__` an own key.
      const node = '{"class_type": "KSampler", "inputs": {}}';
      for (const json of [
        `{"${key}": ${node}}`,
        `{"1": {"class_type": "KSampler", "inputs": {"${key}": 1}}}`,
        `{"1": {"class_type": "KSampler", "inputs": {"loras": [{"${key}": 1}]}}}`,
      ]) {
        expect(accepts(JSON.parse(json))).toBe(false);
      }
    },
  );

  it("bounds nodes, inputs and text", () => {
    const many = (count: number, value: unknown) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`i${i}`, value]));
    const node = { class_type: "KSampler", inputs: {} };
    expect(accepts(many(WORKFLOW_LIMITS.nodes, node))).toBe(true);
    expect(accepts(many(WORKFLOW_LIMITS.nodes + 1, node))).toBe(false);
    expect(accepts(graphOf(many(WORKFLOW_LIMITS.inputsPerNode + 1, 0)))).toBe(false);
    expect(accepts(graphOf({ text: "x".repeat(WORKFLOW_LIMITS.stringLength + 1) }))).toBe(false);
  });
});

it("walkDepth stops on a very deep value without exhausting the stack", () => {
  let value: unknown = 1;
  for (let i = 0; i < 200_000; i++) value = [value];
  expect(walkDepth(value, WORKFLOW_LIMITS.jsonDepth)).toBe(false);
  expect(walkDepth([[1]], 2)).toBe(true);
});
