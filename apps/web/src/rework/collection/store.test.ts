import {
  CARD_LIMITS,
  type CharacterPatch,
  type CharacterSummary,
  type ReworkCard,
  type ReworkEvent,
  type ReworkProblem,
  type ReworkRequest,
  type StoredCharacter,
} from "@ephemera/core";
import { describe, expect, it, vi } from "vitest";
import type { SaveResult } from "../../sheet/saving.ts";
import { createIdentity } from "../../signin/identity.ts";
import { RENEWAL_MESSAGE } from "../../signin/renewal.ts";
import { createSignIn, RENEWAL_PASS_MS, SignedOut } from "../../signin/signin.ts";
import { controlled, tick } from "../../testing.ts";
import { ReworkRefused } from "../store.ts";
import { dockLine, dockView } from "./copy.ts";
import {
  appliedTotals,
  type CardFailure,
  type CardState,
  COLLECTION_PARALLEL,
  canApply,
  cardFailure,
  cardState,
  createCollectionStore,
  emptyResult,
  followSignIn,
  type GalleryFilter,
  heldCount,
  inFlight,
  maySend,
  remaining,
  totals,
} from "./store.ts";

const NAMES = ["Ada", "Bea", "Cy", "Dee", "Eve", "Fay", "Gus"];
const NO_FILTER: GalleryFilter = { query: "", tags: [], order: "recent" };

const card = (name: string, change: Partial<ReworkCard> = {}): ReworkCard => ({
  name,
  description: `${name} is 24.`,
  firstMessage: `${name} looks up.`,
  alternateGreetings: ["Rain.", "Sun."],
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
const storedOf = (id: string, { characterNote, lorebook, ...rest }: ReworkCard, revision: number) =>
  ({
    id,
    portrait: null,
    revision,
    createdAt: 0,
    updatedAt: 0,
    card: {
      ...rest,
      nickname: "",
      creator: "",
      characterVersion: "",
      ...(characterNote === null ? {} : { characterNote }),
      ...(lorebook === null ? {} : { lorebook }),
    },
  }) satisfies StoredCharacter;

const block = (field: string, find: string, replace: string) =>
  `<change>\n<field>${field}</field>\n<why>Placeholder reason.</why>\n<find>${find}</find>\n<replace>${replace}</replace>\n</change>\n`;
const SUMMARY = "<summary>Placeholder summary.</summary>";
const older = (name: string) =>
  `${block("description", `${name} is 24`, `${name} is 34`)}${SUMMARY}`;

type Saved = SaveResult<{ revision: number }>;

function setup(names: string[] = NAMES, list?: CharacterSummary[], signedIn?: () => boolean) {
  const characters = list ?? names.map((name, index) => summary(`id-${index}`, name));
  const db = new Map<string, { card: ReworkCard; revision: number }>(
    characters.map((character) => [character.id, { card: card(character.name), revision: 1 }]),
  );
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
  const writing: boolean[] = [];
  const refreshed: string[] = [];
  const store = createCollectionStore({
    fetchCard: (id, signal) =>
      new Promise((resolve, reject) => fetches.push({ id, signal, resolve, reject })),
    streamRework: streams.open,
    saveCharacter: (id, patch, revision) =>
      new Promise((resolve) => saves.push({ id, patch, revision, resolve })),
    refresh: (id) => refreshed.push(id),
    signedIn: signedIn ?? (() => signed.now),
    writing: (now) => writing.push(now),
  });
  const idOf = (name: string) => characters.find((character) => character.name === name)?.id ?? "";
  const fetchOf = (id: string) => fetches.filter((fetch) => fetch.id === id).at(-1);
  /** Answers the card's latest GET with what the fake server holds. */
  const serve = (id: string) => {
    const entry = db.get(id);
    fetchOf(id)?.resolve(entry === undefined ? null : storedOf(id, entry.card, entry.revision));
  };
  const streamsOf = (id: string) =>
    streams.calls.filter((call) => (call.request as ReworkRequest).characterId === id);
  const answer = (id: string, text: string, problems: ReworkProblem[] = []) => {
    const call = streamsOf(id).at(-1);
    call?.push({ type: "delta", text });
    call?.push({ type: "result", problems });
    call?.finish();
  };
  /** Writes a save to the fake server and answers it, as the API would. */
  const commit = (index: number) => {
    const save = saves[index];
    const entry = save === undefined ? undefined : db.get(save.id);
    if (save === undefined || entry === undefined) return;
    if (save.revision !== entry.revision) {
      save.resolve({ ok: false, reason: "conflict", revision: entry.revision });
      return;
    }
    const next = { card: Object.assign({}, entry.card, save.patch), revision: entry.revision + 1 };
    db.set(save.id, next);
    save.resolve({ ok: true, saved: { revision: next.revision } });
  };
  const start = (filter: GalleryFilter = NO_FILTER) => {
    store.getState().setRequest("Make them older.");
    return store.getState().start({ characters, filter, model: "model-a", reasoning: "high" });
  };
  const cardOf = (id: string) => store.getState().cards.find((row) => row.id === id);
  return {
    store,
    db,
    fetches,
    saves,
    streams,
    signed,
    writing,
    refreshed,
    idOf,
    serve,
    streamsOf,
    answer,
    commit,
    start,
    cardOf,
  };
}
type Context = ReturnType<typeof setup>;

/** Lets every fetch, stream and placement settle. */
const settle = async () => {
  for (let turn = 0; turn < 3; turn += 1) await tick();
};

/** Serves every GET and answers every stream with `answerOf(id)`, until the run ends. */
async function drive(context: Context, answerOf: (id: string) => string) {
  const answered = new Set<unknown>();
  for (let round = 0; round < 50 && context.store.getState().phase === "running"; round += 1) {
    await settle();
    for (const fetch of context.fetches) context.serve(fetch.id);
    await settle();
    for (const call of context.streams.calls) {
      if (answered.has(call)) continue;
      answered.add(call);
      const id = (call.request as ReworkRequest).characterId;
      call.push({ type: "delta", text: answerOf(id) });
      call.push({ type: "result", problems: [] });
      call.finish();
    }
  }
  await settle();
}

/** A run of `names` with every card under review, each answered `older`. */
async function reviewed(names: string[] = NAMES.slice(0, 2)) {
  const context = setup(names);
  context.start();
  await drive(context, (id) => older(context.db.get(id)?.card.name ?? ""));
  expect(context.store.getState().phase).toBe("review");
  return context;
}

const permutations = (items: number[]): number[][] =>
  items.length <= 1
    ? [items]
    : items.flatMap((item, index) =>
        permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
          item,
          ...rest,
        ]),
      );

