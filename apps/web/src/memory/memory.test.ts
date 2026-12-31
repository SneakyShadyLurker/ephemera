import {
  DEFAULT_SETTINGS,
  episodeFieldsSchema,
  MEMORY_LIMITS,
  memoryStateOf,
  type StoredEpisode,
} from "@ephemera/core";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { reloadMemory } from "./EpisodeEditor.tsx";
import { failureNote, openingFailureNote } from "./failure.ts";
import {
  type BookRow,
  bookRows,
  cueProblem,
  openingRequestFor,
  openingWriteAfter,
  setMemoryOn,
} from "./memory.ts";
import { saveNotebook } from "./Notebook.tsx";
import { MEMORY_KEY, saveMemoryState } from "./queries.ts";

vi.mock("./queries.ts", async (original) => ({
  ...(await original<typeof import("./queries.ts")>()),
  saveMemoryState: vi.fn(),
  refreshMemory: vi.fn(async () => {}),
}));

const CHARACTER = "5a1e2b3c-4d5e-4f60-8a1b-2c3d4e5f6a7b";
const STATE = { ...memoryStateOf(null), revision: 3 };

afterEach(() => {
  vi.mocked(saveMemoryState).mockReset();
  vi.unstubAllGlobals();
});

it("the switch says off again against the revision another tab left", async () => {
  const off = { ...STATE, enabled: false, revision: 6 };
  vi.mocked(saveMemoryState)
    .mockResolvedValueOnce({ ok: false, reason: "conflict", revision: 5 })
    .mockResolvedValueOnce({ ok: true, saved: off });
  const client = new QueryClient();
  expect((await setMemoryOn(client, CHARACTER, false, STATE)).ok).toBe(true);
  expect(vi.mocked(saveMemoryState).mock.calls).toEqual([
    [CHARACTER, { enabled: false }, 3],
    [CHARACTER, { enabled: false }, 5],
  ]);
  expect(client.getQueryData(MEMORY_KEY(CHARACTER))).toEqual({ state: off, episodes: [] });
});

it("a notebook save sends the whole row, the edit over what was saved last", async () => {
  vi.mocked(saveMemoryState).mockResolvedValue({ ok: true, saved: STATE });
  const base = {
    notebook: { ...STATE.notebook, situation: "Mira waits.", facts: ["The ferryman owes Mira."] },
    opening: "Mira waits by the ferry.",
  };
  await saveNotebook(CHARACTER, base, { name: "Mira crossed." }, 3);
  await saveNotebook(CHARACTER, base, { opening: "" }, 4);
  expect(vi.mocked(saveMemoryState).mock.calls).toEqual([
    [CHARACTER, { ...base, notebook: { ...base.notebook, situation: "Mira crossed." } }, 3],
    [CHARACTER, { ...base, opening: "" }, 4],
  ]);
});

it("a conflict's Reload that fails leaves the memory, and so the unsaved fields, as they were", async () => {
  const book = { state: STATE, episodes: [] };
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  client.setQueryData(MEMORY_KEY(CHARACTER), { state: null, episodes: [] });
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
  expect(await reloadMemory(client, CHARACTER)).toEqual({ isSuccess: false });
  expect(client.getQueryData(MEMORY_KEY(CHARACTER))).toEqual({ state: null, episodes: [] });
  vi.stubGlobal("fetch", async () => Response.json(book));
  expect(await reloadMemory(client, CHARACTER)).toEqual({ isSuccess: true });
  expect(client.getQueryData(MEMORY_KEY(CHARACTER))).toEqual(book);
});

it("the book nests a chapter in a later one, and frees a member whose chapter is gone", () => {
  const memory = (seq: number, chapter?: number) =>
    ({
      id: `m${seq}`,
      seq,
      chapterId: chapter === undefined ? null : `m${chapter}`,
    }) as StoredEpisode;
  const told = (rows: BookRow[]): unknown[] =>
    rows.map(({ episode, members }) =>
      members.length === 0 ? episode.seq : [episode.seq, told(members)],
    );
  const book = [memory(0, 2), memory(1, 2), memory(2, 5), memory(3, 5), memory(4), memory(5)];
  expect(told(bookRows(book))).toEqual([[5, [[2, [0, 1]], 3]], 4]);
  expect(told(bookRows([memory(0, 9), memory(1)]))).toEqual([1, 0]);
});

it("the editor names a problem with the cues exactly when core would refuse them", () => {
  const long = "x".repeat(MEMORY_LIMITS.cue + 1);
  const many = Array.from({ length: MEMORY_LIMITS.cues + 1 }, (_, at) => `Cue ${at}`);
  for (const cues of [[], ["Mira"], many.slice(1), [long], many])
    expect(cueProblem(cues) === null).toBe(episodeFieldsSchema.shape.cues.safeParse(cues).success);
});

it("a failed call says whether the memory may have been written, and the way out", () => {
  for (const reason of ["unreachable", "signed_out"] as const) {
    const { text, action } = failureNote(reason);
    expect(text).toMatch(/^Could not confirm .* stay read-only until confirmed/);
    expect(action).toBe("retry");
  }
  expect(failureNote("memory_failed")).toMatchObject({
    text: expect.stringMatching(/^The memory was not written/),
    action: "retry",
  });
  expect(failureNote("prompt_too_long").action).toBe("settings");
  expect(failureNote("too_many_memories").action).toBe("memory");
  expect(openingFailureNote("nothing_to_remember").action).toBeNull();
});

it("Regenerate asks the memory model and its effort, else the reply's model", () => {
  const settings = { ...DEFAULT_SETTINGS, model: "reply-model" };
  expect(openingRequestFor(DEFAULT_SETTINGS)).toBeNull();
  expect(openingRequestFor(settings)).toEqual({ model: "reply-model" });
  const memoryModel = { memoryModel: "memory-model", memoryReasoning: "low" as const };
  expect(openingRequestFor({ ...settings, ...memoryModel, personaId: CHARACTER })).toEqual({
    model: "memory-model",
    reasoning: "low",
    personaId: CHARACTER,
  });
});

it("Regenerate offers Undo until the next edit, and drops an answer that comes too late", () => {
  const written = { type: "written", previous: "Before." } as const;
  const done = openingWriteAfter({ kind: "writing" }, written);
  expect(done).toEqual({ kind: "done", previous: "Before." });
  expect(openingWriteAfter(done, { type: "edited" })).toEqual({ kind: "idle" });
  const stopped = openingWriteAfter({ kind: "writing" }, { type: "stopped" });
  expect(openingWriteAfter(stopped, written)).toEqual({ kind: "idle" });
});
