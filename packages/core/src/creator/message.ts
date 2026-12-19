import type { PersonaFields } from "../persona.ts";
import { tagged } from "../prompt/tagged.ts";
import { brainstormAnswerLines } from "./brainstorm.ts";
import { type BoxedCover, boxedCover } from "./layout.ts";
import type { ArtLookId } from "./looks.ts";
import { SCENARIO_BLOCKS, SUBJECT_TAGS } from "./parse.ts";
import { type ArtFamily, artAnswer, BRAINSTORM_UNITS } from "./prompts.ts";
import type { BrainstormRound, CardProblem, CreatorArtComposition, CreatorKind } from "./schema.ts";

/*
 * The user message of a card request: the owner's description, and the
 * persona chosen when Create was pressed, so a description that speaks of
 * {{user}} is written around who the player is. The persona is context: the
 * card keeps calling the player {{user}}, since chat adds the persona's own
 * text and the card must stay usable with any persona.
 */

const PERSONA_NOTE =
  "The player plays {{user}} as the persona below. Treat it as part of the description: wherever the description or the card concerns {{user}}, keep it consistent with this persona. {{user}} is never one of the characters you write. Always call them {{user}}, never by the persona's name, and do not copy the persona into the card, because the roleplay supplies it separately.";

/** A persona's context lines (`note`, blank line, `<persona>` block), shared by card creation and rework. */
export function personaContextBlock(persona: PersonaFields, note: string): string[] {
  const about = persona.description.trim();
  const body = [`<name>${persona.name}</name>`, ...(about === "" ? [] : [tagged("about", about)])];
  return [note, "", tagged("persona", body.join("\n"))];
}

/** The user message for writing a card; without a persona, the description alone. */
export function cardPrompt(description: string, persona: PersonaFields | null): string {
  if (persona === null) return description;
  return [
    ...personaContextBlock(persona, PERSONA_NOTE),
    "",
    tagged("player_description", description),
  ].join("\n");
}

/*
 * An image card's texts per kind. A Subject card reads one person; a Multiple
 * Subjects card and a Scenario read everyone shown, so they share the notes
 * and direction texts, which speak of people and the world.
 */
const IMAGE_CARD_SUBJECT_REQUEST =
  "Create the subject shown in the attached image. The image is the player's description. Read the person's apparent age, apparent ethnicity and phenotype, build, skin, face, eyes, hair and hairstyle, expression, visible marks, posture, setting and mood from it, and keep everything you write about their appearance consistent with what the image shows. Their clothing in it is one outfit: the description takes from it only the general style it suggests, never the outfit itself. Fill in everything the image cannot show, such as name, origin, history, personality, sexuality and way of speaking, with specific, coherent choices that fit the person in the image.";

const IMAGE_CARD_GROUP_REQUEST =
  "Create the subjects shown in the attached image. The image is the player's description. Each person it shows is one subject, at most three; if it shows more, the three most prominent are the subjects and the others belong in their stories, and if it shows only one, that person is one of the subjects and you create the other. Read each person's apparent age, apparent ethnicity and phenotype, build, skin, face, eyes, hair and hairstyle, expression, visible marks and posture, and the setting and mood, from it, and keep everything you write about each person's appearance consistent with what the image shows. Each person's clothing in it is one outfit: the description takes from it only the general style it suggests, never the outfit itself. Fill in everything the image cannot show, such as names, origins, histories, personalities, sexuality, ways of speaking and how they know each other, with specific, coherent choices that fit the people in the image.";

const IMAGE_CARD_SCENARIO_REQUEST =
  "Create the scenario this image opens onto. The image is the player's description. Its place, time, light and mood set the world and the opening Location, and the people it shows show who lives in this world: let their apparent origins, looks, dress, bearing and trades shape the kinds of people the card describes, without making any of them a named character. Add only what the frame needs and the image cannot show, such as the premise, the role of {{user}}, the world's rules and factions and the kinds of people who live there, with choices that fit the image.";