/**
 * Runs `count` cards, finishing the card in flight that comes first in
 * `order` at each step; checks the cap and the lamp at every change.
 */
async function schedule(count: number, order: number[]) {
  const context = setup(NAMES.slice(0, count));
  const { store } = context;
  let most = 0;
  let lampExact = true;
  store.subscribe((state) => {
    most = Math.max(most, inFlight(state));
    if ((context.writing.at(-1) ?? false) !== inFlight(state) > 0) lampExact = false;
  });
  const rows = context.start() ? store.getState().cards.map((row) => row.id) : [];
  for (let step = 0; step < 50 && store.getState().phase === "running"; step += 1) {
    await settle();
    for (const fetch of context.fetches) context.serve(fetch.id);
    await settle();
    const streaming = store.getState().cards.filter((row) => row.step === "streaming");
    const next = order
      .map((index) => rows[index])
      .find((id) => streaming.some((row) => row.id === id));
    if (next !== undefined) context.answer(next, SUMMARY);
  }
  await settle();
  expect(store.getState().phase).toBe("review");
  expect(most).toBe(Math.min(count, COLLECTION_PARALLEL));
  expect(lampExact).toBe(true);
  expect(context.writing.at(-1)).toBe(false);
  expect(store.getState().cards.map((row) => row.id)).toEqual(rows);
  expect(rows).toEqual(NAMES.slice(0, count).map(context.idOf));
  for (const id of rows) {
    expect(context.fetches.filter((fetch) => fetch.id === id)).toHaveLength(1);
    expect(context.streamsOf(id)).toHaveLength(1);
  }
}

