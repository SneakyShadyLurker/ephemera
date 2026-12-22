import { clipText, textLength } from "../card/limits.ts";
import type { SheetFields } from "../card/schema.ts";
import { type SpeakerNames, speakerOf } from "../chat.ts";
import { savedCardArtSource } from "../creator/saved-art-source.ts";
import type { CreatorKind } from "../creator/schema.ts";
import { tagged } from "../prompt/tagged.ts";
import {
  BOUNDARY_BYTES_PER_TOKEN,
  clipTailToTokens,
  estimateTokens,
  utf8Bytes,
} from "../tokens.ts";
import { SCENE_LIMITS } from "./limits.ts";
import type { PhotoKind } from "./photo.ts";

/*
 * The scene source: what the prompt model reads to picture the chat's
 * current moment. Chat content (PRINCIPLES.md 1): built in the tab, sent
 * with one request, never kept.
 */

/** A shown turn as the excerpt reads it. */
type SceneTurn = { role: string; content: string; name?: string | undefined };

const SEPARATOR = "\n\n";

/**
 * The chat's latest shown turns, oldest first, each as "Speaker: text" and
 * separated by blank lines: walking back from the newest, it stops before a
 * turn that would take the whole past `excerptTokens` or `excerptTurns`. The
 * newest turn is always kept; alone over the budget, it keeps its end, the
 * scene's latest state. No turns give "".
 */
export function sceneExcerpt(
  turns: readonly SceneTurn[],
  names: SpeakerNames,
  limits: { excerptTokens: number; excerptTurns: number } = SCENE_LIMITS,
): string {
  const budget = limits.excerptTokens * BOUNDARY_BYTES_PER_TOKEN;
  const lines: string[] = [];
  let bytes = 0;
  for (let index = turns.length - 1; index >= 0 && lines.length < limits.excerptTurns; index--) {
    const turn = turns[index];
    if (turn === undefined) break;
    const label = `${speakerOf(turn, names)}: `;
    const line = `${label}${turn.content}`;
    const added = utf8Bytes(line) + (lines.length === 0 ? 0 : utf8Bytes(SEPARATOR));
    if (bytes + added <= budget) {
      lines.unshift(line);
      bytes += added;
      continue;
    }
    if (lines.length === 0) {
      lines.push(
        `${label}${clipTailToTokens(turn.content, limits.excerptTokens - estimateTokens(label))}`,
      );
    }
    break;
  }
  return lines.join(SEPARATOR);
}

/**
 * The photo the chat talks about, asked for in place of the moment around
 * it. The scene metaprompt pictures the end of the excerpt, so this names
 * the instant its words about the moment mean instead, and leaves who is
 * shown, the light and the answer to it.
 */
const photoNote = (kind: PhotoKind) =>
  [
    `This time the picture is the ${kind} the excerpt talks about, the latest one if there are several, instead of a view of the moment around it. Write the prompt for that ${kind} itself, as its viewer sees it: never a phone, a screen, a print or a frame with the ${kind} on it.`,
    `Wherever the instructions speak of the moment, the end of the excerpt, the latest turns or how someone is now, they mean the instant this ${kind} was taken, even if the story has moved on since.`,
    `Take what it shows from what the excerpt says about it: the pose, the expression, the clothing, the place, the time of day and the framing. Where the excerpt leaves one of these open, choose what fits that instant. A ${kind} only asked for or promised so far is taken now, the way the excerpt asks for it.`,
    kind === "selfie"
      ? "It counts as the person taking a picture of themselves with their phone, so it has the selfie look even before the excerpt has them take it, unless the excerpt's era has no such phones."
      : "It has the selfie look only if the person in it takes it themselves with their phone.",
    `Who may be in the frame stays as the instructions say. If the ${kind} would show only {{user}} or no one the instructions allow, picture the moment at the end of the excerpt after all.`,
  ].join(" ");

/**
 * The user message's source for a scene: the card's notes as its new art
 * reads them, the people present as the chat's cast register has them
 * (`castPeopleNotes`), who speaks in the excerpt, and the excerpt. Over
 * `SCENE_LIMITS.sourceLength`, the notes are cut first, then the people;
 * the excerpt holds the moment. With `photo`, it ends by asking for the photo
 * the excerpt talks about.
 */
export function sceneSource(input: {
  kind: CreatorKind;
  card: Pick<SheetFields, "description" | "firstMessage">;
  excerpt: string;
  names: SpeakerNames;
  /** The present people's notes; "" or absent leaves the block out. */
  people?: string;
  photo?: PhotoKind | undefined;
}): string {
  const { user, char } = input.names;
  // A Scenario's name is its title: the narrator speaks under it, and no one is called that.
  const speaker =
    input.kind === "scenario"
      ? `"${char}" is the scenario's title, under which the narrator speaks.`
      : `The character is "${char}".`;
  const rest = [
    `${speaker} "${user}" is {{user}}, the other voice in the excerpt: context only, never shown.`,
    "",
    tagged("excerpt", input.excerpt),
    ...(input.photo === undefined ? [] : ["", photoNote(input.photo)]),
  ].join("\n");
  const block = (tag: string, text: string) => (text === "" ? "" : `${tagged(tag, text)}\n\n`);
  const assemble = (notes: string, people: string) =>
    `${block("notes", notes)}${block("people", people)}${rest}`;
  /** Room for one block's text beside the others, as the whole's limit leaves it. */
  const room = (whole: string) => Math.max(0, SCENE_LIMITS.sourceLength - (textLength(whole) - 1));
  const notesWhole = savedCardArtSource(input.kind, input.card);
  const people = clipText(input.people ?? "", room(assemble("", "x")));
  const notes = clipText(notesWhole, room(assemble("x", people)));
  return clipText(assemble(notes, people), SCENE_LIMITS.sourceLength);
}
