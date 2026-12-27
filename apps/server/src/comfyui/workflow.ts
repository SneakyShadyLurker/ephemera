import { join } from "node:path";
import {
  ANY_PLACEHOLDER,
  type ArtFamily,
  comfyuiWorkflowIdSchema,
  creatorArtWorkflowsSchema,
  DEFAULT_SETTINGS,
  type EphemeraMeta,
  fileFamilyOf,
  imageModelsOf,
  MODEL_INPUT_EXCEPTIONS,
  type NodeMetaMap,
  own,
  type PortraitOrigin,
  stripEphemeraKey,
  USER_WORKFLOW_PREFIX,
  WORKFLOW_LIMITS,
  WORKFLOW_PLACEHOLDERS,
  type WorkflowGraph,
} from "@ephemera/core";
import { z } from "zod";
import type { Logger } from "../log.ts";
import { readWorkflowFiles, WorkflowFileError } from "../persistence/workflow-files.ts";
import {
  createAllowlist,
  type NodeAllowlist,
  OUTPUT_CLASS,
  PRIVATE_LOAD_CLASS,
  PRIVATE_OUTPUT_CLASS,
  REFERENCE_ONLY_CLASS,
} from "./allowlist.ts";

export type { WorkflowGraph };
export { WorkflowFileError };

/*
 * The ComfyUI workflows (API format), one file each in the bundled
 * `workflows/` or in `EPHEMERA_WORKFLOWS_DIR`, found when the server starts:
 * the file name is the id. The bundled graphs derive from Atelier's ComfyUI
 * graphs (AGPL-3.0, https://github.com/SneakyShadyLurker/atelier-studio). A template
 * marks each value the client supplies with a whole-string placeholder such
 * as "{{seed}}".
 */

export type WorkflowId = string;

type WorkflowFiles = ReturnType<typeof readWorkflowFiles>;

/** The curated node classes alone, for callers that configure no extras. */
const DEFAULT_ALLOWLIST = createAllowlist([]);

const graphSchema: z.ZodType<WorkflowGraph> = z.record(
  z.string().min(1),
  z.object({ class_type: z.string().min(1), inputs: z.record(z.string(), z.unknown()) }),
);

/**
 * What fills a template: the image prompt and the numbers of one run, for a
 * scaled template the factor that shrinks its render to the portrait size,
 * and for a reference graph the job input its LoadImage node reads.
 */
interface WorkflowValues {
  prompt: string;
  seed: number;
  width: number;
  height: number;
  count: number;
  referenceImage?: string;
  scale?: number;
}

/**
 * Every placeholder: core's, then the server's own. Only a reference graph
 * carries `referenceImage` and only a scaled template carries `scale`.
 */
const PLACEHOLDERS = {
  ...WORKFLOW_PLACEHOLDERS,
  referenceImage: "{{referenceImage}}",
  scale: "{{scale}}",
} as const;
type Placeholder = keyof typeof PLACEHOLDERS;

const PLACEHOLDER_BY_TOKEN = new Map(
  (Object.entries(PLACEHOLDERS) as [Placeholder, string][]).map(([name, token]) => [token, name]),
);

/** Whether some node input of the graph is the whole placeholder `name`. */
const hasPlaceholder = (graph: WorkflowGraph, name: Placeholder): boolean => {
  const token = PLACEHOLDERS[name];
  return Object.values(graph).some((node) =>
    Object.values(node.inputs).some((value) => value === token),
  );
};

/**
 * The template with every placeholder replaced. Values go in as JSON values,
 * not as text: the prompt stays a string whatever it contains (quotes,
 * backslashes, newlines, text that looks like a placeholder) and is encoded
 * once when the graph is sent; the numbers stay numbers. A template that
 * lacks the prompt, seed, width or height placeholder, or has one this
 * function does not know, is refused. A template without the count
 * placeholder paints one picture, so any other count is refused. A reference
 * image or scale given to a template without its placeholder is refused, and
 * so is a template with one of them and no value given.
 */
