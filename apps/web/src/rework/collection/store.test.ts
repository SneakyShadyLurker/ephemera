import {
  CARD_LIMITS,
  type CharacterPatch,
  type CharacterSummary,
  type ReworkCard,
  type ReworkEvent,
  type ReworkRequest,
  type StoredCharacter,
} from "@ephemera/core";
import { describe, expect, it, vi } from "vitest";
import type { SaveResult } from "../../sheet/saving.ts";
import { createIdentity } from "../../signin/identity.ts";
import { RENEWAL_MESSAGE } from "../../signin/renewal.ts";
import { createSignIn, RENEWAL_PASS_MS, SignedOut } from "../../signin/signin.ts";
import { controlled, tick } from "../../testing.ts";
import {
  appliedTotals,
  type CardFailure,
  type CardState,
  canApply,
  cardFailure,
  cardState,
  createCollectionStore,
  followSignIn,
  type GalleryFilter,
  heldCount,
  inFlight,
  maySend,
  remaining,
  totals,
} from "./store.ts";

const NO_FILTER: GalleryFilter = { query: "", tags: [], order: "recent" };

const card = (name: string, change: Partial<ReworkCard> = {}): ReworkCard => ({
  name,
  description: `${name} is 24.`,
  firstMessage: `${name} looks up.`,
  alternateGreetings: [],
  creatorNotes: "Calm.",
  tags: ["drama"],
  characterNote: null,
  lorebook: null,
  ...change,
});

const summary = (id: string, name: string, extra: Partial<CharacterSummary> = {}) => ({
  id,
  name,
  nickname: "",
  creator: "",
  tags: [],
  pitch: "",
  story: null,
  portrait: null,
  updatedAt: 0,
  ...extra,
});

/** The stored character as the API answers it, from the card's rework view. */
const storedOf = (
  id: string,
  { characterNote: _note, lorebook: _book, ...rest }: ReworkCard,
  revision: number,
): StoredCharacter => ({
  id,
  portrait: null,
  revision,
  createdAt: 0,
  updatedAt: 0,
  card: { ...rest, nickname: "", creator: "", characterVersion: "" },
});

const block = (field: string, find: string, replace: string) =>
  `<change>\n<field>${field}</field>\n<why>Placeholder reason.</why>\n<find>${find}</find>\n<replace>${replace}</replace>\n</change>\n`;
const SUMMARY = "<summary>Placeholder summary.</summary>";
const aged = (name: string) => block("description", `${name} is 24`, `${name} is 34`);

type Saved = SaveResult<{ revision: number }>;

/** Lets every fetch, stream and placement settle. */
const settle = async () => {
  for (let turn = 0; turn < 3; turn += 1) await tick();
};

