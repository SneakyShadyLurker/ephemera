/**
 * Starts the built app for e2e tests with its own TMPDIR and HOME and captures
 * its output, so the retention check can inspect everything the server wrote.
 */
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { E2E_DIR, RUN_STARTED, APP_SERVER as server } from "./env.ts";
import { spawnServer, stopServer } from "./own-server.ts";

rmSync(E2E_DIR, { recursive: true, force: true });
mkdirSync(server.tmp, { recursive: true });
mkdirSync(server.home, { recursive: true });
writeFileSync(RUN_STARTED, String(Date.now()));

const child = spawnServer(server);
// Each chunk reaches the log before the next, so a stop loses none of it.
child.stdout?.on("data", (chunk: Buffer) => {
  appendFileSync(server.log, chunk);
  process.stdout.write(chunk);
});
child.stderr?.on("data", (chunk: Buffer) => {
  appendFileSync(server.log, chunk);
  process.stderr.write(chunk);
});

// The server ends first, so its last lines reach the log before this wrapper leaves.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => void stopServer(child, signal).then(() => process.exit(0)));
}
child.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
