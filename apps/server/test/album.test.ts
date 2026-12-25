import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALBUM_LIMITS,
  type ArtStreamEvent,
  albumSchema,
  blankCard,
  decodeArtFrames,
  type MemoryAnswer,
  type MemoryOutput,
  type Picture,
  type PictureSubject,
  pictureSchema,
  rememberResponseSchema,
} from "@ephemera/core";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { usernameSchema } from "../src/identity.ts";
import { toKeptPicture } from "../src/images.ts";
import { createLogger } from "../src/log.ts";
import {
  createInstanceRegistry,
  decryptSnapshot,
  ENCRYPTED_FILE,
  type InstanceRegistryOptions,
  type KeptPicture,
  PORTRAITS_DIR,
  parsePortraitFileName,
  portraitContext,
  writeEncryptedFile,
} from "../src/persistence/index.ts";
import { type FakeComfyuiOptions, fakeComfyui, fakePng } from "./fake-comfyui.ts";
import { fakeUpstream } from "./fake-upstream.ts";
import { ownerHeaders, postJson, requestJson, TEST_USER, testApp } from "./helpers.ts";
import { commentPng, plainPng, pngWithNoise } from "./image-fixtures.ts";
import { TEST_WORKFLOWS } from "./test-workflows.ts";
import { until } from "./vitest-helpers.ts";

const SCENE: PictureSubject = { kind: "scene", person: null };
const user = (name: string) => usernameSchema.parse(name);
const same = (a: Uint8Array | undefined, b: Uint8Array) =>
  a !== undefined && Buffer.from(a).equals(Buffer.from(b));

