import { z } from "zod";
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

/*
 * Ideogram 4.6 dev has separate caption formats for a photograph and an
 * edit. The writer describes the whole target even when it sees a portrait.
 * Only the reference graph can use instructions about image 1.
 * https://huggingface.co/ideogram-ai/Ideogram-4.6-dev#prompting-guide
 *
 * The format follows the makers' caption guide and the system prompts their
 * own caption writer ships with: the background is the empty place and may
 * run long, people and things each take an entry, light and colour stay
 * neutral in words (a warm word tints the whole picture amber), and the
 * capture names no lens. `person` is ours, not the model's: it tells the
 * edit which entries come from image 1, and never reaches a graph.
 */
export const ideogramFormat = (layout: "photo" | "diptych" | "poster", scene = false) =>
  `Return only one JSON object. Use exactly these keys in this order, without Markdown, coordinates, palettes or generation settings:
{${layout === "diptych" ? '"identity":"...",' : ""}"high_level_description":"...","style_description":{"aesthetics":"...","lighting":"...","photo":"...","medium":"photograph"},"compositional_deconstruction":{"background":"...","elements":[{"type":"obj","person":true,${layout === "diptych" ? '"view":"front",' : ""}"desc":"..."},{"type":"obj","desc":"..."}]}}

Describe the finished picture in full, even when you see a portrait. Never refer to a source image, the notes or an edit. Count only the words in the values toward the word limit. Keep the whole JSON under 5000 characters. Use concrete, positive visual descriptions. Omit unwanted things entirely. Give one definite detail wherever a choice is needed.
- high_level_description opens with the kind of photograph and its subjects. Sum up the action and composition in one sentence of at most 50 words.
- style_description holds the look of the whole picture. Use a short string of mood and composition keywords for aesthetics. Put the physical light source, direction, colour and shadows in lighting. Never call the light or the picture warm. Name a warm-coloured source by what it is, such as a candle or a sodium street lamp, and give the colour of its light where it falls. Put the capture, the viewpoint and the focus in photo, in plain words, and name no lens, aperture or blur. Keep camera effects out of the other descriptions. Use neutral colour balance unless the look calls for another treatment.
- background gives the place of the steps above as it would look empty: its walls, floor or ground, ceiling or sky, windows and doors, with their materials and colours, the time and weather, and what lies in the distance.
- elements holds the people and the things in the place, farthest first, each in its own obj entry with its position from the viewer's side. Give each person's entry "person":true, ${layout === "diptych" ? "and describe its view in desc." : "and keep that person's appearance, build, clothing, pose, hands and held objects together in its desc."} ${layout === "diptych" ? "Describe the same person twice, once in each panel. Use 'view' with value 'front' for the left and 'rear' for the right. Omit it on objects." : "Use a separate entry for each person."} Give each piece of furniture and each thing the steps put in the place an entry without that key: what it is, its material and colour and where it stands. Nothing the background names appears again in an entry.
- Plan in words within the vertical frame. Keep the requested crop, leave room for gestures, and state what stands behind what. Give the subject and action priority over incidental furniture. Describe a shared object once and say which person touches which part.
${layout === "diptych" ? `${IDENTITY}\n` : ""}${scene ? "" : changesRule(layout)}
${layout === "poster" ? '- Only when there is a Title, add one final {"type":"text","text":"...","desc":"..."} element. Copy the exact Title into text in its original script, with only JSON quoting. Set a Title of four or more words on stacked lines, with \\n in text where each line ends at a natural word break and every character otherwise unchanged. In desc, name one typeface category, such as serif, sans-serif, display or script, one weight, the size, the colour and the placement.' : "- Use only obj entries."}`;

const detail = z.string().trim().min(1);
// `person` marks an entry as someone from the portrait; the caption itself never carries it.
const object = z.object({
  type: z.literal("obj"),
  person: z.boolean().optional(),
  view: z.enum(["front", "rear"]).optional(),
  desc: detail,
});
const title = z.object({ type: z.literal("text"), text: z.string().regex(/\S/), desc: detail });

// Rebuild in the trained key order, stripping any other fields.
const caption = z.object({
  viewOnly: z.boolean().optional(),
  noPortrait: z.boolean().optional(),
  high_level_description: detail,
  identity: detail.optional(),
  changed: changedFields,
  style_description: z.object({
    aesthetics: z.union([
      detail,
      z
        .array(detail)
        .min(1)
        .transform((words) => words.join(", ")),
    ]),
    lighting: detail,
    photo: detail,
    // The one medium a cover or scene has; a caption that leaves the key out still gets it.
    medium: z.literal("photograph").default("photograph"),
  }),
  compositional_deconstruction: z.object({
    background: detail,
    elements: z.array(z.discriminatedUnion("type", [object, title])),
  }),
});

type Caption = z.infer<typeof caption>;
type Entry = Caption["compositional_deconstruction"]["elements"][number];

/* The caption both graphs are trained on: every key in order, without our `person` mark. */
function trained(target: Caption) {
  const { background, elements } = target.compositional_deconstruction;
  return {
    high_level_description: target.high_level_description,
    style_description: target.style_description,
    compositional_deconstruction: {
      background,
      elements: elements.map((entry) =>
        entry.type === "obj" ? { type: entry.type, desc: entry.desc } : entry,
      ),
    },
  };
}

