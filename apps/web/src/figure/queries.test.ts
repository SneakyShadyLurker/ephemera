import type { FigureProfileResponse } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import {
  diffToOverrides,
  draftFromSpec,
  nextDirtyStateAfterEdit,
  pruneDirtyAfterSave,
  pruneRevertedOnFailure,
} from "./FigureEditor.tsx";
import { mergeFigureProfileResponse } from "./queries.ts";
import { specOf } from "./testing.ts";

const [A, B] = ["a".repeat(64), "b".repeat(64)];
const saved = (revision: number, appearanceHash = A): FigureProfileResponse => ({
  profile: { characterId: "one", appearanceHash, subjects: [], revision, updatedAt: revision },
  current: true,
  appearanceHash,
});
const nothing: FigureProfileResponse = { profile: null, current: false, appearanceHash: B };
const conflict = { ...nothing, appearanceHash: null, ageConflictRevision: 1 };

describe("a figure's answers out of order", () => {
  it.each([
    ["a later save over an earlier one", saved(1), saved(2), undefined, "next"],
    ["never an earlier save over a later one", saved(2), saved(1), undefined, "kept"],
    ["never an empty answer over a save", saved(1), nothing, undefined, "kept"],
    ["never a save of an older card", saved(4, B), saved(5), A, "kept"],
    ["a refusal over a save", saved(2), conflict, undefined, "next"],
    ["never a late save over a refusal", conflict, saved(2), A, "kept"],
  ] as const)("take %s", (_, before, next, expected, wins) => {
    expect(mergeFigureProfileResponse(before, next, expected)).toBe(
      wins === "next" ? next : before,
    );
  });

  it("take the notebook's changes from whichever is newer", () => {
    const edited = { ...saved(4), memory: { revision: 1, sheetRevision: 3, changes: [] } };
    const forgotten = { ...saved(3), memory: { revision: 2, sheetRevision: 3, changes: [] } };
    for (const merged of [
      mergeFigureProfileResponse(edited, forgotten),
      mergeFigureProfileResponse(forgotten, edited),
    ])
      expect(merged).toEqual({ ...edited, memory: forgotten.memory });
  });
});

describe("the anatomy editor's unsaved edits", () => {
  type Draft = { age: number; height: number };
  const base: Draft = { age: 29, height: 168 };
  const saving = new Set<keyof Draft>(["age"]);
  const edits = (from: Partial<Draft>, ...heights: number[]) =>
    heights.reduce(
      (state, height) => nextDirtyStateAfterEdit(state, base, "height", height, saving),
      { dirty: from, reverted: new Set() as ReadonlySet<keyof Draft> },
    );

  it("survive a save under way, unless they were taken back", () => {
    expect(pruneDirtyAfterSave(edits({ age: 31 }, 170).dirty, { age: 31 })).toEqual({
      height: 170,
    });
    expect(pruneDirtyAfterSave(edits({ age: 31 }, 170, 168).dirty, { age: 31 })).toEqual({});
    // Taken back to what it was, the submitted field itself has to be saved again.
    const back = nextDirtyStateAfterEdit(edits({ age: 31 }), base, "age", 29, saving);
    expect(pruneDirtyAfterSave(back.dirty, { age: 31 })).toEqual({ age: 29 });
  });

  it("survive a refused save, unless they were taken back", () => {
    const all = new Set<keyof Draft>(["age", "height"]);
    const edited = nextDirtyStateAfterEdit(edits({}), base, "height", 175, all);
    expect(pruneRevertedOnFailure(edited.dirty, edited.reverted)).toEqual({ height: 175 });
    const back = nextDirtyStateAfterEdit(edited, base, "height", 168, all);
    expect(pruneRevertedOnFailure(back.dirty, back.reverted)).toEqual({});
  });

  it("releases a reverted hairstyle so refreshed strokes can show through", () => {
    const saved = { dressing: { part: 7, oil: 0.2 } };
    const edit = { dirty: { dressing: { part: 12, oil: 0.2 } }, reverted: new Set<"dressing">() };
    const back = { oil: 0.2, part: 7 };
    expect(nextDirtyStateAfterEdit(edit, saved, "dressing", back, null).dirty).toEqual({});
    const during = nextDirtyStateAfterEdit(edit, saved, "dressing", back, new Set(["dressing"]));
    expect(pruneDirtyAfterSave(during.dirty, edit.dirty)).toEqual(saved);
    expect(pruneDirtyAfterSave(during.dirty, {}, saved)).toEqual({});
    expect(pruneDirtyAfterSave(during.dirty, saved)).toEqual({});
  });

  it("send only what differs from the card, down to a volume of nothing", () => {
    const stated = draftFromSpec(specOf({ breasts: "1 mL combined" }));
    expect(diffToOverrides(stated, stated)).toBeNull();
    expect(diffToOverrides(stated, { ...stated, breast: 0 })).toEqual({ breast: 0 });
  });

  it("keeps body texture (bodyGrain) separate from facial pore contrast (face.skinGrain)", () => {
    const locked = draftFromSpec(specOf({}), { face: { skinGrain: 1.2 } });
    expect(locked.skinGrain).toBe(1.2);
    expect(diffToOverrides(locked, { ...locked, bodyGrain: 0.5 })).toEqual({
      skin: { grain: 0.5 },
    });
    expect(diffToOverrides(locked, { ...locked, skinGrain: null })).toEqual({
      face: { skinGrain: null },
    });
  });
});
