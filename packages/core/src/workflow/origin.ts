import { z } from "zod";
import { comfyuiWorkflowIdSchema } from "../settings.ts";
import { artFamilySchema } from "./family.ts";
import { WORKFLOW_LIMITS, type WorkflowGraph, type WorkflowNode } from "./graph.ts";
import { upstreamOf } from "./links.ts";

/*
 * What a card's portrait was painted with, kept with the portrait so chat
 * pictures can be painted the same way: configuration only, never the
 * prompt. An uploaded or imported portrait has none.
 */

/** The most image models one graph is recorded with; a base and a refiner make two. */
const ORIGIN_MODELS = 8;

/** The loader inputs that name an image model, unlike a text encoder, VAE or LoRA. */
const imageModelInputs = ({ class_type }: WorkflowNode) =>
  class_type === "DiffusersLoader" ? ["model_path"] : ["unet_name", "ckpt_name"];

export const portraitOriginSchema = z.strictObject({
  workflow: comfyuiWorkflowIdSchema,
  family: artFamilySchema,
  /** The image model files that painted it, sorted; empty when the graph names none. */
  models: z.array(z.string().min(1).max(WORKFLOW_LIMITS.missingNameLength)).max(ORIGIN_MODELS),
});
export type PortraitOrigin = z.infer<typeof portraitOriginSchema>;

/**
 * The image model files behind the picture `output` saves, sorted and
 * distinct. A loader nothing on that branch uses painted nothing.
 */
export function imageModelsOf(graph: WorkflowGraph, output: string): string[] {
  const nodes = new Map(Object.entries(graph));
  const files = [...upstreamOf(nodes, [output])].flatMap((id) => {
    const node = nodes.get(id);
    if (node === undefined) return [];
    return imageModelInputs(node).flatMap((name) => {
      const file = Object.hasOwn(node.inputs, name) ? node.inputs[name] : undefined;
      return typeof file === "string" && file !== ""
        ? [file.slice(0, WORKFLOW_LIMITS.missingNameLength)]
        : [];
    });
  });
  return [...new Set(files)].sort().slice(0, ORIGIN_MODELS);
}

/** How close a workflow comes to the portrait's: the same one, its image model, or its family. */
export const ORIGIN_MATCHES = ["workflow", "model", "family"] as const;
export type OriginMatch = (typeof ORIGIN_MATCHES)[number];

/**
 * How `candidate` matches a portrait's origin, undefined when it does not. A
 * workflow whose graph was replaced since counts by what it loads now.
 * General is the label of every other model, so it never matches by family.
 */
export function originMatch(
  origin: PortraitOrigin,
  candidate: PortraitOrigin,
): OriginMatch | undefined {
  const sameModels = origin.models.join("\0") === candidate.models.join("\0");
  if (sameModels && origin.workflow === candidate.workflow) return "workflow";
  if (sameModels && origin.models.length > 0) return "model";
  return origin.family === candidate.family && origin.family !== "general" ? "family" : undefined;
}

/**
 * The workflows that match a portrait's origin, closest first. Among equals
 * the portrait's own id leads, then the `preferred` one, then list order.
 */
export function closestWorkflows(
  origin: PortraitOrigin,
  candidates: readonly PortraitOrigin[],
  preferred: string,
): { workflow: string; match: OriginMatch }[] {
  const place = (id: string) => (id === origin.workflow ? 0 : id === preferred ? 1 : 2);
  return candidates
    .flatMap((candidate) => {
      const match = originMatch(origin, candidate);
      return match === undefined ? [] : [{ workflow: candidate.workflow, match }];
    })
    .sort(
      (a, b) =>
        ORIGIN_MATCHES.indexOf(a.match) - ORIGIN_MATCHES.indexOf(b.match) ||
        place(a.workflow) - place(b.workflow),
    );
}
