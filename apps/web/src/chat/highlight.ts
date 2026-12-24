import { HIGHLIGHT_TONES, isHighlightTone, opensCue, THOUGHT_MARK } from "@ephemera/core";
import type { Nodes, Parent, PhrasingContent, Root, RootContent, Text } from "mdast";
import { directiveFromMarkdown } from "mdast-util-directive";
import { directive } from "micromark-extension-directive";
import remend, { isWithinCodeBlock, type RemendOptions } from "remend";
import type { StreamdownProps } from "streamdown/core";

/*
 * Highlights: `:rose[words]` and the other HIGHLIGHT_TONES (core) are text
 * directives that render as `<span data-tone>`, styled in styles.css: tone
 * is presentation, so assistive technology reads the words alone. A
 * thought, `:thought[words]` (THOUGHT_MARK), is one too and renders as
 * `<span data-voice="thought">`. Only
 * the text form of the directive syntax is parsed, so `::name` and
 * `:::name` lines stay plain Markdown; any other text directive (`:D`,
 * `Re:Zero`, `:gold[words]`) is put back as written, keeping the Markdown
 * parsed inside its label.
 */

type Pluggable = NonNullable<StreamdownProps["remarkPlugins"]>[number];
type Processor = ThisParameterType<Extract<Pluggable, (...args: never[]) => unknown>>;

type TextDirective = Extract<Nodes, { type: "textDirective" }>;

interface ParserData {
  micromarkExtensions?: unknown[];
  fromMarkdownExtensions?: unknown[];
}

/** remark-directive's wiring, limited to text directives. */
function remarkTextDirectives(this: Processor) {
  // unified types `Data` without the parser extension lists remark-parse reads.
  const data: ParserData = this.data() as object;
  data.micromarkExtensions = [...(data.micromarkExtensions ?? []), { text: directive().text }];
  data.fromMarkdownExtensions = [...(data.fromMarkdownExtensions ?? []), directiveFromMarkdown()];
}

const text = (value: string): Text => ({ type: "text", value });

/** A directive other than a highlight, as written: its name, brackets and attributes return as text. */
function restore(
  node: TextDirective,
  markdown: string,
  labelEnd: number | undefined,
): PhrasingContent[] {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  const name = `:${node.name}`;
  if (start === undefined || end === undefined) return [text(name), ...node.children];
  const source = markdown.slice(start, end);
  if (source[name.length] !== "[") return [text(source)];
  const close = source.indexOf("]", labelEnd === undefined ? name.length + 1 : labelEnd - start);
  if (close === -1) return [text(source)];
  return [text(`${name}[`), ...node.children, text(source.slice(close))];
}

/**
 * Bottom-up, so a restored directive's label is already resolved when it is
 * spliced in; where its label ends is read first, while it still has a position.
 */
function transform(parent: Parent, markdown: string): void {
  parent.children = parent.children.flatMap((child): RootContent[] => {
    if (child.type !== "textDirective") {
      if ("children" in child) transform(child, markdown);
      return [child];
    }
    const labelEnd = child.children.at(-1)?.position?.end.offset;
    transform(child, markdown);
    if (isHighlightTone(child.name) && child.children.length) {
      child.data = { hName: "span", hProperties: { dataTone: child.name } };
      return [child];
    }
    if (child.name === THOUGHT_MARK && child.children.length) {
      child.data = { hName: "span", hProperties: { dataVoice: THOUGHT_MARK } };
      return [child];
    }
    return restore(child, markdown, labelEnd);
  }) as typeof parent.children;
}

function remarkHighlight() {
  return (tree: Root, file: { value: unknown }) =>
    transform(tree, typeof file.value === "string" ? file.value : "");
}

/** Runs before remark-smartypants and remark-breaks, so restored text gets both. */
export const highlightRemarkPlugins: Pluggable[] = [remarkTextDirectives, remarkHighlight];

/**
 * A directive name and its label's opening bracket, as micromark reads
 * them: no whitespace or punctuation but `-` and `_` inside, neither of
 * those first or last.
 */
