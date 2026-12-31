import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  blankCard,
  type CharacterCard,
  type CharacterMemory,
  type ChatMemoryState,
  characterMemorySchema,
  forgetEpisodeResponseSchema,
  inspectedPromptSchema,
  type LorebookEntry,
  MEMORY_LIMITS,
  type MemoryOutput,
  memoryStateSchema,
  promptBudget,
  RECAP_IDS,
  type RememberResponse,
  rememberResponseSchema,
  replyReserve,
} from "@ephemera/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { KEEPALIVE_INTERVAL_MS } from "../src/keepalive.ts";
import { KEPT_ATTEMPTS } from "../src/memory.ts";
import { migrateDatabase } from "../src/persistence/db.ts";
import {
  createMemoryPortraitFiles,
  createStores,
  openUserDatabase,
  type Stores,
} from "../src/persistence/index.ts";
import { countText } from "../src/tokens.ts";
import { type CatalogEntry, catalogEntry, type FakeTurn, fakeUpstream } from "./fake-upstream.ts";
import {
  CLOCK,
  insertHistoricalCharacter,
  ownerHeaders,
  PICK_SEED,
  postJson,
  requestJson,
  TEST_USER,
  testApp,
} from "./helpers.ts";
import { until } from "./vitest-helpers.ts";

const SPAN_CANARY = "span-canary-71c4";
const BODY_CANARY = "upstream-body-canary-5e2a";

const memory: MemoryOutput = {
  title: "The storm at the harbour",
  summary: "Maren and Ilse waited out the storm in the boathouse.",
  cues: ["boathouse", "storm"],
  notebook: {
    situation: "The storm has passed.",
    relationships: ["Maren and Ilse: closer after the storm."],
    facts: ["Maren owns the boathouse."],
    threads: ["Who cut the mooring line?"],
    cast: [],
  },
  opening: "",
};
const adding = (add: string[]) => ({ change: [], drop: [], add });
/** The model's answer that writes `memory` over an empty notebook. */
const reply = {
  ...memory,
  notebook: {
    situation: memory.notebook.situation,
    relationships: adding(memory.notebook.relationships),
    facts: adding(memory.notebook.facts),
    threads: adding(memory.notebook.threads),
    cast: adding([]),
  },
};
const chapter = { title: "Part one", summary: "The early days.", cues: ["harbour"] };

const answer = (value: unknown): FakeTurn => ({ chunks: [JSON.stringify(value)] });
/** A call the provider refuses: never retried. */
const failure: FakeTurn = { failWith: { status: 400, body: BODY_CANARY } };
const unusable: FakeTurn = { chunks: [`I cannot. ${BODY_CANARY}`] };

/** The app over an upstream that answers `turns` in order; `before` runs as call `n` (1 first) arrives. */
function setup(
  turns: FakeTurn[],
  {
    before,
    card = blankCard("Maren"),
    catalog,
    random,
  }: {
    before?: (n: number) => Promise<void> | void;
    card?: CharacterCard;
    catalog?: CatalogEntry[];
    random?: () => number;
  } = {},
) {
  const upstream = fakeUpstream({ turns, ...(catalog && { catalog }) });
  let calls = 0;
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input).endsWith("/chat/completions")) {
      calls += 1;
      await before?.(calls);
      // As a real fetch: a call aborted while held never reaches the provider.
      init?.signal?.throwIfAborted();
    }
    return upstream.fetch(input, init);
  };
  const { app, lines, instances } = testApp({ fetch, ...(random && { random }) });
  const { stores } = instances.instance(TEST_USER);
  const characterId = stores.characters.create(card);
  const path = `/api/memory/characters/${characterId}`;
  const remember = (body: unknown) => app.request("/api/memory/remember", postJson(body));
  return {
    app,
    lines,
    stores,
    characterId,
    path,
    remember,
    calls: () => calls,
    /** The messages of the model's call `n` (0 first), as one text. */
    sent: (n: number) => JSON.stringify(upstream.records[n]?.body),
    /** A memory call's body for the character. */
    asking: (extra: Record<string, unknown> = {}) => ({
      characterId,
      model: "fake-model",
      turns: [
        { role: "user", content: `We should check the boathouse. ${SPAN_CANARY}` },
        { role: "assistant", content: "Maren pulled on her coat." },
      ],
      episodes: [],
      held: [],
      attempt: randomUUID(),
      ...extra,
    }),
    patch: (body: unknown, at = path) => app.request(at, requestJson("PATCH", body)),
    forgetAll: () => app.request(path, requestJson("DELETE")),
    read: async (): Promise<CharacterMemory> =>
      characterMemorySchema.parse(
        await (await app.request(path, { headers: ownerHeaders() })).json(),
      ),
    opening: (body: unknown = { model: "fake-model" }) =>
      app.request(`${path}/opening`, postJson(body)),
  };
}

