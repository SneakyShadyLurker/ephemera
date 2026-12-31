import { afterEach, expect, it, vi } from "vitest";
import { signIn } from "../signin/signin.ts";
import { scanPortrait } from "./scan.ts";

const scan = (...extra: [NonNullable<Parameters<typeof scanPortrait>[4]>] | []) =>
  scanPortrait("test-card", 3, new AbortController().signal, vi.fn(), ...extra);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  signIn.reset();
});

it("tells a deleted portrait, an ended session and an outage apart", async () => {
  const answer = vi.fn<() => Promise<Response>>();
  vi.stubGlobal("fetch", answer);
  for (const [status, failure] of [
    [404, "missing"],
    [503, "network"],
    [401, "signedOut"],
  ] as const) {
    answer.mockResolvedValueOnce(new Response(null, { status }));
    expect(await scan()).toEqual({ failure });
  }
  expect(signIn.store.getState().phase).toBe("expired");
  answer.mockRejectedValueOnce(new TypeError("Offline"));
  expect(await scan()).toEqual({ failure: "network" });
});

it("says when the scan took too long", async () => {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    deadline.abort(new DOMException("Timeout", "TimeoutError"));
    init?.signal?.throwIfAborted();
    return new Response(null, { status: 404 });
  });
  expect(await scan()).toEqual({ failure: "timeout" });
});

it("refuses a second photo too large to decode, before anything is loaded", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetch);
  const png = new Uint8Array(24);
  png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  new DataView(png.buffer).setUint32(16, 5001);
  new DataView(png.buffer).setUint32(20, 5000);
  const second = { primaryKey: "0123456789abcdef", image: new Blob([png]) };
  expect(await scan(second)).toEqual({ failure: "image" });
  expect(fetch).not.toHaveBeenCalled();
});