const DIRECTIVE_NAME = /[^\s\p{P}\p{S}](?:[^\s\p{P}\p{S}]|[-_])*(?<![-_])\[/uy;
const TRAILING_NAME = /:([a-z]+)$/;
/** Deeper nesting is degenerate output; it is left open, as cheap plain text. */
const MAX_OPEN = 8;

/** Whether `text[from..to)` contains only spaces, tabs or blockquote markers (zero slice). */
function isIndentOnly(text: string, from: number, to: number): boolean {
  for (let i = from; i < to; i++) {
    const code = text.charCodeAt(i);
    // ' ' (32), '\t' (9), '>' (62)
    if (code !== 32 && code !== 9 && code !== 62) return false;
  }
  return true;
}

interface OpenLabel {
  /** Where the label's text starts. */
  start: number;
  /** Plain brackets open inside it. */
  depth: number;
}

/**
 * The labels of directives still open at the end of `text`, outermost
 * first, where escaped brackets inside labels are, and where a `(` still
 * open after a label's `]` or a bracket inside one starts, in one pass;
 * null when the text ends inside code.
 */
function openLabels(
  text: string,
): { labels: OpenLabel[]; escapes: number[]; paren: number | null; abandoned: number[] } | null {
  const open: OpenLabel[] = [];
  const escapes: number[] = [];
  let paren: number | null = null;
  const abandoned: number[] = [];
  let lineStart = 0;
  let fenced: string | false = false;
  let codeSpan = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\n") {
      // Labels, code spans and links end with their paragraph.
      if (!fenced && isIndentOnly(text, lineStart, i)) {
        for (const label of open) abandoned.push(label.start - 1);
        if (paren !== null) abandoned.push(paren);
        open.length = 0;
        codeSpan = 0;
        paren = null;
      }
      lineStart = i + 1;
    }
    if (char === "`" || char === "~") {
      let run = 1;
      while (text[i + run] === char) run++;
      if (run >= 3 && codeSpan === 0 && isIndentOnly(text, lineStart, i)) {
        fenced = fenced === char ? false : fenced || char;
      } else if (char === "`" && !fenced) {
        codeSpan = codeSpan === 0 ? run : codeSpan === run ? 0 : codeSpan;
      }
      i += run - 1;
      continue;
    }
    if (fenced || codeSpan) continue;
    if (char === "\\") {
      if (open.length && (text[i + 1] === "[" || text[i + 1] === "]")) escapes.push(i);
      i++;
      continue;
    }
    if (char === ":" && text[i - 1] !== ":") {
      DIRECTIVE_NAME.lastIndex = i + 1;
      if (DIRECTIVE_NAME.test(text)) {
        open.push({ start: DIRECTIVE_NAME.lastIndex, depth: 0 });
        i = DIRECTIVE_NAME.lastIndex - 1;
      }
      continue;
    }
    if (char === ")") paren = null;
    const label = open.at(-1);
    if (label === undefined) continue;
    if (char === "[") label.depth++;
    else if (char === "]") {
      if (label.depth) label.depth--;
      else open.pop();
      if (text[i + 1] === "(") paren ??= i + 1;
    }
  }
  return fenced || codeSpan ? null : { labels: open, escapes, paren, abandoned };
}

/**
 * `text` from `from` to `to`, its escaped brackets written as character
 * references, which remend's link completion does not take for brackets.
 */
function referenced(text: string, escapes: number[], from: number, to: number): string {
  let out = "";
  let last = from;
  for (const i of escapes) {
    if (i < from || i >= to) continue;
    out += `${text.slice(last, i)}&#${text.charCodeAt(i + 1)};`;
    last = i + 2;
  }
  return out + text.slice(last, to);
}

/** An emphasis marker with no word yet is held back, so no lone `*` shows before an action. */
const HELD_MARKERS: RemendOptions = { pendingInlineMarkers: true };

/**
 * An emphasis marker at the very end, right after an opening quote, bracket or
 * dash, where remend's own hold, which looks for a space before it, lets it show.
 */
