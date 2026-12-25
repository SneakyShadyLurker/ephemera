import {
  ART_STREAM_TYPE,
  type CallAccounting,
  encodeArtFrame,
  type InspectedPrompt,
  REPLY_HELD_HEADER,
} from "@ephemera/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MODEL_SIGNED_OUT } from "@/lib/text";
import { signIn } from "../signin/signin.ts";
import { RETRY_DELAYS_MS, SILENCE_MS } from "./held-stream.ts";
import { streamScene } from "./scene-stream.ts";
import { useChat } from "./session.ts";
import { type ChatState, createChatStore, type Reply, shownReply } from "./store.ts";
import { ReplyNote } from "./Turn.tsx";
import {
  fetchPreview,
  GenerationError,
  RESUME_ANSWER_MS,
  type ReplyUpdate,
  streamReply,
} from "./transport.ts";

vi.mock("./session.ts", async () => {
  const { createChatStore } = await import("./store.ts");
  return {
    chatStore: createChatStore(
      async function* () {},
      () => ({
        model: null,
        samplerPresetId: null,
        promptPresetId: null,
        characterId: null,
        personaId: null,
        reasoning: null,
        reasoningEffort: null,
      }),
      { clock: () => ({ now: 0, timeZone: "UTC" }), fetchPreview: () => new Promise(() => {}) },
    ),
    useChat: vi.fn(),
  };
});

const clock = { now: 0, timeZone: "UTC" };
const request = {
  model: "m",
  clock,
  pickSeed: 0,
  mode: "reply" as const,
  messages: [{ role: "user" as const, content: "hi" }],
};

const prompt: InspectedPrompt = {
  model: "m",
  mode: "reply",
  processing: "none",
  messages: [{ role: "user", content: "hi", tokens: 8, source: { kind: "history", index: 0 } }],
  settings: { temperature: 0.9 },
  reasoningNotOffered: null,
  window: { tokens: 131_072, source: "catalog", model: 131_072, limit: null },
  reserve: 4_096,
  estimate: 8,
  history: { sent: 1, total: 1 },
  examples: { sent: 0, total: 0 },
  trimming: "exact",
  lorebook: null,
  lorebookState: null,
};

const DONE = "data: [DONE]\n\n";
const frame = (chunk: object) => `data: ${JSON.stringify(chunk)}\n\n`;

/** A UI message stream as the server ends it; `cut` leaves its last frame out, as a dropped body does. */
function sseResponse(chunks: object[], cut = false): Response {
  const body = chunks.map(frame).join("") + (cut ? "" : DONE);
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

/**
 * Answers the chat request with `reply` and records every call. The server
 * holds nothing here: asked for the rest of a reply, it says the reply is
 * gone, unless `resume` answers.
 */
function stubChat(
  reply: (signal: AbortSignal | undefined) => Response | Promise<Response>,
  resume?: (offset: number, signal: AbortSignal | undefined) => Response | Promise<Response>,
) {
  const calls: { path: string; body: unknown; streamId: unknown; keepalive: boolean }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const { streamId } = z.looseObject({ streamId: z.unknown() }).parse(body);
    calls.push({ path, body, streamId, keepalive: init?.keepalive === true });
    if (path === "/api/chat/release") return new Response(null, { status: 204 });
    if (path === "/api/chat/resume") {
      return resume
        ? resume((body as { offset: number }).offset, init?.signal ?? undefined)
        : Response.json({ error: "not_found" }, { status: 404 });
    }
    return reply(init?.signal ?? undefined);
  });
  return calls;
}

const text = [
  { type: "start" },
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: "Hel" },
  { type: "text-delta", id: "t", delta: "lo" },
  { type: "text-end", id: "t" },
];

/** A request that gets no answer and no error of its own, until it is aborted. */
const unanswered = (signal: AbortSignal | undefined) =>
  new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

/** The document's visibility, as a phone changes it when its owner switches apps. */
function fakeDocument(state: "visible" | "hidden" = "visible") {
  const document = Object.assign(new EventTarget(), { visibilityState: state });
  vi.stubGlobal("document", document);
  return (next: "visible" | "hidden") => {
    document.visibilityState = next;
    document.dispatchEvent(new Event("visibilitychange"));
  };
}

/** A body that delivers `sent`, then breaks off as a dropped connection does. */
function brokenAfter(sent: string): Response {
  let step = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      step += 1;
      if (step === 1) controller.enqueue(new TextEncoder().encode(sent));
      else controller.error(new TypeError("Load failed"));
    },
  });
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

