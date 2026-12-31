import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHeldReplies,
  MAX_HELD_PER_USER,
  MAX_RELEASED_PER_USER,
  RELEASED_MEMORY_MS,
} from "../src/held.ts";
import type { UserInstance } from "../src/persistence/store.ts";

const HOLD_MS = 5_000;
const LIFETIME_MS = 60_000;

/** One user's held replies; `uses` counts how often the user's instance is kept in use. */
function setup(stopping?: AbortSignal) {
  const held = createHeldReplies({ holdMs: HOLD_MS, lifetimeMs: LIFETIME_MS, stopping });
  const uses = { entered: 0, left: 0 };
  const user = {
    enter: () => {
      uses.entered += 1;
    },
    leave: () => {
      uses.left += 1;
    },
    flushIfDirty: async () => {},
  } as unknown as UserInstance;
  /** Holds a reply under `id` whose stream the test writes; `left` is its connection. */
  const hold = (id: string) => {
    const encoder = new TextEncoder();
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const stop = vi.fn();
    const left = new AbortController();
    const response = held.hold(user, id, new Response(readable), stop, left.signal);
    return {
      stop,
      left,
      response,
      write: (text: string) => void writer.write(encoder.encode(text)).catch(() => {}),
      close: () => void writer.close(),
      breakOff: () => void writer.abort(),
    };
  };
  /** Reads on from `offset`: the response, or why there is none. */
  const attach = (id: string, offset: number, left = new AbortController().signal) =>
    held.attach(user, id, offset, left);
  return { held, user, uses, hold, attach };
}

const textOf = (attached: Response | string) =>
  typeof attached === "string" ? attached : attached.text();
/** A response cut short of its reply: its stream breaks off, with no reason given. */
const cutShort = (response: Response) => expect(response.text()).rejects.toBeUndefined();

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a held reply", () => {
  it("is read on from any byte, inside a piece as well as between two, and followed to its end", async () => {
    const { hold, attach } = setup();
    const reply = hold("a");
    reply.write("data: one\n\n");
    await vi.advanceTimersByTimeAsync(0);
    const early = attach("a", 3);
    reply.write("d");
    reply.write("ata: two\n\n");
    reply.close();
    const whole = "data: one\n\ndata: two\n\n";
    expect(await textOf(early)).toBe(whole.slice(3));
    expect(await reply.response.text()).toBe(whole);
    for (let offset = 0; offset < whole.length; offset++)
      expect(await textOf(attach("a", offset))).toBe(whole.slice(offset));
    expect(attach("a", whole.length)).toBe("complete");
    expect(attach("a", whole.length + 1)).toBe("gone");
  });

  it("ends once nobody read it for the hold's time, counted from its last reader", async () => {
    const { hold, attach, uses } = setup();
    const reply = hold("a");
    reply.write("one");
    reply.left.abort();
    await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
    const back = new AbortController();
    expect(attach("a", 0, back.signal)).toBeInstanceOf(Response);
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(reply.stop).not.toHaveBeenCalled();
    back.abort();
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(reply.stop).toHaveBeenCalledOnce();
    expect(attach("a", 0)).toBe("gone");
    expect(uses).toEqual({ entered: 1, left: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends at its lifetime or its release, whoever still reads it", async () => {
    const { held, user, hold, uses } = setup();
    const old = hold("a");
    old.write("one");
    const cut = cutShort(old.response);
    await vi.advanceTimersByTimeAsync(LIFETIME_MS);
    await cut;
    expect(old.stop).toHaveBeenCalledOnce();

    // A reader whose connection stalled with bytes still queued is ended too.
    const stalled = hold("b");
    const reader = (stalled.response.body as ReadableStream<Uint8Array>).getReader();
    for (const text of ["one", "two", "three"]) stalled.write(text);
    await vi.advanceTimersByTimeAsync(0);
    const closed = expect(reader.closed).rejects.toBeUndefined();
    held.release(user, "b");
    await closed;
    expect(stalled.stop).toHaveBeenCalledOnce();
    expect(uses).toEqual({ entered: 2, left: 2 });
  });

  it("is forgotten when its stream breaks off", async () => {
    const { held, user, hold } = setup();
    const reply = hold("a");
    reply.write("one");
    const cut = cutShort(reply.response);
    reply.breakOff();
    await cut;
    expect(reply.stop).toHaveBeenCalledOnce();
    expect(held.has(user, "a")).toBe(false);
  });

  it("is not begun when its release came first, which is remembered a while and once", async () => {
    const { held, user, hold } = setup();
    held.release(user, "a");
    held.release(user, "late");
    expect(hold("a").stop).toHaveBeenCalledOnce();
    expect(hold("a").stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RELEASED_MEMORY_MS);
    expect(hold("late").stop).not.toHaveBeenCalled();
    for (let at = 0; at <= MAX_RELEASED_PER_USER; at++) held.release(user, `id-${at}`);
    expect(hold("id-0").stop).not.toHaveBeenCalled();
    expect(hold(`id-${MAX_RELEASED_PER_USER}`).stop).toHaveBeenCalledOnce();
  });

  it("past the user's count takes the place of the oldest unread, or answers to its connection", () => {
    const { held, user, hold } = setup();
    const replies = Array.from({ length: MAX_HELD_PER_USER }, (_, at) => hold(`id-${at}`));
    const further = hold("further");
    expect(held.has(user, "further")).toBe(false);
    further.left.abort();
    expect(further.stop).toHaveBeenCalledOnce();
    replies[1]?.left.abort();
    hold("next");
    expect(held.has(user, "next")).toBe(true);
    expect(replies.map((reply) => reply.stop.mock.calls.length)).toEqual(
      replies.map((_, at) => (at === 1 ? 1 : 0)),
    );
  });

  it("does not outlive its last reader once the server stops", () => {
    const stopping = new AbortController();
    const { hold } = setup(stopping.signal);
    const [unread, read] = [hold("unread"), hold("read")];
    unread.left.abort();
    stopping.abort();
    expect(unread.stop).toHaveBeenCalledOnce();
    expect(read.stop).not.toHaveBeenCalled();
    read.left.abort();
    expect(read.stop).toHaveBeenCalledOnce();
  });
});