/** A picture the store accepts: two distinct WebP headers with random bytes behind them. */
const webp = (size = 48) =>
  new Uint8Array(Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP", "latin1"), randomBytes(size)]));
const kept = (): KeptPicture => ({ full: webp(), preview: webp(16), width: 1024, height: 1536 });

const memory: MemoryOutput = {
  title: "The harbour at dusk",
  summary: "Maren showed the lighthouse.",
  cues: ["lighthouse"],
  notebook: { situation: "", relationships: [], facts: [], threads: [], cast: [] },
  opening: "",
};

describe("toKeptPicture", () => {
  it("keeps the painted pixels at their size, in a fraction of the PNG, and nothing else of the file", async () => {
    // Detail at every scale, as a picture has: noise blurred over a gradient, not a flat fill.
    const painted = await sharp(pngWithNoise(1024, 1536, 1536))
      .blur(3)
      .png()
      .toBuffer();
    const prompt = "canary-image-prompt-51be";
    const { full, preview, width, height } = await toKeptPicture(commentPng(painted, prompt));
    expect([width, height]).toEqual([1024, 1536]);
    const [stored, small] = await Promise.all([sharp(full).metadata(), sharp(preview).metadata()]);
    expect(stored).toMatchObject({ format: "webp", width: 1024, height: 1536 });
    expect(small).toMatchObject({ format: "webp", width: 512, height: 768 });
    expect(Buffer.from(full).includes(prompt)).toBe(false);
    for (const field of ["exif", "xmp", "icc", "comments"] as const) {
      expect(stored[field]).toBeUndefined();
    }
    expect(full.byteLength).toBeLessThan(painted.byteLength / 3);

    const pixels = (image: Uint8Array) => sharp(image).removeAlpha().raw().toBuffer();
    const [before, after] = await Promise.all([pixels(painted), pixels(full)]);
    expect(after.length).toBe(before.length);
    let squares = 0;
    for (let i = 0; i < before.length; i++) {
      squares += ((before[i] as number) - (after[i] as number)) ** 2;
    }
    // 40 dB: differences no eye finds side by side.
    expect(10 * Math.log10((255 * 255) / (squares / before.length))).toBeGreaterThan(40);
  });

  it("never enlarges a small picture and refuses what is no image", async () => {
    const { width, height, preview } = await toKeptPicture(fakePng(200, 300));
    expect([width, height]).toEqual([200, 300]);
    expect(await sharp(preview).metadata()).toMatchObject({ width: 200, height: 300 });
    await expect(toKeptPicture(new TextEncoder().encode("<svg/>"))).rejects.toThrow();
  });
});

describe("album store", () => {
  let root: string;
  let lines: string[];
  const key = randomBytes(32);

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "ephemera-album-"));
  });
  beforeEach(() => {
    lines = [];
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const dataDirectory = async () => {
    const dataDir = join(root, randomUUID());
    await mkdir(dataDir, { mode: 0o700 });
    return dataDir;
  };
  const open = (dataDir: string, options: Partial<InstanceRegistryOptions> = {}) => {
    const registry = createInstanceRegistry({
      dataDir,
      key,
      log: createLogger((line) => lines.push(line)),
      ...options,
    });
    onTestFinished(() => registry.close());
    return registry;
  };
  const folder = (dataDir: string, name = "alice") => join(dataDir, "users", name);
  const files = (dataDir: string) => readdir(join(folder(dataDir), PORTRAITS_DIR));

  it("keeps a picture encrypted beside the portraits and serves both sizes after a restart", async () => {
    const dataDir = await dataDirectory();
    const first = open(dataDir);
    const alice = first.instance(user("alice"));
    const maren = alice.stores.characters.create(blankCard("Maren"));
    const picture = kept();
    const id = alice.stores.album.add(maren, { kind: "portrait", person: "Nell" }, picture);
    if (id === undefined) throw new Error("not kept");
    await first.close();

    const names = await files(dataDir);
    expect(names).toHaveLength(2);
    for (const name of names) {
      const bytes = await readFile(join(folder(dataDir), PORTRAITS_DIR, name));
      expect(bytes.includes(Buffer.from(picture.full.subarray(12)))).toBe(false);
      const context = portraitContext(parsePortraitFileName(name) ?? "");
      const plain = decryptSnapshot(bytes, { key, username: "alice", context });
      expect(same(plain, picture.full) || same(plain, picture.preview)).toBe(true);
    }

    const { album } = open(dataDir).instance(user("alice")).stores;
    expect(album.get(maren)).toEqual({
      enabled: true,
      pictures: [
        {
          id,
          kind: "portrait",
          person: "Nell",
          caption: "",
          memoryId: null,
          width: 1024,
          height: 1536,
          bytes: picture.full.byteLength + picture.preview.byteLength,
          revision: 0,
          createdAt: expect.any(Number),
        },
      ],
    });
    expect(same(await album.image(id, "full"), picture.full)).toBe(true);
    expect(same(await album.image(id, "preview"), picture.preview)).toBe(true);
  });

  it("deletes a picture's files with it, all with the album and all with the character, and no portrait", async () => {
    const dataDir = await dataDirectory();
    const alice = open(dataDir).instance(user("alice"));
    const { characters, album } = alice.stores;
    const [maren, ilse] = [blankCard("Maren"), blankCard("Ilse")].map((card) =>
      characters.create(card),
    ) as [string, string];
    const ids = [maren, maren, maren, ilse].map((owner) => album.add(owner, SCENE, kept()) ?? "");
    await alice.flushIfDirty();
    expect(await files(dataDir)).toHaveLength(8);

    expect(album.remove(ids[0] ?? "")).toBe(true);
    expect(album.remove(ids[0] ?? "")).toBe(false);
    await alice.flushIfDirty();
    expect(await files(dataDir)).toHaveLength(6);

    album.setEnabled(maren, { enabled: false });
    // The switch outlives the pictures.
    expect(album.clear(maren)).toEqual({ enabled: false, pictures: [] });
    await alice.flushIfDirty();
    expect(await files(dataDir)).toHaveLength(2);

    expect(characters.remove(ilse)).toBe(true);
    expect(album.get(ilse)).toBeUndefined();
    await alice.flushIfDirty();
    expect(await files(dataDir)).toEqual([]);
  });

  it("lists newest first, and pictures of one moment in the order they came", async () => {
    const { characters, album } = open(await dataDirectory()).instance(user("alice")).stores;
    const maren = characters.create(blankCard("Maren"));
    const ids = Array.from({ length: 5 }, () => album.add(maren, SCENE, kept()));
    expect(album.get(maren)?.pictures.map(({ id }) => id)).toEqual(ids.toReversed());
  });

  it("files pictures only under a memory of their own character, and frees them when it is forgotten", async () => {
    const {
      characters,
      album,
      memory: book,
    } = open(await dataDirectory()).instance(user("alice")).stores;
    const [maren, ilse] = ["Maren", "Ilse"].map((name) => characters.create(blankCard(name))) as [
      string,
      string,
    ];
    const remember = (owner: string) => {
      const written = book.remember(owner, { output: memory, turns: 4, notebookRevision: 0 });
      if (typeof written === "string") throw new Error(written);
      return written.episode.id;
    };
    const [hers, other] = [remember(maren), remember(ilse)];
    const id = album.add(maren, SCENE, kept()) ?? "";
    const foreign = album.add(ilse, SCENE, kept()) ?? "";
    const memoryOf = (owner: string) => album.get(owner)?.pictures[0]?.memoryId;

    expect(album.fileUnder(other, [id])).toBe(false);
    expect(memoryOf(maren)).toBeNull();
    expect(album.fileUnder(hers, [id, foreign, randomUUID()])).toBe(true);
    expect(memoryOf(maren)).toBe(hers);
    expect(memoryOf(ilse)).toBeNull();
    expect(album.fileUnder(randomUUID(), [id])).toBe(false);

    book.remove(hers);
    expect(album.get(maren)?.pictures).toEqual([
      expect.objectContaining({ id, memoryId: null, revision: 0 }),
    ]);
  });

  it("starts a duplicate without pictures and refuses a stale caption", async () => {
    const { characters, album } = open(await dataDirectory()).instance(user("alice")).stores;
    const maren = characters.create(blankCard("Maren"));
    const id = album.add(maren, SCENE, kept()) ?? "";
    expect(album.get(characters.duplicate(maren) ?? "")).toEqual({ enabled: true, pictures: [] });

    expect(album.update(id, { caption: "Our pier" }, 0)).toMatchObject({
      status: "updated",
      value: { caption: "Our pier", revision: 1 },
    });
    // The same save again, its answer lost, is no conflict; another one is.
    expect(album.update(id, { caption: "Our pier" }, 0)).toMatchObject({ status: "updated" });
    expect(album.update(id, { caption: "The pier" }, 0)).toEqual({
      status: "conflict",
      revision: 1,
    });
    expect(album.update(randomUUID(), { caption: "" }, 0)).toEqual({ status: "missing" });
  });

  it("never names a file in a database file before that file is written", async () => {
    const dataDir = await dataDirectory();
    const order: string[] = [];
    const write = async (path: string, bytes: Uint8Array) => {
      order.push(path.endsWith(ENCRYPTED_FILE) ? "database" : "image");
      await writeEncryptedFile(path, bytes);
    };
    const alice = open(dataDir, { write }).instance(user("alice"));
    const maren = alice.stores.characters.create(blankCard("Maren"));
    alice.stores.album.add(maren, SCENE, kept());
    await alice.flushIfDirty();
    expect(order).toEqual(["image", "image", "database"]);
  });
});

