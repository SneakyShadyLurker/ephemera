import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS, type WorkflowGraph } from "@ephemera/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { createAllowlist } from "../src/comfyui/allowlist.ts";
import { createWorkflowCatalog } from "../src/comfyui/catalog.ts";
import {
  createWorkflowRegistry,
  fillWorkflow,
  loadWorkflowRegistry,
  WorkflowFileError,
} from "../src/comfyui/workflow.ts";
import { loadConfig } from "../src/config.ts";
import { createLogger } from "../src/log.ts";
import {
  createMemoryPortraitFiles,
  createStores,
  openUserDatabase,
} from "../src/persistence/index.ts";
import { readWorkflowFiles } from "../src/persistence/workflow-files.ts";
import { ownerHeaders, requestJson, TEST_USER, testApp } from "./helpers.ts";
import {
  FIXTURE_WORKFLOWS_DIR,
  storeUserWorkflow,
  TEST_WORKFLOWS,
  testWorkflows,
  userGraph,
} from "./test-workflows.ts";

const FIXTURES = new Map(
  readWorkflowFiles(FIXTURE_WORKFLOWS_DIR).map(({ file, source }) => [file, source as object]),
);
const moss = (extra: object = {}) => ({ ...FIXTURES.get("moss-fixture.json"), ...extra });

/** A scratch directory of workflow files, as an operator mounts one. */
function directory(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "ephemera-workflows-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(files)) {
    writeFileSync(join(dir, file), typeof source === "string" ? source : JSON.stringify(source));
  }
  return dir;
}

