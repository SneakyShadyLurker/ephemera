import {
  type CastAnchor,
  type CastSheetEntry,
  emptyCastAnchor,
  emptyCastState,
  FIGURE_PORTRAIT_COEFFICIENTS,
  type FigureProfileResponse,
  figureAppearanceHash,
  resolveFigureSubject,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { chatFigureStatus, currentFigures, figurePeople } from "./people.ts";

const tags = ["Subject"];
const FINGERPRINT = "a".repeat(64);
const entryOf = (
  id: number,
  anchor: Partial<CastAnchor>,
  visibleAge = "late twenties",
): CastSheetEntry => ({
  id: `${id}1111111-1111-4111-8111-111111111111`,
  role: "principal",
  aka: [],
  known: { age: visibleAge },
  anchor: { ...emptyCastAnchor("Mara", "female"), ...anchor },
});
const castOf = (...entries: CastSheetEntry[]) => ({
  current: true,
  sheet: {
    characterId: "11111111-1111-4111-8111-111111111111",
    revision: 7,
    updatedAt: 1,
    fingerprint: FINGERPRINT,
    entries,
  },
});
/** What the server saved for these people as they are now. */
const savedOf = (
  entries: CastSheetEntry[],
  subjects: Omit<Parameters<typeof resolveFigureSubject>[0], "entry">[],
): FigureProfileResponse => {
  const appearanceHash = figureAppearanceHash(entries, tags);
  return {
    current: true,
    appearanceHash,
    profile: {
      characterId: "11111111-1111-4111-8111-111111111111",
      appearanceHash,
      revision: 1,
      updatedAt: 1,
      subjects: entries.map((entry, i) => resolveFigureSubject({ entry, ...subjects[i] })),
    },
  };
};

describe("the people with a figure", () => {
  it.each(["17", "14", "", "late teens", "16, looks 25", "25, looks 16"])(
    "leave out someone whose age reads %j, whatever a saved fit or edit says",
    (age) => {
      const entry = entryOf(1, { age });
      const saved = savedOf(
        [entry],
        [{ extracted: { name: "Mara", age: 25 }, overrides: { age: 29 } }],
      );
      expect(figurePeople(castOf(entry))).toEqual([]);
      expect(figurePeople(castOf(entry), saved, tags)).toEqual([]);
    },
  );

  it("include an adult with the edits made to their figure", () => {
    const entry = entryOf(1, { age: "24" });
    const saved = savedOf([entry], [{ overrides: { age: 28, height: 175 } }]);
    expect(figurePeople(castOf(entry), saved, tags)).toMatchObject([
      { id: entry.id, spec: { age: 28, height: 175, statedAdult: true } },
    ]);
    expect(figurePeople({ ...castOf(entry), current: false }, saved, tags)).toEqual([]);
    const refused = { ...saved, profile: null, ageConflictRevision: 7 };
    expect(figurePeople(castOf(entry), refused, tags)).toEqual([]);
  });

  it("wait for an apparent age read from this very card where the cast only copied the year", () => {
    const entry = entryOf(1, { age: "24" }, "24");
    const read = (ageSource?: string) =>
      figurePeople(
        castOf(entry),
        savedOf(
          [entry],
          [{ extracted: { name: "Mara", age: 24, ...(ageSource && { ageSource }) } }],
        ),
        tags,
      );
    expect(figurePeople(castOf(entry))).toEqual([]);
    expect(read()).toEqual([]);
    expect(read("b".repeat(64))).toEqual([]);
    expect(read(FINGERPRINT)).toHaveLength(1);
  });

  it("keep their own edits when a neighbour has no figure", () => {
    const hidden = entryOf(1, { age: "16" });
    const shown = entryOf(2, { age: "31", name: "Ilse" });
    const saved = savedOf(
      [hidden, shown],
      [{ overrides: { height: 150 } }, { overrides: { height: 181 } }],
    );
    expect(figurePeople(castOf(hidden, shown), saved, tags)).toMatchObject([
      { id: shown.id, spec: { height: 181 } },
    ]);
  });
});

it("shows what the story changed once it is seen, and leaves the card's figure alone", () => {
  const entry = entryOf(1, {
    age: "29",
    breasts: "UK 30C",
    hair: "long black hair",
    eyes: "brown",
  });
  const cast = castOf(entry);
  const { sheet } = cast;
  const people = figurePeople(cast);
  const [base] = people;
  if (!base) throw new Error("Nobody is drawn");
  const memory = {
    revision: 4,
    sheetRevision: 7,
    changes: [{ id: entry.id, chest: { augmented: true, addedMl: 350 } }],
  };
  /** The chat's own copy of the person, 32 weeks pregnant whether anybody saw it or not. */
  const chat = (seen: boolean, correction?: string) => ({
    sheet: { ...sheet, entries: [{ ...entry, id: "in-chat" }] },
    corrections:
      correction === undefined ? {} : { "in-chat": { anchor: { build: correction }, state: {} } },
    register: {
      entries: [
        {
          ...entry,
          id: "in-chat",
          state: emptyCastState(true),
          developments: { build: "32 weeks pregnant" },
          ...(seen && {
            discovered: {
              build: { value: "32 weeks pregnant", basis: "seen" as const, evidence: "it shows" },
            },
          }),
        },
      ],
    },
  });
  const specWith = (live?: ReturnType<typeof chat>) =>
    currentFigures(people, sheet, memory, live).get(entry.id)?.spec;

  expect(specWith()?.breast).toBe(base.spec.breast + 350);
  expect(specWith(chat(false))).toEqual(specWith());
  expect(specWith(chat(true))).toMatchObject({
    pregnancyWeeks: 32,
    liveCast: true,
    seed: base.spec.seed,
  });
  expect(specWith(chat(true, "slender"))).toEqual(specWith());
  expect(currentFigures(people, { ...sheet, revision: 8 }, memory, chat(true)).size).toBe(0);
  const visible = chat(true);
  const look = { hair: "wet copper pixie", eyes: "left blue, right green" };
  const [actor] = visible.register.entries;
  if (!actor) throw new Error("Missing actor");
  const developments = { ...actor.developments, ...look };
  const seen = (value: string) => ({ value, basis: "seen" as const, evidence: "a closer look" });
  const view = (show: boolean) =>
    currentFigures(people, sheet, memory, {
      ...visible,
      register: {
        entries: [
          {
            ...actor,
            developments,
            ...(show && { discovered: { hair: seen(look.hair), eyes: seen(look.eyes) } }),
          },
        ],
      },
    }).get(entry.id);
  expect(view(false)?.spec.hair).toEqual(base.spec.hair);
  expect(view(true)).toMatchObject({
    spec: {
      liveCast: true,
      hair: { style: "Pixie", condition: "Wet" },
      eyes: { right: expect.anything() },
    },
    currentColours: { hair: true, eyes: true },
  });
  const matched = figurePeople(
    cast,
    savedOf(
      [entry],
      [
        {
          portraitFace: {
            coefficients: Array(FIGURE_PORTRAIT_COEFFICIENTS).fill(0),
            details: { traits: {}, iris: [0.1, 0.2, 0.3] },
            hair: { root: [0.3, 0.2, 0.1], tip: [0.3, 0.2, 0.1] },
          },
        },
      ],
    ),
    tags,
  );
  const haircut = "now wet black French braid";
  const braided = currentFigures(matched, sheet, memory, {
    ...visible,
    register: {
      entries: [
        {
          ...actor,
          developments: { hair: haircut },
          discovered: { hair: seen(haircut) },
        },
      ],
    },
  }).get(entry.id);
  expect(braided).toMatchObject({
    spec: { hair: { style: "French braid", condition: "Wet", root: [0.3, 0.2, 0.1] } },
    currentColours: { hair: false, eyes: false },
  });
  const corrected = currentFigures(
    matched,
    sheet,
    {
      ...memory,
      changes: [{ id: entry.id, eyes: { left: { inner: [0, 1, 0], outer: [0, 1, 0] } } }],
    },
    {
      ...visible,
      corrections: { "in-chat": { anchor: { eyes: "brown" }, state: {} } },
      register: { entries: [{ ...actor, developments: {}, discovered: {} }] },
    },
  );
  expect(corrected.size).toBe(0);
  const afterCut = (hair: string) =>
    currentFigures(
      matched,
      sheet,
      {
        ...memory,
        changes: [{ id: entry.id, hair: { style: "Pixie", condition: "Wet", sides: 0.003 } }],
      },
      {
        ...visible,
        corrections: { "in-chat": { anchor: { hair }, state: {} } },
        register: { entries: [{ ...actor, developments: {}, discovered: {} }] },
      },
    ).get(entry.id);
  expect(afterCut(entry.anchor.hair)).toBeUndefined();
  const short = afterCut("short blonde hair")?.spec.hair;
  expect(short?.style).toBeUndefined();
  expect(short?.condition).not.toBe("Wet");
  expect(short?.sides).toBe(short?.length);
  expect(afterCut("copper tips")?.spec.hair).toMatchObject({
    style: "Pixie",
    condition: "Wet",
    sides: 0.003,
  });
  const partial = currentFigures(matched, sheet, memory, {
    ...visible,
    corrections: {
      "in-chat": { anchor: { hair: "copper tips", eyes: "right eye is now violet" }, state: {} },
    },
  }).get(entry.id);
  expect(partial?.spec).toMatchObject({
    eyes: { inner: [0.1, 0.2, 0.3], right: expect.anything() },
    hair: { root: [0.3, 0.2, 0.1], tip: view(true)?.spec.hair.root },
  });
  expect(base.spec.hair.style).not.toBe("Pixie");
  expect(base.spec.eyes.right).toBeUndefined();
  expect(base.spec.pregnancyWeeks).toBeUndefined();
});

describe("a chat's figures", () => {
  const pair = { cast: 2, conflicting: 0, confirmed: 2, current: true, readable: true };
  it.each([
    ["everyone is measured", {}, "ready"],
    ["the measurements are missing or old", { current: false }, "unread"],
    [
      "no model can measure, but the page can estimate",
      { current: false, readable: false },
      "unread",
    ],
    ["one of them is no adult by the card", { conflicting: 1, confirmed: 1 }, "none"],
    ["the same, unmeasured", { conflicting: 1, confirmed: 1, current: false }, "none"],
    ["an age is still open and a model can read it", { confirmed: 1, current: false }, "unread"],
    [
      "an age is still open and nothing can",
      { confirmed: 1, current: false, readable: false },
      "none",
    ],
    ["an age is open again after an edit to the card", { confirmed: 1 }, "unread"],
    ["the card names nobody", { cast: 0, confirmed: 0 }, "none"],
  ] as const)("when %s", (_, change, status) => {
    expect(chatFigureStatus({ ...pair, ...change })).toBe(status);
  });
});
