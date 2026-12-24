import {
  SCENARIO_BLOCKS,
  type ScenarioBlock,
  SUBJECT_TAGS,
  type SubjectTag,
  scan,
  type Tagged,
} from "../creator/parse.ts";
import { LEGACY_BLOCKS } from "./fold.ts";
import { textLength } from "./limits.ts";

/*
 * A saved description's sections with their exact places in its text, so an
 * editor can show each as prose and write it back without touching anything
 * else. Strict where the creator's own reading (creator/parse.ts) is lenient:
 * a text it does not hold whole is no set of sections.
 */

/** Where a piece of the description starts and ends, in UTF-16 units. */
export interface TextRange {
  start: number;
  end: number;
}

/** One section; its range is everything between its tags. */
export interface DescriptionSection extends TextRange {
  /** The block name of the subject it belongs to (`mara_voss`); null in a Scenario. */
  subject: string | null;
  part: SubjectTag | ScenarioBlock;
}

/** The white space between a section's tags and its prose, which an editor leaves alone. */
export interface SectionMargins {
  lead: string;
  trail: string;
}

const ANY_OPEN = "<([\\p{L}\\p{N}_-]+)\\s*>";
/** Any tag with a name, attributes or a closing slash included. */
const NAMED_TAG = /<\/?([\p{L}\p{N}_-]+)(?=[\s/>])[^<>]*>/gu;
/** The structure's own names, which no section's text may use as a tag. */
const STRUCTURE: ReadonlySet<string> = new Set([...SUBJECT_TAGS, ...SCENARIO_BLOCKS]);
/** Names no subject's block has: the structure's, and what older cards folded in. */
const RESERVED = STRUCTURE.union(new Set<string>(LEGACY_BLOCKS));
/** Far past any written card; a text claiming more people stays one field, so it cannot flood a sheet. */
const MOST_SUBJECTS = 20;

const isSubjectTag = (name: string): name is SubjectTag =>
  (SUBJECT_TAGS as readonly string[]).includes(name);
const isScenarioBlock = (name: string): name is ScenarioBlock =>
  (SCENARIO_BLOCKS as readonly string[]).includes(name);

/** A name as people read it apart from another: `Mara__Voss` and `mara_voss` are one. */
const spoken = (name: string) => name.toLowerCase().split(/[_-]+/).filter(Boolean).join("_");

interface Block extends TextRange {
  name: string;
}

/**
 * The blocks of `description` between `start` and `end`, each with the range
 * inside its tags; null unless they are all closed, none repeats and only
 * white space stands around them.
 */
function blocksIn(description: string, { start, end }: TextRange): Block[] | null {
  const text = description.slice(start, end);
  const found = scan(text, ANY_OPEN);
  const names = new Set(found.map(({ name }) => spoken(name)));
  if (found.length === 0 || names.size !== found.length || names.has("")) return null;
  const inside = ({ name, at, body }: Tagged): Block => {
    const from = start + text.indexOf(">", at) + 1;
    return { name, start: from, end: from + body.length };
  };
  let last = 0;
  for (const { state, at, end: close } of found) {
    if (state === "incomplete" || text.slice(last, at).trim() !== "") return null;
    last = close;
  }
  return text.slice(last).trim() === "" ? found.map(inside) : null;
}

/**
 * The sections of a description made of the creator's blocks, in the order
 * they stand: one or more subjects holding any of their four parts, or any of
 * a Scenario's blocks. Null for every other text: one with anything outside
 * the blocks, a block that repeats, is unknown, unclosed or carries
 * attributes, or a section whose text holds a tag of the structure itself.
 */
