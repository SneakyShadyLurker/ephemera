import { expect, it } from "vitest";
import { closestWorkflows, imageModelsOf, type PortraitOrigin } from "./origin.ts";

const origin = (
  workflow: string,
  family: PortraitOrigin["family"],
  ...models: string[]
): PortraitOrigin => ({ workflow, family, models });

it("reads the image models behind the saved picture, sorted and once each", () => {
  const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });
  const graph = {
    "1": node("UNETLoader", { unet_name: "b.safetensors" }),
    "2": node("CheckpointLoaderSimple", { ckpt_name: "a.safetensors" }),
    "3": node("UNETLoader", { unet_name: "b.safetensors" }),
    "4": node("DiffusersLoader", { model_path: "folder-model" }),
    "5": node("CLIPLoader", { clip_name: "clip.safetensors" }),
    "6": node("CheckpointLoaderSimple", { ckpt_name: "unused.safetensors" }),
    "8": node("Mix", { a: ["1", 0], b: ["2", 0], c: ["3", 0], d: ["4", 0], e: ["5", 0] }),
    "9": node("SaveImageWebsocket", { images: ["8", 0] }),
  };
  expect(imageModelsOf(graph, "9")).toEqual(["a.safetensors", "b.safetensors", "folder-model"]);
});

it("orders the workflows close to a portrait's: itself, its model, its family", () => {
  const painted = origin("moss-a", "moss", "moss.safetensors");
  const candidates = [
    origin("moss-b", "moss", "b"),
    origin("h3-image", "h3", "h3"),
    origin("moss-c", "moss", "c"),
    origin("twin", "general", "moss.safetensors"),
    painted,
  ];
  expect(closestWorkflows(painted, candidates, "moss-c")).toEqual([
    { workflow: "moss-a", match: "workflow" },
    { workflow: "twin", match: "model" },
    { workflow: "moss-c", match: "family" },
    { workflow: "moss-b", match: "family" },
  ]);
  // Its graph replaced since, it counts by what it loads now.
  expect(closestWorkflows(painted, [origin("moss-a", "h3", "h3")], "moss-a")).toEqual([]);
});

it("never takes General, or two graphs naming no model, for the same kind", () => {
  const candidates = [origin("sdxl", "general", "sdxl"), origin("bare", "general")];
  expect(closestWorkflows(origin("flux", "general", "flux"), candidates, "sdxl")).toEqual([]);
  expect(closestWorkflows(origin("other", "general"), candidates, "sdxl")).toEqual([]);
});
