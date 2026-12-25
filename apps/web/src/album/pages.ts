import type { Picture, StoredEpisode } from "@ephemera/core";
import { countOf } from "@/lib/text";
import { whenText } from "../memory/memory.ts";

/*
 * How an album reads: its pictures gathered on pages, each a scene the
 * character remembers or a day, and each page's pictures composed as prints
 * on it rather than laid out as equal cards.
 */

/** One page: the pictures of a memory, or of a day no memory tells, in the order they were painted. */
export interface AlbumPage {
  key: string;
  memory: StoredEpisode | null;
  /** When its newest picture was painted. */
  at: number;
  pictures: Picture[];
}

const startOfDay = (at: number): number => new Date(at).setHours(0, 0, 0, 0);

/**
 * The album's pages, the one painted on last first. A picture whose memory
 * the notebook no longer lists (or that did not load) stands under its day.
 */
export function albumPages(
  pictures: readonly Picture[],
  memories: readonly StoredEpisode[],
): AlbumPage[] {
  const known = new Map(memories.map((memory) => [memory.id, memory]));
  const memoryOf = (picture: Picture) =>
    picture.memoryId === null ? undefined : known.get(picture.memoryId);
  // The album arrives newest first; a page tells its pictures as they came.
  const pages = Map.groupBy(
    pictures.toReversed(),
    (picture) => memoryOf(picture)?.id ?? String(startOfDay(picture.createdAt)),
  );
  return [...pages]
    .map(([key, own]) => ({
      key,
      memory: known.get(key) ?? null,
      at: Math.max(...own.map((picture) => picture.createdAt)),
      pictures: own,
    }))
    .sort((a, b) => b.at - a.at);
}

/** A print's place on a page of twelve columns: how many it spans, and over how many rows. */
export interface Place {
  columns: number;
  rows: 1 | 2;
}

const lead = (columns: number): Place => ({ columns, rows: 2 });
const across = (count: number): Place[] =>
  Array.from({ length: count }, () => ({ columns: 12 / count, rows: 1 }));

/** Three: a lead with two beside it. Five: a lead with four beside it, or between them. */
const THREE = [lead(8), ...across(3).slice(1)];
const FIVE = [lead(6), ...across(4)];
const FIVE_TURNED = [...across(4).slice(2), lead(6), ...across(4).slice(2)];

/** Rows of four and three that hold `count` prints; none can for one, two or five. */
function rows(count: number): Place[] {
  const threes = (4 - (count % 4)) % 4;
  return [
    ...Array.from({ length: (count - threes * 3) / 4 }, () => across(4)),
    ...Array.from({ length: threes }, () => across(3)),
  ].flat();
}

/**
 * Where a page's prints go, in their order: an opening with a lead, then
 * rows of four and three. Every row is full, so no page ends on a print by
 * itself; a single picture is set apart from it, as large as a lead (AlbumScreen).
 */
export function mosaic(count: number): Place[] {
  if (count < 3 || count === 4) return across(count);
  if (count === 3) return THREE;
  const rest = count - 5;
  if (rest === 0) return FIVE;
  // After five, one or two would stand alone: open on three instead.
  if (rest === 1 || rest === 2) return [...THREE, ...rows(count - 3)];
  return [...FIVE, ...(rest === 5 ? FIVE_TURNED : rows(rest))];
}

const dated = new Intl.DateTimeFormat("en", { day: "numeric", month: "long", year: "numeric" });

/** What a page without a memory is called: "Today", "Yesterday", else its date. */
export function dayText(at: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : dated.format(at);
}

/** How many pictures an album holds and when the last one was painted: "12 pictures, last one today." */
export function albumText(pictures: readonly Picture[], now: number): string {
  if (pictures.length === 0) return "No pictures yet.";
  const newest = Math.max(...pictures.map((picture) => picture.createdAt));
  return `${countOf(pictures.length, "picture")}, last one ${whenText(newest, now)}.`;
}

const megabytes = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

/** The room the album takes: "0.5 MB", "14.2 MB". */
export const roomText = (pictures: readonly Picture[]): string =>
  `${megabytes.format(
    Math.max(0.1, pictures.reduce((sum, picture) => sum + picture.bytes, 0) / 1_000_000),
  )} MB`;
