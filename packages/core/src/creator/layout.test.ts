import { describe, expect, it } from "vitest";
import {
  type BoxedCover,
  boxedCover,
  coverLayout,
  DIPTYCH_SLOTS,
  type GridBox,
  isTitleSlot,
  mossPixels,
  PERSON_SLOTS,
  personBoxes,
  personSlots,
  TITLE_SLOTS,
  type TitleSlot,
  titleBox,
} from "./layout.ts";

const MOSS = { width: 1024, height: 1536 };

/** Every picture the table can lay out: its cover, its people's slots and its title. */
const pictures: { cover: BoxedCover; slots: readonly string[]; title: TitleSlot | null }[] = [
  { cover: "group", slots: PERSON_SLOTS[2], title: null },
  { cover: "group", slots: PERSON_SLOTS[3], title: null },
  { cover: "diptych", slots: DIPTYCH_SLOTS, title: null },
  ...([1, 2, 3] as const).flatMap((people) =>
    [null, ...TITLE_SLOTS].map((title) => ({
      cover: "poster" as const,
      slots: PERSON_SLOTS[people],
      title,
    })),
  ),
];

const permutations = <T>(items: readonly T[]): T[][] =>
  items.length <= 1
    ? [[...items]]
    : items.flatMap((item, index) =>
        permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
          item,
          ...rest,
        ]),
      );

describe("layout slots", () => {
  it("keeps every box inside the canvas, people apart and the title clear of them", () => {
    for (const { cover, slots, title } of pictures) {
      const people = personBoxes(cover, slots, title);
      expect(people).not.toBeNull();
      const band = title === null ? [] : [titleBox(title)];
      // The same must hold in the pixels MOSS reads, where the edges were rounded outward.
      for (const boxes of [
        { people: people ?? [], band, gap: 40, clear: 20, limit: [0, 0, 1000, 1000] },
        {
          people: (people ?? []).map((box) => mossPixels(box, MOSS)),
          band: band.map((box) => mossPixels(box, MOSS)),
          gap: 40,
          clear: 20,
          limit: [-768, -512, 768, 512],
        },
      ]) {
        for (const [yMin, xMin, yMax, xMax] of [...boxes.people, ...boxes.band]) {
          expect(yMin).toBeLessThan(yMax);
          expect(xMin).toBeLessThan(xMax);
          expect(yMin).toBeGreaterThanOrEqual(boxes.limit[0] ?? 0);
          expect(xMin).toBeGreaterThanOrEqual(boxes.limit[1] ?? 0);
          expect(yMax).toBeLessThanOrEqual(boxes.limit[2] ?? 0);
          expect(xMax).toBeLessThanOrEqual(boxes.limit[3] ?? 0);
          expect([yMin, xMin, yMax, xMax].every(Number.isInteger)).toBe(true);
        }
        // Slots run left to right, with clear canvas between neighbours.
        boxes.people.slice(1).forEach((box, index) => {
          const before = boxes.people[index];
          expect(box[1] - (before?.[3] ?? 0)).toBeGreaterThanOrEqual(boxes.gap);
        });
        for (const [bandTop, , bandBottom] of boxes.band) {
          for (const [top, , bottom] of boxes.people) {
            expect(Math.max(top - bandBottom, bandTop - bottom)).toBeGreaterThanOrEqual(
              boxes.clear,
            );
          }
        }
      }
    }
  });

  it("gives each slot the same box in whatever order the people name them", () => {
    for (const { cover, slots, title } of pictures) {
      const inOrder = personBoxes(cover, slots, title) ?? [];
      const bySlot = new Map(slots.map((slot, index) => [slot, inOrder[index]]));
      for (const order of permutations(slots)) {
        expect(personBoxes(cover, order, title)).toEqual(order.map((slot) => bySlot.get(slot)));
      }
    }
  });

  it("boxes only the exact set of slots a cover has for its number of people", () => {
    const words = ["left", "centre", "right", "left panel", "right panel", "top", "middle"];
    const sets: string[][] = [[]];
    for (const word of words) {
      for (const set of [...sets]) if (set.length < 4) sets.push([...set, word]);
    }
    for (const cover of ["group", "diptych", "poster"] as const) {
      for (const set of sets) {
        const wanted = personSlots(cover, set.length);
        const exact =
          wanted !== null &&
          new Set(set).size === set.length &&
          set.every((slot) => wanted.includes(slot));
        expect(personBoxes(cover, set) !== null).toBe(exact);
      }
      // A slot named twice is not the set, however many people there are.
      expect(personBoxes(cover, ["left", "left"])).toBeNull();
      expect(personBoxes(cover, ["left panel", "left panel"])).toBeNull();
    }
  });

  it("knows how many people each cover boxes", () => {
    expect(personSlots("group", 0)).toBeNull();
    expect(personSlots("group", 1)).toEqual(["centre"]);
    expect(personSlots("group", 2)).toEqual(["left", "right"]);
    expect(personSlots("group", 3)).toEqual(["left", "centre", "right"]);
    expect(personSlots("group", 4)).toBeNull();
    expect(personSlots("diptych", 2)).toEqual(["left panel", "right panel"]);
    expect(personSlots("diptych", 1)).toBeNull();
    expect(personSlots("diptych", 3)).toBeNull();
    expect(personSlots("poster", 0)).toBeNull();
    expect(personSlots("poster", 1)).toEqual(["centre"]);
    expect(personSlots("poster", 3)).toEqual(["left", "centre", "right"]);
    expect(personSlots("poster", 4)).toBeNull();
  });

  it("moves a poster's people out of its title band and nobody else's", () => {
    expect(personBoxes("poster", ["centre"])).toEqual([[40, 250, 960, 750]]);
    expect(personBoxes("poster", ["centre"], "top")).toEqual([[180, 250, 960, 750]]);
    expect(personBoxes("poster", ["centre"], "bottom")).toEqual([[40, 250, 820, 750]]);
    expect(personBoxes("group", ["right", "left"], "top")).toEqual([
      [40, 530, 960, 940],
      [40, 60, 960, 470],
    ]);
    expect(titleBox("top")).toEqual([30, 60, 160, 940]);
    expect(titleBox("bottom")).toEqual([840, 60, 970, 940]);
    expect(isTitleSlot("top")).toBe(true);
    expect(isTitleSlot("left")).toBe(false);
  });

  it("converts to MOSS pixels as the makers' node does", () => {
    const whole: GridBox = [0, 0, 1000, 1000];
    expect(mossPixels(whole, MOSS)).toEqual([-768, -512, 768, 512]);
    // Near edges floor and far edges ceil, so the pixel box encloses the grid box.
    expect(mossPixels([30, 60, 160, 940], MOSS)).toEqual([-722, -451, -522, 451]);
    // The makers' worked example: a cup at pixels x 176 to 800, y 224 to 864 on 1536 x 1024.
    const cup: GridBox = [
      (224 / 1024) * 1000,
      (176 / 1536) * 1000,
      (864 / 1024) * 1000,
      (800 / 1536) * 1000,
    ];
    expect(mossPixels(cup, { width: 1536, height: 1024 })).toEqual([-288, -592, 352, 32]);
  });
});

