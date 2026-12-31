import {
  blankCard,
  defaultPromptPreset,
  defaultSamplerPreset,
  emptyCastAnchor,
  emptyCastState,
  type InspectedPrompt,
  type PromptPreset,
  previewResponseSchema,
  REPLY_HELD_HEADER,
  type SamplerValues,
} from "@ephemera/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { plainPromptPreset } from "../../../packages/core/test-fixtures/preset.ts";
import type { AppConfig } from "../src/config.ts";
import { catalogEntry, type FakeUpstreamOptions, fakeUpstream } from "./fake-upstream.ts";
import {
  ANSWERED_LIFETIME_MS,
  CLOCK,
  config,
  ownerHeaders,
  PICK_SEED,
  postJson,
  promptPart,
  responseParts,
  streamParts,
  TEST_USER,
  testApp,
} from "./helpers.ts";
import { muteConsole, until } from "./vitest-helpers.ts";

/** Chat content no log line, header or refusal may carry. */
const CANARY = "canary-7f3a9c";
/** The provider's own words about a failure, which stay on the server. */
const UPSTREAM_TEXT = "upstream-error-text-91c2";
const user = (content: string) => ({ role: "user" as const, content });
const assistant = (content: string) => ({ role: "assistant" as const, content });
const request = {
  model: "fake-model",
  clock: CLOCK,
  pickSeed: PICK_SEED,
  messages: [user(`Say ${CANARY}`)],
};

/** The app over a fake provider that answers with `options`, with what a test asks of both. */
function setup(options: FakeUpstreamOptions = {}, overrides: Partial<AppConfig> = {}) {
  const upstream = fakeUpstream({ chunks: ["Aye."], ...options });
  const { app, lines, instances } = testApp({ fetch: upstream.fetch }, overrides);
  const { stores } = instances.instance(TEST_USER);
  const chat = (body: object = {}, init?: RequestInit) =>
    app.request("/api/chat", postJson({ ...request, ...body }, init));
  return {
    app,
    lines,
    stores,
    upstream,
    chat,
    reply: async (body: object = {}) => await (await chat(body)).text(),
    parts: async (body: object = {}) => await responseParts(await chat(body)),
    preview: async (body: object = {}): Promise<InspectedPrompt> => {
      const response = await app.request("/api/chat/preview", postJson({ ...request, ...body }));
      return previewResponseSchema.parse(await response.json()).prompt;
    },
    /** The messages of the provider's `index`-th request. */
    sent: (index = 0) => {
      const body = upstream.records[index]?.body as
        | { messages: { role: string; content: string }[] }
        | undefined;
      if (body === undefined) throw new Error("nothing reached upstream");
      return body.messages;
    },
    promptPreset: (preset: PromptPreset = plainPromptPreset()) =>
      stores.presets.prompt.create(preset, crypto.randomUUID()),
    samplerPreset: (values: Partial<SamplerValues>) =>
      stores.presets.sampler.create(
        { name: "Mine", values: { ...defaultSamplerPreset().values, ...values } },
        crypto.randomUUID(),
      ),
  };
}

const deltas = (parts: Record<string, unknown>[], type: "text-delta" | "reasoning-delta") =>
  parts.flatMap((part) => (part.type === type ? [part.delta] : [])).join("");
