/*
 * Where each person and a poster's title sit on the three covers whose
 * picture is its layout: a group side by side, a front and rear diptych and
 * a movie poster. The image prompt's writer names a slot from a closed set
 * and never a coordinate; this table turns the slots into boxes for the
 * image models that take them, so the geometry has one owner.
 */

import type { ArtFamily } from "./families.ts";
import type { CreatorArtComposition, CreatorKind } from "./schema.ts";

/** A cover whose people and title carry boxes. */
export type BoxedCover = "group" | "diptych" | "poster";

/** What an answer with places in it is for: a boxed cover, or a scene picture (`sceneBoxes`). */
export type Boxed = BoxedCover | "scene";

/*
 * The covers each image model family boxes. This is the one switch: a cover
 * taken out here returns to a prose position in its metaprompt, its answer
 * format and its validation alike.
 */
const BOXED: Readonly<Partial<Record<ArtFamily, readonly BoxedCover[]>>> = {
  moss: ["group", "diptych", "poster"],
};

/**
 * A profiled MOSS text graph takes a layout for scenes too: of a moment
 * (`pov`), which can show the viewer's own hand beside its people, and of a
 * group's photo. A photo of one person has nothing to place.
 */
export function artLayout(
  workflow: { family: ArtFamily; mossProfile?: string | undefined },
  kind: CreatorKind,
  surface: "cover" | "scene",
  {
    composition,
    pov = false,
  }: { composition?: CreatorArtComposition | undefined; pov?: boolean } = {},
): Boxed | null {
  if (surface === "cover") return boxedCover(workflow.family, kind, composition);
  return workflow.family === "moss" && workflow.mossProfile && (pov || kind === "group")
    ? "scene"
    : null;
}

/** The boxed cover a picture is, or null for a picture whose positions stay in prose. */
export function boxedCover(
  family: ArtFamily,
  kind: CreatorKind,
  composition: CreatorArtComposition = "regular",
): BoxedCover | null {
  // Only a Subject has a diptych; the other kinds keep their own framing.
  const cover =
    kind === "group"
      ? "group"
      : kind === "scenario"
        ? "poster"
        : composition === "diptych"
          ? "diptych"
          : null;
  return cover !== null && BOXED[family]?.includes(cover) ? cover : null;
}

/**
 * A box on the grid the makers' MOSS Image layout node takes: 0 to 1000 on
 * both axes from the top left corner, as `[y_min, x_min, y_max, x_max]`.
 */
export type GridBox = readonly [yMin: number, xMin: number, yMax: number, xMax: number];

type Span = readonly [min: number, max: number];

/*
 * The person slots by how many people a group or a poster shows, left to
 * right. Past three the subjects overlap in depth, so none of them is boxed.
 */
export const PERSON_SLOTS = {
  1: ["centre"],
  2: ["left", "right"],
  3: ["left", "centre", "right"],
} as const;

/** A diptych's two views of its one subject, left to right. */
export const DIPTYCH_SLOTS = ["left panel", "right panel"] as const;

/** Where a poster's title goes. */
export const TITLE_SLOTS = ["top", "bottom"] as const;
export type TitleSlot = (typeof TITLE_SLOTS)[number];

/*
 * Each person's own width, with clear canvas between neighbours so that no
 * box invites the model to merge two people or paint one twice.
 */
const COLUMNS: Readonly<Record<string, Readonly<Record<string, Span>>>> = {
  1: { centre: [250, 750] },
  2: { left: [60, 470], right: [530, 940] },
  3: { left: [40, 320], centre: [360, 640], right: [680, 960] },
  diptych: { "left panel": [40, 480], "right panel": [520, 960] },
};

/* A full-length person's height, and what is left of it beside a title band. */
const ROWS: Readonly<Record<TitleSlot | "none", Span>> = {
  none: [40, 960],
  top: [180, 960],
  bottom: [40, 820],
};

const TITLE_ROWS: Readonly<Record<TitleSlot, Span>> = { top: [30, 160], bottom: [840, 970] };
const TITLE_COLUMN: Span = [60, 940];

export const isTitleSlot = (slot: string): slot is TitleSlot =>
  (TITLE_SLOTS as readonly string[]).includes(slot);

/** The slots that many people name on a boxed cover, or null when that many are not boxed on it. */
export function personSlots(cover: BoxedCover, people: number): readonly string[] | null {
  if (cover === "diptych") return people === DIPTYCH_SLOTS.length ? DIPTYCH_SLOTS : null;
  return people === 1 || people === 2 || people === 3 ? PERSON_SLOTS[people] : null;
}

/**
 * The box of each person, in the order the slots were given. Null unless
 * the slots are exactly the cover's set for that many people, each once.
 * `title` is where a poster's title band is, which the people leave clear.
 */
export function personBoxes(
  cover: BoxedCover,
  slots: readonly string[],
  title: TitleSlot | null = null,
): readonly GridBox[] | null {
  const wanted = personSlots(cover, slots.length);
  if (wanted === null || new Set(slots).size !== slots.length) return null;
  if (!slots.every((slot) => wanted.includes(slot))) return null;
  const columns = COLUMNS[cover === "diptych" ? "diptych" : slots.length];
  const [top, bottom] = ROWS[cover === "poster" && title !== null ? title : "none"];
  const boxes: GridBox[] = [];
  for (const slot of slots) {
    const column = columns?.[slot];
    if (column === undefined) return null;
    boxes.push([top, column[0], bottom, column[1]]);
  }
  return boxes;
}

/** The boxes one written answer asks for: `people` is null where its people name no slot. */
export interface CoverLayout {
  readonly people: readonly GridBox[] | null;
  readonly title: GridBox | null;
}

