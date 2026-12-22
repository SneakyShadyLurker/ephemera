import type { LanguageModelMiddleware } from "ai";
import { mapStream } from "./map-stream.ts";

/*
 * Auto-Parse: a reply that opens with
 * the preset's tag has the tag's content read out as reasoning. Only a
 * block at the start counts, so a story that mentions the tag later stays
 * text. The AI SDK's extractReasoningMiddleware matches the tag anywhere,
 * so it cannot hold that rule.
 */

type WrapStream = NonNullable<LanguageModelMiddleware["wrapStream"]>;
type Streamed = Awaited<ReturnType<Parameters<WrapStream>[0]["doStream"]>>;
type Part = Streamed["stream"] extends ReadableStream<infer T> ? T : never;

/** What a reply's text settles to, in order: the block's start, its text and its end, then the reply. */
interface Piece {
  type: "open" | "reasoning" | "close" | "text";
  text: string;
}

/** The length of the longest end of `text` that begins `tag`: the tag may arrive in pieces. */
function partialTail(text: string, tag: string): number {
  for (let length = Math.min(tag.length - 1, text.length); length > 0; length -= 1) {
    if (tag.startsWith(text.slice(-length))) return length;
  }
  return 0;
}

/**
 * Reads one text that arrives in pieces. Only a possible tag is held back,
 * until more text or the end settles it; a block never closed is reasoning
 * to its end, and the whitespace after a closed one is dropped.
 */
function leadingBlock(tag: string) {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  let phase: "start" | "reasoning" | "closed" | "text" = "start";
  let held = "";
  return function* read(delta: string, end = false): Generator<Piece> {
    held += delta;
    if (phase === "start") {
      const lead = held.trimStart();
      if (!end && lead.length < open.length && open.startsWith(lead)) return;
      phase = lead.startsWith(open) ? "reasoning" : "text";
      if (phase === "reasoning") {
        held = lead.slice(open.length);
        yield { type: "open", text: "" };
      }
    }
    if (phase === "reasoning") {
      const at = held.indexOf(close);
      const settled = at !== -1 ? at : held.length - (end ? 0 : partialTail(held, close));
      if (settled > 0) yield { type: "reasoning", text: held.slice(0, settled) };
      held = held.slice(settled);
      if (at === -1 && !end) return;
      yield { type: "close", text: "" };
      held = held.slice(close.length);
      phase = "closed";
    }
    if (phase === "closed") {
      held = held.trimStart();
      if (held !== "") phase = "text";
    }
    if (held !== "") yield { type: "text", text: held };
    held = "";
  };
}

export function startReasoningMiddleware(tag: string): LanguageModelMiddleware {
  return {
    // The stream sends a reply's text as one part, so its pieces are read as one text here too.
    wrapGenerate: async ({ doGenerate }) => {
      const result = await doGenerate();
      const texts = result.content.filter((part) => part.type === "text");
      const pieces = [...leadingBlock(tag)(texts.map((part) => part.text).join(""), true)];
      if (pieces[0]?.type !== "open") return result;
      const joined = (type: "reasoning" | "text") =>
        pieces.map((piece) => (piece.type === type ? piece.text : "")).join("");
      const [first] = texts;
      const text = joined("text");
      return {
        ...result,
        content: result.content.flatMap((part): typeof result.content => {
          if (part.type !== "text") return [part];
          if (part !== first) return [];
          const block = { type: "reasoning" as const, text: joined("reasoning") };
          return text === "" ? [block] : [block, { ...part, text }];
        }),
      };
    },
    wrapStream: async ({ doStream }) => {
      const { stream, ...rest } = await doStream();
      /** Each open text: its reader, and its start part, held so that reasoning comes first. */
      const texts = new Map<string, { read: ReturnType<typeof leadingBlock>; start: Part[] }>();
      const settle = (id: string, delta: string, end: boolean): Part[] => {
        const text = texts.get(id);
        if (text === undefined) return [];
        const block = `${id}-reasoning`;
        return [...text.read(delta, end)].flatMap((piece): Part[] => {
          if (piece.type === "open") return [{ type: "reasoning-start", id: block }];
          if (piece.type === "close") return [{ type: "reasoning-end", id: block }];
          if (piece.type === "reasoning")
            return [{ type: "reasoning-delta", id: block, delta: piece.text }];
          return [...text.start.splice(0), { type: "text-delta", id, delta: piece.text }];
        });
      };
      return {
        ...rest,
        stream: mapStream<Part>(stream, {
          chunk(part) {
            if (part.type === "text-start") {
              texts.set(part.id, { read: leadingBlock(tag), start: [part] });
              return [];
            }
            if (part.type === "text-delta" && texts.has(part.id))
              return settle(part.id, part.delta, false);
            if (part.type !== "text-end") return [part];
            const settled = settle(part.id, "", true);
            const start = texts.get(part.id)?.start ?? [];
            texts.delete(part.id);
            return [...settled, ...start, part];
          },
          // A stream that ends without closing its text still keeps every character.
          end: () => [...texts.keys()].flatMap((id) => settle(id, "", true)),
        }),
      };
    },
  };
}
