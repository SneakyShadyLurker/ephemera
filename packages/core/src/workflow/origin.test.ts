import { describe, expect, it } from "vitest";
import { closestWorkflows, imageModelsOf, originMatch, type PortraitOrigin } from "./origin.ts";

const origin = (
  workflow: string,
  family: PortraitOrigin["family"],
  ...models: string[]
): PortraitOrigin => ({ workflow, family, models });

const PAINTED = origin("moss-a", "moss", "moss.safetensors");

describe("imageModelsOf", () => {
  it("reads the image models alone, sorted and once each, and no linked input", () => {
    expect(
      imageModelsOf({
        "1": { class_type: "UNETLoader", inputs: { unet_name: "b.safetensors" } },
        "2": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "a.safetensors" } },
        "3": { class_type: "UNETLoader", inputs: { unet_name: "b.safetensors" } },
        "4": { class_type: "UNETLoader", inputs: { unet_name: ["9", 0] } },
        "5": { class_type: "CLIPLoader", inputs: { clip_name: "clip.safetensors" } },
        "6": { class_type: "LoraLoaderModelOnly", inputs: { lora_name: "style.safetensors" } },
      }),
    ).toEqual(["a.safetensors", "b.safetensors"]);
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