/**
 * The slot rules of a boxed cover. `people` holds the slot
 * each person names, in the order written, and `titles` the slot of each
 * title entry; undefined is an entry that names none. A group or a poster
 * shows up to three people and a diptych two views, each in its own slot.
 * The owner's direction may ask for more people or another framing, which
 * no slot fits: then no person names one and none is boxed. A poster has no
 * title or one, which names its band; no other cover has a title. Null when
 * the answer breaks these rules or shows no one.
 */
export function coverLayout(
  cover: BoxedCover,
  people: readonly (string | undefined)[],
  titles: readonly (string | undefined)[],
): CoverLayout | null {
  if (titles.length > (cover === "poster" ? 1 : 0)) return null;
  let title: TitleSlot | null = null;
  if (titles.length === 1) {
    const [slot] = titles;
    if (slot === undefined || !isTitleSlot(slot)) return null;
    title = slot;
  }
  const band = title === null ? null : titleBox(title);
  if (people.length === 0) return null;
  const slots = people.filter((slot) => slot !== undefined);
  if (slots.length === 0) return { people: null, title: band };
  if (slots.length !== people.length) return null;
  const boxes = personBoxes(cover, slots, title);
  return boxes === null ? null : { people: boxes, title: band };
}

/*
 * A scene's people stand at any depth and in any crop, so their places are
 * named by side, framing and depth and the sizes follow from those and the
 * head count. People who touch take no boxes (moss.ts). The viewer's own arm in a POV shot comes in
 * at the bottom edge.
 */
export const SCENE_FRAMINGS = ["full", "seated", "waist", "close"] as const;
export const SCENE_DEPTHS = ["near", "middle", "far"] as const;
export const VIEWER_REACHES = ["low", "middle", "high"] as const;
type PersonSlot = (typeof PERSON_SLOTS)[3][number];

export interface ScenePlace {
  readonly slot: PersonSlot;
  readonly framing: (typeof SCENE_FRAMINGS)[number];
  readonly depth: (typeof SCENE_DEPTHS)[number];
}

export interface ViewerPlace {
  readonly slot: PersonSlot;
  /** How high in the frame it comes. */
  readonly reach: (typeof VIEWER_REACHES)[number];
}

const SCENE_WIDTHS = { full: 620, seated: 620, waist: 800, close: 960 } as const;
const SCENE_ROWS: Readonly<Record<ScenePlace["framing"], Span>> = {
  full: [40, 960],
  seated: [260, 960],
  waist: [40, 1000],
  close: [0, 1000],
};
/* Someone far off is smaller and higher in the frame, clear of its lower edge. */
const FAR_ROWS: Span = [230, 800];
const DEPTH_SCALES = { near: 1.1, middle: 1, far: 0.62 } as const;
/* What the people share of the width, so that clear canvas is left between them. */
const APART = 900;
const SIDE_CENTRES = { left: 250, centre: 500, right: 750 } as const;

/**
 * Each person's box, in the order given. Null where boxes cannot say how
 * they stand, more than three people or two on one side: those stay in prose.
 */
export function sceneBoxes(people: readonly ScenePlace[]): readonly GridBox[] | null {
  const count = people.length;
  const sides = personSlots("group", count);
  if (sides === null || new Set(people.map(({ slot }) => slot)).size !== count) return null;
  if (count > 1 && !people.every(({ slot }) => sides.includes(slot))) return null;
  const widths = people.map(({ framing, depth }) =>
    Math.min(980, Math.min(SCENE_WIDTHS[framing], APART / count) * DEPTH_SCALES[depth]),
  );
  return people.map(({ slot, framing, depth }, index) => {
    const width = widths[index] ?? 0;
    const wanted = count === 1 ? SIDE_CENTRES[slot] : ((sides.indexOf(slot) + 0.5) * 1000) / count;
    const centre = Math.max(width / 2, Math.min(1000 - width / 2, wanted));
    const [top, bottom] = SCENE_ROWS[framing];
    const far = depth === "far";
    return [
      far ? Math.max(top, FAR_ROWS[0]) : top,
      Math.round(centre - width / 2),
      far ? Math.min(bottom, FAR_ROWS[1]) : bottom,
      Math.round(centre + width / 2),
    ];
  });
}

const VIEWER_COLUMNS = { left: [0, 460], centre: [270, 730], right: [540, 1000] } as const;
const VIEWER_TOPS = { low: 700, middle: 520, high: 340 } as const;

/** The box of the viewer's own arm or other part, from the bottom edge up to where it reaches. */
export function viewerBox({ slot, reach }: ViewerPlace): GridBox {
  const [left, right] = VIEWER_COLUMNS[slot];
  return [VIEWER_TOPS[reach], left, 1000, right];
}

/** The band a poster's title is lettered in. */
export function titleBox(slot: TitleSlot): GridBox {
  const [top, bottom] = TITLE_ROWS[slot];
  return [top, TITLE_COLUMN[0], bottom, TITLE_COLUMN[1]];
}

/**
 * A grid box in MOSS Image's layout coordinates: whole pixels measured from
 * the canvas centre, y downward, as `[y_min, x_min, y_max, x_max]`. The
 * arithmetic is the makers' own node's, which floors the near edges and
 * ceils the far ones so the pixel box encloses the grid box.
 */
export function mossPixels(
  [yMin, xMin, yMax, xMax]: GridBox,
  size: { readonly width: number; readonly height: number },
): readonly [number, number, number, number] {
  const { width, height } = size;
  return [
    Math.floor((yMin * height) / 1000) - height / 2,
    Math.floor((xMin * width) / 1000) - width / 2,
    Math.ceil((yMax * height) / 1000) - height / 2,
    Math.ceil((xMax * width) / 1000) - width / 2,
  ];
}