async function updates(): Promise<ReplyUpdate[]> {
  const all: ReplyUpdate[] = [];
  for await (const update of streamReply(request, new AbortController().signal)) all.push(update);
  return all;
}

async function collect(): Promise<string[]> {
  return (await updates()).map((update) => update.text);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("streamReply", () => {
  it.each([400, 408, 413])(
    "treats a preflight %s response as a refusal rather than a model attempt",
    async (status) => {
      vi.stubGlobal("fetch", async () =>
        Response.json(
          { error: status === 408 ? "request_timeout" : "invalid_request" },
          { status },
        ),
      );
      await expect(updates()).rejects.toMatchObject({ reason: "refused" });
    },
  );
  it("extracts scene accounting before progress reaches the image consumer", async () => {
    const accounting: CallAccounting = {
      calls: [
        {
          id: crypto.randomUUID(),
          purpose: "scene.prompt",
          model: "m",
          status: "completed",
          usage: { outputTokens: 9 },
        },
      ],
      truncated: false,
    };
    vi.stubGlobal("fetch", async () => {
      return new Response(
        encodeArtFrame({ type: "progress", phase: "prompt", value: 1, max: 1, accounting }),
        { headers: { "Content-Type": ART_STREAM_TYPE } },
      );
    });
    const receive = vi.fn();
    const events = await streamScene(
      {
        model: "m",
        characterId: crypto.randomUUID(),
        picture: crypto.randomUUID(),
        kind: "subject",
        source: "Synthetic",
        workflow: "h3-image",
      },
      new AbortController().signal,
      receive,
    );
    const parts = [];
    for await (const part of events) parts.push(part);
    expect(receive).toHaveBeenCalledWith(accounting);
    expect(parts).toEqual([{ type: "progress", phase: "prompt", value: 1, max: 1 }]);
  });
  it("starts a fresh parser after a refused partial even with reused part IDs", async () => {
    vi.stubGlobal("fetch", async () =>
      sseResponse([
        { type: "start" },
        { type: "data-prompt", data: prompt, transient: true },
        { type: "reasoning-start", id: "r" },
        { type: "reasoning-delta", id: "r", delta: "discarded" },
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: "abandoned" },
        { type: "data-reset", data: { attempt: 2 }, transient: true },
        ...text.slice(1),
        { type: "finish", finishReason: "stop" },
      ]),
    );
    const received = await updates();
    expect(received).toContainEqual(
      expect.objectContaining({ text: "abandoned", reasoning: "discarded" }),
    );
    expect(received).toContainEqual(
      expect.objectContaining({ reset: true, text: "", reasoning: "" }),
    );
    expect(received.at(-1)).toMatchObject({ text: "Hello", reasoning: "" });
  });
  it("carries the busy provider's wait into the failure", async () => {
    vi.stubGlobal("fetch", async () =>
      sseResponse([
        { type: "data-wait", data: { retryAfterS: 120 }, transient: true },
        { type: "error", errorText: "upstream_busy" },
      ]),
    );
    await expect(updates()).rejects.toMatchObject({ upstream: "upstream_busy", retryAfterS: 120 });
  });
  it("reads usage settlement without adding it to reply parts", async () => {
    const accounting: CallAccounting = {
      calls: [
        {
          id: crypto.randomUUID(),
          purpose: "narration",
          model: "m",
          status: "completed",
          usage: { inputTokens: 5 },
        },
      ],
      truncated: false,
    };
    const calls = stubChat(() =>
      sseResponse([
        ...text,
        { type: "finish" },
        { type: "data-usage", data: accounting, transient: true },
      ]),
    );
    const received = await updates();
    expect(received.at(-1)).toMatchObject({ text: "Hello", accounting });
    expect(calls.filter((call) => call.path === "/api/chat")).toHaveLength(1);
  });
  it.each(["length", "content-filter"] as const)(
    "preserves the SDK finish reason %s",
    async (finishReason) => {
      vi.stubGlobal("fetch", async () => sseResponse([...text, { type: "finish", finishReason }]));
      expect((await updates()).at(-1)).toMatchObject({ text: "Hello", finishReason });
      const store = createChatStore(
        streamReply,
        () => ({
          model: "m",
          samplerPresetId: null,
          promptPresetId: null,
          characterId: null,
          personaId: null,
          reasoning: null,
          reasoningEffort: null,
        }),
        { clock: () => clock, fetchPreview: () => new Promise(() => {}) },
      );
      store.getState().setDraft("Hi");
      await store.getState().send();
      const message = store.getState().messages.at(-1);
      expect(message?.role).toBe("assistant");
      if (message?.role !== "assistant") throw new Error("Missing reply");
      expect(shownReply(message)).toMatchObject({
        text: "Hello",
        status: "complete",
        finishReason,
      });
    },
  );

  it("preserves a reasoning-only output limit ending", async () => {
    vi.stubGlobal("fetch", async () =>
      sseResponse([
        { type: "start" },
        { type: "reasoning-start", id: "r" },
        { type: "reasoning-delta", id: "r", delta: "Thinking" },
        { type: "reasoning-end", id: "r" },
        { type: "finish", finishReason: "length" },
      ]),
    );
    expect((await updates()).at(-1)).toMatchObject({
      text: "",
      reasoning: "Thinking",
      finishReason: "length",
    });
  });
  it("yields growing text and completes on finish", async () => {
    vi.stubGlobal("fetch", async () => sseResponse([...text, { type: "finish" }]));
    expect((await collect()).at(-1)).toBe("Hello");
  });

  it.each([
    [
      "an error chunk, even before finish",
      [...text, { type: "error", errorText: "x" }, { type: "finish" }],
      "provider",
    ],
    ["a server abort", [...text, { type: "abort" }], "aborted"],
  ])("fails on %s", async (_label, chunks, reason) => {
    vi.stubGlobal("fetch", async () => sseResponse(chunks));
    await expect(collect()).rejects.toMatchObject({ name: "GenerationError", reason });
  });

  it.each([
    ["before finish", text],
    ["before any text", [{ type: "start" }]],
  ])("fails on a stream cut %s whose reply the server no longer holds", async (_label, chunks) => {
    const calls = stubChat(() => sseResponse(chunks, true));
    await expect(collect()).rejects.toMatchObject({ name: "GenerationError", reason: "stream" });
    expect(calls.map((call) => call.path)).toEqual([
      "/api/chat",
      "/api/chat/resume",
      "/api/chat/release",
    ]);
  });

  it("tells a body that breaks off apart from the provider's error", async () => {
    stubChat(() => brokenAfter(frame({ type: "start" })));
    await expect(collect()).rejects.toMatchObject({ reason: "stream", upstream: undefined });
  });

  it("names its stream, and tells the server to forget it once the reply arrived", async () => {
    const calls = stubChat(() => sseResponse([...text, { type: "finish" }]));
    expect((await collect()).at(-1)).toBe("Hello");
    const streamId = calls[0]?.streamId;
    expect(streamId).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls.map((call) => call.path)).toEqual(["/api/chat", "/api/chat/release"]);
    expect(calls[1]).toMatchObject({ body: { streamId }, keepalive: true });
  });

  it("reads a reply on from the byte its connection dropped at", async () => {
    const whole = [...text, { type: "finish", finishReason: "stop" }].map(frame).join("") + DONE;
    // Cut inside a frame: the parser sees one unbroken stream all the same.
    const cut = whole.indexOf('"delta":"lo"') + 4;
    const offsets: number[] = [];
    const calls = stubChat(
      () => brokenAfter(whole.slice(0, cut)),
      (offset) => {
        offsets.push(offset);
        return new Response(whole.slice(offset));
      },
    );
    const received = await updates();
    expect(received.at(-1)).toMatchObject({ text: "Hello" });
    expect(offsets).toEqual([cut]);
    const streamId = calls[0]?.streamId;
    expect(streamId).toEqual(expect.any(String));
    expect(calls[1]).toMatchObject({ path: "/api/chat/resume", body: { streamId, offset: cut } });
    expect(calls.at(-1)).toMatchObject({ path: "/api/chat/release", body: { streamId } });
  });

  describe("a request whose answer never arrived", () => {
    const whole = [...text, { type: "finish", finishReason: "stop" }].map(frame).join("") + DONE;
    const lost = () => {
      throw new TypeError("Load failed");
    };
    /** The page as a phone leaves it when it switches apps. */
    const hidePage = () =>
      vi.stubGlobal("document", {
        visibilityState: "hidden",
        addEventListener: () => {},
        removeEventListener: () => {},
      });

    it("reads the reply from its first byte when the page was hidden meanwhile", async () => {
      hidePage();
      const calls = stubChat(lost, (offset) => new Response(whole.slice(offset)));
      expect((await collect()).at(-1)).toBe("Hello");
      const streamId = calls[0]?.streamId;
      expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
        { path: "/api/chat", body: { ...request, streamId } },
        { path: "/api/chat/resume", body: { streamId, offset: 0 } },
        { path: "/api/chat/release", body: { streamId } },
      ]);
    });

    it("fails as the request did when the server holds nothing of it", async () => {
      hidePage();
      const calls = stubChat(lost);
      await expect(collect()).rejects.toThrow(new TypeError("Load failed"));
      expect(calls.map((call) => call.path)).toEqual([
        "/api/chat",
        "/api/chat/resume",
        "/api/chat/release",
      ]);
    });

    it("fails at once with the page in view all along", async () => {
      const calls = stubChat(lost, (offset) => new Response(whole.slice(offset)));
      await expect(collect()).rejects.toThrow(new TypeError("Load failed"));
      expect(calls.map((call) => call.path)).toEqual(["/api/chat", "/api/chat/release"]);
    });
  });

  describe("a request still unanswered after the page came back", () => {
    const whole = [...text, { type: "finish", finishReason: "stop" }].map(frame).join("") + DONE;
    const paths = (calls: { path: string }[]) => calls.map((call) => call.path);

    it("reads the reply the server holds over another connection, and drops the request", async () => {
      vi.useFakeTimers();
      const show = fakeDocument();
      let posted: AbortSignal | undefined;
      const calls = stubChat(
        (signal) => {
          posted = signal;
          return unanswered(signal);
        },
        (offset) => new Response(whole.slice(offset)),
      );
      const reading = collect();
      show("hidden");
      await vi.advanceTimersByTimeAsync(60_000);
      // Away, nothing is asked: the request may yet be answered.
      expect(paths(calls)).toEqual(["/api/chat"]);
      show("visible");
      await vi.advanceTimersByTimeAsync(SILENCE_MS.returned - 1);
      expect(paths(calls)).toEqual(["/api/chat"]);
      await vi.advanceTimersByTimeAsync(1);
      expect((await reading).at(-1)).toBe("Hello");
      expect(posted?.aborted).toBe(true);
      expect(calls[1]).toMatchObject({ path: "/api/chat/resume", body: { offset: 0 } });
      expect(paths(calls)).toEqual(["/api/chat", "/api/chat/resume", "/api/chat/release"]);
    });

    it("asks nothing when the answer arrives soon after", async () => {
      vi.useFakeTimers();
      const show = fakeDocument();
      const calls = stubChat(
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 60_000 + SILENCE_MS.returned - 1));
          return sseResponse([...text, { type: "finish" }]);
        },
        (offset) => new Response(whole.slice(offset)),
      );
      const reading = collect();
      show("hidden");
      await vi.advanceTimersByTimeAsync(60_000);
      show("visible");
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await reading).at(-1)).toBe("Hello");
      expect(paths(calls)).toEqual(["/api/chat", "/api/chat/release"]);
    });

    it("waits for the request's own answer while the server holds nothing", async () => {
      vi.useFakeTimers();
      const show = fakeDocument();
      // The server is still assembling the prompt: it holds no reply yet.
      const calls = stubChat(async () => {
        await new Promise((resolve) => setTimeout(resolve, 90_000));
        return sseResponse([...text, { type: "finish" }]);
      });
      const reading = collect();
      show("hidden");
      await vi.advanceTimersByTimeAsync(60_000);
      show("visible");
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await reading).at(-1)).toBe("Hello");
      expect(paths(calls)).toEqual(["/api/chat", "/api/chat/resume", "/api/chat/release"]);
    });

    it("stops looking once the reply is stopped", async () => {
      vi.useFakeTimers();
      const show = fakeDocument();
      const controller = new AbortController();
      const calls = stubChat(unanswered, (offset) => new Response(whole.slice(offset)));
      const reading = (async () => {
        for await (const _ of streamReply(request, controller.signal));
      })();
      const stopped = expect(reading).rejects.toMatchObject({ name: "AbortError" });
      show("hidden");
      show("visible");
      controller.abort();
      await stopped;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(paths(calls)).toEqual(["/api/chat", "/api/chat/release"]);
    });
  });

  describe("a request for the rest of a reply", () => {
    const whole = [...text, { type: "finish", finishReason: "stop" }].map(frame).join("") + DONE;
    const cut = whole.indexOf('"delta":"lo"');

    it("is asked again when the server gave no answer in time", async () => {
      vi.useFakeTimers();
      let asked = 0;
      stubChat(
        () => brokenAfter(whole.slice(0, cut)),
        (offset, signal) => {
          asked += 1;
          return asked === 1 ? unanswered(signal) : new Response(whole.slice(offset));
        },
      );
      const reading = collect();
      await vi.advanceTimersByTimeAsync(RESUME_ANSWER_MS - 1);
      expect(asked).toBe(1);
      await vi.advanceTimersByTimeAsync(1 + (RETRY_DELAYS_MS[0] ?? 0));
      expect(asked).toBe(2);
      expect((await reading).at(-1)).toBe("Hello");
    });

    it("bounds the wait for the answer, not the stream it carries", async () => {
      vi.useFakeTimers();
      const calls = stubChat(
        () => brokenAfter(whole.slice(0, cut)),
        (offset, signal) =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(body) {
                signal?.addEventListener("abort", () => body.error(signal.reason));
                // The model writes on long after the answer came.
                setTimeout(() => {
                  body.enqueue(new TextEncoder().encode(whole.slice(offset)));
                  body.close();
                }, 6 * RESUME_ANSWER_MS);
              },
            }),
          ),
      );
      const reading = collect();
      await vi.advanceTimersByTimeAsync(6 * RESUME_ANSWER_MS);
      expect((await reading).at(-1)).toBe("Hello");
      expect(calls.filter((call) => call.path === "/api/chat/resume")).toHaveLength(1);
    });
  });

  describe("a connection that says nothing more", () => {
    const whole = [...text, { type: "finish", finishReason: "stop" }].map(frame).join("") + DONE;
    const cut = whole.indexOf('"delta":"lo"');
    /** Delivers the reply up to `cut`, then stays open and silent until its request is aborted. */
    const silentAfterCut = (signal: AbortSignal | undefined, headers?: HeadersInit) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(body) {
            body.enqueue(new TextEncoder().encode(whole.slice(0, cut)));
            signal?.addEventListener("abort", () => body.error(signal.reason));
          },
        }),
        headers === undefined ? {} : { headers },
      );

    it("is dropped for a reply the server holds, which is read on", async () => {
      vi.useFakeTimers();
      const calls = stubChat(
        (signal) => silentAfterCut(signal, { [REPLY_HELD_HEADER]: "1" }),
        (offset) => new Response(whole.slice(offset)),
      );
      const reading = collect();
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await reading).at(-1)).toBe("Hello");
      expect(calls.map((call) => call.path)).toEqual([
        "/api/chat",
        "/api/chat/resume",
        "/api/chat/release",
      ]);
      expect(calls[1]?.body).toMatchObject({ offset: cut });
    });

    it("is waited out for a reply the server does not hold", async () => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const calls = stubChat(
        (signal) => silentAfterCut(signal),
        (offset) => new Response(whole.slice(offset)),
      );
      const seen: string[] = [];
      const reading = (async () => {
        for await (const update of streamReply(request, controller.signal)) seen.push(update.text);
      })();
      const stopped = expect(reading).rejects.toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(seen.at(-1)).toBe("Hel");
      expect(calls.map((call) => call.path)).toEqual(["/api/chat"]);
      controller.abort();
      await stopped;
    });
  });

  it("takes a reply the server says it already sent whole as complete", async () => {
    const whole = [...text, { type: "finish", finishReason: "stop" }].map(frame).join("");
    // The body ended clean but without its last frame, as a proxy can cut it.
    stubChat(
      () => new Response(whole),
      () => new Response(null, { status: 204 }),
    );
    expect((await collect()).at(-1)).toBe("Hello");
  });

  it("waits for the sign-in a reply's reconnection met, then reads on", async () => {
    const whole = [...text, { type: "finish", finishReason: "stop" }].map(frame).join("") + DONE;
    const cut = whole.indexOf('"delta":"lo"');
    let asked = 0;
    stubChat(
      () => brokenAfter(whole.slice(0, cut)),
      (offset) => {
        asked += 1;
        if (asked > 1) return new Response(whole.slice(offset));
        const redirect = new Response(null, { status: 200 });
        Object.defineProperties(redirect, {
          type: { value: "opaqueredirect" },
          status: { value: 0 },
          ok: { value: false },
        });
        return redirect;
      },
    );
    const reading = collect();
    await vi.waitFor(() => expect(signIn.signedIn()).toBe(false));
    expect(asked).toBe(1);
    signIn.reset();
    expect((await reading).at(-1)).toBe("Hello");
    expect(asked).toBe(2);
  });

  it.each([
    ["Stop while the reply streams", 0],
    ["Stop while it reconnects", 1],
  ])("tells the server to end the reply on %s", async (_label, resumes) => {
    const controller = new AbortController();
    const calls = stubChat(
      (signal) =>
        resumes === 0
          ? new Response(
              // Open until its request is aborted, as a fetched body is.
              new ReadableStream<Uint8Array>({
                start(body) {
                  body.enqueue(new TextEncoder().encode(text.map(frame).join("")));
                  signal?.addEventListener("abort", () => body.error(signal.reason));
                },
              }),
            )
          : brokenAfter(text.map(frame).join("")),
      // The server stays out of reach: the stream keeps trying.
      () => Promise.reject(new TypeError("Load failed")),
    );
    const seen: string[] = [];
    const reading = (async () => {
      for await (const update of streamReply(request, controller.signal)) seen.push(update.text);
    })();
    await vi.waitFor(() => {
      expect(seen.at(-1)).toBe("Hello");
      expect(calls.filter((call) => call.path === "/api/chat/resume")).toHaveLength(resumes);
    });
    controller.abort();
    // Told as the signal aborts, not once the stream has unwound.
    expect(calls.at(-1)).toMatchObject({ path: "/api/chat/release", keepalive: true });
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(calls.filter((call) => call.path === "/api/chat/release")).toHaveLength(1);
  });

  it.each([403, 422])("holds nothing to release after a %i refusal", async (status) => {
    const calls = stubChat(() => Response.json({ error: "prompt_too_long" }, { status }));
    await expect(collect()).rejects.toBeInstanceOf(GenerationError);
    expect(calls.map((call) => call.path)).toEqual(["/api/chat"]);
  });

  it("fails as signed out when the sign-in redirect answers", async () => {
    vi.stubGlobal("fetch", async () => {
      const response = new Response(null, { status: 200 });
      Object.defineProperties(response, {
        type: { value: "opaqueredirect" },
        status: { value: 0 },
        ok: { value: false },
      });
      return response;
    });
    await expect(updates()).rejects.toMatchObject({ reason: "signed_out" });
    signIn.reset();
  });

  it("fails on an HTTP error", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "forbidden" }, { status: 403 }));
    await expect(collect()).rejects.toBeInstanceOf(GenerationError);
  });

  it("keeps reasoning apart from the text", async () => {
    vi.stubGlobal("fetch", async () =>
      sseResponse([
        { type: "start" },
        { type: "reasoning-start", id: "r" },
        { type: "reasoning-delta", id: "r", delta: "Weigh " },
        { type: "reasoning-delta", id: "r", delta: "it." },
        { type: "reasoning-end", id: "r" },
        ...text.slice(1),
        { type: "finish" },
      ]),
    );
    const all = await updates();
    expect(all.findLast((update) => update.text === "")?.reasoning).toBe("Weigh it.");
    expect(all.at(-1)).toMatchObject({ text: "Hello", reasoning: "Weigh it." });
  });

  it("carries the exact prompt sent and the model's own count, cached tokens included", async () => {
    vi.stubGlobal("fetch", async () =>
      sseResponse([
        { type: "start" },
        { type: "data-prompt", data: prompt, transient: true },
        ...text.slice(1),
        { type: "finish", messageMetadata: { inputTokens: 12, cachedTokens: 5 } },
      ]),
    );
    const all = await updates();
    expect(all[0]?.prompt).toEqual(prompt);
    expect(all.at(-1)).toMatchObject({ text: "Hello", prompt, inputTokens: 12, cachedTokens: 5 });
    expect(all.at(-1)).not.toHaveProperty("outputTokens");
    expect(all.at(-1)).not.toHaveProperty("reasoningTokens");
  });

  it("carries what the model wrote and its reasoning share when the provider says", async () => {
    vi.stubGlobal("fetch", async () =>
      sseResponse([
        ...text,
        {
          type: "finish",
          messageMetadata: {
            inputTokens: 12,
            cachedTokens: 5,
            outputTokens: 820,
            reasoningTokens: 210,
          },
        },
      ]),
    );
    const all = await updates();
    expect(all.at(-1)).toMatchObject({ outputTokens: 820, reasoningTokens: 210 });
  });

  it.each([
    ["upstream_busy", "upstream_busy"],
    ["upstream_refused", "upstream_refused"],
    ["upstream_quota", "upstream_quota"],
    ["upstream_signed_out", "upstream_signed_out"],
    ["generation_failed", undefined],
    ["x", undefined],
  ])(
    "tells a busy or signed-out provider apart by the error's code (%s)",
    async (errorText, upstream) => {
      vi.stubGlobal("fetch", async () =>
        sseResponse([{ type: "start" }, { type: "error", errorText }]),
      );
      await expect(
        (async () => {
          for await (const _ of streamReply(request, new AbortController().signal)) {
            // Nothing to read before the error.
          }
        })(),
      ).rejects.toMatchObject({ reason: "provider", upstream });
    },
  );

  it("yields the prompt sent even when the reply fails before any output", async () => {
    vi.stubGlobal("fetch", async () =>
      sseResponse([
        { type: "start" },
        { type: "data-prompt", data: prompt, transient: true },
        { type: "error", errorText: "generation_failed" },
      ]),
    );
    const seen: ReplyUpdate[] = [];
    await expect(
      (async () => {
        for await (const update of streamReply(request, new AbortController().signal)) {
          seen.push(update);
        }
      })(),
    ).rejects.toMatchObject({ reason: "provider" });
    expect(seen.at(-1)?.prompt).toEqual(prompt);
  });

  it.each([
    [
      "a prompt part that is not a prompt",
      [{ type: "start" }, { type: "data-prompt", data: { model: 1 } }, ...text.slice(1)],
    ],
    ["a reset out of order", [...text, { type: "data-reset", data: { attempt: 8 } }]],
    ["an invalid wait", [...text, { type: "data-wait", data: { retryAfterS: -1 } }]],
    ["a usage part that is not usage", [...text, { type: "data-usage", data: { calls: "many" } }]],
    ["a chunk of no known type", [...text, { type: "text-flood", id: "t" }]],
  ])("tells %s apart from a dropped connection", async (_label, chunks) => {
    vi.stubGlobal("fetch", async () => sseResponse([...chunks, { type: "finish" }]));
    await expect(collect()).rejects.toMatchObject({
      name: "GenerationError",
      reason: "unreadable",
    });
  });

  it("tells a chunk that is not JSON apart from a dropped connection", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          `data: ${JSON.stringify({ type: "start" })}\n\ndata: {"type":\n\ndata: ${JSON.stringify({ type: "finish" })}\n\n${DONE}`,
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    await expect(collect()).rejects.toMatchObject({ reason: "unreadable" });
  });

  it.each([
    [409, "context_window_unknown"],
    [422, "prompt_too_long"],
  ])("names why the server refused (%i)", async (status, error) => {
    vi.stubGlobal("fetch", async () => Response.json({ error }, { status }));
    await expect(collect()).rejects.toMatchObject({ reason: "refused", code: error });
  });
});

