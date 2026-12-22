import { locationLine } from "../creator/location.ts";

/*
 * When a turn talks about a photo, the chat offers to develop it. Reading
 * the words is a guess that costs nothing: the offer waits for a press, so a
 * missed photo is worse than one offered too often, short of the everyday
 * phrases that only sound like one ("get the picture", "a picture frame").
 */

/** What the chat calls the photo it talks about. */
export const PHOTO_KINDS = ["selfie", "photo"] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

const START = "(?<![\\p{L}\\p{N}])";
/** The word ends here, and is not the first half of a thing that only holds or makes photos. */
const END =
  "(?![\\p{L}\\p{N}])(?![\\s-]+(?:albums?|booths?|books?|finish|frames?|galler(?:y|ies)|labs?|ops?|perfect|shops?|studios?|windows?)(?!\\p{L}))";

const SELFIE = new RegExp(`${START}selfies?${END}`, "giu");

/** Words that name a photo wherever they stand. */
const PHOTO = new RegExp(
  `${START}(?:photos?|fotos?|pics?|photograph(?:s|ed|ing)?|snapshots?|polaroids?|nudes)${END}`,
  "iu",
);

/**
 * "Picture" and "image" mean a photo only in company: someone takes, sends
 * or shows one in the same sentence. "Picture" is also a verb ("picture it")
 * and a figure of speech ("the bigger picture").
 */
const TAKEN = new RegExp(
  `${START}(?:tak(?:e|es|en|ing)|took|snap(?:s|ped|ping)?|sen(?:d|ds|ding|t)|show(?:s|ed|n|ing)?|shar(?:e|es|ed|ing)|post(?:s|ed|ing)?|attach(?:es|ed|ing)?|text(?:s|ed|ing)?)(?!\\p{L})[^.!?\\n]{0,40}(?<!\\p{L}|big |bigger |full |whole )(?:pictures?|images?)${END}(?!\\s+(?:how|it|me|what|you)(?!\\p{L}))`,
  "iu",
);

/** "The picture my friend took" or "an image taken yesterday", within the same sentence. */
const TAKEN_AFTER = new RegExp(
  `${START}(?<!big |bigger |full |whole )(?:pictures?|images?)${END}(?!\\s+(?:this|it|how|what)\\b)[ \\t][^.!?\\n]{0,40}(?<!\\p{L})(?:took|taken|snapped|captured)(?!\\p{L})`,
  "iu",
);

/** "A picture of her": a photo even when no one is said to take it. */
const PICTURE_OF = new RegExp(
  `${START}pictures?\\s+of\\s+(?:her|him|me|them|us|you|(?:her|him|my|your)self|(?:our|them|your)selves)(?!\\p{L})`,
  "iu",
);

/** The turn without the Location line that opens it: a photo studio is a place, not a photo. */
function withoutLocation(text: string): string {
  if (locationLine(text) === "") return text;
  const start = text.trimStart();
  const newline = start.indexOf("\n");
  return newline === -1 ? "" : start.slice(newline + 1);
}

// A delivery notice refers back to the requested capture. A later description
// of a photo, on the other hand, should leave the viewpoint up to the writer.
const DELIVERY =
  /\b(?:the|your)\s+(?:photo|pic|picture|image|snapshot)\s+(?:arrives?|arrived|lands?|landed|comes? through|came through)\b/giu;

/** The latest capture mentioned in the exchange, or null for none. */
export function photoMention(texts: readonly string[]): PhotoKind | null {
  let kind: PhotoKind | null = null;
  for (const turn of texts) {
    const text = withoutLocation(turn);
    let start = 0;
    for (const match of text.matchAll(SELFIE)) {
      kind = "selfie";
      start = match.index + match[0].length;
    }
    const rest = kind === "selfie" ? text.slice(start).replace(DELIVERY, " ") : text;
    if (PHOTO.test(rest) || TAKEN.test(rest) || TAKEN_AFTER.test(rest) || PICTURE_OF.test(rest)) {
      kind = "photo";
    }
  }
  return kind;
}