const COMFY = "https://comfy.test:8188";
const LINE = "canary-scene-line-90ab";
const IMAGE_PROMPT = "canary-scene-prompt-c21f a POV snapshot of a keeper by a lamp";
/** Opaque, as a model paints: the shared fake's translucent PNG takes WebP a second to encode. */
const PAINTED = await plainPng(1024, 1536);

/** The app with a character to picture, over fakes for the provider and ComfyUI. */
function setup(options: {
  comfy?: FakeComfyuiOptions;
  chunks?: string[];
  registry?: Partial<InstanceRegistryOptions>;
}) {
  const upstream = fakeUpstream({ chunks: options.chunks ?? [IMAGE_PROMPT] });
  const comfy = fakeComfyui({ images: [PAINTED], ...options.comfy });
  const fetch = (input: string | URL | Request, init?: RequestInit) =>
    new URL(input instanceof Request ? input.url : String(input)).origin === COMFY
      ? comfy.fetch(input, init)
      : upstream.fetch(input, init);
  const { app, lines, instances } = testApp({
    fetch,
    comfyuiSocket: comfy.socket,
    workflows: TEST_WORKFLOWS,
    ...(options.registry === undefined
      ? {}
      : {
          instances: createInstanceRegistry({
            dataDir: ":memory:",
            key: Buffer.alloc(32),
            log: createLogger((line) => lines.push(line)),
            defaultWorkflow: TEST_WORKFLOWS.defaultWorkflow,
            ...options.registry,
          }),
        }),
  });
  const instance = instances.instance(TEST_USER);
  const { stores } = instance;
  stores.settings.update({ comfyuiBaseUrl: COMFY });
  const characterId = stores.characters.create(blankCard("Ava"));
  const picture = (extra: Record<string, unknown> = {}, init: RequestInit = {}) =>
    app.request(
      "/api/scene",
      postJson(
        {
          model: "fake-model",
          characterId,
          kind: "subject",
          source: LINE,
          workflow: "h3-sample",
          ...extra,
        },
        init,
      ),
    );
  return { app, lines, instances, instance, stores, comfy, characterId, picture };
}

