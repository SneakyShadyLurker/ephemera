import {
  blankCard,
  CARD_LIMITS,
  inspectedPromptSchema,
  LOREBOOK_LINKS,
  type LorebookEntry,
  storedLorebookSchema,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { fakeUpstream } from "./fake-upstream.ts";
import {
  CLOCK,
  fileForm,
  formRequest,
  PICK_SEED,
  promptPart,
  requestJson,
  responseParts,
  TEST_USER,
  testApp,
} from "./helpers.ts";

const CANARY = "lorebook-canary-7c1d";

const entry = (overrides: Partial<LorebookEntry> = {}): LorebookEntry => ({
  keys: ["lantern"],
  content: `An oil lamp. ${CANARY}`,
  enabled: true,
  insertionOrder: 100,
  useRegex: false,
  ...overrides,
});

function setup() {
  const upstream = fakeUpstream({ chunks: ["Aye."] });
  const { app, lines, instances } = testApp({ fetch: upstream.fetch });
  const { stores } = instances.instance(TEST_USER);
  const send = (method: string, path: string, body?: unknown) =>
    Promise.resolve(app.request(path, requestJson(method, body)));
  const upload = (file: Uint8Array | string, name = "book.json", id?: string) => {
    const form = fileForm(file, name);
    if (id !== undefined) form.append("id", id);
    return Promise.resolve(app.request("/api/lorebooks/import", formRequest("POST", form)));
  };
  const book = (name: string, entries = [entry()]) =>
    stores.lorebooks.create({ name, book: { entries } }, crypto.randomUUID());
  return { lines, stores, upstream, send, upload, book };
}

describe("library lorebooks", () => {
  it("are created once under an id, edited against their revision, copied and deleted", async () => {
    const { send } = setup();
    const id = crypto.randomUUID();
    const path = `/api/lorebooks/${id}`;
    const created = { id, name: " Harbour ", book: { name: "Other", entries: [entry()] } };
    for (const _ of ["sent", "sent again"])
      expect((await send("POST", "/api/lorebooks", created)).status).toBe(201);
    const stored = storedLorebookSchema.parse(await (await send("GET", path)).json());
    expect(stored).toMatchObject({ name: "Harbour", revision: 0, book: { name: "Harbour" } });

    const edit = { revision: 0, name: "Port" };
    expect(await (await send("PATCH", path, edit)).json()).toMatchObject({
      name: "Port",
      revision: 1,
      book: { name: "Port", entries: stored.book.entries },
    });
    // The same edit again, its answer lost, is saved; another one from the old revision is not.
    expect((await send("PATCH", path, edit)).status).toBe(200);
    const stale = await send("PATCH", path, { revision: 0, name: "Quay" });
    expect([stale.status, await stale.json()]).toEqual([409, { error: "conflict", revision: 1 }]);

    expect((await send("POST", `${path}/duplicate`)).status).toBe(201);
    expect(await (await send("GET", "/api/lorebooks")).json()).toMatchObject({
      lorebooks: [
        { name: "Port", entries: 1, enabled: 1, keywords: 1 },
        { name: "Port (copy)", entries: 1 },
      ],
    });
    expect((await send("DELETE", path)).status).toBe(204);
    for (const [method, body] of [["GET"], ["DELETE"], ["PATCH", edit]] as const)
      expect((await send(method, path, body)).status).toBe(404);
  });

  it("link to characters in order, up to the limit, and go with either side", async () => {
    const { send, stores, book } = setup();
    const mara = stores.characters.create({
      ...blankCard("Mara"),
      lorebook: { entries: [entry()] },
    });
    const books = Array.from({ length: LOREBOOK_LINKS + 1 }, (_, n) => book(`Book ${n}`));
    const link = async (method: string, id = "", character = mara) =>
      (await send(method, `/api/lorebooks/${id}/characters/${character}`)).status;
    for (const id of books.slice(0, LOREBOOK_LINKS)) expect(await link("PUT", id)).toBe(204);
    expect(await link("PUT", books[0])).toBe(204);
    expect(await link("PUT", books.at(-1))).toBe(409);
    expect(await link("DELETE", books[1])).toBe(204);
    expect(await link("PUT", books.at(-1))).toBe(204);
    expect(await link("PUT", books[0], crypto.randomUUID())).toBe(404);

    const linked = [books[0], ...books.slice(2)];
    const copy = stores.characters.duplicate(mara) ?? "";
    expect(stores.lorebooks.booksOf(copy).map(({ id }) => id)).toEqual(linked);
    stores.lorebooks.remove(books[0] ?? "");
    stores.characters.remove(copy);
    const list = await (await send("GET", "/api/lorebooks")).json();
    expect(list).toMatchObject({
      embedded: [{ characterId: mara, name: "Mara", entries: 1 }],
      links: [{ characterId: mara, lorebookIds: linked.slice(1) }],
    });
  });

  it("take nothing but a lorebook", () => {
    const { stores, book } = setup();
    const id = book("Harbour");
    const chat = { role: "user", content: CANARY };
    const fields = { name: "Harbour", book: { entries: [] }, messages: [chat] };
    expect(() => stores.lorebooks.create(fields as never, crypto.randomUUID())).toThrow();
    expect(() => stores.lorebooks.update(id, { book: chat } as never, 0)).toThrow();
  });

  it("answer 413 to a book past the size limit", async () => {
    const { send, stores, book } = setup();
    const content = "x".repeat(CARD_LIMITS.cardJsonBytes / 80);
    const huge = { entries: Array.from({ length: 80 }, () => entry({ content })) };
    const created = { id: crypto.randomUUID(), name: "Big", book: huge };
    expect((await send("POST", "/api/lorebooks", created)).status).toBe(413);
    const id = book("Small");
    const edit = { revision: 0, book: huge };
    expect((await send("PATCH", `/api/lorebooks/${id}`, edit)).status).toBe(413);
    expect(stores.lorebooks.get(id)?.revision).toBe(0);
  });
});

describe("lorebook files", () => {
  const worldInfo = (extra: object = {}) =>
    JSON.stringify({
      entries: { "0": { uid: 0, key: ["harbour"], content: CANARY, order: 1, vectorized: true } },
      ...extra,
    });

  it("import once under an id, named by the book or the file, with a report", async () => {
    const { lines, stores, upload } = setup();
    const id = crypto.randomUUID();
    for (const _ of ["sent", "sent again"]) {
      const response = await upload(worldInfo(), "Harbour Town.json", id);
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        id,
        name: "Harbour Town",
        report: { skipped: [expect.stringContaining("vectorized")] },
      });
    }
    expect(stores.lorebooks.list()).toHaveLength(1);
    const name = async (file: string, fileName: string) =>
      ((await (await upload(file, fileName)).json()) as { name: string }).name;
    expect(await name(worldInfo({ name: " The Quay " }), "x.json")).toBe("The Quay");
    expect(await name(worldInfo(), ".json")).toBe("Imported lorebook");
    expect(lines.join()).not.toMatch(new RegExp(`${CANARY}|Harbour`));
  });

  it("export under a safe file name and import again as the same book", async () => {
    const { send, stores, upload } = setup();
    const id = stores.lorebooks.create(
      {
        name: 'Quay "North"/../\r\nSet-Cookie: x=1',
        book: { scanDepth: 3, entries: [entry({ settings: { sticky: 2 } })] },
      },
      crypto.randomUUID(),
    );
    const exported = await send("GET", `/api/lorebooks/${id}/export`);
    expect(exported.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="[A-Za-z0-9 ._()-]+\.json"; filename\*=UTF-8''[^\s"]+$/,
    );
    const file = await exported.text();
    const { id: copy } = (await (await upload(file)).json()) as { id: string };
    expect(stores.lorebooks.get(copy)?.book).toEqual(stores.lorebooks.get(id)?.book);
  });

  it.each([
    ["not_json", new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), 422],
    ["not_a_lorebook", '{"hello":"nope"}', 422],
    ["payload_too_large", new Uint8Array(CARD_LIMITS.cardJsonBytes + 1).fill(0x20), 413],
    ["invalid", JSON.stringify({ entries: { nope: { key: { nope: 1 }, content: "c" } } }), 422],
  ])("are refused as %s without echoing or logging them", async (error, file, status) => {
    const { lines, stores, upload } = setup();
    const response = await upload(file, "nope.json");
    const text = await response.text();
    expect([response.status, JSON.parse(text).error]).toEqual([status, error]);
    expect(stores.lorebooks.list()).toEqual([]);
    expect(lines.join()).toContain("lorebooks.import");
    expect(text + lines.join()).not.toContain("nope");
  });
});

