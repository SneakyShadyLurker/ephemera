import { z } from "zod";
import type { EphemeraMeta } from "../workflow/graph.ts";
import {
  changedFields,
  changesRule,
  IDENTITY,
  malformedNoPortraitKey,
  malformedViewKey,
  matchesPicture,
  type PictureRequirements,
  pairedViews,
  withPov,
  withRealism,
} from "./composition.ts";
import { readJsonAnswer } from "./json-answer.ts";
import {
  type BoxedCover,
  coverLayout,
  type GridBox,
  mossPixels,
  PERSON_SLOTS,
  SCENE_DEPTHS,
  SCENE_FRAMINGS,
  type ScenePlace,
  sceneBoxes,
  VIEWER_REACHES,
  viewerBox,
} from "./layout.ts";

/*
 * On a group, diptych or poster cover and in a scene MOSS Image reads a layout prompt: the
 * form the makers' own MOSSImageLayoutPrompt node emits, a `summary` of the
 * whole picture plus `items` that each carry a caption and a box in whole
 * pixels measured from the canvas centre. The model was trained on that
 * exact form, so the compiled prompt mirrors the node byte for byte: its
 * key order, its compact JSON and its plain prompt when nothing is boxed.
 * `slot` is ours, not the model's. Each person and the title name a place
 * from a closed set, core turns it into the box, and the slot itself never
 * reaches a graph, so the writer never writes a coordinate.
 */

/* What each boxed cover asks of its entries, in the slot words layout.ts accepts. */
const SLOT_SENTENCES: Readonly<Record<BoxedCover, string>> = {
  group:
    '- With up to three people, give each person\'s entry "slot", the side step 1 anchors her on: "centre" for one person, "left" and "right" for two, "left", "centre" and "right" for three, each used once. With more than three people no entry has a slot.',
  diptych:
    '- Give each entry "slot": "left panel" for the view facing the camera and "right panel" for the view from behind. Where the owner\'s direction asks for more people or another framing than these two panels, no entry has a slot.',
  poster:
    '- With up to three subjects, give each person\'s entry "slot", the side step 1 anchors her on: "centre" for one subject, "left" and "right" for two, "left", "centre" and "right" for three, each used once. With more than three subjects no person\'s entry has a slot.',
};

const TITLE_SENTENCE =
  '- Only when there is a Title, add one final entry with "text". Copy the exact Title into text in its original script, with only JSON quoting, and nowhere else in the answer. Give it "slot": "top" or "bottom", where step 6 puts the title. Set a Title of four or more words on stacked lines, with \\n in text where each line ends at a natural word break and every character otherwise unchanged. In its caption, describe the lettering: one typeface category, such as serif, sans-serif, display or script, one weight, the size and the colour.';

const COUNTED = "Count only the words in the values toward the word limit.";
const SUMMARY_SENTENCE =
  "- summary is one cohesive paragraph of plain natural language about the whole picture, in the order of the steps: the capture and who it shows in a few words, the framing, the place, the light and the look. It leaves each person's own description to items.";
const WHOLE_PERSON =
  "that person in full sentences, complete in itself: looks, expression, pose, clothing and body, as the steps ask.";

export const mossFormat = (cover: BoxedCover): string => {
  const poster = cover === "poster";
  const diptych = cover === "diptych";
  return `Return only one JSON object, with exactly these keys in this order and without Markdown:
{"summary":"...",${diptych ? '"identity":"...",' : ""}"items":[{"slot":"...","caption":"..."}${poster ? ',{"slot":"...","text":"...","caption":"..."}' : ""}]}

${COUNTED}
${SUMMARY_SENTENCE}
- items holds ${diptych ? "two entries for the one subject, one for each panel" : "one entry for each person"}, in the order step 1 gives them. Each caption describes ${diptych ? "her as that panel shows her in full sentences, adding only what is specific to the view." : WHOLE_PERSON}
${SLOT_SENTENCES[cover]}
${diptych ? `${IDENTITY}\n` : ""}${changesRule(cover)}
${poster ? `${TITLE_SENTENCE}\n` : ""}A slot is always one of these words, and the app places it in the frame.`;
};

/*
 * A scene's answer. Its people take any depth and crop, so each entry names
 * those beside its side. In a POV shot (`pov`) what shows of the
 * viewer is a region of its own: beside the person's box, the model paints
 * the hand at the edge instead of growing a second person from it.
 */
