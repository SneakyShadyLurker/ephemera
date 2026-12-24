import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleSkippedViewTransitions } from "./view-transition.ts";

/** A page whose transitions reject as `ready` says, at a size and visibility the test sets. */
const page = { width: 800, visibility: "visible", ready: Promise.resolve() as Promise<void> };

beforeEach(() => {
  page.width = 800;
  page.visibility = "visible";
  vi.stubGlobal("window", {
    get innerWidth() {
      return page.width;
    },
    innerHeight: 600,
  });
  vi.stubGlobal("document", {
    get visibilityState() {
      return page.visibility;
    },
    startViewTransition: () => ({ ready: page.ready }),
  });
});
afterEach(() => vi.unstubAllGlobals());

/** What the wrapped transition leaves uncaught when its `ready` rejects with `error`. */
async function uncaught(error: unknown, meanwhile = () => {}): Promise<unknown> {
  const caught: { handler?: (reason: unknown) => unknown } = {};
  page.ready = {
    catch: (handler: (reason: unknown) => unknown) => {
      caught.handler = handler;
    },
  } as unknown as Promise<void>;
  settleSkippedViewTransitions();
  document.startViewTransition(() => {});
  meanwhile();
  try {
    caught.handler?.(error);
    return undefined;
  } catch (thrown) {
    return thrown;
  }
}

describe("a transition the browser drops", () => {
  it("is no error when a newer one took over, or its page took too long to draw", async () => {
    expect(await uncaught(new DOMException("skipped", "AbortError"))).toBeUndefined();
    expect(
      await uncaught(new DOMException("DOM update timed out", "TimeoutError")),
    ).toBeUndefined();
  });

  it("is no error when the window changed or the tab was hidden, and one otherwise", async () => {
    const dropped = new DOMException("dropped", "InvalidStateError");
    expect(
      await uncaught(dropped, () => {
        page.width = 390;
      }),
    ).toBeUndefined();
    page.width = 800;
    // A duplicate transition name carries the same error.
    expect(await uncaught(dropped)).toBe(dropped);
    expect(
      await uncaught(dropped, () => {
        page.visibility = "hidden";
      }),
    ).toBeUndefined();
  });

  it("still reports an update that failed", async () => {
    const failed = new Error("the update threw");
    expect(await uncaught(failed)).toBe(failed);
  });
});
