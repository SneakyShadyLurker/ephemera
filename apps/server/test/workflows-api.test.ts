import {
  creatorArtWorkflowsSchema,
  type Inspection,
  inspectionSchema,
  settingsResponseSchema,
  userWorkflowId,
  WORKFLOW_LIMITS,
  type WorkflowGraph,
  workflowSavedResponseSchema,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  loadWorkflowFixture,
  loadWorkflowFixtures,
} from "../../../packages/core/test-fixtures/workflows.ts";
import { type FakeComfyuiOptions, fakeComfyui } from "./fake-comfyui.ts";
import fixture from "./fixtures/workflows/h3-sample.json" with { type: "json" };
import { ownerHeaders, requestJson, TEST_USER, testApp } from "./helpers.ts";
import { storeUserWorkflow, TEST_WORKFLOWS } from "./test-workflows.ts";

type Fetch = ReturnType<typeof fakeComfyui>["fetch"];

interface Setup extends FakeComfyuiOptions {
  /** The saved ComfyUI address; empty means none. */
  address?: string;
  /** The exported fixture whose `/object_info` the instance answers. */
  fixture?: string;
  wrap?: (fetch: Fetch) => Fetch;
}

function setup({ address = "http://comfy.test:8188", fixture: name, wrap, ...comfy }: Setup = {}) {
  const objectInfo =
    name === undefined
      ? {}
      : {
          objectInfo: z.record(z.string(), z.unknown()).parse(loadWorkflowFixture(name).objectInfo),
        };
  const { fetch } = fakeComfyui({ installedWorkflow: "h3-sample", ...objectInfo, ...comfy });
  const { app, lines, instances } = testApp({
    fetch: wrap?.(fetch) ?? fetch,
    workflows: TEST_WORKFLOWS,
  });
  const { stores } = instances.instance(TEST_USER);
  stores.settings.update({ comfyuiBaseUrl: address });
  const send = (method: string, path: string, body?: unknown, init?: RequestInit) =>
    app.request(`/api/workflows${path}`, requestJson(method, body, init));
  const inspected = async (body: object): Promise<Inspection> => {
    const response = await send("POST", "/inspect", body);
    expect(response.status).toBe(200);
    return inspectionSchema.parse(await response.json());
  };
  const created = async (extra: object = {}) => {
    const response = await send("POST", "", createBody(extra));
    expect(response.status).toBe(201);
    return workflowSavedResponseSchema.parse(await response.json());
  };
  return { app, lines, stores, send, inspected, created };
}

/** The fixture graph as a user's API export carries it: literal values and node titles. */
function exported(extra: WorkflowGraph = {}, inputs: Record<string, object> = {}) {
  const graph: WorkflowGraph = structuredClone(fixture);
  const literal = {
    "4": { text: "a lighthouse at dusk" },
    "6": { width: 1024, height: 1536, batch_size: 1 },
    "7": { seed: 1234567 },
  };
  for (const edits of [literal, inputs]) {
    for (const [id, edit] of Object.entries(edits)) Object.assign(graph[id]?.inputs ?? {}, edit);
  }
  return {
    ...Object.fromEntries(
      Object.entries(graph).map(([id, node]) => [id, { ...node, _meta: { title: `Node ${id}` } }]),
    ),
    ...extra,
  };
}

/** An export sampling a latent read from ComfyUI's files, which nothing may admit. */
const readsLatent = () =>
  exported(
    { "12": { class_type: "LoadLatent", inputs: { latent: "x.latent" } } },
    { "7": { latent_image: ["12", 0] } },
  );

const createBody = (extra: object = {}) => ({
  id: crypto.randomUUID(),
  name: "Lighthouse",
  family: "h3",
  graph: exported(),
  choices: { output: "9", latent: "6", prompt: ["4"] },
  ...extra,
});

