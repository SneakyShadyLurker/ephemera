import { clipText } from "../card/limits.ts";
import { tagged } from "../prompt/tagged.ts";
import type { PictureRequirements } from "./composition.ts";
import { CREATOR_LIMITS as C } from "./limits.ts";
import { locationLine } from "./location.ts";
import {
  type AnswerBlock,
  descriptionBlocks,
  descriptionOutline,
  type ScenarioBlock,
  type SubjectTag,
} from "./parse.ts";
import type { CreatorKind } from "./schema.ts";

/*
 * The text the browser sends back for the art request: only what the art
 * metaprompt needs from the card in memory, never the whole card.
 */

const textOf = (blocks: AnswerBlock[], name: SubjectTag | ScenarioBlock): string =>
  blocks.find((block) => block.name === name)?.text ?? "";

let sentences: Intl.Segmenter | undefined;

/** The first `count` sentences of a text, for a line or two of context. */
export function leadingSentences(text: string, count: number): string {
  sentences ??= new Intl.Segmenter("en", { granularity: "sentence" });
  const kept: string[] = [];
  for (const { segment } of sentences.segment(text)) {
    if (kept.length === count) break;
    kept.push(segment.trim());
  }
  return kept.join(" ");
}

/**
 * A character's looks: its appearance, with its bounded background for age,
 * home, era and any lasting state, and its bounded personality for
 * expression and posture.
 */
const character = (block: AnswerBlock): string =>
  tagged(
    block.name,
    [
      tagged(
        "background",
        clipText(textOf(block.blocks, "backgroundstory").trim(), C.artBackgroundLength),
      ),
      tagged("appearance", textOf(block.blocks, "appearance")),
      tagged(
        "temperament",
        clipText(textOf(block.blocks, "personality").trim(), C.artPersonalityLength),
      ),
    ].join("\n"),
  );

/**
 * Subject and Group: each subject's looks. Scenario: the card's title, which
 * its cover letters like a movie poster, the premise (the first line of
 * Roleplay), and Setting, People and Tone whole, so a detail the player set
 * anywhere in them can reach the picture; the metaprompt keeps to what a
 * photograph can show. Every
 * source starts with the opening's (firstMessage) Location line, whose place and
 * time the image shows, so the clip never reaches it; an opening without one
 * sends none.
 */
export function artSource(
  kind: CreatorKind,
  description: string,
  opening: string,
  title = "",
): string {
  const blocks = descriptionBlocks(description);
  const parts =
    kind !== "scenario"
      ? blocks.map(character)
      : [
          tagged("Premise", textOf(blocks, "Roleplay").split("\n")[0] ?? ""),
          tagged("Setting", clipText(textOf(blocks, "Setting").trim(), C.artBackgroundLength)),
          // A Scenario saved before People had its own block has none to send.
          ...(textOf(blocks, "People") === "" ? [] : [tagged("People", textOf(blocks, "People"))]),
          tagged("Tone", textOf(blocks, "Tone")),
        ];
  const location = locationLine(opening);
  if (location !== "") parts.unshift(tagged("Location", location));
  return clipText([...scenarioTitle(kind, title), ...parts].join("\n\n"), C.artSourceLength);
}

export function coverRequirements(
  kind: CreatorKind,
  source: string,
  directed: boolean,
): PictureRequirements {
  if (kind === "scenario") {
    const title = /^<Title>\n([\s\S]*?)\n<\/Title>/.exec(source)?.[1] ?? null;
    return { title, directed, people: 3 };
  }
  if (kind === "subject") return { people: 1, directed };
  if (source.length >= C.artSourceLength) return { directed };
  const { blocks, outside } = descriptionOutline(source);
  const people = blocks.filter((block) => block.name !== "Location");
  // Only count complete, creator-shaped sources. An imported description can contain any tags.
  if (
    outside ||
    !people.length ||
    people.some(
      (block) =>
        block.state !== "complete" ||
        block.name === "description" ||
        block.blocks.map((child) => child.name).join(",") !== "background,appearance,temperament" ||
        block.blocks.some((child) => child.state !== "complete"),
    )
  )
    return { directed };
  return { people: people.length, directed };
}

/** A Scenario's title as its art source opens with it; nothing for other kinds or no title. */
export const scenarioTitle = (kind: CreatorKind, title: string): string[] =>
  kind === "scenario" && title.trim() !== "" ? [tagged("Title", title.trim())] : [];