describe("boxed covers", () => {
  it("boxes groups, diptychs and posters on MOSS Image covers only", () => {
    expect(boxedCover("moss", "group")).toBe("group");
    expect(boxedCover("moss", "scenario")).toBe("poster");
    expect(boxedCover("moss", "subject", "diptych")).toBe("diptych");
    expect(boxedCover("moss", "subject")).toBeNull();
    // Only a Subject has a diptych, and a scene picture has no boxes.
    expect(boxedCover("moss", "group", "diptych")).toBe("group");
    expect(boxedCover("moss", "scenario", "diptych")).toBe("poster");
    for (const kind of ["subject", "group", "scenario"] as const) {
      expect(boxedCover("moss", kind, "diptych", "scene")).toBeNull();
    }
    for (const family of ["krea2", "h3", "ideogram", "general"] as const) {
      for (const kind of ["subject", "group", "scenario"] as const) {
        expect(boxedCover(family, kind, "diptych")).toBeNull();
        expect(boxedCover(family, kind)).toBeNull();
      }
    }
  });

  it("applies one set of slot rules to a written answer", () => {
    expect(coverLayout("group", ["right", "left"], [])).toEqual({
      people: [
        [40, 530, 960, 940],
        [40, 60, 960, 470],
      ],
      title: null,
    });
    expect(coverLayout("poster", ["centre"], ["bottom"])).toEqual({
      people: [[40, 250, 820, 750]],
      title: [840, 60, 970, 940],
    });
    // The owner's direction may bring one person to a group, who stands in the centre.
    expect(coverLayout("group", ["centre"], [])).toEqual({
      people: [[40, 250, 960, 750]],
      title: null,
    });
    // People who name no slot are not boxed: a head count or a framing no slot fits.
    for (const cover of ["group", "diptych", "poster"] as const) {
      for (const count of [1, 2, 3, 4, 5]) {
        expect(coverLayout(cover, Array<undefined>(count).fill(undefined), [])).toEqual({
          people: null,
          title: null,
        });
      }
    }
    // Past three people a poster boxes its title alone, and its people name no slot.
    expect(coverLayout("poster", [undefined, undefined, undefined, undefined], ["top"])).toEqual({
      people: null,
      title: [30, 60, 160, 940],
    });
    expect(coverLayout("poster", [undefined, undefined, undefined, undefined], [])).toEqual({
      people: null,
      title: null,
    });
    for (const broken of [
      coverLayout("poster", ["left", "centre", "right", undefined], []),
      coverLayout("poster", [], ["top"]),
      coverLayout("poster", ["centre"], ["middle"]),
      coverLayout("poster", ["centre"], [undefined]),
      coverLayout("poster", ["centre"], ["top", "bottom"]),
      coverLayout("poster", [], []),
      coverLayout("group", [], []),
      coverLayout("group", ["left", "centre", "right", undefined], []),
      coverLayout("diptych", ["left panel", undefined], []),
      coverLayout("diptych", ["left panel", "right panel", "left"], []),
      coverLayout("group", ["left", "right"], ["top"]),
      coverLayout("group", ["left", undefined], []),
      coverLayout("group", ["left"], []),
      coverLayout("group", ["left", "left"], []),
      coverLayout("group", ["left", "centre", "right", "left"], []),
      coverLayout("diptych", ["left", "right"], []),
      coverLayout("diptych", ["left panel"], []),
      coverLayout("diptych", ["left panel", "right panel"], ["top"]),
    ]) {
      expect(broken).toBeNull();
    }
    expect(coverLayout("diptych", ["right panel", "left panel"], [])).toEqual({
      people: [
        [40, 520, 960, 960],
        [40, 40, 960, 480],
      ],
      title: null,
    });
  });
});
