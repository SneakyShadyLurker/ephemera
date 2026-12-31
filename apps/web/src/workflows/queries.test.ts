import { DEFAULT_SETTINGS, type WorkflowCreate } from "@ephemera/core";
import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "../app/query.ts";
import { ART_STATUS_KEY, artWorkflowsQuery } from "../creator/queries.ts";
import { settingsQuery } from "../settings/settings.ts";
import {
  createWorkflow,
  deleteWorkflow,
  findWorkflow,
  inspectWorkflow,
  replaceWorkflowGraph,
  updateWorkflow,
  workflowsQuery,
} from "./queries.ts";

const UUID = "0b6f7c3e-2d4a-4f8e-9a1b-5c6d7e8f9a0b";
/** A node class found nowhere but in this graph, so any copy of the graph shows up by it. */
const MARKER = "MarkerSaveNode";
const graph = { 9: { class_type: MARKER, inputs: { images: ["8", 0] } } };
const CREATE: WorkflowCreate = {
  id: UUID,
  name: "Portrait",
  family: "general",
  graph,
  choices: {},
};
const row = { id: UUID, name: "Portrait", family: "general", nodes: 1, revision: 0, updatedAt: 2 };
const { nodes: _nodes, ...fields } = row;
const stored = { ...fields, graph, createdAt: 1 };
const inspection = {
  format: "api",
  checked: true,
  graph,
  nodes: [{ id: "9", title: "Save", classType: MARKER }],
  detection: {
    prompt: { chosen: null, candidates: [] },
    latent: { chosen: null, candidates: [] },
    seed: [],
    output: { chosen: "9", candidates: [] },
    familyGuess: "general",
  },
  report: { changed: [], skipped: [] },
  blocked: [],
  live: { state: "ready" },
  nameSuggestion: "Portrait",
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  queryClient.clear();
});

/** Answers every request as the server would see it. */
const serving = (answer: (request: Request) => Response | Promise<Response>) =>
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
    answer(
      new Request(typeof input === "string" ? new URL(input, "http://localhost") : input, init),
    ),
  );
const refusal = (status: number, body: object) => Response.json(body, { status });
const inspect = () => inspectWorkflow({ source: graph }, new AbortController().signal);
const UNREACHABLE = { ok: false, reason: "unreachable" };

it("a write asks for the list, the picker's workflows and every status again", async () => {
  serving(({ method }) =>
    Response.json(
      { workflow: stored, checked: true, settings: DEFAULT_SETTINGS },
      {
        status: method === "POST" ? 201 : 200,
      },
    ),
  );
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  for (const write of [
    () => createWorkflow(CREATE),
    () => updateWorkflow(UUID, { revision: 0, name: "Portrait" }),
    () => replaceWorkflowGraph(UUID, { revision: 0, graph, choices: {} }),
    () => deleteWorkflow(UUID),
  ]) {
    invalidate.mockClear();
    expect(await write()).toMatchObject({ ok: true });
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      workflowsQuery.queryKey,
      artWorkflowsQuery.queryKey,
      ART_STATUS_KEY,
    ]);
  }
});

it("a delete, here or in another tab, takes the fallback only when this tab chose it", async () => {
  const mine = { ...DEFAULT_SETTINGS, theme: "dark" as const };
  const settings = { ...DEFAULT_SETTINGS, theme: "light", comfyuiWorkflow: "moss-studio" };
  const chosen = `user-${UUID}`;
  const goneElsewhere = ({ method }: Request) =>
    method === "DELETE" ? refusal(404, { error: "not_found" }) : Response.json({ settings });
  for (const [answer, before, left] of [
    [() => Response.json({ settings }), chosen, "moss-studio"],
    [() => Response.json({ settings }), "h3-other", "h3-other"],
    [goneElsewhere, chosen, "moss-studio"],
  ] as const) {
    queryClient.setQueryData(settingsQuery.queryKey, { ...mine, comfyuiWorkflow: before });
    serving(answer);
    await deleteWorkflow(UUID);
    expect(queryClient.getQueryData(settingsQuery.queryKey)).toEqual({
      ...mine,
      comfyuiWorkflow: left,
    });
  }
});

it("a lost create is told from one the list does not know", async () => {
  serving(() => Response.json({ workflows: [row] }));
  expect(await findWorkflow(UUID)).toEqual({ ok: true, value: row });
  serving(() => Response.json({ workflows: [] }));
  expect(await findWorkflow(UUID)).toEqual({ ok: true, value: null });
  serving(() => new Response("bad gateway", { status: 502 }));
  expect(await findWorkflow(UUID)).toEqual(UNREACHABLE);
});

it("an inspect is asked again while the server ends the last one, then says it is busy", async () => {
  vi.useFakeTimers();
  let busy = 1;
  serving(() => (busy-- > 0 ? refusal(429, { error: "busy" }) : Response.json(inspection)));
  const answered = inspect();
  await vi.runAllTimersAsync();
  expect(await answered).toEqual({ ok: true, value: inspection });
  busy = Number.POSITIVE_INFINITY;
  const refused = inspect();
  await vi.runAllTimersAsync();
  expect(await refused).toEqual({ ok: false, reason: "busy" });
});

it("no graph stays in the query or mutation cache", async () => {
  serving(({ url, method }) => {
    if (url.endsWith("/inspect")) return Response.json(inspection);
    return method === "POST"
      ? refusal(201, { workflow: stored, checked: true })
      : Response.json({ workflows: [row] });
  });
  await queryClient.query(workflowsQuery);
  expect(await inspect()).toMatchObject({ ok: true });
  expect(await createWorkflow(CREATE)).toMatchObject({ ok: true });
  const queries = queryClient.getQueryCache().getAll();
  expect(queries).not.toEqual([]);
  expect(JSON.stringify(queries.map(({ queryKey, state }) => [queryKey, state]))).not.toContain(
    MARKER,
  );
  expect(queryClient.getMutationCache().getAll()).toEqual([]);
});

it.each<[string, () => Promise<unknown>, Response, unknown]>([
  [
    "a refused graph",
    () => createWorkflow(CREATE),
    refusal(422, { error: "invalid_workflow", code: "unknown_node", nodes: ["4"] }),
    { ok: false, reason: "invalid_workflow", code: "unknown_node", nodes: ["4"] },
  ],
  [
    "a conflict",
    () => updateWorkflow(UUID, { revision: 0, name: "Portrait" }),
    refusal(409, { error: "conflict", revision: 4 }),
    { ok: false, reason: "conflict", revision: 4 },
  ],
  [
    "a large file",
    inspect,
    refusal(413, { error: "payload_too_large" }),
    { ok: false, reason: "too_large" },
  ],
  // Another status, a refusal the route never gives and a proxy's page are not Ephemera's.
  ["a body under another status", inspect, refusal(409, { error: "busy" }), UNREACHABLE],
  [
    "a refusal of another route",
    () => deleteWorkflow(UUID),
    refusal(409, { error: "name_taken" }),
    UNREACHABLE,
  ],
  ["a proxy's page", inspect, new Response("<html>", { status: 502 }), UNREACHABLE],
])("reads %s", async (_, send, response, result) => {
  serving(() => response.clone());
  expect(await send()).toEqual(result);
});
