import {
  type CastSheetEntry,
  clampFigureExtractAnswer,
  emptyCastAnchor,
  emptyCastState,
  type FigureProfileResponse,
  figureAppearanceHash,
  figureExtractAnswerSchema,
  resolveFigureSubject,
} from "@ephemera/core";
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
import { currentFigures, figurePeople } from "./people.ts";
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

it("requires a current adult cast age before fitting or reusing a figure", () => {
  const tags = ["Subject"];
  const entry = (age: string, fields: Partial<CastSheetEntry["anchor"]> = {}) => ({
    id: CHAR_ID,
    role: "principal" as const,
    anchor: { ...emptyCastAnchor("Mara", "female"), age, ...fields },
    known: { age: "late twenties" },
    aka: [],
  });
  const cast = (age: string, fields: Partial<CastSheetEntry["anchor"]> = {}) => ({
    current: true,
    sheet: {
      characterId: CHAR_ID,
      revision: 1,
      updatedAt: 1,
      fingerprint: "a".repeat(64),
      entries: [entry(age, fields)],
    },
  });
  const saved = (age: string, extractedAge: number, edit?: number) => {
    const result = figureExtractAnswerSchema.parse(
      clampFigureExtractAnswer({ subjects: [{ name: "Mara", age: extractedAge }] }),
    );
    const profile = makeResponse(1, figureAppearanceHash([entry(age)], tags));
    if (!profile.profile) throw new Error("Missing test profile");
    profile.profile.subjects.push(
      resolveFigureSubject({
        entry: entry(age),
        extracted: result.subjects[0],
        overrides: edit === undefined ? undefined : { age: edit },
      }),
    );
    return profile;
  };
  const clamped = saved("14", 14);
  expect(clamped.profile?.subjects[0]?.spec.age).toBe(18);
  expect(figurePeople(cast("14"), clamped, tags)).toEqual([]);
  expect(figurePeople(cast("16"), saved("16", 16, 29), tags)).toEqual([]);
  for (const age of ["", "late teens", "16, looks 25", "25, looks 16", "about 21", "30 months"]) {
    expect(figurePeople(cast(age)), age).toEqual([]);
    expect(figurePeople(cast(age), saved(age, 25), tags), age).toEqual([]);
  }
  const adult = saved("twenty-four years old", 24, 28);
  const measuredAge = adult.profile?.subjects[0]?.extracted;
  if (!measuredAge) throw new Error("Missing extracted age");
  const copied = cast("twenty-four years old");
  const original = copied.sheet.entries[0];
  if (!original) throw new Error("Missing subject");
  original.known.age = original.anchor.age;
  // Neither an edit nor a year saved under the old age range is a
  // separate observation. Only a direct reading of this card suffices.
  expect(figurePeople(copied)).toEqual([]);
  expect(figurePeople(copied, adult, tags)).toEqual([]);
  expect(figurePeople(cast("twenty-four years old"), adult, tags)).toEqual([]);
  measuredAge.ageSource = copied.sheet.fingerprint;
  expect(figurePeople(copied, adult, tags)).toHaveLength(1);
  copied.sheet.fingerprint = "b".repeat(64);
  expect(figurePeople(copied, adult, tags)).toEqual([]);
  expect(figurePeople(cast("twenty-four years old"), adult, tags)[0]?.spec).toMatchObject({
    age: 28,
    statedAdult: true,
  });
  for (const description of [
    { build: "petite, looks about 14" },
    { face: "appears to be sixteen" },
    { eyes: "those of a 15-year-old" },
    { skin: "apparent age: 17" },
    { height: "child-sized" },
    { hair: "braids, preteen appearance" },
    { face: "looks no older than fourteen" },
    { face: "looks like she's 14" },
    { face: "could pass for 14" },
    { build: "looks between 13 and 15" },
    { build: "looks 14 in person" },
    { face: "looks like a middle schooler" },
    { face: "looks like a kid" },
    { build: "looks like a small child" },
    { build: "pubescent build" },
    { build: "childish body" },
    { face: "looks five years younger" },
    { build: "looks like a high school student" },
    { face: "looks 12ish" },
    { height: "typical of preteens" },
    { build: "juvenile build" },
    { build: "petite, looks underaged" },
    { build: "under aged body" },
    { build: "preadolescent build" },
    { face: "often mistaken for 15" },
    { face: "could be taken for fourteen" },
    { face: "looks like an 8th grader" },
    { face: "looks like a schoolkid" },
    { skin: "acne scars from her teens, still looks 16" },
    { face: "indistinguishable from a child" },
    { build: "having a child's proportions" },
    { build: "slight body unchanged since her early teens" },
    { build: "looks like a student from middle school" },
    { face: "people mistake her for 15" },
    { face: "could have passed for 14" },
    { face: "looks young, maybe 15" },
    { face: "looks barely over twelve" },
    { build: "petite, stopped aging at 14" },
    { build: "body frozen at 15" },
    { build: "slight, never hit puberty" },
    { build: "pre puberty body" },
    { build: "body stuck in early adolescence" },
    { build: "shota build" },
    { face: "unchanged since she was thirteen" },
    { build: "after having child-like proportions" },
    { face: "looks like she's still in junior high" },
    { face: "looks like she belongs in 7th grade" },
    { face: "looks like she is in seventh grade" },
    { build: "the figure of a girl of 13" },
    { face: "looks half her age" },
    { face: "looks a decade younger" },
    { breasts: "small, still going through puberty" },
    { build: "slight build, in the middle of puberty" },
    { face: "looks younger than her age" },
    { face: "looks a couple of years younger" },
    { face: "looks a few years younger" },
    { face: "looks years younger" },
    { face: "looks younger than her years" },
    { face: "looks a lot younger" },
    { build: "slight, barely fourteen" },
    { build: "youthful, maybe 15" },
    { build: "petite, no older than 15" },
    { face: "looks 14 in photos" },
    { hair: "tied in two buns, still looks 14" },
    { face: "looks seventeen with a scar under one eye" },
  ]) {
    const conflicting = cast("19", description);
    expect(figurePeople(conflicting, adult, tags), JSON.stringify(description)).toEqual([]);
  }
  for (const [age, build] of [
    ["24", "hasn't aged in ten years"],
    ["21", "stopped aging six years ago"],
    ["22", "unchanged for the past six years"],
  ] as const) {
    expect(figurePeople(cast(age, { build })), build).toEqual([]);
  }
  expect(figurePeople(cast("24", { build: "stopped aging six years ago" }))).toHaveLength(1);
  const measured = cast("30", {
    height: "appears 1.65 m (5 ft 5 in)",
    build: "petite, size 12, 16% body fat",
    hair: "14 cm",
    skin: "a minor scar",
    face: "looks five years younger",
  });
  expect(figurePeople(measured)).toHaveLength(1);
  for (const build of [
    "faint stretch marks from 2 children",
    "soft belly after three kids",
    "curvy, hips widened by 2 children",
    "acne scars from her teens",
    "ex high school swimmer, broad shoulders",
    "visibly defined six-pack",
    "visibly stronger on one side",
    "looks black with 2 silver streaks",
    "soft belly, mom of two kids",
    "soft belly from having kids",
    "stretch marks from carrying 2 children",
    "breasts soft from nursing her children",
    "filled out after puberty",
    "freckles since childhood",
    "hasn't aged in ten years",
    "scar from seventh grade",
    "freckles since junior high",
    "looks half her age",
    "looks two decades younger",
    "looks a few years younger",
    "looks years younger",
    "visibly tattooed, 2 dragons on her back",
    "looks windswept, tied in 2 buns",
    "visibly pierced, 3 rings in her ear",
    "looks stern, wearing 3 thin metal rings",
    "small scar under one eye",
    "beauty mark under one breast",
    "visibly scarred over 1 eye",
    "looks stern, 1 eyebrow pierced",
    "looks rugged, 3 day stubble",
    "visibly pregnant, 6 months along",
  ]) {
    expect(figurePeople(cast("38", { build })), build).toHaveLength(1);
  }
  const tall = cast("34", {
    height: "nearly 6 foot",
    weight: "looks 10 pounds underweight",
    skin: "appears to have 3 moles",
  });
  const [person] = tall.sheet.entries;
  if (!person) throw new Error("Missing subject");
  for (const age of ["around 30", "middle-aged", "early to mid thirties"]) {
    person.known.age = age;
    expect(figurePeople(tall), age).toHaveLength(1);
  }
  // A prior model reading or an edited age cannot fill in missing or
  // conflicting evidence from the current sheet, even on a cache hit.
  for (const visibleAge of ["", "14", "late teens", "young", "19 but looks 14"]) {
    const sheet = cast("twenty-four years old");
    const subject = sheet.sheet.entries[0];
    if (!subject) throw new Error("Missing subject");
    subject.known.age = visibleAge;
    expect(figurePeople(sheet, adult, tags), visibleAge).toEqual([]);
    expect(figurePeople(sheet), visibleAge).toEqual([]);
  }
  const refused = { ...makeResponse(null), appearanceHash: null, ageConflictRevision: 1 };
  expect(figurePeople(measured, refused, tags)).toEqual([]);
  expect(figurePeople(measured, { ...refused, ageConflictRevision: 0 }, tags)).toHaveLength(1);
  expect(figurePeople({ ...cast("24"), current: false }, adult, tags)).toEqual([]);
  const changed = cast("17");
  const stale = {
    ...adult,
    current: false,
    appearanceHash: figureAppearanceHash(changed.sheet.entries, tags),
  };
  expect(figurePeople(changed, stale, tags)).toEqual([]);
  const mixed = cast("16");
  const other = { ...entry("18"), id: "22222222-2222-4222-8222-222222222222" };
  mixed.sheet.entries.push(other);
  expect(figurePeople(mixed, adult, tags).map(({ id, spec }) => [id, spec.age])).toEqual([
    [other.id, 18],
  ]);
  const hash = figureAppearanceHash(mixed.sheet.entries, tags);
  const selected = resolveFigureSubject({ entry: other, overrides: { height: 175 } });
  const group = makeResponse(2, hash);
  if (!group.profile) throw new Error("Missing group");
  group.profile.subjects = [selected];
  expect(figurePeople(mixed, group, tags)).toMatchObject([
    { id: other.id, spec: { height: 175, seed: selected.seed } },
  ]);
  // A stale full row with one prior match cannot transfer that person's
  // edits to a different person after filtering the cast down to one.
  expect(
    figurePeople(mixed, { ...adult, current: false, appearanceHash: hash }, tags),
  ).toMatchObject([{ id: other.id, spec: { age: 18 } }]);
});

