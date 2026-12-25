import { BOUNDARY_BYTES_PER_TOKEN, estimateTokens } from "../tokens.ts";
import { MEMORY_LIMITS } from "./limits.ts";
import {
  type MemoryNotebook,
  NOTEBOOK_LIST_KEYS,
  NOTEBOOK_LISTS,
  type RememberRequest,
  type StoredEpisode,
} from "./memory.ts";
import { episodeText, fillUserPlaceholder } from "./prompt.ts";
import { chaptersOf, type Placed, storyOrder } from "./recall.ts";

/*
 * A chat's recap against the book as it stands: the one rule every reader of
 * a recap applies (the remember route, its replay, prompt assembly), and the
 * roll-up that keeps it short. Pure; the ids are chat content and live only
 * as long as the request that carries them.
 */

export function reconcileRecap<T extends Placed>(ids: readonly string[], book: readonly T[]): T[] {
  const byId = new Map(book.map((episode) => [episode.id, episode]));
  const seen = new Set<string>();
  const recap: T[] = [];
  for (const id of ids) {
    const start = byId.get(id);
    if (start === undefined) continue;
    const chain = chaptersOf(start, byId);
    const outerId = chain.findLast((chapterId) => byId.has(chapterId));
    const episode = (outerId === undefined ? start : byId.get(outerId)) ?? start;
    if (seen.has(episode.id)) continue;
    seen.add(episode.id);
    recap.push(episode);
  }
  return recap;
}

/**
 * How heavy the story a chat is told may grow before a roll-up, its own recap
 * and the story before it together, in estimated tokens: what the prompt
 * gives them (`memoryMessages`), the memory blocks' share of the call's
 * `window`, less the notebook and the part left to recall (`MEMORY_LIMITS.recallReserve`), never under
 * `recapTokens.min`; the owner's `cap`, when set, is the most it may be.
 */
export function recapBudget(
  window: number,
  notebook: MemoryNotebook,
  cap: number | null = null,
): number {
  const share = MEMORY_LIMITS.share * window * (1 - MEMORY_LIMITS.recallReserve);
  const { situation, relationships, facts, threads } = notebook;
  const kept = estimateTokens([situation, ...relationships, ...facts, ...threads].join("\n"));
  const room = Math.floor(share - kept);
  const budget = Math.max(MEMORY_LIMITS.recapTokens.min, room);
  return cap === null ? budget : Math.min(budget, cap);
}

/**
 * The book's story outside one chat: the episodes and chapters no chapter
 * holds, but those `own` names (the chat's own), in story order
 * (`storyOrder`), so a chapter stands where its members happened, not where
 * it was written.
 */
export function bookStory<T extends Pick<StoredEpisode, "id" | "seq" | "chapterId">>(
  book: readonly T[],
  own: ReadonlySet<string> = new Set(),
): T[] {
  return storyOrder(
    book.filter((episode) => episode.chapterId === null && !own.has(episode.id)),
    book,
  );
}

/**
 * The story as a list of characters names it: the title of the latest of
 * `bookStory`, and when the newest memory of the book was written. A chapter
 * is written after the episodes it merges, so its own time counts only when
 * none of the book's episodes is left. Null for an empty book.
 */
export function latestStory(
  book: readonly Pick<StoredEpisode, "id" | "seq" | "chapterId" | "kind" | "title" | "createdAt">[],
): { title: string; at: number } | null {
  const latest = bookStory(book).at(-1);
  if (latest === undefined) return null;
  const episodes = book.filter((episode) => episode.kind === "episode");
  const at = (episodes.length > 0 ? episodes : book).reduce(
    (newest, { createdAt }) => Math.max(newest, createdAt),
    0,
  );
  return { title: latest.title, at };
}

/**
 * The newest of `story` (in story order) whose texts together take at most
 * `tokens` by the cheap estimate, in story order: what the story block may
 * tell before the chat, fitted exactly at assembly.
 */
export function latestWithin<T extends Pick<StoredEpisode, "title" | "summary">>(
  story: readonly T[],
  tokens: number,
): T[] {
  let total = 0;
  let from = story.length;
  while (from > 0) {
    const episode = story[from - 1];
    if (episode === undefined) break;
    const next = total + estimateTokens(episodeText(episode));
    if (next > tokens) break;
    total = next;
    from -= 1;
  }
  return story.slice(from);
}

/**
 * The story a chat starts from: the newest of the book's story outside it
 * (`bookStory`, without `own`) that fits the story block's share of `window`.
 * The chat prompt and the next chat's opening both tell this.
 */
export function storyBefore<
  T extends Pick<StoredEpisode, "id" | "seq" | "chapterId" | "title" | "summary">,
>(book: readonly T[], window: number, own?: ReadonlySet<string>): T[] {
  return latestWithin(bookStory(book, own), Math.floor(MEMORY_LIMITS.share * window));
}

/**
 * The earlier episodes a memory call reads as context: the last
 * `MEMORY_LIMITS.previous` of this chat's recap (reconciled), in its order;
 * for a chat without one, the latest of the book's story (`bookStory`).
 * Another chat's episodes never stand where this span begins while this
 * chat has its own.
 */
export function previousEpisodes<T extends Pick<StoredEpisode, "id" | "seq" | "chapterId">>(
  recap: readonly T[],
  book: readonly T[],
): T[] {
  if (recap.length > 0) return recap.slice(-MEMORY_LIMITS.previous);
  return bookStory(book).slice(-MEMORY_LIMITS.previous);
}

