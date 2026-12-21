import { REPLY_HELD_HEADER } from "@ephemera/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHeldReplies,
  MAX_HELD_PER_USER,
  MAX_RELEASED_PER_USER,
  RELEASED_MEMORY_MS,
} from "../src/held.ts";
import type { UserInstance } from "../src/persistence/store.ts";
import { TEST_USER } from "./helpers.ts";

const encoder = new TextEncoder();
const HOLD_MS = 5_000;
const LIFETIME_MS = 60_000;

/** A user whose instance counts how often it is held in use. */
function fakeUser() {
  const uses = { entered: 0, left: 0 };
  const user = {
    username: TEST_USER,
    calibration: new Map<string, number>(),
    enter: () => {
      uses.entered += 1;
    },
    leave: () => {
      uses.left += 1;
    },
    flushIfDirty: async () => {},
  } as unknown as UserInstance;
  return { user, uses };
}

/** A reply's stream as the chat route hands it over, written by the test. */
function source() {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const state = { cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    start(started) {
      controller = started;
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return {
    state,
    response: new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
    write: (text: string) => controller?.enqueue(encoder.encode(text)),
    close: () => controller?.close(),
    error: () => controller?.error(new Error("broke off")),
  };
}

const connected = () => new AbortController().signal;
const text = (response: Response) => response.text();
/** A response cut short of its reply: its stream breaks off, with no reason given. */
const cutShort = (reading: Promise<string>) => expect(reading).rejects.toBeUndefined();

afterEach(() => {
  vi.useRealTimers();
});

describe("held replies", () => {
  it("gives the first reader the whole stream", async () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    const reply = source();
    const response = held.hold(user, "a", reply.response, () => {}, connected());
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    reply.write("one ");
    reply.write("two ");
    reply.close();
    expect(await text(response)).toBe("one two ");
  });

  it("says on every response of a held reply that it is held", async () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    const reply = source();
    const first = held.hold(user, "a", reply.response, () => {}, connected());
    expect(first.headers.get(REPLY_HELD_HEADER)).toBe("1");
    const again = held.attach(user, "a", 0, connected());
    expect(again).toBeInstanceOf(Response);
    if (again instanceof Response) {
      expect(again.headers.get(REPLY_HELD_HEADER)).toBe("1");
      expect(again.headers.get("Content-Type")).toBe("text/event-stream");
    }
    held.release(user, "a");
  });

  it("reads on from every offset, inside a chunk as well as between two", async () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    const reply = source();
    const first = held.hold(user, "a", reply.response, () => {}, connected());
    const chunks = ["data: one\n\n", "", "d", "ata: two\n\n", "data: [DONE]\n\n"];
    for (const chunk of chunks) reply.write(chunk);
    reply.close();
    const whole = chunks.join("");
    expect(await text(first)).toBe(whole);
    for (let offset = 0; offset < whole.length; offset++) {
      const attached = held.attach(user, "a", offset, connected());
      if (!(attached instanceof Response)) throw new Error(`offset ${offset}: ${attached}`);
      expect(attached.status).toBe(200);
      expect(attached.headers.get("Content-Type")).toBe("text/event-stream");
      expect(await text(attached)).toBe(whole.slice(offset));
    }
    expect(held.attach(user, "a", whole.length, connected())).toBe("complete");
    expect(held.attach(user, "a", whole.length + 1, connected())).toBe("gone");
  });

  it("lets a reader that returns mid-stream follow it to the end", async () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    const reply = source();
    const left = new AbortController();
    const first = held.hold(user, "a", reply.response, () => {}, left.signal);
    reply.write("one ");
    left.abort();
    await cutShort(text(first));
    reply.write("two ");
    const attached = held.attach(user, "a", 2, connected());
    if (!(attached instanceof Response)) throw new Error(attached);
    const rest = text(attached);
    reply.write("three");
    reply.close();
    expect(await rest).toBe("e two three");
  });

  it("stops and forgets a reply nobody read for the hold window", async () => {
    vi.useFakeTimers();
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user, uses } = fakeUser();
    const reply = source();
    const stop = vi.fn();
    const left = new AbortController();
    held.hold(user, "a", reply.response, stop, left.signal);
    reply.write("one ");
    left.abort();
    await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
    expect(stop).not.toHaveBeenCalled();
    expect(held.has(user, "a")).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(stop).toHaveBeenCalledOnce();
    expect(reply.state.cancelled).toBe(true);
    expect(held.attach(user, "a", 0, connected())).toBe("gone");
    expect(uses).toEqual({ entered: 1, left: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts the window again each time the last reader leaves", async () => {
    vi.useFakeTimers();
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    const reply = source();
    const stop = vi.fn();
    const left = new AbortController();
    held.hold(user, "a", reply.response, stop, left.signal);
    left.abort();
    await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
    const back = new AbortController();
    expect(held.attach(user, "a", 0, back.signal)).toBeInstanceOf(Response);
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(stop).not.toHaveBeenCalled();
    back.abort();
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("keeps a reply that ended until the tab releases it", async () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user, uses } = fakeUser();
    const reply = source();
    const stop = vi.fn();
    const first = held.hold(user, "a", reply.response, stop, connected());
    reply.write("one");
    reply.close();
    expect(await text(first)).toBe("one");
    expect(held.attach(user, "a", 3, connected())).toBe("complete");
    held.release(user, "a");
    expect(held.attach(user, "a", 3, connected())).toBe("gone");
    expect(stop).toHaveBeenCalledOnce();
    expect(uses).toEqual({ entered: 1, left: 1 });
    held.release(user, "a");
    expect(uses.left).toBe(1);
  });

  it("ends a reader's stream when the tab releases the reply under it", async () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    const reply = source();
    const first = held.hold(user, "a", reply.response, () => {}, connected());
    reply.write("one");
    const reading = text(first);
    held.release(user, "a");
    await cutShort(reading);
    expect(reply.state.cancelled).toBe(true);
  });

  it("ends a reader that stopped taking the stream, with what it left queued", async () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user, uses } = fakeUser();
    const reply = source();
    const first = held.hold(user, "a", reply.response, () => {}, connected());
    const reader = (first.body as ReadableStream<Uint8Array>).getReader();
    reply.write("one");
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("one");
    // The connection stalls: one chunk waits in its queue and nothing asks for the next.
    reply.write("two");
    reply.write("three");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const closed = expect(reader.closed).rejects.toBeUndefined();
    held.release(user, "a");
    await closed;
    await expect(reader.read()).rejects.toBeUndefined();
    expect(uses).toEqual({ entered: 1, left: 1 });
  });

  it("ends a stalled reader whose connection went away", async () => {
    vi.useFakeTimers();
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    const reply = source();
    const stop = vi.fn();
    const left = new AbortController();
    const first = held.hold(user, "a", reply.response, stop, left.signal);
    const reader = (first.body as ReadableStream<Uint8Array>).getReader();
    reply.write("one");
    await vi.advanceTimersByTimeAsync(1);
    const closed = expect(reader.closed).rejects.toBeUndefined();
    left.abort();
    await closed;
    // The reply itself stays for its window: only that response is over.
    expect(held.has(user, "a")).toBe(true);
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(stop).toHaveBeenCalledOnce();
  });

  it.each([
    ["the hold is off", 0, "a"],
    ["the request named no stream", HOLD_MS, undefined],
  ] as const)("ends the reply with its connection when %s", async (_, holdMs, id) => {
    const held = createHeldReplies({ holdMs, lifetimeMs: LIFETIME_MS });
    const { user, uses } = fakeUser();
    const stop = vi.fn();
    const left = new AbortController();
    const reply = source();
    const first = held.hold(user, id, reply.response, stop, left.signal);
    // The stream itself, read into nothing; no header says it could be read on elsewhere.
    expect(first).toBe(reply.response);
    expect(first.headers.has(REPLY_HELD_HEADER)).toBe(false);
    reply.write("one");
    if (id !== undefined) {
      expect(held.has(user, id)).toBe(false);
      expect(held.attach(user, id, 0, connected())).toBe("gone");
    }
    expect(stop).not.toHaveBeenCalled();
    left.abort();
    expect(stop).toHaveBeenCalledOnce();
    // Its request alone keeps the user's instance in use (user.ts).
    expect(uses).toEqual({ entered: 0, left: 0 });
  });

  it("stops at once a reply whose connection was gone before it began", () => {
    const held = createHeldReplies({ holdMs: 0, lifetimeMs: LIFETIME_MS });
    const stop = vi.fn();
    held.hold(fakeUser().user, "a", source().response, stop, AbortSignal.abort());
    expect(stop).toHaveBeenCalledOnce();
  });

  it("holds nothing of a reply its tab released before the request arrived", () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user, uses } = fakeUser();
    const other = fakeUser().user;
    held.release(user, "a");
    held.release(user, "b");

    // Another user's request under the same id is its own.
    const theirs = held.hold(other, "a", source().response, () => {}, connected());
    expect(theirs.headers.get(REPLY_HELD_HEADER)).toBe("1");

    // Its connection still stands, and its model call stops all the same.
    const stop = vi.fn();
    const reply = source();
    const response = held.hold(user, "a", reply.response, stop, connected());
    expect(stop).toHaveBeenCalledOnce();
    expect(response).toBe(reply.response);
    expect(response.headers.has(REPLY_HELD_HEADER)).toBe(false);
    expect(held.has(user, "a")).toBe(false);
    expect(uses).toEqual({ entered: 0, left: 0 });

    // The release ended that one request: the id names a reply again.
    const again = held.hold(user, "a", source().response, () => {}, connected());
    expect(again.headers.get(REPLY_HELD_HEADER)).toBe("1");
    expect(held.has(user, "a")).toBe(true);
  });

  it("forgets an early release after a while, and the oldest past a count", async () => {
    vi.useFakeTimers();
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    /** Whether a request under `id` is held; one that is, is let go again. */
    const holds = (id: string) => {
      held.hold(user, id, source().response, () => {}, connected());
      const is = held.has(user, id);
      if (is) held.release(user, id);
      return is;
    };

    held.release(user, "late");
    await vi.advanceTimersByTimeAsync(RELEASED_MEMORY_MS - 1);
    held.release(user, "later");
    await vi.advanceTimersByTimeAsync(1);
    expect(holds("late")).toBe(true);
    expect(holds("later")).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    for (let index = 0; index <= MAX_RELEASED_PER_USER; index++) held.release(user, `id-${index}`);
    expect(vi.getTimerCount()).toBe(MAX_RELEASED_PER_USER);
    expect(holds("id-0")).toBe(true);
    expect(holds(`id-${MAX_RELEASED_PER_USER}`)).toBe(false);
    await vi.advanceTimersByTimeAsync(RELEASED_MEMORY_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends every reply at its lifetime, whoever still reads it", async () => {
    vi.useFakeTimers();
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    const reply = source();
    const stop = vi.fn();
    const first = held.hold(user, "a", reply.response, stop, connected());
    reply.write("one");
    const cut = cutShort(text(first));
    await vi.advanceTimersByTimeAsync(LIFETIME_MS);
    expect(stop).toHaveBeenCalledOnce();
    await cut;
    expect(reply.state.cancelled).toBe(true);
    expect(held.has(user, "a")).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("forgets a reply whose stream broke off", async () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    const reply = source();
    const stop = vi.fn();
    const first = held.hold(user, "a", reply.response, stop, connected());
    reply.write("one");
    const reading = text(first);
    reply.error();
    await cutShort(reading);
    expect(stop).toHaveBeenCalledOnce();
    expect(held.has(user, "a")).toBe(false);
  });

  it("holds each user's replies apart", () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const owner = fakeUser().user;
    const other = fakeUser().user;
    const reply = source();
    held.hold(owner, "a", reply.response, () => {}, connected());
    reply.write("one");
    expect(held.has(other, "a")).toBe(false);
    expect(held.attach(other, "a", 0, connected())).toBe("gone");
    held.release(other, "a");
    expect(held.has(owner, "a")).toBe(true);
  });

  it("makes room for a new reply by ending the oldest nobody reads", () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    const stops = Array.from({ length: MAX_HELD_PER_USER + 1 }, () => vi.fn());
    const readers = stops.map(() => new AbortController());
    stops.forEach((stop, index) => {
      // The second one lost its reader; every other one is being read.
      if (index === MAX_HELD_PER_USER) readers[1]?.abort();
      held.hold(
        user,
        `id-${index}`,
        source().response,
        stop,
        (readers[index] as AbortController).signal,
      );
    });
    expect(stops.map((stop) => stop.mock.calls.length)).toEqual(
      stops.map((_, index) => (index === 1 ? 1 : 0)),
    );
    expect(held.has(user, "id-1")).toBe(false);
    expect(held.has(user, `id-${MAX_HELD_PER_USER}`)).toBe(true);
  });

  it("does not hold a further reply while every held one is being read", () => {
    const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS });
    const { user } = fakeUser();
    for (let index = 0; index < MAX_HELD_PER_USER; index++) {
      held.hold(user, `id-${index}`, source().response, () => {}, connected());
    }
    const stop = vi.fn();
    const left = new AbortController();
    held.hold(user, "further", source().response, stop, left.signal);
    left.abort();
    expect(stop).toHaveBeenCalledOnce();
    expect(held.has(user, "further")).toBe(false);
    expect(held.has(user, "id-0")).toBe(true);
  });

  it("keeps nothing past its last reader once the server stops", () => {
    const stopping = new AbortController();
    const held = createHeldReplies({
      holdMs: HOLD_MS,
      lifetimeMs: LIFETIME_MS,
      stopping: stopping.signal,
    });
    const { user } = fakeUser();
    const unread = vi.fn();
    const gone = new AbortController();
    held.hold(user, "unread", source().response, unread, gone.signal);
    gone.abort();
    const read = vi.fn();
    const reading = new AbortController();
    held.hold(user, "read", source().response, read, reading.signal);

    stopping.abort();
    expect(unread).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    reading.abort();
    expect(read).toHaveBeenCalledOnce();

    const late = vi.fn();
    const after = new AbortController();
    held.hold(user, "late", source().response, late, after.signal);
    after.abort();
    expect(late).toHaveBeenCalledOnce();
  });
});
