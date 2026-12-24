import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { expect, test } from "vitest";
import { z } from "zod";
import { DEFAULT_HOST, DEFAULT_PORT, SERVER_ENV_KEYS } from "../../apps/server/src/config.ts";
import { SERVER_FLAGS } from "../../apps/server/src/runtime.ts";

const root = join(import.meta.dirname, "../..");
const dockerfile = readFileSync(join(import.meta.dirname, "Dockerfile"), "utf8");
const arg = (name: string) => new RegExp(`^ARG ${name}=(.+)$`, "m").exec(dockerfile)?.[1];

test("the image's Bun is the version the repository's types describe", () => {
  const manifest = z
    .object({ devDependencies: z.object({ "@types/bun": z.string() }) })
    .parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8")));
  expect(arg("BUN_VERSION")).toBe(manifest.devDependencies["@types/bun"]);
});

test("every stage starts from the one pinned base image or an earlier stage", () => {
  expect(arg("BUN_DIGEST")).toMatch(/^sha256:[0-9a-f]{64}$/);
  const pinned = /^oven\/bun:\$\{BUN_VERSION\}-\$\{BUN_VARIANT\}@\$\{BUN_DIGEST\}$/;
  const stages: string[] = [];
  for (const line of dockerfile.split("\n").filter((text) => text.startsWith("FROM "))) {
    const [, image = "", , name = ""] = line.split(/\s+/);
    if (!stages.includes(image)) expect(image).toMatch(pinned);
    stages.push(name);
  }
  expect(stages).toContain("runtime");
});

test("the image starts the server with the flags every other start uses", () => {
  const entry = /^ENTRYPOINT (.+)$/m.exec(dockerfile)?.[1] ?? "";
  expect(JSON.parse(entry)).toEqual(["bun", ...SERVER_FLAGS, "apps/server/src/index.ts"]);
});

test("Dockerfile EXPOSE and compose override target the server's DEFAULT_PORT on DEFAULT_HOST", () => {
  expect(dockerfile).toContain(`EXPOSE ${DEFAULT_PORT}`);
  const override = readFileSync(
    join(import.meta.dirname, "docker-compose.override.example.yml"),
    "utf8",
  );
  expect(override).toMatch(new RegExp(`"${DEFAULT_HOST}:\\d+:${DEFAULT_PORT}"`));
});

test("contract.ts stays self-contained for --filter @ephemera/infra deploys and matches DEFAULT_HOST", () => {
  const contract = readFileSync(join(import.meta.dirname, "contract.ts"), "utf8");
  const imports = [...contract.matchAll(/^\s*import\s+.*?from\s+["']([^"']+)["']/gm)].map(
    (match) => match[1] ?? "",
  );
  for (const specifier of imports) {
    expect(
      specifier === "zod" || specifier.startsWith("node:") || specifier.startsWith("./"),
      `contract.ts must not import outside @ephemera/infra: ${specifier}`,
    ).toBe(true);
  }
  expect(contract).toContain(`const LOOPBACK = "${DEFAULT_HOST}";`);
});

test("root and Docker .env.example files stay aligned with server config keys", () => {
  const known = new Set<string>([
    ...SERVER_ENV_KEYS,
    "EPHEMERA_LOCAL_USER",
    "EPHEMERA_LOCAL_PORT",
    "EPHEMERA_DEV_USER",
  ]);
  for (const relative of [".env.example", "infra/docker/.env.example"]) {
    const text = readFileSync(join(root, relative), "utf8");
    const keys = Object.keys(parseEnv(text));
    for (const key of keys) expect(known.has(key), `${relative} has unknown key ${key}`).toBe(true);
    // Optional keys mentioned only in comments stay verified as documented.
    for (const key of SERVER_ENV_KEYS) {
      if (key === "EPHEMERA_BUILD_REVISION") continue;
      expect(text, `${relative} omits ${key}`).toContain(key);
    }
  }
});
