import {
  type CreatorArtStatus,
  closestWorkflows,
  type PortraitOrigin,
  type SceneWorkflow,
} from "@ephemera/core";
import { artStatus, comfyuiBaseStatus } from "../art.ts";
import type { Comfyui } from "./client.ts";
import { originOf, type RunWorkflow, type WorkflowCatalog, type WorkflowId } from "./workflow.ts";

/*
 * Which workflow a character's chat pictures are painted with: the one
 * Session chose, else the one its portrait was painted with, else one with
 * the same image model, else one of the same family, else the owner's
 * default. Of the portrait's, one that cannot paint now is passed over.
 */

/** What a choice is made from, read together once ComfyUI answered. */
interface Current {
  /** Session's choice, when it was made beside the portrait stored now. */
  chosen: WorkflowId | undefined;
  origin: PortraitOrigin | undefined;
  catalog: WorkflowCatalog;
  fallback: WorkflowId;
}

/**
 * The workflow with its status, all judged against one inventory read. While
 * ComfyUI cannot say, the closest admitted one stands. `current` is read
 * after that wait, so a workflow replaced or deleted during it is judged as
 * it is now.
 */
export async function workflowLike(
  comfyui: Pick<Comfyui, "allows" | "inspect">,
  options: {
    current: () => Current;
    baseUrl: string;
    signal: AbortSignal;
  },
): Promise<SceneWorkflow> {
  const { current, baseUrl, signal } = options;
  const gate = comfyuiBaseStatus(baseUrl, comfyui);
  const inspection = gate === undefined ? await comfyui.inspect({ baseUrl, signal }) : undefined;

  const { chosen, origin, catalog, fallback } = current();
  const statusOf = (workflow: RunWorkflow): CreatorArtStatus => {
    if (inspection === undefined) return gate ?? { state: "off" };
    return artStatus(
      inspection.reachable
        ? { reachable: true, ...inspection.missing(workflow, workflow.blocked) }
        : inspection,
    );
  };
  if (chosen !== undefined && catalog.has(chosen))
    return { workflow: chosen, match: "chosen", status: statusOf(catalog.get(chosen)) };
  if (origin !== undefined) {
    const runs = new Map(
      catalog.list.workflows
        .map(({ id }) => catalog.get(id))
        .filter(({ blocked }) => blocked.length === 0)
        .map((run) => [run.id, run]),
    );
    for (const { workflow, match } of closestWorkflows(
      origin,
      [...runs.values()].map(originOf),
      fallback,
    )) {
      const run = runs.get(workflow);
      if (run === undefined) continue;
      const status = statusOf(run);
      if (status.state === "ready" || inspection?.reachable !== true)
        return { workflow, match, status };
    }
  }
  return {
    workflow: fallback,
    match: origin === undefined ? null : "default",
    status: statusOf(catalog.get(fallback)),
  };
}