/** The most characters a notebook holds: a full situation and every list full. */
const NOTEBOOK_CHARACTERS = NOTEBOOK_LIST_KEYS.reduce(
  (sum: number, key) => sum + NOTEBOOK_LISTS[key].max * NOTEBOOK_LISTS[key].line,
  MEMORY_LIMITS.situation,
);

/**
 * The characters a notebook may take for a call's `window`: its part of the
 * memory blocks' share (`MEMORY_LIMITS.notebookShare`), about four
 * characters a token. Null when a full notebook fits it anyway.
 */
export function notebookRoom(window: number): number | null {
  const room = Math.floor(
    MEMORY_LIMITS.share * MEMORY_LIMITS.notebookShare * window * BOUNDARY_BYTES_PER_TOKEN,
  );
  return room >= NOTEBOOK_CHARACTERS ? null : room;
}

/** The estimated tokens `episodes` take together, as the story block tells them. */
const storyWeight = (episodes: readonly Pick<StoredEpisode, "title" | "summary">[]): number =>
  estimateTokens(episodes.map(episodeText).join("\n\n"));

/** The oldest half of `part`, the newest `MEMORY_LIMITS.recapKeep` never; empty when fewer than two would merge. */
function oldestHalf<T>(part: readonly T[]): T[] {
  const merged = Math.min(Math.floor(part.length / 2), part.length - MEMORY_LIMITS.recapKeep);
  return merged >= 2 ? part.slice(0, merged) : [];
}

/**
 * What a roll-up merges into a chapter, once the story a chat is told is
 * heavier than `budget` (`recapBudget`) or longer than
 * `MEMORY_LIMITS.recapCount`: the oldest half of the story `before` the chat
 * or of its own `recap`, the heavier of the two that has a half to merge, so
 * neither pushes the other out of the prompt. `book` says it was the story
 * before. Null when no roll-up is due or neither part can merge.
 */
export function rollupDue<T extends Pick<StoredEpisode, "title" | "summary">>(
  { before, recap }: { before: readonly T[]; recap: readonly T[] },
  budget: number,
): { members: T[]; book: boolean } | null {
  const weights = { before: storyWeight(before), recap: storyWeight(recap) };
  const due =
    weights.before + weights.recap > budget ||
    before.length + recap.length > MEMORY_LIMITS.recapCount;
  if (!due) return null;
  const ofBook = { members: oldestHalf(before), book: true };
  const ofChat = { members: oldestHalf(recap), book: false };
  const order = weights.before >= weights.recap ? [ofBook, ofChat] : [ofChat, ofBook];
  return order.find(({ members }) => members.length > 0) ?? null;
}

/**
 * The characters a chapter's summary may take in a story of `budget` tokens
 * (`recapBudget`): its share (`MEMORY_LIMITS.chapterShare`), about four
 * characters a token, within `MEMORY_LIMITS.chapterLeast` and
 * `MEMORY_LIMITS.chapterSummary`.
 */
export function chapterRoom(budget: number): number {
  const share = Math.floor(budget * MEMORY_LIMITS.chapterShare * BOUNDARY_BYTES_PER_TOKEN);
  return Math.min(MEMORY_LIMITS.chapterSummary, Math.max(MEMORY_LIMITS.chapterLeast, share));
}

/**
 * The memories a chapter merges as the text its canon's keys are matched
 * against, with the persona's `user` name where they say `{{user}}`, as the
 * keys are filled.
 */
export const memberTurns = (
  members: readonly StoredEpisode[],
  user: string,
): RememberRequest["turns"] =>
  members.map((member) => ({
    role: "assistant",
    content: fillUserPlaceholder(
      `${member.title}\n${member.summary}\n${member.cues.join(", ")}`,
      user,
    ),
  }));

/**
 * The members a chapter call merges and its input, for a window that may
 * not hold them all (a long book's oldest half): the oldest part whose
 * input (`inputFor`) leaves the answer room (`roomFor`), halved until it
 * does, two at least, so every call still condenses some of it. Null when
 * even two leave no room.
 */
export function fitChapterMembers<Input>(
  members: readonly StoredEpisode[],
  inputFor: (merged: readonly StoredEpisode[]) => Input,
  roomFor: (input: Input) => number | null,
): { members: StoredEpisode[]; input: Input; room: number } | null {
  let merged = [...members];
  let input = inputFor(merged);
  let room = roomFor(input);
  while (room === null && merged.length > 2) {
    merged = merged.slice(0, Math.max(2, Math.floor(merged.length / 2)));
    input = inputFor(merged);
    room = roomFor(input);
  }
  return room === null ? null : { members: merged, input, room };
}

/**
 * A chat's folded recap after a memory call: the ids it sent, reconciled
 * with the book. The new episode is not among them: the tab holds it apart
 * until a request folds it. A chapter the call wrote stands
 * where its members stood, which a roll-up always takes from the front, so
 * first even when none of them is left.
 */
export function recapAfter(
  sent: readonly string[],
  book: readonly Placed[],
  written: { episode: Placed; chapter?: Placed | undefined },
): string[] {
  const { episode, chapter } = written;
  const ids = [
    ...(chapter === undefined ? [] : [chapter.id]),
    ...sent.filter((id) => id !== episode.id),
  ];
  return reconcileRecap(ids, book).map(({ id }) => id);
}