describe("inspecting a file", () => {
  it("names a UI file's nodes by its titles, reports the fixes and finds the places", async () => {
    const { inspected } = setup({ fixture: "sdxl-basic" });
    const inspection = await inspected({
      source: loadWorkflowFixture("sdxl-basic").ui,
      fileName: "pier.v2.json",
    });
    expect(inspection).toMatchObject({
      format: "ui",
      checked: true,
      live: { state: "ready" },
      blocked: [],
      nameSuggestion: "pier.v2",
      detection: {
        prompt: { chosen: [{ node: "2", input: "text" }] },
        latent: { chosen: "4" },
        output: { chosen: "7" },
      },
      report: {
        changed: [expect.stringMatching(/^SaveImage \(node 7\)/)],
        skipped: [expect.stringMatching(/^PreviewImage \(node 8\)/)],
      },
    });
    expect(inspection.nodes).toContainEqual({
      id: "2",
      title: "Positive",
      classType: "CLIPTextEncode",
    });
  });

  it.each(
    loadWorkflowFixtures().flatMap(({ name, expect: outcome }) =>
      (["ui", "api"] as const).flatMap((format) =>
        outcome[format].ok ? [[name, format] as const] : [],
      ),
    ),
  )("takes %s (%s) through to a stored template with the default choices", async (name, format) => {
    const { inspected, created } = setup({ fixture: name });
    const { graph, blocked } = await inspected({ source: loadWorkflowFixture(name)[format] });
    expect(blocked).toEqual([]);
    const { workflow, checked } = await created({ family: "general", graph, choices: {} });
    expect(checked).toBe(true);
    expect(JSON.stringify(workflow.graph)).toContain("{{prompt}}");
  });

  it("says which nodes block an import: image loaders and readers of ComfyUI's files", async () => {
    const { ui } = loadWorkflowFixture("qwen-edit-images");
    const { blocked } = await setup({ fixture: "qwen-edit-images" }).inspected({ source: ui });
    expect(blocked).toEqual([{ classType: "LoadImage", reason: "reference_only" }]);
    expect((await setup().inspected({ source: readsLatent() })).blocked).toEqual([
      { classType: "LoadLatent", reason: "refused_writes" },
    ]);
  });

  it("needs a reachable ComfyUI for a UI file but not for an API file", async () => {
    const { send, inspected } = setup({ down: true });
    const { ui, api } = loadWorkflowFixture("sdxl-basic");
    const refused = await send("POST", "/inspect", { source: ui });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "comfyui_required" });
    expect(await inspected({ source: api })).toMatchObject({
      format: "api",
      checked: false,
      live: { state: "unavailable", reason: "unreachable" },
      nameSuggestion: "",
    });
  });

  it("admits one at a time per user and frees the slot when the client goes away", async () => {
    const holding = Promise.withResolvers<void>();
    let held = false;
    const { send } = setup({
      fixture: "sdxl-basic",
      wrap: (fetch) => async (input, init) => {
        if (String(input).endsWith("/object_info") && !held) {
          held = true;
          holding.resolve();
          await new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          });
        }
        return fetch(input, init);
      },
    });
    const body = { source: loadWorkflowFixture("sdxl-basic").ui };
    const client = new AbortController();
    const first = send("POST", "/inspect", body, { signal: client.signal });
    await holding.promise;
    expect((await send("POST", "/inspect", body)).status).toBe(429);
    client.abort();
    expect((await send("POST", "/inspect", body)).status).toBe(200);
    await first;
  });
});