async function eventsOf(response: Response): Promise<ArtStreamEvent[]> {
  async function* chunks() {
    yield new Uint8Array(await response.arrayBuffer());
  }
  return Array.fromAsync(decodeArtFrames(chunks()));
}
const doneOf = (events: ArtStreamEvent[]) => {
  const last = events.at(-1);
  if (last?.type !== "done") throw new Error("the run did not finish");
  return last;
};

describe("a finished scene", () => {
  it.each([
    ["the moment", {}, SCENE],
    ["a passage", { focus: "passage" }, SCENE],
    ["a selfie", { photo: "selfie" }, { kind: "selfie", person: null }],
    ["a photo", { photo: "photo" }, { kind: "photo", person: null }],
    [
      "someone of the cast",
      { focus: "person", person: "Nell" },
      { kind: "portrait", person: "Nell" },
    ],
  ])("is kept as %s, named by `done`, with nothing it was made from", async (_, extra, subject) => {
    const { stores, instance, characterId, picture } = setup({});
    const { kept: id } = doneOf(await eventsOf(await picture(extra)));
    const [stored, ...others] = stores.album.get(characterId)?.pictures ?? [];
    expect(others).toEqual([]);
    expect(stored).toMatchObject({ id, ...subject, width: 1024, height: 1536, caption: "" });
    expect(instance.username).toBe(TEST_USER);
    const image = await stores.album.image(stored?.id ?? "", "full");
    expect(await sharp(image).metadata()).toMatchObject({ format: "webp", width: 1024 });
    for (const canary of [LINE, IMAGE_PROMPT]) {
      expect(JSON.stringify(stores.album.get(characterId))).not.toContain(canary);
      expect(Buffer.from(image ?? []).includes(canary)).toBe(false);
    }
  });

  it("stays in the tab alone while the album is off, or when the picture failed", async () => {
    const off = setup({});
    off.stores.album.setEnabled(off.characterId, { enabled: false });
    const events = await eventsOf(await off.picture());
    expect(events.some((event) => event.type === "image")).toBe(true);
    expect(doneOf(events)).toEqual({ type: "done" });
    expect(off.stores.album.get(off.characterId)?.pictures).toEqual([]);

    const failed = setup({ comfy: { executionError: true } });
    const ended = await eventsOf(await failed.picture());
    expect(ended.at(-1)).toMatchObject({ type: "error" });
    expect(failed.stores.album.get(failed.characterId)?.pictures).toEqual([]);
  });

  it("is not kept when the owner stops it while it is painted", async () => {
    const { lines, stores, comfy, characterId, picture } = setup({
      comfy: { mode: "private", hang: true },
    });
    const client = new AbortController();
    const response = await picture({}, { signal: client.signal });
    const reader = response.body?.getReader();
    await until(() => comfy.state.running !== undefined);
    client.abort();
    await reader?.cancel().catch(() => {});
    await until(() => lines.some((line) => line.includes('"event":"scene.abort"')));
    expect(stores.album.get(characterId)?.pictures).toEqual([]);
  });

  it("is kept although the owner cleared the chat the moment it arrived", async () => {
    const { stores, characterId, picture } = setup({});
    const response = await picture();
    const reader = response.body?.getReader();
    let bytes = 0;
    // The picture's frame is by far the largest; the tab has it whole, then leaves.
    while (bytes < PAINTED.byteLength) {
      const chunk = await reader?.read();
      if (chunk?.value === undefined) throw new Error("the picture never arrived");
      bytes += chunk.value.byteLength;
    }
    await reader?.cancel();
    await until(() => stores.album.get(characterId)?.pictures.length === 1);
  });

  it("still reaches the chat when it cannot be written, and is then not in the album later either", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "ephemera-album-full-"));
    onTestFinished(() => rm(dataDir, { recursive: true, force: true }));
    let full = false;
    const { app, stores, instance, characterId, picture, lines } = setup({
      registry: {
        dataDir,
        write: async (path, bytes) => {
          if (full) throw new Error("disk full");
          await writeEncryptedFile(path, bytes);
        },
      },
    });
    await instance.flushIfDirty();
    full = true;
    // The stream's own last flush fails with it, so the body ends in an error after `done`.
    const response = await picture();
    const events: ArtStreamEvent[] = [];
    await (async () => {
      for await (const event of decodeArtFrames(response.body as ReadableStream<Uint8Array>)) {
        events.push(event);
      }
    })().catch(() => {});
    expect(events.some((event) => event.type === "image")).toBe(true);
    expect(events.at(-1)).toEqual({ type: "done", kept: null });
    expect(lines.filter((line) => line.includes('"event":"album.keep"'))).toHaveLength(1);

    full = false;
    await instance.flushIfDirty();
    expect(stores.album.get(characterId)?.pictures).toEqual([]);
    const answer = await app.request(`/api/album/characters/${characterId}`, {
      headers: ownerHeaders(),
    });
    expect(albumSchema.parse(await answer.json()).pictures).toEqual([]);
    expect(await readdir(join(dataDir, "users", TEST_USER, PORTRAITS_DIR))).toEqual([]);
  });
});