it("updates the matching person's current values without exposing undiscovered changes or editing the original", () => {
  const entry: CastSheetEntry = {
    id: CHAR_ID,
    role: "principal",
    aka: [],
    known: { age: "late twenties" },
    anchor: { ...emptyCastAnchor("Mara", "female"), age: "29", breasts: "UK 30C" },
  };
  const sheet = {
    characterId: CHAR_ID,
    revision: 7,
    updatedAt: 10,
    fingerprint: "b".repeat(64),
    entries: [entry],
  };
  const people = figurePeople({ sheet, current: true });
  const base = people[0];
  if (!base) throw new Error("Missing base figure");
  const memory = {
    revision: 4,
    sheetRevision: 7,
    changes: [{ id: entry.id, chest: { augmented: true, addedMl: 350 } }],
  };
  const rebound = { ...entry, id: "in-chat" };
  const currentEntry = {
    ...rebound,
    state: emptyCastState(true),
    developments: { build: "32 weeks pregnant" },
  };
  const live = {
    sheet: { ...sheet, entries: [rebound] },
    corrections: {},
    register: {
      entries: [currentEntry],
    },
  };
  const permanent = currentFigures(people, sheet, "", memory, live).get(entry.id);
  if (!permanent) throw new Error("Missing current measurements");
  expect(permanent.spec.breast).toBe(base.spec.breast + 350);
  expect(permanent.spec.pregnancyWeeks).toBeUndefined();
  const visible = {
    ...live,
    register: {
      entries: [
        {
          ...currentEntry,
          discovered: {
            build: {
              value: "32 weeks pregnant",
              basis: "seen" as const,
              evidence: "32 weeks pregnant",
            },
          },
        },
      ],
    },
  };
  const combined = currentFigures(people, sheet, "", memory, visible).get(entry.id);
  if (!combined) throw new Error("Missing combined changes");
  expect(combined.spec).toMatchObject({ pregnancyWeeks: 32, liveCast: true, seed: base.spec.seed });
  expect(combined.spec.breast).toBeGreaterThan(permanent.spec.breast);
  expect(combined.specKey).not.toBe(permanent.specKey);
  const earlier = { ...memory, changes: [{ id: entry.id, waist: 62 }] };
  const grown = currentFigures(people, sheet, "", earlier, visible).get(entry.id);
  expect(grown?.spec).toMatchObject({ pregnancyWeeks: 32, girths: { waist: 62 } });
  expect(grown?.spec.measuredPregnancyWeeks).toBeUndefined();
  // A correction replaces that discovery, even when it clears the field.
  // Unrelated changes in memory still apply.
  for (const build of ["slender and athletic", ""]) {
    const corrected = currentFigures(people, sheet, "", memory, {
      ...visible,
      corrections: { [rebound.id]: { anchor: { build }, state: {} } },
    });
    expect(corrected.get(entry.id)?.spec).toEqual(permanent.spec);
  }
  const updated = {
    ...visible,
    corrections: {
      [rebound.id]: {
        anchor: { build: "no longer pregnant", breasts: "implants removed" },
        state: {},
      },
    },
  };
  expect(currentFigures(people, sheet, "", memory, updated).size).toBe(0);
  expect(currentFigures(people, sheet, "", memory).get(entry.id)?.specKey).toBe(permanent.specKey);
  expect(currentFigures(people, { ...sheet, revision: 8 }, "", memory, visible).size).toBe(0);
  expect(base.spec.pregnancyWeeks).toBeUndefined();
  expect(base.spec.intimate.breasts.shape).not.toBe("augmented");
});