describe("saving", () => {
  it("stores the finalized template and offers it first in the picker", async () => {
    const { app, created } = setup();
    const { workflow, checked } = await created();
    expect(checked).toBe(true);
    expect(workflow).toMatchObject({ name: "Lighthouse", family: "h3", revision: 0 });
    expect(workflow.graph["4"]?.inputs.text).toBe("{{prompt}}");
    expect(JSON.stringify(workflow.graph)).not.toMatch(/_meta|lighthouse/);
    const listed = await app.request("/api/creator/art/workflows", { headers: ownerHeaders() });
    const { workflows } = creatorArtWorkflowsSchema.parse(await listed.json());
    expect(workflows[0]).toMatchObject({ id: userWorkflowId(workflow.id), scope: "user" });
  });

  it("goes ahead unchecked without a ComfyUI", async () => {
    expect((await setup({ down: true }).created()).checked).toBe(false);
    expect((await setup({ address: "" }).created()).checked).toBe(false);
  });

  it("judges the graph that runs, not an output left out", async () => {
    const { created, send } = setup();
    const graph = exported({
      "9": { class_type: "SaveImage", inputs: { images: ["8", 0] } },
      "13": { class_type: "LoadImage", inputs: { image: "x.png" } },
      "14": { class_type: "SaveImage", inputs: { images: ["13", 0] } },
    });
    const { workflow } = await created({ graph });
    expect(workflow.graph).not.toHaveProperty("13");
    const choices = { output: "14", latent: "6", prompt: ["4"] };
    const refused = await send("POST", "", createBody({ name: "Pier", graph, choices }));
    expect(refused.status).toBe(422);
  });

  it.each<[string, Setup, object, object]>([
    [
      "a node that reads ComfyUI's files",
      {},
      { graph: readsLatent() },
      { error: "blocked_nodes", nodes: ["LoadLatent"] },
    ],
    [
      "a node the live ComfyUI reports as an output",
      { outputNodes: ["ModelAttentionBackend"] },
      {},
      { error: "blocked_nodes", nodes: ["ModelAttentionBackend"] },
    ],
    [
      "placeholder text Ephemera does not fill",
      {},
      { graph: exported({}, { "10": { attention: "{{x}}" } }) },
      { error: "invalid_workflow", code: "embedded_placeholder", nodes: ["10"] },
    ],
  ])("refuses %s, on create and on replace", async (_, options, extra, error) => {
    const { send, stores } = setup(options);
    const { uuid } = storeUserWorkflow(stores.workflows);
    const { graph, choices, ...rest } = createBody(extra);
    for (const response of [
      await send("POST", "", { ...rest, graph, choices }),
      await send("PUT", `/${uuid}/graph`, { revision: 0, graph, choices }),
    ]) {
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual(error);
    }
    expect(stores.workflows.list()).toMatchObject([{ id: uuid, revision: 0 }]);
  });

  it("refuses a taken name and one workflow too many", async () => {
    const { send, stores } = setup();
    storeUserWorkflow(stores.workflows, { name: "lighthouse" });
    const taken = await send("POST", "", createBody());
    expect([taken.status, await taken.json()]).toEqual([409, { error: "name_taken" }]);
    for (let index = 1; index < WORKFLOW_LIMITS.workflows; index++) {
      storeUserWorkflow(stores.workflows, { name: `Mine ${index}` });
    }
    const full = await send("POST", "", createBody({ name: "One more" }));
    expect([full.status, await full.json()]).toEqual([413, { error: "full" }]);
  });

  it("renames, replaces and deletes at the current revision", async () => {
    const { send, created, stores } = setup();
    const { workflow } = await created();
    const path = `/${workflow.id}`;
    const renamed = await send("PATCH", path, { revision: 0, name: "Harbour" });
    expect(await renamed.json()).toMatchObject({ workflow: { name: "Harbour", revision: 1 } });
    const stale = await send("PATCH", path, { revision: 0, name: "Pier" });
    expect([stale.status, await stale.json()]).toEqual([409, { error: "conflict", revision: 1 }]);

    const { choices } = createBody();
    const graph = exported({}, { "7": { steps: 20 } });
    const replaced = await send("PUT", `${path}/graph`, { revision: 1, graph, choices });
    expect(await replaced.json()).toMatchObject({
      checked: true,
      workflow: { revision: 2, graph: { "7": { inputs: { steps: 20 } } } },
    });

    stores.settings.update({ comfyuiWorkflow: userWorkflowId(workflow.id) });
    const deleted = await send("DELETE", path);
    const { settings } = settingsResponseSchema.parse(await deleted.json());
    expect(settings.comfyuiWorkflow).toBe(TEST_WORKFLOWS.defaultWorkflow);
    expect((await send("DELETE", path)).status).toBe(404);
  });
});

describe("hostile bodies", () => {
  let deep: unknown = 1;
  for (let level = 0; level < WORKFLOW_LIMITS.jsonDepth + 2; level++) deep = [deep];

  it.each([
    ["", (graph: unknown) => createBody({ graph })],
    ["/inspect", (source: unknown) => ({ source })],
  ])("are refused by POST %s before anything reads them", async (path, bodyOf) => {
    const { app, send, stores } = setup();
    expect((await send("POST", path, bodyOf("x".repeat(3 * 1024 * 1024)))).status).toBe(413);
    const tooDeep = await send("POST", path, bodyOf({ ...exported(), extra: deep }));
    expect(await tooDeep.json()).toEqual({ error: "invalid_workflow", code: "too_deep" });
    const reserved = await app.request(`/api/workflows${path}`, {
      method: "POST",
      headers: ownerHeaders(),
      body: JSON.stringify(bodyOf(exported())).replace('"inputs":{', '"inputs":{"__proto__":1,'),
    });
    expect(reserved.status).toBe(400);
    expect(stores.workflows.list()).toEqual([]);
  });
});

it("logs one line per request with operational fields only", async () => {
  const { lines, send, created, inspected } = setup();
  await inspected({ source: exported(), fileName: "harbour.json" });
  const { workflow } = await created();
  await send("POST", "", createBody());
  await send("PATCH", `/${workflow.id}`, { revision: 0, name: "Harbour" });
  await send("DELETE", `/${workflow.id}`);
  const logged = lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter(({ event }) => event !== "request");
  const time = expect.any(String);
  const durationMs = expect.any(Number);
  const line = (event: string, status: number, rest: object, level = "info") => ({
    time,
    level,
    event: `workflows.${event}`,
    status,
    durationMs,
    ...rest,
  });
  expect(logged).toEqual([
    line("inspect", 200, { format: "api", nodes: 10, checked: true }),
    line("create", 201, { nodes: 11, checked: true }),
    line("create", 409, { nodes: 11, checked: true, errorClass: "name_taken" }, "warn"),
    line("update", 200, {}),
    line("delete", 200, {}),
  ]);
});