const provider = (status: number, code: string, retryAfter = "0") => ({
  status,
  body: JSON.stringify({ error: { code, message: UPSTREAM_TEXT } }),
  headers: { "Retry-After": retryAfter },
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a reply", () => {
  it("streams the prompt sent first, then the reasoning, the text and the model's count", async () => {
    const { chat, upstream, sent, stores } = setup({
      reasoning: ["thinking"],
      chunks: ["Hel", "lo"],
      usage: {
        prompt_tokens: 40,
        completion_tokens: 8,
        prompt_tokens_details: { cached_tokens: 7 },
      },
    });
    const characterId = stores.characters.create({
      ...blankCard("Mara"),
      description: "{{char}} captains the Kestrel.",
    });
    const response = await chat({ characterId });
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    const parts = await responseParts(response);
    const prompt = promptPart(parts);
    expect(parts.findIndex((part) => part.type === "data-prompt")).toBeLessThan(
      parts.findIndex((part) => part.type === "reasoning-delta"),
    );
    expect(prompt.messages.map(({ role, content }) => ({ role, content }))).toEqual(sent());
    expect(JSON.stringify(sent())).toContain("Mara captains the Kestrel.");
    expect(sent().at(-1)).toEqual(request.messages[0]);
    expect(upstream.records[0]).toMatchObject({
      url: "/v1/chat/completions",
      body: { model: "fake-model", stream: true, stream_options: { include_usage: true } },
    });
    expect(deltas(parts, "reasoning-delta")).toBe("thinking");
    expect(deltas(parts, "text-delta")).toBe("Hello");
    // What the provider left out stays unknown.
    expect(parts.find((part) => part.type === "finish")?.messageMetadata).toEqual({
      inputTokens: 40,
      cachedTokens: 7,
      outputTokens: 8,
    });
  });

  it("logs operational fields only, and the route's pattern, never a path", async () => {
    const { app, reply, lines } = setup({ chunks: [CANARY] });
    const cacheKey = crypto.randomUUID();
    await reply({ cacheKey });
    await app.request(`/api/${CANARY}`, { headers: ownerHeaders() });
    await until(() => lines.some((line) => line.includes("generation.end")));
    const fields =
      "time level event route method status durationMs model errorClass finishReason".split(" ");
    for (const line of lines)
      expect(fields).toEqual(expect.arrayContaining(Object.keys(JSON.parse(line))));
    const logged = lines.join("\n");
    expect(logged).toContain('"route":"/api/chat"');
    for (const secret of [CANARY, cacheKey, config.upstreamApiKey])
      expect(logged).not.toContain(secret);
  });

  it("stops the model call at the request's lifetime, a retry's wait included", async () => {
    const lifetime = { requestTimeoutMs: ANSWERED_LIFETIME_MS };
    const hanging = setup({ hang: true }, lifetime);
    const waiting = setup({ failWith: provider(429, "rate_limit", "30") }, lifetime);
    const replies = await Promise.all([hanging.reply(), waiting.reply()]);
    for (const body of replies) expect(body).toContain('"type":"abort"');
    expect(hanging.upstream.records[0]?.aborted).toBe(true);
    expect(waiting.upstream.records).toHaveLength(1);
  });

  it("refuses a body it cannot take without an echo of it", async () => {
    const { chat, app, lines, upstream } = setup();
    const invalid = [
      { messages: [{ role: "system", content: CANARY }] },
      { messages: [user("Hi"), assistant(CANARY)] },
      { mode: "continue", messages: [user(CANARY)] },
      { pickSeed: CANARY },
      { cast: { entries: [{ id: CANARY }] } },
    ];
    for (const body of invalid) {
      const response = await chat(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_request" });
    }
    const keyed = { ...request, cacheKey: crypto.randomUUID() };
    expect((await app.request("/api/chat/preview", postJson(keyed))).status).toBe(400);
    expect(lines.join("\n")).not.toContain(CANARY);
    expect(upstream.records).toHaveLength(0);
  });
});

describe("a provider's failure", () => {
  it.each([
    [400, "invalid", "generation_failed", 1],
    [429, "rate_limit_exceeded", "upstream_busy", 3],
    [503, "upstream_authentication_required", "upstream_signed_out", 1],
  ])(
    "%i %s ends the reply as a code, its text neither sent nor logged",
    async (status, code, says, calls) => {
      const consoles = muteConsole();
      const { reply, lines, upstream } = setup({ failWith: provider(status, code) });
      const body = await reply();
      expect(body).toContain(`"errorText":"${says}"`);
      expect(upstream.records).toHaveLength(calls);
      expect(lines.map((line) => JSON.parse(line))).toContainEqual(
        expect.objectContaining({
          event: "generation.error",
          status,
          errorClass: "AI_APICallError",
        }),
      );
      const written = JSON.stringify([body, lines, ...consoles.map((spy) => spy.mock.calls)]);
      expect(written).not.toContain(UPSTREAM_TEXT);
      expect(JSON.stringify(lines)).not.toContain(CANARY);
    },
  );

  it("busy is retried after the wait it names; a long one is left to the tab", async () => {
    const { reply, upstream } = setup({
      turns: [{ failWith: provider(429, "rate_limit") }, { chunks: ["Hello"] }],
    });
    expect(await reply()).toContain('"delta":"Hello"');
    expect(upstream.records).toHaveLength(2);
    const long = setup({ failWith: provider(429, "rate_limit", "120") });
    expect(await long.parts()).toContainEqual(
      expect.objectContaining({ type: "data-wait", data: { retryAfterS: 120 } }),
    );
    expect(long.upstream.records).toHaveLength(1);
  });

  it("in the middle of a reply ends the call and keeps the text", async () => {
    const { reply, upstream } = setup({ chunks: ["partial"], streamError: UPSTREAM_TEXT });
    const body = await reply();
    expect(body).toContain('"delta":"partial"');
    expect(body).toContain('"errorText":"generation_failed"');
    expect(body).not.toContain(UPSTREAM_TEXT);
    expect(upstream.records).toMatchObject([{ aborted: true }]);
  });

  it("a local model's refusal is asked again with the same prompt, a cloud one's is not", async () => {
    const refused = { chunks: ["partial"], finishReason: "content_filter" };
    const local = setup(
      { turns: [refused, refused, { chunks: ["accepted"] }] },
      { upstreamBaseUrl: "http://localhost:9000/v1" },
    );
    const parts = await local.parts();
    expect(local.sent(2)).toEqual(local.sent(0));
    expect(parts.filter((part) => part.type === "data-reset")).toHaveLength(2);
    expect(parts.filter((part) => part.type === "finish")).toMatchObject([
      { finishReason: "stop" },
    ]);
    // One receipt for every attempt, the discarded ones included.
    expect(parts.filter((part) => part.type === "data-usage")).toMatchObject([
      { data: { calls: [{}, {}, {}] } },
    ]);
    const cloud = setup(refused, { upstreamBaseUrl: "https://openrouter.ai/api/v1" });
    expect((await cloud.parts()).find((part) => part.type === "finish")).toMatchObject({
      finishReason: "content-filter",
    });
    expect(cloud.upstream.records).toHaveLength(1);
  });
});

describe("the prompt", () => {
  it("is previewed exactly as it is sent, without asking the model", async () => {
    const { preview, reply, sent, upstream } = setup();
    const messages = [assistant("Welcome."), user("A draft")];
    const prompt = await preview({ messages });
    expect(upstream.records).toHaveLength(0);
    await reply({ messages });
    expect(prompt.messages.map(({ role, content }) => ({ role, content }))).toEqual(sent());
    expect((await preview({ messages: [] })).history).toEqual({ sent: 0, total: 0 });
  });

  it("ends with the chosen preset's instruction for Continue and Write for me", async () => {
    const { reply, sent, promptPreset } = setup();
    const preset = defaultPromptPreset("Mine");
    const actions = {
      ...preset.actions,
      continue: "[Go on, {{char}}.]",
      writeForMe: "[As {{user}}.]",
    };
    const promptPresetId = promptPreset({ ...preset, actions });
    const messages = [user("Hi"), assistant("She sank off the")];
    await reply({ promptPresetId, mode: "continue", messages });
    await reply({ promptPresetId, mode: "impersonate", messages: [] });
    expect(sent(0).slice(-2)).toEqual([
      messages[1],
      { role: "system", content: "[Go on, Assistant.]" },
    ]);
    expect(sent(1).at(-1)).toEqual({ role: "system", content: "[As User.]" });
  });

  it("is the built-in one when the preset, character and persona are gone", async () => {
    const gone = { id: crypto.randomUUID() };
    const { reply, sent } = setup();
    await reply({ promptPresetId: gone.id, characterId: gone.id, personaId: gone.id });
    expect(sent()[0]?.content).toContain("with one player, who plays User.");
  });

  it("is merged as the settings say for the model", async () => {
    const { parts, sent, stores } = setup();
    stores.settings.update({ promptProcessing: { "fake-model": "semiStrict" } });
    const prompt = promptPart(await parts());
    expect(prompt.processing).toBe("semiStrict");
    expect(prompt.messages.map(({ role, content }) => ({ role, content }))).toEqual(sent());
    expect(sent().map((message) => message.role)).toEqual(["system", "user"]);
  });

  it("leaves out the oldest turns that do not fit, from the same turn as the chat grows", async () => {
    const { preview, promptPreset, stores } = setup();
    stores.settings.update({ contextLimits: { "fake-model": 1_024 } });
    const promptPresetId = promptPreset();
    const trimmed = (count: number) =>
      preview({
        promptPresetId,
        messages: Array.from({ length: count }, (_, at) =>
          (at % 2 === 0 ? user : assistant)(`turn ${at} ${"word ".repeat(8)}`),
        ),
      });
    const before = await trimmed(81);
    expect(before.window).toMatchObject({ tokens: 1_024, limit: "owner" });
    expect(before.estimate).toBeLessThanOrEqual(1_024 - before.reserve);
    expect(before.messages.at(-1)?.content).toContain("turn 80");
    expect(before.firstIncludedMessageId).toBeGreaterThan(0);
    expect((await trimmed(83)).firstIncludedMessageId).toBe(before.firstIncludedMessageId);
  });

  it("is refused when it cannot fit or its macros grow too far, unlogged", async () => {
    const { chat, stores, lines, upstream } = setup({
      catalog: [{ ...catalogEntry("tiny"), context_window: 5_000 }, catalogEntry("fake-model")],
    });
    const characterId = stores.characters.create({
      ...blankCard("Echo"),
      description: "d".repeat(200 * 1024),
      characterNote: { prompt: "{{description}}".repeat(400), depth: 4, role: "system" },
    });
    const long = user(`${CANARY} ${"long ".repeat(5_000)}`);
    for (const body of [{ model: "tiny", messages: [long] }, { characterId }]) {
      const response = await chat(body);
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: "prompt_too_long" });
    }
    expect(lines.join("\n")).not.toContain(CANARY);
    expect(upstream.records).toHaveLength(0);
  });

  it("needs a context window, the catalog's or else the owner's", async () => {
    const { chat, preview, stores, upstream } = setup({
      catalog: [{ slug: "no-window" }, catalogEntry("fake-model")],
    });
    const response = await chat({ model: "no-window" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "context_window_unknown" });
    expect(upstream.records).toHaveLength(0);
    stores.settings.update({ contextWindows: { "no-window": 16_384, "fake-model": 2_048 } });
    expect((await preview({ model: "no-window" })).window).toMatchObject({
      tokens: 16_384,
      source: "owner",
    });
    expect((await preview()).window).toMatchObject({ tokens: 131_072, source: "catalog" });
  });

  it("is estimated by what the model counted before", async () => {
    const { preview, reply } = setup({
      usage: { prompt_tokens: 1_000_000, completion_tokens: 1 },
    });
    const before = await preview();
    await reply();
    const { estimate } = await preview();
    // The ratio is bounded to 2.
    expect(estimate).toBeGreaterThan(before.estimate * 1.9);
    expect(estimate).toBeLessThanOrEqual(before.estimate * 2 + 1);
  });

  it("counts a long unbroken run quickly", async () => {
    const { preview } = setup();
    const started = process.cpuUsage();
    await preview({ messages: [user("a".repeat(256 * 1024))] });
    const { user: spent, system } = process.cpuUsage(started);
    expect(spent + system).toBeLessThan(2_000_000);
  });
});