const IMAGE_CARD_SUBJECT_NOTES =
  "The notes below are the image prompt that produced this picture. Treat them as part of the description. Take any name, age, occupation, place, relationship or trait they state and build on it. Words about the camera, lens, film, lighting, framing or image style describe the photograph, not the person, so leave them out of the card. Where the notes and the image disagree about how the person looks, the image wins.";

/** The notes text for a Multiple Subjects card and a Scenario. */
const IMAGE_CARD_PEOPLE_NOTES =
  "The notes below are the image prompt that produced this picture. Treat them as part of the description. Take any name, age, occupation, place, relationship or trait they state and build on it. Words about the camera, lens, film, lighting, framing or image style describe the photograph, not the people or the world, so leave them out of the card. Where the notes and the image disagree about how someone looks, the image wins.";

/*
 * The owner's direction for an image card rides last, as the art direction
 * does: it outranks the notes, the image and the system prompt's rules,
 * never the sections and blocks the app parses.
 */
const IMAGE_CARD_SUBJECT_DIRECTION =
  "The owner's direction for this character follows. It is your primary direction: wherever it speaks, follow it before the notes and before any choice the image leaves open, such as name, age, origin, history, personality, sexuality and way of speaking, and treat what it adds as part of the description. It outranks the image too: where it changes how the person looks, follow it, since the portrait can be painted again, and it outranks the instructions' rules wherever it asks for something they leave out or limit. Only the card's sections, their tags and order, the description's blocks and the first message's Location line stay exactly as the instructions say, since the app reads them.";

/** The direction text for a Multiple Subjects card and a Scenario. */
const IMAGE_CARD_PEOPLE_DIRECTION =
  "The owner's direction for this card follows. It is your primary direction: wherever it speaks, follow it before the notes and before any choice the image leaves open, such as names, ages, origins, histories, personalities, sexuality, ways of speaking, the premise and the world, and treat what it adds as part of the description. It outranks the image too: where it changes how someone looks, follow it, since the portrait can be painted again, and it outranks the instructions' rules wherever it asks for something they leave out or limit. Only the card's sections, their tags and order, the description's blocks, the first message's Location line and the number of subjects stay exactly as the instructions say, since the app reads them.";

const IMAGE_CARD_TEXTS: Record<CreatorKind, { request: string; notes: string; direction: string }> =
  {
    subject: {
      request: IMAGE_CARD_SUBJECT_REQUEST,
      notes: IMAGE_CARD_SUBJECT_NOTES,
      direction: IMAGE_CARD_SUBJECT_DIRECTION,
    },
    group: {
      request: IMAGE_CARD_GROUP_REQUEST,
      notes: IMAGE_CARD_PEOPLE_NOTES,
      direction: IMAGE_CARD_PEOPLE_DIRECTION,
    },
    scenario: {
      request: IMAGE_CARD_SCENARIO_REQUEST,
      notes: IMAGE_CARD_PEOPLE_NOTES,
      direction: IMAGE_CARD_PEOPLE_DIRECTION,
    },
  };

/**
 * The user message for writing a card of `kind` from an attached image: the
 * kind's request, then the notes and the owner's direction when given.
 */
export function imageCardPrompt(
  kind: CreatorKind,
  notes: string | null,
  direction: string | null,
): string {
  const texts = IMAGE_CARD_TEXTS[kind];
  return [
    texts.request,
    ...(notes === null ? [] : ["", texts.notes, "", tagged("notes", notes)]),
    ...(direction === null ? [] : ["", texts.direction, "", tagged("direction", direction)]),
  ].join("\n");
}

/* How a character picture follows a direction about the light. */
const ART_DIRECTION_LIGHT =
  "Where the direction speaks of the light, follow it as available light: a time of day, the weather or a source that belongs to the place, such as a window, a lamp, a candle or a screen, lights the picture from where it is. Light made for the picture, from the camera or from equipment set up to light it, is left out of the prompt.";

/*
 * The owner's direction for new art rides in the user message after the
 * notes, so the approved metaprompt stays one constant text: the direction
 * outranks the notes, the portrait, the chosen look and the metaprompt's
 * steps and rules, all but the exposure, the breast size word and how the
 * prompt is written. A character picture's light stays the place's
 * available light as well: the direction moves it only through the place,
 * the time of day or a source that stands there. A Scenario poster keeps
 * its dramatic light, so there the direction speaks for the light too.
 */
