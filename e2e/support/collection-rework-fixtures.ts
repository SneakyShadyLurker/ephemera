import { CARD_LIMITS } from "../../packages/core/src/card/limits.ts";
import { ANCHOR_ONE, ANCHOR_TWO } from "./rework-fixtures.ts";

/**
 * Synthetic content for AI Rework over the whole collection, shared by the
 * mock upstream and the specs. The owner's request is `ownerRequest`'s, so
 * its two bases mark the answer as for one card (rework-fixtures.ts):
 * `<base>-req` marks what must never persist (a rejected change, the
 * reasons, the summary), `kept` what an accepted change writes. Each card's
 * description names the answer its precise call gets, so one run holds
 * cards answered differently.
 */

/** How the mock answers a card's precise call. */
export type CollectionScript =
  /** The name gains `<kept>-acc` (a change the gallery shows), then a description change holding `-rej`. */
  | "two"
  /** Two description changes, both holding `-rej`: a card to reject whole. */
  | "whole"
  /** The summary alone: the request does not apply to this card. */
  | "none"
  /** As `two`, but the first attempt stops after the first change and holds the stream open. */
  | "stall"
  /** Two name changes that fit together; the second alone makes the name too long. */
  | "long";

const SCRIPTS: readonly CollectionScript[] = ["two", "whole", "none", "stall", "long"];

/** The words in a card's description that name its script. */
const scriptMark = (script: CollectionScript) => `Collection script ${script}.`;

/**
 * Marks a card whose precise call waits until the spec releases the run's
 * request base (`releaseGate` in e2e/support/collection-rework.ts), or the
 * caller leaves.
 */
export const COLLECTION_GATE = "Collection gate.";

/** The script a precise call's card names; null for a card from elsewhere, answered as any rework. */
export function collectionScriptOf(text: string): CollectionScript | null {
  return SCRIPTS.find((script) => text.includes(scriptMark(script))) ?? null;
}

/** The `long` script's name: its tail goes with the first change, `LONG_AT` grows with the second. */
const LONG_AT = "of the Western Reach";
const LONG_TAIL = " and the long tail that change one removes";
const LONG_GROWTH = ", Keeper of the Seven Bells and Admiral of the Northern Lantern Fleet";

/** A name the `long` script fits only with both changes: `first` plus a title near the limit. */
export function longName(first: string): string {
  const name = `${first} ${LONG_AT}, Warden of the Salt Roads, Steward of the Amber Coast and its Lighthouses${LONG_TAIL}`;
  const limit = CARD_LIMITS.nameLength;
  if (
    name.length > limit ||
    name.length + LONG_GROWTH.length <= limit ||
    name.length - LONG_TAIL.length + LONG_GROWTH.length > limit
  ) {
    throw new Error(`longName does not straddle the name limit: ${name.length}`);
  }
  return name;
}

/**
 * The card JSON for `POST /api/characters`: the two rework anchors and the
 * script's mark in the description, and with `gate` the gate's mark.
 */
export function collectionCharacter({
  name,
  script,
  gate = false,
  creator = "",
  tags = ["placeholder"],
}: {
  name: string;
  script: CollectionScript;
  gate?: boolean;
  creator?: string;
  tags?: string[];
}) {
  return {
    name,
    nickname: "",
    description: [
      ANCHOR_ONE,
      ANCHOR_TWO,
      scriptMark(script),
      ...(gate ? [COLLECTION_GATE] : []),
    ].join(" "),
    firstMessage: "She looks up from the ledger.",
    alternateGreetings: [],
    creatorNotes: "",
    tags,
    creator,
    characterVersion: "",
  };
}

const block = (field: string, why: string, find: string, replace: string) =>
  [
    "<change>",
    `<field>${field}</field>`,
    `<why>${why}</why>`,
    `<find>${find}</find>`,
    `<replace>${replace}</replace>`,
    "</change>",
  ].join("\n");

/** The card's name as the rework request sends it. */
export const sentName = (text: string): string =>
  /<card>\n<name>\n([\s\S]*?)\n<\/name>/u.exec(text)?.[1] ?? "";

/**
 * The model's answer to a precise call, as its blocks: the changes, then the
 * summary. Every reason holds `<requestBase>-why`, the summary `-sum`.
 */
export function collectionAnswer(
  script: CollectionScript,
  { requestBase, keptBase, name }: { requestBase: string; keptBase: string; name: string },
): string[] {
  const why = `${requestBase}-why`;
  const summary = `<summary>Summary ${requestBase}-sum.</summary>`;
  switch (script) {
    case "two":
    case "stall":
      return [
        block("name", `The name carries the request. ${why}`, "", `${name} ${keptBase}-acc`),
        block(
          "description",
          `The graduation year follows. ${why}`,
          ANCHOR_TWO,
          `Replaced two ${requestBase}-rej.`,
        ),
        summary,
      ];
    case "whole":
      return [
        block(
          "description",
          `Her age follows. ${why}`,
          ANCHOR_ONE,
          `Replaced one ${requestBase}-rej.`,
        ),
        block(
          "description",
          `The graduation year follows. ${why}`,
          ANCHOR_TWO,
          `Replaced two ${requestBase}-rej.`,
        ),
        summary,
      ];
    case "none":
      return [`<summary>The request does not apply to this card. ${requestBase}-sum.</summary>`];
    case "long":
      return [
        block("name", `The tail goes. ${why}`, LONG_TAIL, ""),
        block("name", `The title grows. ${why}`, LONG_AT, `${LONG_AT}${LONG_GROWTH}`),
        summary,
      ];
  }
}