describe("the cast register", () => {
  const person = (name: string, present: boolean) => ({
    id: crypto.randomUUID(),
    role: "minor" as const,
    aka: [],
    anchor: {
      ...emptyCastAnchor(name, "female"),
      hair: "dark hair ".repeat(20),
      eyes: "pale blue",
    },
    state: { ...emptyCastState(present), mood: "wary" },
  });

  it("goes upstream as who they are and, before the latest turn, how they are now", async () => {
    const { reply, sent, preview } = setup();
    const cast = { entries: [person("Ilse", true)] };
    await reply({ cast, castBehind: true });
    expect(sent().find((message) => message.content.startsWith("<cast>"))?.content).toContain(
      "Ilse; gender: female",
    );
    expect(sent().at(-2)?.content).toMatch(/before the latest reply.*\nIlse; present; mood: wary/s);
    expect((await preview({ cast })).messages.at(-2)?.source).toEqual({
      kind: "castState",
      depth: 1,
    });
  });

  it("gives way to the chat: only who is there or spoken of when little room is left", async () => {
    const { preview, promptPreset } = setup({
      catalog: [{ ...catalogEntry("fake-model"), context_window: 8_192 }],
    });
    const promptPresetId = promptPreset();
    const names = Array.from({ length: 40 }, (_, at) =>
      at === 39 ? "Pavel Novak" : `Clerk ${at}`,
    );
    const cast = { entries: names.map((name, at) => person(name, at === 0)) };
    const now = async (words: number) => {
      const content = `${"word ".repeat(words)}What colour are Pavel Novak's eyes?`;
      const prompt = await preview({ promptPresetId, cast, messages: [user(content)] });
      expect(prompt.estimate).toBeLessThanOrEqual(8_192 - prompt.reserve);
      expect(prompt.messages.at(-1)?.content).toBe(content);
      return prompt.messages.find((message) => message.source.kind === "castState")?.content;
    };
    const state = await now(5_000);
    expect(state).toContain("Clerk 0; present");
    expect(state).toContain("Pavel Novak details:");
    expect(state).toContain("pale blue");
    expect(await now(6_050)).toBeUndefined();
  });
});

