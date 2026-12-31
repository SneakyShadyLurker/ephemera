import {
  type ArtStreamEvent,
  type ModelInfo,
  type PortraitOrigin,
  savedCardArtSource,
} from "@ephemera/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../app/query.ts";
import { artSessionDeps } from "../creator/art-session-deps.ts";
import type { StreamArt } from "../creator/art-slice.ts";
import type { PortraitResult } from "../portraits/queries.ts";
import { controlled, tick, waitFor } from "../testing.ts";
import { createSheetArtStore, type SheetArtCard } from "./store.ts";

type Deps = Parameters<typeof createSheetArtStore>[0];

const ORIGIN: PortraitOrigin = { workflow: "moss-second", family: "moss", models: ["m"] };
const ID = "0b0f3e3c-6d1e-4a51-9a8e-6f1c1d7f9a01";
const OTHER_ID = "7c3a1f52-2b8d-4c3e-8f0a-5d9e2b4c6a12";
const FIELDS: SheetArtCard["fields"] = {
  name: "The Lighthouse",
  description: "Ada is tall, with copper hair.",
  firstMessage: "Ada looks up.",
  tags: ["Scenario"],
};
const model = (id: string): ModelInfo => ({
  id,
  contextWindow: null,
  outputLimit: null,
  reasoning: null,
  images: id === "vision",
});
/** Candidate `index`, told apart by its length. */
const candidate = (index: number) => new Uint8Array(index + 1);

