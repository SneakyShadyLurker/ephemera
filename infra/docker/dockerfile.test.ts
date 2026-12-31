import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { expect, test } from "vitest";
import { DEFAULT_HOST, DEFAULT_PORT, SERVER_ENV_KEYS } from "../../apps/server/src/config.ts";
import { SERVER_FLAGS } from "../../apps/server/src/runtime.ts";
import manifest from "../../package.json" with { type: "json" };

/** Values the deployment files repeat because Docker cannot import them. */
const read = (path: string) => readFileSync(join(import.meta.dirname, "../..", path), "utf8");
const dockerfile = read("infra/docker/Dockerfile");

test("the image runs the Bun the repository's types describe, with the server's flags and port", () => {
  expect(dockerfile).toContain(`ARG BUN_VERSION=${manifest.devDependencies["@types/bun"]}\n`);
  const entry = /^ENTRYPOINT (.+)$/m.exec(dockerfile)?.[1] ?? "";
  expect(JSON.parse(entry)).toEqual(["bun", ...SERVER_FLAGS, "apps/server/src/index.ts"]);
  expect(dockerfile).toContain(`EXPOSE ${DEFAULT_PORT}`);
  expect(read("infra/docker/docker-compose.override.example.yml")).toMatch(
    new RegExp(`"${DEFAULT_HOST}:\\d+:${DEFAULT_PORT}"`),
  );
});

test.each([".env.example", "infra/docker/.env.example"])(
  "%s names every server setting",
  (path) => {
    const text = read(path);
    const missing = SERVER_ENV_KEYS.filter(
      (key) => key !== "EPHEMERA_BUILD_REVISION" && !text.includes(key),
    );
    expect(missing).toEqual([]);
    const local = ["EPHEMERA_LOCAL_USER", "EPHEMERA_LOCAL_PORT", "EPHEMERA_DEV_USER"];
    const known = new Set<string>([...SERVER_ENV_KEYS, ...local]);
    expect(Object.keys(parseEnv(text)).filter((key) => !known.has(key))).toEqual([]);
  },
);
