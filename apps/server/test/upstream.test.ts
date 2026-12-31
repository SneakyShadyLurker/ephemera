import { type CallRecord, calibrationRatio, MEMORY_LIMITS } from "@ephemera/core";
import { APICallError, generateText, RetryError, streamText } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AppConfig } from "../src/config.ts";
import { createLogger } from "../src/log.ts";
import { helperInputTokens, objectCaller, roomFor } from "../src/object-call.ts";
import { callFailure, createUpstream, instanceCacheKey } from "../src/upstream.ts";
import { callRecorder, reportedUsage } from "../src/usage.ts";
import { type FakeUpstreamOptions, fakeUpstream } from "./fake-upstream.ts";
import { config, testApp } from "./helpers.ts";

/** The provider's own words, which no log line or failure may carry. */
const CANARY = "canary-upstream-3e9b";
type Body = Record<string, unknown>;

/**
 * The upstream client over a provider that answers as `answer` says for a
 * request's body, or as the fake does; `requests` is every one it saw.
 */
function client(
  answer: (body: Body, headers: Headers) => Response | undefined = () => undefined,
  change: Partial<AppConfig> = {},
  options: FakeUpstreamOptions = { chunks: ["ok"] },
) {
  const fake = fakeUpstream(options);
  const lines: string[] = [];
  const log = createLogger((line) => lines.push(line));
  const requests: { body: Body; headers: Headers; redirect: RequestInit["redirect"] }[] = [];
  const upstream = createUpstream(
    { ...config, ...change },
    async (input, init) => {
      const body: Body = JSON.parse(String(init?.body));
      const headers = new Headers(init?.headers);
      requests.push({ body, headers, redirect: init?.redirect });
      return answer(body, headers) ?? fake.fetch(input, init);
    },
    log,
  );
  const recorder = callRecorder();
  return {
    upstream,
    requests,
    lines,
    calls: () => recorder.snapshot().calls,
    ask: ({
      model = "m",
      cap = 0,
      budget,
    }: {
      model?: string;
      cap?: number;
      budget?: number;
    } = {}) =>
      generateText({
        model: upstream.model(model, null, { recorder, purpose: "cast.update" }),
        prompt: "synthetic",
        ...(cap === 0 ? {} : { maxOutputTokens: cap }),
        ...upstream.settings({}, "key", budget),
      }),
    stream: () => streamText({ model: upstream.model("m", null), prompt: "x", onError: () => {} }),
  };
}
const refusal = (error: Body, status = 400, headers: Record<string, string> = {}) =>
  Response.json({ error: { message: CANARY, ...error } }, { status, headers });
const fastApi = (...detail: Body[]) => Response.json({ detail }, { status: 422 });

afterEach(() => {
  vi.useRealTimers();
});

it.each([
  ["http://localhost:11434/v1", "gpt-oss:20b", true],
  ["http://[::1]:8000/v1", "weights", true],
  ["http://node-a.local/v1", "weights", true],
  ["http://192.168.1.3:8317/v1", "Node-A.local/weights", true],
  ["http://gateway:8317/v1", "node-a/weights", true],
  ["http://custom.test/v1", "custom/weights", true],
  ["http://gateway:8317/v1", "weights", false],
  ["http://gateway:8317/v1", "node-a/openai/gpt-6", false],
  ["http://localhost/v1", "gpt-6.3-astra", false],
  ["https://openrouter.ai/api/v1", "node-a/weights", false],
  ["https://api.openai.com/v1", "custom/weights", false],
  ["http://unknown.local/v1", "weights", false],
])("a refused call to %s for %s is free to repeat: %s", (upstreamBaseUrl, model, local) => {
  const { upstream } = client(undefined, {
    upstreamBaseUrl,
    localModels: ["custom/weights"],
    localHosts: ["node-a"],
  });
  const next = upstream.refusalBudget(model);
  expect(Array.from({ length: 8 }, next).filter(Boolean)).toHaveLength(local ? 5 : 0);
});