/** An edit allows a missing person marker only on a single object. */
function person(entry: Entry, count: number) {
  return entry.type === "obj" && (entry.person ?? count === 1);
}

/*
 * The edit caption for the reference graph. Its makers' guide has every
 * person carried over from a reference named with its image at first
 * mention, and gives a changed pose or outfit its own entry type; a thing
 * the new place holds is added, not carried over, and so is the viewer's own
 * hand. A changed viewpoint is a change of its own beside those.
 */
function instructionCaption(target: Caption, pov: boolean) {
  const {
    high_level_description: summary,
    style_description: style,
    compositional_deconstruction: scene,
  } = target;
  return JSON.stringify({
    instruction_caption: {
      high_level_instruction: `Use image 1 for identity alone. Compose a new photograph of the matching people with the framing, depth, contact and lighting described here. ${summary}`,
      content_change_instructions: [
        {
          type: "background_variation",
          desc: `Replace the setting of image 1 with this one. ${scene.background}`,
        },
        ...(pov
          ? [
              {
                type: "perspective_shift",
                desc: `Change the viewpoint of image 1 to this POV shot. ${style.photo}`,
              },
            ]
          : []),
        ...scene.elements.map((entry) =>
          person(entry, scene.elements.length)
            ? {
                type: "character_reference:character_modify",
                desc: `Show the matching person from image 1 in this pose, expression and clothing. ${entry.desc}`,
              }
            : { type: "object_add", desc: `Add this to the new setting. ${entry.desc}` },
        ),
      ],
      content_that_stay_the_same: [
        {
          type: "character_reference:character_same",
          desc: "Keep the identity of only the people from image 1 described in the new scene. Match each by appearance. Preserve each person's facial structure, apparent age, proportions, hair, skin tone and distinguishing features wherever the new description leaves them unchanged. Use the described pose, clothing, setting and viewpoint regardless of the crop of image 1.",
        },
      ],
      style_change_instructions: [
        {
          type: "style_reference",
          desc: `Change the capture and lighting of image 1 to this photograph. ${style.aesthetics}. ${style.lighting}. ${style.photo}`,
        },
      ],
      style_that_stay_the_same: [],
    },
  });
}

/** A malformed caption fails before either graph sees it. Never return the raw answer in an error. */
export function ideogramPrompts(
  raw: string,
  mode: "photo" | "poster" | "reference",
  requirements: PictureRequirements = {},
) {
  const input = readJsonAnswer(raw);
  if (requirements.pov && malformedViewKey(input)) return null;
  if (requirements.photo && malformedNoPortraitKey(input)) return null;
  const parsed = caption.safeParse(input);
  if (!parsed.success) return null;
  const target = parsed.data;
  const { elements } = target.compositional_deconstruction;
  if (
    !target.viewOnly &&
    !target.noPortrait &&
    !requirements.photo &&
    !elements.some((entry) => entry.type === "obj")
  )
    return null;
  const titles = elements.filter((entry) => entry.type === "text");
  if (titles.length > (mode === "poster" ? 1 : 0)) return null;
  const { identity, changed } = target;
  const paired = pairedViews(requirements, changed);
  const persons = elements.filter((entry) => entry.type === "obj" && entry.person === true);
  if (target.viewOnly) {
    if (
      !requirements.pov ||
      target.noPortrait ||
      persons.length ||
      identity ||
      changed?.length ||
      elements.some((e) => e.type !== "obj" || e.view)
    )
      return null;
    target.high_level_description = withPov(target.high_level_description);
    return { prompt: JSON.stringify(trained(target)) };
  }
  if (target.noPortrait) {
    if (
      !requirements.photo ||
      requirements.pov ||
      mode === "poster" ||
      identity ||
      changed?.length ||
      elements.some((e) => e.type !== "obj" || e.view)
    )
      return null;
    if (elements.length > 0)
      target.high_level_description = withRealism(target.high_level_description);
    return { prompt: JSON.stringify(trained(target)) };
  }
  if (requirements.photo && !requirements.pov && elements.length === 0) {
    if (identity || changed?.length) return null;
    return { prompt: JSON.stringify(trained(target)) };
  }
  // One unmarked entry is unambiguous. Never bind a list of unmarked objects as people.
  if (
    !persons.length &&
    (requirements.people !== undefined || mode === "reference") &&
    (elements.length !== 1 || elements[0]?.type !== "obj" || elements[0].person === false)
  )
    return null;
  if (!matchesPicture(requirements, changed, paired ? 1 : persons.length || 1, titles[0]?.text))
    return null;
  if (paired && (!identity || persons.length !== 2)) return null;
  if (identity && !paired) return null;
  const views = new Set<string>();
  for (const entry of elements) {
    if (entry.type !== "obj") continue;
    if (entry.view && !(paired && entry.person)) return null;
    if (paired && entry.person) {
      if (!entry.view || views.has(entry.view)) return null;
      views.add(entry.view);
      const view = entry.view === "front" ? "Left panel, front view." : "Right panel, rear view.";
      entry.desc = `${view} ${identity} ${entry.desc}`;
    }
  }
  const { pov = false } = requirements;
  const summary = target.high_level_description;
  target.high_level_description = withRealism(pov ? withPov(summary) : summary);
  const prompt = JSON.stringify(trained(target));
  return mode === "reference"
    ? { prompt, referencePrompt: instructionCaption(target, pov) }
    : { prompt };
}
