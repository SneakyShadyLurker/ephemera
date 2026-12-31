import { afterEach, beforeEach, expect, it, vi } from "vitest";

/*
 * What is written for a card, its art or a rework lives in one store for the
 * tab, and `pagehide` empties it before the back/forward cache keeps the page.
 */
const page = new EventTarget();
beforeEach(() => {
  // The tests run without a DOM: the page's events come from a plain target.
  vi.stubGlobal("window", page);
});
afterEach(() => {
  vi.unstubAllGlobals();
});
const hide = () => page.dispatchEvent(new Event("pagehide"));

it("empties the creator's session, whose description outlives leaving the route", async () => {
  const { creatorStore } = await import("../creator/session.ts");
  creatorStore.getState().choose("subject");
  creatorStore.getState().setDescription("A lighthouse keeper");
  creatorStore.getState().leave();
  expect(creatorStore.getState().description).toBe("A lighthouse keeper");
  hide();
  expect(creatorStore.getState()).toMatchObject({ stage: "choose", kind: null, description: "" });
});

it("empties a rework, a collection's rework and a saved character's new art", async () => {
  const { reworkStore } = await import("../rework/session.ts");
  const { collectionStore } = await import("../rework/collection/session.ts");
  const { sheetArtStore } = await import("../sheet-art/session.ts");
  reworkStore.getState().setRequest("Make her older");
  collectionStore.getState().setRequest("Make them older");
  sheetArtStore.setState({ characterId: "wren", artDirection: "At dusk" });
  hide();
  expect(reworkStore.getState().request).toBe("");
  expect(collectionStore.getState().request).toBe("");
  expect(sheetArtStore.getState()).toMatchObject({ characterId: null, artDirection: "" });
});
