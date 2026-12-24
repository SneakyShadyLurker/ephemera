import {
  CAST_ANCHOR_FIELDS,
  CAST_STATE_FIELDS,
  defaultSamplerPreset,
  previewResponseSchema,
  REPLY_HELD_HEADER,
} from "@ephemera/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { plainPromptPreset } from "../../../packages/core/test-fixtures/preset.ts";
import { catalogEntry, type FakeUpstreamOptions, fakeUpstream } from "./fake-upstream.ts";
import {
  ANSWERED_LIFETIME_MS,
  CLOCK,
  config,
  ownerHeaders,
  PICK_SEED,
  postJson,
  promptPart,
  streamParts,
  TEST_USER,
  testApp,
} from "./helpers.ts";
import { muteConsole, until } from "./vitest-helpers.ts";

const CANARY = "canary-7f3a9c";
const UPSTREAM_TEXT = "upstream-error-text-91c2";
const request = {
  model: "fake-model",
  clock: CLOCK,
  pickSeed: PICK_SEED,
  messages: [{ role: "user", content: `Say ${CANARY}` }],
};

async function readAll(response: Response): Promise<string> {
  return await response.text();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/chat", () => {
  it("streams the reply as a UI message stream with usage requested upstream", async () => {
    const upstream = fakeUpstream({ reasoning: ["thinking"], chunks: ["Hel", "lo"] });
    const { app } = testApp({ fetch: upstream.fetch });
    const response = await app.request("/api/chat", postJson(request));
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    const body = await readAll(response);
    expect(body).toContain('"delta":"Hel"');
    expect(body).toContain('"delta":"lo"');
    expect(upstream.records[0]?.url).toBe("/v1/chat/completions");
    expect(upstream.records[0]?.body).toMatchObject({
      model: "fake-model",
      stream: true,
      stream_options: { include_usage: true },
    });
    const sent = upstream.records[0]?.body as { messages: unknown[] } | undefined;
    expect(sent?.messages.at(-1)).toEqual({ role: "user", content: `Say ${CANARY}` });
  });

  it("aborts the upstream call when a client that named no stream disconnects", async () => {
    const upstream = fakeUpstream({ chunks: Array.from({ length: 50 }, () => "x"), delayMs: 20 });
    const { app } = testApp({ fetch: upstream.fetch });
    const client = new AbortController();
    const response = await app.request("/api/chat", postJson(request, { signal: client.signal }));
    const reader = response.body?.getReader();
    await reader?.read();
    // The prompt frame may arrive before fetch starts. Exercise cancellation
    // of an actual in-flight call, not the pre-dispatch abort guard.
    await until(() => upstream.records.length === 1);
    client.abort();
    await until(() => upstream.records[0]?.aborted === true);
    expect(upstream.records[0]?.completed).toBe(false);
  });

  it("aborts the upstream call at the request lifetime bound", async () => {
    const upstream = fakeUpstream({ chunks: ["partial"], hang: true });
    const { app } = testApp({ fetch: upstream.fetch }, { requestTimeoutMs: ANSWERED_LIFETIME_MS });
    const response = await app.request("/api/chat", postJson(request));
    const body = await readAll(response);
    expect(upstream.records[0]?.aborted).toBe(true);
    expect(body).toContain('"type":"abort"');
  });

  it("lifts the runtime idle timeout for the stream", async () => {
    const onStreamingRequest = vi.fn();
    const { app } = testApp({ fetch: fakeUpstream({ chunks: ["a"] }).fetch, onStreamingRequest });
    await readAll(await app.request("/api/chat", postJson(request)));
    expect(onStreamingRequest).toHaveBeenCalledOnce();
  });

  it("keeps upstream error text out of the response, the log and the console", async () => {
    const consoleSpies = muteConsole();
    const warningSpy = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const upstream = fakeUpstream({
      failWith: {
        status: 400,
        body: JSON.stringify({ error: { message: `bad prompt ${UPSTREAM_TEXT}` } }),
      },
    });
    const { app, lines } = testApp({ fetch: upstream.fetch });
    const body = await readAll(await app.request("/api/chat", postJson(request)));

    expect(body).toContain("generation_failed");
    // The prompt part carries the owner's own message; upstream error text never appears.
    expect(body).not.toContain(UPSTREAM_TEXT);
    expect(lines.some((line) => line.includes('"event":"generation.error"'))).toBe(true);
    expect(lines.join("\n")).not.toContain(CANARY);
    expect(lines.join("\n")).not.toContain(UPSTREAM_TEXT);
    for (const spy of [...consoleSpies, warningSpy]) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(CANARY);
      expect(JSON.stringify(spy.mock.calls)).not.toContain(UPSTREAM_TEXT);
    }
  });

  it.each([
    ["http://localhost:9000/v1", 6],
    ["https://openrouter.ai/api/v1", 1],
  ] as const)(
    "bounds content-filter retries on %s and settles every attempt once",
    async (upstreamBaseUrl, count) => {
      const upstream = fakeUpstream({ finishReason: "content_filter", chunks: ["partial"] });
      const { app } = testApp({ fetch: upstream.fetch }, { upstreamBaseUrl });
      const parts = streamParts(await readAll(await app.request("/api/chat", postJson(request))));
      expect(upstream.records).toHaveLength(count);
      expect(parts.filter((part) => part.type === "data-prompt")).toHaveLength(1);
      expect(parts.filter((part) => part.type === "data-reset").map((part) => part.data)).toEqual(
        Array.from({ length: count - 1 }, (_, n) => ({ attempt: n + 2 })),
      );
      expect(parts.filter((part) => part.type === "finish")).toMatchObject([
        { finishReason: "content-filter" },
      ]);
      expect(parts.filter((part) => part.type === "error")).toHaveLength(0);
      expect(parts.filter((part) => part.type === "data-usage")).toMatchObject([
        {
          data: {
            calls: Array.from({ length: count }, () => ({ finishReason: "content-filter" })),
          },
        },
      ]);
    },
  );
  it("replays an explicit local refusal with the same prompt and no abandoned terminal event", async () => {
    const upstream = fakeUpstream({
      turns: [
        {
          failWith: {
            status: 400,
            body: JSON.stringify({
              error: { code: "content_policy_violation", message: UPSTREAM_TEXT },
            }),
          },
        },
        { chunks: ["partial"], finishReason: "content_filter" },
        { chunks: ["accepted"] },
      ],
    });
    const { app } = testApp(
      { fetch: upstream.fetch },
      { upstreamBaseUrl: "http://localhost:9000/v1" },
    );
    const body = await readAll(await app.request("/api/chat", postJson(request)));
    const parts = streamParts(body);
    expect(upstream.records).toHaveLength(3);
    expect(upstream.records[2]?.body).toEqual(upstream.records[0]?.body);
    expect(parts.filter((part) => part.type === "data-reset")).toHaveLength(2);
    expect(parts.filter((part) => part.type === "finish")).toMatchObject([
      { finishReason: "stop" },
    ]);
    expect(parts.filter((part) => part.type === "error")).toHaveLength(0);
    expect(body).toContain("accepted");
    expect(body).not.toContain(UPSTREAM_TEXT);
  });
  it("cancels a hanging local stream on an ordinary error without replaying it", async () => {
    const upstream = fakeUpstream({ chunks: ["partial"], streamError: UPSTREAM_TEXT });
    const { app } = testApp(
      { fetch: upstream.fetch },
      { upstreamBaseUrl: "http://localhost:9000/v1" },
    );
    const body = await readAll(await app.request("/api/chat", postJson(request)));
    expect(upstream.records).toHaveLength(1);
    expect(upstream.records[0]?.aborted).toBe(true);
    expect(body).toContain('"delta":"partial"');
    expect(body).toContain('"errorText":"generation_failed"');
    expect(streamParts(body).find((part) => part.type === "data-usage")).toMatchObject({
      data: { calls: [{ status: "failed", finishReason: "error" }] },
    });
    expect(body).not.toContain(UPSTREAM_TEXT);
  });
  it("reports the remaining wait after a busy provider's long Retry-After", async () => {
    const upstream = fakeUpstream({
      failWith: { status: 429, body: "{}", headers: { "Retry-After": "120" } },
    });
    const { app } = testApp({ fetch: upstream.fetch });
    const body = await readAll(await app.request("/api/chat", postJson(request)));
    expect(upstream.records).toHaveLength(1);
    expect(streamParts(body)).toContainEqual({
      type: "data-wait",
      data: { retryAfterS: 120 },
      transient: true,
    });
    expect(body).toContain('"errorText":"upstream_busy"');
  });
  it("does not retry a call the provider refused", async () => {
    const upstream = fakeUpstream({ failWith: { status: 400, body: "{}" } });
    const { app } = testApp({ fetch: upstream.fetch });
    expect(await readAll(await app.request("/api/chat", postJson(request)))).toContain(
      "generation_failed",
    );
    expect(upstream.records).toHaveLength(1);
  });

  it("retries a busy provider after its Retry-After and streams the reply", async () => {
    const busy = { status: 429, body: "{}", headers: { "Retry-After": "0" } };
    const upstream = fakeUpstream({ turns: [{ failWith: busy }, { chunks: ["Hel", "lo"] }] });
    const { app } = testApp({ fetch: upstream.fetch });
    const body = await readAll(await app.request("/api/chat", postJson(request)));
    expect(body).toContain('"delta":"lo"');
    expect(body).not.toContain('"type":"error"');
    expect(upstream.records).toHaveLength(2);
  });

  it.each([429, 503])(
    "says upstream_busy when the provider answers %i through every retry, logging status only",
    async (status) => {
      const upstream = fakeUpstream({
        failWith: {
          status,
          body: JSON.stringify({ error: { message: UPSTREAM_TEXT } }),
          headers: { "Retry-After": "0" },
        },
      });
      const { app, lines } = testApp({ fetch: upstream.fetch });
      const body = await readAll(await app.request("/api/chat", postJson(request)));
      expect(body).toContain('"errorText":"upstream_busy"');
      expect(body).not.toContain("generation_failed");
      expect(body).not.toContain(UPSTREAM_TEXT);
      // The first call and two retries.
      expect(upstream.records).toHaveLength(3);
      const error = lines
        .map((line) => JSON.parse(line))
        .find((line) => line.event === "generation.error");
      expect(error).toMatchObject({ level: "error", status, errorClass: "AI_APICallError" });
      expect(lines.join("\n")).not.toContain(UPSTREAM_TEXT);
    },
  );

  it("says upstream_signed_out when the provider holds no usable sign-in, logging status only", async () => {
    const upstream = fakeUpstream({
      failWith: {
        status: 503,
        body: JSON.stringify({
          error: {
            message: `auth_unavailable: no auth available (${UPSTREAM_TEXT})`,
            type: "authentication_error",
            code: "upstream_authentication_required",
            retryable: false,
          },
        }),
        headers: { "Retry-After": "0" },
      },
    });
    const { app, lines } = testApp({ fetch: upstream.fetch });
    const body = await readAll(await app.request("/api/chat", postJson(request)));
    expect(body).toContain('"errorText":"upstream_signed_out"');
    expect(upstream.records).toHaveLength(1);
    expect(body).not.toContain("upstream_busy");
    expect(body).not.toContain(UPSTREAM_TEXT);
    const error = lines
      .map((line) => JSON.parse(line))
      .find((line) => line.event === "generation.error");
    expect(error).toMatchObject({ level: "error", status: 503, errorClass: "AI_APICallError" });
    expect(lines.join("\n")).not.toContain(UPSTREAM_TEXT);
    expect(lines.join("\n")).not.toContain("auth_unavailable");
  });

  it("ends a retry's wait at the request lifetime bound", async () => {
    const upstream = fakeUpstream({
      failWith: { status: 429, body: "{}", headers: { "Retry-After": "30" } },
    });
    const { app } = testApp({ fetch: upstream.fetch }, { requestTimeoutMs: ANSWERED_LIFETIME_MS });
    const started = Date.now();
    const body = await readAll(await app.request("/api/chat", postJson(request)));
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(body).toContain('"type":"abort"');
    expect(upstream.records).toHaveLength(1);
  });

  it("rejects an invalid request without echoing it", async () => {
    const { app, lines } = testApp({ fetch: fakeUpstream().fetch });
    const response = await app.request(
      "/api/chat",
      postJson({
        model: "m",
        clock: CLOCK,
        pickSeed: PICK_SEED,
        messages: [{ role: "system", content: CANARY }],
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(CANARY);
    expect(lines.join("\n")).not.toContain(CANARY);
  });

  it("logs operational fields only", async () => {
    const { app, lines } = testApp({ fetch: fakeUpstream({ chunks: [CANARY] }).fetch });
    await readAll(await app.request("/api/chat", postJson(request)));
    await until(() => lines.some((line) => line.includes("generation.end")));
    for (const line of lines) {
      expect(line).not.toContain(CANARY);
      expect(Object.keys(JSON.parse(line))).toSatisfy((keys: string[]) =>
        keys.every((key) =>
          [
            "time",
            "level",
            "event",
            "route",
            "method",
            "status",
            "durationMs",
            "model",
            "errorClass",
            "finishReason",
          ].includes(key),
        ),
      );
    }
    expect(lines.join("\n")).not.toContain(config.upstreamApiKey);
    expect(lines.some((line) => line.includes('"route":"/api/chat"'))).toBe(true);
  });

  it("logs the pattern of the route that answered, never an unmatched path", async () => {
    const { app, lines } = testApp();
    await app.request("/api/characters/nobody", { headers: ownerHeaders() });
    await app.request(`/api/${CANARY}`, { headers: ownerHeaders() });
    const routes = lines.map((line) => JSON.parse(line)).filter(({ event }) => event === "request");
    expect(routes.map(({ route }) => route)).toEqual(["/api/characters/:id", "/api/*"]);
  });

  it("does not accept a request for an invalid username even with a valid body", async () => {
    const { app } = testApp({ fetch: fakeUpstream().fetch });
    const response = await app.request(
      "/api/chat",
      postJson(request, { headers: ownerHeaders({ "Remote-User": "Intruder" }) }),
    );
    expect(response.status).toBe(403);
  });
});

describe("a reply held for its tab", () => {
  const WORDS = Array.from({ length: 40 }, (_, index) => `w${index} `);
  const resume = (streamId: string, offset: number, init?: RequestInit) =>
    postJson({ streamId, offset }, init);

  /** Sends the request under a stream id, a new one by default, and reads until `mark` arrived, then disconnects. */
  async function leftAfter(
    app: ReturnType<typeof testApp>["app"],
    mark: string,
    body: Record<string, unknown> = request,
    streamId: string = crypto.randomUUID(),
  ) {
    const client = new AbortController();
    const response = await app.request(
      "/api/chat",
      postJson({ ...body, streamId }, { signal: client.signal }),
    );
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let received = "";
    while (!received.includes(mark)) {
      const chunk = await reader?.read();
      if (chunk === undefined || chunk.done) throw new Error("the stream ended early");
      received += decoder.decode(chunk.value, { stream: true });
    }
    client.abort();
    return { streamId, received, held: response.headers.get(REPLY_HELD_HEADER) };
  }

  it("keeps writing after its tab disconnects and gives the rest from the tab's offset", async () => {
    const upstream = fakeUpstream({ chunks: WORDS, delayMs: 5 });
    const { app, lines } = testApp({ fetch: upstream.fetch });
    const { streamId, received, held } = await leftAfter(app, '"delta":"w3 "');
    expect(held).toBe("1");
    await until(() => upstream.records[0]?.completed === true);
    expect(upstream.records[0]?.aborted).toBe(false);

    const resumed = await app.request("/api/chat/resume", resume(streamId, received.length));
    expect(resumed.status).toBe(200);
    expect(resumed.headers.get(REPLY_HELD_HEADER)).toBe("1");
    expect(resumed.headers.get("Content-Type")).toContain("text/event-stream");
    expect(resumed.headers.get("Cache-Control")).toBe("no-store, no-transform");
    const whole = received + (await readAll(resumed));
    expect(whole.endsWith("data: [DONE]\n\n")).toBe(true);
    const written = streamParts(whole)
      .filter((part) => part.type === "text-delta")
      .map((part) => part.delta)
      .join("");
    expect(written).toBe(WORDS.join(""));

    // The tab has all of it: nothing more to read, and its release forgets the reply.
    const complete = await app.request("/api/chat/resume", resume(streamId, whole.length));
    expect(complete.status).toBe(204);
    const released = await app.request("/api/chat/release", postJson({ streamId }));
    expect(released.status).toBe(204);
    const gone = await app.request("/api/chat/resume", resume(streamId, 0));
    expect(gone.status).toBe(404);
    expect(lines.join("\n")).not.toContain(streamId);
    expect(lines.join("\n")).not.toContain(CANARY);
  });

  it("stops the model call when the tab releases the reply", async () => {
    const upstream = fakeUpstream({ chunks: ["partial"], hang: true });
    const { app } = testApp({ fetch: upstream.fetch });
    const { streamId } = await leftAfter(app, '"delta":"partial"');
    expect(upstream.records[0]?.aborted).toBe(false);
    await app.request("/api/chat/release", postJson({ streamId }));
    await until(() => upstream.records[0]?.aborted === true);
    expect((await app.request("/api/chat/resume", resume(streamId, 0))).status).toBe(404);
  });

  it("stops the model call once nobody read the reply for the hold window", async () => {
    const upstream = fakeUpstream({ chunks: ["partial"], hang: true });
    const { app } = testApp({ fetch: upstream.fetch }, { replyHoldMs: 30 });
    const { streamId } = await leftAfter(app, '"delta":"partial"');
    expect(upstream.records[0]?.aborted).toBe(false);
    await until(() => upstream.records[0]?.aborted === true);
    expect((await app.request("/api/chat/resume", resume(streamId, 0))).status).toBe(404);
  });

  it("with the hold off, ends the reply with its connection", async () => {
    const upstream = fakeUpstream({ chunks: ["partial"], hang: true });
    const { app } = testApp({ fetch: upstream.fetch }, { replyHoldMs: 0 });
    const { streamId, held } = await leftAfter(app, '"delta":"partial"');
    expect(held).toBeNull();
    await until(() => upstream.records[0]?.aborted === true);
    expect((await app.request("/api/chat/resume", resume(streamId, 0))).status).toBe(404);
  });

  it("with the hold off, gives a reply still streaming to no second connection", async () => {
    const upstream = fakeUpstream({ chunks: ["partial"], hang: true });
    const { app } = testApp({ fetch: upstream.fetch }, { replyHoldMs: 0 });
    const streamId = crypto.randomUUID();
    const client = new AbortController();
    const response = await app.request(
      "/api/chat",
      postJson({ ...request, streamId }, { signal: client.signal }),
    );
    await until(() => upstream.records.length === 1);
    expect((await app.request("/api/chat/resume", resume(streamId, 0))).status).toBe(404);
    expect(upstream.records[0]?.aborted).toBe(false);
    client.abort();
    await until(() => upstream.records[0]?.aborted === true);
    await response.body?.cancel().catch(() => {});
  });

  it("stops a reply its tab released before the request arrived", async () => {
    const upstream = fakeUpstream({ chunks: ["partial"], hang: true });
    const { app } = testApp({ fetch: upstream.fetch });
    const streamId = crypto.randomUUID();
    expect((await app.request("/api/chat/release", postJson({ streamId }))).status).toBe(204);
    // The tab's connection still stands: nothing but the release ends this model call.
    const response = await app.request("/api/chat", postJson({ ...request, streamId }));
    expect(response.headers.get(REPLY_HELD_HEADER)).toBeNull();
    expect(await readAll(response)).not.toContain('"delta":"partial"');
    expect(upstream.records.every((record) => record.aborted)).toBe(true);
    expect((await app.request("/api/chat/resume", resume(streamId, 0))).status).toBe(404);

    // That one request was released, not the id for good.
    const { held } = await leftAfter(app, '"delta":"partial"', request, streamId);
    expect(held).toBe("1");
    await app.request("/api/chat/release", postJson({ streamId }));
  });

  it("still ends an unread reply's model call at the request lifetime bound", async () => {
    const upstream = fakeUpstream({ chunks: ["partial"], hang: true });
    const { app } = testApp({ fetch: upstream.fetch }, { requestTimeoutMs: ANSWERED_LIFETIME_MS });
    const { streamId, received } = await leftAfter(app, '"delta":"partial"');
    await until(() => upstream.records[0]?.aborted === true);
    const resumed = await app.request("/api/chat/resume", resume(streamId, received.length));
    expect(await readAll(resumed)).toContain('"type":"abort"');
  });

  it("gives a reply to its own user only", async () => {
    const upstream = fakeUpstream({ chunks: ["partial"], hang: true });
    const { app } = testApp({ fetch: upstream.fetch });
    const { streamId } = await leftAfter(app, '"delta":"partial"');
    const other = { headers: ownerHeaders({ "Remote-User": "second" }) };
    expect((await app.request("/api/chat/resume", resume(streamId, 0, other))).status).toBe(404);
    // Another user's release ends nothing of it.
    await app.request("/api/chat/release", postJson({ streamId }, other));
    expect(upstream.records[0]?.aborted).toBe(false);
    const own = await app.request("/api/chat/resume", resume(streamId, 0));
    expect(own.status).toBe(200);
    await own.body?.cancel();
    await app.request("/api/chat/release", postJson({ streamId }));
    await until(() => upstream.records[0]?.aborted === true);
  });

  it("refuses a second reply under a stream id it holds", async () => {
    const upstream = fakeUpstream({ chunks: ["partial"], hang: true });
    const { app } = testApp({ fetch: upstream.fetch });
    const { streamId } = await leftAfter(app, '"delta":"partial"');
    const second = await app.request("/api/chat", postJson({ ...request, streamId }));
    expect(second.status).toBe(400);
    expect(upstream.records).toHaveLength(1);
    await app.request("/api/chat/release", postJson({ streamId }));
  });

  it.each([
    ["a stream id that is no UUID", { streamId: "mine", offset: 0 }, 400],
    ["a negative offset", { streamId: crypto.randomUUID(), offset: -1 }, 400],
    ["an unknown field", { streamId: crypto.randomUUID(), offset: 0, more: true }, 400],
    ["a stream nobody holds", { streamId: crypto.randomUUID(), offset: 0 }, 404],
  ] as const)("answers a resume with %s without a stream", async (_, body, status) => {
    const { app } = testApp({ fetch: fakeUpstream().fetch });
    expect((await app.request("/api/chat/resume", postJson(body))).status).toBe(status);
  });

  it("answers an offset past what was written as gone", async () => {
    const upstream = fakeUpstream({ chunks: ["partial"], hang: true });
    const { app } = testApp({ fetch: upstream.fetch });
    const { streamId } = await leftAfter(app, '"delta":"partial"');
    const past = await app.request("/api/chat/resume", resume(streamId, 10_000_000));
    expect(past.status).toBe(404);
    await app.request("/api/chat/release", postJson({ streamId }));
  });
});

describe("the optional chat thinking budget", () => {
  const settings = { warmModel: request.model, warmModelChatBudget: 256 };

  it.each([undefined, "low"] as const)(
    "limits %s effort on the selected model only",
    async (reasoningEffort) => {
      const upstream = fakeUpstream({ models: [request.model, "another"] });
      const { app } = testApp({ fetch: upstream.fetch }, settings);
      const cacheKey = crypto.randomUUID();
      for (const model of [request.model, "another"]) {
        await readAll(
          await app.request(
            "/api/chat",
            postJson({ ...request, model, reasoningEffort, cacheKey }),
          ),
        );
      }
      expect(upstream.records[0]?.body).toMatchObject({
        thinking_budget: 256,
        prompt_cache_key: cacheKey,
      });
      expect(upstream.records[0]?.affinity).toBe(cacheKey);
      expect(upstream.records[1]?.body).not.toHaveProperty("thinking_budget");
    },
  );

  it("leaves explicit efforts alone, including a preset narrowed to low by the catalog", async () => {
    const upstream = fakeUpstream({
      catalog: [
        {
          slug: request.model,
          context_window: 8192,
          supported_reasoning_levels: [{ effort: "low" }],
        },
      ],
    });
    const { app, instances } = testApp({ fetch: upstream.fetch }, settings);
    const samplerPresetId = instances
      .instance(TEST_USER)
      .stores.presets.sampler.create(
        { name: "Deep", values: { ...defaultSamplerPreset().values, reasoning: "max" } },
        crypto.randomUUID(),
      );
    for (const reasoningEffort of [undefined, "high", "none", "low"]) {
      await readAll(
        await app.request("/api/chat", postJson({ ...request, samplerPresetId, reasoningEffort })),
      );
    }
    expect(upstream.records[0]?.body).toMatchObject({ reasoning_effort: "low" });
    for (const record of upstream.records.slice(0, 3)) {
      expect(record.body).not.toHaveProperty("thinking_budget");
    }
    expect(upstream.records[3]?.body).toMatchObject({
      reasoning_effort: "low",
      thinking_budget: 256,
    });
  });

  it("retries without only the refused budget while cache affinity is disabled", async () => {
    const upstream = fakeUpstream({
      turns: [
        { failWith: { status: 422, body: "unsupported thinking_budget" } },
        { chunks: ["Aye."] },
      ],
    });
    const { app } = testApp(
      { fetch: upstream.fetch },
      { ...settings, upstreamSessionCache: false },
    );
    const result = await readAll(
      await app.request("/api/chat", postJson({ ...request, cacheKey: crypto.randomUUID() })),
    );
    expect(result).toContain("Aye.");
    expect(upstream.records[0]?.body).toMatchObject({ thinking_budget: 256 });
    expect(upstream.records[0]?.body).not.toHaveProperty("prompt_cache_key");
    expect(upstream.records[1]?.body).not.toHaveProperty("thinking_budget");
    expect(upstream.records[1]?.affinity).toBeNull();
  });
});

describe("the chat's cache affinity id", () => {
  const cacheKey = crypto.randomUUID();

  it("reaches the upstream as body prompt_cache_key and header x-session-affinity", async () => {
    const upstream = fakeUpstream({ chunks: ["Aye."] });
    const { app } = testApp({ fetch: upstream.fetch });
    await readAll(await app.request("/api/chat", postJson({ ...request, cacheKey })));
    expect(upstream.records[0]?.body).toMatchObject({ prompt_cache_key: cacheKey });
    expect(upstream.records[0]?.affinity).toBe(cacheKey);
  });

  it("goes with the provider's own reasoning effort, not instead of it", async () => {
    const upstream = fakeUpstream({ chunks: ["Aye."] });
    const { app, instances } = testApp({ fetch: upstream.fetch });
    const samplerPresetId = instances
      .instance(TEST_USER)
      .stores.presets.sampler.create(
        { name: "Deep", values: { ...defaultSamplerPreset().values, reasoning: "max" } },
        crypto.randomUUID(),
      );
    await readAll(
      await app.request("/api/chat", postJson({ ...request, samplerPresetId, cacheKey })),
    );
    expect(upstream.records[0]?.body).toMatchObject({
      reasoning_effort: "max",
      prompt_cache_key: cacheKey,
    });
    expect(upstream.records[0]?.affinity).toBe(cacheKey);
  });

  it("is not invented for a request without one", async () => {
    const upstream = fakeUpstream({ chunks: ["Aye."] });
    const { app } = testApp({ fetch: upstream.fetch });
    await readAll(await app.request("/api/chat", postJson(request)));
    expect(upstream.records[0]?.body).not.toHaveProperty("prompt_cache_key");
    expect(upstream.records[0]?.affinity).toBeNull();
  });

  it("is refused on a preview, which sends nothing upstream", async () => {
    const upstream = fakeUpstream();
    const { app } = testApp({ fetch: upstream.fetch });
    const accepted = await app.request("/api/chat/preview", postJson(request));
    expect(accepted.status).toBe(200);
    const keyed = await app.request("/api/chat/preview", postJson({ ...request, cacheKey }));
    expect(keyed.status).toBe(400);
    expect(upstream.records).toEqual([]);
    expect(JSON.stringify(upstream.modelRequests)).not.toContain(cacheKey);
  });

  it("never reaches the log", async () => {
    const upstream = fakeUpstream({ chunks: ["Aye."] });
    const { app, lines } = testApp({ fetch: upstream.fetch });
    await readAll(await app.request("/api/chat", postJson({ ...request, cacheKey })));
    await until(() => lines.some((line) => line.includes("generation.end")));
    expect(upstream.records[0]?.affinity).toBe(cacheKey);
    expect(lines.join("\n")).not.toContain(cacheKey);
  });
});

describe("the model's usage", () => {
  /** The finish part's metadata, and the log lines, for a reply with `usage`. */
  async function finished(usage: NonNullable<FakeUpstreamOptions["usage"]>) {
    const { app, lines } = testApp({ fetch: fakeUpstream({ chunks: ["Aye."], usage }).fetch });
    const text = await readAll(await app.request("/api/chat", postJson(request)));
    await until(() => lines.some((line) => line.includes("generation.end")));
    const finish = streamParts(text).find((part) => part.type === "finish");
    return { metadata: finish?.messageMetadata, lines };
  }

  it("reach the inspector with the model's count, and never the log", async () => {
    const { metadata, lines } = await finished({
      prompt_tokens: 40,
      completion_tokens: 2,
      prompt_tokens_details: { cached_tokens: 7 },
    });
    expect(metadata).toMatchObject({ inputTokens: 40, cachedTokens: 7 });
    expect(lines.join("\n")).not.toContain("cachedTokens");
  });

  it("leave the cache figure unknown when the provider reports none", async () => {
    const { metadata } = await finished({ prompt_tokens: 40, completion_tokens: 2 });
    expect(metadata).toEqual({ inputTokens: 40, outputTokens: 2 });
  });

  it("carry what the model wrote and its reasoning share", async () => {
    const { metadata, lines } = await finished({
      prompt_tokens: 12_345,
      completion_tokens: 820,
      prompt_tokens_details: { cached_tokens: 9_800 },
      completion_tokens_details: { reasoning_tokens: 210 },
    });
    expect(metadata).toEqual({
      inputTokens: 12_345,
      cachedTokens: 9_800,
      outputTokens: 820,
      reasoningTokens: 210,
    });
    expect(lines.join("\n")).not.toContain("reasoningTokens");
  });
});

describe("the chat's cast register", () => {
  const cast = {
    entries: [
      {
        id: "00000000-0000-4000-8000-000000000001",
        role: "minor",
        anchor: {
          ...Object.fromEntries(CAST_ANCHOR_FIELDS.map((field) => [field, ""])),
          name: `Ilse ${CANARY}`,
          gender: "female",
          age: "29",
        },
        aka: [],
        state: {
          ...Object.fromEntries(CAST_STATE_FIELDS.map((field) => [field, ""])),
          present: true,
          mood: "wary",
        },
      },
    ],
  };

  it("goes upstream as the anchors block and the state before the latest turn, never logged", async () => {
    const upstream = fakeUpstream({ chunks: ["Aye."] });
    const { app, lines } = testApp({ fetch: upstream.fetch });
    await readAll(await app.request("/api/chat", postJson({ ...request, cast })));
    await until(() => lines.some((line) => line.includes("generation.end")));
    const body = upstream.records[0]?.body as
      | { messages: { role: string; content: string }[] }
      | undefined;
    const sent = body?.messages ?? [];
    expect(sent.filter((message) => message.content.startsWith("<cast>\n"))).toEqual([
      expect.objectContaining({
        role: "system",
        content: expect.stringContaining(`Ilse ${CANARY}; gender: female; age: 29 years old`),
      }),
    ]);
    expect(sent.at(-2)).toEqual({
      role: "user",
      content: `[Cast now:\nIlse ${CANARY}; present; mood: wary]`,
    });
    expect(lines.join("\n")).not.toContain(CANARY);
  });

  it("fits 40 people in 8K and supplies details for a named away minor in preview and send", async () => {
    const upstream = fakeUpstream({
      chunks: ["Aye."],
      catalog: [{ ...catalogEntry(request.model), context_window: 8192 }],
    });
    const { app } = testApp({ fetch: upstream.fetch });
    const entries = Array.from({ length: 40 }, (_, i) => ({
      ...cast.entries[0],
      id: crypto.randomUUID(),
      anchor: {
        ...cast.entries[0]?.anchor,
        name: i === 39 ? "Pavel Novak" : `Clerk ${i}`,
        hair: "dark hair ".repeat(20),
        eyes: "pale blue eyes",
      },
      state: { ...cast.entries[0]?.state, present: i === 0 },
      continuity: { knowledge: [`knows berth ${i}`, ...Array(7).fill("a story ".repeat(15))] },
    }));
    const body = {
      ...request,
      cast: { entries },
      messages: [
        {
          role: "assistant",
          macroEligible: true,
          content: "Someone arrives.",
          scanText: "Pavel Novak calls.",
        },
        { role: "user", content: "What colour are his eyes?" },
      ],
    };
    const preview = await app.request("/api/chat/preview", postJson(body));
    const { prompt } = previewResponseSchema.parse(await preview.json());
    expect(prompt.estimate).toBeLessThanOrEqual(6144);
    const contents = prompt.messages.map((message) => message.content);
    const state = contents.find((text) => text.startsWith("[Cast now:"));
    expect(state).toContain("Pavel Novak details: eyes: pale blue eyes");
    expect(state).toContain("knows berth 39");
    expect(state).not.toContain("Pavel Novak; present");
    expect(state).toContain("Clerk 0; present");
    expect(state).not.toContain("knows berth 1");
    await readAll(await app.request("/api/chat", postJson(body)));
    const sent = upstream.records[0]?.body as { messages: { content: string }[] };
    expect(sent.messages.map((message) => message.content)).toEqual(contents);
  });

  it("keeps foreground cast when the latest turn leaves less room than the rendered cast", async () => {
    const upstream = fakeUpstream({
      chunks: ["Aye."],
      catalog: [{ ...catalogEntry(request.model), context_window: 8192 }],
    });
    const { app, instances } = testApp({ fetch: upstream.fetch });
    const promptPresetId = instances
      .instance(TEST_USER)
      .stores.presets.prompt.create(plainPromptPreset(), crypto.randomUUID());
    // The full cast costs less than half its allowance, but the latest turn
    // leaves room for only part of it. Halving the allowance changes nothing.
    const entries = Array.from({ length: 7 }, (_, i) => ({
      ...cast.entries[0],
      id: crypto.randomUUID(),
      anchor: {
        ...cast.entries[0]?.anchor,
        name: i === 6 ? "Pavel Novak" : `Clerk ${i}`,
        hair: "dark hair ".repeat(18),
        eyes: "pale blue eyes",
      },
      state: { ...cast.entries[0]?.state, present: i === 0 },
    }));
    const content = `${"word ".repeat(5800)}What colour are Pavel Novak's eyes?`;
    const body = {
      ...request,
      promptPresetId,
      cast: { entries },
      messages: [{ role: "user", content }],
    };
    const preview = await app.request("/api/chat/preview", postJson(body));
    const { prompt } = previewResponseSchema.parse(await preview.json());
    expect(prompt.estimate).toBeLessThanOrEqual(6144);
    const contents = prompt.messages.map((message) => message.content);
    expect(contents.at(-1)).toBe(content);
    const state = contents.find((text) => text.startsWith("[Cast now:"));
    expect(state).toContain("Pavel Novak details: eyes: pale blue eyes");
    expect(state).toContain("Clerk 0; present");
    expect(contents.join("\n")).not.toContain("Clerk 5");
    await readAll(await app.request("/api/chat", postJson(body)));
    expect(upstream.records).toHaveLength(1);
    const sent = upstream.records[0]?.body as { messages: { content: string }[] };
    expect(sent.messages.map((message) => message.content)).toEqual(contents);
  });

  it("omits optional cast when a single mandatory turn leaves no room", async () => {
    const upstream = fakeUpstream({
      catalog: [{ ...catalogEntry(request.model), context_window: 4096 }],
    });
    const { app, instances } = testApp({ fetch: upstream.fetch });
    const promptPresetId = instances
      .instance(TEST_USER)
      .stores.presets.prompt.create(plainPromptPreset(), crypto.randomUUID());
    const input = {
      ...request,
      promptPresetId,
      cast,
      messages: [{ role: "user", content: "word ".repeat(2990) }],
    };
    const result = await app.request("/api/chat/preview", postJson(input));
    const { prompt } = previewResponseSchema.parse(await result.json());
    expect(prompt.messages.at(-1)?.content).toContain("word ".repeat(2989));
    expect(prompt.messages.some((message) => message.source.kind === "castState")).toBe(false);
  });

  it("says in the state message when the tab read the register before the newest reply", async () => {
    const upstream = fakeUpstream({ chunks: ["Aye."] });
    const { app, lines } = testApp({ fetch: upstream.fetch });
    await readAll(await app.request("/api/chat", postJson({ ...request, cast, castBehind: true })));
    await until(() => lines.some((line) => line.includes("generation.end")));
    const body = upstream.records[0]?.body as
      | { messages: { role: string; content: string }[] }
      | undefined;
    expect(body?.messages.at(-2)?.content).toBe(
      `[Cast now, recorded before the latest reply; where the latest turns differ, they win:\nIlse ${CANARY}; present; mood: wary]`,
    );
  });

  it("is labelled in the preview, and a malformed one is refused without an echo", async () => {
    const { app } = testApp({ fetch: fakeUpstream().fetch });
    const preview = await app.request("/api/chat/preview", postJson({ ...request, cast }));
    const sources = previewResponseSchema
      .parse(await preview.json())
      .prompt.messages.map((message) => message.source);
    expect(sources).toContainEqual({ kind: "block", id: "castAnchors" });
    expect(sources.at(-2)).toEqual({ kind: "castState", depth: 1 });
    const malformed = { entries: [{ ...cast.entries[0], id: CANARY }] };
    const refused = await app.request("/api/chat", postJson({ ...request, cast: malformed }));
    expect(refused.status).toBe(400);
    expect(await refused.text()).not.toContain(CANARY);
  });
});

describe("history trimming", () => {
  /** A chat of `count` turns of about ten tokens each; an odd count ends on the user's. */
  const chat = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `turn ${i} ${"word ".repeat(8)}`,
    }));

  /** How the prompt sent for `messages` was trimmed, and its first included message. */
  async function trimmed(messages: ReturnType<typeof chat>) {
    const { app, instances } = testApp({ fetch: fakeUpstream({ chunks: ["Aye."] }).fetch });
    const { stores } = instances.instance(TEST_USER);
    // A 1,024-token context overflows quickly, and the plain preset's prompt never calibrates.
    stores.settings.update({ contextLimits: { "fake-model": 1_024 } });
    const promptPresetId = stores.presets.prompt.create(plainPromptPreset(), crypto.randomUUID());
    const body = postJson({ ...request, promptPresetId, messages });
    const text = await readAll(await app.request("/api/chat", body));
    const prompt = promptPart(streamParts(text));
    return { first: prompt.firstIncludedMessageId, trimming: prompt.trimming };
  }

  // The next request adds the reply and the user's next turn.
  it("keeps the retained start in place when the chat grows by a turn, by default", async () => {
    const before = await trimmed(chat(81));
    const after = await trimmed(chat(83));
    expect(before.trimming).toBe("blocks");
    expect(before.first).toBeGreaterThan(0);
    expect(after).toEqual(before);
  });

  it("refuses the retired trimming setting", async () => {
    const { app } = testApp();
    const response = await app.request("/api/settings", {
      ...postJson({ trimInBlocks: false }),
      method: "PATCH",
    });
    expect(response.status).toBe(400);
  });
});