const QUOTED_MARKER = /((?:^|\s)["'“‘„«([]+|[—–])(?:\*{1,3}|_{1,3}|~~)$/u;

/** Holds back such a marker until its first word, as remend does one after a space. */
const holdQuotedMarker = (text: string): string =>
  QUOTED_MARKER.test(text) && !isWithinCodeBlock(text, text.length - 1)
    ? text.replace(QUOTED_MARKER, "$1")
    : text;

/** Inside an open label only its own Markdown is completed; a bracket stays a bracket. */
const LABEL: RemendOptions = { ...HELD_MARKERS, links: false, images: false };

/** Mark names held back while they stream in: the tones and the thought. */
const MARKS: readonly string[] = [...HIGHLIGHT_TONES, THOUGHT_MARK];

/**
 * Completes a label's own Markdown while keeping an already-completed nested
 * directive opaque to remend, so emphasis closed inside the inner label does
 * not keep remend from closing emphasis opened in the outer one.
 */
function completeLabel(prefix: string, closed: string): string {
  if (!closed) return remend(prefix, LABEL);
  let token = "x";
  while (prefix.includes(token)) token += "x";
  const placeholder = `${token}]`;
  const completed = remend(`${prefix}${placeholder}`, LABEL);
  const at = completed.indexOf(placeholder);
  if (at === -1) return completed;
  return `${completed.slice(0, at)}${closed}${completed.slice(at + placeholder.length)}`;
}

/**
 * While a reply streams, open directive labels are closed from the inside
 * out, each after its own Markdown and brackets are completed, so a
 * highlight or thought shows from its first word and no `:rose[` flashes
 * by; a mark name still arriving, or an opener with no word yet, is held
 * back with the space before it, as remend drops a trailing space before
 * closing emphasis.
 * Runs before remend's link completion, which would otherwise read an open
 * label as a link.
 */
function completeHighlight(text: string): string {
  if (!text.includes(":")) return text;
  const scan = openLabels(text);
  if (scan === null) return text;
  // remend would complete these as links to its placeholder, shown as text:
  // a `(` open after a label, and a label's `[` or `(` its paragraph left open.
  if (scan.paren !== null) return completeHighlight(text.slice(0, scan.paren));
  if (scan.abandoned.length) {
    let rest = text;
    for (const at of scan.abandoned.toSorted((a, b) => b - a)) {
      rest = `${rest.slice(0, at)}&#${rest.charCodeAt(at)};${rest.slice(at + 1)}`;
    }
    return completeHighlight(rest);
  }
  const name = TRAILING_NAME.exec(text);
  const held =
    name && MARKS.some((mark) => mark.startsWith(name[1] ?? ""))
      ? text.slice(0, name.index).trimEnd()
      : text;
  const { labels, escapes } = scan;
  const outermost = labels[0];
  if (outermost === undefined || labels.length > MAX_OPEN) return held;
  let closed = "";
  let end = held.length;
  for (const label of [...labels].reverse()) {
    const inner = completeLabel(referenced(held, escapes, label.start, end), closed);
    if (!inner.trim()) {
      return completeHighlight(held.slice(0, held.lastIndexOf(":", label.start)).trimEnd());
    }
    closed = `${inner}${"]".repeat(label.depth + 1)}`;
    end = label.start;
  }
  return held.slice(0, outermost.start) + closed;
}

/** Finds the start offset of the last paragraph (after the final `\n[ \t]*\n`) in O(last paragraph). */
function lastParagraphStart(text: string): number {
  let pos = text.length;
  while (pos > 0) {
    const nl = text.lastIndexOf("\n", pos - 1);
    if (nl <= 0) return 0;
    let prev = nl - 1;
    while (prev >= 0 && (text.charCodeAt(prev) === 32 || text.charCodeAt(prev) === 9)) prev--;
    if (prev >= 0 && text.charCodeAt(prev) === 10) return nl + 1;
    pos = nl;
  }
  return 0;
}

/**
 * While a reply streams, a last paragraph that may yet open with a cue
 * (core's opensCue) is held back until its text starts, so a cue arrives as
 * a cue and its line never changes look. A paragraph that began within the
 * first `settled` characters was already shown (a reply being continued)
 * and stays.
 */
function holdCue(text: string, settled: number): string {
  const start = lastParagraphStart(text);
  return start >= settled && opensCue(text.slice(start)) ? text.slice(0, start).trimEnd() : text;
}

let zeroRemendOptions: RemendOptions | undefined;
const remendOptionsCache = new Map<number, RemendOptions>();
const MAX_REMEND_CACHE = 32;

const buildStreamingFrom = (settled: number): RemendOptions => ({
  ...HELD_MARKERS,
  handlers: [
    {
      name: "highlight",
      handle: (text) => holdCue(completeHighlight(holdQuotedMarker(text)), settled),
      priority: 18,
    },
  ],
});

/**
 * Streamdown's `remend` options: its own completions plus highlights and
 * cues, for a reply whose first `settled` characters were shown before it
 * streamed. Cached by `settled` so Streamdown keeps a stable options object
 * across every streamed chunk.
 */
export function streamingFrom(settled: number): RemendOptions {
  if (settled === 0) {
    zeroRemendOptions ??= buildStreamingFrom(0);
    return zeroRemendOptions;
  }
  const cached = remendOptionsCache.get(settled);
  if (cached !== undefined) return cached;
  const options = buildStreamingFrom(settled);
  if (remendOptionsCache.size >= MAX_REMEND_CACHE) {
    const firstKey = remendOptionsCache.keys().next().value;
    if (firstKey !== undefined) remendOptionsCache.delete(firstKey);
  }
  remendOptionsCache.set(settled, options);
  return options;
}

interface SanitizeSchema {
  tagNames?: string[];
  attributes?: Record<string, unknown[]>;
}

/** Streamdown's sanitizer, also letting `<span>` carry a known tone or the thought voice and nothing else. */
export function withHighlights(sanitize: Pluggable | undefined): Pluggable {
  if (!Array.isArray(sanitize) || typeof sanitize[1] !== "object" || sanitize[1] === null) {
    throw new Error("Streamdown no longer provides its sanitizer");
  }
  const [plugin, schema] = sanitize as [Pluggable, SanitizeSchema];
  return [
    plugin,
    {
      ...schema,
      attributes: {
        ...schema.attributes,
        span: [
          ...(schema.attributes?.span ?? []),
          ["dataTone", ...HIGHLIGHT_TONES],
          ["dataVoice", THOUGHT_MARK],
        ],
      },
    },
  ] as Pluggable;
}
