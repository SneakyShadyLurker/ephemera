import type { z } from "zod";
import type { UpstreamFetch } from "../catalog.ts";
import { readBoundedJson, untilAborted, within } from "../lifetime.ts";
import { ComfyuiError, type ComfyuiFailure } from "./failure.ts";
import type { ComfySocket, ComfySocketFactory } from "./socket.ts";

/*
 * The one way out to a ComfyUI address (PRINCIPLES.md 2): the origin check,
 * the bearer token and the pinned CA on every request and the WebSocket,
 * redirects refused, and answers read within a bound and a schema.
 */

/** Handshake, lease and submit answers, and one text frame. */
export const MAX_SMALL_BYTES = 64 * 1024;
/** Attempts of a download, a renewal or a cleanup request before it counts as failed. */
const ATTEMPTS = 3;

/** Which failure an error status is, where a request gives one its own meaning. */
type StatusFailures = Partial<Record<number, ComfyuiFailure>>;
const STATUS_FAILURES: StatusFailures = { 401: "unauthorized", 403: "unauthorized" };

/** A request's method and body: a string is JSON, bytes go as they are. */
interface HostRequest {
  method?: "POST" | "PUT" | "DELETE";
  body?: string | Uint8Array<ArrayBuffer>;
}

/** One checked ComfyUI address. */
export interface ComfyHost {
  /** The address without trailing slashes. */
  href: string;
  /** One request; a redirect is refused, never followed. */
  call(path: string, signal: AbortSignal, request?: HostRequest): Promise<Response>;
  /** A request whose answer only needs to be a success. */
  send(path: string, signal: AbortSignal, request: HostRequest): Promise<void>;
  /** The WebSocket under a client id of the caller's choosing. */
  socket(clientId: string): ComfySocket;
}

export const discard = async (response: Response) => {
  await response.body?.cancel().catch(() => {});
};

/** An error status that says nothing about the request itself: it may still have been taken. */
export const isTransient = (status: number) => status === 408 || status === 429 || status >= 500;

/** Fails an error status without reading its body, which may echo the prompt. */
export async function ok(response: Response, failures: StatusFailures = {}): Promise<Response> {
  if (response.ok) return response;
  await discard(response);
  const { status } = response;
  const reason = failures[status] ?? STATUS_FAILURES[status] ?? "unreachable";
  throw new ComfyuiError(reason, "comfyui", isTransient(status));
}

interface AnswerBounds {
  /** What an answer `schema` refuses fails as. */
  invalid?: ComfyuiFailure;
  max?: number;
}

/** A body's JSON as `schema` reads it, whatever the status. */
export async function bodyOf<T>(
  response: Response,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  { invalid = "invalid_response", max = MAX_SMALL_BYTES }: AnswerBounds = {},
): Promise<T> {
  const read = await readBoundedJson(response, max, signal);
  signal.throwIfAborted();
  if (!read.ok) throw new ComfyuiError("oversized");
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) throw new ComfyuiError(invalid);
  return parsed.data;
}

/** A successful answer's JSON as `schema` reads it. */
export const answer = async <T>(
  response: Response,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  { failures, ...bounds }: AnswerBounds & { failures?: StatusFailures } = {},
): Promise<T> => bodyOf(await ok(response, failures), schema, signal, bounds);

/** Waits `ms`; rejects once `signal` aborts first. */
export async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, ms);
  await untilAborted(promise, signal);
  clearTimeout(timer);
  signal.throwIfAborted();
}

/**
 * A request tried up to `ATTEMPTS` times, each on a deadline of its own,
 * while `again` says the failure may pass: by default any but an answered
 * one, unless its status is transient.
 */
export async function retried<T>(
  request: (signal: AbortSignal) => Promise<T>,
  options: {
    signal: AbortSignal;
    timeoutMs: number;
    pauseMs: number;
    again?: (error: unknown) => boolean;
  },
): Promise<T> {
  const { signal, again = (error) => !(error instanceof ComfyuiError) || error.transient } =
    options;
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await request(within(signal, options.timeoutMs));
    } catch (error) {
      if (signal.aborted || attempt === ATTEMPTS || !again(error)) throw error;
    }
    await sleep(options.pauseMs, signal);
  }
}

export function createTransport(deps: {
  fetch: UpstreamFetch;
  socket: ComfySocketFactory;
  apiKey: string | undefined;
  ca: string | undefined;
  allowedOrigins: readonly string[];
}) {
  const headers: Record<string, string> =
    deps.apiKey === undefined ? {} : { Authorization: `Bearer ${deps.apiKey}` };
  const tls = deps.ca === undefined ? {} : { tls: { ca: deps.ca } };
  const allowedOrigins = new Set(deps.allowedOrigins);

  /** Whether an address may be called at all: its origin is one the server's environment allows. */
  const allows = (baseUrl: string): boolean =>
    URL.canParse(baseUrl) && allowedOrigins.has(new URL(baseUrl).origin);

  /**
   * The checks before anything leaves for an address, the bearer token
   * included: an allowed origin, http or https, and no token in clear text.
   */
  function host(baseUrl: string): ComfyHost {
    if (!allows(baseUrl)) throw new ComfyuiError("not_allowed", "not_allowed");
    const base = new URL(baseUrl);
    if (!/^https?:$/.test(base.protocol)) throw new ComfyuiError("unreachable");
    if (deps.apiKey !== undefined && base.protocol !== "https:") throw new ComfyuiError("insecure");
    const href = base.href.replace(/\/+$/, "");

    const call: ComfyHost["call"] = async (path, signal, { method = "GET", body } = {}) => {
      const type = typeof body === "string" ? "application/json" : "application/octet-stream";
      const request: RequestInit & { tls?: { ca: string } } = {
        method,
        headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": type }) },
        body: body ?? null,
        redirect: "manual",
        signal,
        ...tls,
      };
      const response = await deps.fetch(new URL(`${href}${path}`), request);
      if (response.status < 300 || response.status >= 400) return response;
      await discard(response);
      throw new ComfyuiError("unreachable");
    };
    return {
      href,
      call,
      send: async (path, signal, request) => {
        await discard(await ok(await call(path, signal, request)));
      },
      socket: (clientId) =>
        deps.socket(`${href.replace(/^http/, "ws")}/ws?clientId=${clientId}`, { headers, ...tls }),
    };
  }

  return { allows, host };
}
