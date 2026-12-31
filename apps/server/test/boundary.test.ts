import { describe, expect, it } from "vitest";
import { fakeUpstream } from "./fake-upstream.ts";
import {
  config,
  INTEGRATION_KEY,
  integrationHeaders,
  ownerHeaders,
  requestJson,
  testApp,
} from "./helpers.ts";
import { plainPng } from "./image-fixtures.ts";

/** Headers with some changed and, where the value is undefined, left out. */
function headers(
  changes: Record<string, string | undefined> = {},
  base: Record<string, string> = ownerHeaders(),
) {
  const all = Object.entries({ ...base, ...changes });
  return Object.fromEntries(all.filter((pair): pair is [string, string] => pair[1] !== undefined));
}

const { app } = testApp({ fetch: fakeUpstream({ chunks: ["ok"] }).fetch });
const status = async (path: string, init: RequestInit) => (await app.request(path, init)).status;

describe("the boundary", () => {
  it.each([
    ["no proxy key", { "X-Ephemera-Proxy-Key": undefined }, 403],
    ["a wrong proxy key", { "X-Ephemera-Proxy-Key": "q".repeat(40) }, 403],
    ["the start of the key", { "X-Ephemera-Proxy-Key": config.proxyKey.slice(0, 20) }, 403],
    ["no user", { "Remote-User": undefined }, 403],
    ["a user that is a path", { "Remote-User": "../bob" }, 403],
    ["a user that is the folder above", { "Remote-User": ".." }, 403],
    ["a user in capitals", { "Remote-User": "Owner" }, 403],
    ["a tab of another user", { "X-Ephemera-User": "someone-else" }, 412],
  ])("refuses %s on every path", async (_case, changes, expected) => {
    for (const path of ["/api/models", "/", "/assets/app.js"])
      expect(await status(path, { headers: headers(changes) })).toBe(expected);
  });

  it("admits a navigation, which can name neither a tab's user nor an origin", async () => {
    const plain = headers({ "X-Ephemera-User": undefined, Origin: undefined });
    expect(await status("/api/settings", { headers: plain })).toBe(200);
  });

  it.each([
    ["no tab user", { "X-Ephemera-User": undefined }, 412],
    ["no origin", { Origin: undefined }, 403],
    ["a sibling's origin", { Origin: "https://app.ephemera.test" }, 403],
    ["the origin without TLS", { Origin: "http://ephemera.test" }, 403],
    ["no content type", { "Content-Type": undefined }, 415],
    ["a form", { "Content-Type": "application/x-www-form-urlencoded" }, 415],
    ["a file off the upload routes", { "Content-Type": "multipart/form-data; boundary=x" }, 415],
  ])("refuses a write with %s", async (_case, changes, expected) => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"])
      expect(await status("/api/settings", { method, headers: headers(changes) })).toBe(expected);
  });

  it("admits a write from the app's own origin", async () => {
    expect(await status("/api/settings", requestJson("PATCH", { theme: "dark" }))).toBe(200);
  });

  it("sends no CORS headers, to a preflight or an answer", async () => {
    for (const method of ["OPTIONS", "GET"]) {
      const foreign = headers({ Origin: "https://evil.test" });
      const response = await app.request("/api/models", { method, headers: foreign });
      expect([...response.headers.keys()].join()).not.toContain("access-control-");
    }
  });

  it("answers the health probe to the proxy key alone", async () => {
    const probe = (key: string) =>
      status("/api/health", { headers: { "X-Ephemera-Proxy-Key": key } });
    expect(await probe(config.proxyKey)).toBe(200);
    expect(await probe(INTEGRATION_KEY)).toBe(403);
  });
});

describe("the integration key", () => {
  const route = "/api/creator/card/from-image";
  /** An image card request; 400 is the route's own answer, so the boundary let it through. */
  const send = async (changes: Record<string, string | undefined> = {}, target = app) => {
    const body = new FormData();
    body.set("file", new File([new Uint8Array(await plainPng())], "x.png"));
    const init = { method: "POST", headers: headers(changes, integrationHeaders()), body };
    return (await target.request(route, init)).status;
  };

  it("opens the image card route for any valid user, and nothing else", async () => {
    expect(await send()).toBe(400);
    expect(await send({ "Remote-User": "atelier-user" })).toBe(400);
    const json = headers({ "Content-Type": "application/json" }, integrationHeaders());
    for (const [method, path] of [
      ["GET", "/api/characters"],
      ["PATCH", "/api/settings"],
      ["PUT", route],
      ["GET", "/"],
    ] as const)
      expect(await status(path, { method, headers: json })).toBe(403);
  });

  it.each([
    ["no user", { "Remote-User": undefined }, 403],
    ["a foreign origin", { Origin: "https://evil.test" }, 403],
    ["another tab's user", { "X-Ephemera-User": "someone-else" }, 412],
    ["a plain text body", { "Content-Type": "text/plain" }, 415],
  ])("keeps the boundary's rules: %s", async (_case, changes, expected) => {
    expect(await send(changes)).toBe(expected);
  });

  it("opens nothing when none is configured", async () => {
    const { app: closed } = testApp({}, { integrationKey: undefined });
    expect(await send({}, closed)).toBe(403);
  });
});
