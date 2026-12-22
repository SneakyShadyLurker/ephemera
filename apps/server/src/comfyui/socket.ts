import { CREATOR_ART, parseJson } from "@ephemera/core";
import { z } from "zod";
import { untilAborted, within } from "../lifetime.ts";
import { ComfyuiError } from "./failure.ts";
import { STATUS_TIMEOUT_MS } from "./timing.ts";
import { MAX_SMALL_BYTES } from "./transport.ts";

/** The part of a WebSocket the client uses; Bun's native WebSocket satisfies it. */
export interface ComfySocket {
  binaryType: string;
  addEventListener(type: "open" | "close" | "error", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
  send?(data: string): void;
}

/** Bun's WebSocket options the client sets: the bearer token and the pinned CA. */
interface ComfySocketOptions {
  headers: Record<string, string>;
  tls?: { ca: string };
}

export type ComfySocketFactory = (url: string, options: ComfySocketOptions) => ComfySocket;

/**
 * Bun's WebSocket takes headers and TLS options; the DOM typings the web app
 * compiles this module with know only protocols.
 */
type BunSocketConstructor = new (url: string, options: ComfySocketOptions) => ComfySocket;
const isSocketConstructor = (value: unknown): value is BunSocketConstructor =>
  typeof value === "function";

export const bunSocket: ComfySocketFactory = (url, options) => {
  const Socket: unknown = globalThis.WebSocket;
  if (!isSocketConstructor(Socket)) throw new ComfyuiError("socket");
  return new Socket(url, options);
};

/** A binary frame's envelope around its image, and room for the run's text frames. */
const FRAME_SLACK_BYTES = 64 * 1024;
const MAX_FRAME_BYTES = CREATOR_ART.imageBytes + FRAME_SLACK_BYTES;
const MAX_WAITING_BYTES = CREATOR_ART.batchBytes + FRAME_SLACK_BYTES;

/** An open socket's frames, in order. */
export interface ComfyLink {
  /** The next frame, null once the socket closed, or undefined when `waitMs` passed first. */
  next(waitMs?: number): Promise<string | Uint8Array | null | undefined>;
  close(): void;
}

const bytesOf = (data: unknown): Uint8Array | undefined =>
  data instanceof ArrayBuffer
    ? new Uint8Array(data)
    : ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : undefined;

/**
 * Opens a socket and holds its frames from the moment it exists, so no early
 * one is lost; `signal` closes it. Without `pictures`, binary frames are
 * dropped. A frame over its cap, or a backlog over the batch's, closes the
 * socket and fails the run as oversized before more is held.
 */
export async function openLink(
  create: () => ComfySocket,
  signal: AbortSignal,
  pictures: boolean,
): Promise<ComfyLink> {
  signal.throwIfAborted();
  const socket = create();
  const opened = Promise.withResolvers<boolean>();
  const frames: (string | Uint8Array)[] = [];
  let waiting = 0;
  let ended: "closed" | "oversized" | undefined;
  let wake = () => {};
  const end = (reason: "closed" | "oversized") => {
    ended ??= reason;
    opened.resolve(false);
    wake();
  };
  socket.binaryType = "arraybuffer";
  socket.addEventListener("open", () => opened.resolve(true));
  socket.addEventListener("close", () => end("closed"));
  socket.addEventListener("error", () => end("closed"));
  socket.addEventListener("message", ({ data }) => {
    const frame = typeof data === "string" ? data : pictures ? bytesOf(data) : undefined;
    if (frame === undefined || ended !== undefined) return;
    waiting += frame.length;
    const cap = typeof frame === "string" ? MAX_SMALL_BYTES : MAX_FRAME_BYTES;
    if (frame.length > cap || waiting > MAX_WAITING_BYTES) {
      frames.length = 0;
      end("oversized");
      socket.close();
      return;
    }
    frames.push(frame);
    wake();
  });
  signal.addEventListener("abort", () => socket.close(), { once: true });

  if (!(await untilAborted(opened.promise, within(signal, STATUS_TIMEOUT_MS)))) {
    socket.close();
    signal.throwIfAborted();
    throw new ComfyuiError(ended === "oversized" ? "oversized" : "socket");
  }
  socket.send?.(
    JSON.stringify({ type: "feature_flags", data: { supports_preview_metadata: true } }),
  );
  return {
    async next(waitMs) {
      if (frames.length === 0 && ended === undefined) {
        const { promise, resolve } = Promise.withResolvers<void>();
        wake = resolve;
        const timer = waitMs === undefined ? undefined : setTimeout(resolve, waitMs);
        await untilAborted(promise, signal);
        clearTimeout(timer);
      }
      signal.throwIfAborted();
      if (ended === "oversized") throw new ComfyuiError("oversized");
      const frame = frames.shift();
      waiting -= frame?.length ?? 0;
      return frame ?? (ended === undefined ? undefined : null);
    },
    close: () => socket.close(),
  };
}

const frameMetadataSchema = z.object({ prompt_id: z.string(), node_id: z.string() });

/**
 * The PNG in a SaveImageWebsocket frame: event 1 (image) with format 2 (PNG),
 * or event 4 with JSON metadata naming this prompt and its output node.
 */
export function framedPng(
  frame: Uint8Array,
  promptId: string,
  output: string,
): Uint8Array | undefined {
  if (frame.byteLength <= 8) return undefined;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const event = view.getUint32(0);
  if (event === 1 && view.getUint32(4) === 2) return frame.subarray(8);
  const start = 8 + view.getUint32(4);
  if (event !== 4 || start >= frame.byteLength || start > MAX_SMALL_BYTES + 8)
    throw new ComfyuiError("invalid_output");
  const metadata = frameMetadataSchema.safeParse(
    parseJson(new TextDecoder().decode(frame.subarray(8, start))),
  );
  if (!metadata.success) throw new ComfyuiError("invalid_output");
  const { prompt_id, node_id } = metadata.data;
  return prompt_id === promptId && node_id === output ? frame.subarray(start) : undefined;
}