const written = async (response: Response | Promise<Response>): Promise<RememberResponse> =>
  rememberResponseSchema.parse(await (await response).json());

/** Stores `count` memories, titled "Episode 0" on, and answers their ids. */
function seed(stores: Stores, characterId: string, count: number, output = memory): string[] {
  return Array.from({ length: count }, (_, index) => {
    const result = stores.memory.remember(characterId, {
      output: { ...output, title: `Episode ${index}` },
      turns: 2,
      notebookRevision: -1,
    });
    if (typeof result === "string") throw new Error(result);
    return result.episode.id;
  });
}

/** Merges stored memories into a chapter. */
function merge(stores: Stores, characterId: string, ids: string[], title = "The chapter") {
  const members = ids.map((id) => {
    const stored = stores.memory.get(id);
    if (stored === undefined) throw new Error("missing");
    return { id, revision: stored.revision, chapterId: stored.chapterId };
  });
  const result = stores.memory.chapter(characterId, { output: { ...chapter, title }, members });
  if (typeof result === "string") throw new Error(result);
  return result.id;
}
const membersOf = (stores: Stores, characterId: string, chapterId: string | undefined) =>
  stores.memory
    .list(characterId)
    .filter((episode) => episode.chapterId === chapterId)
    .map((episode) => episode.id);

function expectNoCanary(...texts: string[]) {
  for (const text of texts) {
    expect(text).not.toContain(SPAN_CANARY);
    expect(text).not.toContain(BODY_CANARY);
  }
}

