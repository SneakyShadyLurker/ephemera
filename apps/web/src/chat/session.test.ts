import {
  blankCard,
  type CharacterMemory,
  DEFAULT_SETTINGS,
  defaultSamplerPreset,
  type Settings,
  type StoredCharacter,
} from "@ephemera/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { modelsQuery } from "../api.ts";
import { queryClient } from "../app/query.ts";
import { characterQuery } from "../characters/queries.ts";
import { MEMORY_KEY, memoryQuery } from "../memory/queries.ts";
import { presetQuery } from "../presets/queries.ts";
import { settingsQuery } from "../settings/settings.ts";
import { waitFor } from "../testing.ts";
import { chatStore, chatSubject, greetingSubject, memoryChanged } from "./session.ts";
import { NO_MEMORY, type Selection } from "./store.ts";

/** Synthetic ids and values only. */
const CHARACTER = "55555555-5555-4555-8555-555555555555";
const SAMPLER = "33333333-3333-4333-8333-333333333333";
const [E1, E2] = ["6b2f3c4d-5e6f-4a71-8b2c-3d4e5f6a7b8c", "7c3a4d5e-6f7a-4b82-9c3d-4e5f6a7b8c9d"];
const characterKey = characterQuery(CHARACTER).queryKey;
const samplerKey = presetQuery("sampler", SAMPLER).queryKey;

const stamps = { revision: 0, createdAt: 0, updatedAt: 0 };
const character = (name: string): StoredCharacter => ({
  id: CHARACTER,
  card: blankCard(name),
  portrait: null,
  ...stamps,
});
const sampler = (maxOutputTokens: number) => {
  const preset = defaultSamplerPreset("Short replies");
  return { id: SAMPLER, ...preset, values: { ...preset.values, maxOutputTokens }, ...stamps };
};
const models = (contextWindow: number) => [
  { id: "model-a", contextWindow, outputLimit: null, reasoning: null, images: null },
];
const selection = (change: Partial<Selection> = {}): Selection => ({
  model: "model-a",
  samplerPresetId: null,
  promptPresetId: null,
  characterId: null,
  personaId: null,
  reasoning: null,
  reasoningEffort: null,
  ...change,
});
/** The tab's settings, as loaded. */
const settle = (change: Partial<Settings> = {}) =>
  queryClient.setQueryData(settingsQuery.queryKey, { ...DEFAULT_SETTINGS, ...change });
const cacheModels = (contextWindow: number, updatedAt = Date.now()) =>
  queryClient.setQueryData(modelsQuery.queryKey, models(contextWindow), { updatedAt });

beforeEach(() => {
  queryClient.clear();
  settle();
  cacheModels(8_192);
});

afterEach(() => {
  chatStore.getState().clear();
  vi.unstubAllGlobals();
});

describe("what an action's macros read", () => {
  it("is the catalog's window and the preset's reply length, refreshed once out of date", async () => {
    cacheModels(8_192, Date.now() - 10 * 60_000);
    queryClient.setQueryData(samplerKey, sampler(500));
    const fetched = vi.fn(async () => Response.json({ models: models(16_384) }));
    vi.stubGlobal("fetch", fetched);
    expect(await chatSubject(selection({ samplerPresetId: SAMPLER }))).toMatchObject({
      ok: true,
      subject: { runtime: { model: "model-a", window: 16_384, reserve: 500 } },
    });
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("needs a known window, the catalog's or the owner's; a greeting fills without one", async () => {
    const unlisted = selection({ model: "model-b" });
    expect(await chatSubject(unlisted)).toEqual({ ok: false, reason: "context_window_unknown" });
    expect(await greetingSubject(unlisted)).toMatchObject({ ok: true });
    settle({ contextWindows: { "model-b": 2_048 } });
    expect(await chatSubject(unlisted)).toMatchObject({
      ok: true,
      subject: { runtime: { window: 2_048 } },
    });
  });

  it("is refused when a chosen preset does not load, and read once it does", async () => {
    queryClient.setQueryDefaults(samplerKey, { retryDelay: 0 });
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    expect(await greetingSubject(selection({ samplerPresetId: SAMPLER }))).toEqual({ ok: false });
    vi.stubGlobal("fetch", async () => Response.json({ preset: sampler(600) }));
    expect(await greetingSubject(selection({ samplerPresetId: SAMPLER }))).toMatchObject({
      ok: true,
      subject: { runtime: { reserve: 600 } },
    });
    queryClient.setQueryDefaults(samplerKey, {});
  });

  it("is out of date when something it read was saved while the rest loaded", async () => {
    queryClient.setQueryData(characterKey, character("Old"));
    const answer = Promise.withResolvers<Response>();
    const asked = vi.fn(() => answer.promise);
    vi.stubGlobal("fetch", asked);
    const chosen = selection({ characterId: CHARACTER, samplerPresetId: SAMPLER });
    const loading = chatSubject(chosen);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve));
    queryClient.setQueryData(characterKey, character("New"));
    answer.resolve(Response.json({ preset: sampler(500) }));
    expect(await loading).toEqual({ ok: false, reason: "changed" });
    expect(await chatSubject(chosen)).toMatchObject({
      ok: true,
      subject: { character: { name: "New" } },
    });
  });
});

