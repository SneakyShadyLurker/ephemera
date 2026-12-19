import { z } from "zod";
import { textLength } from "../card/limits.ts";
import { CREATOR_ART } from "../creator/limits.ts";
import type { ImportReport } from "../imports/report.ts";
import { CONVERT_REFUSALS } from "./convert.ts";
import { latentIn, positiveEncoders } from "./detect.ts";
import { artFamilySchema } from "./family.ts";
import {
  classTypeSchema,
  inputNameSchema,
  NO_CONTROL_CHARS,
  nodeIdSchema,
  nodeTitleSchema,
  WORKFLOW_LIMITS,
  type WorkflowGraph,
  type WorkflowNode,
} from "./graph.ts";
import {
  consumedNodes,
  isLink,
  isOutputNode,
  linksOf,
  reaches,
  SAVER,
  upstreamOf,
} from "./links.ts";
import type { NodeMetaMap } from "./meta.ts";
import { type NodeTitles, nodeLabel, nodeTitle } from "./report.ts";
import {
  applySlots,
  SIZE_INPUTS,
  type SlotTarget,
  slotTargetSchema,
  WORKFLOW_PLACEHOLDERS,
  type WorkflowChoices,
  type WorkflowSlots,
} from "./slots.ts";

/*
 * From an imported graph to a template: normalization applies the safe
 * fixes, detection finds where Ephemera's values can go, and finalization
 * applies the user's choices to both and writes the placeholders. All of it
 * is pure, so the tab runs finalization after each choice and the server
 * runs it again on save, the only path to a stored template.
 */

/** One line of an import's report, in words, as every import reports. */
export type ReportLine = ImportReport["changed"][number];

/** Why a file cannot become a workflow; content-free, the web app explains each one. */
export const WORKFLOW_REFUSALS = [
  ...CONVERT_REFUSALS,
  "no_output",
  "no_prompt_slot",
  "no_size_slot",
  "no_seed_slot",
  "too_many_targets",
  "linked_prompt",
  "not_a_candidate",
  "embedded_placeholder",
] as const;
export const workflowRefusalCodeSchema = z.enum(WORKFLOW_REFUSALS);
export type WorkflowRefusalCode = z.infer<typeof workflowRefusalCodeSchema>;

/** A refusal (422) and the node ids or classes it names, shown as text. */
export const workflowRefusalSchema = z.strictObject({
  error: workflowRefusalCodeSchema,
  nodes: z
    .array(z.string().min(1).max(WORKFLOW_LIMITS.titleLength).regex(NO_CONTROL_CHARS))
    .max(WORKFLOW_LIMITS.uiNodes)
    .optional(),
});
export type WorkflowRefusal = z.infer<typeof workflowRefusalSchema>;

export { nodeTitleSchema };

/** A node the user can choose for a place, as the panel lists it. */
const candidateSchema = z.strictObject({
  node: nodeIdSchema,
  title: nodeTitleSchema,
  classType: classTypeSchema,
  inputs: z.array(inputNameSchema).max(WORKFLOW_LIMITS.inputsPerNode),
  /** The first 80 characters of a prompt candidate's text. */
  preview: z.string().max(WORKFLOW_LIMITS.previewLength).optional(),
});
export type Candidate = z.infer<typeof candidateSchema>;

/** A place a value goes: the detected choice, or null when the user has to pick, and every candidate. */
export interface Place<T> {
  chosen: T | null;
  candidates: Candidate[];
}

const placeSchema = <T extends z.ZodType>(chosen: T) =>
  z.strictObject({
    chosen: chosen.nullable(),
    candidates: z.array(candidateSchema).max(WORKFLOW_LIMITS.nodes),
  });

const targetsSchema = z.array(slotTargetSchema).max(WORKFLOW_LIMITS.targetsPerPlace);