export const mossSceneFormat = (
  pov: boolean,
): string => `Return only one JSON object, with these keys in order and no Markdown:
{"summary":"...","contact":false,"items":[{"slot":"centre","framing":"waist","depth":"near","caption":"..."}${pov ? ',{"viewer":true,"slot":"right","reach":"middle","caption":"..."}' : ""}]}

${COUNTED}
${SUMMARY_SENTENCE}
- items holds one entry per person, left to right from the viewer's side (empty if no people appear). Each caption describes ${WHOLE_PERSON}
- "slot": "left", "centre" or "right" ("left" and "right" for two, each once for three; omit "slot" for everyone if people share a side, e.g. one behind another, and state it in captions). "framing": "full" (head to feet), "seated" (whole body sitting, kneeling or lying), "waist" (waist up), "close" (face and shoulders). "depth": "near", "middle" or "far".
- "contact": true when people touch or overlap, else false.
${
  pov
    ? `- Only for visible parts of the viewer's own body (hands, arms, legs, or bare cock), add up to three trailing entries with "viewer":true, one per part. Each caption describes that part alone from first-person POV (e.g. "The viewer's own right forearm entering from the bottom right edge, hand on her left shoulder" or "The viewer's bare erect cock entering from the bottom centre edge"). Set "slot" ("left", "centre", "right") for the bottom edge side it enters from and "reach" ("low", "middle", "high") for how high it extends. The viewer is never one of the people.
`
    : ""
}Use only these placement words; write no coordinates.`;

const detail = z.string().trim().min(1);
/*
 * Only these keys are read, so a stray one the writer adds never reaches the
 * model. A box is the exception: a writer that wrote one meant its own
 * placement, so a `bbox` key fails instead of being dropped. `text` marks
 * the title, whose lettering keeps every character, line breaks and spaces
 * included; an item with a blank one is no person either.
 */
const unboxed = { bbox: z.never().optional() };
const person = z.object({
  slot: z.string().optional(),
  caption: detail,
  text: z.never().optional(),
  ...unboxed,
});
const title = z.object({
  slot: z.string().optional(),
  text: z.string().regex(/\S/),
  caption: detail,
  ...unboxed,
});
const answer = z.object({
  summary: detail,
  identity: detail.optional(),
  changed: changedFields,
  items: z.array(z.union([title, person])).min(1),
  ...unboxed,
});

const profiles = {
  phone: "Use natural handheld perspective, everyday exposure and broad focus.",
  film: "If film suits the chosen look, reflect the era in its colour and tonal response.",
  detail: "Show differences between materials through the way the available light falls on them.",
  snapshot: "Prefer unposed timing and incidental everyday detail.",
  amateur: "Prefer informal timing and slightly imperfect framing in available light.",
};

export function mossProfileHint(profile: NonNullable<EphemeraMeta["mossProfile"]>): string {
  return `Only where consistent with the direction, chosen look, scene, era and lighting rules: ${profiles[profile]}`;
}

export const prefixed = (text: string, trigger: string, pov = false) =>
  text.startsWith(trigger)
    ? text
    : trigger + (pov && /\w$/.test(trigger) && /^\w/.test(text) ? " " : "") + text;

type Person = z.infer<typeof person>;
type Title = z.infer<typeof title>;

/** A malformed answer, or one that breaks its cover's slot rules, fails before the graph sees it. */
export function mossPrompts(
  raw: string,
  cover: BoxedCover,
  size: { readonly width: number; readonly height: number },
  requirements: PictureRequirements = {},
  trigger = "",
  profiled = false,
): { prompt: string } | null {
  const parsed = answer.safeParse(readJsonAnswer(raw));
  if (!parsed.success) return null;
  const { items, identity, changed } = parsed.data;
  const summary = prefixed(parsed.data.summary, trigger);
  const people: Person[] = [];
  const titles: Title[] = [];
  for (const item of items) {
    if (item.text !== undefined) titles.push(item);
    else people.push(item);
  }
  const paired = pairedViews(requirements, changed);
  if (!matchesPicture(requirements, changed, paired ? 1 : people.length, titles[0]?.text))
    return null;
  if (paired && (!identity || people.length !== 2 || people.some((entry) => !entry.slot)))
    return null;
  if (identity && !paired) return null;
  if (requirements.diptych && !paired && people.some((entry) => entry.slot !== undefined))
    return null;
  const layout = coverLayout(
    cover,
    people.map((entry) => entry.slot),
    titles.map((entry) => entry.slot),
  );
  if (layout === null) return null;
  const [lettering] = titles;

  // People who name no slot stay in the summary, as the node would read them.
  const boxed = layout.people;
  const caption = withRealism(
    boxed === null ? [summary, ...people.map((entry) => entry.caption)].join(" ") : summary,
  );
  if (boxed === null && layout.title === null) return { prompt: caption };

  // The node lists people left to right whatever order the writer gave them.
  const placed: { readonly box: GridBox; readonly caption: string }[] = [];
  boxed?.forEach((box, index) => {
    const entry = people[index];
    if (entry !== undefined) {
      const view =
        entry.slot === "left panel" ? "Left panel, front view." : "Right panel, rear view.";
      placed.push({
        box,
        caption: identity ? `${view} ${identity} ${entry.caption}` : entry.caption,
      });
    }
  });
  placed.sort((a, b) => a.box[1] - b.box[1]);

  return {
    prompt: JSON.stringify({
      summary: { ...(profiled ? { canvas: paired ? "multi_panel" : "single" } : {}), caption },
      items: [
        ...placed.map((entry) => ({
          label: "character",
          caption: entry.caption,
          bbox: mossPixels(entry.box, size),
        })),
        ...(lettering !== undefined && layout.title !== null
          ? [
              {
                label: "text",
                caption: lettering.caption,
                text: lettering.text,
                bbox: mossPixels(layout.title, size),
              },
            ]
          : []),
      ],
      bbox_coord_space: "abs_centralized",
      bbox_format: "yxyx",
    }),
  };
}