/** A collection of characters whose id is their name; every GET, stream and save is answered by hand. */
function setup(names: string[], signedIn?: () => boolean) {
  const db = new Map(names.map((name) => [name, { card: card(name), revision: 1 }]));
  const fetches: {
    id: string;
    signal: AbortSignal;
    resolve: (stored: StoredCharacter | null) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const saves: {
    id: string;
    patch: CharacterPatch;
    revision: number;
    resolve: (result: Saved) => void;
  }[] = [];
  const streams = controlled<ReworkEvent>();
  const signed = { now: true };
  const store = createCollectionStore({
    fetchCard: (id, signal) =>
      new Promise((resolve, reject) => fetches.push({ id, signal, resolve, reject })),
    streamRework: streams.open,
    saveCharacter: (id, patch, revision) =>
      new Promise((resolve) => saves.push({ id, patch, revision, resolve })),
    refresh: () => {},
    signedIn: signedIn ?? (() => signed.now),
    writing: () => {},
  });
  const start = () => {
    store.getState().setRequest("Make them older.");
    return store.getState().start({
      characters: names.map((name) => summary(name, name)),
      filter: NO_FILTER,
      model: "model-a",
      reasoning: "high",
    });
  };
  /** Answers the card's latest GET with what the fake server holds. */
  const serve = async (id: string) => {
    const entry = db.get(id);
    fetches
      .findLast((fetch) => fetch.id === id)
      ?.resolve(entry === undefined ? null : storedOf(id, entry.card, entry.revision));
    await settle();
  };
  const streamOf = (id: string) =>
    streams.calls.findLast((call) => (call.request as ReworkRequest).characterId === id);
  /** Answers the card's latest stream whole. */
  const answer = async (id: string, text: string) => {
    streamOf(id)?.push({ type: "delta", text });
    streamOf(id)?.push({ type: "result", problems: [] });
    await settle();
  };
  /** Answers the latest save and lets the next one go out. */
  const saved = async (result: Saved) => {
    saves.at(-1)?.resolve(result);
    await settle();
  };
  const rowOf = (id: string) => store.getState().cards.find((row) => row.id === id);
  const fetched = () => fetches.map((fetch) => fetch.id);
  return {
    store,
    db,
    fetches,
    fetched,
    saves,
    saved,
    streams,
    signed,
    start,
    serve,
    streamOf,
    answer,
    rowOf,
  };
}

/** A run of `names` with every card under review, each with its age changed. */
async function reviewed(names: string[]) {
  const context = setup(names);
  context.start();
  for (const name of names) {
    await context.serve(name);
    await context.answer(name, `${aged(name)}${SUMMARY}`);
  }
  expect(context.store.getState().phase).toBe("review");
  return context;
}

const ok = (revision: number): Saved => ({ ok: true, saved: { revision } });
const failed = (reason: "gone" | "unreachable"): Saved => ({ ok: false, reason });

describe("collection rework: the run", () => {
  it("reads three cards at a time, each once, and sends each its own precise request", async () => {
    const names = ["Ada", "Bea", "Cy", "Dee", "Eve"];
    const { store, start, fetched, serve, answer, streamOf, streams } = setup(names);
    start();
    expect(fetched()).toEqual(["Ada", "Bea", "Cy"]);
    await serve("Cy");
    await answer("Cy", SUMMARY);
    expect(fetched()).toEqual(["Ada", "Bea", "Cy", "Dee"]);
    for (const name of ["Bea", "Dee", "Eve", "Ada"]) {
      expect(inFlight(store.getState())).toBeLessThanOrEqual(3);
      await serve(name);
      await answer(name, SUMMARY);
    }
    expect(streamOf("Ada")?.request).toEqual({
      cacheKey: expect.any(String),
      characterId: "Ada",
      model: "model-a",
      reasoning: "high",
      request: "Make them older.",
      portrait: false,
      precise: true,
      card: card("Ada"),
    });
    expect(streams.calls).toHaveLength(5);
    expect(store.getState().phase).toBe("review");
    expect(store.getState().cards.map((row) => row.name)).toEqual(names);
  });

  it("targets the characters the gallery shows, or all of them", () => {
    const { store } = setup([]);
    const start = (filter: GalleryFilter) =>
      store.getState().start({
        characters: [
          summary("z", "Zed", { tags: ["hero"] }),
          summary("a1", "Ada", { creator: "Bo" }),
          summary("a2", "Ada", { creator: "Cy", tags: ["hero"] }),
        ],
        filter,
        model: "model-a",
        reasoning: "high",
      });
    const hero: GalleryFilter = { ...NO_FILTER, tags: ["hero"] };
    expect(start(hero)).toBe(false);
    store.getState().setRequest("Older.");
    start(hero);
    expect(store.getState().cards.map((row) => [row.id, row.caption])).toEqual([
      ["a2", "Cy"],
      ["z", ""],
    ]);
    store.getState().discard();
    store.getState().setScope("all");
    start(hero);
    expect(store.getState().cards).toHaveLength(3);
  });

  it("says how each card ended, and reads again only those another try can help", async () => {
    const outcomes: [name: string, state: CardState, failure: CardFailure | null][] = [
      ["Changed", "changed", null],
      ["Cut", "failed", "stream"],
      ["Gone", "failed", "not_found"],
      ["Legacy", "failed", "invalid_card"],
      ["Long", "failed", "too_large"],
      ["Outage", "failed", "unavailable"],
      ["Unchanged", "unchanged", null],
      ["Unplaced", "failed", "unplaced"],
    ];
    const context = setup(outcomes.map(([name]) => name));
    const { store, db, fetches, streams, serve, answer, streamOf } = context;
    db.delete("Gone");
    db.set("Legacy", {
      card: card("Legacy", { description: "x".repeat(CARD_LIMITS.textLength + 1) }),
      revision: 1,
    });
    context.start();
    await serve("Changed");
    await answer("Changed", `${aged("Changed")}${SUMMARY}`);
    await serve("Cut");
    streamOf("Cut")?.finish();
    await serve("Gone");
    await serve("Legacy");
    await serve("Long");
    streamOf("Long")?.push({ type: "error", code: "too_large" });
    await settle();
    fetches.findLast((fetch) => fetch.id === "Outage")?.reject(new Error("unavailable"));
    await serve("Unchanged");
    await answer("Unchanged", SUMMARY);
    await serve("Unplaced");
    await answer("Unplaced", `${block("description", "not in the card", "x")}${SUMMARY}`);

    expect(store.getState().phase).toBe("review");
    expect(
      store.getState().cards.map((row) => [row.name, cardState(row), cardFailure(row)]),
    ).toEqual(outcomes);
    // The card outside the schema and the deleted one never reached the model.
    expect(streams.calls).toHaveLength(5);
    expect(remaining(store.getState()).map((row) => row.name)).toEqual(["Cut", "Outage"]);
  });

  it("a provider-wide error stops the queue until its cooldown ends", async () => {
    const context = setup(["Ada", "Bea", "Cy", "Dee"]);
    const { store, streams, fetched, serve, answer, streamOf } = context;
    context.start();
    await serve("Ada");
    await serve("Bea");
    streamOf("Ada")?.push({ type: "error", code: "upstream_busy", retryAfterS: 15 });
    await settle();
    // The card already with the model finishes; the one being read is not sent.
    await serve("Cy");
    await answer("Bea", `${aged("Bea")}${SUMMARY}`);
    expect(streams.calls).toHaveLength(2);
    expect(fetched()).toHaveLength(3);
    expect(store.getState().phase).toBe("review");
    expect(remaining(store.getState()).map((row) => row.name)).toEqual(["Ada", "Cy", "Dee"]);

    store.getState().reworkRemaining();
    expect(store.getState().phase).toBe("review");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16_000);
    store.getState().reworkRemaining();
    clock.mockRestore();
    expect(fetched().slice(3)).toEqual(["Ada", "Cy", "Dee"]);
    expect(context.rowOf("Bea")?.run?.accepted).toBe(1);
  });

  it("Stop keeps what arrived; a rerun reads the card fresh and ignores the old stream", async () => {
    const context = setup(["Ada", "Bea", "Cy", "Dee"]);
    const { store, db, fetches, saves, serve, answer, streamOf } = context;
    context.start();
    await serve("Ada");
    const old = streamOf("Ada");
    old?.push({ type: "delta", text: aged("Ada") });
    await settle();
    store.getState().stop();
    expect(old?.signal.aborted).toBe(true);
    expect(fetches[1]?.signal.aborted).toBe(true);
    await serve("Bea");
    expect(store.getState().cards.map(cardState)).toEqual([
      "changed",
      "waiting",
      "waiting",
      "waiting",
    ]);
    expect(remaining(store.getState())).toHaveLength(4);

    // Edited elsewhere meanwhile.
    db.set("Ada", { card: card("Ada", { creatorNotes: "Quiet." }), revision: 7 });
    store.getState().reworkRemaining();
    await serve("Ada");
    old?.push({ type: "delta", text: block("firstMessage", "Ada looks", "Ada glances") });
    await answer("Ada", `${block("creatorNotes", "Quiet.", "Dry.")}${SUMMARY}`);
    store.getState().stop();
    store.getState().apply();
    expect(saves).toMatchObject([{ id: "Ada", patch: { creatorNotes: "Dry." }, revision: 7 }]);
  });

  it("Discard drops the run and keeps the request; late answers change and start nothing", async () => {
    const context = setup(["Ada", "Bea", "Cy", "Dee"]);
    const { store, fetched, streams, serve, answer } = context;
    context.start();
    await serve("Ada");
    store.getState().discard();
    await serve("Bea");
    await answer("Ada", `${aged("Ada")}${SUMMARY}`);
    expect(store.getState()).toMatchObject({
      phase: "composing",
      cards: [],
      request: "Make them older.",
    });
    expect(fetched()).toHaveLength(3);
    expect(streams.calls).toHaveLength(1);
    store.getState().clear();
    expect(store.getState().request).toBe("");
  });
});

