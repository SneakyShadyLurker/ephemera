import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ArtStreamEvent,
  albumSchema,
  blankCard,
  decodeArtFrames,
  type MemoryOutput,
  type PictureSubject,
  rememberResponseSchema,
} from "@ephemera/core";
import sharp from "sharp";
import { describe, expect, it, onTestFinished } from "vitest";
import { picturesKept } from "../src/album.ts";
import type { AppDeps } from "../src/app.ts";
import { toKeptPicture } from "../src/images.ts";
import { createLogger } from "../src/log.ts";
import {
  type AlbumStore,
  createInstanceRegistry,
  decryptSnapshot,
  type InstanceRegistryOptions,
  type KeptPicture,
  PORTRAITS_DIR,
  parsePortraitFileName,
  portraitContext,
  type Stores,
} from "../src/persistence/index.ts";
import { type FakeComfyuiOptions, fakeComfyui } from "./fake-comfyui.ts";
import { fakeUpstream } from "./fake-upstream.ts";
import { ownerHeaders, postJson, requestJson, TEST_USER, testApp } from "./helpers.ts";
import { commentPng, plainPng } from "./image-fixtures.ts";
import { TEST_WORKFLOWS } from "./test-workflows.ts";
import { until } from "./vitest-helpers.ts";

/** Opaque, as a model paints: the shared fake's translucent PNG takes WebP a second to encode. */
const PAINTED = await plainPng(1024, 1536);
const SCENE: PictureSubject = { kind: "scene", person: null };
const same = (a: Uint8Array | undefined, b: Uint8Array) =>
  a !== undefined && Buffer.from(a).equals(Buffer.from(b));

/** A picture the store accepts: two distinct WebP headers with random bytes behind them. */
const webp = (size = 48) =>
  new Uint8Array(Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP", "latin1"), randomBytes(size)]));
const kept = (): KeptPicture => ({ full: webp(), preview: webp(16), width: 1024, height: 1536 });
/** Keeps a picture of the character's under a new id, and answers it. */
function addTo(album: AlbumStore, characterId: string, subject = SCENE, picture = kept()): string {
  const id = randomUUID();
  if (!album.add({ id, characterId, subject }, picture)) throw new Error("not kept");
  return id;
}

const memory: MemoryOutput = {
  title: "The harbour at dusk",
  summary: "Maren showed the lighthouse.",
  cues: ["lighthouse"],
  notebook: { situation: "", relationships: [], facts: [], threads: [], cast: [] },
  opening: "",
};

/** A memory of the character's, written without a call. */
function written({ memory: book }: Stores, characterId: string): string {
  const result = book.remember(characterId, { output: memory, turns: 2, notebookRevision: 0 });
  if (typeof result === "string") throw new Error(result);
  return result.episode.id;
}

describe("toKeptPicture", () => {
  it("keeps the picture at its size and in a small one, and nothing else of the file", async () => {
    const prompt = "canary-image-prompt-51be";
    const { full, preview, width, height } = await toKeptPicture(commentPng(PAINTED, prompt));
    expect([width, height]).toEqual([1024, 1536]);
    const [stored, small] = await Promise.all([sharp(full).metadata(), sharp(preview).metadata()]);
    expect(stored).toMatchObject({ format: "webp", width: 1024, height: 1536 });
    expect(small).toMatchObject({ format: "webp", width: 512, height: 768 });
    expect(Buffer.from(full).includes(prompt)).toBe(false);
    for (const field of ["exif", "xmp", "icc", "comments"] as const)
      expect(stored[field]).toBeUndefined();
  });

  it("refuses what is no image", async () => {
    await expect(toKeptPicture(new TextEncoder().encode("<svg/>"))).rejects.toThrow();
  });
});

/** Instances over a data directory, as the server opens them. */
async function dataDirectory() {
  const dataDir = await mkdtemp(join(tmpdir(), "ephemera-album-"));
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }));
  const key = Buffer.alloc(32);
  const open = () => {
    const registry = createInstanceRegistry({ dataDir, key, log: createLogger(() => {}) });
    onTestFinished(() => registry.close());
    return registry;
  };
  const folder = join(dataDir, "users", TEST_USER, PORTRAITS_DIR);
  return { dataDir, key, open, folder, files: () => readdir(folder) };
}

