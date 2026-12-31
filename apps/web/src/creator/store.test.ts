import type { ArtStreamEvent, CreatorCardEvent, PortraitOrigin } from "@ephemera/core";
import { describe, expect, it, vi } from "vitest";
import { SignedOut } from "../signin/signin.ts";
import { controlled, tick, waitFor } from "../testing.ts";
import type { StreamArt } from "./art-slice.ts";
import { keepAndLeave } from "./keep.ts";
import {
  type CreatorDeps,
  createCreatorStore,
  hasUnsavedCard,
  type StreamCard,
  withoutPortraitYet,
} from "./store.ts";

const ANSWER = [
  "<name>Ada Reed</name>",
  "<description><ada_reed><backgroundstory>Grew up in Testtown.</backgroundstory>",
  "<appearance>Tall.</appearance><personality>Calm.</personality>",
  "<vocabulary>Short.</vocabulary></ada_reed></description>",
  "<firstMessage>Location: a lighthouse, dusk.\nAda looks up.</firstMessage>",
  "<creatorNotes>A pitch.</creatorNotes>",
].join("\n");
const VALID: CreatorCardEvent = { type: "result", validation: { ok: true }, tokens: [] };
const ORIGIN: PortraitOrigin = { workflow: "moss-second", family: "moss", models: ["m"] };
/** Portrait `index`, told apart by its length. */
const portrait = (index: number) => new Uint8Array(index + 1);

function setup(deps: Partial<CreatorDeps> = {}) {
  const card = controlled<CreatorCardEvent>();
  const art = controlled<ArtStreamEvent>();
  const saveCard = vi.fn<CreatorDeps["saveCard"]>(async () => ({ ok: true }));
  const savePortrait = vi.fn<CreatorDeps["savePortrait"]>(async () => ({ ok: true, version: 1 }));
  const store = createCreatorStore({
    streamBrainstorm: async () => (async function* () {})(),
    streamCard: card.open as StreamCard,
    streamArt: art.open as StreamArt,
    artStatus: async () => ({ state: "ready" }),
    workflow: () => "moss-second",
    saveCard,
    savePortrait,
    ...deps,
  });
  const state = () => store.getState();
  const create = async () => {
    state().choose("subject");
    state().setDescription("A lighthouse keeper");
    state().create("model-a", "high", null);
    await tick();
  };
  /** The latest card arrives whole. */
  const write = () => {
    card.push({ type: "delta", text: ANSWER });
    card.push(VALID);
    card.finish();
  };
  /** A complete card whose run has painted `count` portraits; all four end it. */
  const paint = async (count: number) => {
    await create();
    write();
    await waitFor(() => expect(art.calls).toHaveLength(1));
    art.push({ type: "origin", origin: ORIGIN });
    for (let index = 0; index < count; index++)
      art.push({ type: "image", index, png: portrait(index) });
    if (count === 4) art.push({ type: "done" });
    await tick();
  };
  return { store, state, card, art, saveCard, savePortrait, create, write, paint };
}