describe("partial reply footer", () => {
  const reply: Reply = {
    id: "r",
    text: "Story",
    reasoning: "",
    thoughtMs: null,
    status: "complete",
  };
  const render = (change: Partial<Reply>, last = true) =>
    renderToStaticMarkup(createElement(ReplyNote, { reply: { ...reply, ...change }, last }));

  it("says the reply being written lost its connection and is reconnecting", () => {
    const state = { generating: true, reconnecting: true } as ChatState;
    vi.mocked(useChat).mockImplementation((selector) => selector(state));
    try {
      const out = render({ status: "streaming", text: "Sto" });
      expect(out).toContain("Connection lost. Reconnecting.");
      expect(out).toContain("text-reed");
      expect(out).toContain('role="status"');
      // Only the streaming reply carries it.
      expect(render({ status: "complete" })).not.toContain("Reconnecting");
      state.reconnecting = false;
      expect(render({ status: "streaming", text: "Sto" })).not.toContain("Reconnecting");
    } finally {
      vi.mocked(useChat).mockReset();
    }
  });

  it.each([
    [
      { finishReason: "length" },
      true,
      "Cut off at the output limit. Continue writes on from here.",
      "text-reed",
    ],
    [{ finishReason: "length" }, false, "Cut off at the output limit.", "text-reed"],
    [
      { finishReason: "length", text: "", reasoning: "Thinking" },
      true,
      "The output limit ran out while the model was reasoning, before any reply.",
      "text-reed",
    ],
    [
      { finishReason: "length", text: "", hiddenMs: 500 },
      true,
      "The output limit ran out while the model was reasoning, before any reply.",
      "text-reed",
    ],
    [
      { finishReason: "length", text: "" },
      true,
      "The output limit ran out before any reply.",
      "text-reed",
    ],
    [
      { finishReason: "content-filter" },
      true,
      "Stopped by the provider's content filter.",
      "text-ember",
    ],
    [
      { finishReason: "content-filter", text: "" },
      true,
      "The provider's content filter blocked this reply.",
      "text-ember",
    ],
  ] satisfies [Partial<Reply>, boolean, string, string][])(
    "renders %j",
    (change, last, text, tone) => {
      const out = render(change, last);
      expect(out).toContain(text.replaceAll("'", "&#x27;"));
      expect(out).toContain(tone);
      expect(out).toContain("font-sans text-ui");
      expect(out).toContain(`role="${tone === "text-ember" ? "alert" : "status"}"`);
    },
  );

  it.each([
    [{ failure: "unreachable", text: "" }, "No reply: the server couldn't be reached."],
    [{ failure: "server", text: "" }, "No reply: the model's provider answered with an error."],
    [{ failure: "provider", text: "" }, "No reply: the model's provider answered with an error."],
    [{ failure: "stream", text: "" }, "No reply: the connection dropped."],
    [{ failure: "unreadable", text: "" }, "No reply: the reply could not be read."],
    [{ failure: "stream" }, "The reply was cut off: the connection dropped."],
    [
      { failure: "provider" },
      "The reply was cut off: the model's provider answered with an error.",
    ],
    [{ failure: "unreadable" }, "The reply was cut off: the rest could not be read."],
    [{ failure: "unreachable" }, "The reply was cut off: the connection dropped."],
    [{ text: "" }, "No reply."],
  ] satisfies [Partial<Reply>, string][])("says why a reply failed: %j", (change, text) => {
    const out = render({ ...change, status: "failed" });
    expect(out).toContain(text.replaceAll("'", "&#x27;"));
    expect(out).toContain('role="alert"');
    expect(out).toContain("text-ember");
    expect(out).toContain("font-sans text-ui");
    expect(out).toContain("Try again</button>");
  });

  it("keeps a stop apart from a failure", () => {
    const out = render({ status: "stopped" });
    expect(out).toContain("Stopped.</span>");
    expect(out).toContain('role="status"');
    expect(out).not.toContain('role="alert"');
    expect(out).not.toContain("Try again</button>");
  });

  it("keeps failure, refusal and busy notices ahead of partial endings", () => {
    for (const failed of ["continue", "replace"] as const) {
      const out = render({ finishReason: "length", failed });
      expect(out).toContain(
        `${failed === "continue" ? "Continue" : "Replace"} failed; the reply is as it was.`,
      );
      expect(out).not.toContain("output limit");
    }
    expect(render({ finishReason: "length", refusal: "prompt_too_long" })).toContain("Not sent:");
    expect(
      render({ finishReason: "content-filter", upstream: "upstream_busy", status: "failed" }),
    ).not.toContain("content filter");
    const signedOut = render({
      finishReason: "content-filter",
      upstream: "upstream_signed_out",
      status: "failed",
    });
    expect(signedOut).toContain(MODEL_SIGNED_OUT.replaceAll("'", "&#x27;"));
    expect(signedOut).not.toContain("content filter");
    expect(signedOut).not.toContain("busy");
    expect(render({ finishReason: "length", status: "streaming" })).toBe("");
    expect(render({})).toBe("");
  });
});

describe("fetchPreview", () => {
  it("returns the previewed prompt", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ prompt }));
    const { mode: _mode, ...preview } = request;
    expect(await fetchPreview({ ...preview, messages: [] }, new AbortController().signal)).toEqual({
      ok: true,
      prompt,
    });
  });

  it.each([
    [409, "context_window_unknown"],
    [422, "prompt_too_long"],
    [502, "unavailable"],
  ])("returns why a preview failed (%i)", async (status, error) => {
    vi.stubGlobal("fetch", async () => Response.json({ error }, { status }));
    const { mode: _mode, ...preview } = request;
    expect(await fetchPreview(preview, new AbortController().signal)).toEqual({
      ok: false,
      error: error === "unavailable" ? "unavailable" : error,
    });
  });
});
