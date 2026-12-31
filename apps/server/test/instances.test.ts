import { Database } from "bun:sqlite";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { blankCard } from "@ephemera/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../src/log.ts";
import {
  decryptSnapshot,
  EncryptedFileError,
  portraitFileName,
  userPaths,
  writeEncryptedFile,
} from "../src/persistence/encrypted-file.ts";
import {
  createInstanceRegistry,
  type InstanceRegistryOptions,
} from "../src/persistence/instances.ts";
import { referencedFiles } from "../src/persistence/portraits.ts";
import { type InstanceRegistry, RegistryClosed } from "../src/persistence/store.ts";
import { openUserDatabase } from "../src/persistence/user-database.ts";
import { fakeUpstream } from "./fake-upstream.ts";
import {
  CLOCK,
  ownerHeaders,
  PICK_SEED,
  postJson,
  samplePortrait,
  TEST_USER,
  testApp,
} from "./helpers.ts";
import { until } from "./vitest-helpers.ts";

const key = randomBytes(32);
const IDLE = { idleMs: 1_000, sweepMs: 5 };

let dataDir: string;
let lines: string[];
let open: InstanceRegistry[];
beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "ephemera-instances-"));
  lines = [];
  open = [];
});
afterEach(async () => {
  for (const registry of open) await registry.close().catch(() => {});
  await rm(dataDir, { recursive: true, force: true });
  expect(lines.join("\n")).not.toContain(TEST_USER);
});

const paths = () => userPaths(dataDir, TEST_USER);

/** A registry over the test's data directory; its writes can be failed once or held back. */
function registry(options: Partial<InstanceRegistryOptions> = {}) {
  const disk = {
    calls: 0,
    /** Fails the next write to a path it names, once. */
    failOn: (_path: string) => false,
    held: Promise.resolve(),
  };
  const instances = createInstanceRegistry({
    dataDir,
    key,
    log: createLogger((line) => lines.push(line)),
    write: async (path, bytes) => {
      disk.calls += 1;
      await disk.held;
      if (disk.failOn(path)) {
        disk.failOn = () => false;
        throw new Error("disk full");
      }
      await writeEncryptedFile(path, bytes);
    },
    ...options,
  });
  open.push(instances);
  return { instances, disk, user: () => instances.instance(TEST_USER) };
}

/** What the user's database file holds, read as an outsider with the key would. */
async function onDisk() {
  const bytes = decryptSnapshot(await readFile(paths().dbFile), { key, username: TEST_USER });
  const raw = Database.deserialize(bytes, { strict: true });
  const characters = raw
    .query<{ name: string }, []>("SELECT name FROM characters ORDER BY name")
    .all();
  const portraits = [...referencedFiles(raw)].map(portraitFileName).sort();
  raw.close();
  return { characters: characters.map((row) => row.name), portraits };
}
const portraitFiles = async () => (await readdir(paths().portraitsDir)).sort();