describe("the notebook and the memories", () => {
  it("are on from the start, edited against their revision, and forgotten but for the switch", async () => {
    const { stores, characterId, patch, read, forgetAll } = setup([]);
    expect(await read()).toEqual({ state: null, episodes: [] });
    // The first write creates the notebook, as an edit of revision 0 would.
    const { notebook } = memory;
    const saved = await patch({ notebook, opening: " Maren waits. ", revision: 0 });
    expect(memoryStateSchema.parse(await saved.json())).toMatchObject({
      enabled: true,
      notebook,
      opening: "Maren waits.",
      revision: 1,
    });
    const stale = await patch({ enabled: false, revision: 0 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "conflict", revision: 1 });
    expect((await patch({ enabled: false, revision: 1 })).status).toBe(200);

    stores.memory.setState(characterId, { enabled: true }, 2);
    const [id = ""] = seed(stores, characterId, 1);
    const pin = await patch({ pinned: true, revision: 0 }, `/api/memory/episodes/${id}`);
    expect(pin.status).toBe(200);
    expect((await read()).episodes).toMatchObject([{ id, pinned: true, revision: 1 }]);
    stores.memory.setState(characterId, { enabled: false }, 3);

    const forgotten = characterMemorySchema.parse(await (await forgetAll()).json());
    expect(forgotten).toMatchObject({
      state: { enabled: false, notebook: { situation: "", facts: [] }, opening: "", revision: 5 },
      episodes: [],
    });
    expect(await read()).toEqual(forgotten);
  });

  it("belong to one user and go with their character", async () => {
    const { app, stores, characterId, path } = setup([]);
    const [id = ""] = seed(stores, characterId, 1);
    stores.memory.setState(characterId, { notebook: memory.notebook }, 0);
    const as = (init: RequestInit) => ({
      ...init,
      headers: ownerHeaders({ "Remote-User": "someone" }),
    });
    expect((await app.request(path, as({}))).status).toBe(404);
    const foreign = `/api/memory/episodes/${id}`;
    expect((await app.request(foreign, as(requestJson("DELETE")))).status).toBe(404);
    expect(stores.memory.list(characterId)).toHaveLength(1);
    stores.characters.remove(characterId);
    expect(stores.memory.state(characterId)).toBeUndefined();
    expect(stores.memory.get(id)).toBeUndefined();
  });

  it("read a notebook from before the cast as one without people", async () => {
    const migrations = await mkdtemp(join(tmpdir(), "ephemera-pre-cast-"));
    onTestFinished(() => rm(migrations, { recursive: true, force: true }));
    const source = join(import.meta.dirname, "../drizzle");
    const journal = JSON.parse(await readFile(join(source, "meta/_journal.json"), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    // 0022 adds the cast.
    journal.entries = journal.entries.filter((entry) => entry.idx < 22);
    await mkdir(join(migrations, "meta"));
    await writeFile(join(migrations, "meta/_journal.json"), JSON.stringify(journal));
    for (const { tag } of journal.entries)
      await copyFile(join(source, `${tag}.sql`), join(migrations, `${tag}.sql`));
    const old = new Database(":memory:", { strict: true });
    migrateDatabase(old, migrations);
    const id = insertHistoricalCharacter(old, blankCard("Maren"));
    old
      .query(
        "INSERT INTO memory_notebooks (character_id, enabled, situation, relationships, facts, threads, revision, updated_at) VALUES (?, 1, 'At the pier.', '[]', '[\"The key is lost.\"]', '[]', 1, 1)",
      )
      .run(id);
    const upgraded = openUserDatabase(old.serialize());
    old.close();
    const { memory: book } = createStores(upgraded.db, createMemoryPortraitFiles());
    expect(book.state(id)?.notebook).toMatchObject({ facts: ["The key is lost."], cast: [] });
    upgraded.close();
  });
});

describe("a memory call", () => {
  it("stores the memory and the notebook, and nothing of what it read", async () => {
    const card: CharacterCard = {
      ...blankCard("Maren"),
      description: "{{char}} keeps the boathouse for {{user}}. canon-3b1f",
    };
    const { stores, characterId, remember, asking, lines, sent } = setup([answer(reply)], { card });
    const castContext = [{ anchor: { name: "Ilse", gender: "female", hair: "cast-95c2" } }];
    const body = asking({ castContext });
    const result = await written(remember(body));
    expect(result).toMatchObject({
      episode: { title: memory.title, turns: 2, seq: 0 },
      notebook: { enabled: true, notebook: memory.notebook, revision: 1 },
      // The new memory is held apart from the folded ones.
      recap: [],
    });
    expect(stores.memory.state(characterId)).toEqual(result.notebook);
    expect(stores.memory.list(characterId)).toEqual([result.episode]);
    const secrets = [SPAN_CANARY, "canon-3b1f", "cast-95c2"];
    for (const secret of secrets) expect(sent(0)).toContain(secret);
    const kept = JSON.stringify([result.notebook, result.episode, lines]);
    const receipts = result.accounting?.calls.map(({ id }) => id) ?? [];
    expect(receipts).toHaveLength(1);
    for (const secret of [...secrets, body.attempt, ...receipts])
      expect(kept).not.toContain(secret);
  });

  it("writes the persona as {{user}}, whatever name the story calls them by", async () => {
    const named = {
      ...reply,
      title: "Aria Lund at the boathouse",
      summary: "Aria and Maren checked the boathouse.",
      opening: "Location: The pier\nMaren waits beside Aria Lund.",
    };
    const { stores, remember, asking, sent } = setup([answer(named)]);
    const personaId = stores.personas.create({ name: "Aria Lund", description: "" }, randomUUID());
    const { episode, notebook } = await written(remember(asking({ personaId })));
    expect(sent(0)).toContain("Aria Lund");
    expect(episode).toMatchObject({
      title: "{{user}} at the boathouse",
      summary: "{{user}} and Maren checked the boathouse.",
    });
    expect(notebook.opening).toBe("> Location: The pier\n\nMaren waits beside {{user}}.");
  });

  it("is refused before the model is asked when it could not be kept or sent", async () => {
    const tiny = { ...catalogEntry("tiny"), context_window: MEMORY_LIMITS.replyReserve + 64 };
    const chat = setup([], { catalog: [tiny, catalogEntry("fake-model")] });
    const refused = async (extra: Record<string, unknown>) => {
      const response = await chat.remember(chat.asking(extra));
      return [response.status, await response.json()];
    };
    expect(await refused({ model: "tiny" })).toEqual([422, { error: "prompt_too_long" }]);
    const ids = seed(chat.stores, chat.characterId, RECAP_IDS);
    const full = { episodes: ids.slice(1), held: ids.slice(0, 1) };
    expect(await refused(full)).toEqual([409, { error: "too_many_chat_memories" }]);
    seed(chat.stores, chat.characterId, MEMORY_LIMITS.episodes - RECAP_IDS);
    expect(await refused({})).toEqual([409, { error: "too_many_memories" }]);
    chat.stores.memory.setState(chat.characterId, { enabled: false }, 0);
    expect(await refused({})).toEqual([409, { error: "memory_off" }]);
    expect(chat.calls()).toBe(0);
  });

  it("asks once more after an answer it cannot read, and logs only the class", async () => {
    const { remember, asking, calls, lines } = setup([unusable, answer(reply)]);
    expect((await written(remember(asking()))).episode.title).toBe(memory.title);
    expect(calls()).toBe(2);
    const logged = lines.map((line) => JSON.parse(line));
    expect(logged.find(({ event }) => event === "memory.remember.error")).toMatchObject({
      errorClass: "UnusableAnswer",
      attempt: 1,
    });
    expectNoCanary(...lines);
  });

  it("stores nothing when it fails, and the same attempt asks again", async () => {
    const { stores, characterId, remember, asking, calls, lines } = setup([
      failure,
      answer(reply),
      answer(reply),
    ]);
    const body = asking();
    const failed = async () => (await remember(body)).json();
    expect(await failed()).toMatchObject({ error: "memory_failed" });
    vi.spyOn(stores.memory, "remember").mockImplementationOnce(() => {
      throw new TypeError(BODY_CANARY);
    });
    expect(await failed()).toMatchObject({ error: "memory_failed" });
    expect(stores.memory.list(characterId)).toEqual([]);
    await written(remember(body));
    expect(stores.memory.list(characterId)).toHaveLength(1);
    expect(calls()).toBe(3);
    expectNoCanary(...lines);
  });

  it.each(["forgotten", "turned off and on"])(
    "stores nothing once the memory is %s during it",
    async (change) => {
      const chat = setup([answer(reply), answer({ opening: "Ashore." })], {
        before: async () => {
          if (change === "forgotten") return void (await chat.forgetAll());
          for (const enabled of [false, true]) {
            const revision = chat.stores.memory.state(chat.characterId)?.revision ?? 0;
            await chat.patch({ enabled, revision });
          }
        },
      });
      expect(await (await chat.remember(chat.asking())).json()).toMatchObject({
        error: "memory_off",
      });
      expect(chat.stores.memory.list(chat.characterId)).toEqual([]);
      // Nor does an opening written meanwhile come back.
      seed(chat.stores, chat.characterId, 1);
      expect(await (await chat.opening()).json()).toMatchObject({ error: "memory_off" });
    },
  );

  it("keeps the owner's edit made during it, and Forget goes back to that", async () => {
    const edit = { ...memory.notebook, situation: "The owner's words.", facts: ["Theirs."] };
    const chat = setup([answer(reply)], {
      before: () => {
        chat.stores.memory.setState(chat.characterId, { notebook: edit }, 0);
      },
    });
    const { episode, notebook, before } = await written(chat.remember(chat.asking()));
    expect(notebook.notebook).toMatchObject({
      situation: edit.situation,
      facts: [...edit.facts, ...memory.notebook.facts],
    });
    if (before === undefined) throw new Error("before");
    const left = { notebook: notebook.notebook, opening: notebook.opening };
    const forget = async (id: string) =>
      forgetEpisodeResponseSchema.parse(
        await (
          await chat.app.request(
            `/api/memory/episodes/${id}/forget`,
            postJson({ undo: { before, left } }),
          )
        ).json(),
      );
    expect(await forget(episode.id)).toMatchObject({ restored: true, state: { notebook: edit } });
    expect(chat.stores.memory.list(chat.characterId)).toEqual([]);
    // A notebook that says something else by now stays as it is.
    const [later = ""] = seed(chat.stores, chat.characterId, 1);
    expect(await forget(later)).toMatchObject({ restored: false, state: { notebook: edit } });
  });
});

describe("a memory call sent again", () => {
  const gated = (count: number) => {
    const gate = Promise.withResolvers<void>();
    onTestFinished(() => gate.resolve());
    const chat = setup(
      Array.from({ length: count }, () => answer(reply)),
      { before: (n) => (n === 1 ? gate.promise : undefined) },
    );
    return { ...chat, open: () => gate.resolve() };
  };

  it("gets the one memory it wrote, while the call runs and long after", async () => {
    const chat = gated(KEPT_ATTEMPTS + 2);
    const { stores, characterId, remember, calls } = chat;
    const body = chat.asking();
    const first = await remember(body);
    await until(() => calls() > 0);
    const repeat = await remember(body);
    // The request that started the call goes; the one waiting on it still gets its answer.
    await first.body?.cancel();
    chat.open();
    const result = await written(repeat);
    expect(await written(remember(body))).toEqual(result);
    // Enough later attempts evict the kept answer, as a restart would lose it.
    const other = stores.characters.create(blankCard("Ilse"));
    for (let index = 0; index <= KEPT_ATTEMPTS; index += 1)
      await (await remember(chat.asking({ characterId: other }))).text();
    const before = calls();
    expect((await written(remember(body))).episode).toEqual(result.episode);
    expect(calls()).toBe(before);
    expect(stores.memory.list(characterId)).toHaveLength(1);
    // Forgotten since, it is not written back.
    await chat.forgetAll();
    stores.memory.setState(characterId, { enabled: false }, 2);
    expect(await (await remember(body)).json()).toMatchObject({ error: "memory_off" });
  });

  it("waits its turn behind the character's other call, kept alive, and reads what that wrote", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => void vi.useRealTimers());
    const chat = gated(3);
    const first = await chat.remember(chat.asking());
    await until(() => chat.calls() > 0);
    const body = chat.asking();
    const [queued, twin, gone] = await Promise.all([
      chat.remember(body),
      chat.remember(body),
      chat.remember(chat.asking()),
    ]);
    // One whose tab closed while it waited holds nobody up.
    await gone?.body?.cancel();
    const reader = queued?.body?.getReader();
    const frame = reader?.read();
    await vi.advanceTimersByTimeAsync(KEEPALIVE_INTERVAL_MS);
    expect(new TextDecoder().decode((await frame)?.value)).toBe("\n");
    expect(chat.calls()).toBe(1);
    chat.open();
    await written(first);
    await written(twin as Response);
    expect(chat.sent(0)).not.toContain(memory.notebook.situation);
    expect(chat.sent(1)).toContain(memory.notebook.situation);
    expect(chat.calls()).toBe(2);
    expect(chat.stores.memory.list(chat.characterId)).toHaveLength(2);
  });
});