describe("a failed call", () => {
  const failure = (
    status: number,
    error: Body = {},
    responseHeaders: Record<string, string> = {},
  ) =>
    new APICallError({
      message: CANARY,
      url: "http://upstream.test",
      requestBodyValues: { prompt: CANARY },
      statusCode: status,
      responseHeaders,
      responseBody: JSON.stringify({ error: { message: CANARY, ...error } }),
    });

  it.each([
    [failure(401), "upstream_signed_out"],
    [failure(503, { message: "auth_unavailable: no auth" }), "upstream_signed_out"],
    [failure(402), "upstream_quota"],
    [failure(502, { code: "insufficient_balance" }), "upstream_quota"],
    [failure(500, { code: "content_filter" }), "upstream_refused"],
    [failure(503), "upstream_busy"],
    [{ code: 429, message: CANARY }, "upstream_busy"],
    [failure(500), undefined],
    [new TypeError(CANARY), undefined],
  ])("is told apart by the provider's own signal, naming none of its words (%#)", (error, code) => {
    const retried = new RetryError({
      message: CANARY,
      reason: "maxRetriesExceeded",
      errors: [failure(500), error],
    });
    expect(callFailure(retried).upstream).toBe(code);
    expect(JSON.stringify(callFailure(retried))).not.toContain(CANARY);
  });

  it("carries a busy provider's wait in whole seconds", () => {
    const wait = (headers: Record<string, string>) => callFailure(failure(429, {}, headers));
    expect(wait({ "retry-after": "7" }).retryAfterS).toBe(7);
    expect(wait({ "retry-after-ms": "1500" }).retryAfterS).toBe(2);
    const date = new Date(Date.now() + 30_000).toUTCString();
    expect(wait({ "retry-after": date }).retryAfterS).toBeGreaterThan(25);
    expect(wait({ "retry-after": "soon" })).not.toHaveProperty("retryAfterS");
  });

  it("is retried only while busy, never when that is the proxy's or cannot help", async () => {
    const soon = { "retry-after": "0" };
    const attempts = async (response: () => Response, change?: Partial<AppConfig>) => {
      const { ask, requests } = client(response, change);
      await expect(ask()).rejects.toThrow();
      return requests.length;
    };
    expect(await attempts(() => refusal({}, 503, soon))).toBe(3);
    const proxy = { upstreamBaseUrl: "http://localhost:8317/v1" };
    expect(await attempts(() => refusal({}, 503, soon), proxy)).toBe(1);
    expect(await attempts(() => refusal({ retryable: false }, 429, soon))).toBe(1);
    expect(await attempts(() => refusal({}, 429, { "retry-after": "120" }))).toBe(1);
    expect(await attempts(() => refusal({ code: "insufficient_quota" }, 503, soon))).toBe(1);
  });

  it("inside a stream wins over a finish sent after it", async () => {
    const events = [
      { error: { message: CANARY, code: "content_filter" } },
      { choices: [{ index: 0, finish_reason: "stop", delta: { content: "late" } }] },
    ];
    const { stream } = client(
      () =>
        new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          headers: { "content-type": "text/event-stream" },
        }),
    );
    const parts = [];
    for await (const part of stream().stream) parts.push(part);
    const error = parts.find((part) => part.type === "error")?.error;
    expect(callFailure(error).upstream).toBe("upstream_refused");
    expect(parts.some((part) => part.type === "text-delta")).toBe(false);
  });

  it("a provider's own word for a refusal reads as a content filter", async () => {
    const { ask, stream } = client(undefined, {}, { chunks: ["partial"], finishReason: "refusal" });
    expect((await ask()).finishReason).toBe("content-filter");
    expect(await stream().finishReason).toBe("content-filter");
  });
});

