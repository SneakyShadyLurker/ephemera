import { afterEach, describe, expect, it, vi } from "vitest";
import { heldStream, hiddenSince, RETRY_DELAYS_MS, type Reattached } from "./held-stream.ts";

const DONE = "data: [DONE]\n\n";
const encoder = new TextEncoder();

/** A body that delivers `chunks`, then closes, or breaks off as a dropped connection does. */
function body(chunks: string[], end: "close" | "break" = "close"): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream({
    pull(controller) {
      const chunk = chunks[index];
      index += 1;
      if (chunk !== undefined) controller.enqueue(encoder.encode(chunk));
      else if (end === "close") controller.close();
      else controller.error(new TypeError("body broke"));
    },
  });
}

const text = (stream: ReadableStream<Uint8Array>) => new Response(stream).text();

/** The page's visibility, as the stream asks for it. */
function page(hidden = false) {
  const listeners = new Set<() => void>();
  return {
    listeners,
    hidden: () => hidden,
    onReturn: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    show() {
      hidden = false;
      for (const listener of [...listeners]) listener();
    },
  };
}

type Attach = (offset: number, signal: AbortSignal) => Promise<Reattached>;

function open(
  first: ReadableStream<Uint8Array>,
  attach: Attach,
  {
    view = page(),
    signal = new AbortController().signal,
    silence,
  }: { view?: ReturnType<typeof page>; signal?: AbortSignal; silence?: typeof SILENCE } = {},
) {
  const reconnecting: boolean[] = [];
  const stream = heldStream(first, signal, {
    attach,
    onReconnecting: (lost) => reconnecting.push(lost),
    hidden: view.hidden,
    onReturn: view.onReturn,
    silence,
  });
  return { stream, reconnecting, view };
}

const SILENCE = { stalled: 45_000, returned: 3_000 };

/** A connection the test writes to, which says nothing in between and never ends by itself. */
function connection() {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const cancelled = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(started) {
      controller = started;
    },
    cancel: cancelled,
  });
  return {
    stream,
    cancelled,
    write: (chunk: string) => controller?.enqueue(encoder.encode(chunk)),
    /** The stream's own end: its last frame, then the close. */
    end() {
      controller?.enqueue(encoder.encode(DONE));
      controller?.close();
    },
  };
}

const unreachable = () => Promise.reject(new TypeError("no answer"));

