import type { PlacedChange } from "@ephemera/core";

/*
 * How a field under review reads as tracked changes: the original text cut
 * at each placed change, long unchanged stretches folded away. Presentation
 * only; core owns which passage a change replaces (placeChanges).
 */

export type Segment =
  | { kind: "same"; text: string }
  /** Unchanged text folded behind "Show N unchanged words". */
  | { kind: "collapsed"; text: string; words: number }
  | {
      kind: "change";
      /** The change's arrival order (`PlacedChange.at`) as text. */
      id: string;
      /** The passage of the original the change replaces, as it stands in the field. */
      find: string;
      replace: string;
    };

interface SegmentOptions {
  /** Unchanged runs longer than this many words fold away, keeping context beside changes. */
  collapseWords: number;
}

/** Context beside a change: its sentence when that is at most this many words. */
const CONTEXT_SENTENCE_WORDS = 40;
/** Context beside a change whose sentence is longer. Also the least a fold may hide. */
const CONTEXT_WORDS = 12;
const WORD = /\S+/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ASCII fast-path check
const NON_ASCII = /[^\x00-\x7F]/;

function countWords(text: string): number {
  if (!NON_ASCII.test(text)) {
    let count = 0;
    let inWord = false;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      const space = code === 32 || (code >= 9 && code <= 13);
      if (space) {
        inWord = false;
      } else if (!inWord) {
        inWord = true;
        count += 1;
      }
    }
    return count;
  }
  WORD.lastIndex = 0;
  let count = 0;
  while (WORD.exec(text) !== null) count += 1;
  return count;
}

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

/** Offset where the nearest `count` words of `text` end, counted from its start. */
function afterWords(text: string, count: number): number {
  let end = 0;
  let seen = 0;
  for (const match of text.matchAll(WORD)) {
    end = match.index + match[0].length;
    if (++seen === count) break;
  }
  return end;
}

/** Offset where the nearest `count` words of `text` start, counted from its end. */
function beforeWords(text: string, count: number): number {
  const starts = [...text.matchAll(WORD)].map((match) => match.index);
  return starts[Math.max(0, starts.length - count)] ?? text.length;
}

/**
 * Where the context after a change ends in the run that follows it: the rest
 * of the change's sentence when short enough, else its first words. Sentence
 * boundaries include line breaks, so context never runs into the next
 * paragraph.
 */
function leadingContext(run: string): number {
  const first = sentences.segment(run)[Symbol.iterator]().next();
  if (first.done) return 0;
  const sentence = first.value.segment;
  return countWords(sentence) <= CONTEXT_SENTENCE_WORDS
    ? sentence.length
    : afterWords(sentence, CONTEXT_WORDS);
}

/** Where the context before a change starts in the run that precedes it; as `leadingContext`. */
function trailingContext(run: string): number {
  let last: Intl.SegmentData | undefined;
  for (const segment of sentences.segment(run)) last = segment;
  if (last === undefined) return run.length;
  const sentence = last.segment;
  return countWords(sentence) <= CONTEXT_SENTENCE_WORDS
    ? last.index
    : last.index + beforeWords(sentence, CONTEXT_WORDS);
}

/** An unchanged run, folded when long, with context kept on the sides that touch a change. */
function unchanged(
  run: string,
  afterChange: boolean,
  beforeChange: boolean,
  collapseWords: number,
): Segment[] {
  if (run === "") return [];
  if (countWords(run) <= collapseWords) return [{ kind: "same", text: run }];
  const from = afterChange ? leadingContext(run) : 0;
  const to = beforeChange ? Math.max(from, trailingContext(run)) : run.length;
  const hidden = run.slice(from, to);
  const words = countWords(hidden);
  // Folding away a few words costs the reader more than it saves.
  if (words < CONTEXT_WORDS) return [{ kind: "same", text: run }];
  const segments: Segment[] = [];
  if (from > 0) segments.push({ kind: "same", text: run.slice(0, from) });
  segments.push({ kind: "collapsed", text: hidden, words });
  if (to < run.length) segments.push({ kind: "same", text: run.slice(to) });
  return segments;
}

/**
 * The field's original text as segments: unchanged runs (folded per R2) and
 * one segment per change, in text order. Joining every segment's text (a
 * change's `find`) gives back `text`. Changes come from `placeChanges` for
 * this field and do not overlap.
 */
export function segmentField(
  text: string,
  changes: PlacedChange[],
  options: SegmentOptions,
): Segment[] {
  const ordered = [...changes].sort((a, b) => a.start - b.start || a.at - b.at);
  const segments: Segment[] = [];
  let offset = 0;
  for (const [index, change] of ordered.entries()) {
    segments.push(
      ...unchanged(text.slice(offset, change.start), index > 0, true, options.collapseWords),
    );
    const find = text.slice(change.start, change.end);
    segments.push({ kind: "change", id: String(change.at), find, replace: change.replace });
    offset = change.end;
  }
  segments.push(...unchanged(text.slice(offset), ordered.length > 0, false, options.collapseWords));
  return segments;
}