function setup(deps: Partial<Deps> = {}) {
  const art = controlled<ArtStreamEvent>();
  const savePortrait = vi.fn<Deps["savePortrait"]>(async () => ({ ok: true, version: 7 }));
  const onPortrait = vi.fn();
  const store = createSheetArtStore({
    streamArt: art.open as StreamArt,
    artStatus: async () => ({ state: "ready" }),
    workflow: () => "moss-second",
    savedModel: () => "vision",
    modelInfo: async (id) => model(id),
    savePortrait,
    reworkLocked: () => false,
    writing: () => {},
    ...deps,
  });
  const state = () => store.getState();
  const open = (characterId = ID, card: Partial<SheetArtCard> = {}) =>
    state().open({
      characterId,
      card: () => ({ fields: FIELDS, portrait: 3, ...card }),
      onPortrait,
    });
  /** A run that has painted `count` candidates; all four end it. */
  const paint = async (count: number) => {
    state().requestArt();
    await tick();
    art.push({ type: "origin", origin: ORIGIN });
    for (let index = 0; index < count; index++)
      art.push({ type: "image", index, png: candidate(index) });
    if (count === 4) art.push({ type: "done" });
    await tick();
  };
  return { state, art, savePortrait, onPortrait, open, paint };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("New art for a saved character", () => {
  it("paints from the sheet's card as it is, with its portrait, title and kind", async () => {
    const { state, art, open } = setup();
    open();
    state().requestArt();
    await tick();
    expect(art.calls[0]?.request).toEqual({
      cacheKey: expect.any(String),
      kind: "scenario",
      model: "vision",
      source: savedCardArtSource("scenario", FIELDS, "The Lighthouse"),
      workflow: "moss-second",
      reference: { characterId: ID },
    });
  });

  it.each<[string, Partial<Deps>, Partial<SheetArtCard>, boolean]>([
    ["the owner left it out", {}, {}, false],
    ["the model reads text only", { savedModel: () => "text" }, {}, true],
    ["Settings' image prompt model reads text only", { imagePromptModel: () => "text" }, {}, true],
    ["the card has none", {}, { portrait: null }, true],
  ])("sends no portrait when %s", async (_, deps, card, reference) => {
    const { state, art, open } = setup(deps);
    open(ID, card);
    state().setReference(reference);
    state().requestArt();
    await tick();
    expect(art.calls).toHaveLength(1);
    expect(art.calls[0]?.request).not.toHaveProperty("reference");
  });

  it("sends nothing without a model or anything to paint from", async () => {
    const noModel = setup({ savedModel: () => null });
    noModel.open();
    noModel.state().requestArt();
    expect(noModel.state().art).toEqual({ status: "failed", code: "no_model" });
    const blank = setup();
    blank.open(ID, { fields: { ...FIELDS, description: "", firstMessage: "" } });
    blank.state().requestArt();
    expect(blank.state().art).toEqual({ status: "failed", code: "empty" });
    await tick();
    expect(noModel.art.calls.length + blank.art.calls.length).toBe(0);
  });

  it("keeps its session for the same character and drops it for another", async () => {
    const { state, art, open, paint } = setup();
    open();
    state().setArtDirection("by candlelight");
    await paint(2);
    open();
    expect(state()).toMatchObject({ artDirection: "by candlelight", images: { length: 4 } });
    open(OTHER_ID);
    const dropped = { characterId: OTHER_ID, art: null, images: [], artDirection: "" };
    expect(state()).toMatchObject(dropped);
    expect(art.calls[0]?.signal.aborted).toBe(true);
    art.push({ type: "image", index: 2, png: candidate(2) });
    await tick();
    expect(state()).toMatchObject(dropped);
  });

  it("prepares in a hidden tab, asking again after a failed answer", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", { visibilityState: "hidden", documentElement: { dataset: {} } });
    const failed = new Set<string>();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const path = String(input);
      const route = path.includes("/art/status") ? "status" : "models";
      if (!failed.has(route)) {
        failed.add(route);
        return new Response(null, { status: 503 });
      }
      return Response.json(route === "status" ? { state: "ready" } : { models: [model("vision")] });
    });
    try {
      const { artStatus, modelInfo } = artSessionDeps;
      const { state, art, open } = setup({ artStatus, modelInfo });
      open();
      state().requestArt();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(art.calls[0]?.request).toMatchObject({ reference: { characterId: ID } });
    } finally {
      queryClient.clear();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe("Use as portrait", () => {
  const signedOut: PortraitResult = { ok: false, reason: "You're signed out.", signedOut: true };

  it("uploads the candidate chosen so far, ends the run and hands the portrait to the sheet", async () => {
    const { state, art, savePortrait, onPortrait, open, paint } = setup();
    open();
    await paint(0);
    expect(await state().use()).toBe(false);
    for (const index of [0, 1]) art.push({ type: "image", index, png: candidate(index) });
    await tick();
    state().select(1);
    expect(await state().use()).toBe(true);
    expect(art.calls[0]?.signal.aborted).toBe(true);
    expect(savePortrait).toHaveBeenCalledExactlyOnceWith(
      ID,
      candidate(1),
      ORIGIN,
      expect.any(AbortSignal),
    );
    expect(onPortrait).toHaveBeenCalledExactlyOnceWith(7);
    expect(state()).toMatchObject({ characterId: null, images: [], useRun: null });
  });

  it("keeps the candidates when the upload fails, saying why", async () => {
    const { state, savePortrait, open, paint } = setup();
    open();
    await paint(4);
    const refused = { ok: false, reason: "That image is too large.", signedOut: false } as const;
    savePortrait.mockResolvedValue(refused);
    expect(await state().use()).toBe(false);
    expect(state().useRun).toEqual({ status: "failed", reason: refused.reason });
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    await state().use();
    expect(state().useRun).toEqual({ status: "failed", reason: "The upload took too long." });
    expect(state().images).toHaveLength(4);
  });

  it("waits while a rework holds the portrait", async () => {
    let locked = false;
    const { state, art, savePortrait, open, paint } = setup({ reworkLocked: () => locked });
    open();
    await paint(4);
    locked = true;
    state().requestArt();
    expect(await state().use()).toBe(false);
    await tick();
    expect(art.calls).toHaveLength(1);
    expect(savePortrait).not.toHaveBeenCalled();
  });

  it("holds the choice through a sign-in and sends it once more", async () => {
    const { state, art, savePortrait, onPortrait, open, paint } = setup();
    open();
    await paint(4);
    state().select(1);
    savePortrait.mockResolvedValueOnce(signedOut);
    expect(await state().use()).toBe(false);
    expect(state()).toMatchObject({ useRun: { status: "waiting" }, usePending: true });
    state().select(3);
    state().requestArt();
    state().resumeUse();
    state().resumeUse();
    await waitFor(() => expect(onPortrait).toHaveBeenCalledOnce());
    expect(savePortrait.mock.calls.map(([, png]) => png)).toEqual([candidate(1), candidate(1)]);
    expect(art.calls).toHaveLength(1);
  });

  it("changes nothing when the answer comes after the sheet was left", async () => {
    const { state, savePortrait, onPortrait, open, paint } = setup();
    open();
    await paint(4);
    const upload = Promise.withResolvers<PortraitResult>();
    savePortrait.mockReturnValue(upload.promise);
    const using = state().use();
    state().clear();
    upload.resolve({ ok: true, version: 8 });
    expect(await using).toBe(false);
    expect(onPortrait).not.toHaveBeenCalled();
    expect(state().useRun).toBeNull();
  });
});
