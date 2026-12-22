import { REPLY_HELD_HEADER } from "@ephemera/core";
import type { UserInstance } from "./persistence/store.ts";
import { perUserMap } from "./user.ts";

/**
 * How many replies one user's tabs can have held at once. A further one takes
 * the place of the oldest nobody is reading, or is not held past its own
 * connection while all of them are being read.
 */
export const MAX_HELD_PER_USER = 8;

/**
 * How long a release that found nothing to end is remembered, and how many
 * per user: a tab's Stop can reach the server before the request it stops.
 */
export const RELEASED_MEMORY_MS = 60_000;
export const MAX_RELEASED_PER_USER = 16;

interface Held {
  /** The stream's bytes so far, in order: chat content, in memory only. */
  chunks: Uint8Array[];
  length: number;
  /** The stream ended on its own: nothing more is appended. */
  closed: boolean;
  dropped: boolean;
  /** Responses reading it now. */
  readers: number;
  /** How long it may stay without a reader; 0 ends it with its last one. */
  windowMs: number;
  headers: Headers;
  /** Readers waiting for the next bytes, the end or the drop. */
  waiting: Set<() => void>;
  /** Lets every waiting reader look again. */
  wake: () => void;
  /** Ends each response reading it, whatever that response still has queued. */
  ending: Set<() => void>;
  unattended: ReturnType<typeof setTimeout> | undefined;
  drop: () => void;
}

export type Attached = Response | "complete" | "gone";

/**
 * Chat replies held for their tabs (PRINCIPLES.md 1). A phone that suspends
 * its browser cuts the connection while the model still writes, so a reply's
 * stream is read into memory here, apart from the response that carries it:
 * the model call runs on, and the tab that sent it reads on from the byte it
 * stopped at (`attach`) under the id only its own memory holds. Each user's
 * replies live in a map of their own instance, which stays in use meanwhile.
 *
 * A held reply ends, its model call stopped and its bytes forgotten, at the
 * first of: the tab's `release` (the reply arrived, Stop, Clear, leaving the
 * page), `holdMs` without a reader, and `lifetimeMs` after it began, whoever
 * still reads it. Once `stopping` aborts, nothing outlives its last reader.
 *
 * A reply that is not held is not read into memory either: with `holdMs` 0,
 * without an id, past the user's count, or under an id already released, its
 * response is the stream itself and its model call ends with its connection
 * (at once under a released id).
 */
