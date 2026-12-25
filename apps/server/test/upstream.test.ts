import {
  type ArtStreamEvent,
  blankCard,
  type CallRecord,
  CREATOR_LIMITS,
  calibrationRatio,
  callAccountingSchema,
  decodeArtFrames,
  MEMORY_LIMITS,
} from "@ephemera/core";
import {
  APICallError,
  type FinishReason,
  generateText,
  type LanguageModelMiddleware,
  RetryError,
  streamText,
} from "ai";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import type { UpstreamFetch } from "../src/catalog.ts";
import { createLogger } from "../src/log.ts";
import { helperInputTokens, objectCaller, roomFor } from "../src/object-call.ts";
import { countMessage, PRIMING } from "../src/tokens.ts";
import {
  callFailure,
  createUpstream,
  instanceCacheKey,
  upstreamSettings,
} from "../src/upstream.ts";
import { callRecorder, reportedUsage } from "../src/usage.ts";
import { fakeComfyui } from "./fake-comfyui.ts";
import { fakeUpstream } from "./fake-upstream.ts";
import { CLOCK, config, PICK_SEED, postJson, TEST_USER, testApp } from "./helpers.ts";

const SECRET = "canary-upstream-warning-3e9b";
/** A logger for tests that read no log lines. */
const quiet = createLogger(() => {});

