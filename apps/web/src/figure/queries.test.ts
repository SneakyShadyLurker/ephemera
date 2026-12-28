import type { FigureProfileResponse } from "@ephemera/core";
import { QueryClient } from "@tanstack/react-query";
import type * as THREE from "three/webgpu";
import { describe, expect, it, vi } from "vitest";
import {
  diffToOverrides,
  draftFromSpec,
  nextDirtyStateAfterEdit,
  pruneDirtyAfterSave,
  pruneRevertedOnFailure,
} from "./FigureEditor.tsx";
import { commitFigureProfile, FIGURE_PROFILE_KEY, mergeFigureProfileResponse } from "./queries.ts";
import { clearZeros } from "./render/blank.ts";
import { acquireHairOutput, releaseHairBufferPool, releaseHairOutput } from "./render/strands.ts";
import { specOf } from "./testing.ts";

const CHAR_ID = "11111111-1111-4111-8111-111111111111";

const makeResponse = (
  revision: number | null,
  appearanceHash = "a".repeat(64),
  current = revision !== null,
): FigureProfileResponse => ({
  profile:
    revision === null
      ? null
      : {
          characterId: CHAR_ID,
          appearanceHash,
          subjects: [],
          revision,
          updatedAt: revision * 1000,
        },
  current,
  appearanceHash,
});

describe("mergeFigureProfileResponse and commitFigureProfile", () => {
  it("keeps a newer cached revision when a delayed older response arrives for the same or previous appearance", () => {
    const rev2 = makeResponse(2, "a".repeat(64));
    const rev1 = makeResponse(1, "a".repeat(64));
    expect(mergeFigureProfileResponse(rev2, rev1)).toBe(rev2);
    expect(mergeFigureProfileResponse(rev1, rev2)).toBe(rev2);

    // Delayed PATCH from previous appearance A (rev 4) never rolls back newer extraction B (rev 5).
    const rev5B = makeResponse(5, "b".repeat(64));
    const delayedRev4A = makeResponse(4, "a".repeat(64));
    expect(mergeFigureProfileResponse(rev5B, delayedRev4A, "a".repeat(64))).toBe(rev5B);
    expect(mergeFigureProfileResponse(rev5B, delayedRev4A)).toBe(rev5B);

    // Delayed mutation from superseded sheet A is ignored even if sheet B is at the same revision.
    const staleSheetB = {
      ...makeResponse(4, "a".repeat(64), false),
      appearanceHash: "b".repeat(64),
    };
    expect(mergeFigureProfileResponse(staleSheetB, delayedRev4A, "a".repeat(64))).toBe(staleSheetB);
  });

  it("does not cancel an in-flight GET for a newer cast while still guarding against stale null refetches", async () => {
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    const qc = new QueryClient();
    const rev1A = makeResponse(1, hashA);
    const rev1B = { ...makeResponse(1, hashA, false), appearanceHash: hashB };
    qc.setQueryData(FIGURE_PROFILE_KEY(CHAR_ID), rev1A);

    // Start a gated refetch representing readCastSheet fetching new cast B at the same row revision.
    let releaseGetB: (() => void) | undefined;
    let aborted = false;
    const getB = qc.fetchQuery({
      queryKey: FIGURE_PROFILE_KEY(CHAR_ID),
      queryFn: async ({ signal, client }) => {
        signal.addEventListener("abort", () => {
          aborted = true;
        });
        await new Promise<void>((resolve) => {
          releaseGetB = resolve;
        });
        return mergeFigureProfileResponse(
          client.getQueryData<FigureProfileResponse>(FIGURE_PROFILE_KEY(CHAR_ID)),
          rev1B,
        );
      },
    });

    // Delayed PATCH for cast A commits while GET for cast B is still in flight.
    commitFigureProfile(qc, CHAR_ID, rev1A, hashA);
    expect(aborted).toBe(false);
    releaseGetB?.();
    await getB;
    // GET B completes cleanly and installs hash B without being cancelled.
    expect(
      qc.getQueryData<FigureProfileResponse>(FIGURE_PROFILE_KEY(CHAR_ID))?.appearanceHash,
    ).toBe(hashB);

    // Conversely, a delayed stale null GET completing after rev 1 was committed is ignored by the merge.
    const staleNullGet = makeResponse(null, hashB, false);
    const mergedNull = mergeFigureProfileResponse(
      qc.getQueryData<FigureProfileResponse>(FIGURE_PROFILE_KEY(CHAR_ID)),
      staleNullGet,
    );
    expect(mergedNull.profile?.revision).toBe(1);
  });
});