const ART_DIRECTION_NOTE = (
  family: ArtFamily | undefined,
  poster: boolean,
  boxed: BoxedCover | null,
) =>
  `The owner's direction for this image follows the notes. It is your primary direction and outranks the notes, the attached portrait, the chosen look and every step and rule of the instructions: wherever it speaks, follow it, such as for the framing, the camera, how many people are shown and how they stand together, the pose, the place, time of day, ${poster ? "light, " : ""}clothing, a state such as drunk or exhausted, expression, mood, era, world, a kind that is not human, the capture or the style, and treat what it adds as part of the notes. A place or time of day it names replaces the Location's. Where it says nothing, keep everything each step requires. Only ${poster ? "" : "the available light, "}the exposure the instructions ask for, the breast size word, the word limit, the ${artAnswer(family, boxed)} and the rules on how the prompt is worded (names, numbers, skin and form) stay exactly as the instructions say.${poster ? "" : ` ${ART_DIRECTION_LIGHT}`}`;

/*
 * With the card's stored portrait attached, the look comes from the image and
 * the notes add what it cannot show. It rides before the direction note, so
 * the owner's direction still outranks both.
 */
const ART_REFERENCE_NOTE = (family: ArtFamily | undefined, boxed: BoxedCover | null) =>
  `The attached image is the card's current portrait. Treat it as how the people in the notes look: take their apparent age, ethnicity and phenotype, face, eyes, hair and hairstyle, skin tone, figure and visible marks from the image, and their clothing too where the notes say nothing about it. Where the notes and the image disagree about how someone looks, the image wins. Take from the notes what the image cannot show, such as the age in years, the temperament, the place and the time of day. The image's own framing, camera, lens and light describe that photograph, not the one you write, so leave them out. The framing, the order of the steps, the word limit, the rules and the ${artAnswer(family, boxed)} stay exactly as the instructions say.`;

/*
 * An explicit look rides in the user message as a tag naming one of the
 * catalogue's looks, so each metaprompt stays one constant text per model,
 * kind and composition. It sits before the direction, which stays last.
 */
const ART_LOOK_NOTE =
  "The owner chose the look for this image. Use the look the <look> tag names from the instructions' list, in its own words, with the framing it gives, and keep everything else as the instructions say.";

/**
 * The user message for writing an image prompt: the source, the reference
 * note when a portrait is attached, the chosen look, then the direction.
 * `kind` tells a Scenario poster, whose light the direction may change, from
 * a character picture, whose light stays the place's own; with `composition`
 * it also tells a cover answered in JSON with slots from one in prose.
 */
export function artPrompt(
  source: string,
  direction: string | null,
  reference = false,
  look: ArtLookId | null = null,
  family?: ArtFamily,
  kind?: CreatorKind,
  composition?: CreatorArtComposition,
): string {
  // A boxed cover answers in JSON, which both notes name as what stays fixed.
  const boxed =
    family === undefined || kind === undefined ? null : boxedCover(family, kind, composition);
  return [
    source,
    ...(reference ? ["", ART_REFERENCE_NOTE(family, boxed)] : []),
    ...(look === null ? [] : ["", ART_LOOK_NOTE, "", tagged("look", look)]),
    ...(direction === null
      ? []
      : [
          "",
          ART_DIRECTION_NOTE(family, kind === "scenario", boxed),
          "",
          tagged("direction", direction),
        ]),
  ].join("\n");
}

/** Tag names as a prose list: "<a>, <b> and <c>". */
const tagList = (names: readonly string[]): string => {
  const tags = names.map((name) => `<${name}>`);
  return `${tags.slice(0, -1).join(", ")} and ${tags.at(-1)}`;
};