export function fillWorkflow(template: WorkflowGraph, values: WorkflowValues): WorkflowGraph {
  for (const name of ["seed", "width", "height", "count"] as const) {
    if (!Number.isSafeInteger(values[name]) || values[name] < 0) {
      throw new RangeError(`workflow ${name} must be a non-negative integer`);
    }
  }
  if (
    values.scale !== undefined &&
    !(Number.isFinite(values.scale) && values.scale > 0 && values.scale <= 1)
  ) {
    throw new RangeError("workflow scale must be a number above 0 and at most 1");
  }
  const used = new Set<Placeholder>();
  const filled: WorkflowGraph = {};
  for (const [id, node] of Object.entries(template)) {
    const inputs: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(node.inputs)) {
      const placeholder = typeof value === "string" ? PLACEHOLDER_BY_TOKEN.get(value) : undefined;
      const filling = placeholder === undefined ? undefined : values[placeholder];
      if (placeholder !== undefined && filling !== undefined) {
        used.add(placeholder);
        inputs[name] = filling;
      } else if (ANY_PLACEHOLDER.test(JSON.stringify(value))) {
        throw new Error("workflow template has an unknown or embedded placeholder");
      } else {
        inputs[name] = value;
      }
    }
    filled[id] = { class_type: node.class_type, inputs };
  }
  // Every value given has its place; a template without one for the count paints one picture.
  if (
    (Object.keys(PLACEHOLDERS) as Placeholder[]).some(
      (name) => name !== "count" && values[name] !== undefined && !used.has(name),
    )
  ) {
    throw new Error("workflow template lacks a placeholder");
  }
  if (!used.has("count") && values.count !== 1) {
    throw new Error("workflow template paints one picture per run");
  }
  return filled;
}

/** A model file a loader node of the workflow needs. */
interface RequiredModel {
  classType: string;
  input: string;
  file: string;
}

export interface Workflow extends Pick<EphemeraMeta, "mossTrigger" | "mossProfile"> {
  graph: WorkflowGraph;
  /** The SaveImageWebsocket node whose binary frames are the batch. */
  output: string;
  /**
   * The image-model family the graph runs, as the file's `ephemera.family`
   * declares or else as the first word of its id names; it picks the art metaprompt.
   */
  family: ArtFamily;
  /** No count placeholder: one run paints one picture, so a batch is a run per picture. */
  readonly single: boolean;
  /** A scale placeholder: the graph renders at its family's render size and shrinks the result. */
  readonly scaled: boolean;
}

/** What a run takes, resolved when the request is admitted: a delete or replace since changes nothing. */
export interface RunWorkflow extends Workflow {
  id: WorkflowId;
  /**
   * The reference graph of a server workflow that has one. It runs only on
   * Atelier's private worker, which holds the portrait in memory under the
   * job's lease; a plain ComfyUI always runs the text graph.
   */
  reference?: Workflow;
  /**
   * Why an imported graph no longer runs, by class (an operator removed one
   * from the env list): it stays listed. Always empty for a server workflow,
   * which the start already checked.
   */
  blocked: readonly string[];
}

/** What a portrait painted with `workflow` is recorded with. */
export const originOf = ({ id, family, graph, output }: RunWorkflow): PortraitOrigin => ({
  workflow: id,
  family,
  models: imageModelsOf(graph, output),
});

type WorkflowList = z.infer<typeof creatorArtWorkflowsSchema>;

/** The workflows a request may choose from. */
export interface WorkflowCatalog {
  list: WorkflowList;
  has(id: WorkflowId): boolean;
  /** An id `has` does not know throws. */
  get(id: WorkflowId): RunWorkflow;
  /** A saved choice that is gone reads as the default, as a deleted preset's reference clears. */
  known(id: WorkflowId): WorkflowId;
  /**
   * The workflow a request runs: the one it names, which must exist (never
   * another in its place), or, when it names none, the saved one. Undefined
   * refuses the request.
   */
  requested(named: WorkflowId | undefined, saved: WorkflowId): WorkflowId | undefined;
  /** Always a server workflow. */
  defaultWorkflow: WorkflowId;
}

/** A catalog over workflows found by id, with the one rule for a choice that is gone. */
export function catalogOver(
  found: Pick<WorkflowCatalog, "list" | "has" | "get" | "defaultWorkflow">,
): WorkflowCatalog {
  const known = (id: WorkflowId) => (found.has(id) ? id : found.defaultWorkflow);
  const requested = (named: WorkflowId | undefined, saved: WorkflowId) =>
    named === undefined ? known(saved) : found.has(named) ? named : undefined;
  return { ...found, known, requested };
}

function workflow(source: unknown, family: ArtFamily, allowlist: NodeAllowlist): Workflow {
  const graph = graphSchema.parse(source);
  if (Object.values(graph).some((node) => !allowlist.allows(node.class_type, "file"))) {
    throw new Error("workflow uses a node class that is not allowed");
  }
  return describeWorkflow(graph, family);
}

/**
 * A template's save node, the model files its loaders need and whether it
 * paints one picture per run or renders large and scales down, for a server
 * file and a user's stored graph alike. A graph without exactly one save node
 * throws, and so does a one-picture graph with a fixed batch size above 1: a
 * batch graph that lost its count placeholder would paint more pictures than
 * its run is for.
 */
