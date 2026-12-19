import { z } from "zod";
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

export const mossFormat = (cover: BoxedCover): string => {
  const poster = cover === "poster";
  const diptych = cover === "diptych";
  return `Return only one JSON object, with exactly these keys in this order and without Markdown:
{"summary":"...","items":[{"slot":"...","caption":"..."}${poster ? ',{"slot":"...","text":"...","caption":"..."}' : ""}]}

Count only the words in the values toward the word limit.
- summary is one cohesive paragraph of plain natural language about the whole picture, in the order of the steps: the capture and who it shows in a few words, the framing, the place, the light and the look. It leaves each person's own description to items.
- items holds ${diptych ? "two entries for the one subject, one for each panel" : "one entry for each person"}, in the order step 1 gives them. Each caption describes ${diptych ? "her as that panel shows her" : "that person"} in full sentences, complete in itself: looks, expression, pose, clothing and body, as the steps ask.
${SLOT_SENTENCES[cover]}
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
  items: z.array(z.union([title, person])).min(1),
  ...unboxed,
});

type Person = z.infer<typeof person>;
type Title = z.infer<typeof title>;

/** A malformed answer, or one that breaks its cover's slot rules, fails before the graph sees it. */
export function mossPrompts(
  raw: string,
  cover: BoxedCover,
  size: { readonly width: number; readonly height: number },
): { prompt: string } | null {
  const parsed = answer.safeParse(readJsonAnswer(raw));
  if (!parsed.success) return null;
  const { summary, items } = parsed.data;
  const people: Person[] = [];
  const titles: Title[] = [];
  for (const item of items) {
    if (item.text !== undefined) titles.push(item);
    else people.push(item);
  }
  const layout = coverLayout(
    cover,
    people.map((entry) => entry.slot),
    titles.map((entry) => entry.slot),
  );
  if (layout === null) return null;
  const [lettering] = titles;

  // People who name no slot stay in the summary, as the node would read them.
  const boxed = layout.people;
  const caption =
    boxed === null ? [summary, ...people.map((entry) => entry.caption)].join(" ") : summary;
  if (boxed === null && layout.title === null) return { prompt: caption };

  // The node lists people left to right whatever order the writer gave them.
  const placed: { readonly box: GridBox; readonly caption: string }[] = [];
  boxed?.forEach((box, index) => {
    const entry = people[index];
    if (entry !== undefined) placed.push({ box, caption: entry.caption });
  });
  placed.sort((a, b) => a.box[1] - b.box[1]);

  return {
    prompt: JSON.stringify({
      summary: { caption },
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