describe("the settings a reply is asked with", () => {
  const catalog = [
    {
      slug: "fake-model",
      context_window: 100_000,
      supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
    },
  ];

  it.each([
    ["the preset's", "low", undefined, "low", null],
    ["the tab's instead of the preset's", "low", "high", "high", null],
    ["none for the model's default", "high", "provider-default", undefined, null],
    ["the nearest lower one offered", "max", undefined, "high", "max"],
    ["none when nothing lower is offered", "high", "minimal", undefined, "minimal"],
  ] as const)(
    "the reasoning effort is %s",
    async (_, reasoning, reasoningEffort, effort, lacking) => {
      const { parts, samplerPreset, upstream } = setup({ catalog });
      const samplerPresetId = samplerPreset({ reasoning });
      const prompt = promptPart(await parts({ samplerPresetId, reasoningEffort }));
      expect(upstream.records[0]?.body).toHaveProperty("model");
      expect(Reflect.get(upstream.records[0]?.body as object, "reasoning_effort")).toBe(effort);
      expect(prompt.settings.reasoning).toBe(effort);
      expect(prompt.reasoningNotOffered).toBe(lacking);
    },
  );

  it.each([
    [8_192, 512, 512],
    [256, 512, 256],
    [768, null, 768],
    [null, 512, undefined],
  ])(
    "a chosen output of %s with the model's limit of %s asks for %s",
    async (chosen, limit, sent) => {
      const { parts, samplerPreset, promptPreset, upstream } = setup({
        catalog: [
          { ...catalogEntry("fake-model"), context_window: 4_096, max_completion_tokens: limit },
        ],
      });
      const samplerPresetId = samplerPreset({ maxOutputTokens: chosen });
      const prompt = promptPart(await parts({ samplerPresetId, promptPresetId: promptPreset() }));
      expect(prompt.reserve).toBe(sent ?? 1_024);
      expect(Reflect.get(upstream.records[0]?.body as object, "max_tokens")).toBe(sent);
    },
  );

  it("carry the chat's cache key, unless the server turned it off", async () => {
    const cacheKey = crypto.randomUUID();
    const on = setup();
    await on.reply({ cacheKey, samplerPresetId: on.samplerPreset({ reasoning: "max" }) });
    expect(on.upstream.records[0]).toMatchObject({
      affinity: cacheKey,
      body: { prompt_cache_key: cacheKey, reasoning_effort: "max" },
    });
    const off = setup({}, { upstreamSessionCache: false });
    await off.reply({ cacheKey });
    expect(off.upstream.records[0]?.affinity).toBeNull();
    expect(off.upstream.records[0]?.body).not.toHaveProperty("prompt_cache_key");
  });

  it("limit the thinking of the warm model alone, unless more was asked for", async () => {
    const { reply, upstream } = setup(
      { models: ["fake-model", "model-a"] },
      { warmModel: "fake-model", warmModelChatBudget: 256 },
    );
    await reply();
    await reply({ reasoningEffort: "low" });
    await reply({ reasoningEffort: "high" });
    await reply({ model: "model-a" });
    expect(
      upstream.records.map((record) => Reflect.get(record.body as object, "thinking_budget")),
    ).toEqual([256, 256, undefined, undefined]);
  });
});

