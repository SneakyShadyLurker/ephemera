import { defineMiddleware } from "hono/handler";
import { USER_HEADER, usernameSchema } from "./identity.ts";
import { errorClass, type Logger } from "./log.ts";
import { type InstanceRegistry, RegistryClosed, type UserInstance } from "./persistence/store.ts";

export type UserEnv = {
  Variables: {
    user: UserInstance;
    /** Set on a streamed response (streams.ts): settles once the work it answers is done. */
    streaming?: Promise<void>;
  };
};

/** Picks what a route needs (a store) from the requester's instance. */
export type FromUser<T> = (c: { var: { user: UserInstance } }) => T;

/** One per-user in-memory map, isolated to each `UserInstance` via WeakMap (PRINCIPLES.md 2). */
export function perUserMap<V>(): (user: UserInstance) => Map<string, V> {
  const byUser = new WeakMap<UserInstance, Map<string, V>>();
  return (user) => {
    let map = byUser.get(user);
    if (map === undefined) {
      map = new Map();
      byUser.set(user, map);
    }
    return map;
  };
}

/** Logs a detached instance flush failure by error class only (PRINCIPLES.md 1). */
export const logFlushError = (log: Logger) => (error: unknown) => {
  log.error({ event: "instance.flush", errorClass: errorClass(error) });
};

/**
 * Resolves the requester's instance after the boundary admitted their
 * username, and makes every write the request caused durable before its
 * response completes. A plain response is answered only once its writes are
 * flushed, or with a 500 when the flush fails (the write stays dirty and the
 * next flush retries it). A stream, a response its route marked
 * (`markStreaming`), is flushed at its end, before it closes, and errors when
 * that flush fails; when the client goes away the flush runs on its own once
 * the stream's work settled. The instance counts as in use until the
 * response is done and its work settled, so idle eviction never drops it
 * mid-stream. A stream that breaks off ends its response at once, however
 * far behind the client is: nothing queued for a stalled connection is kept,
 * and the instance is no longer in use for it.
 */
export function withUser(registry: InstanceRegistry, log: Logger) {
  return defineMiddleware<UserEnv>(async (c, next) => {
    // The boundary admitted the header; parsing again only brands it.
    const username = usernameSchema.parse(c.req.header(USER_HEADER));
    let user: UserInstance;
    try {
      user = registry.instance(username);
    } catch (error) {
      if (error instanceof RegistryClosed) return c.json({ error: "unavailable" }, 503);
      // The registry logged the class (instance.open); the file is left as it is.
      return c.json({ error: "internal" }, 500);
    }
    c.set("user", user);
    user.enter();
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      user.leave();
    };
    const failed = logFlushError(log);

    try {
      await next();
    } catch (error) {
      // A route that wrote before it threw still has its writes made durable.
      await user.flushIfDirty().catch(failed);
      leave();
      throw error;
    }

    const response = c.res;
    const streaming = c.get("streaming");
    if (streaming !== undefined && response.body !== null) {
      const source = response.body.getReader();
      let settled = false;
      let cancelled = false;
      // The client went away or the stream broke off: the writes are flushed all the same,
      // once the work that may still write settled.
      const settle = () => {
        if (settled) return;
        settled = true;
        void streaming
          .then(() => user.flushIfDirty())
          .catch(failed)
          .finally(leave);
      };
      let outer: ReadableStreamDefaultController<Uint8Array> | undefined;
      const body = new ReadableStream<Uint8Array>(
        {
          start(controller) {
            outer = controller;
          },
          async pull(controller) {
            const { done, value } = await source.read();
            // The client went away meanwhile: its cancel settles the stream, once.
            if (cancelled) return;
            if (!done) {
              controller.enqueue(value);
              return;
            }
            settled = true;
            let flushed = true;
            try {
              await streaming;
              await user.flushIfDirty();
            } catch (error) {
              failed(error);
              flushed = false;
            } finally {
              leave();
            }
            if (cancelled) return;
            if (flushed) controller.close();
            else controller.error(new TypeError("flush_failed"));
          },
          cancel(reason) {
            cancelled = true;
            settle();
            return source.cancel(reason);
          },
        },
        // Nothing is read ahead of the client, as a pipe through a transform would not.
        { highWaterMark: 0 },
      );
      // Not left to the next read: a client that stopped reading would never make one, and a
      // pipe passes an error on only after the write it has under way (Streams, pipeTo).
      source.closed.catch((error: unknown) => {
        settle();
        outer?.error(error);
      });
      c.res = new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
      return;
    }

    try {
      await user.flushIfDirty();
    } catch (error) {
      failed(error);
      // A fresh response: nothing of the one the route made (its headers included) is kept.
      c.res = undefined;
      c.res = c.json({ error: "internal" }, 500);
    } finally {
      leave();
    }
  });
}
