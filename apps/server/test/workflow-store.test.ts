import { Database } from "bun:sqlite";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { userWorkflowId, WORKFLOW_LIMITS } from "@ephemera/core";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, it, onTestFinished } from "vitest";
import {
  createMemoryPortraitFiles,
  createStores,
  openUserDatabase,
} from "../src/persistence/index.ts";

const DEFAULT = "h3-sample";
const graph = (nodes = 1) =>
  Object.fromEntries(
    Array.from({ length: nodes }, (_, index) => [
      String(index + 1),
      { class_type: "SaveImage", inputs: { filename_prefix: "ephemera" } },
    ]),
  );
const fields = (name: string) => ({ name, family: "general" as const, graph: graph() });

function storesOver(image?: Uint8Array) {
  const { db, close } = openUserDatabase(image);
  onTestFinished(close);
  return createStores(db, createMemoryPortraitFiles(), { defaultWorkflow: DEFAULT });
}

it("creates once under the client's id, one name per user, up to the limit", () => {
  const { workflows } = storesOver();
  const id = crypto.randomUUID();
  expect(workflows.create(fields("  Portrait  "), id)).toBe("created");
  expect(workflows.create(fields("PORTRAIT"), crypto.randomUUID())).toBe("name_taken");
  for (let index = 1; index < WORKFLOW_LIMITS.workflows; index++) {
    workflows.create(fields(`Workflow ${index}`), crypto.randomUUID());
  }
  expect(workflows.create(fields("One more"), crypto.randomUUID())).toBe("full");
  // A retry of a create that was stored answers as the first did.
  expect(workflows.create(fields("Portrait"), id)).toBe("created");
  expect(workflows.list()).toHaveLength(WORKFLOW_LIMITS.workflows);
  expect(workflows.list()[0]).toMatchObject({ id, name: "Portrait", nodes: 1, revision: 0 });
});

it("edits and replaces at the current revision, answering a retry as the first and refusing others", () => {
  const { workflows } = storesOver();
  const id = crypto.randomUUID();
  workflows.create(fields("Portrait"), id);
  workflows.create(fields("Scene"), crypto.randomUUID());
  expect(workflows.update(id, { name: "scene" }, 0)).toBe("name_taken");
  for (const _ of ["first", "retry"]) {
    expect(workflows.update(id, { name: "PORTRAIT" }, 0)).toMatchObject({
      status: "updated",
      value: { name: "PORTRAIT", revision: 1 },
    });
  }
  expect(workflows.update(id, { name: "Other" }, 0)).toEqual({ status: "conflict", revision: 1 });

  for (const _ of ["first", "retry"]) {
    expect(workflows.replaceGraph(id, graph(4), 1)).toMatchObject({
      status: "updated",
      value: { name: "PORTRAIT", revision: 2 },
    });
  }
  expect(workflows.replaceGraph(id, graph(2), 1)).toEqual({ status: "conflict", revision: 2 });
  expect(workflows.list()[0]).toMatchObject({ nodes: 4, revision: 2 });
});

it("returns the settings to the default only when the workflow they name goes", () => {
  const { workflows, settings } = storesOver();
  const [kept, other] = [crypto.randomUUID(), crypto.randomUUID()];
  workflows.create(fields("Portrait"), kept);
  workflows.create(fields("Scene"), other);
  settings.update({ comfyuiWorkflow: userWorkflowId(kept) });
  expect(workflows.remove(other)).toBe(true);
  expect(settings.get().comfyuiWorkflow).toBe(userWorkflowId(kept));
  expect(workflows.remove(kept)).toBe(true);
  expect(settings.get().comfyuiWorkflow).toBe(DEFAULT);
  expect(workflows.remove(kept)).toBe(false);
});

it("migration 0030 keeps imported graphs whose prompt family retired, as General", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ephemera-workflows-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const source = join(import.meta.dirname, "../drizzle");
  await mkdir(join(dir, "meta"));
  for (const file of await readdir(source)) {
    if (file.endsWith(".sql")) await copyFile(join(source, file), join(dir, file));
  }
  const journal = JSON.parse(await readFile(join(source, "meta/_journal.json"), "utf8"));
  const before = journal.entries.findIndex(({ tag }: { tag: string }) => tag.startsWith("0030_"));
  journal.entries = journal.entries.slice(0, before);
  await writeFile(join(dir, "meta/_journal.json"), JSON.stringify(journal));
  const old = new Database(":memory:", { strict: true });
  onTestFinished(() => old.close());
  migrate(drizzle({ client: old }), { migrationsFolder: dir });

  const [retired, kept] = [crypto.randomUUID(), crypto.randomUUID()];
  old.run(
    "INSERT INTO settings (id, theme, comfyui_workflow, updated_at) VALUES (1, 'dark', 'krea2-gonzalomo', 1)",
  );
  const insert = old.query(
    "INSERT INTO workflows (id, name, family, graph, nodes, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, 1)",
  );
  insert.run(retired, "Harbour", "krea2", JSON.stringify(graph()));
  insert.run(kept, "Pier", "moss", JSON.stringify(graph()));

  const { workflows, settings } = storesOver(old.serialize());
  expect(settings.get().comfyuiWorkflow).toBe(DEFAULT);
  expect(workflows.get(retired)).toMatchObject({ ...fields("Harbour"), family: "general" });
  expect(workflows.get(kept)).toMatchObject({ ...fields("Pier"), family: "moss" });
});