describe("album store", () => {
  it("keeps a picture encrypted, and serves both sizes after a restart", async () => {
    const { open, folder, files, key } = await dataDirectory();
    const first = open();
    const { stores } = first.instance(TEST_USER);
    const maren = stores.characters.create(blankCard("Maren"));
    const picture = kept();
    const id = addTo(stores.album, maren, { kind: "portrait", person: "Nell" }, picture);
    await first.close();
    const names = await files();
    expect(names).toHaveLength(2);
    for (const name of names) {
      const bytes = await readFile(join(folder, name));
      expect(bytes.includes(Buffer.from(picture.full.subarray(12)))).toBe(false);
      const context = portraitContext(parsePortraitFileName(name) ?? "");
      const plain = decryptSnapshot(bytes, { key, username: TEST_USER, context });
      expect(same(plain, picture.full) || same(plain, picture.preview)).toBe(true);
    }
    const { album } = open().instance(TEST_USER).stores;
    expect(album.get(maren)).toMatchObject({
      enabled: true,
      pictures: [{ id, kind: "portrait", person: "Nell", memoryId: null, revision: 0 }],
    });
    expect(same(await album.image(id, "full"), picture.full)).toBe(true);
    expect(same(await album.image(id, "preview"), picture.preview)).toBe(true);
  });

  it("deletes the files of the pictures named, and of a character's with it", async () => {
    const { open, files } = await dataDirectory();
    const instance = open().instance(TEST_USER);
    const { characters, album } = instance.stores;
    const left = async () => {
      await instance.flushIfDirty();
      return (await files()).length / 2;
    };
    const maren = characters.create(blankCard("Maren"));
    const ilse = characters.create(blankCard("Ilse"));
    const ids = [maren, maren, ilse].map((owner) => addTo(album, owner));
    expect(await left()).toBe(3);
    // More than one statement takes as parameters; another character's is none of theirs, and one
    // kept since the owner was asked stays.
    const since = addTo(album, maren);
    const named = [...ids, ...Array.from({ length: 40_000 }, () => randomUUID())];
    expect(album.remove(maren, named)?.pictures).toMatchObject([{ id: since }]);
    expect(await left()).toBe(2);
    characters.remove(ilse);
    expect(await left()).toBe(1);
  });

  it("files pictures only under a memory of their own character, and frees them with it", async () => {
    const { stores, characterId: maren } = setup({});
    const { album, characters, memory: book } = stores;
    const ilse = characters.create(blankCard("Ilse"));
    const [hers, other] = [written(stores, maren), written(stores, ilse)];
    const id = addTo(album, maren);
    const foreign = addTo(album, ilse);
    expect(album.fileUnder(other, [id])).toBe(false);
    expect(album.fileUnder(hers, [id, foreign])).toBe(true);
    expect(memoriesOf(album, maren)).toEqual({ [id]: hers });
    expect(memoriesOf(album, ilse)).toEqual({ [foreign]: null });
    book.remove(hers);
    expect(memoriesOf(album, maren)).toEqual({ [id]: null });
  });
});

const COMFY = "https://comfy.test:8188";
const LINE = "canary-scene-line-90ab";
const IMAGE_PROMPT = "canary-scene-prompt-c21f a POV snapshot of a keeper by a lamp";