describe("mergeFigureProfileResponse and commitFigureProfile", () => {
  it("keeps the newest profile and notebook revisions independently across a delayed save", () => {
    const saved = {
      ...makeResponse(4),
      memory: { revision: 1, sheetRevision: 3, changes: [{ id: CHAR_ID, weight: 62 }] },
    };
    const forgotten = {
      ...makeResponse(3),
      memory: { revision: 2, sheetRevision: 3, changes: [] },
    };
    for (const [a, b] of [
      [saved, forgotten],
      [forgotten, saved],
    ] as const) {
      expect(mergeFigureProfileResponse(a, b)).toEqual({ ...saved, memory: forgotten.memory });
    }
  });

  it("keeps a newer cached revision when a delayed older response arrives for the same or previous appearance", () => {
    const rev2 = makeResponse(2, "a".repeat(64));
    const rev1 = makeResponse(1, "a".repeat(64));
    expect(mergeFigureProfileResponse(rev2, rev1)).toBe(rev2);
    expect(mergeFigureProfileResponse(rev1, rev2)).toBe(rev2);
    const conflict = { ...makeResponse(null), appearanceHash: null, ageConflictRevision: 1 };
    expect(mergeFigureProfileResponse(rev2, conflict)).toBe(conflict);
    expect(mergeFigureProfileResponse(conflict, rev2, rev2.appearanceHash)).toBe(conflict);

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