describe("writing a card", () => {
  it("streams it, then asks for its art with the image prompt model and workflow in use", async () => {
    const { state, card, art, create, write } = setup({ imagePromptModel: () => "model-b" });
    await create();
    expect(card.calls[0]?.request).toEqual({
      cacheKey: expect.any(String),
      kind: "subject",
      description: "A lighthouse keeper",
      model: "model-a",
      reasoning: "high",
    });
    card.push({ type: "thinking" });
    await tick();
    expect(state().card).toMatchObject({ status: "writing", thinking: true, answer: "" });
    write();
    await waitFor(() => expect(art.calls).toHaveLength(1));
    expect(state().card).toMatchObject({ status: "complete", answer: ANSWER });
    expect(art.calls[0]?.request).toMatchObject({
      kind: "subject",
      model: "model-b",
      reasoning: "high",
      workflow: "moss-second",
      source: expect.stringContaining("<appearance>\nTall.\n</appearance>"),
    });
  });

  it.each<CreatorCardEvent>([
    { type: "retry", problems: [{ code: "missing", section: "name" }] },
    { type: "reset" },
  ])("drops the first draft on $type", async (event) => {
    const { state, card, create, write } = setup();
    await create();
    card.push({ type: "delta", text: "Rejected draft" });
    card.push(event);
    await tick();
    expect(state().card).toMatchObject({ status: "writing", answer: "" });
    write();
    await waitFor(() => expect(state().card).toMatchObject({ status: "complete", answer: ANSWER }));
  });

  const missing = [{ code: "missing" as const, section: "name" as const }];
  it.each<[string, CreatorCardEvent | null, object]>([
    ["is cut", { type: "error", code: "cut" }, { status: "failed", failure: "cut", answer: "Ada" }],
    ["is refused", { type: "error", code: "filtered" }, { failure: "filtered", answer: "" }],
    ["breaks off", null, { status: "failed", failure: "stream", answer: "Ada" }],
    [
      "lacks a part",
      { type: "result", validation: { ok: false, problems: missing }, tokens: [] },
      { status: "invalid", problems: missing, answer: "Ada" },
    ],
  ])("says how one ended that %s, and paints nothing", async (_, event, ended) => {
    const { state, card, art, create } = setup();
    await create();
    card.push({ type: "delta", text: "Ada" });
    if (event !== null) card.push(event);
    card.finish();
    await tick();
    expect(state().card).toMatchObject(ended);
    expect(art.calls).toHaveLength(0);
  });

  it("keeps what was written on Stop, and nothing that comes later", async () => {
    const { state, card, create } = setup();
    await create();
    card.push({ type: "delta", text: "<name>Ada" });
    await tick();
    state().stop();
    expect(card.calls[0]?.signal.aborted).toBe(true);
    card.push({ type: "delta", text: " Reed" });
    await tick();
    expect(state().card).toMatchObject({ status: "stopped", answer: "<name>Ada" });
    expect(hasUnsavedCard(state())).toBe(true);
  });

  it("rewrites with the same request and choices, dropping the old card, its art and direction", async () => {
    const { state, card, art, paint } = setup();
    state().setArtComposition("diptych");
    state().setArtLook("film");
    await paint(1);
    state().setArtDirection("At dusk");
    state().rewrite();
    await tick();
    expect(card.calls[1]?.request).toEqual(card.calls[0]?.request);
    expect(state()).toMatchObject({
      card: { status: "writing", answer: "" },
      art: null,
      images: [],
      artDirection: "",
      artComposition: "diptych",
      artLook: "film",
    });
    expect(art.calls[0]?.signal.aborted).toBe(true);
    art.push({ type: "image", index: 1, png: portrait(1) });
    await tick();
    expect(state().images).toEqual([]);
  });

  it("drops the card and its late results on the way back, keeping the description", async () => {
    const { state, card, art, create } = setup();
    await create();
    state().returnToDescription();
    card.push({ type: "delta", text: ANSWER });
    card.push(VALID);
    await tick();
    expect(state()).toMatchObject({
      stage: "describe",
      description: "A lighthouse keeper",
      card: null,
    });
    expect(art.calls).toHaveLength(0);
    state().clear();
    expect(state()).toMatchObject({ stage: "choose", kind: null, description: "" });
  });

  it("offers a diptych to a Subject and a look to anyone but a Scenario", () => {
    const { state } = setup();
    state().setArtComposition("diptych");
    state().setArtLook("film");
    state().choose("group");
    expect(state()).toMatchObject({ artComposition: "regular", artLook: "film" });
    state().choose("scenario");
    expect(state().artLook).toBe("auto");
  });
});

