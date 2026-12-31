import type { ArtStreamEvent, CreatorArtStatus, CreatorKind } from "@ephemera/core";
import { expect, it } from "vitest";
import { createStore } from "zustand/vanilla";
import { SignedOut } from "../signin/signin.ts";
import { controlled, tick } from "../testing.ts";
import {
  ART_EMPTY,
  type ArtSliceDeps,
  type ArtSliceState,
  createArtSlice,
  type StreamArt,
} from "./art-slice.ts";

/** A bare art session over a stream driven by hand. */
function setup(deps: Partial<ArtSliceDeps> = {}, kind: CreatorKind = "subject") {
  const art = controlled<ArtStreamEvent>();
  const store = createStore<ArtSliceState>()((set, get) => ({
    epoch: 0,
    ...ART_EMPTY,
    ...createArtSlice(set, get, {
      streamArt: art.open as StreamArt,
      artStatus: async () => ({ state: "ready" }),
      subject: () => ({ kind, source: "Notes", model: "model-a", reasoning: "xhigh" }),
      locked: () => false,
      register: () => () => {},
      ...deps,
    }),
  }));
  const state = () => store.getState();
  const run = async () => {
    state().requestArt();
    await tick();
  };
  /** The images for these places arrive: `index` more than 1 byte long. */
  const arrive = async (...places: number[]) => {
    for (const index of places) art.push({ type: "image", index, png: new Uint8Array(index + 1) });
    await tick();
  };
  const places = () => state().images.map((image) => image?.length ?? null);
  return { state, art, run, arrive, places };
}

it("puts each portrait in its place, choosing the first to arrive and then the owner's", async () => {
  const { state, art, run, arrive, places } = setup();
  await run();
  await arrive(2, 0);
  expect(places()).toEqual([1, null, 3, null]);
  expect(state()).toMatchObject({ selected: 2, art: { status: "running", arrived: 2 } });
  state().select(3);
  expect(state().selected).toBe(2);
  state().select(0);
  await arrive(3, 1);
  art.push({ type: "done" });
  await tick();
  expect(places()).toEqual([1, 2, 3, 4]);
  expect(state()).toMatchObject({ selected: 0, art: { status: "complete" } });
});

it.each<[string, ArtStreamEvent | null]>([
  ["paints a place twice", { type: "image", index: 0, png: new Uint8Array(9) }],
  ["says done too early", { type: "done" }],
  ["breaks off", null],
])("fails a run that %s, keeping what arrived", async (_, event) => {
  const { state, art, run, arrive, places } = setup();
  await run();
  await arrive(0, 1);
  if (event !== null) art.push(event);
  art.finish();
  await tick();
  expect(state().art).toEqual({ status: "failed", code: "stream", arrived: 2 });
  expect(places()).toEqual([1, 2, null, null]);
});

it("keeps the batch on show through a stopped and a failed run, until a new portrait arrives", async () => {
  const { state, art, run, arrive, places } = setup();
  await run();
  await arrive(0, 1);
  state().select(1);
  state().stopArt();
  expect(art.calls[0]?.signal.aborted).toBe(true);
  await arrive(2);
  expect(state()).toMatchObject({ art: { status: "stopped", arrived: 2 }, selected: 1 });

  await run();
  art.push({ type: "error", code: "comfyui" });
  await tick();
  expect(state()).toMatchObject({ art: { status: "failed", code: "comfyui" }, selected: 1 });
  expect(places()).toEqual([1, 2, null, null]);

  const { batch } = state();
  await run();
  await arrive(3);
  expect(places()).toEqual([null, null, null, 4]);
  expect(state().selected).toBe(3);
  expect(state().batch).not.toBe(batch);
});

it.each([
  ["subject", { composition: "diptych", look: "film" }],
  ["group", { look: "film" }],
  ["scenario", {}],
] as const)("sends a %s's choices as they were when it started", async (kind, choices) => {
  const status = Promise.withResolvers<CreatorArtStatus>();
  const reasoning = ["low", "high"] as const;
  const { state, art, run } = setup(
    {
      artStatus: () => status.promise,
      modelInfo: async (id) => ({
        id,
        contextWindow: null,
        outputLimit: null,
        images: null,
        reasoning: [...reasoning],
      }),
    },
    kind,
  );
  state().setArtModel("model-b");
  state().setArtComposition("diptych");
  state().setArtLook("film");
  state().setArtDirection("  At dusk \n");
  await run();
  state().setArtComposition("regular");
  state().setArtLook("auto");
  status.resolve({ state: "ready" });
  await tick();
  expect(art.calls[0]?.request).toEqual({
    cacheKey: expect.any(String),
    kind,
    ...choices,
    model: "model-b",
    // The card's effort, as far as this model offers it.
    reasoning: "high",
    source: "Notes",
    direction: "At dusk",
    workflow: expect.any(String),
  });
});

it("asks for nothing while ComfyUI is not ready, and says why", async () => {
  const { state, art, run } = setup({ artStatus: async () => ({ state: "off" }) });
  await run();
  expect(state().art).toEqual({ status: "skipped", reason: "off" });
  expect(art.calls).toHaveLength(0);
});

it("never resumes a run that Stop ended while it waited for the sign-in", async () => {
  const { state, art, run } = setup({ artStatus: () => Promise.reject(new SignedOut()) });
  await run();
  expect(state()).toMatchObject({ artPending: true, art: { status: "waiting" } });
  state().stopArt();
  state().resumeArt();
  await tick();
  expect(state()).toMatchObject({ artPending: false, art: { status: "stopped" } });
  expect(art.calls).toHaveLength(0);
});