export function describeWorkflow(graph: WorkflowGraph, family: ArtFamily): Workflow {
  const outputs = Object.entries(graph).filter(([, node]) => node.class_type === OUTPUT_CLASS);
  const output = outputs[0]?.[0];
  if (output === undefined || outputs.length !== 1) {
    throw new Error("workflow needs exactly one SaveImageWebsocket node");
  }
  const single = !hasPlaceholder(graph, "count");
  if (
    single &&
    Object.values(graph).some(
      (node) => typeof node.inputs.batch_size === "number" && node.inputs.batch_size !== 1,
    )
  ) {
    throw new Error("workflow without a count placeholder has a fixed batch size");
  }
  return { graph, output, family, single, scaled: hasPlaceholder(graph, "scale") };
}

/**
 * The model files a graph needs, read from a live `/object_info`: any string
 * input whose spec is a combo and whose name ends in `_name` or `_path`, the
 * convention ComfyUI's loaders follow, with the exceptions core lists. A
 * class the instance lacks needs none here; it is a missing node instead.
 */
export function requiredModels(graph: WorkflowGraph, meta: NodeMetaMap): RequiredModel[] {
  const { notFiles, files } = MODEL_INPUT_EXCEPTIONS;
  return Object.values(graph).flatMap((node) => {
    const inputs = meta.get(node.class_type)?.inputs;
    if (inputs === undefined) return [];
    const named = Object.hasOwn(files, node.class_type) ? (files[node.class_type] ?? []) : [];
    return Object.entries(node.inputs).flatMap(([input, file]) =>
      typeof file === "string" &&
      Object.hasOwn(inputs, input) &&
      inputs[input]?.kind === "COMBO" &&
      (named.includes(input) || (/_(name|path)$/.test(input) && !notFiles.has(input)))
        ? [{ classType: node.class_type, input, file }]
        : [],
    );
  });
}

/** The input that picks a model family, for the classes an older ComfyUI may have without that family. */
const MODE_INPUTS: Record<string, string> = {
  CLIPLoader: "type",
  TextEncodeMOSSImageEdit: "edit_format",
};

/**
 * What the instance lacks for a workflow: classes it does not have, has
 * without the mode a node asks for, or reports as output nodes other than the
 * graph's own save node; classes the submission allowlist or the server's
 * allowlist (`blocked`, whose reasons that name no class count too) refuses;
 * and the model files its combos do not list.
 */
export function missing(
  workflow: Pick<Workflow, "graph" | "output">,
  meta: NodeMetaMap,
  allowedNodes?: readonly string[],
  blocked: readonly string[] = [],
) {
  const { graph } = workflow;
  const saver = own(graph, workflow.output)?.class_type;
  const lacking = Object.values(graph).filter(({ class_type: name, inputs }) => {
    const node = meta.get(name);
    if (node === undefined || (node.outputNode && name !== saver)) return true;
    if (allowedNodes?.includes(name) === false) return true;
    const mode = own(MODE_INPUTS, name);
    const value = mode === undefined ? undefined : inputs[mode];
    if (mode === undefined || typeof value !== "string") return false;
    return !node.inputs[mode]?.choices?.includes(value);
  });
  const files = requiredModels(graph, meta).filter(
    ({ classType, input, file }) => !meta.get(classType)?.inputs[input]?.choices?.includes(file),
  );
  return {
    missingNodes: [...new Set([...lacking.map((node) => node.class_type), ...blocked])],
    missingModels: [...new Set(files.map((model) => model.file))],
  };
}

/**
 * The graph as the private worker runs it: its LoadImage reads the job's
 * in-memory inputs and its save node keeps the pictures under `lease`.
 */
export function privateGraph(graph: WorkflowGraph, lease: string): WorkflowGraph {
  return Object.fromEntries(
    Object.entries(graph).map(([id, node]) => {
      if (node.class_type === REFERENCE_ONLY_CLASS)
        return [id, { ...node, class_type: PRIVATE_LOAD_CLASS }];
      if (node.class_type !== OUTPUT_CLASS) return [id, node];
      const inputs = { images: node.inputs.images, job_id: lease };
      return [id, { class_type: PRIVATE_OUTPUT_CLASS, inputs }];
    }),
  );
}

/** Words of an id written in capitals on screen. */
const ACRONYMS: ReadonlySet<string> = new Set(["moss", "sft", "h3"]);

/**
 * The name on screen, from the id:
 * "moss-sample-sft" is "MOSS Sample SFT", "h3-image" is "H3 Image".
 */
