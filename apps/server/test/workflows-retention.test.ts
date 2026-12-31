import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkflowGraph } from "@ephemera/core";
import { expect, it, onTestFinished } from "vitest";
import { dataDirContaining, filesContaining, holds } from "../../../e2e/support/scan.ts";
import { createLogger } from "../src/log.ts";
import { createInstanceRegistry } from "../src/persistence/index.ts";
import { fakeComfyui } from "./fake-comfyui.ts";
import fixture from "./fixtures/workflows/h3-sample.json" with { type: "json" };
import { requestJson, TEST_USER, testApp } from "./helpers.ts";
import { TEST_WORKFLOWS } from "./test-workflows.ts";

/** The fixture graph as an API export whose prompt place holds `text`, or takes it from a node. */
function exported(text: string, linked = false): WorkflowGraph {
  const graph: WorkflowGraph = structuredClone(fixture);
  if (linked) graph["20"] = { class_type: "PrimitiveStringMultiline", inputs: { value: text } };
  Object.assign(graph["4"]?.inputs ?? {}, { text: linked ? ["20", 0] : text });
  Object.assign(graph["6"]?.inputs ?? {}, { width: 1024, height: 1536, batch_size: 1 });
  Object.assign(graph["7"]?.inputs ?? {}, { seed: 1234567 });
  return graph;
}

it("a workflow file's prompt text reaches no database file, log line, temp path or saved answer", async () => {
  const root = await mkdtemp(join(tmpdir(), "ephemera-workflows-retention-"));
  const [dataDir, tmp] = [join(root, "data"), join(root, "tmp")];
  await mkdir(dataDir, { mode: 0o700 });
  await mkdir(tmp, { mode: 0o700 });
  // Whatever the app would write to the temp directory lands where it is scanned whole.
  const previousTmp = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  onTestFinished(async () => {
    if (previousTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmp;
    await rm(root, { recursive: true, force: true });
  });

  const key = randomBytes(32);
  const lines: string[] = [];
  const log = createLogger((line) => lines.push(line));
  const { defaultWorkflow } = TEST_WORKFLOWS;
  const instances = createInstanceRegistry({ dataDir, key, log, defaultWorkflow });
  const { app } = testApp({
    fetch: fakeComfyui().fetch,
    workflows: TEST_WORKFLOWS,
    instances,
    log,
  });
  const settings = { comfyuiBaseUrl: "http://comfy.test:8188" };
  instances.instance(TEST_USER).stores.settings.update(settings);
  const send = async (method: string, path: string, body: object, status: number) => {
    const response = await app.request(`/api/workflows${path}`, requestJson(method, body));
    expect(response.status).toBe(status);
    return response.text();
  };

  const sentinels = Array.from({ length: 4 }, () => `workflow-sentinel-${crypto.randomUUID()}`);
  const [inspected = "", created = "", replaced = "", linked = ""] = sentinels;
  // The tab gets the file back to finalize after each choice: the one place the text may go.
  const inspection = await send("POST", "/inspect", { source: exported(inspected) }, 200);
  expect(inspection).toContain(inspected);

  const id = crypto.randomUUID();
  const choices = { output: "9", latent: "6", prompt: ["4"] };
  const fields = { family: "h3", choices };
  const answers = [
    await send("POST", "", { ...fields, id, name: "A", graph: exported(created) }, 201),
    await send("PUT", `/${id}/graph`, { revision: 0, choices, graph: exported(replaced) }, 200),
    await send(
      "POST",
      "",
      { ...fields, id: crypto.randomUUID(), name: "B", graph: exported(linked, true) },
      201,
    ),
  ];
  // Every write is on disk once the registry closes.
  await instances.close();

  const data = await dataDirContaining(dataDir, sentinels, key);
  expect(data).toMatchObject({ unreadable: [], hits: [] });
  // The scan reads the decrypted database, which does hold the template.
  expect((await dataDirContaining(dataDir, "{{prompt}}", key)).hits).not.toEqual([]);
  expect(await filesContaining(tmp, sentinels)).toMatchObject({ unreadable: [], hits: [] });
  expect(lines.length).toBeGreaterThan(0);
  const kept = Buffer.from([...lines, ...answers].join("\n"));
  for (const sentinel of sentinels) expect(holds(kept, sentinel)).toBe(false);
});
