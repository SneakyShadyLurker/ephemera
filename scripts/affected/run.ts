/**
 * Runs the checks a change calls for (ARCHITECTURE.md § Tests):
 *
 *   bun run test:affected [--base <ref>] [--dry-run] [--no-e2e] [--workers <value>]
 *
 * The change is everything that differs from the merge base with `<ref>`
 * (default `origin/main`): commits, staged and unstaged edits, new files.
 */
import { parseArgs } from "node:util";
import { $ } from "bun";
import { planFor } from "./plan.ts";

const { values: options } = parseArgs({
  options: {
    base: { type: "string", default: "origin/main" },
    "dry-run": { type: "boolean", default: false },
    "no-e2e": { type: "boolean", default: false },
    workers: { type: "string" },
  },
});

$.cwd(new URL("../..", import.meta.url).pathname);
const lines = async (text: Promise<string>) => (await text).split("\0").filter(Boolean);
const base = (await $`git merge-base HEAD ${options.base}`.text()).trim();
const changed = [
  // Without rename detection, so a moved file's old path counts too.
  ...(await lines($`git diff --name-only --no-renames -z ${base}`.text())),
  ...(await lines($`git ls-files --others --exclude-standard -z`.text())),
];
const { figure, specs } = planFor(changed);

console.log(`${changed.length} changed files against ${options.base}`);
console.log(`  unit  all${figure ? "" : " but figure"}`);
console.log(`  e2e   ${specs === "all" ? "all" : specs.join(" ") || "none"}`);
if (options["dry-run"]) process.exit(0);

async function run(command: string[], env: Record<string, string> = {}) {
  console.log(`\n▸ ${command.join(" ")}`);
  const child = Bun.spawn(["bun", "run", ...command], {
    cwd: new URL("../..", import.meta.url).pathname,
    stdio: ["inherit", "inherit", "inherit"],
    env: { ...process.env, ...env },
  });
  const code = await child.exited;
  if (code !== 0) process.exit(code);
}

await run(["typecheck"]);
await run(["lint"]);
await run(figure ? ["test"] : ["test", "--project", "!figure"]);
await run(["audit:persistence"]);
if (!options["no-e2e"] && specs.length > 0) {
  await run(["test:e2e", ...(options.workers ? [`--workers=${options.workers}`] : [])], {
    // Empty means every spec: a focus left in the shell must not narrow the run.
    EPHEMERA_E2E_SPECS: specs === "all" ? "" : specs.join(","),
  });
}