export function createHeldReplies(options: {
  holdMs: number;
  lifetimeMs: number;
  stopping?: AbortSignal | undefined;
}) {
  const { stopping } = options;
  const heldBy = perUserMap<Held>();
  /** Ids released before their request arrived, each with the timer that forgets it. */
  const releasedBy = perUserMap<ReturnType<typeof setTimeout>>();

  /** Whether `id` was released before now; asking forgets it. */
  const wasReleased = (user: UserInstance, id: string) => {
    const released = releasedBy(user);
    const timer = released.get(id);
    if (timer === undefined) return false;
    clearTimeout(timer);
    released.delete(id);
    return true;
  };

  /**
   * One response's view of the bytes from `from` on, following the stream
   * until it ends. The reader leaves when its body is cancelled or `left`,
   * its request's disconnect, aborts.
   *
   * A reader that left, or whose reply was dropped under it, has its stream
   * errored, not closed: a connection that stopped taking what it was given
   * is never asked for more, and closing would keep the bytes it left queued
   * and the response open. The tab sees a stream cut short of its last frame
   * (web `held-stream.ts`). No reason is given, so the runtime prints
   * nothing for a tab that went away.
   */
  const read = (held: Held, from: number, left: AbortSignal): ReadableStream<Uint8Array> => {
    // The chunk `from` falls in, and how far into it.
    let index = 0;
    let skip = from;
    while (index < held.chunks.length) {
      const size = held.chunks[index]?.byteLength ?? 0;
      if (skip < size) break;
      skip -= size;
      index += 1;
    }
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    let attached = true;
    const detach = () => {
      if (!attached) return;
      attached = false;
      left.removeEventListener("abort", end);
      held.ending.delete(end);
      held.readers -= 1;
      if (held.readers > 0 || held.dropped) return;
      if (held.windowMs <= 0) held.drop();
      else {
        held.unattended = setTimeout(held.drop, held.windowMs);
        held.unattended.unref?.();
      }
    };
    /** The stream is over: closed at the reply's own end, errored by `end`, or cancelled. */
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      detach();
      stream?.error();
      // A read waiting for bytes looks again and finds the stream over.
      held.wake();
    };
    held.readers += 1;
    clearTimeout(held.unattended);
    held.unattended = undefined;
    held.ending.add(end);
    left.addEventListener("abort", end, { once: true });
    return new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller;
        if (left.aborted) end();
      },
      async pull(controller) {
        for (;;) {
          if (over) return;
          const [first, ...rest] = held.chunks.slice(index);
          if (first !== undefined) {
            const head = skip > 0 ? first.subarray(skip) : first;
            index = held.chunks.length;
            skip = 0;
            // One write for whatever waited: a reader that returns takes the rest at once.
            controller.enqueue(rest.length === 0 ? head : Buffer.concat([head, ...rest]));
            return;
          }
          if (held.closed) {
            over = true;
            controller.close();
            detach();
            return;
          }
          const { promise, resolve } = Promise.withResolvers<void>();
          held.waiting.add(resolve);
          await promise;
        }
      },
      cancel() {
        over = true;
        detach();
      },
    });
  };

  return {
    /** Whether `id` names a reply of this user's that is held now. */
    has: (user: UserInstance, id: string) => heldBy(user).has(id),

    /**
     * Holds `source`, a streamed reply, and answers with its first reader,
     * which leaves with its request (`left`). `stop` ends the work behind it.
     * A reply that is not held (see above) is answered as it is: `stop`
     * follows `left`, and is called at once for a reply already released.
     */
    hold(
      user: UserInstance,
      id: string | undefined,
      source: Response,
      stop: () => void,
      left: AbortSignal,
    ): Response {
      if (source.body === null) return source;
      const held = heldBy(user);
      // The tab let this reply go before its request got here: nothing of it is wanted.
      const released = id !== undefined && wasReleased(user, id);
      const wanted = id !== undefined && !released && options.holdMs > 0 && !stopping?.aborted;
      // Room for this one: the oldest reply nobody reads gives way.
      if (wanted && held.size >= MAX_HELD_PER_USER) {
        for (const other of held.values()) {
          if (other.readers > 0) continue;
          other.drop();
          break;
        }
      }
      if (!wanted || held.size >= MAX_HELD_PER_USER) {
        // A released reply is not wanted even over a connection that still stands.
        if (released || left.aborted) stop();
        else left.addEventListener("abort", stop, { once: true });
        return source;
      }

      const upstream = source.body.getReader();
      const onStopping = () => {
        entry.windowMs = 0;
        if (entry.readers === 0) entry.drop();
      };
      const headers = new Headers(source.headers);
      // Tells the tab it can read on over another connection (core `REPLY_HELD_HEADER`).
      headers.set(REPLY_HELD_HEADER, "1");
      const entry: Held = {
        chunks: [],
        length: 0,
        closed: false,
        dropped: false,
        readers: 0,
        windowMs: options.holdMs,
        headers,
        waiting: new Set(),
        wake: () => {
          const waiting = [...entry.waiting];
          entry.waiting.clear();
          for (const resolve of waiting) resolve();
        },
        ending: new Set(),
        unattended: undefined,
        drop: () => {
          if (entry.dropped) return;
          entry.dropped = true;
          clearTimeout(entry.unattended);
          clearTimeout(lifetime);
          stopping?.removeEventListener("abort", onStopping);
          if (held.get(id) === entry) held.delete(id);
          entry.chunks = [];
          entry.length = 0;
          stop();
          void upstream.cancel().catch(() => {});
          for (const end of [...entry.ending]) end();
          entry.wake();
          user.leave();
        },
      };
      const lifetime = setTimeout(entry.drop, options.lifetimeMs);
      lifetime.unref?.();
      stopping?.addEventListener("abort", onStopping, { once: true });
      held.set(id, entry);
      user.enter();
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await upstream.read();
            if (entry.dropped) return;
            if (done) break;
            entry.chunks.push(value);
            entry.length += value.byteLength;
            entry.wake();
          }
          entry.closed = true;
          entry.wake();
        } catch {
          // The stream broke off (its deadline's grace ran out): nothing of it is kept.
          entry.drop();
        }
      })();
      return new Response(read(entry, 0, left), {
        status: source.status,
        statusText: source.statusText,
        headers,
      });
    },

    /**
     * The reply's bytes from `offset` on, for the tab that lost its
     * connection: `complete` when it ended and the tab has all of it, `gone`
     * when nothing is held under `id` for this user (released, timed out,
     * never held, or an offset past what was written).
     */
    attach(user: UserInstance, id: string, offset: number, left: AbortSignal): Attached {
      const entry = heldBy(user).get(id);
      if (entry === undefined || entry.dropped || offset > entry.length) return "gone";
      if (entry.closed && offset === entry.length) return "complete";
      return new Response(read(entry, offset, left), { status: 200, headers: entry.headers });
    },

    /**
     * The tab is done with the reply: its model call stops and nothing of it
     * stays. A release that finds nothing is remembered for a while, since it
     * can overtake its own request (a Stop right after Send, with the chat
     * still uploading): that request then holds nothing.
     */
    release(user: UserInstance, id: string): void {
      const entry = heldBy(user).get(id);
      if (entry !== undefined) {
        entry.drop();
        return;
      }
      const released = releasedBy(user);
      clearTimeout(released.get(id));
      released.delete(id);
      if (released.size >= MAX_RELEASED_PER_USER) {
        const [oldest] = released.keys();
        if (oldest !== undefined) {
          clearTimeout(released.get(oldest));
          released.delete(oldest);
        }
      }
      const timer = setTimeout(() => released.delete(id), RELEASED_MEMORY_MS);
      timer.unref?.();
      released.set(id, timer);
    },
  };
}

export type HeldReplies = ReturnType<typeof createHeldReplies>;
