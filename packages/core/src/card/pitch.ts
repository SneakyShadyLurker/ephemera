import { addressUser } from "../memory/placeholder.ts";
import { clipText, textLength } from "./limits.ts";

/*
 * The one line a gallery card says of a character: the first sentence of its
 * creator notes. The notes are untrusted text of any size, often Markdown or
 * HTML, so the line is plain text: markup, links and invisible characters are
 * dropped, never drawn. Every pattern here reads the text once from left to
 * right, so no card can make it slow.
 */

/** The most characters of a pitch, as `textLength` counts them. */
export const PITCH_LENGTH = 140;

/** What a browser would not show of a page: comments, styles and scripts, to their end or the text's. */
const HIDDEN = /<[!]--[\s\S]*?(?:-->|$)|<(style|script)\b[\s\S]*?(?:<\/\1\s*>|$)/gi;
const BLOCK_TAG =
  /<\/?(?:p|div|hr|h[1-6]|li|ul|ol|table|tr|td|th|blockquote|section|center|details|summary|pre)\b[^<>]*>/gi;
const TAG = /<[a-z/!?][^<>]*>/gi;
/** Characters without a mark of their own, which can also reorder text; the joiners emoji and scripts need stay. */
const INVISIBLE = /(?!\n|\u200c|\u200d)[\p{Cc}\p{Cf}]/gu;
/** A Markdown link's or image's address, which may hold one level of brackets. */
const ADDRESS = String.raw`\((?:[^()\n]|\([^()\n]*\))*\)`;
const IMAGE = new RegExp(String.raw` ?!\[[^[\]\n]*\]${ADDRESS}`, "g");
const LINK = new RegExp(String.raw`\[([^[\]\n]*)\](?:${ADDRESS}|\[[^[\]\n]*\])`, "g");
/** With the space before it, so a sentence closes up where it stood. */
const BARE_LINK = / ?\b(?:https?:\/\/|www\.)\S*[^\s.,!?;:)]/gi;
const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
  nbsp: " ",
};

/** `text` without its markup, its blocks apart by a blank line. */
const withoutMarkup = (text: string): string =>
  text
    .replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, "\n")
    .replace(HIDDEN, "")
    .replace(BLOCK_TAG, "\n\n")
    .replace(/<br\b[^<>]*>/gi, "\n")
    .replace(TAG, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(INVISIBLE, "")
    // Fences, rules and underlines of headings are lines of their own.
    .replace(/^ ?(?:```|~~~).*$/gm, "")
    .replace(/^ ?(?:[-=_*] ?){3,}$/gm, "")
    .replace(/^ ?#{1,6} (.*)$/gm, "\n$1\n")
    .replace(/^ ?>+ ?/gm, "")
    .replace(/^ ?(?:[-+*•]|\d{1,2}[.)]) /gm, "\n")
    .replace(IMAGE, "")
    .replace(LINK, "$1")
    .replace(BARE_LINK, "")
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .replace(/[*`]|~~/g, "")
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "")
    .replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (whole, name: string) => ENTITIES[name] ?? whole);

const SENTENCE_END = /[.!?…。！？]+["'”’)\]»」』）]*/gu;
/** A full stop that ends a short form or an initial, not a sentence. */
const SHORT_FORM = /(?:^|[\s("“])(?:Mr|Mrs|Ms|Dr|St|Prof|Capt|Sgt|Lt|Col|Gen|Jr|Sr|vs|\p{Lu})\.$/u;
const SAYS_SOMETHING = /[\p{L}\p{N}]/u;

/** What a line says for comparing: its letters and numbers, without case. */
const said = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The first sentence of one line of text that says more than the name `own` (as `said`); "" for none. */
function firstSentence(line: string, own: string): string {
  const says = (sentence: string) => SAYS_SOMETHING.test(sentence) && said(sentence) !== own;
  let start = 0;
  for (const match of line.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    if (!/[。！？]/.test(match[0])) {
      if (end < line.length && line[end] !== " ") continue;
      if (/^\p{Ll}/u.test(line.slice(end + 1, end + 3))) continue;
      if (end < line.length && SHORT_FORM.test(line.slice(Math.max(start, end - 8), end))) continue;
    }
    const sentence = line.slice(start, end).trim();
    if (says(sentence)) return sentence;
    start = end;
  }
  const rest = line.slice(start).trim();
  return says(rest) ? rest : "";
}

/** `text` within the bound, cut at a word where it has one, with an ellipsis. */
function fitted(text: string): string {
  if (textLength(text) <= PITCH_LENGTH) return text;
  const space = clipText(text, PITCH_LENGTH).lastIndexOf(" ");
  const kept = space > 0 ? text.slice(0, space) : clipText(text, PITCH_LENGTH - 1);
  return `${kept.replace(/[\s\p{P}]+$/u, "")}…`;
}

function pitchOnce(name: string, notes: string): string {
  // `<user>` is a macro too, not a tag. The player is addressed once the marks round a macro are gone.
  const text = withoutMarkup(
    notes.replace(/\{\{\s*char\s*\}\}/gi, () => name).replace(/<user>/gi, "{{user}}"),
  );
  const own = said(withoutMarkup(name));
  for (const block of text.split(/\n(?: ?\n)+/)) {
    const sentence = firstSentence(addressUser(block.replace(/\s+/g, " ").trim()), own);
    if (sentence !== "") return fitted(sentence);
  }
  return "";
}

/**
 * What a character's creator notes say first, as one line of plain text of at
 * most `PITCH_LENGTH` characters; "" when they say nothing but the name the
 * tile shows already. `{{char}}` reads as the card's name and `{{user}}` as "you".
 */
export function cardPitch(card: { name: string; creatorNotes: string }): string {
  // A name holds no macro, so each pass leaves fewer of them and less markup, and the loop ends.
  const name = card.name.replace(/[{}]/g, "");
  let pitch = pitchOnce(name, card.creatorNotes);
  // Text taken out can leave markup behind it (`<<b>b>`): again until nothing changes.
  for (;;) {
    const next = pitchOnce(name, pitch);
    if (next === pitch) return pitch;
    pitch = next;
  }
}
