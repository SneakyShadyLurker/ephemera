import { z } from "zod";

/*
 * Ideogram 4.6 dev has separate caption formats for a photograph and an
 * edit. The writer describes the whole target even when it sees a portrait.
 * Only the reference graph can use instructions about image 1.
 * https://huggingface.co/ideogram-ai/Ideogram-4.6-dev#prompting-guide
 */
export const ideogramFormat = (layout: "photo" | "diptych" | "poster") =>
  `Return only one JSON object. Use exactly these keys in this order, without Markdown, coordinates, palettes or generation settings:
{"high_level_description":"...","style_description":{"aesthetics":"...","lighting":"...","photo":"...","medium":"photograph"},"compositional_deconstruction":{"background":"...","elements":[{"type":"obj","desc":"..."}]}}

Describe the finished picture in full, even when you see a portrait. Never refer to a source image, the notes or an edit. Count only the words in the values toward the word limit. Keep the whole JSON under 5000 characters. Use concrete, positive visual descriptions. Omit unwanted things entirely. Give one definite detail wherever a choice is needed.
- high_level_description opens with the kind of photograph and its subjects. Sum up the action and composition in one sentence of at most 50 words.
- style_description holds the look of the whole picture. Use a short string of mood and composition keywords for aesthetics. Put the physical light source, direction, colour and shadows in lighting. Put the capture, viewpoint, lens feel and focus in photo. Keep camera effects out of the other descriptions. Use neutral colour balance unless the look calls for another treatment.
- background gives the place, ground, time and weather. Put people and objects in elements, farthest first. Describe each in its own obj entry, including its position from the viewer's side. Keep each person's appearance, build, clothing, pose, hands and held objects together in that person's desc. ${layout === "diptych" ? "Describe the same person twice, once in each panel, clearly identifying the left and right views and keeping her identity consistent." : "Use a separate entry for each person."}
${layout === "poster" ? '- Only when there is a Title, add one final {"type":"text","text":"...","desc":"..."} element. Copy the exact Title into text in its original script, with only JSON quoting. Describe the typeface, size, colour and placement in desc.' : "- Use only obj entries."}`;

const detail = z.string().trim().min(1);
const object = z.object({ type: z.literal("obj"), desc: detail });
const title = z.object({ type: z.literal("text"), text: z.string().regex(/\S/), desc: detail });

// Rebuild in the trained key order, stripping any other fields.
const caption = z.object({
  high_level_description: detail,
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
    medium: z.literal("photograph"),
  }),
  compositional_deconstruction: z.object({
    background: detail,
    elements: z.array(z.discriminatedUnion("type", [object, title])).min(1),
  }),
});

function instructionCaption(target: z.infer<typeof caption>) {
  const {
    high_level_description: summary,
    style_description: style,
    compositional_deconstruction: scene,
  } = target;
  return JSON.stringify({
    instruction_caption: {
      high_level_instruction: `Place the matching people from image 1 in this new scene. ${summary}`,
      content_change_instructions: [
        {
          type: "background_variation",
          desc: `Replace the setting of image 1 with this one. ${scene.background}`,
        },
        ...scene.elements.map(({ desc }) => ({
          type: "general_edits",
          desc: `Show this subject as described. ${desc}`,
        })),
      ],
      content_that_stay_the_same: [
        {
          type: "character_reference:character_same",
          desc: "Keep the identity of only the people from image 1 described in the new scene. Match each by appearance. Preserve facial structure, apparent age, skin tone and distinguishing features wherever the new description leaves them unchanged.",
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
export function ideogramPrompts(raw: string, mode: "photo" | "poster" | "reference") {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw.trim());
  let value: unknown;
  try {
    value = JSON.parse(fenced?.[1] ?? raw);
  } catch {
    return null;
  }
  const parsed = caption.safeParse(value);
  if (!parsed.success) return null;
  const target = parsed.data;
  const { elements } = target.compositional_deconstruction;
  if (!elements.some((entry) => entry.type === "obj")) return null;
  const titles = elements.filter((entry) => entry.type === "text");
  if (titles.length > (mode === "poster" ? 1 : 0)) return null;
  const prompt = JSON.stringify(target);
  return mode === "reference"
    ? { prompt, referencePrompt: instructionCaption(target) }
    : { prompt };
}
