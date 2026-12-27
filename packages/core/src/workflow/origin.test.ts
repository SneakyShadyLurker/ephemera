import { describe, expect, it } from "vitest";
import { closestWorkflows, imageModelsOf, originMatch, type PortraitOrigin } from "./origin.ts";

const origin = (
  workflow: string,
  family: PortraitOrigin["family"],
  ...models: string[]
): PortraitOrigin => ({ workflow, family, models });

const PAINTED = origin("moss-a", "moss", "moss.safetensors");

describe("imageModelsOf", () => {
  const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });
  const save = node("SaveImageWebsocket", { images: ["8", 0] });

  it("reads the image models alone, sorted and once each, and no linked input", () => {
    const graph = {
      "1": node("UNETLoader", { unet_name: "b.safetensors" }),
      "2": node("CheckpointLoaderSimple", { ckpt_name: "a.safetensors" }),
      "3": node("UNETLoader", { unet_name: "b.safetensors" }),
      "4": node("UNETLoader", { unet_name: ["6", 0] }),
      "5": node("CLIPLoader", { clip_name: "clip.safetensors" }),
      "6": node("LoraLoaderModelOnly", { lora_name: "style.safetensors", model: ["1", 0] }),
      "7": node("DiffusersLoader", { model_path: "folder-model" }),
      "8": node("Mix", { a: ["2", 0], b: ["3", 0], c: ["4", 0], d: ["5", 0], e: ["7", 0] }),
      "9": save,
    };
    expect(imageModelsOf(graph, "9")).toEqual(["a.safetensors", "b.safetensors", "folder-model"]);
  });

  it("leaves out a loader the saved picture does not come from", () => {
    const graph = {
      "1": node("CheckpointLoaderSimple", { ckpt_name: "used.safetensors" }),
      "2": node("CheckpointLoaderSimple", { ckpt_name: "spare.safetensors" }),
      "8": node("KSampler", { model: ["1", 0] }),
      "9": save,
    };
    expect(imageModelsOf(graph, "9")).toEqual(["used.safetensors"]);
  });
});

describe("originMatch", () => {
  it("tells the workflow, its model and its family apart", () => {
    expect(originMatch(PAINTED, PAINTED)).toBe("workflow");
    expect(originMatch(PAINTED, origin("mine", "general", "moss.safetensors"))).toBe("model");
    expect(originMatch(PAINTED, origin("moss-b", "moss", "other.safetensors"))).toBe("family");
    expect(originMatch(PAINTED, origin("h3-image", "h3", "h3.safetensors"))).toBeUndefined();
  });

  it("judges a replaced graph by what it loads now", () => {
    expect(originMatch(PAINTED, origin("moss-a", "moss", "new.safetensors"))).toBe("family");
    expect(originMatch(PAINTED, origin("moss-a", "h3", "h3.safetensors"))).toBeUndefined();
  });

  it("never takes General, or two graphs naming no model, for the same kind", () => {
    expect(
      originMatch(origin("flux", "general", "flux"), origin("sdxl", "general", "sdxl")),
    ).toBeUndefined();
    expect(originMatch(origin("a", "general"), origin("b", "general"))).toBeUndefined();
    expect(originMatch(origin("a", "general"), origin("a", "general"))).toBe("workflow");
  });
});

describe("closestWorkflows", () => {
  it("orders workflow, model, family, with the preferred one first among equals", () => {
    const candidates = [
      origin("moss-b", "moss", "b"),
      origin("h3-image", "h3", "h3"),
      origin("moss-c", "moss", "c"),
      origin("twin", "moss", "moss.safetensors"),
      PAINTED,
    ];
    expect(closestWorkflows(PAINTED, candidates, "moss-c")).toEqual([
      { workflow: "moss-a", match: "workflow" },
      { workflow: "twin", match: "model" },
      { workflow: "moss-c", match: "family" },
      { workflow: "moss-b", match: "family" },
    ]);
  });

  it("keeps a replaced workflow ahead of the preferred one of its family", () => {
    const candidates = [origin("moss-c", "moss", "c"), origin("moss-a", "moss", "new")];
    expect(closestWorkflows(PAINTED, candidates, "moss-c").map(({ workflow }) => workflow)).toEqual(
      ["moss-a", "moss-c"],
    );
  });
});
