import { CARD_LIMITS, type ReworkCard, type ReworkEvent } from "@ephemera/core";
import { describe, expect, it, vi } from "vitest";
import { SignedOut } from "../signin/signin.ts";
import { controlled, tick, waitFor } from "../testing.ts";
import {
  acceptedChanges,
  createReworkStore,
  isLocked,
  leftByUndo,
  ReworkRefused,
} from "./store.ts";

const ID = "00000000-0000-4000-8000-000000000001";
const OTHER_ID = "00000000-0000-4000-8000-000000000002";
const REQUEST = "Make her a decade older.";

const CARD: ReworkCard = {
  name: "Ada Reed",
  description: "Ada is 24. She graduated in 2009 and keeps the placeholder light.",
  firstMessage: "Ada looks up.",
  alternateGreetings: ["Rain."],
  creatorNotes: "Calm.",
  tags: ["drama"],
  characterNote: null,
  lorebook: null,
};

const block = (field: string, find: string, replace: string) =>
  `<change>\n<field>${field}</field>\n<why>Placeholder reason.</why>\n<find>${find}</find>\n<replace>${replace}</replace>\n</change>\n`;

const AGE = block("description", "is 24", "is 34");
const NOTES = block("creatorNotes", "Calm.", "Calm and dry.");
const BLOCKS = [
  AGE,
  block("description", "graduated in 2009", "graduated in 1999"),
  NOTES,
  block("entry_new_1", "", "The placeholder harbour."),
  block("nickname", "", "Ace"),
];
const SUMMARY = "<summary>Placeholder summary.</summary>";

function setup(signedIn = () => true) {
  const stream = controlled<ReworkEvent>();
  const writing = vi.fn<(writing: boolean) => void>();
  const store = createReworkStore({ streamRework: stream.open, signedIn, writing });
  return { store, stream, writing };
}
type Context = ReturnType<typeof setup>;

/** Starts a run about `card` and streams `text`. */
async function running({ store, stream }: Context, text = "", card = CARD) {
  store.getState().open(ID);
  store.getState().setRequest(REQUEST);
  store.getState().start({
    characterId: ID,
    model: "model-a",
    reasoning: "high",
    personaId: null,
    portrait: false,
    card,
  });
  await tick();
  if (text === "") return;
  stream.push({ type: "delta", text });
  await tick();
}

/** A complete answer under review. */
async function reviewed(text = `${BLOCKS.join("")}${SUMMARY}`, card = CARD) {
  const context = setup();
  await running(context, text, card);
  context.stream.push({ type: "result", problems: [] });
  await waitFor(() => expect(context.store.getState().phase).toBe("review"));
  return context;
}

