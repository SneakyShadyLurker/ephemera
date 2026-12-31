import { expect, it, vi } from "vitest";

it("pagehide empties the creator's session, the description included", async () => {
  // The tests run without a DOM: the page's events come from a plain target.
  const page = new EventTarget();
  vi.stubGlobal("window", page);
  try {
    const { creatorStore } = await import("./session.ts");
    creatorStore.getState().choose("subject");
    creatorStore.getState().setDescription("A lighthouse keeper");
    // Leaving the route keeps the description for a visit to Settings.
    creatorStore.getState().leave();
    expect(creatorStore.getState().description).toBe("A lighthouse keeper");
    page.dispatchEvent(new Event("pagehide"));
    expect(creatorStore.getState()).toMatchObject({ stage: "choose", kind: null, description: "" });
  } finally {
    vi.unstubAllGlobals();
  }
});
