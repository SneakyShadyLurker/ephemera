import { cutText } from "../memory/clamp.ts";
import { castKey } from "./key.ts";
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
/** What looking shows nothing of: only telling or conduct does, and a discovery's basis says so. */
const UNSEEN: readonly CastAnchorField[] = ["experience", "fetishes", "taboos"];

/** A text with the other metric spellings of a height or a weight ("1.78 m", "72 kilos") as "178cm" and "72kg". */
const metric = (text: string): string =>
  text
    .replace(
      /(?<![\d.,])([12])(?:[.,]| ?m ?)(\d{2})(?: ?m(?:et(?:re|er)s?)?)?(?![\p{L}\d])/giu,
      (all, metres, rest) => (/m/i.test(all) ? `${metres}${rest}cm` : all),
    )
    .replace(/(?<![\d.,])(\d{2,3})[- ]?centimet(?:re|er)s?(?!\p{L})/giu, "$1cm")
    .replace(/(?<![\d.,])(\d{2,3})[- ]?kilo(?:gram(?:me)?)?s?(?!\p{L})/giu, "$1kg");

const CHEST = "(?:breasts?|chest|tits|boobs)";
const GARMENT =
  "(?:shirts?|blouse|bra|dress|top|tee|fabric|cloth|clothes|clothing|silk|lace|cotton|satin|mesh|sweater|jumper|towel|robe|coat|jacket|corset|bodice|bikini|swimsuit|sheets?|blanket|cardigan|camisole|vest|hoodie|gown|nightgown|lingerie|apron)";
/**
 * Words that say a chest is bare. Without them a sight of it may be of a
 * full blouse, so no size shows: the cautious side for a story in another
 * language too.
 */
const BARE = new RegExp(
  `\\b(?:topless|naked|nude|undressed|(?:bare|bared|exposed|uncovered),? (?:\\p{L}+,? ){0,3}${CHEST}|${CHEST} (?:\\p{L}+ ){0,4}(?:bare|bared|exposed|uncovered|free))\\b`,
  "iu",
);
/** The bra on its way off, which bares a chest the same text speaks of. */
const OFF = /\b(?:drop|shed|unhook|remove|lose|let|slip|peel|pull|take)s? (?:\p{L}+ ){0,3}bra\b/iu;
const NIPPLES = /\b(?:nipples?|areola[es]?)\b/i;
/** Seen through or under something, or bare in no more than the word. */
const COVERED = new RegExp(
  `\\b(?:(?:under|beneath|through|behind|inside) (?:\\p{L}+ ){0,3}${GARMENT}|(?:covered|hidden)(?! (?:in|with))|(?:not|never|almost|nearly|half|barely)[- ](?:\\p{L}+ ){0,2}(?:bare|bared|exposed|uncovered|topless|naked|nude|undressed))\\b`,
  "iu",
);
/** Whether a sight of a chest is of the bare one. */
function bared(look: string): boolean {
  if (COVERED.test(look)) return false;
  if (BARE.test(look)) return true;
  const nipples = NIPPLES.test(look);
  if (OFF.test(look)) return nipples || new RegExp(`\\b${CHEST}\\b`, "i").test(look);
  return nipples && !new RegExp(`\\b${GARMENT}\\b`, "i").test(look);
}

interface Measure {
  /** Centimetres or kilograms with the unit, or a cup size's letters, with or without a band. */
  size: string;
  cup: boolean;
  text: string;
  at: number;
  estimated: boolean;
}

/** The measurements of a text, placed in its `metric` spelling. */
function measuresOf(raw: string): Measure[] {
  const text = metric(raw);
  return [...text.matchAll(MEASURE)].map((match) => {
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
}

/** Whether a turn writes the measurement, and as no estimate. */
const written = ({ size }: Measure, shown: readonly string[]): boolean =>
  shown.some((text) => measuresOf(text).some((said) => said.size === size && !said.estimated));

/** The pieces of a text between commas and semicolons that `keep` keeps, with the marks between them. */
function pieces(text: string, keep: (piece: string) => boolean): string {
  const kept = (text.match(/[^,;]+[,;]?/g) ?? []).filter((piece) => keep(piece));
  return kept.join("").replace(/^[\s,;]+|[\s,;]+$/g, "");
}

/**
 * A text as the eye reads it: a height or weight `exact` picks to the
 * nearest five, and no piece that holds a cup size it picks. One without
 * such a measurement comes back as it was.
 */
function estimated(text: string, exact: (measure: Measure) => boolean): string {
  if (!measuresOf(text).some((one) => (one.cup || !one.estimated) && exact(one))) return text;
  const dressed = pieces(
    metric(text),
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

/** What a card says a stranger looks like, as sight tells it, within the field's bound: nobody has told the player a number yet. */
export const asSeenStranger = (field: CastAnchorField, text: string): string =>
  field === "height" || field === "build"
    ? cutText(
        estimated(text, () => true),
        castFieldLimit(field),
      )
    : text;

/**
 * The discoveries as sight can make them, over `truth` (the anchor after
 * this batch) and what the player knew `before` it:
 *
 * - a height or weight that is canon's to the unit becomes an estimate;
 * - a chest the value or its quote calls bare shows its size, so canon's cup
 *   size joins it, while one read through the clothes goes with its piece;
 * - experience, fetishes and taboos are never seen.
 *
 * A measurement a turn writes, and what someone said, conduct showed or the
 * player knew, stays as it is, a value keeps within its field's bound, and one with nothing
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
    if (!bared(`${text}. ${evidence}`)) return estimated(text, copied);
    return size === undefined || measuresOf(text).some(({ cup }) => cup)
      ? text
      : `${size.text}, ${text}`;
  });
  for (const field of UNSEEN) if (kept[field]?.basis === "seen") delete kept[field];
  return kept;
}
