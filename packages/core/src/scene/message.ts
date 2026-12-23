import { type ArtFamily, artAnswer } from "../creator/prompts.ts";

/*
 * With the card's stored portrait attached, the people's stable looks come
 * from it; what the excerpt changes still wins, and nothing else of the
 * photograph enters the scene. A cover shows a non-human as a human,
 * so the notes keep their kind.
 */
const sceneReferenceNote = (family?: ArtFamily, layoutScene = false) =>
  `The attached image is the card's current portrait. Take each person's stable identity from it: their apparent age, ethnicity and phenotype, face, eye colour, hair, skin tone, figure and visible marks. A person the notes make not human keeps their kind and its visible traits from the notes, such as pointed ears, horns, a tail or the colour of their skin and eyes, since a cover shows them as a human, unless the excerpt changes them. Otherwise, where the notes and the image disagree about how someone looks, the image wins, but a change the excerpt makes to their looks, such as hair cut or dyed, make-up, a wound, a disguise or a transformation, wins over the image. Take nothing else from it: its clothing, pose, expression, place, light, framing and camera describe that photograph, not this moment, which the excerpt gives. The framing, the order of the steps, the word limit, the rules and the ${artAnswer(family, layoutScene ? "scene" : null)} stay exactly as the instructions say.`;

export const SCENE_REFERENCE_NOTE = sceneReferenceNote();

/** The user message for a scene's image prompt: the source, then the reference note when a portrait is attached. */
export function scenePrompt(
  source: string,
  reference: boolean,
  family?: ArtFamily,
  layoutScene = false,
): string {
  return reference ? [source, "", sceneReferenceNote(family, layoutScene)].join("\n") : source;
}