it("a card's lorebook is saved whole, removed with null and refused when malformed", async () => {
  const { send, stores } = setup();
  const id = stores.characters.create(blankCard("Mara"));
  const patch = async (lorebook: unknown, revision: number) =>
    (await send("PATCH", `/api/characters/${id}`, { lorebook, revision })).status;
  const book = { scanDepth: 4, entries: [entry({ secondaryKeys: ["storm"], selective: true })] };
  expect(await patch(book, 0)).toBe(200);
  expect(stores.characters.get(id)?.card.lorebook).toEqual(book);
  expect(await patch({ entries: [{ keys: "not a list" }] }, 1)).toBe(400);
  expect(await patch(null, 1)).toBe(200);
  expect(stores.characters.get(id)?.card.lorebook).toBeUndefined();
});

describe("lorebooks in a chat", () => {
  const chat = (characterId: string, contents: string[], rest: object = {}) => ({
    model: "fake-model",
    clock: CLOCK,
    pickSeed: PICK_SEED,
    characterId,
    messages: contents.map((content, n) => ({ role: n % 2 === 0 ? "user" : "assistant", content })),
    ...rest,
  });

  it("send the card's and the linked books' entries for their character only, logging none", async () => {
    const { lines, send, stores, upstream, book } = setup();
    const library = book("Harbour");
    const mara = stores.characters.create({
      ...blankCard("Mara"),
      lorebook: { entries: [entry({ content: "The card's own lamp." })] },
    });
    stores.lorebooks.link(library, mara);
    const other = stores.characters.create(blankCard("Other"));
    const ask = async (id: string) =>
      promptPart(await responseParts(await send("POST", "/api/chat", chat(id, ["The lantern."]))));

    const prompt = await ask(mara);
    expect(prompt.lorebook).toMatchObject({
      sources: [{ id: null }, { id: library, name: "Harbour", count: 1 }],
      counts: { sent: 2 },
      budget: 131_072 / 4,
    });
    expect((await ask(other)).lorebook).toBeNull();
    const [first, second] = upstream.records.map(({ body }) => JSON.stringify(body));
    expect(first).toContain(CANARY);
    expect(first).toContain("The card's own lamp.");
    expect(second).not.toContain(CANARY);
    expect(lines.join()).not.toMatch(new RegExp(`${CANARY}|card's own`));
  });

  it("hand the timed state to the tab, which carries it into the next request", async () => {
    const { lines, send, stores } = setup();
    const id = stores.characters.create({
      ...blankCard("Mara"),
      lorebook: { entries: [entry({ settings: { sticky: 3 } })] },
    });
    const preview = async (contents: string[], rest?: object) => {
      const response = await send("POST", "/api/chat/preview", chat(id, contents, rest));
      return inspectedPromptSchema.parse(((await response.json()) as { prompt: unknown }).prompt);
    };
    const { lorebookState } = await preview(["The lantern."]);
    expect(lorebookState?.effects).toMatchObject([{ index: 0, start: 1 }]);
    const later = ["The lantern.", "Aye.", "Quiet now."];
    expect((await preview(later, { lorebookState })).lorebook?.entries[0]?.reason).toEqual({
      kind: "sticky",
      left: 1,
    });
    expect((await preview(later)).lorebook?.counts.sent).toBe(0);
    expect(lines.join()).not.toMatch(/effects|digest/);
  });

  it("refuse a malformed timed state without echoing it", async () => {
    const { lines, send, stores, upstream } = setup();
    const id = stores.characters.create(blankCard("Mara"));
    const lorebookState = { characterId: id, effects: [{ index: 0, digest: CANARY, start: 1 }] };
    const response = await send("POST", "/api/chat", chat(id, ["Hi."], { lorebookState }));
    expect([response.status, await response.json()]).toEqual([400, { error: "invalid_request" }]);
    expect(upstream.records).toHaveLength(0);
    expect(lines.join()).not.toContain(CANARY);
  });
});
