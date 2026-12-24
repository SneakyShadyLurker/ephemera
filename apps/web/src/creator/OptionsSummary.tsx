import { useQuery } from "@tanstack/react-query";
import { useSetting } from "../settings/settings.ts";
import { artWorkflowsQuery } from "./queries.ts";
import { workflowDisplayName } from "./WorkflowSelect.tsx";

/*
 * What a folded disclosure of choices says of them in its summary line,
 * shared by Describe and New art's Options.
 */

/** One choice, named and separated from the one before it. */
export function SummaryValue({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-baseline gap-1">
      <span aria-hidden="true">· </span>
      <span>{label} </span>
      <span className="max-w-48 min-w-0 truncate text-ink">{value}</span>
    </span>
  );
}

export function WorkflowSummary() {
  const workflow = useSetting((settings) => settings.comfyuiWorkflow);
  const workflows = useQuery(artWorkflowsQuery);
  const name = workflows.data?.find((option) => option.id === workflow)?.name;
  return (
    <SummaryValue
      label="Workflow"
      value={workflowDisplayName(name, workflows.isError, workflows.isPending)}
    />
  );
}