/** The app with a character to picture, over fakes for the provider and ComfyUI. */
function setup(options: {
  comfy?: FakeComfyuiOptions;
  chunks?: string[];
  /** Holds the image prompt's answer, and so the picture, until it settles. */
  held?: Promise<void>;
  /** The model's replies in order, one per call; without them `chunks`, every time. */
  turns?: { chunks: string[] }[];
  registry?: Partial<InstanceRegistryOptions>;
  shutdown?: NonNullable<AppDeps["shutdown"]>;
}) {
  const upstream = fakeUpstream({
    chunks: options.chunks ?? [IMAGE_PROMPT],
    ...(options.turns === undefined ? {} : { turns: options.turns }),
    ...(options.held === undefined
      ? {}
      : { pauseAfter: { index: 0, wait: async () => options.held?.then(() => true) ?? true } }),
  });
  const comfy = fakeComfyui({ images: [PAINTED], ...options.comfy });
  const fetch = (input: string | URL | Request, init?: RequestInit) =>
    new URL(input instanceof Request ? input.url : String(input)).origin === COMFY
      ? comfy.fetch(input, init)
      : upstream.fetch(input, init);
  const { app, lines, instances } = testApp({
    fetch,
    comfyuiSocket: comfy.socket,
    workflows: TEST_WORKFLOWS,
    shutdown: options.shutdown,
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
  /** The id the tab chose for the pictures it asks for here. */
  const id = randomUUID();
  const picture = (extra: Record<string, unknown> = {}, init: RequestInit = {}) =>
    app.request(
      "/api/scene",
      postJson(
        {
          model: "fake-model",
          characterId,
          picture: id,
          kind: "subject",
          source: LINE,
          workflow: "h3-sample",
          ...extra,
        },
        init,
      ),
    );
  return { app, lines, instances, instance, stores, comfy, characterId, id, picture };
}

async function eventsOf(response: Response): Promise<ArtStreamEvent[]> {
  async function* chunks() {
    yield new Uint8Array(await response.arrayBuffer());
  }
  return Array.fromAsync(decodeArtFrames(chunks()));
}

/** Reads a run until its picture is whole in the tab, then leaves, as Clear does. */
async function takePicture(response: Response): Promise<void> {
  const reader = response.body?.getReader();
  let bytes = 0;
  // The picture's frame is by far the largest.
  while (bytes < PAINTED.byteLength) {
    const chunk = await reader?.read();
    if (chunk?.value === undefined) throw new Error("the picture never arrived");
    bytes += chunk.value.byteLength;
  }
  await reader?.cancel();
}

const memoriesOf = (album: AlbumStore, characterId: string) =>
  Object.fromEntries(
    album.get(characterId)?.pictures.map(({ id, memoryId }) => [id, memoryId]) ?? [],
  );

describe("a finished scene", () => {
  it.each([
    ["the moment", {}, SCENE],
    ["a selfie", { photo: "selfie" }, { kind: "selfie", person: null }],
    [
      "someone of the cast",
      { focus: "person", person: "Nell" },
      { kind: "portrait", person: "Nell" },
    ],
  ])("is kept as %s, with nothing it was made from", async (_, extra, subject) => {
    const { stores, characterId, id, picture } = setup({});
    expect((await eventsOf(await picture(extra))).at(-1)).toEqual({ type: "done" });
    const album = stores.album.get(characterId);
    expect(album?.pictures).toEqual([expect.objectContaining({ id, ...subject, caption: "" })]);
    const image = Buffer.from((await stores.album.image(id, "full")) ?? []);
    expect(await sharp(image).metadata()).toMatchObject({ format: "webp", width: 1024 });
    for (const canary of [LINE, IMAGE_PROMPT]) {
      expect(JSON.stringify(album)).not.toContain(canary);
      expect(image.includes(canary)).toBe(false);
    }
  });

  it("stays in the tab alone while the album is off, or when it failed or was stopped", async () => {
    const off = setup({});
    off.stores.album.setEnabled(off.characterId, { enabled: false });
    expect((await eventsOf(await off.picture())).some(({ type }) => type === "image")).toBe(true);

    const failed = setup({ comfy: { executionError: true } });
    expect((await eventsOf(await failed.picture())).at(-1)).toMatchObject({ type: "error" });

    const stopped = setup({ comfy: { mode: "private", hang: true } });
    const client = new AbortController();
    const response = await stopped.picture({}, { signal: client.signal });
    const reader = response.body?.getReader();
    await until(() => stopped.comfy.state.running !== undefined);
    client.abort();
    await reader?.cancel().catch(() => {});
    await until(() => stopped.lines.some((line) => line.includes('"event":"scene.abort"')));

    for (const { stores, characterId } of [off, failed, stopped])
      expect(stores.album.get(characterId)?.pictures).toEqual([]);
  });

  it("is on disk though the owner cleared the chat and the server stopped", async () => {
    const { dataDir, open, files } = await dataDirectory();
    const stopping = new AbortController();
    const drains: (() => Promise<void>)[] = [];
    const { instances, stores, characterId, id, picture } = setup({
      registry: { dataDir },
      shutdown: { signal: stopping.signal, drain: (settled) => drains.push(settled) },
    });
    await takePicture(await picture());
    // Still being encoded: a switch turned now is for the pictures after this one.
    expect(stores.album.get(characterId)?.pictures).toEqual([]);
    stores.album.setEnabled(characterId, { enabled: false });
    // As index.ts stops: the runs end, the drains settle, the stores close.
    stopping.abort();
    await Promise.all(drains.map((settled) => settled()));
    await instances.close();

    const { album } = open().instance(TEST_USER).stores;
    expect(album.get(characterId)?.pictures.map((own) => own.id)).toEqual([id]);
    for (const size of ["full", "preview"] as const)
      expect(await sharp(await album.image(id, size)).metadata()).toMatchObject({ format: "webp" });
    expect(await files()).toHaveLength(2);
  });
});

describe("album API", () => {
  /** A character with one kept picture, and requests as a user. */
  function album() {
    const { app, instances } = testApp();
    const { stores } = instances.instance(TEST_USER);
    const characterId = stores.characters.create(blankCard("Maren"));
    const picture = kept();
    const id = addTo(stores.album, characterId, SCENE, picture);
    const call = (path: string, method = "GET", body?: unknown, as: string = TEST_USER) =>
      app.request(`/api/album${path}`, {
        ...(method === "GET" ? {} : requestJson(method, body)),
        headers: ownerHeaders({ "Remote-User": as }),
      });
    return { characterId, picture, id, call };
  }

  it("serves a picture's sizes to its owner alone, never storable by the browser", async () => {
    const { id, picture, characterId, call } = album();
    for (const size of ["preview", "full"] as const) {
      const response = await call(`/pictures/${id}/image?size=${size}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("image/webp");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
      expect(response.headers.get("ETag")).toBeNull();
      expect(same(new Uint8Array(await response.arrayBuffer()), picture[size])).toBe(true);
    }
    for (const [path, method, body] of [
      [`/pictures/${id}/image`, "GET"],
      [`/characters/${characterId}`, "GET"],
      [`/pictures/${id}`, "PATCH", { caption: "Mine", revision: 0 }],
      [`/characters/${characterId}/remove`, "POST", { pictures: [id] }],
    ] as const)
      expect((await call(path, method, body, "someone")).status).toBe(404);
    expect((await call(`/pictures/${id}/image`)).status).toBe(200);
  });

  it("turns the album off, captions against the revision, and deletes what it is told", async () => {
    const { characterId, id, call } = album();
    const path = `/characters/${characterId}`;
    const read = async (response: Response) => albumSchema.parse(await response.json());
    expect((await call(path, "PATCH", { enabled: false })).status).toBe(200);
    expect(await read(await call(path))).toMatchObject({ enabled: false, pictures: [{ id }] });

    const save = (caption: string) => call(`/pictures/${id}`, "PATCH", { caption, revision: 0 });
    expect(await (await save("  Our pier ")).json()).toMatchObject({
      caption: "Our pier",
      revision: 1,
    });
    // The same save again, its answer lost, is no conflict; another one is.
    expect((await save("Our pier")).status).toBe(200);
    expect(await (await save("Another")).json()).toEqual({ error: "conflict", revision: 1 });

    const remove = (pictures: string[]) => call(`${path}/remove`, "POST", { pictures });
    expect((await read(await remove([randomUUID()]))).pictures).toHaveLength(1);
    expect((await read(await remove([id]))).pictures).toEqual([]);
  });
});

describe("a memory's pictures", () => {
  const nothing = { change: [], drop: [], add: [] };
  const answer = {
    ...memory,
    notebook: {
      situation: "They left the harbour.",
      relationships: nothing,
      facts: nothing,
      threads: nothing,
    },
  };
  const remember = async (
    app: ReturnType<typeof setup>["app"],
    characterId: string,
    attempt: string,
    pictures: string[],
  ) => {
    const response = await app.request(
      "/api/memory/remember",
      postJson({
        characterId,
        model: "fake-model",
        turns: [{ role: "user", content: "Show me the lighthouse." }],
        episodes: [],
        held: [],
        pictures,
        attempt,
      }),
    );
    return rememberResponseSchema.parse(await response.json()).episode.id;
  };
  const file = async (app: ReturnType<typeof setup>["app"], id: string, memoryId: string) =>
    (await app.request(`/api/album/pictures/${id}/memory`, requestJson("PUT", { memoryId })))
      .status;

  it("are filed as it is written, and by the repeat of a lost answer", async () => {
    const { app, stores, characterId } = setup({ chunks: [JSON.stringify(answer)] });
    const { album } = stores;
    const [inSpan, later] = [addTo(album, characterId), addTo(album, characterId)];
    const attempt = randomUUID();
    const episode = await remember(app, characterId, attempt, [inSpan]);
    expect(memoriesOf(album, characterId)).toEqual({ [inSpan]: episode, [later]: null });
    expect(await remember(app, characterId, attempt, [inSpan, later])).toBe(episode);
    expect(memoriesOf(album, characterId)).toEqual({ [inSpan]: episode, [later]: episode });
  });

  it("take one finished after it, by a request that names both", async () => {
    const { app, stores, characterId } = setup({});
    const episode = written(stores, characterId);
    const id = addTo(stores.album, characterId);
    expect(await file(app, id, randomUUID())).toBe(404);
    expect(await file(app, randomUUID(), episode)).toBe(404);
    expect(await file(app, id, episode)).toBe(204);
    expect(memoriesOf(stores.album, characterId)).toEqual({ [id]: episode });
  });

  it("take one not painted yet, or on its way into the album", async () => {
    const painting = Promise.withResolvers<void>();
    const early = setup({ held: painting.promise });
    const response = await early.picture();
    const told = written(early.stores, early.characterId);
    expect(await file(early.app, early.id, told)).toBe(204);
    painting.resolve();
    await eventsOf(response);
    expect(memoriesOf(early.stores.album, early.characterId)).toEqual({ [early.id]: told });

    const { app, stores, characterId, id, picture } = setup({
      turns: [{ chunks: [IMAGE_PROMPT] }, { chunks: [JSON.stringify(answer)] }],
    });
    await takePicture(await picture());
    expect(stores.album.get(characterId)?.pictures).toEqual([]);
    const episode = await remember(app, characterId, randomUUID(), [id]);
    await picturesKept();
    expect(memoriesOf(stores.album, characterId)).toEqual({ [id]: episode });
  });
});