describe("collection rework: the sign-in", () => {
  it("holds the cards a sign-out refused and sends them again on renewal", async () => {
    const context = setup(["Ada", "Bea", "Cy", "Dee"]);
    const { store, signed, fetches, fetched, streams, serve, streamOf } = context;
    context.start();
    await serve("Bea");
    signed.now = false;
    fetches[0]?.reject(new SignedOut());
    streamOf("Bea")?.finish(new SignedOut());
    await serve("Cy");
    await context.answer("Cy", SUMMARY);
    expect(heldCount(store.getState())).toBe(2);
    expect(fetched()).toEqual(["Ada", "Bea", "Cy"]);
    signed.now = true;
    store.getState().resume();
    await settle();
    expect(fetched()).toEqual(["Ada", "Bea", "Cy", "Ada", "Dee"]);
    expect(streams.calls.at(-1)?.request).toEqual(streams.calls[0]?.request);
  });

  it("ends a card whose read an old sign-in refuses twice, so the run can finish", async () => {
    const { store, start, fetches } = setup(["Ada"]);
    start();
    for (const at of [0, 1]) {
      fetches[at]?.reject(new SignedOut(true));
      await settle();
    }
    expect(fetches).toHaveLength(2);
    expect(store.getState().phase).toBe("review");
    expect(remaining(store.getState())).toHaveLength(1);
  });

  it("starts a run submitted signed out once the renewal's saves have ended", async () => {
    let renew: (data: unknown) => void = () => {};
    const signIn = createSignIn({
      open: () => {},
      channel: () => ({
        listen: (handler) => {
          renew = handler;
        },
        close: () => {},
      }),
      identity: createIdentity(
        () => undefined,
        () => {},
      ),
    });
    const saves = Promise.withResolvers<void>();
    signIn.onRenewed(() => saves.promise);
    const { store, start, fetched } = setup(["Ada"], maySend(signIn));
    followSignIn(store, signIn);
    signIn.signedOut();
    expect(start()).toBe(true);
    vi.useFakeTimers();
    try {
      renew(RENEWAL_MESSAGE);
      // Signed in, with a save still under way that may change what a card reads.
      await vi.advanceTimersByTimeAsync(RENEWAL_PASS_MS);
      expect(signIn.store.getState().phase).toBe("renewed");
      expect(fetched()).toEqual([]);
      saves.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(fetched()).toEqual(["Ada"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("collection rework: Apply and Undo", () => {
  it("writes exactly the accepted changes it counts", async () => {
    const { store, start, serve, answer, rowOf, saves, saved } = setup(["Ada", "Bea"]);
    start();
    await serve("Ada");
    await answer("Ada", `${aged("Ada")}${block("creatorNotes", "Calm.", "Dry.")}${SUMMARY}`);
    await serve("Bea");
    await answer("Bea", `${aged("Bea")}${SUMMARY}`);
    rowOf("Bea")?.store?.getState().reject(0);
    rowOf("Ada")?.store?.getState().reject(0);
    expect(totals(store.getState())).toEqual({ changes: 1, characters: 1, rejected: 2 });
    rowOf("Ada")?.store?.getState().reject(1);
    expect(canApply(store.getState())).toBe(false);
    rowOf("Ada")?.store?.getState().accept(1);
    store.getState().apply();
    await saved(ok(2));
    expect(saves).toMatchObject([{ id: "Ada", patch: { creatorNotes: "Dry." }, revision: 1 }]);
    expect(store.getState().phase).toBe("applied");
  });

  it("writes nothing when one card's selection breaks a field, and opens that card", async () => {
    const description = `Head. ${"x".repeat(CARD_LIMITS.textLength - 12)} Tail.`;
    const { store, db, start, serve, answer, rowOf, saves } = setup(["Ada", "Bea"]);
    db.set("Bea", { card: card("Bea", { description }), revision: 1 });
    start();
    await serve("Ada");
    await answer("Ada", `${aged("Ada")}${SUMMARY}`);
    await serve("Bea");
    await answer(
      "Bea",
      `${block("description", "Head. ", "")}${block("description", " Tail.", " Tails, end.")}${SUMMARY}`,
    );
    rowOf("Bea")?.store?.getState().reject(0);
    expect(store.getState().apply()).toEqual({
      ids: ["Bea"],
      field: "Description",
      kind: "too_long",
    });
    expect(store.getState()).toMatchObject({ phase: "review", open: ["Bea"] });
    expect(saves).toHaveLength(0);
  });

  it("saves one card at a time; Try again and Undo write only the cards they concern", async () => {
    const { store, saves, saved } = await reviewed(["Ada", "Bea", "Cy", "Dee"]);
    const sent = (from: number) => saves.slice(from).map(({ id, revision }) => [id, revision]);
    store.getState().apply();
    await settle();
    expect(saves).toHaveLength(1);
    await saved(ok(2));
    // Another tab made the same edit first: the server answers with its row, not our write.
    await saved(ok(3));
    await saved(failed("gone"));
    await saved(failed("unreachable"));
    expect(store.getState().cards.map((row) => row.save?.outcome)).toEqual([
      "saved",
      "conflict",
      "gone",
      "unreachable",
    ]);

    store.getState().retry();
    await saved(ok(2));
    expect(sent(4)).toEqual([["Dee", 1]]);

    store.getState().undo();
    await saved(ok(3));
    await saved(failed("unreachable"));
    expect(saves.slice(5)).toMatchObject([
      { id: "Ada", patch: { description: "Ada is 24." }, revision: 2 },
      { id: "Dee", patch: { description: "Dee is 24." }, revision: 2 },
    ]);
    expect(appliedTotals(store.getState())).toMatchObject({ restored: 1, undoable: 1 });
    store.getState().undo();
    await settle();
    expect(sent(7)).toEqual([["Dee", 2]]);
  });

  it("clearing during a write pass starts no further write", async () => {
    const { store, saves, saved } = await reviewed(["Ada", "Bea"]);
    store.getState().apply();
    store.getState().clear();
    await saved(ok(2));
    expect(saves).toHaveLength(1);
    expect(store.getState()).toMatchObject({ phase: "composing", cards: [] });
  });
});
