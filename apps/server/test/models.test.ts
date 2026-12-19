import { modelsResponseSchema } from "@ephemera/core";
import { describe, expect, it, vi } from "vitest";
import { createCatalog, type UpstreamFetch } from "../src/catalog.ts";
import { createLogger } from "../src/log.ts";
import { FAKE_WINDOW, fakeUpstream } from "./fake-upstream.ts";
import { CLOCK, config, ownerHeaders, PICK_SEED, postJson, testApp } from "./helpers.ts";

describe("POST /api/models/warm", () => {
  const path = "/api/models/warm";
  const model = "vendor/chat";

  it("advertises only the configured model when listed", async () => {
    for (const warmModel of [model, "other", undefined]) {
      const upstream = fakeUpstream({ models: [model] });
      const { app } = testApp({ fetch: upstream.fetch }, { warmModel });
      const response = await app.request("/api/models", { headers: ownerHeaders() });
      const listing = modelsResponseSchema.parse(await response.json());
      expect(listing.warmModel).toBe(warmModel === model ? model : undefined);
    }
  });

  it("ignores disabled or different IDs and rejects unbound or extra data", async () => {
    const fetch = vi.fn(async () => new Response());
    const disabled = testApp({ fetch });
    expect((await disabled.app.request(path, postJson({ model }))).status).toBe(204);
    const { app } = testApp({ fetch }, { warmModel: model });
    expect((await app.request(path, postJson({ model: "chat" }))).status).toBe(204);
    expect((await app.request(path, postJson({ model, draft: "unused" }))).status).toBe(400);
    const headers = ownerHeaders({ "X-Ephemera-User": "other" });
    expect((await app.request(path, postJson({ model }, { headers }))).status).toBe(412);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends a single synthetic completion, suppresses retries and shares the cooldown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const fetch = vi.fn<UpstreamFetch>(
        async () => new Response("private-error", { status: 503 }),
      );
      const { app, lines } = testApp({ fetch }, { warmModel: model });
      const warm = () => app.request(path, postJson({ model }));
      const [first, second] = await Promise.all([warm(), warm()]);
      expect(first.status).toBe(204);
      expect(second.status).toBe(204);
      expect(lines.join(" ")).not.toContain("private-error");
      const [url, init] = fetch.mock.calls[0] ?? [];
      expect(url).toBe(`${config.upstreamBaseUrl}/chat/completions`);
      expect(init?.redirect).toBe("manual");
      expect(init?.method).toBe("POST");
      expect(init?.headers).toEqual({
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.upstreamApiKey}`,
      });
      expect(JSON.parse(String(init?.body))).toEqual({
        model,
        messages: [{ role: "user", content: "." }],
        max_tokens: 1,
        stream: false,
      });
      vi.setSystemTime(Date.now() + 119_999);
      await warm();
      expect(fetch).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 1);
      await warm();
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels the upstream on disconnect without propagating its error", async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const fetch: UpstreamFetch = async (_, init) => {
      if (!init?.signal) throw new Error("signal missing");
      started.resolve(init.signal);
      return new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("private-error")));
      });
    };
    const { app, lines } = testApp({ fetch }, { warmModel: model });
    const controller = new AbortController();
    const response = app.request(path, postJson({ model }, { signal: controller.signal }));
    const signal = await started.promise;
    controller.abort();
    expect(signal.aborted).toBe(true);
    expect((await response).status).toBe(204);
    expect(lines.join(" ")).not.toContain("private-error");
  });
});

describe("GET /api/models", () => {
  it("lists each listed model's window and reasoning from the catalog, using the server-held key", async () => {
    const upstream = fakeUpstream({
      catalog: [
        {
          slug: "zeta",
          context_window: 262_144,
          supported_reasoning_levels: [{ effort: "low" }, { effort: "max" }, { effort: "ultra" }],
          visibility: "list",
        },
        { slug: "image-model", context_window: 8_192, visibility: "hide" },
        { slug: "alpha" },
        { slug: "alpha", context_window: 5 },
      ],
    });
    const { app } = testApp({ fetch: upstream.fetch });
    const response = await app.request("/api/models", { headers: ownerHeaders() });
    expect(await response.json()).toEqual({
      models: [
        { id: "alpha", contextWindow: null, outputLimit: null, reasoning: null, images: null },
        {
          id: "zeta",
          contextWindow: 262_144,
          outputLimit: null,
          reasoning: ["low", "max"],
          images: null,
        },
      ],
    });
    expect(upstream.modelRequests[0]?.url).toBe("/v1/models");
    expect(upstream.modelRequests[0]?.authorization).toBe(`Bearer ${config.upstreamApiKey}`);
  });

  it("asks for the catalog, not the plain list", async () => {
    const seen: string[] = [];
    const upstream = fakeUpstream({ models: ["a"] });
    const { app } = testApp({
      fetch: (input, init) => {
        seen.push(String(input));
        return upstream.fetch(input, init);
      },
    });
    const response = await app.request("/api/models", { headers: ownerHeaders() });
    expect(await response.json()).toEqual({
      models: [
        {
          id: "a",
          contextWindow: FAKE_WINDOW,
          outputLimit: null,
          reasoning: expect.any(Array),
          images: null,
        },
      ],
    });
    expect(seen[0]).toBe(`${config.upstreamBaseUrl}/models?client_version=&detailed=true`);
  });

  it("sends no Authorization header to an upstream that needs no key", async () => {
    const upstream = fakeUpstream({ models: ["a"], catalogQueryMissing: true });
    const { app } = testApp({ fetch: upstream.fetch }, { upstreamApiKey: undefined });
    const response = await app.request("/api/models", { headers: ownerHeaders() });
    expect(response.status).toBe(200);
    expect(upstream.modelRequests).toHaveLength(2);
    expect(upstream.modelRequests.map((request) => request.authorization)).toEqual([null, null]);
  });

  it.each([
    [
      "an upstream error",
      async () => new Response("upstream-secret-key-value leaked", { status: 500 }),
    ],
    ["an unreachable upstream", async () => Promise.reject(new TypeError("fetch failed"))],
  ])("answers 502 without detail on %s", async (_label, fetch) => {
    const { app, lines } = testApp({ fetch });
    const response = await app.request("/api/models", { headers: ownerHeaders() });
    expect(response.status).toBe(502);
    const body = await response.text();
    expect(body).not.toContain(config.upstreamApiKey);
    expect(lines.join("\n")).not.toContain("leaked");
  });
});

describe("an upstream without the rich catalog", () => {
  /** The model list requests' URLs, in order. */
  const recording = (fetch: UpstreamFetch) => {
    const seen: string[] = [];
    return {
      seen,
      fetch: (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes("/models")) seen.push(String(input));
        return fetch(input, init);
      },
    };
  };
  const plain = `${config.upstreamBaseUrl}/models`;
  const rich = `${plain}?client_version=&detailed=true`;
  const modelLogs = (lines: string[]) =>
    lines.map((line) => JSON.parse(line)).filter((line) => line.event === "upstream.models");

  it("lists the plain model list when the catalog query is missing", async () => {
    const upstream = fakeUpstream({ models: ["b", "a"], catalogQueryMissing: true });
    const { seen, fetch } = recording(upstream.fetch);
    const { app, lines } = testApp({ fetch });
    const response = await app.request("/api/models", { headers: ownerHeaders() });
    expect(await response.json()).toEqual({
      models: [
        { id: "a", contextWindow: null, outputLimit: null, reasoning: null, images: null },
        { id: "b", contextWindow: null, outputLimit: null, reasoning: null, images: null },
      ],
    });
    expect(seen).toEqual([rich, plain]);
    expect(upstream.modelRequests[1]?.authorization).toBe(`Bearer ${config.upstreamApiKey}`);
    expect(modelLogs(lines)).toEqual([expect.objectContaining({ status: 404 })]);
  });

  it("lists the plain model list when the catalog query answers something else", async () => {
    const { seen, fetch } = recording(async (input) =>
      new URL(String(input)).searchParams.has("client_version")
        ? Response.json({ data: "leaked catalog text" })
        : Response.json({ object: "list", data: [{ id: "a", object: "model" }] }),
    );
    const { app, lines } = testApp({ fetch });
    const response = await app.request("/api/models", { headers: ownerHeaders() });
    expect(await response.json()).toEqual({
      models: [{ id: "a", contextWindow: null, outputLimit: null, reasoning: null, images: null }],
    });
    expect(seen).toEqual([rich, plain]);
    expect(modelLogs(lines)).toEqual([
      expect.objectContaining({ errorClass: "InvalidModelCatalog" }),
    ]);
    expect(lines.join("\n")).not.toContain("leaked");
  });

  it("keeps the plain list for generation", async () => {
    const upstream = fakeUpstream({ models: ["a"], catalogQueryMissing: true });
    const catalog = createCatalog(
      config,
      upstream.fetch,
      createLogger(() => {}),
    );
    const signal = new AbortController().signal;
    const expected = [
      { id: "a", contextWindow: null, outputLimit: null, reasoning: null, images: null },
    ];
    expect(await catalog.current(signal)).toEqual(expected);
    expect(await catalog.current(signal)).toEqual(expected);
    expect(upstream.modelRequests).toHaveLength(2);
  });

  it("answers 502 and logs each failure without its body when both requests fail", async () => {
    const { seen, fetch } = recording(async (input) =>
      new URL(String(input)).searchParams.has("client_version")
        ? new Response("leaked rich", { status: 404 })
        : new Response("leaked plain", { status: 503 }),
    );
    const { app, lines } = testApp({ fetch });
    const response = await app.request("/api/models", { headers: ownerHeaders() });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "upstream_unavailable" });
    expect(seen).toHaveLength(2);
    expect(modelLogs(lines)).toEqual([
      expect.objectContaining({ status: 404 }),
      expect.objectContaining({ status: 503 }),
    ]);
    expect(lines.join("\n")).not.toContain("leaked");
  });

  it("reports a body that stops arriving as the upstream failing, without the plain list", async () => {
    const { seen, fetch } = recording(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(new TypeError("leaked reset"));
            },
          }),
        ),
    );
    const { app, lines } = testApp({ fetch });
    const response = await app.request("/api/models", { headers: ownerHeaders() });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "upstream_unavailable" });
    expect(seen).toEqual([rich]);
    expect(modelLogs(lines)).toEqual([expect.objectContaining({ errorClass: "TypeError" })]);
    expect(lines.join("\n")).not.toContain("leaked");
  });

  it("never follows a redirect", async () => {
    const redirects: RequestInit["redirect"][] = [];
    const { app, lines } = testApp({
      fetch: async (_input, init) => {
        redirects.push(init?.redirect);
        return new Response(null, {
          status: 307,
          headers: { Location: "https://elsewhere.test/" },
        });
      },
    });
    const response = await app.request("/api/models", { headers: ownerHeaders() });
    expect(response.status).toBe(502);
    expect(redirects).toEqual(["manual"]);
    expect(modelLogs(lines)).toEqual([expect.objectContaining({ status: 307 })]);
  });

  it("does not ask again after a server error or an unreachable upstream", async () => {
    for (const answer of [
      async () => new Response("down", { status: 500 }),
      async () => Promise.reject(new TypeError("fetch failed")),
    ]) {
      const { seen, fetch } = recording(answer);
      const { app } = testApp({ fetch });
      expect((await app.request("/api/models", { headers: ownerHeaders() })).status).toBe(502);
      expect(seen).toHaveLength(1);
    }
  });
});

describe("a catalog past its bounds", () => {
  const huge = () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new TextEncoder().encode(" ".repeat(1024 * 1024));
        for (let i = 0; i < 12; i++) controller.enqueue(chunk);
        controller.close();
      },
    });

  it("refuses a body over the byte cap, streamed or declared, without buffering it all", async () => {
    let cancelled = false;
    for (const declared of [false, true]) {
      const body = huge();
      const reader = body.getReader();
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const { done, value } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        },
        cancel() {
          cancelled = true;
        },
      });
      // The plain list the server asks for next is over the cap too.
      const { app } = testApp({
        fetch: async (input) =>
          new Response(
            new URL(String(input)).searchParams.has("client_version") ? stream : huge(),
            {
              headers: declared ? { "Content-Length": String(12 * 1024 * 1024) } : {},
            },
          ),
      });
      const response = await app.request("/api/models", { headers: ownerHeaders() });
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: "upstream_invalid" });
    }
    expect(cancelled).toBe(true);
  });

  it("refuses a catalog and a plain list with more entries than any real one", async () => {
    const upstream = fakeUpstream({ models: Array.from({ length: 2_001 }, (_, i) => `m${i}`) });
    const { app } = testApp({ fetch: upstream.fetch });
    const response = await app.request("/api/models", { headers: ownerHeaders() });
    expect(response.status).toBe(502);
  });
});

describe("the catalog for generation", () => {
  it("respects rate limits across sequential refreshes and previews without a plain fallback", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const fetch = vi.fn<UpstreamFetch>(
        async () => new Response(null, { status: 429, headers: { "Retry-After": "60" } }),
      );
      const catalog = createCatalog(
        config,
        fetch,
        createLogger(() => {}),
      );
      const signal = new AbortController().signal;
      await catalog.current(signal);
      vi.advanceTimersByTime(59_000);
      await catalog.current(signal);
      await catalog.load(signal);
      expect(fetch).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1_000);
      await catalog.current(signal);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps using the last good catalog while the upstream cannot answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let down = false;
      const upstream = fakeUpstream({ chunks: ["ok"] });
      const { app } = testApp({
        fetch: (input, init) =>
          down && String(input).includes("/models")
            ? Promise.resolve(new Response("down", { status: 503 }))
            : upstream.fetch(input, init),
      });
      const body = { model: "fake-model", clock: CLOCK, pickSeed: PICK_SEED, messages: [] };
      expect((await app.request("/api/chat/preview", postJson(body))).status).toBe(200);
      down = true;
      vi.setSystemTime(Date.now() + 120_000);
      expect((await app.request("/api/chat/preview", postJson(body))).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["refuses its query", async () => new Response("leaked", { status: 404 })],
    ["answers something else", async () => Response.json({ data: "leaked catalog text" })],
  ])(
    "keeps a served catalog's windows and reasoning when the upstream later %s, without the plain list",
    async (_label, failing) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        let down = false;
        const seen: string[] = [];
        const upstream = fakeUpstream({ models: ["a"] });
        const catalog = createCatalog(
          config,
          (input, init) => {
            seen.push(String(input));
            return down ? failing() : upstream.fetch(input, init);
          },
          createLogger(() => {}),
        );
        const signal = new AbortController().signal;
        const served = await catalog.current(signal);
        expect(served).toEqual([
          {
            id: "a",
            contextWindow: FAKE_WINDOW,
            outputLimit: null,
            reasoning: expect.any(Array),
            images: null,
          },
        ]);
        down = true;
        seen.length = 0;
        vi.setSystemTime(Date.now() + 120_000);
        expect(await catalog.current(signal)).toEqual(served);
        expect(seen).toEqual([`${config.upstreamBaseUrl}/models?client_version=&detailed=true`]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("keeps a served catalog when a refusal's connection drops as its body is cancelled", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let down = false;
      const upstream = fakeUpstream({ models: ["a"] });
      const catalog = createCatalog(
        config,
        async (input, init) =>
          down
            ? new Response(
                new ReadableStream({
                  cancel() {
                    throw new Error("connection reset");
                  },
                }),
                { status: 500 },
              )
            : upstream.fetch(input, init),
        createLogger(() => {}),
      );
      const signal = new AbortController().signal;
      const served = await catalog.current(signal);
      expect(served).toHaveLength(1);
      down = true;
      vi.setSystemTime(Date.now() + 120_000);
      expect(await catalog.current(signal)).toEqual(served);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a rich catalog that arrives while another load asks for the plain list", async () => {
    const upstream = fakeUpstream({ models: ["a"] });
    const plainAsked = Promise.withResolvers<void>();
    const releasePlain = Promise.withResolvers<void>();
    let richQueries = 0;
    const catalog = createCatalog(
      config,
      async (input, init) => {
        if (!new URL(String(input)).searchParams.has("client_version")) {
          plainAsked.resolve();
          await releasePlain.promise;
          return Response.json({ object: "list", data: [{ id: "a", object: "model" }] });
        }
        richQueries += 1;
        return richQueries === 1
          ? new Response(null, { status: 404 })
          : upstream.fetch(input, init);
      },
      createLogger(() => {}),
    );
    const signal = new AbortController().signal;
    const first = catalog.load(signal);
    await plainAsked.promise;
    expect(await catalog.load(signal)).toMatchObject({ ok: true });
    releasePlain.resolve();
    expect(await first).toMatchObject({ ok: true });
    expect(await catalog.current(signal)).toEqual([
      expect.objectContaining({ id: "a", contextWindow: FAKE_WINDOW }),
    ]);
  });

  it("shares one catalog request among requests that arrive together", async () => {
    let requests = 0;
    const upstream = fakeUpstream({ chunks: ["ok"] });
    const { app } = testApp({
      fetch: (input, init) => {
        if (String(input).includes("/models")) requests += 1;
        return upstream.fetch(input, init);
      },
    });
    const body = { model: "fake-model", clock: CLOCK, pickSeed: PICK_SEED, messages: [] };
    const responses = await Promise.all(
      [1, 2, 3].map(() => app.request("/api/chat/preview", postJson(body))),
    );
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    expect(requests).toBe(1);
  });
});

describe("a request the client gave up on", () => {
  it("is not logged as the upstream failing", async () => {
    const { app, lines } = testApp({
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (signal?.aborted) reject(signal.reason);
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    });
    const controller = new AbortController();
    const pending = app.request("/api/models", {
      headers: ownerHeaders(),
      signal: controller.signal,
    });
    controller.abort();
    await pending;
    expect(lines.some((line) => line.includes("upstream.models"))).toBe(false);
  });

  it("stops waiting for a slow catalog as soon as its request ends", async () => {
    const { app } = testApp({
      fetch: (input) =>
        String(input).includes("/models") ? new Promise<Response>(() => {}) : fetch(input),
    });
    const controller = new AbortController();
    const body = { model: "fake-model", clock: CLOCK, pickSeed: PICK_SEED, messages: [] };
    const started = performance.now();
    const pending = app.request("/api/chat/preview", {
      ...postJson(body),
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 20);
    expect((await pending).status).toBe(408);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