describe("the server's workflows", () => {
  it("are the bundled ones, h3-image the default, without a directory or with an empty one", () => {
    const registry = loadWorkflowRegistry({});
    expect(registry.defaultWorkflow).toBe(DEFAULT_SETTINGS.comfyuiWorkflow);
    expect(registry.get("h3-image")).toMatchObject({
      family: "h3",
      single: true,
      scaled: true,
      reference: { family: "h3", single: true, scaled: true },
    });
    expect(loadWorkflowRegistry({ workflowsDir: directory({ ".keep": "" }) }).list).toEqual(
      registry.list,
    );
  });

  it("join a directory's in file name order, named by their ids or their `ephemera` key", () => {
    const lines: string[] = [];
    const registry = loadWorkflowRegistry({
      workflowsDir: directory({
        "flux-dev2.json": moss(),
        "flux-named.json": moss({ ephemera: { family: "moss", name: "Flux Portrait" } }),
        "h3-sample.json": FIXTURES.get("h3-sample.json"),
        "h3-sample.reference.json": FIXTURES.get("h3-sample.reference.json"),
      }),
      defaultWorkflow: "h3-sample",
      log: createLogger((line) => lines.push(line)),
    });
    expect(registry.list.workflows).toEqual([
      { id: "flux-dev2", name: "Flux Dev 2", family: "general", scope: "server" },
      { id: "flux-named", name: "Flux Portrait", family: "moss", scope: "server" },
      { id: "h3-image", name: "MiniMax H3 Image", family: "h3", scope: "server" },
      { id: "h3-sample", name: "H3 Sample", family: "h3", scope: "server" },
    ]);
    expect(registry.get("flux-named").graph).toEqual(moss());
    expect(registry.get("h3-sample")).toMatchObject({ single: false, reference: { family: "h3" } });
    // A name that says no family runs General; the operator is told which file does.
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { event: "startup.workflows", file: "flux-dev2.json" },
    ]);
    // A saved choice that is gone reads as the default; a named one is refused.
    expect(registry.requested(undefined, "h3-removed")).toBe("h3-sample");
    expect(registry.requested("h3-removed", "h3-image")).toBeUndefined();
  });

  it("replace a bundled one, with its reference graph, only by saying so", () => {
    const replacement = FIXTURES.get("h3-fixture.json");
    const registry = loadWorkflowRegistry({
      workflowsDir: directory({
        "h3-image.json": { ...replacement, ephemera: { overrides: true, name: "Replacement" } },
      }),
    });
    expect(registry.list.workflows).toMatchObject([{ id: "h3-image", name: "Replacement" }]);
    expect(registry.get("h3-image").graph).toEqual(replacement);
    expect(registry.get("h3-image").reference).toBeUndefined();
  });

  it("take MOSS settings on a direct text graph", () => {
    const settings = { mossTrigger: "word.\n\n", mossProfile: "snapshot" };
    const file = "moss-example.json";
    const registry = (source: object) =>
      createWorkflowRegistry({ files: [{ file, source }], defaultWorkflow: "moss-example" });
    expect(registry(moss({ ephemera: settings })).get("moss-example")).toMatchObject(settings);
    const joined = { class_type: "StringConcatenate", inputs: { string_b: "{{prompt}}" } };
    expect(() => registry(moss({ ephemera: settings, "4": joined }))).toThrow(WorkflowFileError);
  });

  const node = (class_type: string) => ({ class_type, inputs: {} });
  const batchOf4 = structuredClone(moss()) as WorkflowGraph;
  if (batchOf4["6"]) batchOf4["6"].inputs.batch_size = 4;
  it.each<[string, string, unknown]>([
    ["unreadable JSON", "moss-broken.json", "{ not json"],
    ["no graph", "moss-shape.json", { "1": {} }],
    ["a node that writes files", "moss-extra.json", moss({ "99": node("SaveImage") })],
    ["a node on no list", "moss-extra.json", moss({ "99": node("SomeCustomNode") })],
    ["an unknown `ephemera` value", "flux-x.json", moss({ ephemera: { family: "flux" } })],
    ["a batch without its count", "moss-batch.json", batchOf4],
    ["the prefix of users' ids", "user-anything.json", moss()],
    ["a bundled id it does not override", "h3-image.json", moss()],
    ["an override of nothing", "h3-other.json", moss({ ephemera: { overrides: true } })],
    [
      "a reference without its workflow",
      "h3-x.reference.json",
      FIXTURES.get("h3-sample.reference.json"),
    ],
  ])("stop the start on %s, naming the file only", (_, file, source) => {
    const workflowsDir = directory({ [file]: source });
    let thrown: unknown;
    try {
      loadWorkflowRegistry({ workflowsDir });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(WorkflowFileError);
    expect(thrown).toMatchObject({ file, message: expect.stringContaining(file) });
    expect(String(thrown)).not.toContain(workflowsDir);
  });

  it("stop the start when the default has no file", () => {
    expect(() => loadWorkflowRegistry({ defaultWorkflow: "moss-removed" })).toThrow(
      "the default workflow has no file",
    );
  });

  it("admit the operator's extra classes, never one that writes files", () => {
    const env = {
      EPHEMERA_UPSTREAM_BASE_URL: "http://upstream.test/v1",
      EPHEMERA_UPSTREAM_API_KEY: "key",
      EPHEMERA_PROXY_KEY: "p".repeat(40),
      EPHEMERA_DATA_KEY: "0".repeat(64),
      EPHEMERA_ORIGIN: "https://ephemera.test",
    };
    const { extraNodes } = loadConfig({
      ...env,
      EPHEMERA_COMFYUI_EXTRA_NODES: " MyNode, ,Pack.Node:v2 ,",
    });
    expect(extraNodes).toEqual(["MyNode", "Pack.Node:v2"]);
    const workflowsDir = directory({ "moss-extra.json": moss({ "99": node("MyNode") }) });
    const allowlist = createAllowlist(extraNodes);
    expect(loadWorkflowRegistry({ workflowsDir, allowlist }).has("moss-extra")).toBe(true);
    expect(() =>
      loadConfig({ ...env, EPHEMERA_COMFYUI_EXTRA_NODES: "MyNode,MyCustomSave" }),
    ).toThrow(/EPHEMERA_COMFYUI_EXTRA_NODES.*MyCustomSave/s);
  });
});

