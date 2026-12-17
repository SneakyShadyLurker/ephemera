import type { AnyRouter } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preloadChunks } from "./preload.ts";

const routesById = { __root__: {}, "/": {}, "/characters": {} };

function fakeRouter() {
  const loadRouteChunk = vi.fn(async () => undefined);
  return { router: { routesById, loadRouteChunk } as unknown as AnyRouter, loadRouteChunk };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("preloading every chunk after the first paint", () => {
  it("waits for idle time where the browser reports it", () => {
    let idle: () => void = () => {};
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
      idle = callback;
    });
    const { router, loadRouteChunk } = fakeRouter();
    preloadChunks(router);
    expect(loadRouteChunk).not.toHaveBeenCalled();
    idle();
    expect(loadRouteChunk).toHaveBeenCalledTimes(Object.keys(routesById).length);
  });

  it("preloads once at the deadline without idle callbacks", () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    const { router, loadRouteChunk } = fakeRouter();
    preloadChunks(router);
    vi.advanceTimersByTime(1_999);
    expect(loadRouteChunk).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(loadRouteChunk).toHaveBeenCalledTimes(Object.keys(routesById).length);
    vi.advanceTimersByTime(2_000);
    expect(loadRouteChunk).toHaveBeenCalledTimes(Object.keys(routesById).length);
  });
});
