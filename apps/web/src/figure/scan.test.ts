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