describe("FigureEditor sparse dirty helpers", () => {
  it("can edit a flat chest by one millilitre and return a small stated volume to zero", () => {
    const flat = draftFromSpec(specOf({ breasts: "flat chest" }));
    expect(diffToOverrides(flat, { ...flat, breast: 1 })).toEqual({ breast: 1 });
    const stated = draftFromSpec(specOf({ breasts: "1 mL combined" }));
    expect(stated.breast).toBe(0.5);
    const { dirty } = nextDirtyStateAfterEdit(
      { dirty: {}, reverted: new Set<keyof typeof stated>() },
      stated,
      "breast",
      0,
      null,
    );
    expect(diffToOverrides(stated, { ...stated, ...dirty })).toEqual({ breast: 0 });
  });

  it("drops an unrelated reverted field during Apply or Reset without losing real post-click edits", () => {
    const base = { age: 29, height: 168 };
    const emptyReverted: ReadonlySet<keyof typeof base> = new Set();
    // Apply age edit: unrelated height revert drops immediately while PATCH is pending.
    let state: { dirty: Partial<typeof base>; reverted: ReadonlySet<keyof typeof base> } = {
      dirty: { age: 31 },
      reverted: emptyReverted,
    };
    const submitted = { ...state.dirty };
    const pendingApply = new Set<keyof typeof base>(["age"]);
    state = nextDirtyStateAfterEdit(state, base, "height", 170, pendingApply);
    state = nextDirtyStateAfterEdit(state, base, "height", 168, pendingApply);
    expect(state.dirty).toEqual({ age: 31 });
    expect(state.reverted.size).toBe(0);
    expect(pruneDirtyAfterSave(state.dirty, submitted)).toEqual({});

    // Reverting the submitted field (age) back to old base while Apply is pending stays dirty.
    let pendingAge = { dirty: { age: 31 } as Partial<typeof base>, reverted: emptyReverted };
    pendingAge = nextDirtyStateAfterEdit(pendingAge, base, "age", 29, pendingApply);
    expect(pruneDirtyAfterSave(pendingAge.dirty, { age: 31 })).toEqual({ age: 29 });

    // Reset age-only override (35 -> 29): unrelated height moved 168 -> 170 -> 168 while Reset is pending
    // is pruned on Reset success against the returned subject's resolved base, while a real edit survives.
    const lockedBase = { age: 35, height: 168 };
    const resolvedBase = { age: 29, height: 168 };
    const pendingReset = new Set<keyof typeof base>(["age", "height"]);
    let duringReset: { dirty: Partial<typeof base>; reverted: ReadonlySet<keyof typeof base> } = {
      dirty: {},
      reverted: emptyReverted,
    };
    duringReset = nextDirtyStateAfterEdit(duringReset, lockedBase, "height", 170, pendingReset);
    duringReset = nextDirtyStateAfterEdit(duringReset, lockedBase, "height", 168, pendingReset);
    expect(pruneDirtyAfterSave(duringReset.dirty, {}, resolvedBase)).toEqual({});

    const realEditDuringReset = nextDirtyStateAfterEdit(
      { dirty: {}, reverted: emptyReverted },
      lockedBase,
      "height",
      175,
      pendingReset,
    );
    expect(pruneDirtyAfterSave(realEditDuringReset.dirty, {}, resolvedBase)).toEqual({
      height: 175,
    });

    // Delayed Reset (rev 2, height 168) rejected by newer cached Refresh (rev 3, height 175):
    // pruning against the accepted cache base (175) keeps a post-click user edit to 168 intact.
    const qc = new QueryClient();
    const rev3Refresh = makeResponse(3, "a".repeat(64));
    const delayedRev2Reset = makeResponse(2, "a".repeat(64));
    commitFigureProfile(qc, CHAR_ID, rev3Refresh, "a".repeat(64));
    const accepted = commitFigureProfile(qc, CHAR_ID, delayedRev2Reset, "a".repeat(64));
    expect(accepted).toBe(rev3Refresh);
    const postClickEditTo168 = nextDirtyStateAfterEdit(
      { dirty: {}, reverted: emptyReverted },
      { age: 29, height: 180 },
      "height",
      168,
      pendingReset,
    );
    expect(pruneDirtyAfterSave(postClickEditTo168.dirty, {}, { age: 29, height: 175 })).toEqual({
      height: 168,
    });

    // Failed/conflicted Reset with an intervening Refresh replacing displayed base (168 -> 175):
    // 1) A genuine edit back to 168 after Refresh displayed 175 is NOT a revert and survives conflict.
    const refreshedBase = { age: 29, height: 175 };
    const editedAfterRefresh = nextDirtyStateAfterEdit(
      { dirty: {}, reverted: emptyReverted },
      refreshedBase,
      "height",
      168,
      pendingReset,
    );
    expect(pruneRevertedOnFailure(editedAfterRefresh.dirty, editedAfterRefresh.reverted)).toEqual({
      height: 168,
    });

    // 2) A revert back to whatever base was displayed at edit time (168 before Refresh, or 175 after Refresh)
    // is marked reverted and pruned cleanly on conflict so it cannot linger as a lock.
    let revertedOnOriginal = nextDirtyStateAfterEdit(
      { dirty: {}, reverted: emptyReverted },
      lockedBase,
      "height",
      169,
      pendingReset,
    );
    revertedOnOriginal = nextDirtyStateAfterEdit(
      revertedOnOriginal,
      lockedBase,
      "height",
      168,
      pendingReset,
    );
    expect(pruneRevertedOnFailure(revertedOnOriginal.dirty, revertedOnOriginal.reverted)).toEqual(
      {},
    );

    let revertedOnRefreshed = nextDirtyStateAfterEdit(
      { dirty: {}, reverted: emptyReverted },
      refreshedBase,
      "height",
      176,
      pendingReset,
    );
    revertedOnRefreshed = nextDirtyStateAfterEdit(
      revertedOnRefreshed,
      refreshedBase,
      "height",
      175,
      pendingReset,
    );
    expect(pruneRevertedOnFailure(revertedOnRefreshed.dirty, revertedOnRefreshed.reverted)).toEqual(
      {},
    );
  });
});