const slot = z.enum(PERSON_SLOTS[3]).optional().catch(undefined);
/*
 * A scene's places guide the picture and never decide whether there is one,
 * so an unknown word counts as none given. A written box still fails.
 */
const scenePerson = z.object({
  viewer: z.literal(false).optional(),
  slot,
  framing: z.enum(SCENE_FRAMINGS).optional().catch(undefined),
  depth: z.enum(SCENE_DEPTHS).optional().catch(undefined),
  caption: detail,
  text: z.never().optional(),
  ...unboxed,
});
const viewerPart = z.object({
  viewer: z.literal(true),
  slot,
  reach: z.enum(VIEWER_REACHES).optional().catch(undefined),
  caption: detail,
  text: z.never().optional(),
  ...unboxed,
});
const sceneAnswer = z.object({
  viewOnly: z.boolean().optional(),
  noPortrait: z.boolean().optional(),
  summary: detail,
  contact: z.boolean().optional().catch(undefined),
  items: z.array(z.union([viewerPart, scenePerson])),
  ...unboxed,
});

/**
 * A scene's layout, and the same picture as prose for the reference graph,
 * which takes no layout. One person alone, or people `sceneBoxes` cannot
 * place, stay in prose: a box helps only where it sets regions apart.
 */
export function mossScenePrompts(
  raw: string,
  size: { readonly width: number; readonly height: number },
  { people: expected, pov = false, photo = false }: PictureRequirements,
  trigger = "",
): { prompt: string; prose?: string } | null {
  // Prose about one person is a whole prompt on its own, and holds nothing to place.
  if (expected === 1 && !raw.includes("{")) {
    const prose = withRealism(pov ? withPov(raw) : raw);
    return { prompt: prefixed(prose, trigger, pov), prose };
  }
  const input = readJsonAnswer(raw);
  if (pov && malformedViewKey(input)) return null;
  if (photo && malformedNoPortraitKey(input)) return null;
  const parsed = sceneAnswer.safeParse(input);
  if (!parsed.success) return null;
  const { items, contact = false, noPortrait = false } = parsed.data;
  const summary = pov ? withPov(parsed.data.summary) : parsed.data.summary;
  const people: z.infer<typeof scenePerson>[] = [];
  const parts: z.infer<typeof viewerPart>[] = [];
  for (const item of items) {
    if (item.viewer === true) parts.push(item);
    else people.push(item);
  }
  // Only a POV shot has a viewer in it, with up to three visible foreground parts (e.g. hands and cock).
  if (parts.length > (pov ? 3 : 0)) return null;
  const description = [summary, ...[...people, ...parts].map((e) => e.caption)].join(" ");
  if (parsed.data.viewOnly)
    return pov && !noPortrait && people.length === 0
      ? { prompt: prefixed(description, trigger, pov) }
      : null;
  if (noPortrait && (!photo || pov)) return null;
  if (people.length === 0)
    return photo && !pov ? { prompt: prefixed(summary, trigger, false) } : null;
  if (expected !== undefined && people.length !== expected) return null;
  const prose = withRealism(description);

  const places = people.flatMap(({ slot, framing = "full", depth = "middle" }): ScenePlace[] =>
    slot === undefined ? [] : [{ slot, framing, depth }],
  );
  // Boxes keep people apart: of two who touch, one is given the viewer's hand for their own.
  const placed = places.length === people.length && items.length > 1 && !contact;
  const boxes = placed ? sceneBoxes(places) : null;
  if (boxes === null)
    return { prompt: prefixed(prose, trigger, pov), ...(noPortrait ? {} : { prose }) };
  const regions = [
    ...people
      .flatMap(({ caption }, index) => {
        const box = boxes[index];
        return box === undefined ? [] : [{ label: "character", caption, box }];
      })
      .sort((a, b) => a.box[1] + a.box[3] - b.box[1] - b.box[3]),
    // Last, since it is nearest, and an object, so that it is never someone.
    ...parts.map(({ slot = "centre", reach = "middle", caption }) => ({
      label: "object",
      caption,
      box: viewerBox({ slot, reach }),
    })),
  ];
  return {
    prompt: JSON.stringify({
      summary: { canvas: "single", caption: prefixed(withRealism(summary), trigger, pov) },
      items: regions.map(({ label, caption, box }) => ({
        label,
        caption,
        bbox: mossPixels(box, size),
      })),
      bbox_coord_space: "abs_centralized",
      bbox_format: "yxyx",
    }),
    ...(noPortrait ? {} : { prose }),
  };
}
