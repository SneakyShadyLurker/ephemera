import { afterEach, describe, expect, it, vi } from "vitest";
import { signIn } from "../signin/signin.ts";
import { scanPortrait } from "./scan.ts";

const scan = () => scanPortrait("test-card", 3, new AbortController().signal, vi.fn());

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  signIn.reset();
});

describe("portrait scan recovery", () => {
  it("rejects oversized second views before loading the portrait or models", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    // The byte size alone cannot bound the decoded bitmap. Exercise
    // the same preflight used before the browser reads image data.
    const scanWith = (width: number) => {
      const header = new Uint8Array(24);
      header.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
      const sizes = new DataView(header.buffer);
      sizes.setUint32(16, width);
      sizes.setUint32(20, 5000);
      return scanPortrait("test-card", 3, new AbortController().signal, vi.fn(), {
        primaryKey: "0123456789abcdef",
        image: new Blob([header]),
      });
    };
    expect(await scanWith(5001)).toEqual({ failure: "image" });
    expect(fetch).not.toHaveBeenCalled();
    expect(await scanWith(5000)).toEqual({ failure: "missing" });
  });

  it("distinguishes a deleted portrait from a temporary outage", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    expect(await scan()).toEqual({ failure: "missing" });
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    expect(await scan()).toEqual({ failure: "network" });
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Offline");
    });
    expect(await scan()).toEqual({ failure: "network" });
  });

  it("preserves the sign-in failure when the current session expires", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
    expect(await scan()).toEqual({ failure: "signedOut" });
    expect(signIn.store.getState().phase).toBe("expired");
  });

  it("reports the scan deadline separately from connectivity or model failures", async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      deadline.abort(new DOMException("Timeout", "TimeoutError"));
      init?.signal?.throwIfAborted();
      return new Response(null, { status: 404 });
    });
    expect(await scan()).toEqual({ failure: "timeout" });
  });
});