describe("collection rework store", () => {
  it("keeps three cards in flight for every completion order of four", async () => {
    for (const order of permutations([0, 1, 2, 3])) await schedule(4, order);
  });

  it("refills the slots for lists of one to seven cards", async () => {
    for (let count = 1; count <= 7; count += 1) {
      const forward = Array.from({ length: count }, (_, index) => index);
      const interleaved = [
        ...forward.filter((i) => i % 2 === 1),
        ...forward.filter((i) => i % 2 === 0),
      ];
      for (const order of [forward, forward.toReversed(), interleaved])
        await schedule(count, order);
    }
  });

  it("sends the precise request without persona or portrait, the card as read", async () => {
    const context = setup(["Ada"]);
    context.start();
    await settle();
    context.serve(context.idOf("Ada"));
    await settle();
    expect(context.streams.calls[0]?.request).toEqual({
      cacheKey: expect.any(String),
      characterId: context.idOf("Ada"),
      model: "model-a",
      reasoning: "high",
      request: "Make them older.",
      portrait: false,
      precise: true,
      card: card("Ada"),
    });
  });

  it("snapshots the shown targets in name order, with the creator where names repeat", () => {
    // The gallery's order is most recent first.
    const list = [
      summary("z", "Zed", { tags: ["hero"], updatedAt: 4 }),
      summary("a1", "Ada", { creator: "Bo", updatedAt: 3 }),
      summary("a2", "Ada", { creator: "Cy", tags: ["hero"], updatedAt: 2, portrait: 5 }),
      summary("b", "Bob", { tags: ["hero"], updatedAt: 1 }),
    ];
    const context = setup([], list);
    const filter: GalleryFilter = { query: "", tags: ["hero"], order: "recent" };
    expect(context.store.getState().scope).toBe("shown");
    expect(context.start(filter)).toBe(true);
    expect(
      context.store.getState().cards.map(({ id, name, caption, portrait }) => ({
        id,
        name,
        caption,
        portrait,
      })),
    ).toEqual([
      { id: "a2", name: "Ada", caption: "Cy", portrait: 5 },
      { id: "b", name: "Bob", caption: "", portrait: null },
      { id: "z", name: "Zed", caption: "", portrait: null },
    ]);
    context.store.getState().clear();
    context.store.getState().setScope("all");
    context.start(filter);
    expect(context.store.getState().cards).toHaveLength(4);
    context.store.getState().clear();
    // Without a filter, every character, whatever the scope says.
    context.store.getState().setScope("shown");
    context.start({ query: "  ", tags: [], order: "name" });
    expect(context.store.getState().cards).toHaveLength(4);
  });

  it("starts nothing without a request or a target", () => {
    const context = setup(["Ada"]);
    expect(
      context.store.getState().start({
        characters: [summary("x", "X")],
        filter: NO_FILTER,
        model: "m",
        reasoning: "high",
      }),
    ).toBe(false);
    context.store.getState().setRequest("Older.");
    expect(
      context.store
        .getState()
        .start({ characters: [], filter: NO_FILTER, model: "m", reasoning: "high" }),
    ).toBe(false);
    expect(context.store.getState().phase).toBe("composing");
    expect(context.fetches).toHaveLength(0);
  });

  it("derives each card's state as the Terms define it", async () => {
    const outcomes: [name: string, state: CardState, failure: CardFailure | null][] = [
      ["Changed", "changed", null],
      ["Cut", "failed", "stream"],
      ["Unplaced", "failed", "unplaced"],
      ["Unchanged", "unchanged", null],
      ["Declined", "failed", "upstream_refused"],
      ["Slow", "failed", "timeout"],
      ["Long", "failed", "too_large"],
      ["Windowless", "failed", "context_window_unknown"],
      ["Deleted mid", "failed", "not_found"],
      ["Upstream", "failed", "upstream"],
      ["Body", "failed", "payload_too_large"],
      ["Invalid", "failed", "invalid_request"],
      ["Gone", "failed", "not_found"],
      ["Outage", "failed", "unavailable"],
      ["Legacy", "failed", "invalid_card"],
    ];
    const context = setup(outcomes.map(([name]) => name));
    const { db, idOf, store } = context;
    db.delete(idOf("Gone"));
    const legacy = db.get(idOf("Legacy"));
    if (legacy)
      legacy.card = card("Legacy", { description: "x".repeat(CARD_LIMITS.textLength + 1) });
    context.start();
    const handled = new Set<unknown>();
    for (let round = 0; round < 30 && store.getState().phase === "running"; round += 1) {
      await settle();
      for (const fetch of context.fetches) {
        if (handled.has(fetch)) continue;
        handled.add(fetch);
        if (fetch.id === idOf("Outage")) fetch.reject(new Error("unavailable"));
        else context.serve(fetch.id);
      }
      await settle();
      for (const call of context.streams.calls) {
        if (handled.has(call)) continue;
        handled.add(call);
        const name = db.get((call.request as ReworkRequest).characterId)?.card.name;
        const error = (code: Extract<ReworkEvent, { type: "error" }>["code"]) => {
          call.push({ type: "error", code });
          call.finish();
        };
        const done = (text: string, problems: ReworkProblem[] = []) => {
          call.push({ type: "delta", text });
          call.push({ type: "result", problems });
          call.finish();
        };
        if (name === "Changed") done(older(name));
        else if (name === "Cut") done("<change>\n<field>description", ["incomplete"]);
        else if (name === "Unplaced")
          done(`${block("description", "not in the card", "x")}${SUMMARY}`);
        else if (name === "Unchanged") done(SUMMARY);
        else if (name === "Declined") error("upstream_refused");
        else if (name === "Slow") error("timeout");
        else if (name === "Long") error("too_large");
        else if (name === "Windowless") error("context_window_unknown");
        else if (name === "Deleted mid") error("not_found");
        else if (name === "Upstream") error("upstream");
        else if (name === "Body") call.finish(new ReworkRefused("payload_too_large"));
        else if (name === "Invalid") call.finish(new ReworkRefused("invalid_request"));
      }
    }
    await settle();
    expect(store.getState().phase).toBe("review");
    const derived = outcomes.map(([name]) => {
      const row = context.cardOf(idOf(name));
      return row === undefined ? [name] : [name, cardState(row), cardFailure(row)];
    });
    expect(derived).toEqual(outcomes);
    // The schema-refused card and the deleted one never reached the model.
    expect(context.streamsOf(idOf("Legacy"))).toHaveLength(0);
    expect(context.streamsOf(idOf("Gone"))).toHaveLength(0);
    // Terminal failures, complete answers and unplaced-only answers are not read again.
    expect(remaining(store.getState()).map((row) => row.name)).toEqual([
      "Cut",
      "Outage",
      "Slow",
      "Upstream",
    ]);
    expect(store.getState().filter).toBe("changed");
    expect(emptyResult(store.getState())).toBeNull();
  });

  it.each(["upstream_signed_out", "upstream_quota", "upstream_busy"] as const)(
    "pauses the queue on %s and lets the other in-flight calls finish",
    async (code) => {
      const context = setup(NAMES.slice(0, 5));
      const { store, idOf, serve, answer, streamsOf } = context;
      context.start();
      for (const name of ["Ada", "Bea"]) serve(idOf(name));
      await settle();
      const request = streamsOf(idOf("Ada"))[0]?.request as ReworkRequest;
      expect(streamsOf(idOf("Bea"))[0]?.request).toMatchObject({ cacheKey: request.cacheKey });
      streamsOf(idOf("Ada"))[0]?.push({ type: "error", code, retryAfterS: 15 });
      await settle();
      const failed = context.cardOf(idOf("Ada"));
      if (!failed) throw new Error("Missing failed card");
      expect(cardFailure(failed)).toBe(code);
      expect(cardState(failed)).toBe("failed");
      expect(store.getState().pause?.reason).toBe(code);
      expect(context.fetches).toHaveLength(3);
      // A late GET cannot dispatch another model call after a provider failure.
      serve(idOf("Cy"));
      answer(idOf("Bea"), older("Bea"));
      await settle();
      expect(context.streams.calls).toHaveLength(2);
      expect(store.getState().phase).toBe("review");
      expect(remaining(store.getState()).map((row) => row.name)).toEqual([
        "Ada",
        "Cy",
        "Dee",
        "Eve",
      ]);
      store.getState().resume();
      store.getState().reworkRemaining();
      expect(context.fetches).toHaveLength(3);
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16_000);
      try {
        store.getState().reworkRemaining();
      } finally {
        clock.mockRestore();
      }
      expect(context.fetches).toHaveLength(6);
      expect(context.cardOf(idOf("Bea"))?.run?.accepted).toBe(1);
      expect(store.getState().pause).toBeNull();
      store.getState().stop();
    },
  );

  it("Stop aborts the cards in flight, keeps placed changes and ignores late events", async () => {
    const context = setup(NAMES.slice(0, 4));
    const { store, idOf } = context;
    context.start();
    await settle();
    context.serve(idOf("Ada"));
    context.serve(idOf("Bea"));
    await settle();
    context
      .streamsOf(idOf("Ada"))
      .at(-1)
      ?.push({ type: "delta", text: block("description", "Ada is 24", "Ada is 34") });
    await settle();
    expect(store.getState().cards.map(cardState)).toEqual([
      "reading",
      "reading",
      "reading",
      "waiting",
    ]);
    store.getState().stop();
    expect(store.getState().phase).toBe("review");
    expect(store.getState().stopped).toBe(true);
    expect(context.fetches.find((fetch) => fetch.id === idOf("Cy"))?.signal.aborted).toBe(true);
    expect(context.streamsOf(idOf("Ada"))[0]?.signal.aborted).toBe(true);
    expect(context.writing.at(-1)).toBe(false);
    // Late: Cy's GET answers, Ada's stream goes on.
    context.serve(idOf("Cy"));
    context.answer(idOf("Ada"), `${block("creatorNotes", "Calm.", "Dry.")}${SUMMARY}`);
    await settle();
    const rows = store.getState().cards;
    expect(rows.map(cardState)).toEqual(["changed", "failed", "waiting", "waiting"]);
    expect(rows.map(cardFailure)).toEqual(["stopped", "stopped", null, null]);
    expect(rows[0]?.run).toMatchObject({ placed: 1, accepted: 1 });
    expect(context.streamsOf(idOf("Cy"))).toHaveLength(0);
    expect(context.fetches).toHaveLength(3);
    expect(store.getState().phase).toBe("review");
    // A stopped card with changes is remaining, as are the unread ones.
    expect(remaining(store.getState()).map((row) => row.name)).toEqual(["Ada", "Bea", "Cy", "Dee"]);
    expect(store.getState().filter).toBe("changed");
  });

  it("a rerun reads the card fresh and replaces its proposals and decisions", async () => {
    const context = setup(["Ada"]);
    const { store, idOf, db } = context;
    const id = idOf("Ada");
    context.start();
    await settle();
    context.serve(id);
    await settle();
    context.streamsOf(id)[0]?.push({
      type: "delta",
      text: `${block("description", "Ada is 24", "Ada is 34")}${block("creatorNotes", "Calm.", "Dry.")}`,
    });
    await settle();
    store.getState().stop();
    const first = context.cardOf(id)?.store;
    first?.getState().reject(0);
    expect(context.cardOf(id)?.run).toMatchObject({ placed: 2, accepted: 1 });
    // Edited elsewhere meanwhile: the rerun reads the new text and revision.
    const entry = db.get(id);
    if (entry) db.set(id, { card: card("Ada", { creatorNotes: "Quiet." }), revision: 7 });
    store.getState().reworkRemaining();
    expect(first?.getState().changes).toEqual([]);
    expect(store.getState().phase).toBe("running");
    await settle();
    expect(context.fetches).toHaveLength(2);
    context.serve(id);
    await settle();
    // The superseded stream's late text lands nowhere.
    context
      .streamsOf(id)[0]
      ?.push({ type: "delta", text: block("firstMessage", "Ada looks", "Ada glances") });
    context.answer(id, `${block("creatorNotes", "Quiet.", "Quiet and dry.")}${SUMMARY}`);
    await settle();
    const row = context.cardOf(id);
    expect(row?.store).not.toBe(first);
    expect(row?.run).toMatchObject({ placed: 1, accepted: 1, ended: "complete" });
    expect(row?.store?.getState().base?.creatorNotes).toBe("Quiet.");
    expect(store.getState().apply()).toBeNull();
    await settle();
    expect(context.saves.map(({ patch, revision }) => ({ patch, revision }))).toEqual([
      { patch: { creatorNotes: "Quiet and dry." }, revision: 7 },
    ]);
  });

  it("Discard and clear drop the run; late events change nothing and start nothing", async () => {
    for (const drop of ["discard", "clear"] as const) {
      const context = setup(NAMES.slice(0, 5));
      const { store, idOf } = context;
      context.start();
      await settle();
      context.serve(idOf("Ada"));
      await settle();
      store.getState()[drop]();
      expect(store.getState()).toMatchObject({ phase: "composing", cards: [] });
      expect(store.getState().request).toBe(drop === "discard" ? "Make them older." : "");
      expect(context.writing.at(-1)).toBe(false);
      context.serve(idOf("Bea"));
      context.answer(idOf("Ada"), older("Ada"));
      await settle();
      expect(store.getState()).toMatchObject({ phase: "composing", cards: [] });
      expect(context.fetches).toHaveLength(3);
      expect(context.streams.calls).toHaveLength(1);
    }
  });

  it("holds cards the sign-in refused, starts nothing while signed out, resumes on renewal", async () => {
    const context = setup(NAMES.slice(0, 5));
    const { store, idOf, signed } = context;
    context.start();
    await settle();
    expect(context.fetches.map((fetch) => fetch.id)).toEqual(["Ada", "Bea", "Cy"].map(idOf));
    signed.now = false;
    context.fetches[0]?.reject(new SignedOut());
    context.serve(idOf("Bea"));
    context.serve(idOf("Cy"));
    await settle();
    context.streamsOf(idOf("Cy"))[0]?.finish(new SignedOut());
    context.answer(idOf("Bea"), SUMMARY);
    await settle();
    // Ada held at its GET, Cy at its stream, Bea done: nothing new started.
    expect(store.getState().cards.map((row) => row.step)).toEqual([
      "held",
      "ended",
      "held",
      "waiting",
      "waiting",
    ]);
    expect(store.getState().cards.map(cardState)).toEqual([
      "reading",
      "unchanged",
      "reading",
      "waiting",
      "waiting",
    ]);
    expect(store.getState().phase).toBe("running");
    expect(inFlight(store.getState())).toBe(0);
    expect(heldCount(store.getState())).toBe(2);
    expect(context.writing.at(-1)).toBe(false);
    expect(context.fetches).toHaveLength(3);
    // Renewed: the held cards go again, one new card fills the last slot.
    signed.now = true;
    store.getState().resume();
    expect(inFlight(store.getState())).toBe(COLLECTION_PARALLEL);
    await settle();
    expect(context.fetches.map((fetch) => fetch.id)).toEqual(
      ["Ada", "Bea", "Cy", "Ada", "Dee"].map(idOf),
    );
    expect(context.streamsOf(idOf("Cy"))).toHaveLength(2);
    expect(context.streamsOf(idOf("Cy"))[1]?.request).toEqual(
      context.streamsOf(idOf("Cy"))[0]?.request,
    );
    await drive(context, () => SUMMARY);
    expect(store.getState().phase).toBe("review");
    expect(store.getState().cards.map(cardState)).toEqual(Array(5).fill("unchanged"));
    expect(emptyResult(store.getState())).toBe("unchanged");
  });

  it("starts the queue on the move to signed in, with no card held, a run submitted signed out", async () => {
    const renewal: { post: (data: unknown) => void } = { post: () => {} };
    const signIn = createSignIn({
      open: () => {},
      channel: () => ({
        listen: (handler) => {
          renewal.post = handler;
        },
        close: () => {},
      }),
      identity: createIdentity(
        () => undefined,
        () => {},
      ),
    });
    const context = setup(NAMES.slice(0, 4), undefined, maySend(signIn));
    const { store, idOf } = context;
    followSignIn(store, signIn);
    signIn.signedOut();
    expect(context.start()).toBe(true);
    await settle();
    expect(context.fetches).toHaveLength(0);
    expect(heldCount(store.getState())).toBe(0);
    // The renewal's resume listeners run before the tab counts as signed in.
    renewal.post(RENEWAL_MESSAGE);
    await vi.waitFor(() => expect(signIn.store.getState().phase).toBe("renewed"));
    expect(store.getState().phase).toBe("running");
    expect(context.fetches.map((fetch) => fetch.id)).toEqual(["Ada", "Bea", "Cy"].map(idOf));
  });

  it("starts nothing at the move to signed in while the renewal's saves are still pending", async () => {
    const renewal: { post: (data: unknown) => void } = { post: () => {} };
    const signIn = createSignIn({
      open: () => {},
      channel: () => ({
        listen: (handler) => {
          renewal.post = handler;
        },
        close: () => {},
      }),
      identity: createIdentity(
        () => undefined,
        () => {},
      ),
    });
    const saved: { release: () => void } = { release: () => {} };
    signIn.onRenewed(
      () =>
        new Promise<void>((resolve) => {
          saved.release = resolve;
        }),
    );
    const context = setup(NAMES.slice(0, 4), undefined, maySend(signIn));
    const { store, idOf } = context;
    followSignIn(store, signIn);
    signIn.signedOut();
    expect(context.start()).toBe(true);
    vi.useFakeTimers();
    try {
      renewal.post(RENEWAL_MESSAGE);
      // The pass's bound ends with a save still under way: signed in, the queue still waits.
      await vi.advanceTimersByTimeAsync(RENEWAL_PASS_MS);
      expect(signIn.store.getState().phase).toBe("renewed");
      expect(signIn.savesSettled()).toBe(false);
      expect(context.fetches).toHaveLength(0);
      // A card ending now asks the queue again: it still waits for the saves.
      store.getState().resume();
      expect(context.fetches).toHaveLength(0);
      saved.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(context.fetches.map((fetch) => fetch.id)).toEqual(["Ada", "Bea", "Cy"].map(idOf));
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds a refused read and a refused stream until the renewal's saves end", async () => {
    const renewal: { post: (data: unknown) => void } = { post: () => {} };
    const signIn = createSignIn({
      open: () => {},
      channel: () => ({
        listen: (handler) => {
          renewal.post = handler;
        },
        close: () => {},
      }),
      identity: createIdentity(
        () => undefined,
        () => {},
      ),
    });
    const saved: { release: () => void } = { release: () => {} };
    signIn.onRenewed(
      () =>
        new Promise<void>((resolve) => {
          saved.release = resolve;
        }),
    );
    const context = setup(NAMES.slice(0, 4), undefined, maySend(signIn));
    const { store, idOf } = context;
    followSignIn(store, signIn);
    context.start();
    await settle();
    // The sign-in goes: Ada is refused at its read, Cy at its stream, Bea's stream stays open.
    signIn.signedOut();
    context.fetches[0]?.reject(new SignedOut());
    context.serve(idOf("Bea"));
    context.serve(idOf("Cy"));
    await settle();
    context.streamsOf(idOf("Cy"))[0]?.finish(new SignedOut());
    await settle();
    expect(heldCount(store.getState())).toBe(2);
    vi.useFakeTimers();
    try {
      renewal.post(RENEWAL_MESSAGE);
      await vi.advanceTimersByTimeAsync(RENEWAL_PASS_MS);
      // Signed in with a save still under way: neither held card goes again.
      expect(signIn.store.getState().phase).toBe("renewed");
      expect(signIn.savesSettled()).toBe(false);
      expect(heldCount(store.getState())).toBe(2);
      expect(context.fetches).toHaveLength(3);
      expect(context.streamsOf(idOf("Cy"))).toHaveLength(1);
      saved.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(heldCount(store.getState())).toBe(0);
      expect(context.fetches.map((fetch) => fetch.id)).toEqual(
        ["Ada", "Bea", "Cy", "Ada"].map(idOf),
      );
      expect(context.streamsOf(idOf("Cy"))).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a card whose read is refused by an old sign-in twice, for Rework remaining", async () => {
    const context = setup(["Ada"]);
    const { store, idOf } = context;
    context.start();
    await settle();
    // Signed in all along: a refusal older than the last renewal is read once more.
    context.fetches[0]?.reject(new SignedOut(true));
    await settle();
    expect(context.fetches).toHaveLength(2);
    context.fetches[1]?.reject(new SignedOut(true));
    await settle();
    // Nothing would wake a held card now: it ends, and the run reaches review.
    expect(heldCount(store.getState())).toBe(0);
    expect(store.getState().phase).toBe("review");
    expect(store.getState().cards.map(cardFailure)).toEqual(["unavailable"]);
    expect(remaining(store.getState()).map((card) => card.id)).toEqual([idOf("Ada")]);
  });

  it("keeps the model as sent for the run, and drops it with the run", () => {
    const context = setup(["Ada"]);
    const { store } = context;
    expect(store.getState().sentModel).toBeNull();
    context.start();
    // The composer may follow another model since; the run keeps the one it sent.
    store.getState().setModel("model-b");
    expect(store.getState().sentModel).toBe("model-a");
    store.getState().discard();
    expect(store.getState().sentModel).toBeNull();
    context.start();
    expect(store.getState().sentModel).toBe("model-a");
    store.getState().clear();
    expect(store.getState().sentModel).toBeNull();
  });

  it("says when no card could be reworked at all", async () => {
    const context = setup(["Ada"]);
    context.db.clear();
    context.start();
    await drive(context, () => SUMMARY);
    expect(emptyResult(context.store.getState())).toBe("none");
  });

  it("moves the filter to Changed at the end only while the owner has not touched it", async () => {
    const untouched = await reviewed(["Ada"]);
    expect(untouched.store.getState().filter).toBe("changed");
    for (const touch of ["filter", "row"] as const) {
      const context = setup(["Ada"]);
      context.start();
      if (touch === "filter") context.store.getState().setFilter("failed");
      else context.store.getState().setOpen(context.idOf("Ada"), true);
      await drive(context, () => older("Ada"));
      expect(context.store.getState().filter).toBe(touch === "filter" ? "failed" : "all");
    }
  });

  it("counts exactly what Apply writes for every mix of decisions", async () => {
    const answers: Record<string, string> = {
      Ada: `${block("description", "Ada is 24", "Ada is 34")}${block("creatorNotes", "Calm.", "Dry.")}${block("tags", "", "drama, older")}${SUMMARY}`,
      Bea: older("Bea"),
    };
    // Each change's field and value, in arrival order: Ada's three, then Bea's one.
    const writes: [id: string, patch: CharacterPatch][] = [
      ["Ada", { description: "Ada is 34." }],
      ["Ada", { creatorNotes: "Dry." }],
      ["Ada", { tags: ["drama", "older"] }],
      ["Bea", { description: "Bea is 34." }],
    ];
    for (let mask = 0; mask < 16; mask += 1) {
      const context = setup(["Ada", "Bea"]);
      const { store, idOf } = context;
      context.start();
      await drive(context, (id) => answers[context.db.get(id)?.card.name ?? ""] ?? "");
      writes.forEach(([name], index) => {
        if (mask & (1 << index)) return;
        const own = context.cardOf(idOf(name))?.store?.getState();
        const at = writes.slice(0, index).filter(([other]) => other === name).length;
        const change = own?.changes.filter((one) => one.ok)[at];
        if (change?.ok) own?.reject(change.change.at);
      });
      const expected = new Map<string, CharacterPatch>();
      writes.forEach(([name, patch], index) => {
        if (mask & (1 << index)) expected.set(name, { ...expected.get(name), ...patch });
      });
      const accepted = writes.filter((_, index) => mask & (1 << index)).length;
      expect(totals(store.getState())).toEqual({
        changes: accepted,
        characters: expected.size,
        rejected: writes.length - accepted,
      });
      expect(canApply(store.getState())).toBe(accepted > 0);
      store.getState().apply();
      for (let index = 0; index < expected.size; index += 1) {
        await settle();
        context.commit(index);
      }
      await settle();
      expect(context.saves.map(({ id, patch }) => [id, patch])).toEqual(
        [...expected].map(([name, patch]) => [idOf(name), patch]),
      );
      if (accepted > 0) expect(appliedTotals(store.getState()).changes).toBe(accepted);
    }
  });

  it("disables Apply once the last accepted change is rejected", async () => {
    const { store, cardOf, idOf } = await reviewed(["Ada"]);
    const own = cardOf(idOf("Ada"))?.store;
    expect(canApply(store.getState())).toBe(true);
    own?.getState().reject(0);
    expect(canApply(store.getState())).toBe(false);
    expect(store.getState().apply()).toBeNull();
    expect(store.getState().phase).toBe("review");
    own?.getState().accept(0);
    expect(canApply(store.getState())).toBe(true);
  });

  it("refuses Apply as a whole when the last card's selection breaks a field", async () => {
    const description = `Head. ${"x".repeat(CARD_LIMITS.textLength - 12)} Tail.`;
    const context = setup(["Ada", "Bea"]);
    const { store, idOf, db } = context;
    db.set(idOf("Bea"), { card: card("Bea", { description }), revision: 1 });
    context.start();
    await drive(context, (id) =>
      id === idOf("Ada")
        ? older("Ada")
        : `${block("description", "Head. ", "")}${block("description", " Tail.", " Tails, end.")}${SUMMARY}`,
    );
    const bea = context.cardOf(idOf("Bea"))?.store;
    bea?.getState().reject(0);
    store.getState().setFilter("unchanged");
    const refusal = store.getState().apply();
    expect(refusal).toEqual({ ids: [idOf("Bea")], field: "Description", kind: "too_long" });
    expect(store.getState()).toMatchObject({
      phase: "review",
      applyProblem: refusal,
      open: [idOf("Bea")],
      filter: "all",
    });
    await settle();
    expect(context.saves).toHaveLength(0);
    bea?.getState().accept(0);
    expect(store.getState().applyProblem).toBeNull();
  });

  it("writes one card at a time, then Try again and Undo only where they belong", async () => {
    const context = await reviewed(NAMES.slice(0, 6));
    const { store, saves, idOf } = context;
    const [ada, bea, cy, dee, eve, fay] = NAMES.slice(0, 6).map(idOf);
    store.getState().apply();
    expect(store.getState()).toMatchObject({ phase: "saving", request: "" });
    expect(store.getState().cards.every((row) => row.store === null)).toBe(true);
    const answers: Saved[] = [
      { ok: true, saved: { revision: 2 } },
      { ok: false, reason: "conflict", revision: 5 },
      { ok: false, reason: "gone" },
      { ok: false, reason: "too_large" },
      { ok: false, reason: "unreachable" },
      { ok: false, reason: "signed_out" },
    ];
    for (const [index, result] of answers.entries()) {
      await settle();
      expect(saves).toHaveLength(index + 1);
      expect(store.getState().progress).toEqual({ pass: "apply", done: index, total: 6 });
      saves[index]?.resolve(result);
    }
    await settle();
    expect(saves.map(({ id, patch, revision }) => [id, patch, revision])).toEqual(
      NAMES.slice(0, 6).map((name) => [idOf(name), { description: `${name} is 34.` }, 1]),
    );
    expect(store.getState().phase).toBe("applied");
    expect(store.getState().cards.map((row) => row.save?.outcome)).toEqual([
      "saved",
      "conflict",
      "gone",
      "too_large",
      "unreachable",
      "signed_out",
    ]);
    expect(context.refreshed).toEqual([ada]);
    expect(appliedTotals(store.getState())).toMatchObject({
      changes: 1,
      characters: 1,
      skipped: 1,
      notSaved: 4,
      retryable: 2,
      undoable: 1,
    });
    // Final cards keep nothing to write.
    expect(context.cardOf(bea ?? "")?.save).toMatchObject({ patch: null, previous: null });

    store.getState().retry();
    for (const index of [6, 7]) {
      await settle();
      expect(saves).toHaveLength(index + 1);
      saves[index]?.resolve({ ok: true, saved: { revision: 2 } });
    }
    await settle();
    expect(saves.slice(6).map(({ id, revision }) => [id, revision])).toEqual([
      [eve, 1],
      [fay, 1],
    ]);
    expect(appliedTotals(store.getState())).toMatchObject({
      characters: 3,
      retryable: 0,
      undoable: 3,
    });
    store.getState().retry();
    await settle();
    expect(saves).toHaveLength(8);

    store.getState().undo();
    const undone: Saved[] = [
      { ok: true, saved: { revision: 3 } },
      { ok: false, reason: "conflict", revision: 4 },
      { ok: false, reason: "unreachable" },
    ];
    for (const [offset, result] of undone.entries()) {
      await settle();
      expect(saves).toHaveLength(9 + offset);
      saves[8 + offset]?.resolve(result);
    }
    await settle();
    expect(saves.slice(8).map(({ id, patch, revision }) => [id, patch, revision])).toEqual([
      [ada, { description: "Ada is 24." }, 2],
      [eve, { description: "Eve is 24." }, 2],
      [fay, { description: "Fay is 24." }, 2],
    ]);
    expect(store.getState().cards.map((row) => row.save?.undo ?? null)).toEqual([
      "restored",
      null,
      null,
      null,
      "conflict",
      "unreachable",
    ]);
    expect(context.refreshed).toEqual([ada, eve, fay, ada]);
    expect(appliedTotals(store.getState())).toMatchObject({ restored: 1, left: 1, undoable: 1 });
    // Undo again writes only the card it did not reach.
    store.getState().undo();
    await settle();
    expect(saves.slice(11).map(({ id, revision }) => [id, revision])).toEqual([[fay, 2]]);
    expect([bea, cy, dee].every((id) => saves.filter((save) => save.id === id).length === 1)).toBe(
      true,
    );
  });

  it("Apply then Undo leaves every written field as it was read", async () => {
    const context = setup(["Ada"]);
    const { store, idOf, db } = context;
    const id = idOf("Ada");
    const read = db.get(id)?.card;
    context.start();
    await drive(
      context,
      () =>
        `${block("description", "Ada is 24", "Ada is 34")}${block("tags", "", "drama, older")}${block("alternate_greeting_new", "", "Snow.")}${block("alternate_greeting_1", "", "")}${block("entry_new_1", "", "The harbour.")}${block("entry_new_1_keys", "", "harbour")}${SUMMARY}`,
    );
    expect(context.cardOf(id)?.run).toMatchObject({ placed: 6, accepted: 6, unplaced: 0 });
    store.getState().apply();
    await settle();
    context.commit(0);
    await settle();
    const applied = db.get(id)?.card;
    expect(applied).toMatchObject({
      description: "Ada is 34.",
      tags: ["drama", "older"],
      alternateGreetings: ["Sun.", "Snow."],
    });
    expect(applied?.lorebook?.entries).toHaveLength(1);
    store.getState().undo();
    await settle();
    context.commit(1);
    await settle();
    expect(db.get(id)?.card).toEqual(read);
    expect(context.cardOf(id)?.save?.undo).toBe("restored");
    expect(appliedTotals(store.getState()).undoable).toBe(0);
  });

  it("Undo owns only the cards whose save was this batch's own write", async () => {
    const context = await reviewed(["Ada", "Bea"]);
    const { store, saves, idOf } = context;
    const [ada, bea] = ["Ada", "Bea"].map(idOf);
    store.getState().apply();
    await settle();
    // Read at 1: another tab made the same edit first, so the server answers with its row.
    saves[0]?.resolve({ ok: true, saved: { revision: 3 } });
    await settle();
    saves[1]?.resolve({ ok: true, saved: { revision: 2 } });
    await settle();
    // Not this run's write: an edited-since skip, its queries refreshed all the same.
    expect(store.getState().cards.map((row) => row.save?.outcome)).toEqual(["conflict", "saved"]);
    expect(context.refreshed).toEqual([ada, bea]);
    expect(appliedTotals(store.getState())).toMatchObject({
      changes: 1,
      characters: 1,
      skipped: 1,
      retryable: 0,
      undoable: 1,
    });
    expect(dockLine(store.getState())).toMatchObject({
      line: "Saved 1 change in 1 character.",
      meta: "1 edited since, skipped.",
    });
    store.getState().retry();
    await settle();
    expect(saves).toHaveLength(2);
    store.getState().undo();
    await settle();
    expect(saves.slice(2).map(({ id, revision }) => [id, revision])).toEqual([[bea, 2]]);
    saves[2]?.resolve({ ok: true, saved: { revision: 3 } });
    await settle();
    expect(context.cardOf(ada ?? "")?.save?.undo).toBeNull();
    expect(context.cardOf(bea ?? "")?.save?.undo).toBe("restored");
    expect(saves.filter((save) => save.id === ada)).toHaveLength(1);
  });

  it("a retried save that finds its own lost write stays undoable", async () => {
    const context = await reviewed(["Ada"]);
    const { store, saves, idOf } = context;
    const ada = idOf("Ada");
    store.getState().apply();
    await settle();
    // The write landed, its answer did not.
    saves[0]?.resolve({ ok: false, reason: "unreachable" });
    await settle();
    store.getState().retry();
    await settle();
    expect(saves[1]?.revision).toBe(1);
    saves[1]?.resolve({ ok: true, saved: { revision: 2 } });
    await settle();
    expect(appliedTotals(store.getState())).toMatchObject({ characters: 1, undoable: 1 });
    store.getState().undo();
    await settle();
    expect(saves.slice(2).map(({ id, revision }) => [id, revision])).toEqual([[ada, 2]]);
  });

  it("says the pass that finished last: Try again after Undo reports its saves", async () => {
    const context = await reviewed(["Ada", "Bea"]);
    const { store, saves } = context;
    store.getState().apply();
    await settle();
    context.commit(0);
    await settle();
    saves[1]?.resolve({ ok: false, reason: "unreachable" });
    await settle();
    store.getState().undo();
    await settle();
    context.commit(2);
    await settle();
    expect(dockLine(store.getState()).line).toBe("Undo restored 1 change in 1 character.");
    store.getState().retry();
    await settle();
    context.commit(3);
    await settle();
    expect(store.getState().phase).toBe("applied");
    expect(dockLine(store.getState()).line).toBe("Saved 1 change in 1 character.");
  });

  it("the dock keeps only content-free values, and a clear replaces its boundary", async () => {
    const context = await reviewed(["Ada"]);
    const { store } = context;
    const request = "Make them older.";
    expect(JSON.stringify(dockView(store.getState()))).not.toContain("Ada is");
    store.getState().apply();
    await settle();
    context.commit(0);
    await settle();
    const view = dockView(store.getState());
    for (const value of Object.values(view))
      expect(value === null || typeof value !== "object").toBe(true);
    const text = JSON.stringify(view);
    for (const draft of [request, "Ada is 34", "Ada is 24"]) expect(text).not.toContain(draft);
    const { clears } = store.getState();
    store.getState().clear();
    expect(store.getState().clears).toBe(clears + 1);
  });

  it("a clear during Apply or Undo starts no further write and records nothing", async () => {
    for (const during of ["apply", "undo"] as const) {
      const context = await reviewed(["Ada", "Bea"]);
      const { store, saves } = context;
      store.getState().apply();
      if (during === "undo") {
        for (const index of [0, 1]) {
          await settle();
          context.commit(index);
        }
        await settle();
        store.getState().undo();
      }
      await settle();
      const first = during === "apply" ? 0 : 2;
      expect(saves).toHaveLength(first + 1);
      store.getState().clear();
      context.commit(first);
      await settle();
      expect(saves).toHaveLength(first + 1);
      expect(store.getState()).toMatchObject({ phase: "composing", cards: [], progress: null });
      expect(context.refreshed).toHaveLength(first);
    }
  });
});
