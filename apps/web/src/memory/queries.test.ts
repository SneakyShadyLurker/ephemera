import {
  type MemoryState,
  memoryStateOf,
  type RememberRequest,
  type StoredEpisode,
} from "@ephemera/core";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { charactersQuery } from "../characters/queries.ts";
import { tick } from "../testing.ts";
import {
  dropEpisode,
  memoryOnIn,
  memoryQuery,
  publishMemoryState,
  refreshMemory,
  remember,
  writeOpening,
} from "./queries.ts";

const CHARACTER = "5a1e2b3c-4d5e-4f60-8a1b-2c3d4e5f6a7b";
const EPISODE: StoredEpisode = {
  id: "7c3a4d5e-6f7a-4b82-9c3d-4e5f6a7b8c9d",
  characterId: CHARACTER,
  seq: 0,
  kind: "episode",
  title: "The crossing",
  summary: "They crossed.",
  cues: [],
  pinned: false,
  turns: 2,
  chapterId: null,
  revision: 0,
  createdAt: 0,
  updatedAt: 0,
};
const row = (revision: number): MemoryState => ({ ...memoryStateOf(null), revision });

afterEach(() => vi.unstubAllGlobals());

const answering = (response: () => Response | Promise<Response>) =>
  vi.stubGlobal("fetch", async () => response());
/** An answer sent once the model was asked: blank lines keep the connection, then the JSON. */
const streamed = (value: unknown) => () => new Response(`\n\n${JSON.stringify(value)}`);

describe("a memory call", () => {
  const REQUEST: RememberRequest = {
    characterId: CHARACTER,
    model: "model-a",
    turns: [{ role: "user", content: "a" }],
    episodes: [],
    held: [],
    attempt: "6b2f3c4d-5e6f-4a71-8b2c-3d4e5f6a7b8c",
  };
  const call = () => remember(REQUEST, new AbortController().signal);

  it("reads the memory after its blank lines", async () => {
    const response = { episode: EPISODE, notebook: row(1), recap: [] };
    answering(streamed(response));
    expect(await call()).toEqual({ ok: true, response });
  });

  it.each([
    [
      "before the call",
      () => Response.json({ error: "memory_off" }, { status: 409 }),
      "memory_off",
    ],
    ["after it", streamed({ error: "memory_failed" }), "memory_failed"],
    ["at the deadline", streamed({ error: "request_timeout" }), "timeout"],
  ])("was refused %s: a retry is a new attempt", async (_, response, reason) => {
    answering(response);
    expect(await call()).toEqual({ ok: false, reason, lost: false });
  });

  it.each([
    ["never came", () => Promise.reject(new TypeError("offline"))],
    ["came from a proxy", () => new Response("<html>Bad gateway</html>", { status: 502 })],
    ["was cut off", () => new Response('\n\n{"episode"')],
  ])("lost an answer that %s: a retry sends the same attempt", async (_, response) => {
    answering(response);
    expect(await call()).toEqual({ ok: false, reason: "unreachable", lost: true });
  });
});

it("an opening call answers the opening, or why there is none", async () => {
  const call = () => writeOpening(CHARACTER, { model: "m" }, new AbortController().signal);
  answering(streamed({ opening: "{{user}} waits." }));
  expect(await call()).toEqual({ ok: true, opening: "{{user}} waits." });
  answering(streamed({ error: "nothing_to_remember" }));
  expect(await call()).toEqual({ ok: false, reason: "nothing_to_remember" });
});

describe("a character's memory", () => {
  const { queryKey } = memoryQuery(CHARACTER);

  it("reads as on without a notebook, and never for a character that is gone", async () => {
    const client = new QueryClient();
    answering(() => Response.json({ state: null, episodes: [] }));
    await client.query(memoryQuery(CHARACTER));
    expect(memoryOnIn(client.getQueryState(queryKey))).toBe(true);
    answering(() => Response.json({ error: "not_found" }, { status: 404 }));
    await expect(client.query({ ...memoryQuery(CHARACTER), staleTime: 0 })).rejects.toThrow();
    expect(memoryOnIn(client.getQueryState(queryKey))).toBe(false);
  });

  it("reloads with the character list, also for a screen that opens as another one closes", async () => {
    const client = new QueryClient();
    const fresh = { state: row(1), episodes: [] };
    client.setQueryData(queryKey, { state: null, episodes: [] });
    client.setQueryData(charactersQuery.queryKey, []);
    let reads = 0;
    vi.stubGlobal("fetch", (_input: unknown, init?: RequestInit) => {
      reads += 1;
      if (reads > 1) return Promise.resolve(Response.json(fresh));
      // The first reload is still on its way when its screen closes.
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    });
    const screen = () =>
      new QueryObserver(client, {
        ...memoryQuery(CHARACTER),
        staleTime: Number.POSITIVE_INFINITY,
        refetchOnMount: false,
      }).subscribe(() => {});
    const closeChat = screen();
    const refreshed = refreshMemory(client, CHARACTER);
    await vi.waitFor(() => expect(reads).toBe(1));
    closeChat();
    const closeMemory = screen();
    await refreshed;
    expect(client.getQueryData(queryKey)).toEqual(fresh);
    expect(client.getQueryState(charactersQuery.queryKey)?.isInvalidated).toBe(true);
    closeMemory();
    client.clear();
  });

  /** A client whose reload, under way since before the change, never answers. */
  function reloading(state: MemoryState | null, episodes: StoredEpisode[]) {
    answering(() => new Promise<Response>(() => {}));
    const client = new QueryClient();
    client.setQueryData(queryKey, { state, episodes });
    void client.fetchQuery({ ...memoryQuery(CHARACTER), staleTime: 0 }).catch(() => undefined);
    return { client, held: () => client.getQueryData(queryKey) };
  }

  it("takes a memory just written at once, and never over a newer row", async () => {
    const { client, held } = reloading(row(1), []);
    void publishMemoryState(client, CHARACTER, row(2), EPISODE);
    expect(held()).toEqual({ state: row(2), episodes: [EPISODE] });
    await tick();
    expect(held()).toEqual({ state: row(2), episodes: [EPISODE] });
    client.setQueryData(queryKey, { state: row(4), episodes: [EPISODE] });
    void publishMemoryState(client, CHARACTER, row(3), EPISODE);
    expect(held()).toEqual({ state: row(4), episodes: [EPISODE] });
    client.clear();
  });

  it("lets a forgotten chapter go at once, freeing what it held", async () => {
    const chapter = { ...EPISODE, id: crypto.randomUUID(), kind: "chapter" as const };
    const { client, held } = reloading(null, [{ ...EPISODE, chapterId: chapter.id }, chapter]);
    void dropEpisode(client, CHARACTER, chapter.id);
    await tick();
    expect(held()).toEqual({ state: null, episodes: [EPISODE] });
    client.clear();
  });
});
