import type { WorkflowGraph, WorkflowNode } from "./graph.ts";
import type { NodeMetaMap } from "./meta.ts";

/*
 * Reading a graph's links: an input holding `[nodeId, slot]` takes another
 * node's output. Normalization, detection and finalization share these.
 */

/** The classes that save or preview an image without `/object_info` saying so. */
const OUTPUT_CLASSES: ReadonlySet<string> = new Set([
  "SaveImage",
  "PreviewImage",
  "SaveImageWebsocket",
]);
/** The one output a template ends in. */
export const SAVER = "SaveImageWebsocket";

type Link = [string, number];
export const isLink = (value: unknown): value is Link =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === "string" &&
  Number.isInteger(value[1]);
export const linksOf = (node: WorkflowNode): Link[] => Object.values(node.inputs).filter(isLink);

/** Every node id referenced as a link source by any node in `nodes`. */
export const consumedNodes = (nodes: Iterable<WorkflowNode>): Set<string> => {
  const consumed = new Set<string>();
  for (const node of nodes) {
    for (const [id] of linksOf(node)) consumed.add(id);
  }
  return consumed;
};

/**
 * Removes from `nodes` what only a left-out output used: each node another one
 * took from in `source` and none takes from any more, but for the outputs in
 * `kept`. Answers their ids in the order they went.
 */
export function dropUnused(
  nodes: Map<string, WorkflowNode>,
  source: WorkflowGraph,
  kept: ReadonlySet<string>,
): string[] {
  const consumed = consumedNodes(Object.values(source));
  const dropped: string[] = [];
  for (let before = -1; before !== dropped.length; ) {
    before = dropped.length;
    const used = consumedNodes(nodes.values());
    for (const id of nodes.keys()) {
      if (!kept.has(id) && consumed.has(id) && !used.has(id)) {
        nodes.delete(id);
        dropped.push(id);
      }
    }
  }
  return dropped;
}

/** Whether `classType` is a known output class or reported as an output node by `/object_info`. */
export const isOutputNode = (classType: string, meta: NodeMetaMap | undefined): boolean =>
  OUTPUT_CLASSES.has(classType) || meta?.get(classType)?.outputNode === true;

/** Every node `roots` take output from, directly or through others, the roots included. */
export function upstreamOf(
  nodes: ReadonlyMap<string, WorkflowNode>,
  roots: Iterable<string>,
): Set<string> {
  const pending = [...roots].filter((id) => nodes.has(id));
  const seen = new Set(pending);
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const [origin] of linksOf(nodes.get(id) ?? { class_type: "", inputs: {} })) {
      if (!seen.has(origin) && nodes.has(origin)) {
        seen.add(origin);
        pending.push(origin);
      }
    }
  }
  return seen;
}

/** Whether `target`'s output reaches `from` by following links upstream. */
export function reaches(
  nodes: ReadonlyMap<string, WorkflowNode>,
  from: string,
  target: string,
): boolean {
  return from === target || upstreamOf(nodes, [from]).has(target);
}
