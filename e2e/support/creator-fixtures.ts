/**
 * Synthetic content for AI card creation, shared by the mock upstream, the
 * mock ComfyUI and the specs. Every piece carries a mark derived from one
 * base, so a spec that writes the description knows every mark that follows
 * from it: the description holds `<base>-desc`, the card the model writes
 * `<base>-card` (a first draft it is asked to write again `<base>-draft`),
 * the image prompt `<base>-prompt`, the four portraits `<base>-img0` to
 * `<base>-img3` and a direction `<base>-steer` (typed for new art, sent with an
 * image card, or said in a chat whose scene is pictured, which paints one,
 * `<base>-img0`). A base from `canary()` makes every mark a
 * retention canary; another base marks content that may persist. A
 * `<base>-keep` mark beside the description makes the card derive from that
 * base instead, so a canary description can yield a card that persists.
 * A brainstorm request holds `<base>-ask`, its ideas' pitches `<base>-idea`,
 * their briefs `<base>-brief` beside `<base>-desc` (so a picked brief writes
 * the base's card), and the player's feedback `<base>-tune`.
 */

import { cachedPlainPng, commentPng, pngWithNoise } from "../../apps/server/test/image-fixtures.ts";
import { brainstormAnswerLines } from "../../packages/core/src/creator/brainstorm.ts";
import { CREATOR_ART, CREATOR_LIMITS } from "../../packages/core/src/creator/limits.ts";
import {
  type BrainstormOption,
  type CreatorKind,
  creatorKindSchema,
} from "../../packages/core/src/creator/schema.ts";

export type Mark =
  | "desc"
  | "keep"
  | "card"
  | "draft"
  | "prompt"
  | "steer"
  | "ask"
  | "idea"
  | "brief"
  | "tune"
  | `img${number}`;

export const mark = (base: string, what: Mark) => `${base}-${what}`;

/** The base of the first `what` mark in `text`. */
export const baseOf = (text: string, what: Mark): string | undefined =>
  new RegExp(`([\\w-]+?)-${what}(?![\\w-])`).exec(text)?.[1];

/** In a description, asks the mock upstream for a first draft without its opening. */
const DRAFT_FIRST = "mock-card-retry";
export const startsWithDraft = (text: string) => text.includes(DRAFT_FIRST);

/** The owner's description: neutral placeholder prose with its mark. */
export const ownerDescription = (base: string, draftFirst = false) =>
  `A placeholder archivist who keeps a quiet ledger in a slate town. ${mark(base, "desc")}${draftFirst ? ` ${DRAFT_FIRST}` : ""}`;

/** The card's name: the base's last eight characters keep it unique. */
export const cardName = (kind: CreatorKind, base: string) =>
  `${{ subject: "Ada Reed", group: "Ada Reed and Bo Lind", scenario: "The Slate Valley" }[kind]} ${base.slice(-8)}`;

const subject = (card: string, name = "ada_reed") =>
  [
    `<${name}>`,
    `<backgroundstory>Ada is 34 and keeps the placeholder archive in Testtown. ${card}</backgroundstory>`,
    `<appearance>Tall, placeholder build, grey eyes, short dark hair. ${card}</appearance>`,
    `<personality>Calm, curious and exact. ${card}</personality>`,
    '<vocabulary>Short sentences. "Sample phrase."</vocabulary>',
    `</${name}>`,
  ].join("\n");

/** The model's tagged answer for a card of `kind`. */
export function cardAnswer(kind: CreatorKind, base: string): string {
  const card = mark(base, "card");
  const description =
    kind === "subject"
      ? subject(card)
      : kind === "group"
        ? `${subject(card)}\n${subject(card, "bo_lind")}`
        : [
            `<Roleplay>\nA placeholder premise: {{user}} arrives as a surveyor. ${card}\nThe narrator invents the valley's people as play needs them.\n</Roleplay>`,
            `<Setting>A placeholder valley town of slate roofs. ${card}</Setting>`,
            `<People>Placeholder millers in flour-white aprons. ${card}</People>`,
            "<Tone>Quiet placeholder mood, past tense.</Tone>",
          ].join("\n");
  return [
    `<name>${cardName(kind, base)}</name>`,
    `<description>\n${description}\n</description>`,
    `<firstMessage>Location: the archive, dusk.\nRain ticks on the roof. ${card}</firstMessage>`,
    `<creatorNotes>A placeholder archivist to meet. ${card}</creatorNotes>`,
  ].join("\n");
}

