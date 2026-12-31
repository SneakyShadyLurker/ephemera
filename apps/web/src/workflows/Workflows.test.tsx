import {
  type CreatorArtStatus,
  DEFAULT_SETTINGS,
  userWorkflowId,
  WORKFLOW_LIMITS,
  type WorkflowSummary,
} from "@ephemera/core";
import { QueryClient, QueryClientProvider, type QueryKey } from "@tanstack/react-query";
import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ART_STATUS_KEY, artWorkflowsQuery } from "../creator/queries.ts";
import { settingsQuery } from "../settings/settings.ts";
import { workflowsQuery } from "./queries.ts";
import { Workflows } from "./Workflows.tsx";

vi.mock("@/app/form-factor.ts", async (original) => ({
  ...(await original<typeof import("@/app/form-factor.ts")>()),
  useFormFactor: () => "desktop",
  useSlimPhone: () => false,
}));

const summary = (index: number, name: string): WorkflowSummary => ({
  id: `${String(index).padStart(8, "0")}-2d4a-4f8e-9a1b-5c6d7e8f9a0b`,
  name,
  family: "general",
  nodes: 38,
  revision: 0,
  updatedAt: 0,
});
const CHOSEN = summary(1, "Flux Dev Portrait");
const OTHER = summary(2, "Moss Studio");
const SERVER = "h3-image";

/** The list with its queries answered: `status` for every workflow, `failed` queries on top. */
function render({
  yours = [CHOSEN, OTHER],
  status,
  statusFailed = false,
  listFailed = false,
}: {
  yours?: WorkflowSummary[];
  status?: CreatorArtStatus;
  statusFailed?: boolean;
  listFailed?: boolean;
} = {}) {
  // Static rendering observes failures without starting them again on mount.
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
  const fail = (queryKey: QueryKey) =>
    client
      .getQueryCache()
      .build(client, { queryKey })
      .setState({ status: "error", error: new Error("unavailable"), fetchStatus: "idle" });
  client.setQueryData(settingsQuery.queryKey, {
    ...DEFAULT_SETTINGS,
    comfyuiBaseUrl: "http://comfyui.local:8188",
    comfyuiWorkflow: userWorkflowId(CHOSEN.id),
  });
  client.setQueryData(workflowsQuery.queryKey, yours);
  client.setQueryData(artWorkflowsQuery.queryKey, [
    { id: SERVER, name: "MiniMax H3 Image", family: "h3", scope: "server" },
  ]);
  for (const id of [...yours.map((workflow) => userWorkflowId(workflow.id)), SERVER]) {
    if (status !== undefined) client.setQueryData([...ART_STATUS_KEY, id], status);
    if (statusFailed) fail([...ART_STATUS_KEY, id]);
  }
  if (listFailed) fail(workflowsQuery.queryKey);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Workflows
        importRef={createRef()}
        onImport={() => {}}
        onReplace={() => {}}
        onEditAddress={() => {}}
      />
    </QueryClientProvider>,
  );
  const rowOf = (name: string) =>
    html
      .split("<li")
      .find((row) => row.includes(name))
      ?.replaceAll("&#x27;", "'") ?? "";
  return { html, chosen: rowOf(CHOSEN.name), other: rowOf(OTHER.name) };
}

const REMEDIES = ["Add the address", "Edit the address", "Choose another"];
const unavailable = (reason: Extract<CreatorArtStatus, { state: "unavailable" }>["reason"]) =>
  ({ state: "unavailable", reason }) as const;

describe("a workflow's status", () => {
  it.each<[string, CreatorArtStatus | undefined, string, string | undefined]>([
    ["not known yet", undefined, "Checking", undefined],
    ["ready", { state: "ready" }, "Ready", undefined],
    ["without an address", { state: "off" }, "No address", "Add the address"],
    ["at a wrong address", unavailable("unreachable"), "Unavailable", "Edit the address"],
    ["refused by its server", unavailable("unauthorized"), "Unavailable", undefined],
    [
      "lacking a node",
      { state: "missing", nodes: ["MissingNode"], models: [] },
      "Missing requirements",
      "Choose another",
    ],
  ])("%s: says so, and offers the chosen one's way out", (_, status, words, remedy) => {
    const { chosen, other } = render(status === undefined ? {} : { status });
    expect(chosen).toContain("Selected");
    expect(other).not.toContain("Selected");
    for (const row of [chosen, other]) expect(row).toContain(`>${words}</span>`);
    for (const name of REMEDIES) {
      expect(chosen.includes(name), name).toBe(name === remedy);
      expect(other).not.toContain(name);
    }
    if (status?.state === "missing") expect(other).toContain("MissingNode");
  });

  it("says a check failed instead of an older answer, once when the list failed too", () => {
    const status: CreatorArtStatus = { state: "missing", nodes: ["MissingNode"], models: [] };
    const { chosen } = render({ status, statusFailed: true });
    expect(chosen).toContain("Couldn't check</span>");
    expect(chosen).toContain("Couldn't check this workflow");
    expect(chosen).not.toMatch(/MissingNode|Choose another/);
    const both = render({ status, statusFailed: true, listFailed: true });
    expect(both.html).toContain("The list could not be refreshed");
    expect(both.chosen).toContain("Couldn't check</span>");
    expect(both.chosen).not.toContain("Couldn't check this workflow");
  });
});

it("says why nothing more can be imported at the limit", () => {
  const yours = Array.from({ length: WORKFLOW_LIMITS.workflows }, (_, i) => summary(i, `W${i}`));
  const { html } = render({ yours });
  const button = html.match(/<button[^>]*>(?:(?!<\/button>).)*Import a workflow/)?.[0] ?? "";
  expect(button).toContain('aria-disabled="true"');
  const described = button.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(html).toContain(`id="${described}"`);
});