it("reasoning written in the reply is read out, and sent back, as the preset says", async () => {
  const { parts, reply, sent, promptPreset } = setup({
    chunks: [" \n<th", "ink>Weigh ", "it.</thi", "nk>\n\n", "Aye <", "think>no</think>"],
  });
  const preset = defaultPromptPreset("Thinking");
  const messages = [
    user("Hi"),
    { ...assistant("Hello."), reasoning: "A first thought." },
    user("And?"),
  ];
  expect(deltas(await parts({ messages }), "text-delta")).toContain("<think>Weigh it.</think>");
  expect(JSON.stringify(sent())).not.toContain("A first thought.");
  const promptPresetId = promptPreset({
    ...preset,
    reasoning: { ...preset.reasoning, autoParse: true, addToPrompts: true },
  });
  const read = await parts({ messages, promptPresetId });
  expect(deltas(read, "reasoning-delta")).toBe("Weigh it.");
  expect(deltas(read, "text-delta")).toBe("Aye <think>no</think>");
  await reply({ messages, promptPresetId });
  expect(sent(1)).toContainEqual(assistant("<think>A first thought.</think>\nHello."));
});

describe("a reply held for its tab", () => {
  const partial = { chunks: ["partial"], hang: true };

  /** Sends the request under a stream id, reads until `mark` arrived, then disconnects. */
  async function leftAfter({ chat }: ReturnType<typeof setup>, mark = '"delta":"partial"') {
    const streamId = crypto.randomUUID();
    const client = new AbortController();
    const response = await chat({ streamId }, { signal: client.signal });
    const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
    let received = "";
    while (!received.includes(mark)) received += (await reader?.read())?.value ?? "";
    client.abort();
    return { streamId, received, held: response.headers.has(REPLY_HELD_HEADER) };
  }
  const calls = ({ app }: ReturnType<typeof setup>, streamId: string, init?: RequestInit) => ({
    resume: (offset: number) =>
      app.request("/api/chat/resume", postJson({ streamId, offset }, init)),
    release: () => app.request("/api/chat/release", postJson({ streamId }, init)),
  });

  it("goes on after a disconnect; the rest is read from the tab's byte, until released", async () => {
    const words = Array.from({ length: 40 }, (_, at) => `w${at} `);
    const test = setup({ chunks: words, delayMs: 2 });
    const { streamId, received, held } = await leftAfter(test, '"delta":"w3 "');
    const { resume, release } = calls(test, streamId);
    expect(held).toBe(true);
    await until(() => test.upstream.records[0]?.completed === true);
    const resumed = await resume(received.length);
    expect(resumed.headers.get("Cache-Control")).toBe("no-store, no-transform");
    const whole = received + (await resumed.text());
    expect(deltas(streamParts(whole), "text-delta")).toBe(words.join(""));
    expect((await resume(whole.length)).status).toBe(204);
    expect((await release()).status).toBe(204);
    expect((await resume(0)).status).toBe(404);
    expect(test.lines.join("\n")).not.toContain(streamId);
  });

  it("is its own user's only, and its release stops the model call", async () => {
    const test = setup(partial);
    const { streamId } = await leftAfter(test);
    const other = calls(test, streamId, { headers: ownerHeaders({ "Remote-User": "second" }) });
    expect((await other.resume(0)).status).toBe(404);
    await other.release();
    expect(test.upstream.records[0]?.aborted).toBe(false);
    expect((await test.chat({ streamId })).status).toBe(400);
    await calls(test, streamId).release();
    await until(() => test.upstream.records[0]?.aborted === true);
  });

  it("stops once nobody read it for the hold's time, or at its disconnect with the hold off", async () => {
    for (const replyHoldMs of [30, 0]) {
      const test = setup(partial, { replyHoldMs });
      const { streamId, held } = await leftAfter(test);
      expect(held).toBe(replyHoldMs > 0);
      await until(() => test.upstream.records[0]?.aborted === true);
      expect((await calls(test, streamId).resume(0)).status).toBe(404);
    }
  });
});