describe("album API", () => {
  /** A character with one kept picture, and requests as a user. */
  function album() {
    const { app, instances } = testApp();
    const { stores } = instances.instance(TEST_USER);
    const characterId = stores.characters.create(blankCard("Maren"));
    const picture = kept();
    const id = stores.album.add(characterId, SCENE, picture) ?? "";
    const call = (path: string, method = "GET", body?: unknown, as: string = TEST_USER) =>
      app.request(`/api/album${path}`, {
        ...(method === "GET" ? {} : requestJson(method, body)),
        headers: ownerHeaders({ "Remote-User": as }),
      });
    return { stores, characterId, picture, id, call };
  }

  it("serves a picture's sizes to its owner alone, never storable by the browser", async () => {
    const { id, picture, characterId, call } = album();
    for (const [query, bytes] of [
      ["", picture.preview],
      ["?size=preview", picture.preview],
      ["?size=full", picture.full],
    ] as const) {
      const response = await call(`/pictures/${id}/image${query}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("image/webp");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
      expect(response.headers.get("ETag")).toBeNull();
      expect(same(new Uint8Array(await response.arrayBuffer()), bytes)).toBe(true);
    }
    expect((await call(`/pictures/${id}/image?size=thumb`)).status).toBe(400);
    for (const path of [`/pictures/${id}/image`, `/characters/${characterId}`]) {
      expect((await call(path, "GET", undefined, "someone")).status).toBe(404);
    }
    expect((await call(`/pictures/${id}`, "DELETE", undefined, "someone")).status).toBe(404);
    expect((await call(`/pictures/${id}/image`)).status).toBe(200);
  });

  it("turns the album off and on, keeps what is there, and empties it", async () => {
    const { characterId, id, call } = album();
    const path = `/characters/${characterId}`;
    const read = async (response: Response) => albumSchema.parse(await response.json());
    expect(await read(await call(path, "PATCH", { enabled: false }))).toMatchObject({
      enabled: false,
      pictures: [{ id }],
    });
    expect((await read(await call(path))).enabled).toBe(false);
    expect((await read(await call(path, "PATCH", { enabled: true }))).enabled).toBe(true);
    expect((await call(path, "PATCH", { enabled: "no" })).status).toBe(400);
    expect(await read(await call(path, "DELETE"))).toEqual({ enabled: true, pictures: [] });
    expect((await call(`/characters/${randomUUID()}`, "PATCH", { enabled: false })).status).toBe(
      404,
    );
  });

  it("saves a caption against its revision and takes nothing else of a picture", async () => {
    const { id, call } = album();
    const save = (body: unknown) => call(`/pictures/${id}`, "PATCH", body);
    const saved: Picture = pictureSchema.parse(
      await (await save({ caption: "  Our pier ", revision: 0 })).json(),
    );
    expect(saved).toMatchObject({ caption: "Our pier", revision: 1 });
    const stale = await save({ caption: "Another", revision: 0 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "conflict", revision: 1 });
    for (const body of [
      { caption: "x".repeat(ALBUM_LIMITS.caption + 1), revision: 1 },
      { caption: "a reply\npasted in", revision: 1 },
      { caption: "", revision: 1, kind: "photo" },
    ]) {
      expect((await save(body)).status).toBe(400);
    }
  });
});

describe("a memory's pictures", () => {
  const answer: MemoryAnswer = {
    title: memory.title,
    summary: memory.summary,
    cues: memory.cues,
    notebook: {
      situation: "They left the harbour.",
      relationships: { change: [], drop: [], add: [] },
      facts: { change: [], drop: [], add: [] },
      threads: { change: [], drop: [], add: [] },
      cast: { change: [], drop: [], add: [] },
    },
    opening: "",
  };

  it("are filed with the write of the memory whose turns they were painted in", async () => {
    const { app, stores, characterId } = setup({ chunks: [JSON.stringify(answer)] });
    const [inSpan = "", later = ""] = [0, 1].map(() =>
      stores.album.add(characterId, SCENE, kept()),
    );
    const response = await app.request(
      "/api/memory/remember",
      postJson({
        characterId,
        model: "fake-model",
        turns: [
          { role: "user", content: "Show me the lighthouse." },
          { role: "assistant", content: "Ava lit the lamp." },
        ],
        episodes: [],
        held: [],
        pictures: [inSpan],
        attempt: randomUUID(),
      }),
    );
    const { episode } = rememberResponseSchema.parse(await response.json());
    const filed = Object.fromEntries(
      stores.album.get(characterId)?.pictures.map(({ id, memoryId }) => [id, memoryId]) ?? [],
    );
    expect(filed).toEqual({ [inSpan]: episode.id, [later]: null });
  });

  it("take one finished during that write by a request of its own", async () => {
    const { app, stores, characterId } = setup({});
    const written = stores.memory.remember(characterId, {
      output: memory,
      turns: 2,
      notebookRevision: 0,
    });
    if (typeof written === "string") throw new Error(written);
    const id = stores.album.add(characterId, SCENE, kept()) ?? "";
    const file = (memoryId: string) =>
      app.request(`/api/album/pictures/${id}/memory`, requestJson("PUT", { memoryId }));
    expect((await file(randomUUID())).status).toBe(404);
    expect((await file(written.episode.id)).status).toBe(204);
    expect(stores.album.get(characterId)?.pictures[0]?.memoryId).toBe(written.episode.id);
  });
});
