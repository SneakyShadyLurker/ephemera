import { describe, expect, it } from "vitest";
import { generateRequestSchema } from "../chat.ts";
import { estimateTokens } from "../tokens.ts";
import { foldToFit } from "./fold.ts";
import { MEMORY_LIMITS } from "./limits.ts";
import {
  emptyNotebook,
  memoryStatePatchRequestSchema,
  memoryStateSchema,
  type StoredEpisode,
} from "./memory.ts";
import { rememberMessage, transcriptLines } from "./prompt.ts";
import { fitRecall, rankRecall } from "./recall.ts";
import {
  bookStory,
  chapterRoom,
  fitChapterMembers,
  latestStory,
  notebookRoom,
  previousEpisodes,
  recapAfter,
  recapBudget,
  reconcileRecap,
  rollupDue,
  storyBefore,
} from "./recap.ts";
import { MAX_FOLDED_TURNS, RECAP_IDS } from "./state.ts";

const L = MEMORY_LIMITS;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const episode = (seq: number, overrides: Partial<StoredEpisode> = {}): StoredEpisode => ({
  id: id(seq),
  characterId: id(999),
  seq,
  kind: "episode",
  title: `Episode ${seq}`,
  summary: `What happened in scene ${seq}.`,
  cues: [],
  pinned: false,
  turns: 6,
  chapterId: null,
  revision: 0,
  createdAt: seq,
  updatedAt: seq,
  ...overrides,
});
const chapter = (seq: number, overrides: Partial<StoredEpisode> = {}) =>
  episode(seq, { kind: "chapter", ...overrides });
const seqOf = (episodes: readonly StoredEpisode[]) => episodes.map((stored) => stored.seq);
const seqs = (from: number, count: number) => Array.from({ length: count }, (_, at) => from + at);

describe("what a request says of the chat's memories", () => {
  const messages = ["One.", "Two."].map((content) => ({ role: "user", content }));
  const accepted = (memoryState: object) =>
    generateRequestSchema.safeParse({
      model: "m",
      clock: { now: 0, timeZone: "UTC" },
      pickSeed: 0,
      messages,
      memoryState: { recap: [], foldedUsers: 0, continued: false, ...memoryState },
    }).success;
  const recap = seqs(0, RECAP_IDS).map(id);

  it.each([
    ["more folded turns than a request sends", { folded: 5_000, foldedUsers: 2_000 }, true],
    ["held turns among its messages", { held: [{ id: id(1), turns: 2 }] }, true],
    ["more held turns than messages", { held: [{ id: id(1), turns: 3 }] }, false],
    ["more memories than a chat holds", { recap, held: [{ id: id(999), turns: 1 }] }, false],
    ["more folded users than turns", { folded: 1, foldedUsers: 2 }, false],
    ["endless folded turns", { folded: MAX_FOLDED_TURNS + 1 }, false],
  ])("%s", (_, state, expected) => {
    expect(accepted(state)).toBe(expected);
  });
});

it("a stored opening past the bound still reads, though no edit may write one", () => {
  const opening = `{{user}}${"x".repeat(L.opening)}`;
  const state = { enabled: true, notebook: emptyNotebook(), opening, revision: 2, updatedAt: 12 };
  expect(memoryStateSchema.parse(state)).toEqual(state);
  expect(memoryStatePatchRequestSchema.safeParse({ opening, revision: 2 }).success).toBe(false);
});

it("the memory call reads the span by speaker, and each notebook line by the number its edits name", () => {
  const transcript = transcriptLines(
    [
      { role: "assistant", content: "Welcome." },
      { role: "user", content: "  " },
      { role: "user", content: "Thanks.", name: "Ilse" },
      { role: "user", content: "Where to?" },
    ],
    { char: "Mara", user: "Aria" },
  );
  expect(transcript).toBe("Mara: Welcome.\nIlse: Thanks.\nAria: Where to?");
  const notebook = { ...emptyNotebook(), facts: ["The key is lost.", "The pier is closed."] };
  const message = rememberMessage({ canon: null, notebook, previous: [episode(1)], transcript });
  expect(message).toContain(`(2 of ${L.facts}):\n1. The key is lost.\n2. The pier is closed.`);
  expect(message).toContain("Episode 1. What happened in scene 1.");
  expect(message).toContain(transcript);
});

