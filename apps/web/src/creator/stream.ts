import {
  type ArtStreamEvent,
  type CallAccounting,
  type ComfyuiWorkflowOption,
  type CreatorArtRequest,
  type CreatorArtStatus,
  type CreatorBrainstormEvent,
  type CreatorBrainstormRequest,
  type CreatorCardEvent,
  type CreatorCardRequest,
  creatorArtStatusSchema,
  creatorArtWorkflowsSchema,
  creatorBrainstormEventSchema,
  creatorCardEventSchema,
  decodeArtFrames,
  parseJson,
} from "@ephemera/core";
import type { z } from "zod";
import { api } from "../api.ts";
import { refusedBeforeCall } from "../model-call.ts";

/*
 * The creator's card, brainstorm and art streams (PRINCIPLES.md 1): the
 * description or the brainstorm request goes out, the card, the ideas and the
 * portraits come back, and nothing here keeps any of them.
 * Every request goes through the API client's one fetch owner, which throws
 * `SignedOut` when the sign-in redirect answers instead of Ephemera.
 */

/** Why a creator stream gave no usable answer: an error status, or a body that is not the format. */
export class CreatorStreamError extends Error {
  override name = "CreatorStreamError";
  readonly reason: "http" | "stream";
  constructor(reason: "http" | "stream") {
    super(`Creator stream failed (${reason})`);
    this.reason = reason;
  }
}

/** A stream route's answer; one refused before any model call settles its receipt. */
export async function answered<T extends Response>(
  call: Promise<T>,
  onAccounting: ((accounting: CallAccounting) => void) | undefined,
): Promise<T> {
  const response = await call;
  refusedBeforeCall(response.status, onAccounting);
  return response;
}

/** A body's bytes as they arrive; an early return (a stopped card) or a failure cancels the rest. */
async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
      yield chunk.value;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/**
 * One validated event per line of an NDJSON body, as the bytes arrive in
 * chunks of any size. Blank lines are the server's keepalive and are
 * skipped. A line that is not JSON or not an event of `schema`, or a body
 * cut mid-line, fails the stream; the error names no content.
 */
export async function* readEvents<Event>(
  body: ReadableStream<Uint8Array>,
  schema: z.ZodType<Event>,
): AsyncGenerator<Event> {
  const decoder = new TextDecoder();
  // The open line's text so far, in the pieces it came in: only newly
  // arrived text is searched for its end.
  let open: string[] = [];
  for await (const chunk of chunksOf(body)) {
    // A character split across chunks waits for its other bytes.
    const lines = decoder.decode(chunk, { stream: true }).split("\n");
    const rest = lines.pop() ?? "";
    for (const end of lines) {
      const line = open.concat(end).join("");
      open = [];
      if (line.trim() === "") continue;
      const event = schema.safeParse(parseJson(line));
      if (!event.success) throw new CreatorStreamError("stream");
      yield event.data;
    }
    open.push(rest);
  }
  open.push(decoder.decode());
  if (open.join("").trim() !== "") throw new CreatorStreamError("stream");
}

/** The events of an NDJSON `response`; an error status or no body fails at once. */
export function events<Event>(response: Response, schema: z.ZodType<Event>): AsyncGenerator<Event> {
  if (!response.ok || response.body === null) throw new CreatorStreamError("http");
  return readEvents(response.body, schema);
}

/** Writes a card from the owner's description: text as written, then one result or error. */
export async function streamCard(
  request: CreatorCardRequest,
  signal: AbortSignal,
  onAccounting?: (accounting: CallAccounting) => void,
): Promise<AsyncGenerator<CreatorCardEvent>> {
  const call = api.creator.card.$post({ json: request }, { init: { signal } });
  return events(await answered(call, onAccounting), creatorCardEventSchema);
}

/** Brainstorms ten ideas for the request: the kind when classified, the ideas as written, then one result or error. */
export async function streamBrainstorm(
  request: CreatorBrainstormRequest,
  signal: AbortSignal,
  onAccounting?: (accounting: CallAccounting) => void,
): Promise<AsyncGenerator<CreatorBrainstormEvent>> {
  const call = api.creator.brainstorm.$post({ json: request }, { init: { signal } });
  return events(await answered(call, onAccounting), creatorBrainstormEventSchema);
}

/** Paints the card's four portraits: progress, the images, then done; or one error. */
export async function streamArt(
  request: CreatorArtRequest,
  signal: AbortSignal,
  onAccounting?: (accounting: CallAccounting) => void,
): Promise<AsyncGenerator<ArtStreamEvent>> {
  const call = api.creator.art.$post({ json: request }, { init: { signal } });
  return artEvents(await answered(call, onAccounting));
}

/** The art stream's events, decoded from its frames as they arrive. */
export async function* artEvents(response: Response): AsyncGenerator<ArtStreamEvent> {
  if (!response.ok || response.body === null) throw new CreatorStreamError("http");
  try {
    yield* decodeArtFrames(chunksOf(response.body));
  } catch {
    throw new CreatorStreamError("stream");
  }
}

/** The server's workflows and the user's, to choose from in Create with AI. */
export async function fetchArtWorkflows(signal?: AbortSignal): Promise<ComfyuiWorkflowOption[]> {
  const response = await api.creator.art.workflows.$get(
    undefined,
    signal ? { init: { signal } } : undefined,
  );
  if (!response.ok) throw new CreatorStreamError("http");
  return creatorArtWorkflowsSchema.parse(await response.json()).workflows;
}

/** Whether portraits can be painted with the saved address and the given workflow. */
export async function fetchArtStatus(
  workflow: string,
  signal?: AbortSignal,
): Promise<CreatorArtStatus> {
  const response = await api.creator.art.status.$get(
    { query: { workflow } },
    signal ? { init: { signal } } : undefined,
  );
  if (!response.ok) throw new CreatorStreamError("http");
  return creatorArtStatusSchema.parse(await response.json());
}
