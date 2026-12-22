import { creatorArtWorkflowsSchema, userWorkflowId, userWorkflowUuid } from "@ephemera/core";
import type { Stores, WorkflowStore } from "../persistence/store.ts";
import type { NodeAllowlist } from "./allowlist.ts";
import {
  catalogOver,
  describeWorkflow,
  type WorkflowCatalog,
  type WorkflowId,
} from "./workflow.ts";

/*
 * The workflows one request may run: the user's own (`user-<uuid>`) and the
 * server's, merged per request from the user's store and the server set
 * built at startup. Nothing here outlives the request, so no user's graph
 * reaches another request or another user, and a replaced or deleted graph
 * is never served stale.
 */

/** The `blocked` entry of a stored graph `describeWorkflow` cannot read. */
const INVALID_GRAPH = "invalid_graph";

/** How a route reaches its request's catalog: from the requester's own stores (user.ts). */
export type CatalogFor = (c: {
  var: { user: { stores: Pick<Stores, "workflows"> } };
}) => WorkflowCatalog;

/**
 * The catalog of one request, over the server set, the requester's store and
 * the server's node policy: the user's workflows by name ("Yours"), then the
 * server's in file name order.
 */
export function createWorkflowCatalog(
  server: WorkflowCatalog,
  store: WorkflowStore,
  allowlist: NodeAllowlist,
): WorkflowCatalog {
  const rows = store.list();
  const stored = new Set(rows.map((row) => row.id));
  /** The stored row's uuid when `id` names one of the user's workflows. */
  const userUuid = (id: WorkflowId) => {
    const uuid = userWorkflowUuid(id);
    return uuid !== undefined && stored.has(uuid) ? uuid : undefined;
  };
  const own = rows.map(({ id, name, family }) => ({
    id: userWorkflowId(id),
    name,
    family,
    scope: "user",
  }));
  return catalogOver({
    list: creatorArtWorkflowsSchema.parse({ workflows: [...own, ...server.list.workflows] }),
    has: (id) => userUuid(id) !== undefined || server.has(id),
    get(id) {
      const uuid = userUuid(id);
      if (uuid === undefined) return server.get(id);
      const row = store.get(uuid);
      if (row === undefined) throw new Error("workflow has no graph");
      const { graph, family } = row;
      const classes = new Set(Object.values(graph).map((node) => node.class_type));
      const blocked = [...classes].filter((name) => !allowlist.allows(name, "import"));
      try {
        return { id, ...describeWorkflow(graph, family), blocked };
      } catch {
        // A stored graph no save could have written stays listed and never runs.
        const unread = { graph, output: "", family, single: false, scaled: false };
        return { id, ...unread, blocked: [...blocked, INVALID_GRAPH] };
      }
    },
    defaultWorkflow: server.defaultWorkflow,
  });
}