describe("recall", () => {
  const ranked = (candidates: StoredEpisode[], ...turns: string[]) =>
    seqOf(
      rankRecall(
        candidates,
        turns.map((content) => ({ content })),
      ),
    );

  it.each([
    ["a cue as whole words, in any case", ["brass key"], "The Brass Key turns.", true],
    ["no cue whose words stand apart", ["brass key"], "brass and a key", false],
    ["a plural, without the cue's article", ["the silver locket"], "Her silver lockets.", true],
    ["no longer cue by its last word alone", ["silver locket"], "Where is the locket?", false],
  ])("takes %s", (_, cues, turn, recalled) => {
    expect(ranked([episode(1, { title: "Untitled", cues })], turn)).toEqual(recalled ? [1] : []);
  });

  it("takes two title words as one cue, function words as none", () => {
    const festival = episode(1, { title: "The lantern festival" });
    expect(ranked([festival], "A lantern burns at the festival.")).toEqual([1]);
    expect(ranked([festival], "A lantern burns in the night.")).toEqual([]);
  });

  it("puts pinned ones first, then the rarer match, then the newer", () => {
    const candidates = [
      episode(1, { pinned: true }),
      episode(2, { cues: ["silver locket"] }),
      ...[3, 4, 5].map((seq) => episode(seq, { cues: ["Ilse"] })),
    ];
    expect(ranked(candidates, "Ilse wears the silver locket.")).toEqual([1, 2, 5, 4, 3]);
  });

  it("scans the latest turns only", () => {
    const pier = episode(1, { cues: ["pier"] });
    expect(ranked([pier], "At the pier.", "a", "b", "c")).toEqual([1]);
    expect(ranked([pier], "At the pier.", "a", "b", "c", "d")).toEqual([]);
  });

  it("never tells a memory twice, by itself and by a chapter that holds it", () => {
    const outer = chapter(20, { cues: ["pier"] });
    const inner = chapter(19, { chapterId: outer.id });
    const member = episode(3, { chapterId: inner.id, cues: ["pier"] });
    const other = episode(4, { cues: ["pier"] });
    const book = [outer, inner, member, other];
    const chosen = (list: StoredEpisode[]) =>
      seqOf(fitRecall(list, (text) => text.length, 10_000, L.recall.max, book));
    expect(chosen([outer, member, other])).toEqual([20, 4]);
    expect(chosen([member, outer, other])).toEqual([3, 4]);
    // Matched alike, the member tells more than its chapter.
    expect(ranked([outer, inner, member], "At the pier.")).toEqual([3, 20]);
  });
});

describe("the story", () => {
  // 1 and 2 went into chapter 10, which went with 3 into chapter 11; 4 stands alone.
  const c11 = chapter(11);
  const c10 = chapter(10, { chapterId: c11.id });
  const [e1, e2, e3, e4] = [
    episode(1, { chapterId: c10.id }),
    episode(2, { chapterId: c10.id }),
    episode(3, { chapterId: c11.id }),
    episode(4),
  ];
  const book = [e1, e2, e3, e4, c10, c11];

  it("replaces a recap's memories by the outermost chapter, once, dropping what is gone", () => {
    expect(seqOf(reconcileRecap([id(99), e1.id, e2.id, e3.id, e4.id], book))).toEqual([11, 4]);
    // Its chapter deleted, a memory stands in its own place again.
    expect(seqOf(reconcileRecap([e3.id, e4.id], [e3, e4]))).toEqual([3, 4]);
  });

  it("puts a chapter just written first in the recap, and leaves the new memory out of it", () => {
    const fresh = episode(12);
    const written = chapter(13);
    expect(
      recapAfter([id(98), e4.id, fresh.id], [e4, fresh, written], {
        episode: fresh,
        chapter: written,
      }),
    ).toEqual([written.id, e4.id]);
  });

  it("stands a chapter where its scenes happened, not where it was written", () => {
    const later = [e4, episode(12), episode(13), episode(14)];
    const story = [...book, ...later.slice(1)];
    expect(seqOf(bookStory(story))).toEqual([11, 4, 12, 13, 14]);
    expect(seqOf(bookStory(story, new Set([id(14)])))).toEqual([11, 4, 12, 13]);
    // Earlier context for a memory call: this chat's own, else the latest of the book.
    expect(seqOf(previousEpisodes([e4], story))).toEqual([4]);
    expect(seqOf(previousEpisodes([], story))).toEqual([12, 13, 14]);
  });

  it("names the latest story by its last scene and the newest memory's time", () => {
    expect(latestStory([])).toBeNull();
    expect(latestStory(book)).toEqual({ title: "Episode 4", at: 4 });
    const held = [e1, e2, chapter(10, { createdAt: 99 })];
    expect(latestStory(held)).toEqual({ title: "Episode 10", at: 2 });
  });

  it("tells a new chat the newest of the story that fits its share of the window", () => {
    const summary = "z".repeat(396);
    const story = seqs(1, 4).map((seq) => episode(seq, { summary }));
    const window = Math.ceil((estimateTokens(`Episode 1. ${summary}`) * 2) / L.share);
    expect(seqOf(storyBefore(story, window))).toEqual([3, 4]);
    expect(seqOf(storyBefore(story, window, new Set([id(4)])))).toEqual([2, 3]);
  });
});

