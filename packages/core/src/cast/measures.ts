import { cutText } from "../memory/clamp.ts";
import { castKey, castWords } from "./key.ts";
import { castFieldLimit } from "./limits.ts";
import type { CastAnchor, CastAnchorField, CastDiscoveries } from "./register.ts";

/*
 * How exactly a look tells something. A model that reads the whole anchor
 * copies "178cm" or "virgin" into what the player saw, although nobody sees
 * a height to the centimetre or a history at all. From sight a height and a
 * weight are estimates, a cup size shows once the breasts are bare, and what
 * only words or conduct tell stays untold.
 */

/** A cup size, with its band or as letters before "cup", a height or a weight, with the words that only belong to it. */
const MEASURE =
  /(?:\bEU\s+)?\b(?:(\d{2,3})\s?(cm|kg|[A-K]{1,3})\b(?:[- ]?cups?\b)?|([A-K]{1,3})[- ]?cups?\b)/g;
/** An estimate already: what stands before its number says so. */
const ESTIMATED =
  /(?:[~≈]|\b(?:about|around|roughly|nearly|almost|circa|ca\.?|approximately))\s*$/i;
/** What looking shows nothing of: only telling or conduct does. */
const UNSEEN: readonly CastAnchorField[] = ["experience", "fetishes", "taboos"];
/**
 * Words that say a chest is bare. Without one a sight of it may be of a full
 * blouse, so no size shows: the cautious side for a story in another
 * language too.
 */
const BARE =
  /\b(?:bare|bared|naked|nude|topless|undressed|exposed|uncovered|nipples?|areola[es]?|(?:swing|spill|hang|fall|sway|bounce)(?:s|ing)? free|(?:drops?|sheds?|unhooks?|removes?|loses?|without|no) (?:her |the |a )?bra)\b/i;

interface Measure {
  /** Centimetres or kilograms with the unit, or a cup size's letters, with or without a band. */
  size: string;
  cup: boolean;
  text: string;
  at: number;
  estimated: boolean;
}

const measuresOf = (text: string): Measure[] =>
  [...text.matchAll(MEASURE)].map((match) => {
    const [whole, digits, unit = "", letters] = match;
    const cup = unit !== "cm" && unit !== "kg";
    return {
      size: cup ? (letters ?? unit) : `${digits}${unit}`,
      cup,
      text: whole,
      at: match.index,
      estimated: ESTIMATED.test(text.slice(0, match.index)),
    };
  });

/** Whether a turn writes the measurement: with its unit, or a height in metres. */
function written({ size, cup }: Measure, shown: readonly string[]): boolean {
  if (shown.some((text) => measuresOf(text).some((said) => said.size === size && !said.estimated)))
    return true;
  if (cup) return false;
  const number = size.slice(0, -2);
  const form = size.endsWith("cm")
    ? new RegExp(
        `(?<!\\d)(?:${number}[- ]?centimet(?:re|er)s?|${number.slice(0, -2)}[.,]${number.slice(-2)} ?m(?:et(?:re|er)s?)?)(?!\\p{L})`,
        "iu",
      )
    : new RegExp(`(?<!\\d)${number}[- ]?kilo(?:gram)?s?(?!\\p{L})`, "iu");
  return shown.some((text) => form.test(text));
}

/** The pieces of a text between commas and semicolons that `keep` keeps, with the marks between them. */
function pieces(text: string, keep: (piece: string) => boolean): string {
  const kept = (text.match(/[^,;]+[,;]?/g) ?? []).filter((piece) => keep(piece));
  return kept.join("").replace(/^[\s,;]+|[\s,;]+$/g, "");
}

/**
 * A text as the eye reads it: a height or weight `exact` picks to the
 * nearest five, and no piece that holds a cup size it picks.
 */
function estimated(text: string, exact: (measure: Measure) => boolean): string {
  const dressed = pieces(
    text,
    (piece) => !measuresOf(piece).some((measure) => measure.cup && exact(measure)),
  );
  return measuresOf(dressed)
    .toReversed()
    .reduce(
      (value, { cup, size, text: words, at, estimated: already }) =>
        cup || already || !exact({ size, cup, text: words, at, estimated: already })
          ? value
          : `${value.slice(0, at)}~${Math.round(Number.parseInt(size, 10) / 5) * 5}${size.slice(-2)}${value.slice(at + words.length)}`,
      dressed,
    );
}

/** What a card says a stranger looks like, as sight tells it: nobody has told the player a number yet. */
export const asSeenStranger = (field: CastAnchorField, text: string): string =>
  field === "height" || field === "build" ? estimated(text, () => true) : text;

/**
 * The discoveries as sight can make them, over `truth` (the anchor after
 * this batch) and what the player knew `before` it:
 *
 * - a height or weight that is canon's to the unit becomes an estimate;
 * - a chest the value or its quote calls bare shows its size, so canon's cup
 *   size joins it, while one read through the clothes goes with its piece;
 * - a piece of experience, fetishes or taboos in canon's words is not seen.
 *
 * What a turn writes, someone said, conduct showed or the player knew stays
 * as it is, a value keeps within its field's bound, and one with nothing
 * left is no discovery.
 */
export function asSeen(
  discovered: CastDiscoveries,
  truth: CastAnchor,
  before: CastAnchor,
  shown: readonly string[],
): CastDiscoveries {
  const sizes = (anchor: CastAnchor): Measure[] =>
    [anchor.height, anchor.weight, anchor.build, anchor.breasts].flatMap(measuresOf);
  const canon = new Set(sizes(truth).map(({ size }) => size));
  // What the player only estimated they do not know to the unit.
  const known = new Set(sizes(before).flatMap((one) => (one.estimated ? [] : [one.size])));
  const copied = (measure: Measure) =>
    canon.has(measure.size) && !known.has(measure.size) && !written(measure, shown);
  const kept = { ...discovered };
  const settle = (field: CastAnchorField, read: (value: string, evidence: string) => string) => {
    const item = kept[field];
    if (item === undefined || item.basis !== "seen") return;
    const value = cutText(read(item.value, item.evidence), castFieldLimit(field));
    if (value === item.value) return;
    if (castKey(value) === "") delete kept[field];
    else kept[field] = { ...item, value };
  };
  for (const field of ["height", "weight", "build"] as const)
    settle(field, (text) => estimated(text, copied));
  const size = measuresOf(truth.breasts).find(({ cup }) => cup);
  settle("breasts", (text, evidence) => {
    if (!BARE.test(text) && !BARE.test(evidence)) return estimated(text, copied);
    return size === undefined || measuresOf(text).some(({ cup }) => cup)
      ? text
      : `${size.text}, ${text}`;
  });
  const read = new Set(shown.flatMap(castWords));
  for (const field of UNSEEN) {
    const secret = new Set(castWords(truth[field]));
    const had = new Set(castWords(before[field]));
    settle(field, (text) =>
      pieces(
        text,
        (piece) =>
          !castWords(piece).some(
            // The words that carry a history or a taste, not the ones that join them.
            (word) => word.length > 3 && secret.has(word) && !had.has(word) && !read.has(word),
          ),
      ),
    );
  }
  return kept;
}
