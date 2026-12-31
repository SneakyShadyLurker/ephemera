import {
  blankCard,
  CARD_LIMITS,
  charactersResponseSchema,
  emptyNotebook,
  type StoredEpisode,
  serializeCharacter,
  storedCharacterSchema,
  toLorebookFile,
  utf8Bytes,
} from "@ephemera/core";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { describe, expect, it, onTestFinished } from "vitest";
import { NO_STORE, PORTRAIT_CACHE_CONTROL } from "../src/http.ts";
import {
  createMemoryPortraitFiles,
  createStores,
  openUserDatabase,
} from "../src/persistence/index.ts";
import { memories } from "../src/persistence/schema.ts";
import {
  fileForm,
  formRequest,
  ownerHeaders,
  requestJson,
  sharedStores,
  testApp,
} from "./helpers.ts";
import {
  cardChunk,
  jpegWithMetadata,
  plainPng,
  pngClaiming,
  pngWithText,
  svg,
} from "./image-fixtures.ts";

function setup() {
  const { db, close } = openUserDatabase(undefined);
  onTestFinished(close);
  const stores = createStores(db, createMemoryPortraitFiles());
  const { app, lines } = testApp({ instances: sharedStores(stores) });
  const get = (path: string, headers = {}) =>
    app.request(`/api/characters${path}`, { headers: ownerHeaders(headers) });
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api/characters${path}`, requestJson(method, body));
  const importFile = (bytes: Uint8Array | string, id?: string) => {
    const form = fileForm(bytes, "card");
    if (id !== undefined) form.append("id", id);
    return app.request("/api/characters/import", formRequest("POST", form));
  };
  return { app, lines, db, get, send, importFile, store: stores.characters, memory: stores.memory };
}

const foreign = (data: object) => ({ spec: "chara_card_v2", data: { name: "canary", ...data } });

describe("import", () => {
  it("stores a card once however often it is sent, a PNG with its portrait", async () => {
    const { store, importFile } = setup();
    const id = crypto.randomUUID();
    const png = pngWithText({ chara: cardChunk(foreign({ name: "Mara" })) });
    for (let sent = 0; sent < 2; sent++) {
      const response = await importFile(png, id);
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ id, name: "Mara" });
    }
    expect((await importFile(JSON.stringify(foreign({ name: "Wren" })))).status).toBe(201);
    expect(store.list().map(({ name, portrait }) => [name, portrait !== null])).toEqual(
      expect.arrayContaining([
        ["Mara", true],
        ["Wren", false],
      ]),
    );
    expect(store.list()).toHaveLength(2);
  });

  it.each([
    ["broken JSON", "{canary", 422, { error: "not_json" }],
    [
      "another kind's file",
      JSON.stringify(toLorebookFile({ entries: [] })),
      422,
      { error: "invalid" },
    ],
    ["a picture without a card", svg, 422, { error: "not_json" }],
    ["a PNG of huge dimensions", pngClaiming(50_000, 50_000), 413, { error: "payload_too_large" }],
    [
      "a field past its limit",
      JSON.stringify(foreign({ description: "d".repeat(CARD_LIMITS.textLength + 1) })),
      422,
      { error: "field_too_long", field: "description" },
    ],
    [
      "an error under a key of the card's own",
      JSON.stringify(foreign({ creator_notes_multilingual: { [`<img>${"k".repeat(300)}`]: "v" } })),
      422,
      { error: "invalid", field: "creator_notes_multilingual.*" },
    ],
  ])(
    "refuses %s by a code, with nothing of it stored or logged",
    async (_label, file, status, body) => {
      const { lines, store, importFile } = setup();
      const response = await importFile(file);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual(body);
      expect(store.list()).toEqual([]);
      expect(lines.join("\n")).toContain('"characters.import"');
      expect(lines.join("\n")).not.toContain("canary");
    },
  );

  it("refuses an upload over the size limit", async () => {
    const { importFile } = setup();
    expect((await importFile(new Uint8Array(CARD_LIMITS.uploadBytes + 100_000))).status).toBe(413);
  });
});

describe("export", () => {
  it("downloads JSON and PNG under a name that cannot shape the header", async () => {
    const { get, store } = setup();
    const id = store.create(blankCard('Inès "The Fox" (v2)/../\r\nSet-Cookie: x=1 😀\ud800'));
    for (const format of ["json", "png"]) {
      const response = await get(`/${id}/export.${format}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("Set-Cookie")).toBeNull();
      expect(response.headers.get("Content-Disposition")).toMatch(
        // RFC 5987 leaves out ' ( ) * !: Chromium drops a filename* that carries them.
        new RegExp(
          `^attachment; filename="[\\w ._()-]+\\.${format}"; filename\\*=UTF-8''[^\\s"'()*!]+\\.${format}$`,
        ),
      );
    }
  });

  it("names each file by its bytes, so a waiting one can be told from a newer one", async () => {
    const { get, store } = setup();
    const id = store.create(blankCard("Mara"));
    const tag = async () => (await get(`/${id}/export.json`)).headers.get("X-Ephemera-Content");
    const before = await tag();
    expect(before).toMatch(/^[\w-]{43}$/);
    expect(await tag()).toBe(before);
    store.update(id, { name: "Ilse" }, 0);
    expect(await tag()).not.toBe(before);
  });

  it("of a card at the size limit imports again; past it every write is refused", async () => {
    const { get, send, importFile, store } = setup();
    const card = {
      ...blankCard("Boundary"),
      characterNote: { prompt: "", depth: 4, role: "system" as const },
    };
    card.characterNote.prompt = "x".repeat(
      CARD_LIMITS.cardJsonBytes - utf8Bytes(serializeCharacter(card)),
    );
    const id = store.create(card);
    const file = new Uint8Array(await (await get(`/${id}/export.json`)).arrayBuffer());
    expect(file.byteLength).toBe(CARD_LIMITS.cardJsonBytes);
    expect((await importFile(file)).status).toBe(201);

    expect((await send("POST", `/${id}/duplicate`)).status).toBe(413);
    const grow = (revision: number) => send("PATCH", `/${id}`, { description: "界", revision });
    expect((await grow(0)).status).toBe(413);
    expect(store.get(id)?.card).toEqual(card);
    // An edit another tab overtook is a conflict first, so the tab can reload.
    expect((await grow(3)).status).toBe(409);
  });
});

