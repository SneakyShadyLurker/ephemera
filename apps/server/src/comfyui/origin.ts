import {
  closestWorkflows,
  imageModelsOf,
  type PortraitOrigin,
  type SceneWorkflow,
} from "@ephemera/core";
import { artStatus, comfyuiBaseStatus } from "../art.ts";
import type { Comfyui } from "./client.ts";
import type { RunWorkflow, WorkflowCatalog, WorkflowId } from "./workflow.ts";

/*
 * Which workflow a character's chat pictures are painted with: the one its
 * portrait was painted with, else one with the same image model, else one of
 * the same family, else the owner's default. One that cannot paint now is
 * passed over.
 */

/** What a portrait painted with `workflow` is recorded with. */
export const originOf = ({ id, family, graph }: RunWorkflow): PortraitOrigin => ({
  workflow: id,
  family,
  models: imageModelsOf(graph),
});

/**
 * The closest workflow that can paint now, with its status, all judged
 * against one inventory read. While ComfyUI cannot say, the closest admitted
 * one stands.
 */
export async function workflowLike(
  comfyui: Pick<Comfyui, "allows" | "inspect">,
  {
    origin,
    catalog,
    fallback,
    baseUrl,
    signal,
  }: {
    origin: PortraitOrigin | undefined;
    catalog: WorkflowCatalog;
    fallback: WorkflowId;
    baseUrl: string;
    signal: AbortSignal;
  },
): Promise<SceneWorkflow> {
  const close =
    origin === undefined
      ? []
      : closestWorkflows(
          origin,
          catalog.list.workflows
            .map(({ id }) => catalog.get(id))
            .filter(({ blocked }) => blocked.length === 0)
            .map(originOf),
          fallback,
        );
  const last = {
    workflow: fallback,
    match: origin === undefined ? null : ("default" as const),
  };
  const first = close[0] ?? last;
  const gate = comfyuiBaseStatus(baseUrl, comfyui);
  if (gate !== undefined) return { ...first, status: gate };
  const inspection = await comfyui.inspect({ baseUrl, signal });
  if (!inspection.reachable) return { ...first, status: artStatus(inspection) };
  const statusOf = (id: WorkflowId) => {
    const workflow = catalog.get(id);
    return artStatus({ reachable: true, ...inspection.missing(workflow, workflow.blocked) });
  };
  for (const candidate of close) {
    const status = statusOf(candidate.workflow);
    if (status.state === "ready") return { ...candidate, status };
  }
  return { ...last, status: statusOf(fallback) };
}
