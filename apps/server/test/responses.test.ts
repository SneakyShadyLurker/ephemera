import { MAX_CHAT_BODY_BYTES } from "@ephemera/core";
import type { MiddlewareHandler } from "hono";
import { describe, expect, it } from "vitest";
import { BUILD_HEADER } from "../src/build.ts";
import { internalErrorResponse } from "../src/http.ts";
import { fakeUpstream } from "./fake-upstream.ts";
import { CLOCK, ownerHeaders, PICK_SEED, postJson, testApp } from "./helpers.ts";

const page: MiddlewareHandler = async (c) => c.html("<!doctype html><title>shell</title>");
const { app } = testApp(
  {
    fetch: fakeUpstream({ chunks: ["a", "b"] }).fetch,
    staticFiles: [
      async (c, next) => {
        if (c.req.path.startsWith("/assets/known") || c.req.path.endsWith("portrait-worker.js"))
          return c.body("console.log(1)", 200, { "Content-Type": "text/javascript" });
        if (c.req.path === "/boom") throw new Error("static failure");
        await next();
      },
    ],
    appShell: page,
    renewalPage: page,
  },
  { buildRevision: "952d2f7" },
);
const get = (path: string) => app.request(path, { headers: ownerHeaders() });
const chat = (body: object) => postJson({ model: "m", clock: CLOCK, pickSeed: PICK_SEED, ...body });

/** PRINCIPLES.md 2, plus Trusted Types and the directives `default-src 'none'` implies. */
const POLICY: Record<string, string> = {
  "default-src": "'none'",
  "script-src": "'self'",
  "style-src": "'self'",
  "img-src": "'self'",
  "font-src": "'self'",
  "connect-src": "'self'",
  "object-src": "'none'",
  "worker-src": "'none'",
  "frame-src": "'none'",
  "base-uri": "'none'",
  "form-action": "'self'",
  "frame-ancestors": "'none'",
  "require-trusted-types-for": "'script'",
  "trusted-types": "'none'",
};
const policyOf = (response: Response) =>
  Object.fromEntries(
    (response.headers.get("Content-Security-Policy") ?? "")
      .split(";")
      .filter((part) => part.trim() !== "")
      .map((part) => {
        const [name = "", ...values] = part.trim().split(/\s+/);
        return [name, values.join(" ")];
      }),
  );

it.each<[string, () => Response | Promise<Response>, number]>([
  ["a read", () => get("/api/models"), 200],
  [
    "a reply's stream",
    () => app.request("/api/chat", chat({ messages: [{ role: "user", content: "x" }] })),
    200,
  ],
  ["a file", () => get("/assets/known.js"), 200],
  ["the renewal page", () => get("/auth/renewed"), 200],
  ["a missing asset, never the shell", () => get("/assets/old.js"), 404],
  ["an unknown API path", () => get("/api/nope"), 404],
  ["a wrong method", () => app.request("/api/models", postJson({})), 405],
  ["a request past the boundary", () => app.request("/auth/renewed"), 403],
  [
    "malformed JSON",
    () => app.request("/api/chat", { method: "POST", headers: ownerHeaders(), body: "{not json" }),
    400,
  ],
  [
    "a body too large",
    () =>
      app.request(
        "/api/chat",
        chat({ messages: [{ role: "user", content: "x".repeat(MAX_CHAT_BODY_BYTES) }] }),
      ),
    413,
  ],
  ["a handler's error", () => get("/boom"), 500],
  ["the runtime's error page", () => internalErrorResponse("952d2f7"), 500],
])(
  "the answer to %s is stored nowhere, sealed by the policy and names its build",
  async (_, send, status) => {
    const response = await send();
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get(BUILD_HEADER)).toBe("952d2f7");
    expect(policyOf(response)).toEqual(POLICY);
    await response.body?.cancel();
  },
);

describe("the portrait worker", () => {
  it("is started by the app shell alone, from its own address", async () => {
    const response = await get("/characters/abc/figure");
    expect(await response.text()).toContain("shell");
    expect(policyOf(response)).toEqual({
      ...POLICY,
      "worker-src": "https://ephemera.test/assets/portrait-worker.js",
      "trusted-types": "ephemera-portrait",
    });
  });

  it("may run WebAssembly and reach nothing", async () => {
    expect(policyOf(await get("/assets/portrait-worker.js"))).toEqual({
      ...POLICY,
      "script-src": "'wasm-unsafe-eval'",
      "connect-src": "'none'",
      "img-src": "'none'",
      "font-src": "'none'",
      "style-src": "'none'",
      "form-action": "'none'",
    });
  });
});

it("no route answers 401 or a redirect, which the app reads as an expired sign-in", async () => {
  const down = testApp({ fetch: async () => new Response(null, { status: 502 }) });
  const routes = down.app.routes.filter((route) => route.method !== "ALL");
  expect(routes.length).toBeGreaterThan(20);
  const id = crypto.randomUUID();
  for (const { method, path } of routes) {
    const url = path.replace(/:[A-Za-z]+/g, id).replace("*", "anything");
    const body = ["GET", "HEAD", "OPTIONS"].includes(method) ? {} : { body: "{}" };
    for (const headers of [ownerHeaders(), {}]) {
      const { status } = await down.app.request(url, { method, headers, ...body });
      expect(status === 401 || (status >= 300 && status < 400), `${method} ${path}`).toBe(false);
    }
  }
});
