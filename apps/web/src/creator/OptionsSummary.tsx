import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useSetting } from "../settings/settings.ts";
import { artWorkflowsQuery } from "./queries.ts";
import { workflowDisplayName } from "./WorkflowSelect.tsx";

/*
 * What a folded disclosure of choices says of them in its summary, shared by
 * Describe and New art's Options.
 */

/**
 * One choice in Describe's running summary: its name and value stay together
 * as the line wraps, and space alone sets it apart from the next.
 */
export function SummaryValue({ label, value }: { label: string; value: ReactNode }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-baseline gap-1.5">
      <span className="shrink-0">{label} </span>
      <span className="max-w-48 min-w-0 truncate text-ink">{value} </span>
    </span>
  );
}

/** The chosen workflow's name, or what is known of it while there is none. */
export function WorkflowName() {
  const workflow = useSetting((settings) => settings.comfyuiWorkflow);
  const workflows = useQuery(artWorkflowsQuery);
  const name = workflows.data?.find((option) => option.id === workflow)?.name;
  return workflowDisplayName(name, workflows.isError, workflows.isPending);
}