describe("rework store", () => {
  it("sends the request with the card as it stood and reads each change as it closes", async () => {
    const context = setup();
    const { store, stream, writing } = context;
    await running(context);
    expect(stream.calls[0]?.request).toEqual({
      cacheKey: expect.any(String),
      characterId: ID,
      model: "model-a",
      reasoning: "high",
      request: REQUEST,
      portrait: false,
      card: CARD,
    });
    expect(isLocked(store.getState())).toBe(true);
    for (const [index, text] of BLOCKS.entries()) {
      stream.push({ type: "delta", text: text.slice(0, -5) });
      await tick();
      expect(store.getState().changes).toHaveLength(index);
      stream.push({ type: "delta", text: text.slice(-5) });
      await tick();
      expect(store.getState().changes).toHaveLength(index + 1);
    }
    stream.push({ type: "delta", text: SUMMARY });
    stream.push({ type: "result", problems: [] });
    await waitFor(() => expect(store.getState().ended).toBe("complete"));
    // The change that names no field of the card is shown, never accepted.
    expect(store.getState().changes.map((change) => change.decision)).toEqual([
      "accepted",
      "accepted",
      "accepted",
      "accepted",
      "rejected",
    ]);
    expect(store.getState().summary).toBe("Placeholder summary.");
    expect(writing.mock.calls).toEqual([[true], [false]]);
  });

  it("drops what it read when the model starts over or the provider declines", async () => {
    const context = setup();
    const { store, stream } = context;
    await running(context, AGE);
    stream.push({ type: "reset" });
    stream.push({ type: "delta", text: NOTES });
    await tick();
    expect(store.getState().changes.map((change) => change.group)).toEqual(["creatorNotes"]);
    stream.push({ type: "error", code: "upstream_refused" });
    await tick();
    expect(store.getState()).toMatchObject({ answer: "", changes: [], ended: "failed" });
  });

  it("Stop keeps what arrived and ignores what comes after", async () => {
    const context = setup();
    const { store, stream } = context;
    await running(context, AGE);
    store.getState().stop();
    expect(stream.calls[0]?.signal.aborted).toBe(true);
    stream.push({ type: "delta", text: NOTES });
    await tick();
    expect(store.getState()).toMatchObject({ phase: "review", ended: "stopped" });
    expect(store.getState().changes).toHaveLength(1);
  });

  it.each<[name: string, text: string, end: ReworkEvent | Error | null, failure: string]>([
    ["an error", AGE, { type: "error", code: "timeout" }, "timeout"],
    ["a stream without a result", AGE, null, "stream"],
    [
      "an answer cut off inside a change",
      AGE,
      { type: "result", problems: ["incomplete"] },
      "stream",
    ],
    [
      "an answer with nothing in it",
      "Sure.",
      { type: "result", problems: ["no_summary"] },
      "stream",
    ],
    ["a request the server refuses", "", new ReworkRefused("invalid_request"), "invalid_request"],
  ])("%s fails the run and keeps the changes that arrived", async (_, text, end, failure) => {
    const context = setup();
    await running(context, text);
    if (end !== null && !(end instanceof Error)) context.stream.push(end);
    context.stream.finish(end instanceof Error ? end : undefined);
    await waitFor(() => expect(context.store.getState().phase).toBe("review"));
    expect(context.store.getState()).toMatchObject({ ended: "failed", failure });
    expect(context.store.getState().changes).toHaveLength(text === AGE ? 1 : 0);
  });

  it("decides a new entry's parts together, those that arrive later included", async () => {
    const context = setup();
    const { store, stream } = context;
    await running(context, block("entry_new_1", "", "The placeholder harbour."));
    store.getState().setGroup("entry_new_1", "rejected");
    stream.push({
      type: "delta",
      text: `${block("entry_new_1_name", "", "Harbour")}${block("entry_new_2", "", "The mill.")}`,
    });
    await tick();
    expect(acceptedChanges(store.getState()).map((change) => change.at)).toEqual([2]);
  });

  it("applies only the accepted changes; Undo leaves the fields edited since", async () => {
    const { store } = await reviewed();
    store.getState().reject(1);
    const next = store.getState().apply()?.next;
    expect(next).toMatchObject({
      description: CARD.description.replace("is 24", "is 34"),
      creatorNotes: "Calm and dry.",
      lorebook: { entries: [{ content: "The placeholder harbour." }] },
    });
    expect(store.getState()).toMatchObject({ phase: "applied", request: "", changes: [] });
    expect(isLocked(store.getState())).toBe(false);

    const typed = {
      ...CARD,
      ...next,
      creatorNotes: "Calm, dry and more.",
      lorebook: structuredClone(next?.lorebook ?? null),
    };
    expect(leftByUndo(store.getState(), typed)).toEqual(["Creator notes", "Lorebook"]);
    expect(store.getState().undo(typed)).toEqual({ description: CARD.description });
    expect(store.getState().undo(typed)).toEqual({});
  });

  it("keeps the review when the accepted changes would break a field, and names it", async () => {
    const description = `Head. ${"x".repeat(CARD_LIMITS.textLength - 12)} Tail.`;
    // Together they fit: the first change makes room for the second.
    const { store } = await reviewed(
      `${block("description", "Head. ", "")}${block("description", " Tail.", " Tails, end.")}${SUMMARY}`,
      { ...CARD, description },
    );
    store.getState().reject(0);
    expect(store.getState().apply()).toBeNull();
    expect(store.getState()).toMatchObject({
      phase: "review",
      applyProblem: { field: "Description", kind: "too_long" },
    });
    store.getState().accept(0);
    expect(store.getState().apply()?.next.description).toHaveLength(CARD_LIMITS.textLength);
  });

  it("Discard keeps the request and drops the run; another character's sheet drops both", async () => {
    const context = setup();
    const { store, stream } = context;
    await running(context, AGE);
    store.getState().discard();
    expect(stream.calls[0]?.signal.aborted).toBe(true);
    stream.push({ type: "delta", text: NOTES });
    await tick();
    expect(store.getState()).toMatchObject({
      phase: "idle",
      request: REQUEST,
      base: null,
      answer: "",
      changes: [],
    });
    store.getState().open(ID);
    expect(store.getState().request).toBe(REQUEST);
    store.getState().open(OTHER_ID);
    expect(store.getState()).toMatchObject({ characterId: OTHER_ID, request: "" });
  });

  it("waits for a sign-in that refused the run, then sends the same request once more", async () => {
    const context = setup(() => false);
    const { store, stream } = context;
    await running(context);
    stream.finish(new SignedOut());
    await waitFor(() => expect(store.getState().phase).toBe("waiting"));
    expect(isLocked(store.getState())).toBe(true);
    store.getState().setModel("model-b");
    store.getState().resume();
    store.getState().resume();
    await tick();
    expect(stream.calls).toHaveLength(2);
    expect(stream.calls[1]?.request).toEqual(stream.calls[0]?.request);
    expect(store.getState().phase).toBe("working");
  });
});