describe("the roll-up", () => {
  const PAST = MEMORY_LIMITS.recapCount + 1;
  const half = Math.floor(PAST / 2);

  it("merges the chat's oldest folded memories into a chapter, never the held ones", async () => {
    const chat = setup([answer(reply), answer(chapter)]);
    const { stores, characterId, sent } = chat;
    const folded = seed(stores, characterId, PAST);
    const [held = ""] = seed(stores, characterId, 1, { ...memory, summary: "Held scene." });
    const body = chat.asking({ episodes: [randomUUID(), ...folded], held: [held] });
    const result = await written(chat.remember(body));
    expect(sent(0)).toContain("Held scene.");
    expect(result.chapter).toMatchObject({ kind: "chapter", title: chapter.title });
    expect(result.recap).toEqual([result.chapter?.id, ...folded.slice(half)]);
    expect(membersOf(stores, characterId, result.chapter?.id)).toEqual(folded.slice(0, half));
    expect(result.accounting?.calls.map(({ purpose }) => purpose)).toEqual([
      "memory.remember",
      "memory.chapter",
    ]);
    expect(await written(chat.remember(body))).toEqual(result);
  });

  it("condenses the story before the chat as far as the window holds it, outside the recap", async () => {
    const small = { ...catalogEntry("small"), context_window: 16_000 };
    const chat = setup([answer(reply), answer(chapter)], { catalog: [small] });
    const summary = Array.from({ length: 300 }, (_, i) => `w${i}x`).join(" ");
    const before = seed(chat.stores, chat.characterId, PAST, { ...memory, summary });
    const result = await written(chat.remember(chat.asking({ model: "small" })));
    expect(result.recap).toEqual([]);
    const members = membersOf(chat.stores, chat.characterId, result.chapter?.id);
    expect(members.length).toBeGreaterThanOrEqual(2);
    expect(members.length).toBeLessThan(half);
    expect(members).toEqual(before.slice(0, members.length));
  });

  it("asks a chapter past its room to compress once, then cuts it", async () => {
    const long = { ...chapter, summary: "storm ".repeat(1_000) };
    const chat = setup([answer(reply), answer(long), answer(long)]);
    const episodes = seed(chat.stores, chat.characterId, PAST);
    const result = await written(chat.remember(chat.asking({ episodes })));
    expect(chat.calls()).toBe(3);
    expect(result.chapter?.summary.length).toBeLessThanOrEqual(MEMORY_LIMITS.chapterSummary);
    expect(result.chapter?.summary.endsWith("storm")).toBe(true);
  });

  it.each([
    ["the model fails", failure, () => {}],
    [
      "a member was edited meanwhile",
      answer(chapter),
      (stores: Stores, [id = ""]: string[]) =>
        void stores.memory.update(id, { title: "Edited" }, 0),
    ],
    [
      "the store throws",
      answer(chapter),
      (stores: Stores) =>
        void vi.spyOn(stores.memory, "chapter").mockImplementationOnce(() => {
          throw new TypeError(BODY_CANARY);
        }),
    ],
  ])("leaves the memory written, and no chapter, when %s", async (_, turn, during) => {
    let episodes: string[] = [];
    const chat = setup([answer(reply), turn, turn], {
      before: (n) => (n === 2 ? during(chat.stores, episodes) : undefined),
    });
    episodes = seed(chat.stores, chat.characterId, PAST);
    const body = chat.asking({ episodes });
    const result = await written(chat.remember(body));
    expect(result.chapter).toBeUndefined();
    expect(result.recap).toEqual(episodes);
    const book = chat.stores.memory.list(chat.characterId);
    expect(book).toHaveLength(PAST + 1);
    expect(book.every(({ chapterId }) => chapterId === null)).toBe(true);
    const calls = chat.calls();
    expect((await written(chat.remember(body))).episode).toEqual(result.episode);
    expect(chat.calls()).toBe(calls);
    expectNoCanary(...chat.lines);
  });
});