describe("a provider that refuses a field of the request", () => {
  const unsupported = (field: string) =>
    refusal({ code: 400, message: `Unsupported parameter: ${field} ${CANARY}` });
  const extra = (...loc: string[]) => ({ type: "extra_forbidden", loc, msg: CANARY });

  it("is asked without it, and the model remembers for a while", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { ask, requests, calls, lines } = client((body) =>
      body.model === "first" && "prompt_cache_key" in body
        ? unsupported("prompt_cache_key")
        : undefined,
    );
    for (const model of ["first", "second", "first"]) await ask({ model });
    vi.advanceTimersByTime(16 * 60_000);
    await ask({ model: "first" });
    expect(requests.map(({ body }) => "prompt_cache_key" in body)).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
    ]);
    expect(requests.every(({ headers }) => headers.has("x-session-affinity"))).toBe(true);
    expect(calls().map((call) => call.httpAttempts)).toEqual([2, 1, 1, 2]);
    expect(lines.join("\n")).toContain("upstream.cache_extensions_off");
    expect(lines.join("\n")).not.toMatch(new RegExp(`${CANARY}|synthetic`));
  });

  it("named several at once is asked without all of them, the rest unchanged", async () => {
    const { ask, requests } = client((body) =>
      "thinking_budget" in body
        ? fastApi(
            extra("body", "prompt_cache_key"),
            extra("body", "thinking_budget"),
            extra("header", "x-session-affinity"),
          )
        : undefined,
    );
    await ask({ cap: 512, budget: 128 });
    expect(requests).toHaveLength(2);
    const { body, headers } = requests[1] ?? {};
    expect(body).toMatchObject({ max_tokens: 512 });
    expect(body).not.toHaveProperty("prompt_cache_key");
    expect(body).not.toHaveProperty("thinking_budget");
    expect(headers?.has("x-session-affinity")).toBe(false);
  });

  it("over a stream's usage still streams", async () => {
    const { stream, requests } = client((body) =>
      "stream_options" in body ? fastApi(extra("body", "include_usage")) : undefined,
    );
    for (let call = 0; call < 2; call++) expect(await stream().text).toBe("ok");
    expect(requests.map(({ body }) => "stream_options" in body)).toEqual([true, false, false]);
  });

  it("over the output cap gets the name and the limit it asks for, never more", async () => {
    const { ask, requests } = client((body) => {
      if ("max_tokens" in body)
        return refusal({ message: "max_tokens is not supported. Use max_completion_tokens." });
      if (Number(body.max_completion_tokens) <= 32_768) return undefined;
      return refusal({
        message: "This model supports at most 32768 completion tokens.",
        param: "max_tokens",
      });
    });
    await ask({ cap: 100_000 });
    await ask({ cap: 100_000 });
    await ask({ cap: 123 });
    expect(requests.map(({ body }) => body.max_tokens ?? body.max_completion_tokens)).toEqual([
      100_000, 100_000, 32_768, 32_768, 123,
    ]);
  });

  it.each([
    [
      "refused content",
      refusal({ code: "content_filter", message: "Unsupported parameter: prompt_cache_key" }),
    ],
    [
      "a full context",
      refusal({ code: "context_length_exceeded", message: "max_tokens too large" }),
    ],
    [
      "another field",
      refusal({ param: "messages", message: "Unsupported parameter: prompt_cache_key" }),
    ],
    [
      "a field of that name in a message",
      fastApi(extra("body", "messages", "0", "prompt_cache_key")),
    ],
  ])("is not asked again over %s", async (_, response) => {
    const { ask, requests } = client(() => response);
    await expect(ask({ cap: 128 })).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  it("learns nothing from a retry that failed too, whose error comes back whole", async () => {
    const { ask, requests } = client((body) =>
      "prompt_cache_key" in body
        ? unsupported("prompt_cache_key")
        : refusal({ message: "messages is invalid" }, 422),
    );
    for (let call = 0; call < 2; call++) {
      const error = await ask().catch((caught: unknown) => caught);
      expect(APICallError.isInstance(error) && error.responseBody).toContain("messages is invalid");
    }
    expect(requests.map(({ body }) => "prompt_cache_key" in body)).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  it("is the configured one alone: no request follows a redirect, or invents a key", async () => {
    const { ask, requests } = client(
      (body) => ("prompt_cache_key" in body ? unsupported("prompt_cache_key") : undefined),
      { upstreamApiKey: undefined },
    );
    await ask();
    expect(requests.map(({ redirect }) => redirect)).toEqual(["manual", "manual"]);
    expect(requests[0]?.headers.has("Authorization")).toBe(false);
  });
});

describe("what a call cost", () => {
  it("is recorded for each attempt, a failed one's as unknown", async () => {
    let tried = 0;
    const { ask, calls } = client(() => {
      tried += 1;
      return tried === 1 ? refusal({}, 503, { "retry-after": "0" }) : undefined;
    });
    await ask();
    expect(calls()).toMatchObject([
      { status: "failed", usage: {} },
      { status: "completed", usage: { inputTokens: 3, outputTokens: 5 } },
    ] satisfies Partial<CallRecord>[]);
    expect(JSON.stringify(calls())).not.toContain(CANARY);
  });

  it("is only what the provider reported: a zero is a count, a missing figure is not", () => {
    expect(
      reportedUsage({
        raw: {
          prompt_tokens: 12,
          completion_tokens: 2.5,
          completion_tokens_details: { reasoning_tokens: 0 },
          prompt_tokens_details: { cached_tokens: null },
        },
      }),
    ).toEqual({ inputTokens: 12, reasoningTokens: 0 });
    expect(
      reportedUsage({ raw: { cache_read_input_tokens: 600, cache_creation_input_tokens: 128 } }),
    ).toEqual({ cachedTokens: 600, cacheWriteTokens: 128 });
  });
});

describe("a helper call", () => {
  const target = { model: "m", window: 200_000, ratio: 1.3, settings: {}, cacheKey: "fixed" };

  it("has the room its messages leave, up to the model's output, or none", () => {
    const texts = ["instructions", "input ".repeat(500)];
    const input = Math.ceil(helperInputTokens(texts) * target.ratio);
    const room = (window: number, maxOutput = 100_000) =>
      roomFor({ ...target, window, maxOutput }, texts);
    expect(room(input + MEMORY_LIMITS.replyReserve)).toBe(MEMORY_LIMITS.replyReserve);
    expect(room(input + MEMORY_LIMITS.replyReserve - 1)).toBeNull();
    expect(room(200_000, 16_384)).toBe(16_384);
  });

  it("corrects later estimates by what the model counted, when it said", async () => {
    for (const withoutUsage of [false, true]) {
      const { upstream } = client(undefined, {}, { chunks: ['{"value":"done"}'], withoutUsage });
      const calibration = new Map([["m", 1.3]]);
      const [instructions, message] = ["Return JSON.", "synthetic ".repeat(2_000)] as const;
      const result = await objectCaller({ log: createLogger(() => {}), upstream })(
        { ...target, maxOutput: 100_000, calibration },
        {
          event: "cast.update",
          instructions,
          message,
          room: 100_000,
          schema: z.object({ value: z.string() }),
          clamp: (value) => value,
          failure: "cast_failed",
          signal: new AbortController().signal,
        },
      );
      expect(result).toMatchObject({ ok: true, value: { value: "done" } });
      const counted = calibrationRatio(3, helperInputTokens([instructions, message]));
      expect(calibration.get("m")).toBe(withoutUsage ? 1.3 : counted);
    }
  });
});

it("an instance's cache key names its scope to no one else", () => {
  const [one, two] = [{}, {}];
  const key = instanceCacheKey(one, "character-a");
  expect(instanceCacheKey(one, "character-a")).toBe(key);
  expect(instanceCacheKey(one, "character-b")).not.toBe(key);
  expect(instanceCacheKey(two, "character-a")).not.toBe(key);
});

it("an AI SDK warning is logged by what it is about, never its words", () => {
  const { lines } = testApp();
  const logger = globalThis.AI_SDK_LOG_WARNINGS;
  if (typeof logger !== "function") throw new Error("no warning logger");
  logger({
    model: "fake-model",
    provider: "upstream.chat",
    warnings: [
      { type: "unsupported", feature: "topK", details: CANARY },
      { type: "other", message: CANARY },
    ],
  });
  expect(lines.map((line) => JSON.parse(line).errorClass)).toEqual(["unsupported:topK", "other"]);
  expect(lines.join("\n")).not.toContain(CANARY);
});