describe("fillWorkflow", () => {
  const values = { prompt: "a keeper", seed: 7, width: 1024, height: 1536, count: 4 };
  const template = TEST_WORKFLOWS.get("h3-sample").graph;

  it.each([
    'She said "stay"\r\n\tC:\\path \\u0041',
    "{{seed}} {{prompt}} and {{count}}",
    '"}, "9": {"class_type": "SaveImage", "inputs": {}}, "x": {"',
  ])("puts hostile prompt text in exactly and only as the prompt: %j", (prompt) => {
    const filled = JSON.parse(JSON.stringify(fillWorkflow(template, { ...values, prompt })));
    const expected = structuredClone(template);
    Object.assign(expected["4"]?.inputs ?? {}, { text: prompt });
    Object.assign(expected["6"]?.inputs ?? {}, { width: 1024, height: 1536, batch_size: 4 });
    Object.assign(expected["7"]?.inputs ?? {}, { seed: 7 });
    expect(filled).toEqual(expected);
  });

  it("refuses a template and values that do not fit each other", () => {
    const edited = (id: string, inputs: object) => {
      const graph = structuredClone(template);
      Object.assign(graph[id]?.inputs ?? {}, inputs);
      return graph;
    };
    expect(() => fillWorkflow(edited("7", { seed: 1 }), values)).toThrow(/lacks a placeholder/);
    expect(() => fillWorkflow(edited("7", { steps: "{{steps}}" }), values)).toThrow(/unknown/);
    expect(() => fillWorkflow(edited("4", { text: "x, {{prompt}}" }), values)).toThrow(/embedded/);
    const referenceImage = "lease:asset";
    expect(() => fillWorkflow(template, { ...values, referenceImage })).toThrow(/lacks/);
    const single = TEST_WORKFLOWS.get("h3-fixture").graph;
    expect(() => fillWorkflow(single, { ...values, scale: 0.5 })).toThrow(/one picture per run/);
  });
});

describe("one user's catalog", () => {
  function fresh() {
    const { workflows } = createStores(openUserDatabase(undefined).db, createMemoryPortraitFiles());
    const catalog = (extra: string[] = []) =>
      createWorkflowCatalog(TEST_WORKFLOWS, workflows, createAllowlist(extra));
    return { workflows, catalog };
  }

  it("lists the user's workflows by name, then the server's", () => {
    const { workflows, catalog } = fresh();
    const b = storeUserWorkflow(workflows, { name: "b portrait", family: "general" });
    const a = storeUserWorkflow(workflows, { name: "A portrait", family: "moss" });
    expect(catalog().list.workflows).toEqual([
      { id: a.id, name: "A portrait", family: "moss", scope: "user" },
      { id: b.id, name: "b portrait", family: "general", scope: "user" },
      ...TEST_WORKFLOWS.list.workflows,
    ]);
    expect(catalog().get(b.id)).toEqual({
      id: b.id,
      graph: userGraph(),
      output: "9",
      family: "general",
      single: false,
      scaled: false,
      blocked: [],
    });
  });

  it("keeps one it can no longer run in the list, with what blocks it", () => {
    const { workflows, catalog } = fresh();
    const { id } = storeUserWorkflow(workflows, {
      graph: userGraph(5, {
        "20": { class_type: "OperatorNode", inputs: {} },
        // Only the server's reference graphs may load an image.
        "21": { class_type: "LoadImage", inputs: { image: "x.png" } },
      }),
    });
    const { "9": _saver, ...unreadable } = userGraph();
    const broken = storeUserWorkflow(workflows, { name: "Broken", graph: unreadable });
    expect(catalog().get(id).blocked).toEqual(["OperatorNode", "LoadImage"]);
    expect(catalog(["OperatorNode"]).get(id).blocked).toEqual(["LoadImage"]);
    expect(catalog().get(broken.id).blocked).toEqual(["invalid_graph"]);
  });

  it("reads a deleted one as the default and never runs it in another's place", () => {
    const { workflows, catalog } = fresh();
    const { id, uuid } = storeUserWorkflow(workflows);
    expect(catalog().requested(undefined, id)).toBe(id);
    workflows.remove(uuid);
    expect(catalog().requested(undefined, id)).toBe(TEST_WORKFLOWS.defaultWorkflow);
    expect(catalog().requested(id, TEST_WORKFLOWS.defaultWorkflow)).toBeUndefined();
    expect(catalog().has("user-x")).toBe(false);
  });
});

it("a configured default reaches new settings, vanished choices read as it, unknown ones are refused", async () => {
  const { app, instances } = testApp({ workflows: testWorkflows("h3-sample") });
  const shown = async () => {
    const response = await app.request("/api/settings", { headers: ownerHeaders() });
    const { settings } = (await response.json()) as { settings: { comfyuiWorkflow: string } };
    return settings.comfyuiWorkflow;
  };
  expect(await shown()).toBe("h3-sample");
  instances.instance(TEST_USER).stores.settings.update({ comfyuiWorkflow: "moss-removed" });
  expect(await shown()).toBe("h3-sample");
  const refused = await app.request(
    "/api/settings",
    requestJson("PATCH", { comfyuiWorkflow: "moss-removed" }),
  );
  expect(refused.status).toBe(422);
});