describe("Keep", () => {
  it("saves the card and the portrait chosen so far, ending the rest of the run", async () => {
    const { state, art, saveCard, savePortrait, paint } = setup();
    await paint(0);
    expect(withoutPortraitYet(state())).toBe(true);
    for (const index of [0, 1]) art.push({ type: "image", index, png: portrait(index) });
    await tick();
    expect(withoutPortraitYet(state())).toBe(false);
    state().select(1);
    const kept = state().keep();
    // While it saves, nothing else changes the card.
    state().rewrite();
    state().discard();
    expect(state().card?.status).toBe("complete");
    expect(art.calls[0]?.signal.aborted).toBe(true);
    expect(await kept).toBe(true);
    const [id, fields] = saveCard.mock.calls[0] ?? [];
    expect(fields).toMatchObject({ name: "Ada Reed", tags: ["Subject"] });
    expect(savePortrait).toHaveBeenCalledExactlyOnceWith(
      id,
      portrait(1),
      ORIGIN,
      expect.any(AbortSignal),
    );
    expect(state().keepRun).toMatchObject({ status: "kept", portrait: 1 });
  });

  it("retries a card that was not saved under the same id, with the portrait chosen now", async () => {
    const { state, saveCard, savePortrait, paint } = setup();
    await paint(4);
    saveCard.mockResolvedValueOnce({ ok: false, reason: "unreachable" });
    expect(await state().keep()).toBe(false);
    expect(state().keepRun).toMatchObject({ saved: false, failure: { step: "card" } });
    expect(savePortrait).not.toHaveBeenCalled();
    state().select(3);
    expect(await state().keep()).toBe(true);
    const [first, second] = saveCard.mock.calls.map(([id]) => id);
    expect(second).toBe(first);
    expect(savePortrait.mock.calls[0]?.slice(0, 2)).toEqual([first, portrait(3)]);
  });

  it.each<[string, CreatorDeps["savePortrait"]]>([
    ["is refused", async () => ({ ok: false, reason: "That image could not be read." })],
    ["breaks off", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["never answers", () => new Promise(() => {})],
  ])("keeps the card when the portrait's upload %s, and retries that alone", async (_, upload) => {
    const { state, saveCard, savePortrait, paint } = setup({ portraitTimeoutMs: 20 });
    await paint(4);
    savePortrait.mockImplementationOnce(upload);
    expect(await state().keep()).toBe(false);
    expect(state().keepRun).toMatchObject({ saved: true, failure: { step: "portrait" } });
    expect(hasUnsavedCard(state())).toBe(false);
    expect(await state().keep()).toBe(true);
    expect(saveCard).toHaveBeenCalledOnce();
    expect(savePortrait).toHaveBeenCalledTimes(2);
  });

  it("neither navigates nor empties new work when the owner left while it finished", async () => {
    const { store, state, paint } = setup();
    await paint(4);
    const settled = Promise.withResolvers<void>();
    const leave = vi.fn(async () => {});
    const keeping = keepAndLeave(store, { settle: () => settled.promise, leave });
    await waitFor(() => expect(state().keepRun?.status).toBe("kept"));
    state().returnToDescription();
    state().setDescription("Another keeper");
    settled.resolve();
    await keeping;
    expect(leave).not.toHaveBeenCalled();
    expect(state().description).toBe("Another keeper");
  });
});

describe("a request the sign-in refused", () => {
  /** Refuses its first call. */
  const refusing = <Args extends unknown[], T>(answer: (...args: Args) => Promise<T>) =>
    vi.fn(answer).mockRejectedValueOnce(new SignedOut());

  it("waits as the card, and goes out once when resumed", async () => {
    const card = controlled<CreatorCardEvent>();
    const streamCard = refusing(card.open);
    const { state, create } = setup({ streamCard: streamCard as StreamCard });
    await create();
    expect(state()).toMatchObject({ pending: "card", card: { status: "waiting" } });
    state().resume();
    state().resume();
    await tick();
    expect(state()).toMatchObject({ pending: null, card: { status: "writing" } });
    expect(streamCard).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Partial<CreatorDeps>]>([
    ["status", { artStatus: refusing(async () => ({ state: "ready" }) as const) }],
    ["model", { modelInfo: refusing(async () => undefined) }],
  ])("waits as the art when its %s was asked", async (_, deps) => {
    const { state, art, create, write } = setup(deps);
    await create();
    write();
    await waitFor(() => expect(state()).toMatchObject({ pending: "art" }));
    expect(art.calls).toHaveLength(0);
    state().resume();
    await waitFor(() => expect(art.calls).toHaveLength(1));
    expect(state().pending).toBeNull();
  });

  it("never goes out after the card was left", async () => {
    const streamCard = vi.fn().mockRejectedValue(new SignedOut());
    const { state, create } = setup({ streamCard });
    await create();
    state().returnToDescription();
    state().resume();
    await tick();
    expect(streamCard).toHaveBeenCalledOnce();
  });
});