describe("the opening call", () => {
  it("writes the next chat's opening from what is remembered, and stores nothing", async () => {
    const chat = setup([answer({ opening: "Location: The pier\nMaren waits beside Aria." })]);
    const { stores, characterId, sent } = chat;
    merge(stores, characterId, seed(stores, characterId, 2), "The first winter");
    stores.memory.setState(characterId, { notebook: memory.notebook }, 0);
    const personaId = stores.personas.create({ name: "Aria", description: "" }, randomUUID());
    const before = await chat.read();
    const response = await chat.opening({ personaId, model: "fake-model" });
    expect(await response.json()).toMatchObject({
      opening: "> Location: The pier\n\nMaren waits beside {{user}}.",
      accounting: { calls: [{ purpose: "memory.opening" }] },
    });
    expect(await chat.read()).toEqual(before);
    expect(sent(0)).toContain(memory.notebook.situation);
    // The chapter tells its members.
    expect(sent(0)).toContain("The first winter");
    expect(sent(0)).not.toContain("Episode 0");
    for (const line of chat.lines) expect(line).not.toContain("Maren waits");
  });

  it("asks nothing with nothing remembered, or with memory off", async () => {
    const chat = setup([]);
    const refused = async () => (await chat.opening()).json();
    expect(await refused()).toEqual({ error: "nothing_to_remember" });
    seed(chat.stores, chat.characterId, 1);
    chat.stores.memory.setState(chat.characterId, { enabled: false }, 0);
    expect(await refused()).toEqual({ error: "memory_off" });
    expect(chat.calls()).toBe(0);
  });
});