describe("target-aware upstream policy", () => {
  it.each([
    ["http://localhost:11434/v1", "gpt-oss:20b", 5],
    ["http://127.0.0.1:8000/v1", "mlx-community/model", 5],
    ["http://[::1]:8000/v1", "weights", 5],
    ["http://node-a.local/v1", "weights", 5],
    ["http://node-b:8317/v1", "node-a/weights", 5],
    ["http://node-b:8317/v1", "unknown/weights", 0],
    ["http://node-b:8317/v1", "weights", 0],
    ["http://cli-proxy-api:8317/v1", "node-a/mlx-community/weights", 5],
    ["http://gateway:8317/v1", "node-a/weights", 5],
    ["http://gateway.local:8317/v1", "node-a/weights", 5],
    ["http://gateway.local:8317/v1", "weights", 0],
    ["http://gateway:8317/v1", "unknown/weights", 0],
    ["http://gateway:8317/v1", "node-a/openai/gpt-6", 0],
    ["https://gateway.example:8317/v1", "node-a/weights", 0],
    ["http://[2001:db8::1]:8317/v1", "node-a/weights", 0],
    ["http://localhost:9000/v1", "node-a/alias/groq/llama", 0],
    ["http://192.168.1.3:8317/v1", "Node-B.local/weights", 5],
    ["http://localhost:8317/v1", "unknown", 0],
    ["http://localhost:8317/v1", "node-a/openai/gpt-6", 0],
    ["http://localhost/v1", "anthropic/claude", 0],
    ["http://localhost/v1", "openrouter/llama", 0],
    ["http://localhost/v1", "gpt-6.3-astra", 0],
    ["http://node-a.local/v1", "groq/llama", 0],
    ["http://node-a.example/v1", "weights", 0],
    ["http://unknown.local/v1", "weights", 0],
    ["https://openrouter.ai/api/v1", "node-a/weights", 0],
    ["http://custom.test/v1", "custom/weights", 5],
    ["http://custom.test/v1", "custom/other", 0],
    ["https://api.openai.com/v1", "custom/weights", 0],
  ] as const)("limits %s %s to %d refusal retries", (upstreamBaseUrl, model, expected) => {
    const client = createUpstream(
      {
        ...config,
        upstreamBaseUrl,
        localModels: ["custom/weights", "groq/llama"],
        localHosts: ["node-a", "node-b", "openrouter.ai"],
      },
      fakeUpstream().fetch,
      quiet,
    );
    const next = client.refusalBudget(model);
    const sibling = client.refusalBudget(model);
    expect(Array.from({ length: 8 }, () => next()).filter(Boolean)).toHaveLength(expected);
    expect(sibling()).toBe(expected > 0);
  });

  it.each([
    [503, "auth_unavailable", "upstream_signed_out"],
    [502, "daily_rpd_limit_exceeded", "upstream_quota"],
    [402, "insufficient_balance", "upstream_quota"],
    [500, "content_filter", "upstream_refused"],
    [429, "rate_limit_exceeded", "upstream_busy"],
  ] as const)("stops immediately on %i %s", async (status, code, upstream) => {
    const fake = refusing(() =>
      Response.json(
        { error: { code, message: SECRET } },
        { status, headers: { "retry-after": status === 429 ? "120" : "0" } },
      ),
    );
    const client = createUpstream(config, fake.fetch, quiet);
    const failed = await generateText({
      model: client.model("example"),
      prompt: "synthetic",
    }).catch(callFailure);
    expect(failed).toMatchObject({
      status,
      upstream,
      ...(status === 429 ? { retryAfterS: 120 } : {}),
    });
    expect(fake.bodies).toHaveLength(1);
    expect(JSON.stringify(failed)).not.toContain(SECRET);
  });

  it("respects a provider's explicit no-retry flag even on a busy response", async () => {
    const fake = refusing(() =>
      Response.json(
        { error: { message: SECRET, code: "rate_limit_exceeded", retryable: false } },
        { status: 429, headers: { "retry-after": "0" } },
      ),
    );
    const client = createUpstream(config, fake.fetch, quiet);
    const failure = await generateText({
      model: client.model("example"),
      prompt: "synthetic",
    }).catch(callFailure);
    expect(failure).toMatchObject({ upstream: "upstream_busy" });
    expect(fake.bodies).toHaveLength(1);
  });

  it("leaves transient server retries to the proxy", async () => {
    const fake = refusing(
      () => new Response(null, { status: 503, headers: { "retry-after": "0" } }),
    );
    const client = createUpstream(
      { ...config, upstreamBaseUrl: "http://localhost:8317/v1" },
      fake.fetch,
      quiet,
    );
    await expect(
      generateText({ model: client.model("cloud"), prompt: "synthetic" }),
    ).rejects.toThrow();
    expect(fake.bodies).toHaveLength(1);
  });

  it.each(["refusal", "safety", "content-filter"])(
    "recognizes the explicit %s stop reason for both transports",
    async (finishReason) => {
      const fake = fakeUpstream({ finishReason, chunks: ["partial"] });
      const client = createUpstream(config, fake.fetch, quiet);
      const params = { model: client.model("example"), prompt: "synthetic" };
      expect((await generateText(params)).finishReason).toBe("content-filter");
      const streamed = streamText(params);
      await streamed.consumeStream();
      expect(await streamed.finishReason).toBe("content-filter");
      expect(fake.records).toHaveLength(2);
    },
  );

  it.each([
    [401, "upstream_signed_out"],
    [402, "upstream_quota"],
    [429, "upstream_busy"],
  ] as const)("classifies numeric provider error %i inside a stream", (code, expected) => {
    expect(callFailure({ code, message: SECRET }).upstream).toBe(expected);
  });

  it("preserves the first SSE error despite a misleading successful finish", async () => {
    const fake = refusing(
      () =>
        new Response(
          `${[
            { error: { message: SECRET, code: "content_filter" } },
            { choices: [{ index: 0, finish_reason: "stop", delta: { content: "late" } }] },
          ]
            .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
            .join("")}data: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const client = createUpstream(config, fake.fetch, quiet);
    const errors: unknown[] = [];
    let text = "";
    for await (const part of streamText({
      model: client.model("example"),
      prompt: "synthetic",
      onError: ({ error }) => {
        errors.push(callFailure(error));
      },
    }).stream) {
      if (part.type === "text-delta") text += part.text;
    }
    expect(errors[0]).toMatchObject({ upstream: "upstream_refused" });
    expect(text).toBe("");
    expect(fake.bodies).toHaveLength(1);
  });

  it("isolates negotiated fields by model, expires them and counts the extra HTTP request", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const fake = refusing((body) =>
        body.model === "first" && has("prompt_cache_key")(body)
          ? Response.json(
              { error: { param: "prompt_cache_key", code: "unsupported_parameter" } },
              { status: 400 },
            )
          : undefined,
      );
      const client = createUpstream(config, fake.fetch, quiet);
      const recorder = callRecorder();
      const run = (model: string) =>
        generateText({
          model: client.model(model, null, { recorder, purpose: "cast.update" }),
          prompt: "synthetic",
          ...client.settings({}, "key"),
        });
      await run("first");
      await run("second");
      await run("first");
      vi.advanceTimersByTime(16 * 60_000);
      await run("first");
      expect(fake.bodies.map(has("prompt_cache_key"))).toEqual([
        true,
        false,
        true,
        false,
        true,
        false,
      ]);
      expect(recorder.snapshot().calls.map((call) => call.httpAttempts)).toEqual([2, 1, 1, 2]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not negotiate an output cap on context overflow", async () => {
    const fake = refusing(() =>
      Response.json(
        { error: { code: "context_length_exceeded", message: "max_tokens too large" } },
        { status: 400 },
      ),
    );
    const client = createUpstream(config, fake.fetch, quiet);
    await expect(
      generateText({ model: client.model("cloud"), prompt: "synthetic", maxOutputTokens: 128 }),
    ).rejects.toThrow();
    expect(fake.bodies).toHaveLength(1);
    expect(fake.bodies[0]?.max_tokens).toBe(128);
  });

  it("counts alternate cache reads and writes once, preserving explicit zero", () => {
    expect(
      reportedUsage({ raw: { cache_read_input_tokens: 600, cache_creation_input_tokens: 128 } }),
    ).toEqual({ cachedTokens: 600, cacheWriteTokens: 128 });
    expect(
      reportedUsage({
        raw: {
          cache_read_input_tokens: 600,
          prompt_tokens_details: {
            cache_write_tokens: 100,
            cached_tokens: 0,
            cached_creation_tokens: 100,
          },
        },
      }),
    ).toEqual({ cachedTokens: 0, cacheWriteTokens: 100 });
  });
});

describe("reported provider attempt usage", () => {
  it("settles narration retry failures as unknown-usage attempts", async () => {
    const fake = fakeUpstream({
      failWith: { status: 503, body: SECRET, headers: { "Retry-After": "0" } },
    });
    const { app } = testApp({ fetch: fake.fetch });
    const response = await app.request(
      "/api/chat",
      postJson({
        model: "fake-model",
        clock: CLOCK,
        pickSeed: PICK_SEED,
        messages: [{ role: "user", content: "synthetic" }],
      }),
    );
    const parts = (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice(6)));
    const accounting = callAccountingSchema.parse(
      parts.find((part) => part.type === "data-usage")?.data,
    );
    expect(accounting.calls.map(({ status, usage }) => ({ status, usage }))).toEqual(
      Array.from({ length: 3 }, () => ({ status: "failed", usage: {} })),
    );
  });

  it("records an aborted actual provider invocation without inventing usage", async () => {
    const controller = new AbortController();
    const recorder = callRecorder();
    const upstream = createUpstream(
      config,
      async () => {
        controller.abort();
        throw new DOMException("synthetic", "AbortError");
      },
      quiet,
    );
    await expect(
      generateText({
        model: upstream.model("fake-model", null, { recorder, purpose: "memory.opening" }),
        prompt: "synthetic",
        abortSignal: controller.signal,
        maxRetries: 0,
      }),
    ).rejects.toThrow();
    expect(recorder.snapshot().calls).toMatchObject([{ status: "aborted", usage: {} }]);
  });
  it("reports scene text work before image failure", async () => {
    const fake = fakeUpstream({ chunks: ["A synthetic image prompt"] });
    // An answered failure: a worker that does not answer would be waited for as it starts up.
    const comfy = fakeComfyui({ redirect: true });
    const { app, instances } = testApp({
      fetch: (input, init) =>
        String(input).startsWith("https://comfy.test")
          ? comfy.fetch(input, init)
          : fake.fetch(input, init),
      comfyuiSocket: comfy.socket,
    });
    const { stores } = instances.instance(TEST_USER);
    stores.settings.update({ comfyuiBaseUrl: "https://comfy.test:8188" });
    const characterId = stores.characters.create(blankCard("Synthetic"));
    const body = {
      model: "fake-model",
      characterId,
      picture: crypto.randomUUID(),
      kind: "subject",
      source: "Synthetic scene",
      workflow: "h3-image",
    };
    const response = await app.request("/api/scene", postJson(body));
    async function* chunks() {
      yield new Uint8Array(await response.arrayBuffer());
    }
    const events: ArtStreamEvent[] = [];
    for await (const event of decodeArtFrames(chunks())) events.push(event);
    const accounting = callAccountingSchema.parse(
      events.flatMap((event) => ("accounting" in event ? [event.accounting] : []))[0],
    );
    expect(accounting.calls).toHaveLength(1);
    expect(accounting.calls[0]).toMatchObject({
      purpose: "scene.prompt",
      status: "completed",
      usage: { inputTokens: 3, outputTokens: 5 },
    });
    expect(events.at(-1)?.type).toBe("error");
  });
  it("uses raw numeric presence, retaining zero and rejecting normalized invented zero", () => {
    expect(
      reportedUsage({
        raw: {
          prompt_tokens: 12,
          completion_tokens_details: { reasoning_tokens: 0 },
          prompt_tokens_details: { cached_tokens: null },
          private: SECRET,
        },
      }),
    ).toEqual({ inputTokens: 12, reasoningTokens: 0 });
    expect(reportedUsage({})).toEqual({});
    expect(reportedUsage({ raw: { prompt_tokens: -1, completion_tokens: 2.5 } })).toEqual({});
  });
  it("records each actual SDK retry, leaving failed transport attempts unknown", async () => {
    const fake = fakeUpstream({
      turns: [
        { failWith: { status: 503, body: SECRET, headers: { "Retry-After": "0" } } },
        { chunks: ["answer"] },
      ],
    });
    const upstream = createUpstream(config, fake.fetch, quiet);
    const recorder = callRecorder();
    await generateText({
      model: upstream.model("fake-model", null, { recorder, purpose: "cast.update" }),
      prompt: "synthetic",
      ...upstreamSettings({}, undefined),
    });
    const { calls } = recorder.snapshot();
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ status: "failed", usage: {} });
    expect(calls[1]).toMatchObject({
      status: "completed",
      usage: { inputTokens: 3, outputTokens: 5 },
    });
    expect(calls[0]?.id).not.toBe(calls[1]?.id);
    expect(JSON.stringify(calls)).not.toContain(SECRET);
  });
  it.each(["reply", "continue", "impersonate"] as const)(
    "reports narration attempt receipts for %s",
    async (mode) => {
      const fake = fakeUpstream();
      const { app } = testApp({ fetch: fake.fetch });
      const body = {
        model: "fake-model",
        clock: CLOCK,
        pickSeed: PICK_SEED,
        mode,
        messages: [{ role: mode === "continue" ? "assistant" : "user", content: "synthetic" }],
      };
      const negotiated = await app.request("/api/chat", postJson(body));
      const stream = await negotiated.text();
      const parts = stream
        .split("\n")
        .filter((line) => line.startsWith("data: {"))
        .map((line) => JSON.parse(line.slice(6)));
      const receipt = callAccountingSchema.parse(
        parts.find((part) => part.type === "data-usage")?.data,
      );
      expect(receipt.calls).toHaveLength(1);
      expect(receipt.calls[0]).toMatchObject({
        purpose: "narration",
        status: "completed",
        usage: { inputTokens: 3, outputTokens: 5 },
      });
      expect(receipt.calls[0]?.usage.cachedTokens).toBeUndefined();
    },
  );
});

describe("the session cache extensions", () => {
  const cacheKey = crypto.randomUUID();
  const chat = {
    model: "fake-model",
    clock: CLOCK,
    pickSeed: PICK_SEED,
    messages: [{ role: "user", content: "synthetic" }],
    cacheKey,
  };

  it.each([
    ["on by default", {}],
    ["on", { upstreamSessionCache: true }],
  ])("send the chat's cache key when %s", async (_label, overrides) => {
    const fake = fakeUpstream({ chunks: ["ok"] });
    const { app } = testApp({ fetch: fake.fetch }, overrides);
    await (await app.request("/api/chat", postJson(chat))).text();
    expect(fake.records[0]?.body).toMatchObject({ prompt_cache_key: cacheKey });
    expect(fake.records[0]?.affinity).toBe(cacheKey);
  });

  it("send neither the body field nor the header when off", async () => {
    const fake = fakeUpstream({ chunks: ["ok"] });
    const { app } = testApp({ fetch: fake.fetch }, { upstreamSessionCache: false });
    const response = await app.request("/api/chat", postJson(chat));
    expect(await response.text()).toContain("ok");
    expect(fake.records[0]?.body).not.toHaveProperty("prompt_cache_key");
    expect(fake.records[0]?.affinity).toBeNull();
  });

  it("keeps the chat budget out of helper calls to the very same model", async () => {
    const fake = fakeUpstream();
    const settings = { ...config, warmModel: "fake-model", warmModelChatBudget: 256 };
    const upstream = createUpstream(settings, fake.fetch, quiet);
    await generateText({
      model: upstream.model("fake-model", null),
      prompt: "synthetic",
      ...upstream.settings({ reasoning: "low" }, cacheKey),
    });
    expect(fake.records[0]?.body).toMatchObject({ reasoning_effort: "low" });
    expect(fake.records[0]?.body).not.toHaveProperty("thinking_budget");
  });

  it("leave every call's settings without a cache key when off", async () => {
    const fake = fakeUpstream({ chunks: ["ok"] });
    const upstream = createUpstream({ ...config, upstreamSessionCache: false }, fake.fetch, quiet);
    await generateText({
      model: upstream.model("fake-model", null),
      prompt: "synthetic",
      ...upstream.settings({ temperature: 0.5 }, cacheKey),
    });
    expect(fake.records[0]?.body).toMatchObject({ temperature: 0.5 });
    expect(fake.records[0]?.body).not.toHaveProperty("prompt_cache_key");
    expect(fake.records[0]?.affinity).toBeNull();
  });
});

describe("an upstream that rejects the session cache extensions", () => {
  const cacheKey = crypto.randomUUID();
  const chat = {
    model: "fake-model",
    clock: CLOCK,
    pickSeed: PICK_SEED,
    messages: [{ role: "user", content: "synthetic" }],
    cacheKey,
  };
  /** The provider's refusal, naming the field beside a canary that must never reach a log. */
  const refusal = (status: number, field = "prompt_cache_key") =>
    Response.json(
      { error: { message: `Unrecognized request argument supplied: ${field} ${SECRET}` } },
      { status },
    );
  const carries = (body: unknown) =>
    typeof body === "object" && body !== null && Object.hasOwn(body, "prompt_cache_key");
  /**
   * The fake upstream behind a provider that refuses a completion carrying
   * the field with `refuse`, and answers `retried` (else the fake) to one
   * without it; `attempts` is every completion request it saw, in order.
   */
  function rejecting(refuse: () => Response, retried?: () => Response) {
    const fake = fakeUpstream({ chunks: ["ok"] });
    const attempts: { body: unknown; affinity: string | null }[] = [];
    const fetch: UpstreamFetch = async (input, init) => {
      if (new URL(String(input)).pathname.endsWith("/models")) return fake.fetch(input, init);
      const request = new Request(String(input), init);
      const body: unknown = await request.clone().json();
      attempts.push({ body, affinity: request.headers.get("x-session-affinity") });
      if (carries(body)) return refuse();
      return retried?.() ?? fake.fetch(input, init);
    };
    return { fetch, attempts };
  }
  const offEvents = (lines: string[]) =>
    lines
      .map((line) => JSON.parse(line))
      .filter((line) => line.event === "upstream.cache_extensions_off");

  it("remembers a numeric-code gateway rejection without disabling the affinity header", async () => {
    const upstream = rejecting(() =>
      Response.json(
        {
          error: { code: 400, message: "Unsupported parameter: prompt_cache_key" },
          detail: null,
        },
        { status: 400 },
      ),
    );
    const { app } = testApp({ fetch: upstream.fetch });
    for (let call = 0; call < 2; call++)
      expect(await (await app.request("/api/chat", postJson(chat))).text()).toContain("ok");
    expect(upstream.attempts.map(({ body }) => carries(body))).toEqual([true, false, false]);
    expect(upstream.attempts.every(({ affinity }) => affinity === cacheKey)).toBe(true);
  });

  it.each([
    {
      error: {
        code: 400,
        type: "content_filter",
        message: "Unsupported parameter: prompt_cache_key",
      },
    },
    { error: { code: 400, param: "messages", message: "Unsupported parameter: prompt_cache_key" } },
    { detail: [{ type: "extra_forbidden", loc: ["body", "messages", 0, "prompt_cache_key"] }] },
  ])("does not negotiate refused content or an unrelated field (%#)", async (payload) => {
    const upstream = rejecting(() => Response.json(payload, { status: 400 }));
    const client = createUpstream(config, upstream.fetch, quiet);
    await expect(
      generateText({
        model: client.model("openai/gpt-5"),
        prompt: "synthetic",
        ...client.settings({}, cacheKey),
      }),
    ).rejects.toThrow();
    expect(upstream.attempts).toHaveLength(1);
  });

  it.each(["", "  ", " Prompt_Cache_Key "])(
    "normalizes the provider's parameter %j",
    async (param) => {
      const upstream = rejecting(() =>
        Response.json(
          {
            error: { param, message: "Unsupported parameter: prompt_cache_key" },
          },
          { status: 400 },
        ),
      );
      const client = createUpstream(config, upstream.fetch, quiet);
      await generateText({
        model: client.model("fake-model"),
        prompt: "synthetic",
        ...client.settings({}, cacheKey),
      });
      expect(upstream.attempts.map(({ body }) => carries(body))).toEqual([true, false]);
    },
  );

  it("can correct a non-retryable parameter error without dropping the other affinity signal", async () => {
    const fake = fakeUpstream({ chunks: ["ok"] });
    const attempts: boolean[] = [];
    const client = createUpstream(
      config,
      async (input, init) => {
        const header = new Headers(init?.headers).has("x-session-affinity");
        attempts.push(header);
        if (header)
          return Response.json(
            {
              error: {
                code: "unsupported_parameter",
                param: "X-Session-Affinity",
                retryable: false,
              },
            },
            { status: 422 },
          );
        return fake.fetch(input, init);
      },
      quiet,
    );
    for (let i = 0; i < 2; i++)
      await generateText({
        model: client.model("fake-model"),
        prompt: "synthetic",
        ...client.settings({}, cacheKey),
      });
    expect(attempts).toEqual([true, false, false]);
    for (const record of fake.records)
      expect(record.body).toMatchObject({ prompt_cache_key: cacheKey });
  });

  it.each(["content_filter", "context_length_exceeded", "insufficient_quota"])(
    "never renegotiates a field mentioned in a %s error",
    async (code) => {
      const upstream = rejecting(() =>
        Response.json(
          {
            error: {
              code,
              param: "",
              message: "Unsupported parameter: prompt_cache_key",
              retryable: false,
            },
          },
          { status: 400 },
        ),
      );
      const client = createUpstream(config, upstream.fetch, quiet);
      await expect(
        generateText({
          model: client.model("fake-model"),
          prompt: "synthetic",
          ...client.settings({}, cacheKey),
        }),
      ).rejects.toThrow();
      expect(upstream.attempts).toHaveLength(1);
    },
  );

  it.each([400, 422])(
    "keeps the affinity header when a %i rejects only the cache key",
    async (status) => {
      const upstream = rejecting(() => refusal(status));
      const { app, lines } = testApp({ fetch: upstream.fetch });
      expect(await (await app.request("/api/chat", postJson(chat))).text()).toContain("ok");
      expect(await (await app.request("/api/chat", postJson(chat))).text()).toContain("ok");
      expect(upstream.attempts.map(({ body }) => carries(body))).toEqual([true, false, false]);
      expect(upstream.attempts.map(({ affinity }) => affinity)).toEqual([
        cacheKey,
        cacheKey,
        cacheKey,
      ]);
      expect(offEvents(lines)).toEqual([
        {
          time: expect.any(String),
          level: expect.any(String),
          event: "upstream.cache_extensions_off",
        },
      ]);
      expect(lines.join("\n")).not.toContain(SECRET);
      expect(lines.join("\n")).not.toContain("synthetic");
    },
  );

  it("never follows a redirect: every call, the retry without a refused field included, asks for the redirect itself", async () => {
    const upstream = rejecting(() => refusal(400));
    const redirects: RequestInit["redirect"][] = [];
    const client = createUpstream(
      config,
      (input, init) => {
        redirects.push(init?.redirect);
        return upstream.fetch(input, init);
      },
      quiet,
    );
    await generateText({
      model: client.model("fake-model", null),
      prompt: "synthetic",
      ...client.settings({ temperature: 0.5 }, cacheKey),
    });
    expect(redirects).toEqual(["manual", "manual"]);
  });

  it("answers a whole-reply call without them, keeping the rest of the body", async () => {
    const upstream = rejecting(() => refusal(400));
    const lines: string[] = [];
    const client = createUpstream(
      config,
      upstream.fetch,
      createLogger((line) => lines.push(line)),
    );
    for (let call = 0; call < 2; call++) {
      const { text } = await generateText({
        model: client.model("fake-model", null),
        prompt: "synthetic",
        ...client.settings({ temperature: 0.5 }, cacheKey),
      });
      expect(text).toBe("ok");
    }
    expect(upstream.attempts.map(({ body }) => carries(body))).toEqual([true, false, false]);
    for (const { body } of upstream.attempts) expect(body).toMatchObject({ temperature: 0.5 });
    expect(offEvents(lines)).toHaveLength(1);
  });

  it("returns a 400 for another reason as it came, after one attempt", async () => {
    const upstream = rejecting(() => refusal(400, "temperature"));
    const lines: string[] = [];
    const client = createUpstream(
      config,
      upstream.fetch,
      createLogger((line) => lines.push(line)),
    );
    const call = () =>
      generateText({
        model: client.model("fake-model", null),
        prompt: "synthetic",
        ...client.settings({}, cacheKey),
      });
    const error = await call().catch((caught: unknown) => caught);
    expect(APICallError.isInstance(error) && error.statusCode).toBe(400);
    // The provider's answer still reaches the AI SDK whole.
    expect(APICallError.isInstance(error) && error.responseBody).toContain("temperature");
    expect(upstream.attempts).toHaveLength(1);
    await call().catch(() => {});
    expect(upstream.attempts.map(({ body }) => carries(body))).toEqual([true, true]);
    expect(offEvents(lines)).toEqual([]);
  });

  it("returns a failed retry as it came and keeps sending them", async () => {
    const upstream = rejecting(
      () => refusal(400),
      () => refusal(422, "messages"),
    );
    const lines: string[] = [];
    const client = createUpstream(
      config,
      upstream.fetch,
      createLogger((line) => lines.push(line)),
    );
    const call = () =>
      generateText({
        model: client.model("fake-model", null),
        prompt: "synthetic",
        ...client.settings({}, cacheKey),
      });
    const error = await call().catch((caught: unknown) => caught);
    expect(APICallError.isInstance(error) && error.statusCode).toBe(422);
    expect(APICallError.isInstance(error) && error.responseBody).toContain("messages");
    await call().catch(() => {});
    expect(upstream.attempts.map(({ body }) => carries(body))).toEqual([true, false, true, false]);
    expect(offEvents(lines)).toEqual([]);
  });

  it("ends the retry when the call is aborted", async () => {
    const controller = new AbortController();
    let retrySignal: AbortSignal | undefined;
    const fetch: UpstreamFetch = async (_input, init) => {
      if (carries(JSON.parse(String(init?.body)))) return refusal(400);
      const signal = init?.signal ?? undefined;
      retrySignal = signal;
      const { promise, reject } = Promise.withResolvers<Response>();
      signal?.addEventListener("abort", () => reject(signal.reason));
      controller.abort();
      return promise;
    };
    const client = createUpstream(config, fetch, quiet);
    await expect(
      generateText({
        model: client.model("fake-model", null),
        prompt: "synthetic",
        abortSignal: controller.signal,
        ...client.settings({}, cacheKey),
      }),
    ).rejects.toThrow();
    expect(retrySignal?.aborted).toBe(true);
  });
});

/**
 * A provider behind the fake upstream: `answer` sees each completion
 * request's body in order and refuses it with a response, or lets the fake
 * answer it with undefined. `bodies` is every completion body it saw.
 */
function refusing(answer: (body: Record<string, unknown>) => Response | undefined) {
  const fake = fakeUpstream({ chunks: ["ok"] });
  const bodies: Record<string, unknown>[] = [];
  const fetch: UpstreamFetch = async (input, init) => {
    if (new URL(String(input)).pathname.endsWith("/models")) return fake.fetch(input, init);
    const body = z.looseObject({}).parse(JSON.parse(String(init?.body)));
    bodies.push(body);
    return answer(body) ?? fake.fetch(input, init);
  };
  return { fetch, bodies };
}
const has = (field: string) => (body: Record<string, unknown>) => Object.hasOwn(body, field);
/** The upstream's log events named `name`. */
const loggedEvents = (lines: string[], name: string) =>
  lines.map((line) => JSON.parse(line)).filter((line) => line.event === name);

describe("simultaneous FastAPI field rejections", () => {
  const cache = { type: "extra_forbidden", loc: ["body", "prompt_cache_key"] };
  const budget = { type: "extra_forbidden", loc: ["body", "thinking_budget"] };
  const reject = (...detail: unknown[]) => Response.json({ detail }, { status: 422 });

  it("removes all explicitly rejected fields once, then remembers only that model", async () => {
    const fake = refusing((body) =>
      body.model === "first" && has("prompt_cache_key")(body)
        ? reject(cache, budget, { type: "extra_forbidden", loc: ["header", "x-session-affinity"] })
        : undefined,
    );
    const affinity: (string | null)[] = [];
    const client = createUpstream(
      config,
      (input, init) => {
        affinity.push(new Headers(init?.headers).get("x-session-affinity"));
        return fake.fetch(input, init);
      },
      quiet,
    );
    const recorder = callRecorder();
    for (const model of ["first", "first", "second"]) {
      await generateText({
        model: client.model(model, null, { recorder, purpose: "cast.update" }),
        prompt: "synthetic",
        maxOutputTokens: 512,
        ...client.settings({}, "key", 128),
      });
    }
    expect(affinity).toEqual(["key", null, null, "key"]);
    for (const field of ["prompt_cache_key", "thinking_budget"])
      expect(fake.bodies.map(has(field))).toEqual([true, false, false, true]);
    for (const body of fake.bodies) expect(body.max_tokens).toBe(512);
    expect(recorder.snapshot().calls.map((call) => call.httpAttempts)).toEqual([2, 1, 1]);
  });

  it("does not learn a batch that led to a failed request", async () => {
    const fake = refusing((body) =>
      has("prompt_cache_key")(body) ? reject(cache, budget) : new Response(null, { status: 400 }),
    );
    const client = createUpstream(config, fake.fetch, quiet);
    for (let i = 0; i < 2; i++)
      await expect(
        generateText({
          model: client.model("first"),
          prompt: "synthetic",
          ...client.settings({}, "key", 128),
        }),
      ).rejects.toThrow();
    for (const field of ["prompt_cache_key", "thinking_budget"])
      expect(fake.bodies.map(has(field))).toEqual([true, false, true, false]);
  });

  it.each([
    { type: "extra_forbidden", loc: ["body", "messages", 0, "thinking_budget"] },
    { type: "extra_forbidden", loc: ["header", "thinking_budget"] },
    { type: "extra_forbidden", loc: ["body", "response_format"] },
    { type: "extra_forbidden", loc: [], msg: "thinking_budget is not supported" },
    { type: "extra_forbidden", loc: ["body", "max_tokens"], msg: "Use max_completion_tokens" },
    { type: "less_than_equal", loc: ["body", "max_tokens"], ctx: { le: 256 } },
  ])("keeps the first-field fallback on a mixed or ambiguous error (%#)", async (issue) => {
    const fake = refusing((body) =>
      has("prompt_cache_key")(body) ? reject(cache, budget, issue) : undefined,
    );
    const client = createUpstream(config, fake.fetch, quiet);
    await generateText({
      model: client.model("first"),
      prompt: "synthetic",
      maxOutputTokens: 512,
      ...client.settings({}, "key", 128),
    });
    expect(fake.bodies.map(has("prompt_cache_key"))).toEqual([true, false]);
    expect(fake.bodies[1]).toMatchObject({ thinking_budget: 128, max_tokens: 512 });
  });
});

describe("an upstream that refuses the output cap", () => {
  /** OpenAI's answer to a cap above the model's, with a canary that must never reach a log. */
  const tooLarge = () =>
    Response.json(
      {
        error: {
          message: `max_tokens is too large: 100000. This model supports at most 32768 completion tokens, whereas you provided 100000. ${SECRET}`,
          type: "invalid_request_error",
          param: "max_tokens",
          code: "invalid_value",
        },
      },
      { status: 400 },
    );
  /** A FastAPI validation error naming the newer field, beside the cap the AI SDK sent. */
  const unprocessable = () =>
    Response.json(
      {
        detail: [
          {
            type: "less_than_equal",
            loc: ["body", "max_completion_tokens"],
            msg: `Input should be less than or equal to 32768 ${SECRET}`,
            input: 100_000,
          },
        ],
      },
      { status: 422 },
    );

  it.each([false, true])(
    "learns the new field and a lower cap independently (prior rename %s)",
    async (prior) => {
      const upstream = refusing((body) => {
        if (has("max_tokens")(body))
          return Response.json(
            {
              error: {
                param: "max_tokens",
                message: "max_tokens is not supported. Use max_completion_tokens.",
              },
            },
            { status: 400 },
          );
        return body.max_completion_tokens === 100_000 ? unprocessable() : undefined;
      });
      const client = createUpstream(config, upstream.fetch, quiet);
      const run = (maxOutputTokens: number) =>
        generateText({ model: client.model("fake-model"), prompt: "synthetic", maxOutputTokens });
      if (prior) await run(500);
      await run(100_000);
      await run(100_000);
      await run(123);
      expect(upstream.bodies.map((body) => [body.max_tokens, body.max_completion_tokens])).toEqual([
        ...(prior
          ? [
              [500, undefined],
              [undefined, 500],
            ]
          : [[100_000, undefined]]),
        [undefined, 100_000],
        [undefined, 32_768],
        [undefined, 32_768],
        [undefined, 123],
      ]);
    },
  );

  it.each([
    ["a 400", tooLarge],
    ["a 422", unprocessable],
  ])(
    "clamps a cap refused with %s to the reported output limit and remembers it",
    async (_label, refusal) => {
      const upstream = refusing((body) => (body.max_tokens === 100_000 ? refusal() : undefined));
      const lines: string[] = [];
      const client = createUpstream(
        config,
        upstream.fetch,
        createLogger((line) => lines.push(line)),
      );
      for (let call = 0; call < 2; call++) {
        const { text } = await generateText({
          model: client.model("fake-model", null),
          prompt: "synthetic",
          maxOutputTokens: CREATOR_LIMITS.maxOutputTokens,
          ...client.settings({ temperature: 0.5 }, undefined),
        });
        expect(text).toBe("ok");
      }
      expect(upstream.bodies.map((body) => body.max_tokens)).toEqual([100_000, 32_768, 32_768]);
      for (const body of upstream.bodies) expect(body).toMatchObject({ temperature: 0.5 });
      expect(lines).toEqual([]);
    },
  );

  it("returns a 400 that names another field as it came, after one attempt", async () => {
    const upstream = refusing(() =>
      Response.json(
        { error: { message: `temperature is out of range ${SECRET}` } },
        { status: 400 },
      ),
    );
    const client = createUpstream(config, upstream.fetch, quiet);
    const error = await generateText({
      model: client.model("fake-model", null),
      prompt: "synthetic",
      maxOutputTokens: CREATOR_LIMITS.maxOutputTokens,
      maxRetries: 0,
    }).catch((caught: unknown) => caught);
    expect(APICallError.isInstance(error) && error.statusCode).toBe(400);
    expect(APICallError.isInstance(error) && error.responseBody).toContain("temperature");
    expect(upstream.bodies).toHaveLength(1);
  });

  it("returns a refusal naming the cap as it came when the call sent none", async () => {
    const upstream = refusing(() => tooLarge());
    const client = createUpstream(config, upstream.fetch, quiet);
    const error = await generateText({
      model: client.model("fake-model", null),
      prompt: "synthetic",
      maxRetries: 0,
    }).catch((caught: unknown) => caught);
    expect(APICallError.isInstance(error) && error.statusCode).toBe(400);
    expect(upstream.bodies).toHaveLength(1);
  });
});

describe("an upstream that refuses the stream usage request", () => {
  const cacheKey = crypto.randomUUID();
  const chat = {
    model: "fake-model",
    clock: CLOCK,
    pickSeed: PICK_SEED,
    messages: [{ role: "user", content: "synthetic" }],
    cacheKey,
  };
  /** OpenAI's answer to an argument it does not know. */
  const unrecognized = () =>
    Response.json(
      {
        error: {
          message: `Unrecognized request argument supplied: stream_options ${SECRET}`,
          type: "invalid_request_error",
          param: null,
          code: null,
        },
      },
      { status: 400 },
    );
  /** A FastAPI validation error naming only the nested field. */
  const forbidden = () =>
    Response.json(
      { detail: [{ type: "extra_forbidden", loc: ["body", "include_usage"], msg: SECRET }] },
      { status: 422 },
    );
  const streamUsageOff = (lines: string[]) => loggedEvents(lines, "upstream.stream_usage_off");
  /** The chat stream's call accounting, as the token meter reads it. */
  const accounting = async (response: Response) =>
    callAccountingSchema.parse(
      (await response.text())
        .split("\n")
        .filter((line) => line.startsWith("data: {"))
        .map((line) => JSON.parse(line.slice(6)))
        .find((part) => part.type === "data-usage")?.data,
    );

  it.each([
    ["a 400 naming stream_options", unrecognized],
    ["a 422 naming include_usage", forbidden],
  ])(
    "streams a reply refused with %s without it, then leaves it off with unreported usage",
    async (_label, refusal) => {
      const upstream = refusing((body) => (has("stream_options")(body) ? refusal() : undefined));
      const { app, lines } = testApp({ fetch: upstream.fetch });
      for (let call = 0; call < 2; call++) {
        const meter = await accounting(await app.request("/api/chat", postJson(chat)));
        expect(meter.calls.map(({ status, usage }) => ({ status, usage }))).toEqual([
          { status: "completed", usage: {} },
        ]);
      }
      expect(upstream.bodies.map(has("stream_options"))).toEqual([true, false, false]);
      // The rest of the body goes as it was, the cache key included.
      for (const body of upstream.bodies)
        expect(body).toMatchObject({ prompt_cache_key: cacheKey });
      expect(streamUsageOff(lines)).toEqual([
        { time: expect.any(String), level: expect.any(String), event: "upstream.stream_usage_off" },
      ]);
      expect(lines.join("\n")).not.toContain(SECRET);
      expect(lines.join("\n")).not.toContain("synthetic");
    },
  );

  it("returns a failed retry as it came and keeps asking for usage", async () => {
    const upstream = refusing((body) =>
      has("stream_options")(body)
        ? unrecognized()
        : Response.json({ error: { message: "messages is invalid" } }, { status: 422 }),
    );
    const lines: string[] = [];
    const client = createUpstream(
      config,
      upstream.fetch,
      createLogger((line) => lines.push(line)),
    );
    const call = () =>
      generateText({ model: client.model("fake-model", null), prompt: "synthetic", maxRetries: 0 });
    // A whole-reply call asks for no usage stream: only streamed calls carry the field.
    await call().catch(() => {});
    expect(upstream.bodies.map(has("stream_options"))).toEqual([false]);
    const stream = () =>
      streamText({
        model: client.model("fake-model", null),
        prompt: "synthetic",
        maxRetries: 0,
        onError: () => {},
      }).consumeStream();
    await stream();
    await stream();
    expect(upstream.bodies.map(has("stream_options"))).toEqual([false, true, false, true, false]);
    expect(streamUsageOff(lines)).toEqual([]);
  });

  it("negotiates usage and translates the refused cap without dropping it", async () => {
    const upstream = refusing((body) =>
      has("stream_options")(body)
        ? unrecognized()
        : has("max_tokens")(body)
          ? Response.json(
              { error: { message: "max_tokens is not supported. Use max_completion_tokens." } },
              { status: 400 },
            )
          : undefined,
    );
    const lines: string[] = [];
    const client = createUpstream(
      config,
      upstream.fetch,
      createLogger((line) => lines.push(line)),
    );
    for (let call = 0; call < 2; call++) {
      const result = streamText({
        model: client.model("fake-model", null),
        prompt: "synthetic",
        maxOutputTokens: CREATOR_LIMITS.maxOutputTokens,
      });
      expect(await result.text).toBe("ok");
    }
    expect(
      upstream.bodies.map((body) => [has("stream_options")(body), has("max_tokens")(body)]),
    ).toEqual([
      [true, true],
      [false, true],
      [false, false],
      [false, false],
    ]);
    expect(upstream.bodies.slice(2).map((body) => body.max_completion_tokens)).toEqual([
      100_000, 100_000,
    ]);
    expect(streamUsageOff(lines)).toHaveLength(1);
  });
});

describe("an upstream that needs no key", () => {
  it("gets no Authorization header", async () => {
    const fake = fakeUpstream({ chunks: ["ok"] });
    const client = createUpstream({ ...config, upstreamApiKey: undefined }, fake.fetch, quiet);
    await generateText({ model: client.model("fake-model", null), prompt: "synthetic" });
    expect(fake.records[0]?.authorization).toBeNull();
  });
});

describe("helper prompt room", () => {
  const target = {
    model: "m",
    window: 100_000,
    maxOutput: CREATOR_LIMITS.maxOutputTokens,
    ratio: 1.2,
    settings: {},
    cacheKey: "fixed",
  };
  it("counts all actual conversation messages plus priming, including repairs", () => {
    const texts = ["instructions", "input", "unusable JSON", "repair"];
    const messages = texts.map((content, index) => ({
      role:
        index === 0 ? ("system" as const) : index % 2 ? ("user" as const) : ("assistant" as const),
      content,
    }));
    const input = PRIMING + messages.reduce((n, message) => n + countMessage(message), 0);
    expect(helperInputTokens(texts)).toBe(input);
    expect(
      roomFor(
        { ...target, window: Math.ceil(input * target.ratio) + MEMORY_LIMITS.replyReserve - 1 },
        texts,
      ),
    ).toBeNull();
    expect(
      roomFor(
        { ...target, window: Math.ceil(input * target.ratio) + MEMORY_LIMITS.replyReserve },
        texts,
      ),
    ).toBe(MEMORY_LIMITS.replyReserve);
    expect(roomFor(target, texts)).toBe(Math.floor(target.window - input * target.ratio));
    expect(roomFor({ ...target, window: 200_000 }, texts)).toBe(CREATOR_LIMITS.maxOutputTokens);
    expect(roomFor({ ...target, maxOutput: 16_384 }, texts)).toBe(16_384);
  });
});

describe("helper calibration", () => {
  for (const counters of ["absent", "empty", "stale", "truncated"] as const) {
    it.each([4_096, 0, undefined])(
      `uses current input usage %s with ${counters} recorder counters`,
      async (reported) => {
        const fake = fakeUpstream({
          chunks: ['{"value":"done"}'],
          withoutUsage: reported === undefined,
        });
        const upstream = createUpstream(
          config,
          async (input, init) => {
            const response = await fake.fetch(input, init);
            if (reported === undefined) return response;
            // The shared fixture hardcodes usage for non-streamed completions.
            const body = (await response.json()) as Record<string, unknown>;
            return Response.json({
              ...body,
              usage: { prompt_tokens: reported, completion_tokens: 5 },
            });
          },
          quiet,
        );
        const calibration = new Map([["fake-model", 1.3]]);
        const call = {
          model: "fake-model",
          window: 200_000,
          maxOutput: CREATOR_LIMITS.maxOutputTokens,
          ratio: 1.3,
          settings: {},
          cacheKey: "fixed",
          calibration,
        };
        const recorder = callRecorder();
        // Accounting can have no current slot, or expose an older model's last slot.
        const recorded = {
          ...recorder,
          snapshot: () => ({
            truncated: counters === "truncated",
            calls:
              counters === "stale" || counters === "truncated"
                ? [
                    {
                      id: crypto.randomUUID(),
                      model: "older-model",
                      purpose: "memory.opening" as const,
                      status: "completed" as const,
                      usage: { inputTokens: 1 },
                    },
                  ]
                : [],
          }),
        };
        const instructions = "Return the JSON object requested.";
        const message = "synthetic ".repeat(2_000);
        const estimate = helperInputTokens([instructions, message]);
        expect(estimate).toBeGreaterThanOrEqual(1_024);
        const result = await objectCaller({ log: quiet, upstream })(call, {
          event: "cast.update",
          instructions,
          message,
          room: CREATOR_LIMITS.maxOutputTokens,
          schema: z.object({ value: z.string() }),
          clamp: (value) => value,
          failure: "cast_failed",
          signal: new AbortController().signal,
          ...(counters === "absent" ? {} : { recorder: recorded }),
        });
        expect(result).toMatchObject({ ok: true, value: { value: "done" } });
        expect(calibration.get(call.model)).toBe(
          reported === undefined ? 1.3 : calibrationRatio(reported, estimate),
        );
        expect(fake.records).toHaveLength(1);
      },
    );
  }
});

const apiError = (
  statusCode: number,
  responseHeaders: Record<string, string> = {},
  responseBody = SECRET,
) =>
  new APICallError({
    message: `bad ${SECRET}`,
    url: "http://upstream.test/v1/chat/completions",
    requestBodyValues: { prompt: SECRET },
    statusCode,
    responseHeaders,
    responseBody,
  });

/** The answers an OpenAI-compatible proxy (CLIProxyAPI) gives when it holds no usable credential. */
const NO_AUTH = {
  terminal: JSON.stringify({
    error: {
      message: `auth_unavailable: no auth available (providers=${SECRET}, model=m)`,
      type: "authentication_error",
      code: "upstream_authentication_required",
      retryable: false,
    },
  }),
  blocked: JSON.stringify({
    error: {
      message: `auth_unavailable: no auth available (providers=${SECRET}, model=m)`,
      type: "server_error",
      code: "internal_server_error",
    },
  }),
  notFound: JSON.stringify({
    error: {
      message: `auth_not_found: no auth available (providers=${SECRET}, model=m)`,
      type: "server_error",
      code: "internal_server_error",
    },
  }),
};

describe("a failed call", () => {
  it("is busy for 429 and 503 after the retries, with the provider's wait in seconds", () => {
    const retried = new RetryError({
      message: SECRET,
      reason: "maxRetriesExceeded",
      errors: [apiError(500), apiError(429, { "retry-after": "7" })],
    });
    expect(callFailure(retried)).toEqual({
      errorClass: "AI_APICallError",
      status: 429,
      upstream: "upstream_busy",
      retryAfterS: 7,
    });
    expect(callFailure(apiError(503, { "retry-after-ms": "1500" }))).toMatchObject({
      upstream: "upstream_busy",
      retryAfterS: 2,
    });
    const date = new Date(Date.now() + 30_000).toUTCString();
    expect(callFailure(apiError(503, { "retry-after": date })).retryAfterS).toBeGreaterThan(25);
    expect(callFailure(apiError(429, { "retry-after": "soon" }))).toEqual({
      errorClass: "AI_APICallError",
      status: 429,
      upstream: "upstream_busy",
    });
  });

  it("stays busy for a plain 503 and for a cooldown's 429", () => {
    const cooldown = JSON.stringify({
      error: {
        message: `model_cooldown: ${SECRET}`,
        type: "rate_limit_error",
        code: "model_cooldown",
      },
    });
    expect(callFailure(apiError(503, {}, "{}"))).toEqual({
      errorClass: "AI_APICallError",
      status: 503,
      upstream: "upstream_busy",
    });
    expect(callFailure(apiError(503, {}, "Service Unavailable")).upstream).toBe("upstream_busy");
    expect(callFailure(apiError(429, { "retry-after": "5" }, cooldown))).toEqual({
      errorClass: "AI_APICallError",
      status: 429,
      upstream: "upstream_busy",
      retryAfterS: 5,
    });
  });

  it.each([
    ["a refused sign-in (401)", 401, SECRET],
    ["no credential left (503, terminal)", 503, NO_AUTH.terminal],
    ["a blocked credential (503)", 503, NO_AUTH.blocked],
    ["no credential found (503)", 503, NO_AUTH.notFound],
  ])("is signed out for %s, with no wait and nothing of the body", (_, status, body) => {
    const failure = callFailure(
      new RetryError({
        message: SECRET,
        reason: "maxRetriesExceeded",
        errors: [apiError(status, { "retry-after": "30" }, body)],
      }),
    );
    expect(failure).toEqual({
      errorClass: "AI_APICallError",
      status,
      upstream: "upstream_signed_out",
    });
    expect(JSON.stringify(failure)).not.toContain(SECRET);
    expect(JSON.stringify(failure)).not.toContain("auth_");
  });

  it("is neither busy nor signed out for other statuses or errors, and names nothing of their message", () => {
    expect(callFailure(apiError(500, { "retry-after": "3" }))).toEqual({
      errorClass: "AI_APICallError",
      status: 500,
    });
    expect(callFailure(new TypeError(SECRET))).toEqual({ errorClass: "TypeError" });
    expect(JSON.stringify(callFailure(apiError(429)))).not.toContain(SECRET);
  });
});

describe("an instance's cache key", () => {
  it("is stable per scope within an instance and differs across scopes and instances", () => {
    const one = {};
    const two = {};
    const key = instanceCacheKey(one, "character-a");
    expect(instanceCacheKey(one, "character-a")).toBe(key);
    expect(instanceCacheKey(one, "character-b")).not.toBe(key);
    expect(instanceCacheKey(two, "character-a")).not.toBe(key);
    expect(key).not.toContain("character-a");
  });
});

describe("AI SDK warnings", () => {
  it("are logged as operational events: model, type and feature or setting, never details", () => {
    const { lines } = testApp();
    const logger = globalThis.AI_SDK_LOG_WARNINGS;
    if (typeof logger !== "function") throw new Error("no warning logger");
    logger({
      model: "fake-model",
      provider: "upstream.chat",
      warnings: [
        { type: "unsupported", feature: "topK", details: SECRET },
        { type: "deprecated", setting: "providerOptions key", message: SECRET },
        { type: "other", message: SECRET },
      ],
    });
    const logged = lines
      .map((line) => JSON.parse(line))
      .filter((line) => line.event === "ai.warning");
    expect(logged.map(({ level, model, errorClass }) => [level, model, errorClass])).toEqual([
      ["warn", "fake-model", "unsupported:topK"],
      ["warn", "fake-model", "deprecated:providerOptions key"],
      ["warn", "fake-model", "other"],
    ]);
    expect(lines.join("\n")).not.toContain(SECRET);
  });

  it("accepts every unified finish reason the AI SDK declares", () => {
    type GenerateResult = Awaited<
      ReturnType<Parameters<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>[0]["doGenerate"]>
    >;
    type StreamPart =
      Awaited<
        ReturnType<Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0]["doStream"]>
      >["stream"] extends ReadableStream<infer Part>
        ? Extract<Part, { type: "finish" }>
        : never;
    type SchemaReason = NonNullable<CallRecord["finishReason"]>;
    expectTypeOf<GenerateResult["finishReason"]["unified"]>().toExtend<SchemaReason>();
    expectTypeOf<StreamPart["finishReason"]["unified"]>().toExtend<SchemaReason>();
    expectTypeOf<FinishReason>().toExtend<SchemaReason>();
  });
});