describe("the chosen character's memory", () => {
  const stored = (ids: string[], change: { enabled?: boolean; revision?: number } = {}) =>
    ({
      state: {
        enabled: true,
        notebook: { situation: "", relationships: [], facts: [], threads: [], cast: [] },
        opening: "",
        revision: 1,
        updatedAt: 0,
        ...change,
      },
      episodes: ids.map((id, seq) => ({
        id,
        characterId: CHARACTER,
        seq,
        kind: "episode" as const,
        title: `Memory ${seq}`,
        summary: "What happened.",
        cues: [],
        pinned: false,
        turns: 2,
        chapterId: null,
        revision: 0,
        createdAt: 0,
        updatedAt: 0,
      })),
    }) satisfies CharacterMemory;

  /** The server: the memory answers as `memory` says; each preview's body is kept. */
  function server(memory: () => Response | Promise<Response>) {
    const previews: { memoryState?: unknown }[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/chat/preview")) {
        previews.push(JSON.parse(String(init?.body)));
        return new Response(null, { status: 503 });
      }
      return memory();
    });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    queryClient.setQueryData(characterKey, character("Mira"));
    settle({ model: "model-a", characterId: CHARACTER });
    return async () => {
      await chatStore.getState().requestPreview();
      return previews.at(-1);
    };
  }
  const loaded = (memory: CharacterMemory) =>
    waitFor(() => expect(queryClient.getQueryData(MEMORY_KEY(CHARACTER))).toEqual(memory));
  const reload = () => queryClient.query({ ...memoryQuery(CHARACTER), staleTime: 0 });
  /** Two memories folded the chat, the second from message 4 to 8. */
  const fold = () =>
    chatStore.setState({
      memory: {
        ...NO_MEMORY,
        horizon: 8,
        recap: [E1, E2],
        foldedLatest: { id: E2, title: "Memory 1", from: 4 },
      },
    });

  it("goes with a request only once it loaded and is on", async () => {
    const answer = Promise.withResolvers<Response>();
    const preview = server(() => answer.promise);
    expect(await preview()).not.toHaveProperty("memoryState");
    answer.resolve(Response.json(stored([], { enabled: false })));
    await loaded(stored([], { enabled: false }));
    expect(await preview()).not.toHaveProperty("memoryState");
    // A character without a notebook row remembers.
    queryClient.setQueryData(MEMORY_KEY(CHARACTER), { state: null, episodes: [] });
    expect(await preview()).toMatchObject({ memoryState: { recap: [], held: [] } });
  });

  it("deleted elsewhere, unfolds the chat as far as it told it, or whole", async () => {
    let memory = stored([E1, E2]);
    server(() => Response.json(memory));
    await loaded(memory);
    fold();
    memory = stored([E1]);
    await reload();
    expect(chatStore.getState().memory).toMatchObject({ horizon: 4, recap: [E1] });
    memory = stored([]);
    await reload();
    expect(chatStore.getState().memory).toEqual(NO_MEMORY);
  });

  it("reads as off once its character was deleted elsewhere", async () => {
    let gone = false;
    const preview = server(() =>
      gone
        ? Response.json({ error: "not_found" }, { status: 404 })
        : Response.json(stored([E1, E2])),
    );
    await loaded(stored([E1, E2]));
    fold();
    gone = true;
    await expect(reload()).rejects.toThrow("not_found");
    expect(chatStore.getState().memory).toEqual(NO_MEMORY);
    expect(await preview()).not.toHaveProperty("memoryState");
  });

  it("takes the notebook a landed memory left only over an older one", () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const revision = () =>
      queryClient.getQueryData<CharacterMemory>(MEMORY_KEY(CHARACTER))?.state?.revision;
    queryClient.setQueryData(MEMORY_KEY(CHARACTER), stored([E1]));
    memoryChanged(CHARACTER, stored([], { revision: 3 }).state);
    expect(revision()).toBe(3);
    memoryChanged(CHARACTER, stored([], { revision: 2 }).state);
    expect(revision()).toBe(3);
  });
});