export function descriptionSections(description: string): DescriptionSection[] | null {
  const blocks = blocksIn(description, { start: 0, end: description.length });
  if (blocks === null) return null;
  const sections: DescriptionSection[] = [];
  const subjects = new Set<string>();
  for (const block of blocks) {
    if (isScenarioBlock(block.name)) {
      sections.push({ subject: null, part: block.name, start: block.start, end: block.end });
      continue;
    }
    if (RESERVED.has(block.name) || subjects.size === MOST_SUBJECTS) return null;
    const parts = blocksIn(description, block);
    if (parts === null) return null;
    for (const { name, start, end } of parts) {
      if (!isSubjectTag(name)) return null;
      sections.push({ subject: block.name, part: name, start, end });
    }
    subjects.add(block.name);
  }
  // A card is people or a Scenario, never both.
  if (subjects.size > 0 && subjects.size !== blocks.length) return null;
  const structural = (name: string | undefined) =>
    name !== undefined && (STRUCTURE.has(name) || subjects.has(name));
  const plain = sections.every(({ start, end }) =>
    description
      .slice(start, end)
      .matchAll(NAMED_TAG)
      .every((tag) => !structural(tag[1])),
  );
  return plain ? sections : null;
}

/** A section's own margins: its outer white space; around no prose, its first line break stays above. */
function marginsOf(body: string): SectionMargins {
  const lead =
    body.trim() === ""
      ? body.slice(0, body.indexOf("\n") + 1)
      : body.slice(0, body.length - body.trimStart().length);
  return { lead, trail: body.slice(lead.length + body.slice(lead.length).trimEnd().length) };
}

/**
 * The prose inside a section and the margins around it. `kept` are the
 * margins an editor already shows it with: as long as they still stand there
 * the prose is all between them, so white space typed at its edges stays in
 * the field instead of joining the margins.
 */
export function sectionProse(
  description: string,
  section: TextRange,
  kept?: SectionMargins,
): TextRange & { margins: SectionMargins } {
  const body = description.slice(section.start, section.end);
  const margins =
    kept !== undefined &&
    body.length >= kept.lead.length + kept.trail.length &&
    body.startsWith(kept.lead) &&
    body.endsWith(kept.trail)
      ? kept
      : marginsOf(body);
  return {
    start: section.start + margins.lead.length,
    end: section.end - margins.trail.length,
    margins,
  };
}

/** `description` with the text at `range` replaced and every other character as it was. */
export const replaceRange = (description: string, { start, end }: TextRange, text: string) =>
  description.slice(0, start) + text + description.slice(end);

/** Text as a form control holds it: every line break a single `\n`. */
export const fieldLines = (text: string): string => text.replace(/\r\n?/g, "\n");

/**
 * What a form control's text says about the stored text it showed: only what
 * was edited changes, so the line breaks around an edit stay as stored, and
 * those typed take the stored text's kind, or a plain `\n` where that would
 * make the text longer than `most` characters.
 */
export function withStoredLines(
  stored: string,
  typed: string,
  most = Number.POSITIVE_INFINITY,
): string {
  if (!stored.includes("\r")) return typed;
  // Each unit the control shows, with the stored units behind it.
  const units = stored.match(/\r\n|[\s\S]/g) ?? [];
  const same = (unit: string | undefined, char: string | undefined) =>
    unit !== undefined && char !== undefined && fieldLines(unit) === char;
  const shared = Math.min(units.length, typed.length);
  let head = 0;
  while (head < shared && same(units[head], typed[head])) head += 1;
  let tail = 0;
  while (tail < shared - head && same(units.at(-1 - tail), typed[typed.length - 1 - tail]))
    tail += 1;
  const lineBreak = /\r\n?|\n/.exec(stored)?.[0] ?? "\n";
  const edited = typed.slice(head, typed.length - tail);
  const around = (text: string) =>
    units.slice(0, head).join("") + text + units.slice(units.length - tail).join("");
  const own = around(edited.replaceAll("\n", lineBreak));
  const kept = textLength(own) <= most ? own : around(edited);
  // A lone old break that comes to stand before another would join it: then the text goes as typed.
  return fieldLines(kept) === typed ? kept : typed;
}