describe("memory in the prompt", () => {
  const window = 8_192;
  const budget = promptBudget(window, replyReserve(null, window));
  /** A turn of about `tokens` tokens, marked so a test finds it. */
  const long = (mark: string, tokens: number) => `${mark}${" wave".repeat(tokens)}`;

  /** The prompt of a chat of `contents`, user first, and the parts of it that tell of memory. */
  async function preview(
    { app, characterId }: Pick<ReturnType<typeof setup>, "app" | "characterId">,
    contents: string[],
    memoryState?: Partial<ChatMemoryState>,
    extra: Record<string, unknown> = {},
  ) {
    const response = await app.request(
      "/api/chat/preview",
      postJson({
        model: "fake-model",
        clock: CLOCK,
        pickSeed: PICK_SEED,
        characterId,
        messages: contents.map((content, at) => ({
          role: at % 2 === 0 ? "user" : "assistant",
          content,
        })),
        ...(memoryState && {
          memoryState: { recap: [], foldedUsers: 0, continued: false, ...memoryState },
        }),
        ...extra,
      }),
    );
    const { prompt } = (await response.json()) as { prompt: unknown };
    const parsed = inspectedPromptSchema.parse(prompt);
    const part = (name: string) =>
      parsed.messages.find(({ source }) => source.kind === "memory" && source.part === name);
    return {
      prompt: parsed,
      text: parsed.messages.map(({ content }) => content).join("\n"),
      story: part("story")?.content,
      recalled: part("recalled"),
    };
  }
  /** A chat in a small window. */
  const small = (options: Parameters<typeof setup>[1] = {}) => {
    const chat = setup([], options);
    chat.stores.settings.update({ contextLimits: { "fake-model": window } });
    return chat;
  };

  it("is told while memory is on and the chat carries it, and never otherwise", async () => {
    const chat = setup([]);
    const [recap = ""] = seed(chat.stores, chat.characterId, 1);
    const told = async (state?: Partial<ChatMemoryState>) =>
      (await preview(chat, ["Hello."], state)).story;
    expect(await told({ recap: [recap] })).toContain("Episode 0");
    expect(await told()).toBeUndefined();
    chat.stores.memory.setState(chat.characterId, { enabled: false }, 0);
    expect(await told({ recap: [recap] })).toBeUndefined();
  });

  it("sends held turns whole while they fit, their memory neither told nor recalled", async () => {
    const chat = small();
    const { stores, characterId } = chat;
    const [told = "", heldId = "", ...buried] = seed(stores, characterId, 4);
    merge(stores, characterId, buried, "The first winter");
    const { prompt, text, story, recalled } = await preview(
      chat,
      ["held-one", "held-two", "Back to the boathouse."],
      { recap: [told], held: [{ id: heldId, turns: 2 }] },
    );
    expect(prompt.memoryFold).toBeUndefined();
    expect(text).toContain("held-one");
    expect(story).toContain("Episode 0");
    expect(story).toContain("The first winter");
    expect(text).not.toContain("Episode 1");
    expect(recalled?.content).toContain("Episode 2");
  });

  it("folds the oldest held turns once the window fills, with every count and draw kept", async () => {
    const entry = (overrides: Partial<LorebookEntry>): LorebookEntry => ({
      keys: [],
      content: "Lore.",
      enabled: true,
      insertionOrder: 100,
      useRegex: false,
      ...overrides,
    });
    const entries = [
      entry({ keys: ["lantern"], settings: { sticky: 20 } }),
      entry({ constant: true, settings: { delay: 9 } }),
      entry({ constant: true, settings: { useProbability: true, probability: 50 } }),
    ];
    // Every draw hits the chance unless one is queued: a fold must not draw again.
    const draws: number[] = [];
    const chat = small({
      card: { ...blankCard("Maren"), lorebook: { entries } },
      random: () => draws.shift() ?? 0.1,
    });
    const { characterId } = chat;
    const first = await preview(chat, ["The lantern."], {});
    const digest = first.prompt.lorebookState?.effects[0]?.digest;
    const [id = ""] = seed(chat.stores, characterId, 1);
    const [early, late] = [randomUUID(), randomUUID()];
    const turns = Array.from({ length: 8 }, (_, at) => long(`turn-${at}:`, 300));
    draws.push(0.9);
    const { prompt, text, story } = await preview(
      chat,
      [...turns, "Now."],
      { held: [{ id, turns: 4 }] },
      {
        lorebookState: { characterId, effects: [{ index: 0, digest, start: 1 }] },
        eventsState: {
          characterId,
          fired: [
            { id: early, start: 1 },
            { id: late, start: 6 },
          ],
        },
      },
    );
    expect(prompt.memoryFold).toEqual({ spans: 1, turns: 4 });
    expect(prompt.history).toEqual({ sent: 5, total: 5 });
    expect(text).not.toContain("turn-3:");
    expect(text).toContain("turn-4:");
    expect(story).toContain("Episode 0");
    // What started inside the fold goes on from before the first turn left.
    expect(prompt.lorebookState?.effects).toEqual([{ index: 0, digest, start: -3 }]);
    expect(prompt.eventsState?.fired).toEqual([
      { id: early, start: -3, foldedReplies: 1 },
      { id: late, start: 2 },
    ]);
    expect(prompt.lorebook?.entries.map(({ status }) => status)).toEqual([
      "sent",
      "sent",
      "chanceMissed",
    ]);
  });

  it("folds before it leaves recall out, and leaves recall out before the prompt overflows", async () => {
    const chat = small();
    const { stores, characterId } = chat;
    const [told = "", heldId = "", ...buried] = seed(stores, characterId, 4);
    merge(stores, characterId, buried);
    const cue = " Back to the boathouse.";
    const { prompt, recalled } = await preview(chat, [cue], { recap: [told, heldId] });
    const tokens = recalled?.tokens ?? 0;
    expect(tokens).toBeGreaterThan(4);
    // Past the budget by less than half of what the recalled block takes.
    let words = budget - prompt.estimate + Math.floor(tokens / 2);
    const most = words;
    while (countText(" wave".repeat(words) + cue) - countText(cue) > most) words -= 1;
    const large = await preview(chat, ["held-one", "held-two", long("", words) + cue], {
      recap: [told],
      held: [{ id: heldId, turns: 2 }],
    });
    expect(large.prompt.memoryFold).toEqual({ spans: 1, turns: 2 });
    expect(large.recalled).toBeUndefined();
    expect(large.story).toContain("Episode 1");
    expect(large.prompt.estimate).toBeLessThanOrEqual(budget);
  });
});