describe("portraits", () => {
  it("are re-encoded and served to be asked for again on every use, until removed", async () => {
    const { get, send, app, store } = setup();
    const id = store.create(blankCard("Tobias"));
    const put = await app.request(
      `/api/characters/${id}/portrait`,
      formRequest("PUT", fileForm(await jpegWithMetadata(), "p.jpg")),
    );
    const { portrait } = (await put.json()) as { portrait: number };
    const tags = new Set<string>();
    for (const [size, type] of [
      ["full", "image/png"],
      ["medium", "image/webp"],
      ["thumb", "image/webp"],
    ] as const) {
      const path = `/${id}/portrait/image?size=${size}&v=${portrait}`;
      const current = await get(path);
      expect(current.headers.get("Content-Type")).toBe(type);
      expect(current.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(current.headers.get("Cache-Control")).toBe(PORTRAIT_CACHE_CONTROL);
      expect((await sharp(await current.arrayBuffer()).metadata()).exif).toBeUndefined();
      const tag = current.headers.get("ETag") ?? "";
      tags.add(tag);
      const unchanged = await get(path, { "If-None-Match": tag });
      expect(unchanged.status).toBe(304);
      expect(unchanged.headers.get("Cache-Control")).toBe(PORTRAIT_CACHE_CONTROL);
    }
    expect(tags.size).toBe(3);

    // Any URL but the current version's may not be stored at all.
    for (const query of ["", `?v=${portrait - 1}`]) {
      const stale = await get(`/${id}/portrait/image${query}`);
      expect(stale.headers.get("Cache-Control")).toBe(NO_STORE);
      expect(stale.headers.get("ETag")).toBeNull();
    }
    expect((await send("DELETE", `/${id}/portrait`)).status).toBe(204);
    expect((await get(`/${id}/portrait/image?v=${portrait}`)).status).toBe(404);
  });

  it("and cards are the only uploads: other routes refuse a form, and another origin every upload", async () => {
    const { app, store } = setup();
    const id = store.create(blankCard("Kestrel"));
    const png = await plainPng();
    const upload = async (method: string, path: string, headers?: Record<string, string>) =>
      (await app.request(path, formRequest(method, fileForm(png, "p.png"), headers))).status;
    const portrait = `/api/characters/${id}/portrait`;
    expect(await upload("PUT", portrait)).toBe(200);
    expect(await upload("PUT", portrait, ownerHeaders({ Origin: "https://evil.test" }))).toBe(403);
    for (const [method, path] of [
      ["POST", "/api/characters"],
      ["PATCH", `/api/characters/${id}`],
      ["POST", portrait],
      ["POST", "/api/personas"],
      ["POST", "/api/chat"],
    ] as const)
      expect(await upload(method, path), path).toBe(415);
  });
});

describe("the gallery's list", () => {
  it("names the story to continue, dated by its newest memory, and nothing else of it", async () => {
    const { get, store, memory, db } = setup();
    const id = store.create(blankCard("Mara"));
    const story = () => store.list()[0]?.story;
    const remember = (title: string): StoredEpisode => {
      const result = memory.remember(id, {
        output: { title, summary: "canary", cues: [], notebook: emptyNotebook(), opening: "" },
        turns: 2,
        notebookRevision: memory.state(id)?.revision ?? 0,
      });
      if (typeof result === "string") throw new Error(result);
      return result.episode;
    };
    expect(story()).toBeNull();
    const [first, second, last] = ["The quay", "The storm", "The bell"].map(remember) as [
      StoredEpisode,
      StoredEpisode,
      StoredEpisode,
    ];
    // Written after the last episode, about the two before it.
    const chapter = memory.chapter(id, {
      output: { title: "Earlier days", summary: "Merged.", cues: [] },
      members: [first, second].map(({ id, revision, chapterId }) => ({ id, revision, chapterId })),
    });
    if (typeof chapter === "string") throw new Error(chapter);
    for (const [episode, createdAt] of [
      [first, 100],
      [second, 200],
      [last, 300],
      [chapter, 900],
    ] as const)
      db.update(memories).set({ createdAt }).where(eq(memories.id, episode.id)).run();
    expect(story()).toEqual({ title: "The bell", at: 300 });
    const body = await (await get("")).text();
    expect(charactersResponseSchema.parse(JSON.parse(body)).characters).toHaveLength(1);
    expect(body).not.toContain("canary");

    memory.remove(last.id);
    expect(story()).toEqual({ title: "Earlier days", at: 200 });
    memory.setState(id, { enabled: false }, memory.state(id)?.revision ?? 0);
    expect(story()).toBeNull();
  });

  it("keeps each card's pitch as its notes and name change", async () => {
    const { get, store } = setup();
    const id = store.create({ ...blankCard("Mara"), creatorNotes: "{{char}} waits. More." });
    const pitch = () => store.list()[0]?.pitch;
    expect(pitch()).toBe("Mara waits.");
    store.update(id, { name: "Ilse" }, 0);
    expect(pitch()).toBe("Ilse waits.");
    expect(storedCharacterSchema.safeParse(await (await get(`/${id}`)).json()).success).toBe(true);
  });
});