/** The document's visibility, as a phone changes it when its owner switches apps. */
function fakeDocument(state: "visible" | "hidden" = "visible") {
  const document = Object.assign(new EventTarget(), { visibilityState: state });
  vi.stubGlobal("document", document);
  return {
    document,
    set(next: "visible" | "hidden") {
      document.visibilityState = next;
      document.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("hiddenSince", () => {
  it("remembers a time the page was hidden, however short", () => {
    const page = fakeDocument();
    const away = hiddenSince();
    expect(away.seen()).toBe(false);
    page.set("hidden");
    page.set("visible");
    expect(away.seen()).toBe(true);
  });

  it("counts a page hidden from the start, and one hidden now", () => {
    const page = fakeDocument("hidden");
    expect(hiddenSince().seen()).toBe(true);
    page.set("visible");
    const away = hiddenSince();
    // Hidden without a word of it: the state itself is read too.
    page.document.visibilityState = "hidden";
    expect(away.seen()).toBe(true);
  });

  it("stops watching", () => {
    const page = fakeDocument();
    const away = hiddenSince();
    away.stop();
    page.set("hidden");
    page.set("visible");
    expect(away.seen()).toBe(false);
  });

  it("takes a page without a document as in view", () => {
    expect(hiddenSince().seen()).toBe(false);
  });
});

describe("heldStream", () => {
  it.each([
    ["in one piece", ["data: 1\n\n", DONE]],
    ["split across chunks", ["data: 1\n\n", "data: [DO", "NE]", "\n", "\n"]],
  ])("passes a reply through whose last frame arrived %s", async (_label, chunks) => {
    const attach = vi.fn<Attach>(unreachable);
    const { stream, reconnecting } = open(body(chunks), attach);
    expect(await text(stream)).toBe(chunks.join(""));
    expect(attach).not.toHaveBeenCalled();
    expect(reconnecting).toEqual([]);
  });

  it("reads on from the byte a broken body stopped at", async () => {
    // Bytes, not characters: "é" is two.
    const sent = ["data: é\n\n", "data: 2"];
    const attach = vi.fn<Attach>(async () => body(["\n\n", DONE]));
    const { stream, reconnecting } = open(body(sent, "break"), attach);
    expect(await text(stream)).toBe(`data: é\n\ndata: 2\n\n${DONE}`);
    expect(attach.mock.calls.map(([offset]) => offset)).toEqual([17]);
    // The first try got through: nothing to tell.
    expect(reconnecting).toEqual([]);
  });

  it("counts on across every connection a reply lost", async () => {
    const rest = [
      body(["bb"], "break"),
      body(["c"]),
      body(["dd", DONE.slice(0, 5)]),
      body([DONE.slice(5)]),
    ];
    const attach = vi.fn<Attach>(async () => rest.shift() ?? "gone");
    const { stream } = open(body(["a"], "break"), attach);
    expect(await text(stream)).toBe(`abbcdd${DONE}`);
    expect(attach.mock.calls.map(([offset]) => offset)).toEqual([1, 3, 4, 11]);
  });

  it.each(["complete", "gone"] as const)(
    "closes a body cut clean before its end when the server says %s",
    async (answer) => {
      const attach = vi.fn<Attach>(async () => answer);
      const { stream } = open(body(["data: 1\n\n"]), attach);
      expect(await text(stream)).toBe("data: 1\n\n");
      expect(attach).toHaveBeenCalledExactlyOnceWith(9, expect.any(AbortSignal));
    },
  );

  it("closes a broken body whose reply the server says it sent whole", async () => {
    const { stream } = open(body(["data: 1\n\n"], "break"), async () => "complete");
    expect(await text(stream)).toBe("data: 1\n\n");
  });

  it("fails as its body did once the server no longer holds the reply", async () => {
    const { stream, reconnecting } = open(body(["data: 1\n\n"], "break"), async () => "gone");
    await expect(text(stream)).rejects.toThrow("body broke");
    expect(reconnecting).toEqual([]);
  });

  it("tries again after each wait, then gives the reply up with the page in view", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    const at: number[] = [];
    const attach = vi.fn<Attach>(() => {
      at.push(Date.now() - start);
      return unreachable();
    });
    const { stream, reconnecting, view } = open(body(["a"], "break"), attach);
    const failed = expect(text(stream)).rejects.toThrow("body broke");
    await vi.advanceTimersByTimeAsync(0);
    expect(reconnecting).toEqual([true]);
    await vi.runAllTimersAsync();
    await failed;
    let waited = 0;
    expect(at).toEqual([
      0,
      ...RETRY_DELAYS_MS.map((delay) => {
        waited += delay;
        return waited;
      }),
    ]);
    expect(reconnecting).toEqual([true, false]);
    expect(view.listeners.size).toBe(0);
  });

  it("says when it reconnects, and when the reply is back", async () => {
    vi.useFakeTimers();
    let tries = 0;
    const attach = vi.fn<Attach>(async () => {
      tries += 1;
      if (tries < 3) throw new TypeError("no answer");
      return body(["b", DONE]);
    });
    const { stream, reconnecting } = open(body(["a"], "break"), attach);
    const reading = text(stream);
    await vi.advanceTimersByTimeAsync(0);
    expect(reconnecting).toEqual([true]);
    await vi.runAllTimersAsync();
    expect(await reading).toBe(`ab${DONE}`);
    expect(reconnecting).toEqual([true, false]);
    expect(attach.mock.calls.map(([offset]) => offset)).toEqual([1, 1, 1]);
  });

  it("keeps trying for as long as the page is hidden, and at once when it comes back", async () => {
    vi.useFakeTimers();
    let reachable = false;
    const attach = vi.fn<Attach>(async () => {
      if (!reachable) throw new TypeError("no answer");
      return body([DONE]);
    });
    const { stream, reconnecting, view } = open(body(["a"], "break"), attach, {
      view: page(true),
    });
    const reading = text(stream);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const tried = attach.mock.calls.length;
    expect(tried).toBeGreaterThan(RETRY_DELAYS_MS.length + 1);
    // Nobody is looking: nothing is said.
    expect(reconnecting).toEqual([]);
    reachable = true;
    view.show();
    await vi.advanceTimersByTimeAsync(0);
    expect(attach).toHaveBeenCalledTimes(tried + 1);
    expect(await reading).toBe(`a${DONE}`);
    expect(reconnecting).toEqual([]);
  });

  it("reads the document's own visibility unless it is given another", async () => {
    vi.useFakeTimers();
    const page = fakeDocument("hidden");
    let reachable = false;
    const attach = vi.fn<Attach>(async () => {
      if (!reachable) throw new TypeError("no answer");
      return body([DONE]);
    });
    const reconnecting: boolean[] = [];
    const reading = text(
      heldStream(body(["a"], "break"), new AbortController().signal, {
        attach,
        onReconnecting: (lost) => reconnecting.push(lost),
      }),
    );
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const tried = attach.mock.calls.length;
    expect(tried).toBeGreaterThan(RETRY_DELAYS_MS.length + 1);
    reachable = true;
    page.set("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(attach).toHaveBeenCalledTimes(tried + 1);
    expect(await reading).toBe(`a${DONE}`);
    expect(reconnecting).toEqual([]);
  });

  it("spends every wait again once the page is back in view", async () => {
    vi.useFakeTimers();
    const attach = vi.fn<Attach>(unreachable);
    const { stream, reconnecting, view } = open(body(["a"], "break"), attach, {
      view: page(true),
    });
    const failed = expect(text(stream)).rejects.toThrow("body broke");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const tried = attach.mock.calls.length;
    view.show();
    await vi.runAllTimersAsync();
    await failed;
    expect(attach).toHaveBeenCalledTimes(tried + RETRY_DELAYS_MS.length + 1);
    expect(reconnecting).toEqual([true, false]);
  });

  it("repeats at once a try that met the connection the phone left behind", async () => {
    vi.useFakeTimers();
    let fail: (error: unknown) => void = () => {};
    const attach = vi
      .fn<Attach>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      )
      .mockImplementationOnce(async () => body(["b", DONE]));
    const { stream, reconnecting, view } = open(body(["a"], "break"), attach, {
      view: page(true),
    });
    const reading = text(stream);
    await vi.advanceTimersByTimeAsync(0);
    expect(attach).toHaveBeenCalledTimes(1);
    // The page is shown while the try made in the background is still out.
    view.show();
    fail(new TypeError("Load failed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(attach).toHaveBeenCalledTimes(2);
    expect(await reading).toBe(`ab${DONE}`);
    expect(reconnecting).toEqual([]);
  });

  it.each([
    ["made in the background", true],
    ["made in view, before the page was left", false],
  ])(
    "drops a try %s that is unanswered when the page comes back, and asks again at once",
    async (_, away) => {
      vi.useFakeTimers();
      const signals: AbortSignal[] = [];
      const second = connection();
      const attach = vi
        .fn<Attach>()
        // The phone ended the connection this went out on, and nothing says so.
        .mockImplementationOnce((_offset, signal) => {
          signals.push(signal);
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        })
        .mockImplementationOnce(async (_offset, signal) => {
          signals.push(signal);
          return second.stream;
        });
      const { stream, reconnecting, view } = open(body(["a"], "break"), attach, {
        view: page(away),
      });
      const reading = text(stream);
      await vi.advanceTimersByTimeAsync(0);
      expect(attach).toHaveBeenCalledTimes(1);
      expect(signals[0]?.aborted).toBe(false);

      view.show();
      await vi.advanceTimersByTimeAsync(0);
      expect(signals[0]?.aborted).toBe(true);
      expect(attach).toHaveBeenCalledTimes(2);

      // The connection that answered is the reply's now: another return leaves it alone.
      view.show();
      await vi.advanceTimersByTimeAsync(0);
      expect(signals[1]?.aborted).toBe(false);
      second.write("b");
      second.end();
      expect(await reading).toBe(`ab${DONE}`);
      expect(attach).toHaveBeenCalledTimes(2);
      expect(reconnecting).toEqual([]);
    },
  );

  it("ends the connection that answered when its own signal aborts", async () => {
    const controller = new AbortController();
    let attached: AbortSignal | undefined;
    const attach = vi.fn<Attach>(async (_offset, signal) => {
      attached = signal;
      return connection().stream;
    });
    const { stream } = open(body(["a"], "break"), attach, { signal: controller.signal });
    const reader = stream.getReader();
    await reader.read();
    const pending = reader.read().catch(() => {});
    await vi.waitFor(() => expect(attach).toHaveBeenCalledOnce());
    expect(attached?.aborted).toBe(false);
    controller.abort();
    expect(attached?.aborted).toBe(true);
    await reader.cancel();
    await pending;
  });

  it("stops trying when its signal aborts", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const attach = vi.fn<Attach>(unreachable);
    const { stream, reconnecting, view } = open(body(["a"], "break"), attach, {
      signal: controller.signal,
    });
    const failed = expect(text(stream)).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    expect(reconnecting).toEqual([true]);
    controller.abort();
    await failed;
    expect(reconnecting).toEqual([true, false]);
    expect(view.listeners.size).toBe(0);
    await vi.runAllTimersAsync();
    expect(attach).toHaveBeenCalledTimes(1);
  });

  it("cancels the connection it reads when it is cancelled", async () => {
    const cancelled = vi.fn();
    const attach = vi.fn<Attach>(
      async () =>
        new ReadableStream<Uint8Array>({
          start: (controller) => controller.enqueue(encoder.encode("b")),
          cancel: cancelled,
        }),
    );
    const reader = open(body(["a"], "break"), attach).stream.getReader();
    await reader.read();
    await reader.read();
    await reader.cancel("stopped");
    expect(cancelled).toHaveBeenCalledExactlyOnceWith("stopped");
  });
});

describe("a held reply's silent connection", () => {
  it("is dropped once it said nothing for too long, and the reply read on", async () => {
    vi.useFakeTimers();
    const first = connection();
    first.write("a");
    const attach = vi.fn<Attach>(async () => body(["b", DONE]));
    const { stream, reconnecting, view } = open(first.stream, attach, { silence: SILENCE });
    const reading = text(stream);
    await vi.advanceTimersByTimeAsync(SILENCE.stalled - 1_000);
    expect(attach).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(attach).toHaveBeenCalledExactlyOnceWith(1, expect.any(AbortSignal));
    expect(first.cancelled).toHaveBeenCalledOnce();
    expect(await reading).toBe(`ab${DONE}`);
    // The first try got through: nothing to tell, and nothing left watching.
    expect(reconnecting).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(view.listeners.size).toBe(0);
  });

  it("is kept while the server's keepalive frames arrive", async () => {
    vi.useFakeTimers();
    const first = connection();
    const attach = vi.fn<Attach>(unreachable);
    const reading = text(open(first.stream, attach, { silence: SILENCE }).stream);
    for (let frame = 0; frame < 9; frame += 1) {
      await vi.advanceTimersByTimeAsync(20_000);
      first.write(": keep-alive\n\n");
    }
    first.end();
    expect(await reading).toBe(`${": keep-alive\n\n".repeat(9)}${DONE}`);
    expect(attach).not.toHaveBeenCalled();
  });

  it("is given a moment to speak once the page is back in view, then dropped", async () => {
    vi.useFakeTimers();
    const first = connection();
    first.write("a");
    const attach = vi.fn<Attach>(async () => body(["b", DONE]));
    const view = page(true);
    const reading = text(open(first.stream, attach, { view, silence: SILENCE }).stream);
    await vi.advanceTimersByTimeAsync(10_000);
    view.show();
    await vi.advanceTimersByTimeAsync(SILENCE.returned - 100);
    expect(attach).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(attach).toHaveBeenCalledExactlyOnceWith(1, expect.any(AbortSignal));
    expect(first.cancelled).toHaveBeenCalledOnce();
    expect(await reading).toBe(`ab${DONE}`);
  });

  it("is kept when it speaks after the page came back", async () => {
    vi.useFakeTimers();
    const first = connection();
    first.write("a");
    const attach = vi.fn<Attach>(unreachable);
    const view = page(true);
    const reading = text(open(first.stream, attach, { view, silence: SILENCE }).stream);
    await vi.advanceTimersByTimeAsync(10_000);
    view.show();
    await vi.advanceTimersByTimeAsync(1_000);
    first.write("b");
    await vi.advanceTimersByTimeAsync(SILENCE.returned);
    first.end();
    expect(await reading).toBe(`ab${DONE}`);
    expect(attach).not.toHaveBeenCalled();
    expect(first.cancelled).not.toHaveBeenCalled();
  });

  it("fails the reply when the server no longer holds it", async () => {
    vi.useFakeTimers();
    const first = connection();
    first.write("a");
    const { stream } = open(first.stream, async () => "gone", { silence: SILENCE });
    const failed = expect(text(stream)).rejects.toThrow("The connection went silent");
    await vi.advanceTimersByTimeAsync(SILENCE.stalled + 5_000);
    await failed;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is waited out for a reply that is not held", async () => {
    vi.useFakeTimers();
    const first = connection();
    first.write("a");
    const attach = vi.fn<Attach>(unreachable);
    const view = page(true);
    const reading = text(open(first.stream, attach, { view }).stream);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    view.show();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(attach).not.toHaveBeenCalled();
    first.end();
    expect(await reading).toBe(`a${DONE}`);
  });

  it("is no longer watched once its stream is cancelled", async () => {
    vi.useFakeTimers();
    const first = connection();
    first.write("a");
    const { stream, view } = open(first.stream, unreachable, { silence: SILENCE });
    const reader = stream.getReader();
    await reader.read();
    expect(view.listeners.size).toBe(1);
    await reader.cancel();
    expect(vi.getTimerCount()).toBe(0);
    expect(view.listeners.size).toBe(0);
  });
});