function workflowName(id: WorkflowId): string {
  return id
    .split("-")
    .map((word) => {
      if (ACRONYMS.has(word)) return word.toUpperCase();
      const [, letters = word, digits] = /^([a-z]+)(\d+)$/.exec(word) ?? [];
      const title = letters.charAt(0).toUpperCase() + letters.slice(1);
      return digits === undefined ? title : `${title} ${digits}`;
    })
    .join(" ");
}

/** The file name suffix of a workflow's reference graph, which loads a portrait as its image input. */
const REFERENCE_SUFFIX = ".reference.json";

/**
 * Fills a template with sample values and throws as `fillWorkflow` would at
 * a run: the last gate before a server file or a user's template is taken.
 * `reference` probes the reference placeholder; a graph with a scale
 * placeholder gets a scale, as its runs do.
 */
export function dryFill(graph: WorkflowGraph, reference = false): void {
  fillWorkflow(graph, {
    prompt: "",
    seed: 0,
    width: 1,
    height: 1,
    count: 1,
    ...(reference ? { referenceImage: "" } : {}),
    ...(hasPlaceholder(graph, "scale") ? { scale: 1 } : {}),
  });
}

/**
 * A file's graph as discovery admits it, without its reserved `ephemera` key,
 * and what that key declared; `reference` probes the reference placeholder.
 */
function admitted(
  file: string,
  id: WorkflowId,
  source: unknown,
  reference: boolean,
  allowlist: NodeAllowlist,
): { workflow: Workflow; meta: EphemeraMeta } {
  try {
    const { graph, meta } = stripEphemeraKey(source);
    const parsed = workflow(graph, meta.family ?? fileFamilyOf(id), allowlist);
    if (meta.mossTrigger !== undefined || meta.mossProfile !== undefined) {
      if (reference || parsed.family !== "moss")
        throw new Error("MOSS settings require a MOSS text workflow");
      const targets = Object.values(parsed.graph).filter((node) =>
        Object.values(node.inputs).includes("{{prompt}}"),
      );
      if (
        targets.length !== 1 ||
        targets[0]?.class_type !== "CLIPTextEncode" ||
        targets[0].inputs.text !== "{{prompt}}"
      )
        throw new Error("MOSS settings need a direct prompt encoder");
      parsed.mossTrigger = meta.mossTrigger;
      parsed.mossProfile = meta.mossProfile;
    }
    dryFill(parsed.graph, reference);
    return { workflow: parsed, meta };
  } catch (error) {
    throw new WorkflowFileError(`workflow file is not a valid workflow: ${file}`, file, {
      cause: error,
    });
  }
}

/**
 * Every graph given: `<id>.json` is the workflow `<id>`, and
 * `<id>.reference.json` its reference graph, which is never a workflow of
 * its own. A file may carry the reserved top-level `ephemera` key
 * for its name, family, override and MOSS settings, which never reaches the graph. A file that is not a
 * valid workflow, whose placeholders `fillWorkflow` would refuse, whose name
 * uses the reserved `user-` prefix or is an id already found, or a reference
 * graph without its workflow, stops the server; so does a node class outside
 * `allowlist`, the curated classes alone unless given. Errors name the file,
 * never its content. `names` holds each workflow's name on screen; `general`
 * the files that run General only because their first word names no family.
 */
export function discoverWorkflows(
  files: readonly { file: string; source: unknown }[],
  allowlist: NodeAllowlist = DEFAULT_ALLOWLIST,
): {
  workflows: ReadonlyMap<WorkflowId, RunWorkflow>;
  names: ReadonlyMap<WorkflowId, string>;
  general: readonly string[];
} {
  const workflows = new Map<WorkflowId, RunWorkflow>();
  const references = new Map<WorkflowId, Workflow>();
  const names = new Map<WorkflowId, string>();
  const general: string[] = [];
  for (const { file, source } of files) {
    const reference = file.endsWith(REFERENCE_SUFFIX);
    const id = file.slice(0, -(reference ? REFERENCE_SUFFIX : ".json").length);
    if (!comfyuiWorkflowIdSchema.validate(id)) {
      throw new WorkflowFileError(`workflow file name is not a workflow id: ${file}`, file);
    }
    if (id.startsWith(USER_WORKFLOW_PREFIX)) {
      throw new WorkflowFileError(`workflow file name uses the reserved prefix: ${file}`, file);
    }
    if ((reference ? references : workflows).has(id))
      throw new WorkflowFileError(`workflow file name is taken: ${file}`, file);
    const { workflow: loaded, meta } = admitted(file, id, source, reference, allowlist);
    if (reference) references.set(id, loaded);
    else {
      workflows.set(id, { ...loaded, id, blocked: [] });
      names.set(id, meta.name ?? workflowName(id));
    }
    if (meta.family === undefined && fileFamilyOf(id) === "general") general.push(file);
  }
  for (const [id, reference] of references) {
    const text = workflows.get(id);
    if (text === undefined) {
      const file = `${id}${REFERENCE_SUFFIX}`;
      throw new WorkflowFileError(`reference graph has no workflow: ${file}`, file);
    }
    text.reference = reference;
  }
  return { workflows, names, general };
}

