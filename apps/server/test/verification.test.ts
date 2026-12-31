import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blankCard } from "@ephemera/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usernameSchema } from "../src/identity.ts";
import { createLogger } from "../src/log.ts";
import {
  decryptSnapshot,
  EncryptedFileError,
  encryptSnapshot,
  userPaths,
  writeEncryptedFile,
} from "../src/persistence/encrypted-file.ts";
import { createInstanceRegistry } from "../src/persistence/instances.ts";
import { openUserDatabase } from "../src/persistence/user-database.ts";
import { verifyInstances } from "../src/persistence/verification.ts";
import { samplePortrait } from "./helpers.ts";

/* What the server checks, and upgrades, before it listens. */

const key = randomBytes(32);
const NAMES = ["alice", "bob"];

let dataDir: string;
let lines: string[];
const log = createLogger((line) => lines.push(line));
const verify = (options: Partial<Parameters<typeof verifyInstances>[0]> = {}) =>
  verifyInstances({ dataDir, key, log, ...options });
const fileOf = (username: string) => userPaths(dataDir, username).dbFile;

/** Two users, each with a character and its portrait on disk. */
beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "ephemera-verification-"));
  lines = [];
  const registry = createInstanceRegistry({ dataDir, key, log });
  for (const name of NAMES) {
    const { characters } = registry.instance(usernameSchema.parse(name)).stores;
    characters.create(blankCard(`Card of ${name}`), await samplePortrait());
  }
  await registry.close();
});
afterEach(() => rm(dataDir, { recursive: true, force: true }));

const bytes = async () => Promise.all(NAMES.map(async (name) => await readFile(fileOf(name))));

it("counts readable users and writes nothing, warning of a missing portrait and foreign files by event only", async () => {
  const before = await bytes();
  const write = vi.fn();
  expect(await verify({ write })).toBe(2);
  expect(lines).toEqual([]);

  const { portraitsDir, usersDir } = userPaths(dataDir, "bob");
  await rm(join(portraitsDir, (await readdir(portraitsDir))[0] ?? ""));
  await writeFile(join(usersDir, "README"), "not a user");
  expect(await verify({ write })).toBe(2);
  expect(lines.map((line) => JSON.parse(line))).toEqual([
    { time: expect.any(String), level: "warn", event: "startup.foreign_entry" },
    { time: expect.any(String), level: "warn", event: "startup.portrait_missing", count: 1 },
  ]);
  expect(write).not.toHaveBeenCalled();
  expect(await bytes()).toEqual(before);
});

it("stops the start under a wrong key or at an altered file, writing nothing", async () => {
  const write = vi.fn();
  await expect(verify({ write, key: randomBytes(32) })).rejects.toThrow(EncryptedFileError);
  const altered = await readFile(fileOf("bob"));
  altered[altered.length - 20] = (altered[altered.length - 20] ?? 0) ^ 0xff;
  await writeFile(fileOf("bob"), altered);
  await expect(verify({ write })).rejects.toThrow(EncryptedFileError);
  expect(write).not.toHaveBeenCalled();
});

it("writes an upgraded user once, encrypted, and after a failed write only those left", async () => {
  const marker = `canary-${randomUUID()}`;
  for (const username of NAMES) {
    const scope = { key, username };
    const { client, close } = openUserDatabase(
      decryptSnapshot(await readFile(fileOf(username)), scope),
    );
    client.query("UPDATE characters SET name = ?").run(marker);
    client.run("PRAGMA user_version = 0");
    await writeEncryptedFile(fileOf(username), encryptSnapshot(client.serialize(), scope));
    close();
  }
  const paths: string[] = [];
  const write = async (path: string, sealed: Uint8Array) => {
    paths.push(path);
    if (paths.length === 2) throw new Error("disk full");
    await writeEncryptedFile(path, sealed);
  };
  const [aliceBefore, bobBefore] = await bytes();
  await expect(verify({ write })).rejects.toThrow("disk full");
  const [alice, bob] = await bytes();
  // Whichever came second is still as it was.
  const kept = paths[1] === fileOf("alice") ? [alice, aliceBefore] : [bob, bobBefore];
  expect(kept[0]).toEqual(kept[1]);

  expect(await verify({ write })).toBe(2);
  expect(paths).toHaveLength(3);
  expect(paths[2]).toBe(paths[1]);
  for (const sealed of await bytes()) expect(sealed.includes(marker)).toBe(false);
  await verify({ write });
  expect(paths).toHaveLength(3);
});
