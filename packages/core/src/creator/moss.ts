import { z } from "zod";
import type { EphemeraMeta } from "../workflow/graph.ts";
import {
  changedFields,
  changesRule,
  IDENTITY,
  matchesPicture,
  type PictureRequirements,
  pairedViews,
  withRealism,
} from "./composition.ts";
import { readJsonAnswer } from "./json-answer.ts";
import { type BoxedCover, coverLayout, type GridBox, mossPixels } from "./layout.ts";

/*
 * On a group, diptych or poster cover MOSS Image reads a layout prompt: the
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

export const mossFormat = (cover: BoxedCover, scene = false): string => {
  const poster = cover === "poster";
  const diptych = cover === "diptych";
  return `Return only one JSON object, with exactly these keys in this order and without Markdown:
{"summary":"...",${diptych ? '"identity":"...",' : ""}"items":[{"slot":"...","caption":"..."}${poster ? ',{"slot":"...","text":"...","caption":"..."}' : ""}]}

Count only the words in the values toward the word limit.
- summary is one cohesive paragraph of plain natural language about the whole picture, in the order of the steps: the capture and who it shows in a few words, the framing, the place, the light and the look. It leaves each person's own description to items.
- items holds ${diptych ? "two entries for the one subject, one for each panel" : "one entry for each person"}, in the order step 1 gives them. Each caption describes ${diptych ? "her as that panel shows her in full sentences, adding only what is specific to the view." : "that person in full sentences, complete in itself: looks, expression, pose, clothing and body, as the steps ask."}
${scene ? 'Only for two or three clearly separated figures standing side by side, give every person a "slot" from the viewer’s side: "left" and "right" for two, "left", "centre" and "right" for three. For contact, overlap, different depths, seated figures, a close crop or a lone person, omit every slot and describe positions and interactions in words.' : `${SLOT_SENTENCES[cover]}\n${diptych ? `${IDENTITY}\n` : ""}${changesRule(cover)}`}
${poster ? `${TITLE_SENTENCE}\n` : ""}A slot is always one of these words, and the app places it in the frame.`;
};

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

export const prefixed = (text: string, trigger: string) =>
  text.startsWith(trigger) ? text : trigger + text;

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
