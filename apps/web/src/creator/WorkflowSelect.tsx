import { useQuery } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { FAMILY_NAMES } from "../settings/pictures.ts";
import { applySettings, queueSettingsSave, useSetting } from "../settings/settings.ts";
import { artWorkflowsQuery } from "./queries.ts";

export function workflowDisplayName(
  name: string | undefined,
  isError: boolean,
  isPending: boolean,
): string {
  return (
    name ??
    (isError ? "Workflows not listed" : isPending ? "Listing workflows…" : "Workflow not found")
  );
}

/**
 * Takes the workflow into this tab at once, which asks for its status, and
 * saves it the way every setting is saved; art follows the tab's choice.
 */
function saveWorkflow(comfyuiWorkflow: string): void {
  applySettings({ comfyuiWorkflow });
  void queueSettingsSave({ comfyuiWorkflow }).catch(() => undefined);
}

/**
 * The workflow portraits are painted with, kept for the next card: beside
 * the model before a card, and under New art for the next batch. The
 * user's own come first under "Yours" when there are any, each with its
 * family after the name.
 */
export function WorkflowSelect(
  props: Omit<ComponentProps<typeof WorkflowPicker>, "value" | "onChoose" | "follow">,
) {
  const comfyuiWorkflow = useSetting((settings) => settings.comfyuiWorkflow);
  return <WorkflowPicker {...props} value={comfyuiWorkflow} onChoose={saveWorkflow} />;
}

/** The value of `follow`'s item; no workflow id has a `#`. */
const FOLLOW = "#follow";

/** A choice among the workflows, kept wherever `onChoose` puts it. */
export function WorkflowPicker({
  labelId,
  value,
  onChoose,
  follow,
  disabled = false,
  className,
  actionLabel,
}: {
  labelId: string;
  value: string;
  onChoose: (workflow: string) => void;
  /** A first choice that leaves the workflow to the host; `value` is then the one it settled on. */
  follow?: { label: string; chosen: boolean; onChoose: () => void };
  /** Held by the host beyond a single workflow (a run painting). */
  disabled?: boolean;
  className?: string;
  actionLabel?: string;
}) {
  const workflows = useQuery(artWorkflowsQuery);
  const options = workflows.data ?? [];
  const name = options.find((option) => option.id === value)?.name;
  const following = follow?.chosen === true;
  const yours = options.filter((option) => option.scope === "user");
  const server = options.filter((option) => option.scope === "server");
  const items = (group: typeof options) =>
    group.map((option) => (
      <SelectItem key={option.id} value={option.id} aside={FAMILY_NAMES[option.family]}>
        {option.name}
      </SelectItem>
    ));
  return (
    <Select
      value={following ? FOLLOW : value}
      disabled={disabled || options.length < 2}
      onValueChange={(picked) => {
        if (picked === FOLLOW) return follow?.onChoose();
        const chosen = options.find((option) => option.id === picked);
        if (chosen !== undefined && (following || chosen.id !== value)) onChoose(chosen.id);
      }}
    >
      <SelectTrigger
        aria-labelledby={labelId}
        placeholder="Choose a workflow"
        className={cn("w-full max-w-72 tablet:w-64", className)}
      >
        <span
          key={name}
          className={cn("min-w-0 flex-1 truncate fade-quick", name === undefined && "text-reed")}
        >
          {actionLabel ?? workflowDisplayName(name, workflows.isError, workflows.isPending)}
        </span>
      </SelectTrigger>
      <SelectContent label="Workflows" className="min-w-64">
        {follow !== undefined && <SelectItem value={FOLLOW}>{follow.label}</SelectItem>}
        {yours.length === 0 ? (
          items(server)
        ) : (
          <>
            <SelectGroup>
              <SelectGroupLabel>Yours</SelectGroupLabel>
              {items(yours)}
            </SelectGroup>
            <SelectGroup>
              <SelectGroupLabel>On this server</SelectGroupLabel>
              {items(server)}
            </SelectGroup>
          </>
        )}
      </SelectContent>
    </Select>
  );
}