/** The workflows shipped with the server. */
export const BUNDLED_WORKFLOWS_DIR = join(import.meta.dirname, "workflows");

/**
 * The registry over every graph file given, from any number of directories,
 * in file name order. Two files of one name stop the server, as does a
 * default without a graph or more workflows than the list allows. Built once
 * at startup (index.ts); each request merges it with the user's own in its
 * catalog (catalog.ts). Each file that runs General only because its first
 * word names no family is logged once, by file name.
 */
export function createWorkflowRegistry({
  files,
  defaultWorkflow = DEFAULT_SETTINGS.comfyuiWorkflow,
  allowlist,
  log,
}: {
  files: readonly { file: string; source: unknown }[];
  defaultWorkflow?: WorkflowId | undefined;
  allowlist?: NodeAllowlist | undefined;
  log?: Logger | undefined;
}): WorkflowCatalog {
  const sorted = [...files].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const { workflows, names, general } = discoverWorkflows(sorted, allowlist);
  if (!workflows.has(defaultWorkflow)) throw new Error("the default workflow has no file");
  if (workflows.size > WORKFLOW_LIMITS.serverWorkflows) {
    throw new Error(`more than ${WORKFLOW_LIMITS.serverWorkflows} server workflows`);
  }
  const list = creatorArtWorkflowsSchema.parse({
    workflows: [...workflows].map(([id, { family }]) => ({
      id,
      name: names.get(id) ?? workflowName(id),
      family,
      scope: "server",
    })),
  });
  for (const file of general) log?.info({ event: "startup.workflows", family: "general", file });
  return catalogOver({
    list,
    has: (id) => workflows.has(id),
    get(id) {
      const found = workflows.get(id);
      if (found === undefined) throw new Error("workflow has no graph");
      return found;
    },
    defaultWorkflow,
  });
}

/** Whether a file's `ephemera` key asks to replace a bundled workflow; `admitted` validates the key. */
const overrides = (source: unknown): boolean =>
  (source as { ephemera?: { overrides?: unknown } | null } | null)?.ephemera?.overrides === true;

/**
 * The bundled files without those of each workflow an external file
 * overrides: its text graph and its reference graph both go, so an override
 * never runs beside a reference graph it did not bring. An override with no
 * bundled workflow of its id stops the server.
 */
function withoutOverridden(bundled: WorkflowFiles, external: WorkflowFiles): WorkflowFiles {
  const names = new Set(bundled.map(({ file }) => file));
  const replaced = new Set<string>();
  for (const { file, source } of external) {
    if (!overrides(source)) continue;
    if (file.endsWith(REFERENCE_SUFFIX) || !names.has(file)) {
      throw new WorkflowFileError(`workflow file overrides no bundled workflow: ${file}`, file);
    }
    replaced.add(file).add(file.replace(/\.json$/, REFERENCE_SUFFIX));
  }
  return bundled.filter(({ file }) => !replaced.has(file));
}

/**
 * The registry over the bundled graphs and, when configured, the graphs of
 * `EPHEMERA_WORKFLOWS_DIR`, which may add workflows or reference graphs for
 * bundled ones, and replace a bundled workflow only by declaring
 * `overrides` under `ephemera`.
 */
export function loadWorkflowRegistry({
  bundledDir = BUNDLED_WORKFLOWS_DIR,
  workflowsDir,
  defaultWorkflow,
  allowlist,
  log,
}: {
  bundledDir?: string;
  workflowsDir?: string | undefined;
  defaultWorkflow?: WorkflowId | undefined;
  /** The node classes files may use; the curated ones alone when not given. */
  allowlist?: NodeAllowlist | undefined;
  log?: Logger | undefined;
}): WorkflowCatalog {
  const external = workflowsDir === undefined ? [] : readWorkflowFiles(workflowsDir);
  return createWorkflowRegistry({
    files: [...withoutOverridden(readWorkflowFiles(bundledDir), external), ...external],
    defaultWorkflow,
    allowlist,
    log,
  });
}
