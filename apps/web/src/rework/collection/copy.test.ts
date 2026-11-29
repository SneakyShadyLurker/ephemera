import { describe, expect, it } from "vitest";
import { dockLine, FAILURE, rowStatus, runSummary } from "./copy.ts";
import type { CardRun, CardSave, CollectionCard, CollectionState } from "./store.ts";

const run = (extra: Partial<CardRun> = {}): CardRun => ({
  placed: 0,
  accepted: 0,
  unplaced: 0,
  summary: true,
  ended: "complete",
  failure: null,
  ...extra,
});

const card = (extra: Partial<CollectionCard> = {}): CollectionCard => ({
  id: "a",
  name: "Ada",
  portrait: null,
  caption: "",
  step: "ended",
  refused: null,
  run: null,
  store: null,
  revision: 1,
  save: null,
  ...extra,
});

const save = (extra: Partial<CardSave> = {}): CardSave => ({
  patch: null,
  previous: null,
  revision: 2,
  count: 2,
  outcome: "saved",
  undo: null,
  ...extra,
});

type DockState = Pick<
  CollectionState,
  "phase" | "cards" | "applyProblem" | "progress" | "lastPass"
>;
const dock = (extra: Partial<DockState>): DockState => ({
  phase: "review",
  cards: [],
  applyProblem: null,
  progress: null,
  lastPass: null,
  ...extra,
});

describe("rowStatus", () => {
  it("says where each card stands, in the spec's words", () => {
    expect(rowStatus(card({ step: "waiting" })).text).toBe("Waiting");
    expect(rowStatus(card({ step: "streaming", run: run({ ended: null }) }))).toEqual({
      text: "Reading",
      failure: false,
      reading: true,
    });
    expect(rowStatus(card({ step: "streaming", run: run({ placed: 1, ended: null }) })).text).toBe(
      "Reading, 1 change",
    );
    expect(rowStatus(card({ run: run({ placed: 3, accepted: 3 }) })).text).toBe("3 changes");
    expect(rowStatus(card({ run: run({ placed: 3, accepted: 1 }) })).text).toBe("1 of 3 accepted");
    expect(rowStatus(card({ run: run({ placed: 2, accepted: 2, ended: "stopped" }) })).text).toBe(
      "Stopped, 2 changes",
    );
    expect(
      rowStatus(card({ run: run({ placed: 2, accepted: 2, ended: "failed", failure: "stream" }) }))
        .text,
    ).toBe("Cut off, 2 changes");
    expect(rowStatus(card({ run: run() })).text).toBe("No changes suggested");
  });

  it("gives every failure a reason in ember, a stop in reed", () => {
    expect(rowStatus(card({ refused: "too_large" }))).toEqual({
      text: "Too long for this model",
      failure: true,
      reading: false,
    });
    expect(rowStatus(card({ refused: "not_found" })).text).toBe("Deleted");
    expect(rowStatus(card({ run: run({ ended: "stopped", summary: false }) }))).toEqual({
      text: "Stopped",
      failure: false,
      reading: false,
    });
    for (const reason of Object.values(FAILURE)) expect(reason).not.toBe("");
  });

  it("says what Apply and Undo did", () => {
    const changed = run({ placed: 2, accepted: 2 });
    expect(rowStatus(card({ run: changed, save: save() })).text).toBe("Saved");
    expect(rowStatus(card({ run: changed, save: save({ outcome: "conflict" }) })).text).toBe(
      "Edited since, skipped",
    );
    expect(rowStatus(card({ run: changed, save: save({ outcome: "unreachable" }) }))).toMatchObject(
      { text: "Not saved", failure: true },
    );
    expect(rowStatus(card({ run: changed, save: save({ undo: "restored" }) })).text).toBe(
      "Restored",
    );
    expect(rowStatus(card({ run: changed, save: save({ undo: "conflict" }) })).text).toBe(
      "Edited since, left as it is",
    );
  });
});

describe("runSummary", () => {
  it("names the unread cards after Stop and nothing while the run works", () => {
    const cards = [card({ step: "waiting" }), card({ step: "waiting" }), card({ run: run() })];
    expect(runSummary({ phase: "review", stopped: true, cards })).toBe(
      "Stopped. 2 characters were not read.",
    );
    expect(runSummary({ phase: "running", stopped: false, cards })).toBeNull();
    expect(runSummary({ phase: "review", stopped: false, cards: [card({ run: run() })] })).toBe(
      null,
    );
  });
});

describe("dockLine", () => {
  it("counts progress, totals and the empty results", () => {
    expect(
      dockLine(
        dock({
          phase: "running",
          cards: [card({ run: run({ placed: 2, accepted: 2 }) }), card({ step: "waiting" })],
        }),
      ),
    ).toMatchObject({ line: "1 of 2 finished", meta: "2 changes in 1 character" });
    expect(dockLine(dock({ cards: [card({ run: run({ placed: 3, accepted: 2 }) })] })).line).toBe(
      "2 changes in 1 character to apply, 1 rejected",
    );
    expect(dockLine(dock({ cards: [card({ run: run() })] })).line).toBe(
      "No character needed a change.",
    );
    expect(dockLine(dock({ cards: [card({ refused: "not_found" })] })).line).toBe(
      "No character could be reworked.",
    );
  });

  it("says a refused Apply as a failure with the count", () => {
    const words = dockLine(
      dock({
        cards: [card({ run: run({ placed: 1, accepted: 1 }) })],
        applyProblem: { field: "Name", kind: "empty", ids: ["a"] },
      }),
    );
    expect(words).toMatchObject({
      line: "1 character can't be applied as selected.",
      failure: true,
    });
  });

  it("reports the write passes", () => {
    expect(
      dockLine(dock({ phase: "saving", progress: { pass: "apply", done: 1, total: 3 } })).line,
    ).toBe("Saving 2 of 3");
    const applied = dockLine(
      dock({
        phase: "applied",
        lastPass: "apply",
        cards: [
          card({ save: save() }),
          card({ save: save({ outcome: "conflict" }) }),
          card({ save: save({ outcome: "gone" }) }),
        ],
      }),
    );
    expect(applied).toMatchObject({
      line: "Saved 2 changes in 1 character.",
      meta: "1 edited since, skipped. 1 not saved.",
    });
    const undone = dockLine(
      dock({
        phase: "applied",
        lastPass: "undo",
        cards: [
          card({ save: save({ undo: "restored" }) }),
          card({ save: save({ undo: "conflict" }) }),
        ],
      }),
    );
    expect(undone).toMatchObject({
      line: "Undo restored 2 changes in 1 character.",
      meta: "1 edited since, left as it is.",
    });
  });
});
