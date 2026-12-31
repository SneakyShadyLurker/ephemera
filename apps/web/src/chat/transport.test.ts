import { type CallAccounting, REPLY_HELD_HEADER } from "@ephemera/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signIn } from "../signin/signin.ts";
import { SILENCE_MS } from "./held-stream.ts";
import { fakePage } from "./page-testing.ts";
import { promptOf } from "./store-testing.ts";
import { fetchPreview, RESUME_ANSWER_MS, type ReplyUpdate, streamReply } from "./transport.ts";

const request = {
  model: "m",
  clock: { now: 0, timeZone: "UTC" },
  pickSeed: 0,
  mode: "reply" as const,
  messages: [{ role: "user" as const, content: "hi" }],
};
const frames = (...chunks: object[]) =>
  chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("");
const DONE = "data: [DONE]\n\n";
const HELLO = [
  { type: "start" },
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: "Hel" },
  { type: "text-delta", id: "t", delta: "lo" },
  { type: "text-end", id: "t" },
];
/** A whole reply, and where a connection that was cut inside a frame ended. */
const WHOLE = frames(...HELLO, { type: "finish", finishReason: "stop" }) + DONE;
const CUT = WHOLE.indexOf('"delta":"lo"') + 4;

type Answer = (signal: AbortSignal, offset: number) => Response | Promise<Response>;

/**
 * The server: `chat` answers the request, `resume` the ask for the rest of the
 * reply, which it does not hold unless a test says so. Each call's path is kept.
 */
function server(chat: Answer, resume: Answer = () => new Response(null, { status: 404 })) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "http://localhost").pathname.replace("/api/chat", "chat");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ path, body });
    const signal = init.signal ?? new AbortController().signal;
    if (path === "chat/release") return new Response(null, { status: 204 });
    return path === "chat" ? chat(signal, 0) : resume(signal, Number(body.offset));
  });
  return { calls, paths: () => calls.map((call) => call.path) };
}
const rest: Answer = (_, offset) => new Response(WHOLE.slice(offset));
/** Never answers; ends with its request. */
const unanswered: Answer = (signal) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
/** Delivers the reply up to the cut, then breaks off, or stays open and silent until aborted. */
const cutOff =
  (silent = false, headers: Record<string, string> = {}): Answer =>
  (signal) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(body) {
          body.enqueue(new TextEncoder().encode(WHOLE.slice(0, CUT)));
          signal.addEventListener("abort", () => body.error(signal.reason));
          if (!silent) setTimeout(() => body.error(new TypeError("Load failed")));
        },
      }),
      { headers },
    );
const redirected = () => {
  const response = new Response(null);
  Object.defineProperties(response, { type: { value: "opaqueredirect" }, ok: { value: false } });
  return response;
};

async function read(signal = new AbortController().signal, seen: ReplyUpdate[] = []) {
  for await (const update of streamReply(request, signal)) seen.push(update);
  return seen;
}
const text = async () => (await read()).at(-1)?.text;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  signIn.reset();
});

describe("a reply's stream", () => {
  it("carries the prompt sent, the reasoning apart from the text, and what the model counted", async () => {
    const accounting: CallAccounting = { calls: [], truncated: false };
    server(
      () =>
        new Response(
          frames(
            { type: "start" },
            { type: "data-prompt", data: promptOf(), transient: true },
            { type: "reasoning-start", id: "r" },
            { type: "reasoning-delta", id: "r", delta: "Weigh it." },
            { type: "reasoning-end", id: "r" },
            ...HELLO.slice(1),
            { type: "finish", finishReason: "length", messageMetadata: { inputTokens: 12 } },
            { type: "data-usage", data: accounting, transient: true },
          ) + DONE,
        ),
    );
    const updates = await read();
    expect(updates[0]?.prompt).toEqual(promptOf());
    expect(updates.map((update) => update.text)).toContain("Hel");
    expect(updates.at(-1)).toEqual({
      text: "Hello",
      reasoning: "Weigh it.",
      prompt: promptOf(),
      finishReason: "length",
      inputTokens: 12,
      accounting,
    });
  });

  it("starts over after a refused attempt, though the next one names its parts alike", async () => {
    server(
      () =>
        new Response(
          frames(
            { type: "start" },
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: "abandoned" },
            { type: "data-reset", data: { attempt: 2 }, transient: true },
            ...HELLO.slice(1),
            { type: "finish", finishReason: "stop" },
          ) + DONE,
        ),
    );
    const updates = await read();
    expect(updates).toContainEqual(expect.objectContaining({ reset: true, text: "" }));
    expect(updates.at(-1)?.text).toBe("Hello");
  });

  const wait = { type: "data-wait", data: { retryAfterS: 120 } };
  it.each([
    [[wait, { type: "error", errorText: "upstream_busy" }], "provider", "upstream_busy", 120],
    [[{ type: "error", errorText: "generation_failed" }], "provider", undefined, undefined],
    [[{ type: "abort" }], "aborted", undefined, undefined],
    [[], "stream", undefined, undefined],
    [[{ type: "data-prompt", data: { model: 1 } }], "unreadable", undefined, undefined],
  ])("fails for %j, the text before it kept", async (end, reason, upstream, retryAfterS) => {
    server(() => new Response(frames(...HELLO, ...end) + (end.length === 0 ? "" : DONE)));
    const seen: ReplyUpdate[] = [];
    await expect(read(undefined, seen)).rejects.toMatchObject({ reason, upstream, retryAfterS });
    expect(seen.at(-1)?.text).toBe("Hello");
  });

  it.each([
    [
      () => Response.json({ error: "prompt_too_long" }, { status: 422 }),
      "refused",
      "prompt_too_long",
    ],
    [() => new Response(null, { status: 502 }), "http", undefined],
    [redirected, "signed_out", undefined],
  ])(
    "says why nothing was generated, with nothing to release (%#)",
    async (answer, reason, code) => {
      const { paths } = server(answer);
      await expect(read()).rejects.toMatchObject({ reason, code });
      expect(paths()).toEqual(["chat"]);
    },
  );
});