/**
 * A first draft that fails validation: no opening, and marked
 * `<base>-draft` instead of `<base>-card`.
 */
export const firstDraft = (kind: CreatorKind, base: string): string =>
  cardAnswer(kind, base)
    .replace(/<firstMessage>[\s\S]*?<\/firstMessage>\n/, "")
    .replaceAll(mark(base, "card"), mark(base, "draft"));

/**
 * A Subject answer without `<creatorNotes>`: the validator accepts it, the
 * stricter bar for a card kept without review does not.
 */
export const incompleteCardAnswer = (base: string): string =>
  cardAnswer("subject", base)
    .split("\n")
    .filter((line) => !line.startsWith("<creatorNotes>"))
    .join("\n");

/** The image prompt the model writes from the art source. */
export const imagePrompt = (base: string) =>
  `A tall archivist with grey eyes stands in a placeholder reading room, lit by a window on the left. ${mark(base, "prompt")}`;

/**
 * A decodable PNG of the batch's size whose `tEXt` chunk, right after the
 * header, carries `marker` as raw bytes. The pixels are encoded once; the
 * portrait pipeline strips text chunks when it re-encodes.
 */
export function portraitPng(marker: string): Buffer {
  return commentPng(cachedPlainPng(CREATOR_ART.width, CREATOR_ART.height), marker);
}

/** Rows of random pixels at the top of a noisy portrait: about 128 KiB no encoder can shrink. */
const NOISE_ROWS = 32;

/**
 * As `portraitPng`, but its top rows are random pixels, so the PNG the
 * portrait pipeline re-encodes from it is unique to this call: those bytes
 * mark the image after the text chunk is gone.
 */
export const noisyPortraitPng = (marker: string, noiseRows = NOISE_ROWS): Buffer =>
  commentPng(pngWithNoise(CREATOR_ART.width, CREATOR_ART.height, noiseRows), marker);

const BRAINSTORM_KIND = /\bmock-brainstorm-(subject|group|scenario)\b/;
/** The kind a brainstorm request names for the mock's classifier, if any. */
export const brainstormKindOf = (text: string): CreatorKind | undefined =>
  creatorKindSchema.safeParse(BRAINSTORM_KIND.exec(text)?.[1]).data;

/** The player's brainstorm request: neutral placeholder prose with its mark, and a kind for the mock. */
export const brainstormRequest = (base: string, kind?: CreatorKind) =>
  `Something slow and tense in a snowed-in placeholder hotel. ${mark(base, "ask")}${kind === undefined ? "" : ` mock-brainstorm-${kind}`}`;

/** Idea `n` (from 1) of brainstorm round `round` (from 1) for `kind`. */
export const brainstormIdea = (
  kind: CreatorKind,
  base: string,
  round: number,
  n: number,
): BrainstormOption => ({
  pitch: `Idea ${n} for ${kind}, round ${round} ${mark(base, "idea")}`,
  brief: `A placeholder brief for idea ${n}. ${mark(base, "desc")} ${mark(base, "brief")}`,
});

/**
 * The model's answer for brainstorm round `round`: ten lines, one JSON object
 * each, but for the ideas `kept` (by number, from 1), repeated word for word.
 */
export function brainstormAnswer(
  kind: CreatorKind,
  base: string,
  round: number,
  kept: ReadonlyMap<number, BrainstormOption> = new Map(),
): string {
  return brainstormAnswerLines(
    Array.from(
      { length: CREATOR_LIMITS.brainstormOptions },
      (_, i) => kept.get(i + 1) ?? brainstormIdea(kind, base, round, i + 1),
    ),
  );
}

/** A base for marks that may persist: a kept card's text, never a canary. */
export const keptBase = () => `kept-${crypto.randomUUID().slice(0, 8)}`;
