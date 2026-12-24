import { castKey, saysMore } from "./key.ts";
import type { CastAnchor, CastAnchorField, CastDiscoveries } from "./register.ts";

/*
 * How exactly a look tells something. A model that reads the whole anchor
 * copies "178cm" or "virgin" into what the player saw, although nobody sees
 * a height to the centimetre or a history at all. From sight a height and a
 * weight are estimates, a cup size shows once the breasts do, and what only
 * words or conduct tell stays untold. Digits and units are the same in every
 * language, so this much needs no model.
 */

/** A cup size, with its band or as letters before "cup", a height or a weight, with the words that only belong to it. */
const MEASURE =
  /(?:\bEU\s+)?\b(?:(\d{2,3})\s?(cm|kg|[A-K]{1,3})\b(?:[- ]?cups?\b)?|([A-K]{1,3})[- ]?cups?\b)/g;
/** An estimate already: what stands before its number says so. */
const ESTIMATED =
  /(?:[~≈]|\b(?:about|around|roughly|nearly|almost|circa|ca\.?|approximately))\s*$/i;
/** What looking shows nothing of: only telling or conduct does. */
const UNSEEN: readonly CastAnchorField[] = ["experience", "fetishes", "taboos"];

/** A measurement in a text: what it says, as another text with it says the same, and where it stands. */
interface Measure {
  /** Centimetres or kilograms with the unit, or a cup size's letters, with or without a band. */
  size: string;
  cup: boolean;
  text: string;
  at: number;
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
    };
  });

/** Whether a turn writes the measurement: the size itself, or a height's or weight's number in another unit's form. */
function written({ size, cup }: Measure, shown: readonly string[]): boolean {
  if (cup) return shown.some((text) => measuresOf(text).some((said) => said.size === size));
  const number = new RegExp(`(?<!\\d)${Number.parseInt(size, 10)}(?!\\d)`);
  // "1.78 m" writes 178 as well.
  return shown.some((text) => number.test(text.replace(/(?<=\d)[.,](?=\d)/g, "")));
}

/** The pieces of a text between commas and semicolons that `keep` keeps, with the marks between them. */
function pieces(text: string, keep: (piece: string) => boolean): string {
  const kept = (text.match(/[^,;]+[,;]?/g) ?? []).filter((piece) => keep(piece));
  return kept.join("").replace(/^[\s,;]+|[\s,;]+$/g, "");
}

/** A height or weight as the eye judges it: to the nearest five. */
const estimate = (size: string): string =>
  `~${Math.round(Number.parseInt(size, 10) / 5) * 5}${size.replace(/^\d+/, "")}`;

/**
 * The discoveries as sight can make them, over `truth` (the anchor before
 * this batch) and what the player knew `before` it:
 *
 * - a height or weight that is canon's to the unit becomes an estimate;
 * - bare breasts show their size, so canon's cup size joins what was seen of
 *   them, while a cup size read through the clothes goes with its piece;
 * - experience, fetishes and taboos in canon's own words are not seen.
 *
 * What a turn writes, someone said, conduct showed or the player knew stays
 * as it is, and a value with nothing left is no discovery.
 */
export function asSeen(
  discovered: CastDiscoveries,
  truth: CastAnchor,
  before: CastAnchor,
  shown: readonly string[],
): CastDiscoveries {
  const canon = new Set(
    [truth.height, truth.weight, truth.build, truth.breasts]
      .flatMap(measuresOf)
      .map(({ size }) => size),
  );
  const known = new Set(
    [before.height, before.weight, before.build, before.breasts]
      .flatMap(measuresOf)
      .map(({ size }) => size),
  );
  const copied = (measure: Measure) =>
    canon.has(measure.size) && !known.has(measure.size) && !written(measure, shown);
  const kept = { ...discovered };
  const settle = (field: CastAnchorField, read: (value: string) => string) => {
    const item = kept[field];
    if (item === undefined || item.basis !== "seen") return;
    const value = read(item.value);
    if (value === item.value) return;
    if (castKey(value) === "") delete kept[field];
    else kept[field] = { ...item, value };
  };
  for (const field of ["height", "weight", "build"] as const) {
    settle(field, (text) => {
      const dressed = pieces(
        text,
        (piece) => !measuresOf(piece).some((measure) => measure.cup && copied(measure)),
      );
      return measuresOf(dressed)
        .toReversed()
        .reduce(
          (value, measure) =>
            measure.cup || !copied(measure) || ESTIMATED.test(value.slice(0, measure.at))
              ? value
              : value.slice(0, measure.at) +
                estimate(measure.size) +
                value.slice(measure.at + measure.text.length),
          dressed,
        );
    });
  }
  const size = measuresOf(truth.breasts).find(({ cup }) => cup);
  settle("breasts", (text) =>
    size === undefined || measuresOf(text).some(({ cup }) => cup) ? text : `${size.text}, ${text}`,
  );
  for (const field of UNSEEN) {
    settle(field, (text) =>
      pieces(
        text,
        (piece) =>
          saysMore(piece, truth[field]) ||
          !saysMore(piece, before[field]) ||
          shown.some((turn) => !saysMore(piece, turn)),
      ),
    );
  }
  return kept;
}