describe("a user's instance", () => {
  it("is encrypted on disk, reopens after a restart, and clears what a crashed write left", async () => {
    const first = registry();
    first.user().stores.characters.create(blankCard("canary-Wren"));
    await first.instances.close();
    expect((await readFile(paths().dbFile)).includes("canary-Wren")).toBe(false);
    await writeFile(`${paths().dbFile}.${randomUUID()}.tmp`, "half a file");

    const names = registry().user().stores.characters.list();
    expect(names.map((row) => row.name)).toEqual(["canary-Wren"]);
    expect((await readdir(paths().dir)).sort()).toEqual(["ephemera.sqlite.enc", "portraits"]);
  });

  it("refuses a file it cannot open and never replaces it", async () => {
    const first = registry();
    first.user();
    await first.instances.close();
    const mine = await readFile(paths().dbFile);
    const broken = Buffer.from(mine);
    broken[100] = (broken[100] ?? 0) ^ 1;
    for (const [bytes, options] of [
      [mine, { key: randomBytes(32) }],
      [broken, {}],
    ] as const) {
      await writeFile(paths().dbFile, bytes);
      const { instances, user } = registry(options);
      expect(user).toThrow(EncryptedFileError);
      await instances.close();
      expect((await readFile(paths().dbFile)).equals(bytes)).toBe(true);
    }
  });

  it("keeps SQLite's temporary tables in memory, whether new or reopened", () => {
    const fresh = openUserDatabase(undefined);
    const reopened = openUserDatabase(fresh.client.serialize());
    for (const { client, close } of [fresh, reopened]) {
      expect(client.query("PRAGMA temp_store").get()).toEqual({ temp_store: 2 });
      close();
    }
  });

  it("starts with the starter character and the default model once, and keeps the user's choices", async () => {
    const starterCharacter = { card: blankCard("Starter"), portrait: await samplePortrait() };
    const options = { starterCharacter, defaultModel: "vendor/first" };
    const first = registry(options);
    const { characters, settings } = first.user().stores;
    expect(characters.list().map((row) => row.name)).toEqual(["Starter"]);
    expect(settings.get().model).toBe("vendor/first");
    characters.remove(characters.list()[0]?.id ?? "");
    await first.instances.close();

    const { stores } = registry({ ...options, defaultModel: "vendor/second" }).user();
    expect(stores.characters.list()).toEqual([]);
    expect(stores.settings.get().model).toBe("vendor/first");
  });

  it("writes only changes, one follow-up for those made during a write", async () => {
    const { user, disk } = registry();
    const { stores, flushIfDirty } = user();
    await flushIfDirty();
    await flushIfDirty();
    expect(disk.calls).toBe(1);

    const gate = Promise.withResolvers<void>();
    disk.held = gate.promise;
    stores.characters.create(blankCard("A"));
    const flushes = [flushIfDirty()];
    await until(() => disk.calls === 2);
    for (const name of ["B", "C"]) {
      stores.characters.create(blankCard(name));
      flushes.push(flushIfDirty());
    }
    gate.resolve();
    await Promise.all(flushes);
    expect(disk.calls).toBe(3);
    expect((await onDisk()).characters).toEqual(["A", "B", "C"]);
  });

  it("leaves the file as it was when a write fails, and writes the change next time", async () => {
    const { user, disk } = registry();
    const { stores, flushIfDirty } = user();
    await flushIfDirty();
    stores.characters.create(blankCard("Kept"));
    disk.failOn = () => true;
    const [failed, queued] = [flushIfDirty(), flushIfDirty()];
    await expect(failed).rejects.toThrow("disk full");
    await queued;
    expect((await onDisk()).characters).toEqual(["Kept"]);
  });

  it("is dropped when idle, written first, but never while a request uses it", async () => {
    let now = 0;
    const { instances, user } = registry({ ...IDLE, now: () => now });
    const instance = user();
    instance.enter();
    instance.stores.characters.create(blankCard("Last"));
    now += 2_000;
    await Bun.sleep(30);
    expect(user()).toBe(instance);
    instance.leave();
    now += 2_000;
    await until(() => instances.size === 0);
    expect((await onDisk()).characters).toEqual(["Last"]);
  });

  it("is kept while idle as long as its changes cannot be written", async () => {
    let now = 0;
    const { instances, disk, user } = registry({ ...IDLE, now: () => now });
    user().stores.characters.create(blankCard("Unsaved"));
    disk.failOn = () => true;
    now += 2_000;
    await until(() => lines.some((line) => line.includes("instance.flush")));
    expect(instances.size).toBe(1);
    await until(() => instances.size === 0);
    expect((await onDisk()).characters).toEqual(["Unsaved"]);
  });

  it("is written when the registry closes, which then opens no other", async () => {
    const { instances, user } = registry();
    user().stores.characters.create(blankCard("Unflushed"));
    const closing = instances.close();
    expect(user).toThrow(RegistryClosed);
    await closing;
    expect((await onDisk()).characters).toEqual(["Unflushed"]);
  });
});

describe("portrait files and the database that names them", () => {
  it("writes the files first, also for a portrait added during the write", async () => {
    const portrait = await samplePortrait();
    const named: number[] = [];
    const { user } = registry({
      write: async (path, bytes) => {
        await writeEncryptedFile(path, bytes);
        if (dirname(path) === paths().portraitsDir) {
          if (named.length === 0 && user().stores.characters.list().length === 1)
            user().stores.characters.create(blankCard("B"), portrait);
          return;
        }
        const { portraits } = await onDisk();
        expect(await portraitFiles()).toEqual(expect.arrayContaining(portraits));
        named.push(portraits.length);
      },
    });
    user().stores.characters.create(blankCard("A"), portrait);
    await user().flushIfDirty();
    // Each portrait has its PNG and its medium size.
    expect(named).toEqual([4]);
  });

  it("keeps a replaced portrait's files until a database without them is written", async () => {
    const { user, disk } = registry();
    const { stores, flushIfDirty } = user();
    const id = stores.characters.create(blankCard("Wren"), await samplePortrait());
    await flushIfDirty();
    const old = await portraitFiles();

    stores.characters.setPortrait(id, await samplePortrait());
    disk.failOn = (path) => path === paths().dbFile;
    await expect(flushIfDirty()).rejects.toThrow("disk full");
    expect((await onDisk()).portraits).toEqual(old);
    expect(await portraitFiles()).toEqual(expect.arrayContaining(old));

    await flushIfDirty();
    const kept = await portraitFiles();
    expect(kept).toEqual((await onDisk()).portraits);
    expect(kept.filter((name) => old.includes(name))).toEqual([]);
  });

  it("removes a file no row names on opening, and serves the thumb of a row whose file is gone", async () => {
    const first = registry();
    const portrait = await samplePortrait();
    const id = first.user().stores.characters.create(blankCard("Wren"), portrait);
    await first.instances.close();
    const files = await portraitFiles();
    await writeFile(join(paths().portraitsDir, portraitFileName(randomUUID())), "stray");
    for (const name of files) await rm(join(paths().portraitsDir, name));

    const { characters } = registry().user().stores;
    expect(await portraitFiles()).toEqual([]);
    expect(await characters.portrait(id, "full")).toBeUndefined();
    const served = await characters.portrait(id, "medium");
    expect(portrait.thumb).toEqual(new Uint8Array(served?.bytes ?? []));
  });
});

