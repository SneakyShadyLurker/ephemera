import { modelsResponseSchema } from "@ephemera/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCatalog, type UpstreamFetch } from "../src/catalog.ts";
import { createLogger } from "../src/log.ts";
import { FAKE_WINDOW, fakeUpstream } from "./fake-upstream.ts";
import { CLOCK, config, ownerHeaders, PICK_SEED, postJson, testApp } from "./helpers.ts";

const PLAIN = `${config.upstreamBaseUrl}/models`;
const RICH = `${PLAIN}?client_version=&detailed=true`;
const never = new AbortController().signal;

afterEach(() => void vi.useRealTimers());

/** An upstream whose model list is `answer`'s, with the addresses asked. */
function upstream(answer: (rich: boolean) => Response | Promise<Response>) {
  const asked: string[] = [];
  const fetch: UpstreamFetch = async (input, init) => {
    asked.push(String(input));
    expect(init?.redirect).toBe("manual");
    return answer(String(input) === RICH);
  };
  return { asked, fetch };
}
const catalogOver = (fetch: UpstreamFetch) =>
  createCatalog(
    config,
    fetch,
    createLogger(() => {}),
  );
const list = (app: ReturnType<typeof testApp>["app"]) =>
  app.request("/api/models", { headers: ownerHeaders() });

describe("the model list", () => {
  it("asks for the rich catalog with the server's key, or none for a server that needs none", async () => {
    for (const [key, sent] of [
      ["secret", "Bearer secret"],
      [undefined, null],
    ] as const) {
      const { fetch, modelRequests } = fakeUpstream({ models: ["a"] });
      const { app } = testApp({ fetch }, { upstreamApiKey: key });
      const { models } = modelsResponseSchema.parse(await (await list(app)).json());
      expect(models).toMatchObject([{ id: "a", contextWindow: FAKE_WINDOW }]);
      expect(modelRequests.map((request) => request.authorization)).toEqual([sent]);
    }
  });

  it.each([
    ["is refused", () => new Response("leaked", { status: 404 })],
    ["is something else", () => Response.json({ data: "leaked" })],
  ])("falls back to the plain list when the catalog query %s", async (_case, refusal) => {
    const { asked, fetch } = upstream((rich) =>
      rich ? refusal() : Response.json({ object: "list", data: [{ id: "a" }] }),
    );
    const { app, lines } = testApp({ fetch });
    expect(await (await list(app)).json()).toMatchObject({
      models: [{ id: "a", contextWindow: null }],
    });
    expect(asked).toEqual([RICH, PLAIN]);
    expect(lines.join()).not.toContain("leaked");
  });

  it.each([
    ["fails", () => new Response("leaked", { status: 500 }), "upstream_unavailable"],
    ["is unreachable", () => Promise.reject(new TypeError("leaked")), "upstream_unavailable"],
    [
      "redirects",
      () => new Response(null, { status: 307, headers: { Location: "https://elsewhere.test/" } }),
      "upstream_unavailable",
    ],
    ["never ends", () => new Response(" ".repeat(9 * 1024 * 1024)), "upstream_invalid"],
  ])("answers 502 without detail when the upstream %s", async (_case, answer, error) => {
    const { app, lines } = testApp({ fetch: upstream(answer).fetch });
    const response = await list(app);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error });
    expect(lines.join()).not.toContain("leaked");
  });
});

describe("the catalog a generation reads", () => {
  it("is asked for once by requests that arrive together, and kept while the upstream is down", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const good = fakeUpstream({ models: ["a"] });
    let down = false;
    const { asked, fetch } = upstream((rich) =>
      down
        ? // The plain list has no windows: it never replaces a catalog that had them.
          rich
          ? new Response(null, { status: 404 })
          : Response.json({ data: [{ id: "a" }] })
        : good.fetch(RICH),
    );
    const catalog = catalogOver(fetch);
    const [served] = await Promise.all([catalog.current(never), catalog.current(never)]);
    expect(served).toMatchObject([{ id: "a", contextWindow: FAKE_WINDOW }]);
    expect(asked).toEqual([RICH]);
    down = true;
    vi.setSystemTime(Date.now() + 120_000);
    expect(await catalog.current(never)).toEqual(served);
  });

  it("waits as long as a rate limit says", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { asked, fetch } = upstream(
      () => new Response(null, { status: 429, headers: { "Retry-After": "60" } }),
    );
    const catalog = catalogOver(fetch);
    await catalog.current(never);
    vi.setSystemTime(Date.now() + 59_000);
    await catalog.load(never);
    expect(asked).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1_000);
    await catalog.current(never);
    expect(asked).toHaveLength(2);
  });

  it("holds no request that ended", async () => {
    const { app } = testApp({ fetch: upstream(() => new Promise(() => {})).fetch });
    const body = { model: "fake-model", clock: CLOCK, pickSeed: PICK_SEED, messages: [] };
    const signal = AbortSignal.timeout(20);
    const response = await app.request("/api/chat/preview", postJson(body, { signal }));
    expect(response.status).toBe(408);
  });
});

describe("warming a model up", () => {
  const model = "vendor/chat";
  const warm = (app: ReturnType<typeof testApp>["app"], body: object = { model }) =>
    app.request("/api/models/warm", postJson(body));

  it("sends the configured model one synthetic token, once in two minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fetch = vi.fn<UpstreamFetch>(async () => new Response("leaked", { status: 503 }));
    const { app, lines } = testApp({ fetch }, { warmModel: model });
    expect((await warm(app, { model: "other" })).status).toBe(204);
    expect((await warm(app, { model, draft: "canary" })).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();

    await Promise.all([warm(app), warm(app)]);
    vi.setSystemTime(Date.now() + 119_000);
    await warm(app);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(`${config.upstreamBaseUrl}/chat/completions`);
    expect(JSON.parse(String(init?.body))).toEqual({
      ...{ model, max_tokens: 1, stream: false },
      messages: [{ role: "user", content: "." }],
    });
    expect(lines.join()).not.toContain("leaked");
    vi.setSystemTime(Date.now() + 1_000);
    await warm(app);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("is offered to the tab only for a listed model, and off unless configured", async () => {
    for (const [warmModel, offered] of [
      [model, model],
      ["unlisted", undefined],
      [undefined, undefined],
    ] as const) {
      const { app } = testApp({ fetch: fakeUpstream({ models: [model] }).fetch }, { warmModel });
      expect(modelsResponseSchema.parse(await (await list(app)).json()).warmModel).toBe(offered);
    }
  });
});
