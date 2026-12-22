import { locationLine } from "../creator/location.ts";

/*
 * When a turn talks about a photo, the chat offers to develop it. Reading
 * the words is a guess that costs nothing: the offer waits for a press, so a
 * missed photo is worse than one offered too often, short of the everyday
 * phrases that only sound like one ("get the picture", "a picture frame").
 */

/** What the chat calls the photo it talks about. */
export type PhotoKind = "selfie" | "photo";

const START = "(?<![\\p{L}\\p{N}])";
/** The word ends here, and is not the first half of a thing that only holds or makes photos. */
const END =
  "(?![\\p{L}\\p{N}])(?![\\s-]+(?:albums?|booths?|books?|finish|frames?|galler(?:y|ies)|labs?|ops?|perfect|shops?|studios?|windows?)(?!\\p{L}))";

const SELFIE = new RegExp(`${START}selfies?${END}`, "iu");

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

/** Whether these turns talk about a photo, and a selfie if any of them says so; null for none. */
export function photoMention(texts: readonly string[]): PhotoKind | null {
  const read = texts.map(withoutLocation);
  if (read.some((text) => SELFIE.test(text))) return "selfie";
  return read.some((text) => PHOTO.test(text) || TAKEN.test(text) || PICTURE_OF.test(text))
    ? "photo"
    : null;
}