/** As much of a renderer as making a buffer asks for. */
const fakeRenderer = () =>
  ({
    backend: { device: { createBuffer: () => ({}) }, get: () => ({}) },
  }) as unknown as THREE.WebGPURenderer;

describe("loose hair GPU output buffer pool and shared zero backing", () => {
  it("reuses pooled attributes within a renderer and shares zeroed CPU backing across renderer disposal", () => {
    vi.stubGlobal("GPUBufferUsage", {});
    clearZeros();
    const rendererA = fakeRenderer();
    const first = acquireHairOutput(rendererA, 1024);
    expect(first.count).toBe(1024);
    const second = acquireHairOutput(rendererA, 1024);
    expect(second).not.toBe(first);
    // Simultaneous sitters share the same read-only zeroed CPU ArrayBuffer without reallocating.
    expect(second.array.buffer).toBe(first.array.buffer);

    releaseHairOutput(rendererA, first);
    const reused = acquireHairOutput(rendererA, 900);
    expect(reused).toBe(first);

    // Closing rendererA and opening a fresh rendererB still reuses the shared zeroed CPU backing.
    releaseHairOutput(rendererA, reused);
    releaseHairBufferPool(rendererA);
    const rendererB = fakeRenderer();
    const reopened = acquireHairOutput(rendererB, 900);
    expect(reopened).not.toBe(first);
    expect(reopened.array.buffer).toBe(first.array.buffer);
    expect(reopened.count).toBe(900);

    // Tab pagehide clears the shared CPU backing cleanly.
    clearZeros();
    const afterPagehide = acquireHairOutput(rendererB, 900);
    expect(afterPagehide.array.buffer).not.toBe(first.array.buffer);
  });
});