describe("a reply the server holds", () => {
  it("is read on from the byte its connection dropped at, then released", async () => {
    const { calls, paths } = server(cutOff(), rest);
    expect(await text()).toBe("Hello");
    expect(paths()).toEqual(["chat", "chat/resume", "chat/release"]);
    const { streamId } = calls[0]?.body ?? {};
    expect(calls[1]?.body).toEqual({ streamId, offset: CUT });
    expect(calls[2]?.body).toEqual({ streamId });
  });

  it("is released the moment it is stopped, also while it reconnects", async () => {
    for (const silent of [true, false]) {
      const { paths } = server(cutOff(silent), () => Promise.reject(new TypeError("Load failed")));
      const stop = new AbortController();
      const seen: ReplyUpdate[] = [];
      const stopped = expect(read(stop.signal, seen)).rejects.toMatchObject({ name: "AbortError" });
      await vi.waitFor(() => expect(paths()).toHaveLength(silent ? 1 : 2));
      await vi.waitFor(() => expect(seen.at(-1)?.text).toBe("Hel"));
      stop.abort();
      expect(paths().at(-1)).toBe("chat/release");
      await stopped;
      expect(paths().filter((path) => path === "chat/release")).toHaveLength(1);
    }
  });

  it("drops a connection gone silent, but waits out one of a reply that is not held", async () => {
    vi.useFakeTimers();
    server(cutOff(true, { [REPLY_HELD_HEADER]: "1" }), rest);
    const held = text();
    await vi.advanceTimersByTimeAsync(SILENCE_MS.stalled);
    expect(await held).toBe("Hello");

    const { paths } = server(cutOff(true), rest);
    const stop = new AbortController();
    const stopped = expect(read(stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(10 * SILENCE_MS.stalled);
    expect(paths()).toEqual(["chat"]);
    stop.abort();
    await stopped;
  });

  it("is asked for again when the server gives no answer, and after a sign-in", async () => {
    vi.useFakeTimers();
    const answers = [unanswered, redirected, rest];
    const { paths } = server(cutOff(), (...asked) => (answers.shift() ?? rest)(...asked));
    const reading = text();
    await vi.advanceTimersByTimeAsync(RESUME_ANSWER_MS + 1_000);
    expect(signIn.signedIn()).toBe(false);
    signIn.reset();
    expect(await reading).toBe("Hello");
    expect(paths().filter((path) => path === "chat/resume")).toHaveLength(3);
  });
});

describe("a request whose answer never came", () => {
  const lost = () => Promise.reject(new TypeError("Load failed"));

  it("fails at once in view; after a time away the reply is read from its start", async () => {
    const page = fakePage();
    const { paths } = server(lost, rest);
    await expect(read()).rejects.toThrow("Load failed");
    expect(paths()).toEqual(["chat", "chat/release"]);
    page.set("hidden");
    const { calls } = server(lost, rest);
    expect(await text()).toBe("Hello");
    expect(calls[1]).toMatchObject({ path: "chat/resume", body: { offset: 0 } });
  });

  it("is looked for a moment after the page came back, else its own answer is waited for", async () => {
    vi.useFakeTimers();
    const page = fakePage();
    const away = async () => {
      page.set("hidden");
      page.set("visible");
      await vi.advanceTimersByTimeAsync(SILENCE_MS.returned);
    };
    let posted: AbortSignal | undefined;
    server((signal, offset) => {
      posted = signal;
      return unanswered(signal, offset);
    }, rest);
    const found = text();
    await away();
    expect(await found).toBe("Hello");
    expect(posted?.aborted).toBe(true);

    // Still assembling the prompt: the server holds nothing yet.
    const { paths } = server(
      () => new Promise((resolve) => setTimeout(() => resolve(new Response(WHOLE)), 90_000)),
    );
    const waited = text();
    await away();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await waited).toBe("Hello");
    expect(paths()).toEqual(["chat", "chat/resume", "chat/release"]);
  });
});

it.each([
  [Response.json({ prompt: promptOf() }), { ok: true, prompt: promptOf() }],
  [
    Response.json({ error: "prompt_too_long" }, { status: 422 }),
    { ok: false, error: "prompt_too_long" },
  ],
  [new Response(null, { status: 502 }), { ok: false, error: "unavailable" }],
])("a preview answers with the prompt or why there is none (%#)", async (response, result) => {
  vi.stubGlobal("fetch", async () => response);
  const { mode: _mode, ...preview } = request;
  expect(await fetchPreview(preview, new AbortController().signal)).toEqual(result);
});