export const detectionSchema = z.strictObject({
  /** Every text input of the chosen encoders. */
  prompt: placeSchema(targetsSchema.min(1)),
  /** The empty-latent node whose width, height and batch_size are filled. */
  latent: placeSchema(nodeIdSchema),
  /** Always every matching input; never a choice. */
  seed: targetsSchema,
  /** The one SaveImageWebsocket node. */
  output: placeSchema(nodeIdSchema),
  familyGuess: artFamilySchema,
});
export type Detection = z.infer<typeof detectionSchema>;

export interface Normalized {
  /** After the safe fixes, before placeholders. */
  graph: WorkflowGraph;
  /** The fixes applied. */
  changed: ReportLine[];
  /** The nodes dropped. */
  skipped: ReportLine[];
}

export type DetectResult =
  | { ok: true; detection: Detection }
  | { ok: false; refusal: WorkflowRefusal };

export type FinalizeResult =
  | {
      ok: true;
      template: WorkflowGraph;
      slots: WorkflowSlots;
      changed: ReportLine[];
      skipped: ReportLine[];
    }
  | { ok: false; refusal: WorkflowRefusal };

const refuse = (error: WorkflowRefusalCode, nodes?: string[]): FinalizeResult => ({
  ok: false,
  refusal: nodes === undefined ? { error } : { error, nodes },
});

const candidateIn = <T>(place: Place<T>, node: string): Candidate | undefined =>
  place.candidates.find((candidate) => candidate.node === node);

/**
 * The first decimal id neither the graph nor the source it came from uses, so
 * a dropped node's id never comes back as another node. It counts up from 1
 * rather than past the largest id, so a huge id never breaks the arithmetic,
 * and it ends within the source's node count plus one steps.
 */
function freeId(nodes: ReadonlyMap<string, WorkflowNode>, source: WorkflowGraph): string {
  let next = 1;
  while (nodes.has(String(next)) || Object.hasOwn(source, String(next))) next++;
  return String(next);
}

/** An ImageScale value that already gives the latent's size: the latent's value or the placeholder. */
const fits = (value: unknown, latent: unknown, placeholder: string): boolean =>
  value === placeholder || JSON.stringify(value) === JSON.stringify(latent);

/**
 * The template: the chosen output, every other output dropped
 * with the nodes only they consumed; the chosen latent, reached from the
 * output, and an ImageScale before the save unless one already gives the
 * latent's size; the chosen encoders' text inputs; every seed; then the
 * placeholders. Choices name candidates only. Report lines follow
 * normalization's.
 */