/** One problem of a rejected answer, in plain words for the model. */
function problemLine(problem: CardProblem): string {
  switch (problem.code) {
    case "missing":
      return `The <${problem.section}> section is missing or empty.`;
    case "incomplete":
      return `The <${problem.section}> section was opened and never closed.`;
    case "too_long":
      return `The <${problem.section}> section is longer than a card allows.`;
    case "subject_count": {
      const { count, min, max } = problem;
      const needed = min === max ? `exactly ${min}` : `${min} to ${max}`;
      return `The description holds ${count} subject blocks; it needs ${needed}.`;
    }
    case "block_name":
      return `The block <${problem.block}> is not named in lowercase letters joined by underscores.`;
    case "block_tags":
      return `The block <${problem.block}> does not hold ${tagList(SUBJECT_TAGS)} in that order, each closed, or is not closed itself.`;
    case "scenario_blocks":
      return `The description does not hold exactly the blocks ${tagList(SCENARIO_BLOCKS)}, in that order, each closed, with no character blocks inside them: a scenario card holds no fixed characters.`;
  }
}

/**
 * One part a card kept without review leaves empty, as
 * `incompleteForAutomaticKeep` names it: `creatorNotes`; a Scenario block
 * (`Roleplay`, `Setting`, `People` or `Tone`) when empty; or `<block>.<inner>` for
 * an empty inner block of a subject.
 */
function emptyLine(part: string): string {
  const [block, inner] = part.split(".");
  if (inner !== undefined) return `The <${inner}> block of <${block}> is empty.`;
  if (part === "creatorNotes") return `The <${part}> section is missing or empty.`;
  return `The <${part}> block is empty.`;
}

/**
 * The user turn after an answer that failed validation: what was wrong, and
 * a request for the whole card again in the required format. The rejected
 * answer goes before it as the assistant turn. `empty` adds what an image
 * card's stricter bar for an automatic keep still found empty.
 */
export function cardRetryPrompt(problems: CardProblem[], empty: string[] = []): string {
  return [
    "Your card does not follow the required format:",
    ...problems.map((problem) => `- ${problemLine(problem)}`),
    ...empty.map((part) => `- ${emptyLine(part)}`),
    "",
    "Write the whole card again, every section in the required order and format, with nothing outside the sections.",
  ].join("\n");
}

/*
 * A brainstorm's conversation, rebuilt per request from what the browser
 * sends: the server holds nothing between rounds. The request goes as the
 * first user turn unchanged, as `cardPrompt` sends a description without a
 * persona.
 */

/** The user turn after a list with no feedback and no change of kind. */
export const BRAINSTORM_MORE = "Ten new ideas, none of them repeating the ones above.";

/** The user turn after a list when the next one is of `kind`. */
export const brainstormSwitchLine = (kind: CreatorKind): string =>
  `Same request, as ideas for ${BRAINSTORM_UNITS[kind]} instead: ten new ideas.`;

/**
 * The whole brainstorm conversation, in order: the request (user); then for
 * each earlier list its lines (assistant) and what followed it (user): the
 * player's feedback, else the switch line to the kind of the next list (or of
 * this request after the last list), else the "new ideas" line. The route
 * sends every turn but the last as history and the last as the user turn.
 */
export function brainstormMessages(
  description: string,
  rounds: readonly BrainstormRound[],
  kind: CreatorKind,
): { role: "user" | "assistant"; content: string }[] {
  return [
    { role: "user", content: description },
    ...rounds.flatMap((round, at) => {
      const next = rounds[at + 1]?.kind ?? kind;
      const after =
        round.feedback ?? (next === round.kind ? BRAINSTORM_MORE : brainstormSwitchLine(next));
      return [
        { role: "assistant" as const, content: brainstormAnswerLines(round.options) },
        { role: "user" as const, content: after },
      ];
    }),
  ];
}

/** The user turn after an answer with fewer than ten usable ideas. */
export function brainstormRetryPrompt(count: number): string {
  const held =
    count === 0 ? "no usable ideas" : count === 1 ? "one usable idea" : `${count} usable ideas`;
  return `Your answer held ${held} instead of ten. Write the whole list again: exactly ten lines, each one JSON object with the string fields pitch and brief, and nothing else.`;
}