/*
 * `withUser` (user.ts): every write a request caused is on disk before its
 * response ends, and the instance is let go when it does.
 */
describe("a request's writes", () => {
  const create = (name: string) => postJson({ id: randomUUID(), fields: blankCard(name) });
  const chat = (streamId?: string) =>
    postJson({
      model: "fake-model",
      clock: CLOCK,
      pickSeed: PICK_SEED,
      messages: [{ role: "user", content: "hello there" }],
      ...(streamId !== undefined && { streamId }),
    });

  /** An app over a registry whose idle clock the test moves, answering chats from `chunks`. */
  function setup(upstream: Parameters<typeof fakeUpstream>[0] = {}) {
    const clock = { now: 0 };
    const disk = registry({ ...IDLE, now: () => clock.now });
    const { app, lines: logged } = testApp({
      instances: disk.instances,
      fetch: fakeUpstream({ chunks: ["Aye."], ...upstream }).fetch,
    });
    /** The instance is evicted once idle: no request holds it any more. */
    const released = async () => {
      await disk.user().flushIfDirty();
      await Bun.sleep(1);
      clock.now += 2_000;
      await until(() => disk.instances.size === 0);
    };
    return { ...disk, app, logged, released };
  }

  /** A chat read up to its first chunk, with a write made since that nothing flushed yet. */
  async function openChat(app: ReturnType<typeof setup>, streamId?: string) {
    const response = await app.app.request("/api/chat", chat(streamId));
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("no stream");
    await reader.read();
    app.user().stores.characters.create(blankCard("Late"));
    expect(existsSync(paths().dbFile)).toBe(false);
    return reader;
  }

  it("create no folder when the boundary refuses it", async () => {
    const { app } = setup();
    const headers = ownerHeaders({ "X-Ephemera-User": "someone-else" });
    expect((await app.request("/api/settings", { headers })).status).toBe(412);
    expect(existsSync(paths().usersDir)).toBe(false);
  });

  it("are on disk before the answer, which is a 500 when they cannot be, until the next request writes them", async () => {
    const { app, disk, logged } = setup();
    expect((await app.request("/api/characters", create("First"))).status).toBe(201);
    expect((await onDisk()).characters).toEqual(["First"]);

    disk.failOn = () => true;
    const refused = await app.request("/api/characters", create("Second"));
    expect(refused.status).toBe(500);
    expect(await refused.json()).toEqual({ error: "internal" });
    expect(logged.join("\n")).toContain('"event":"instance.flush","errorClass":"Error"');
    await app.request("/api/characters", { headers: ownerHeaders() });
    expect((await onDisk()).characters).toEqual(["First", "Second"]);
  });

  it("are flushed at a stream's end, which errors when they cannot be", async () => {
    const { app, disk, user, released } = setup();
    expect(await (await app.request("/api/chat", chat())).text()).toContain("Aye.");
    expect(disk.calls).toBe(1);

    user().stores.characters.create(blankCard("Late"));
    disk.failOn = () => true;
    const response = await app.request("/api/chat", chat());
    await expect(response.text()).rejects.toThrow();
    await released();
    expect((await onDisk()).characters).toEqual(["Late"]);
  });

  it("are flushed when the client leaves mid-stream", async () => {
    const running = setup({ hang: true });
    const reader = await openChat(running);
    await reader.cancel();
    await until(() => existsSync(paths().dbFile));
    expect((await onDisk()).characters).toEqual(["Late"]);
    await running.released();
  });

  it("are flushed when a held chat is let go though its connection stalled", async () => {
    const running = setup({ chunks: ["Aye. ", "More. ", "Yet more. ", "And more."], hang: true });
    const streamId = randomUUID();
    const reader = await openChat(running, streamId);
    // More chunks wait in the queues, and nothing asks for them.
    await Bun.sleep(20);
    const ended = expect(reader.closed).rejects.toBeUndefined();
    const release = await running.app.request("/api/chat/release", postJson({ streamId }));
    expect(release.status).toBe(204);
    await ended;
    await running.released();
  });
});