describe("the roll-up", () => {
  const part = (from: number, count: number, tokens: number) =>
    seqs(from, count).map((seq) => episode(seq, { summary: "s".repeat(tokens * 4) }));
  const due = (before: StoredEpisode[], recap: StoredEpisode[], budget: number) => {
    const found = rollupDue({ before, recap }, budget);
    return found === null ? null : { ...found, members: seqOf(found.members) };
  };

  it("merges the oldest half past the count, never the newest two", () => {
    const recap = seqs(0, L.recapCount + 1).map((seq) => episode(seq));
    const merged = seqs(0, Math.floor(recap.length / 2));
    expect(due([], recap, L.recapTokens.max)).toEqual({ members: merged, book: false });
    expect(due([], recap.slice(1), L.recapTokens.max)).toBeNull();
    expect(due([], recap.slice(0, 3), 1)).toBeNull();
  });

  it("weighs the chat's story and the one before it together, and condenses the heavier", () => {
    const [before, recap] = [part(0, 6, 300), part(10, 4, 300)];
    expect(due(before, [], 2_500)).toBeNull();
    expect(due(before, recap, 2_500)).toEqual({ members: [0, 1, 2], book: true });
    // The heavier part has too few to merge: the other one does.
    expect(due(part(0, 2, 1_500), recap, 2_500)).toEqual({ members: [10, 11], book: false });
  });

  it("sizes the story by the window less the notebook, floored, and capped by the owner", () => {
    const empty = recapBudget(200_000, emptyNotebook());
    const facts = Array.from({ length: L.facts }, () => "f".repeat(L.line));
    expect(recapBudget(200_000, { ...emptyNotebook(), facts })).toBeLessThan(empty);
    expect(recapBudget(8_000, emptyNotebook())).toBe(L.recapTokens.min);
    expect(recapBudget(200_000, emptyNotebook(), 5_000)).toBe(5_000);
    expect([1_000, 2_000, 100_000].map(chapterRoom)).toEqual([
      L.chapterLeast,
      2_000,
      L.chapterSummary,
    ]);
    // A window too small for a full notebook tells the call its room.
    expect(notebookRoom(32_000)).toBeLessThan(10_000);
    expect(notebookRoom(300_000)).toBeNull();
  });

  it("halves a chapter's members until its call fits the window, two at least", () => {
    const members = seqs(1, 8).map((seq) => episode(seq));
    const fitted = (most: number) =>
      fitChapterMembers(
        members,
        (merged) => merged.length,
        (size) => (size <= most ? 100 : null),
      )?.members.length;
    expect([8, 3, 1].map(fitted)).toEqual([8, 2, undefined]);
  });
});

describe("the lazy fold", () => {
  /** Folds held spans of a history of 20 turns into `room` turns; none fits at all without one. */
  const fold = (room: number | null, turns: number[]) => {
    let attempts = 0;
    const { spans, turns: left } = foldToFit(
      turns.map((count) => ({ turns: count })),
      (_, folded) => {
        attempts += 1;
        return 20 - folded;
      },
      (kept) => (room === null ? { ok: false } : { ok: true, trimmed: Math.max(0, kept - room) }),
    );
    return { spans, turns: left, attempts };
  };

  it("folds nothing while the history fits, else the fewest oldest spans that cover the trim", () => {
    expect(fold(20, [4, 4, 4])).toEqual({ spans: 0, turns: 0, attempts: 1 });
    expect(fold(15, [2, 2, 4, 4])).toEqual({ spans: 3, turns: 8, attempts: 2 });
  });

  it("ends with every span folded, after a bounded number of tries", () => {
    expect(fold(5, [2, 3])).toEqual({ spans: 2, turns: 5, attempts: 2 });
    const many = seqs(0, L.held + 3).map(() => 1);
    expect(fold(null, many)).toEqual({
      spans: many.length,
      turns: many.length,
      attempts: L.held + 1,
    });
  });
});
