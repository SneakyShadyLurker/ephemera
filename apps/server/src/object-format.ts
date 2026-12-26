import {
  type CallPurpose,
  chapterAnswerSchema,
  isRecord,
  memoryAnswerSchema,
  openingAnswerSchema,
} from "@ephemera/core";
import { z } from "zod";
import { countText } from "./tokens.ts";

export type ObjectCallEvent = Extract<
  CallPurpose,
  `memory.${string}` | `cast.${string}` | `figure.${string}`
>;

type Node =
  | { type: "string" | "integer" }
  | { type: "array"; items: Node }
  | {
      type: "object";
      properties: Record<string, Node>;
      required: string[];
      additionalProperties: false;
    };

// Project the three fixed memory shapes onto a small strict subset. Only
// structural keys travel. Defaults, bounds and refinements still apply locally.
function strictNode(node: unknown): Node | undefined {
  if (!isRecord(node)) return;
  if (node.type === "string" || node.type === "integer") return { type: node.type };
  if (node.type === "array") {
    const items = strictNode(node.items);
    return items ? { type: "array", items } : undefined;
  }
  if (node.type !== "object" || node.additionalProperties !== false || !isRecord(node.properties))
    return;
  const properties: Record<string, Node> = {};
  for (const [name, child] of Object.entries(node.properties)) {
    const property = strictNode(child);
    if (!property) return;
    properties[name] = property;
  }
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

const memoryShapes = {
  "memory.opening": openingAnswerSchema,
  "memory.chapter": chapterAnswerSchema,
  "memory.remember": memoryAnswerSchema,
};

function schemaFormat(event: keyof typeof memoryShapes) {
  const shape = z.toJSONSchema(memoryShapes[event], { target: "draft-07", unrepresentable: "any" });
  const schema = strictNode(shape);
  if (schema?.type !== "object") return;
  const format = {
    type: "json_schema" as const,
    json_schema: { name: event.replace(".", "_"), strict: true, schema },
  };
  return { format, tokens: countText(JSON.stringify(format)) };
}

const formats = new Map<keyof typeof memoryShapes, ReturnType<typeof schemaFormat>>();
const jsonObject = { format: { type: "json_object" as const }, tokens: 0 };
const text = { format: undefined, tokens: 0 };

// Unadvertised compatible routes stay on text. Recognize only known text
// families, never an arbitrary model behind a local proxy or an image route.
const textModel =
  /^(?:(?:openai|codex)[/:])?(?:gpt-(?:4o|4\.1|(?:[5-9]|[1-9]\d+)(?:\.\d+)?)|o[134]|codex)(?:[-:]|$)/i;
const otherModality = /(?:^|[-:])(?:audio|realtime|image|transcribe|tts|search)(?:[-:]|$)/i;

export function objectFormat(
  target: { model: string; structuredOutput?: "schema" | "json" | "text" },
  event: ObjectCallEvent,
) {
  const mode =
    target.structuredOutput ??
    (textModel.test(target.model) && !otherModality.test(target.model) ? "schema" : undefined);
  if (mode === undefined || mode === "text") return text;
  // Sparse cast deltas and figure extractions have dynamic subjects and optional fields.
  if (
    mode === "json" ||
    event === "cast.update" ||
    event === "cast.sheet" ||
    event === "figure.extract"
  )
    return jsonObject;
  if (!formats.has(event)) formats.set(event, schemaFormat(event));
  return formats.get(event) ?? jsonObject;
}