export function finalizeWorkflow(
  normalized: Normalized,
  detection: Detection,
  choices: WorkflowChoices,
  meta?: NodeMetaMap,
  titles?: NodeTitles,
): FinalizeResult {
  const source = normalized.graph;
  const nodes = new Map(Object.entries(structuredClone(source)));
  const changed = [...normalized.changed];
  const skipped = [...normalized.skipped];
  const candidates = [
    ...detection.prompt.candidates,
    ...detection.latent.candidates,
    ...detection.output.candidates,
  ];
  const named = (id: string): string =>
    titles?.has(id) === true
      ? nodeLabel(source, id, meta, titles)
      : `${candidates.find((candidate) => candidate.node === id)?.title ?? nodeTitle(source, id, meta)} (node ${id})`;

  // 1. The output, and every other output with what only it consumed.
  if (choices.output !== undefined && candidateIn(detection.output, choices.output) === undefined) {
    return refuse("not_a_candidate", [choices.output]);
  }
  const outputId = choices.output ?? detection.output.chosen;
  const chosenOutput = outputId === null ? undefined : nodes.get(outputId);
  if (outputId === null || chosenOutput === undefined || !isLink(chosenOutput.inputs.images)) {
    return refuse("no_output");
  }
  const consumed = consumedNodes(Object.values(source));
  // An output node another node takes from stays: dropping it would leave that link
  // dangling, and the live output gate judges it instead.
  for (const [id, node] of nodes) {
    const output =
      candidateIn(detection.output, id) !== undefined || isOutputNode(node.class_type, meta);
    if (id !== outputId && output && !consumed.has(id)) {
      nodes.delete(id);
      skipped.push(`${named(id)}, not the chosen output.`);
    }
  }
  for (let dropped = true; dropped; ) {
    dropped = false;
    const used = consumedNodes(nodes.values());
    for (const id of nodes.keys()) {
      if (id !== outputId && consumed.has(id) && !used.has(id)) {
        nodes.delete(id);
        skipped.push(`${named(id)}, only a left-out output used it.`);
        dropped = true;
      }
    }
  }
  if (chosenOutput.class_type !== SAVER) {
    nodes.set(outputId, { class_type: SAVER, inputs: { images: chosenOutput.inputs.images } });
    changed.push(`${named(outputId)} now sends the picture to Ephemera instead of a file.`);
  }

  // The chosen output's branch: detection's defaults for the prompt and latent covered
  // every output's, and an encoder another branch reads as positive may be negative here.
  const branch = upstreamOf(nodes, [outputId]);

  // 2. The latent, reached from the output, and the exact final size.
  if (choices.latent !== undefined && candidateIn(detection.latent, choices.latent) === undefined) {
    return refuse("not_a_candidate", [choices.latent]);
  }
  const latentId =
    choices.latent ??
    latentIn(
      detection.latent.candidates.map(({ node }) => node),
      branch,
    );
  const latent = latentId === null ? undefined : nodes.get(latentId);
  if (
    latentId === null ||
    latent === undefined ||
    !SIZE_INPUTS.every((input) => Object.hasOwn(latent.inputs, input)) ||
    !reaches(nodes, outputId, latentId)
  ) {
    return refuse("no_size_slot");
  }
  const width: SlotTarget[] = [{ node: latentId, input: "width" }];
  const height: SlotTarget[] = [{ node: latentId, input: "height" }];
  const save = nodes.get(outputId);
  const images = save?.inputs.images;
  if (save === undefined || !isLink(images)) return refuse("no_output");
  const [feederId] = images;
  const feeder = nodes.get(feederId);
  if (
    feeder?.class_type === "ImageScale" &&
    fits(feeder.inputs.width, latent.inputs.width, WORKFLOW_PLACEHOLDERS.width) &&
    fits(feeder.inputs.height, latent.inputs.height, WORKFLOW_PLACEHOLDERS.height)
  ) {
    width.push({ node: feederId, input: "width" });
    height.push({ node: feederId, input: "height" });
  } else {
    const scaleId = freeId(nodes, source);
    nodes.set(scaleId, {
      class_type: "ImageScale",
      inputs: {
        image: images,
        upscale_method: "lanczos",
        width: WORKFLOW_PLACEHOLDERS.width,
        height: WORKFLOW_PLACEHOLDERS.height,
        crop: "disabled",
      },
    });
    save.inputs.images = [scaleId, 0];
    width.push({ node: scaleId, input: "width" });
    height.push({ node: scaleId, input: "height" });
    changed.push(
      `Resized to the requested size before saving, so the picture arrives at ${CREATOR_ART.width} x ${CREATOR_ART.height}.`,
    );
  }

  // Ideogram's noise schedule depends on the sampled latent's dimensions.
  // A later pass may sample a different size, so only follow direct links.
  const schedules = new Set<string>();
  for (const id of branch) {
    const sampler = nodes.get(id);
    if (sampler?.class_type !== "SamplerCustomAdvanced") continue;
    const { latent_image: image, sigmas } = sampler.inputs;
    if (!isLink(image) || image[0] !== latentId || !isLink(sigmas)) continue;
    const schedule = nodes.get(sigmas[0]);
    if (
      schedule?.class_type === "Ideogram4Scheduler" &&
      Object.hasOwn(schedule.inputs, "width") &&
      Object.hasOwn(schedule.inputs, "height")
    ) {
      schedules.add(sigmas[0]);
    }
  }
  for (const node of schedules) {
    width.push({ node, input: "width" });
    height.push({ node, input: "height" });
    changed.push(`Matched the schedule of ${named(node)} to the requested image size.`);
  }
  if (width.length > 4) return refuse("too_many_targets");

  // 3. The prompt: every text input of the chosen encoders.
  const present = ({ node, input }: SlotTarget): boolean =>
    Object.hasOwn(nodes.get(node)?.inputs ?? {}, input);
  let prompt: SlotTarget[];
  if (choices.prompt === undefined) {
    const reached = positiveEncoders(nodes, branch);
    prompt = (detection.prompt.chosen ?? []).filter(
      (target) => reached.has(target.node) && present(target),
    );
  } else {
    const encoders = [...new Set(choices.prompt)];
    const refused = encoders.filter(
      (id) => candidateIn(detection.prompt, id) === undefined || !nodes.has(id),
    );
    if (refused.length > 0) return refuse("not_a_candidate", refused);
    prompt = encoders
      .flatMap((node) =>
        (candidateIn(detection.prompt, node)?.inputs ?? []).map((input) => ({ node, input })),
      )
      .filter(present);
  }
  if (prompt.length === 0) return refuse("no_prompt_slot");
  if (prompt.length > WORKFLOW_LIMITS.targetsPerPlace) return refuse("too_many_targets");
  // A prompt another node supplies: that node goes with the link, so its text is never
  // stored. Only a node that takes no links and feeds nothing else can go.
  const isTarget = (node: string, input: string) =>
    prompt.some((target) => target.node === node && target.input === input);
  const sourceOf = ({ node, input }: SlotTarget): string | undefined => {
    const value = nodes.get(node)?.inputs[input];
    return isLink(value) ? value[0] : undefined;
  };
  const sources = new Set(prompt.flatMap((target) => sourceOf(target) ?? []));
  const kept = [...sources].filter((source) => {
    const feeds = [...nodes].some(([id, node]) =>
      Object.entries(node.inputs).some(
        ([input, value]) => isLink(value) && value[0] === source && !isTarget(id, input),
      ),
    );
    const takes = linksOf(nodes.get(source) ?? { class_type: "", inputs: {} }).length > 0;
    const placed =
      source === outputId || source === latentId || prompt.some(({ node }) => node === source);
    return feeds || takes || placed;
  });
  if (kept.length > 0) return refuse("linked_prompt", kept);
  for (const node of new Set(prompt.map((target) => target.node))) {
    const from = prompt
      .filter((target) => target.node === node)
      .map(sourceOf)
      .find((source) => source !== undefined);
    if (from !== undefined) {
      changed.push(
        `The prompt ${named(node)} took from ${named(from)} is replaced by the card's image prompt.`,
      );
      continue;
    }
    const length = prompt
      .filter((target) => target.node === node)
      .reduce((sum, { input }) => {
        const text = nodes.get(node)?.inputs[input];
        return sum + (typeof text === "string" ? textLength(text) : 0);
      }, 0);
    changed.push(
      length === 0
        ? `The empty prompt of ${named(node)} now takes the card's image prompt.`
        : `The written prompt of ${named(node)}, ${length} ${length === 1 ? "character" : "characters"}, is replaced by the card's image prompt.`,
    );
  }

  for (const source of sources) {
    nodes.delete(source);
    skipped.push(`${named(source)}, its text is replaced by the card's image prompt.`);
  }

  // 4. Every seed the graph still has.
  const seed = detection.seed.filter(present);
  if (seed.length === 0) return refuse("no_seed_slot");
  if (seed.length > WORKFLOW_LIMITS.targetsPerPlace) return refuse("too_many_targets");

  // 5. The placeholders.
  const slots: WorkflowSlots = {
    prompt,
    seed,
    width,
    height,
    count: [{ node: latentId, input: "batch_size" }],
    output: outputId,
  };
  const applied = applySlots(Object.fromEntries(nodes), slots);
  if (!applied.ok) return { ok: false, refusal: applied.refusal };
  return { ok: true, template: applied.graph, slots, changed, skipped };
}
