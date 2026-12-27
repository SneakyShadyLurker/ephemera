import { taggedCardKind } from "../creator/saved-art-source.ts";
import { readIntimate, splitClauses, stripNegatedSeatText } from "./intimate.ts";
import {
  DEFAULT_PROPORTIONS,
  FACE_TRAITS,
  type FaceTrait,
  FIGURE_GROUPS,
  FIGURE_RANGE,
  type FigureBeard,
  type FigureFact,
  type FigureGroup,
  type FigureHair,
  type FigureProportions,
  type FigurePubic,
  type FigureSpec,
  type FigureSubject,
  type Rgb,
} from "./spec.ts";
import {
  AGE_WORDS,
  allInOrder,
  allOf,
  BODY_PART,
  BUILD_WORDS,
  BUST_WORDS,
  type Build,
  CURL_WORDS,
  EYE_WORDS,
  FACE_WORDS,
  firstOf,
  GROUP_TONE,
  GROUP_UNDERTONE,
  GROUP_WORDS,
  HAIR_COLOURS,
  HAIR_LENGTHS,
  PART_WORDS,
  SEAT_GLUTE_WORDS,
  SEAT_WORDS,
  SIDES_ONLY,
  TIE_WORDS,
  TINT_WORDS,
  TONE_WORDS,
  UNDERTONE_WORDS,
  type Words,
} from "./words.ts";

/*
 * Reads a sheet's entry into the numbers a figure is built from. Stated
 * measures are kept to the unit, words become typical values, and what the
 * card leaves open is estimated from the rest, the same way every time.
 */

const clamp = (value: number, [low, high]: readonly [number, number]): number =>
  Math.min(high, Math.max(low, value));

/** Whether a card has people of its own to draw: a Scenario sets a world and leaves its people to play. */
export const cardHasFigures = (tags: readonly string[]): boolean =>
  taggedCardKind(tags) !== "scenario";

const ONES = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TEENS =
  "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SPELLED = new RegExp(
  `\\b(?:(${TENS.join("|")})(?:[- ](${ONES.join("|")}))?|(${TEENS.join("|")})|(${ONES.join("|")}))\\b`,
  "gi",
);
/** A text with its spelled numbers as digits. */
const digits = (text: string): string =>
  text.replace(SPELLED, (_, ten?: string, one?: string, teen?: string, small?: string) => {
    const at = (list: readonly string[], word: string | undefined) =>
      list.indexOf(word?.toLowerCase() ?? "");
    if (teen !== undefined) return String(10 + at(TEENS, teen));
    if (small !== undefined) return String(1 + at(ONES, small));
    return String(20 + 10 * at(TENS, ten) + (one === undefined ? 0 : 1 + at(ONES, one)));
  });

const DECADES = TENS.map((ten) => ten.replace(/y$/, "ies"));
/** "Late twenties" or "mid-30s" as a year of that decade. */
function decade(text: string): number | undefined {
  const match = new RegExp(
    `\\b(?:(early|mid|middle|late)[- ]?(?:to[- ]late[- ]?)?)?(?:(${DECADES.join("|")})|(\\d)0'?s)\\b`,
    "i",
  ).exec(text);
  if (match === null) return undefined;
  const [, part, word, digit] = match;
  const start =
    word === undefined ? Number(digit) * 10 : 20 + 10 * DECADES.indexOf(word.toLowerCase());
  const step = { early: 2, late: 8 }[part?.toLowerCase() ?? ""] ?? 5;
  return start + step;
}

const DEFAULT_AGE = 30;
/** Beyond this nobody human is that old, so the number says nothing of how someone looks. */
const LONG_LIVED = 120;
const LOOKS_LIKE =
  /\b(?:looks|appears|seems|looking|appearing|physically|biologically|visibly|outwardly)\b/;
const HEDGED =
  /\b(?:about|around|roughly|approximately|approx|circa|ca|estimated|over|under|at least|or so|or older|almost|nearly|ish|maybe|probably|turning|younger than|older than)\b|\?/;
const MONTHS =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const CALENDAR_YEAR =
  "(?:'\\d{2}|(?:1[89]\\d\\d|20\\d\\d)|\\d{2}(?!\\s*(?:years?|yrs?|yo|old)\\b))\\b";
const CALENDAR_DAY = "\\d{1,2}(?:st|nd|rd|th)?\\b";
const CALENDAR_DATE = new RegExp(
  `\\b\\d{1,4}[/-]\\d{1,2}[/-]\\d{1,4}\\b|\\b\\d{1,2}\\.\\d{1,2}\\.\\d{2,4}\\b|(?:\\bborn\\s+(?:on\\s+|in\\s+)?)?(?:\\b${CALENDAR_DAY}\\s+(?:of\\s+)?${MONTHS}\\.?(?!\\p{L})(?:[,\\s]+${CALENDAR_YEAR})?|\\b${MONTHS}\\.?\\s+${CALENDAR_DAY}(?:[,\\s]+${CALENDAR_YEAR})?)`,
  "gu",
);

interface ParsedAge {
  apparent: boolean;
  /** A number, rather than a decade or a time of life. */
  counted: boolean;
  /** The number itself, or the year a decade or a time of life stands for. */
  year: number;
  exact: boolean;
}

function readAgeClause(clause: string): ParsedAge | null {
  const apparent = LOOKS_LIKE.test(clause);
  const hedged = HEDGED.test(clause);
  const range = /\b(\d+)\s*(?:[-–]|to)\s*(\d+)\b/.exec(clause);
  if (range !== null) {
    const low = Number(range[1]);
    const high = Number(range[2]);
    if (low <= LONG_LIVED && high <= LONG_LIVED) {
      return {
        apparent,
        counted: true,
        year: Math.round((low + high) / 2),
        exact: false,
      };
    }
  }
  const byDecade = decade(clause);
  if (byDecade !== undefined) {
    return {
      apparent,
      counted: false,
      year: byDecade,
      exact: false,
    };
  }
  if (!/\b\d+\s*(?:years?|yrs?|yo)\b/.test(clause)) {
    const subYear = /\b(\d+)\s*(?:months?|weeks?|days?)\b/.exec(clause);
    if (subYear !== null) {
      const year = /month/.test(subYear[0]) ? Math.floor(Number(subYear[1]) / 12) : 0;
      return {
        apparent,
        counted: true,
        year,
        exact: false,
      };
    }
  }
  const number = /\b(\d+)\b(?!\s*of\b)/.exec(clause);
  if (number !== null) {
    const year = Number(number[1]);
    // Beyond human years, a number is a date or a non-human lifespan, not how the body looks.
    if (year <= LONG_LIVED) {
      return {
        apparent,
        counted: true,
        year,
        exact: !hedged,
      };
    }
  }
  const word = firstOf(clause, AGE_WORDS);
  return word === undefined
    ? null
    : {
        apparent,
        counted: false,
        year: word,
        exact: false,
      };
}

/**
 * The year a figure is drawn at. Reads a number, range, decade or time of life,
 * preferring how someone looks where both are given, clamping to what the body
 * model covers and falling back to a typical age when none is read.
 */
function readAge(raw: string): { age: number; stated: boolean } {
  const text = digits(raw.toLowerCase())
    .replace(/[~≈]/g, "about ")
    .replace(/(?<=^|\b|\d)y\/o\b/g, " yo")
    .replace(/(\d)(?=(?:years?|yrs?|yo|months?|weeks?|days?)\b)/g, "$1 ")
    .replace(/\b(s?he)['’]s\b/g, "$1 is")
    .replace(/\bthey['’]re\b/g, "they are")
    .replace(CALENDAR_DATE, " ")
    .replace(/(?<=\d)[, ](?=\d{3}\b)/g, "")
    .replace(/(?<=\d)\.\d+/g, "")
    .replace(/(?<=\d0)['’]s\b/g, "s")
    .replace(/\bbetween (\d+) and (\d+)\b/g, "$1-$2")
    .replace(/\b(\d+)\s*[-–]\s*(\d+)\b/g, (_match, low, high) =>
      Number(low) <= Number(high) ? `${low}-${high}` : `${low}, ${high}`,
    )
    .replace(/(?<=\p{L})-(?=[\p{L}\d])|(?<=\d)-(?=\p{L})/gu, " ")
    .replace(
      /\b(looks|appears|seems|looking|appearing|physically|biologically|visibly|outwardly)\s*:\s*/g,
      "$1 ",
    )
    // "24 years 3 months", "2 years older than {{user}}", "looks 5 years younger": not an age of its own.
    .replace(
      /(?<=\d+\s*(?:years?|yrs?|yo)(?:\s*old)?)(?:,?\s+and|\s*,?)\s+\d+\s*(?:months?|weeks?|days?)\b/g,
      "",
    )
    .replace(
      /(?:\b(?:looks|appears|seems)\s+)?(?:(?:about|around|roughly)\s+)?\b\d+(?:\s*(?:[-–]|to)\s*\d+)?\s*(?:years?|yrs?)\s*(?:older|younger)\b(?:\s+than\s+(?:\{\{user\}\}|(?:you|him|her|them|she is|he is|they are|(?:her|his|their)\s+(?:age|years))\b))?/g,
      "",
    )
    .replace(
      /\b(?:older|younger)\s+than\s+(?:\{\{user\}\}|(?:you|him|her|them|she is|he is|they are|(?:her|his|their)\s+(?:age|years))\b)/g,
      "",
    )
    .replace(
      /\b(?:looks|appears|seems)(?: (?:much|far|a little|a bit|slightly))? (?:younger|older)\b(?!\s+than\b)/g,
      "",
    )
    .replace(/\s+/g, " ");
  const parts = text
    .split(
      /[,;.():/–—]|\s-\s|\b(?:but|and|though|although|while)\b|(?<=\S)\s+(?=(?:looks|appears|seems|physically|biologically|visibly|outwardly)\s+(?!(?:but|and|though|although|while)\b)["'“‘(]?[\p{L}\d])/u,
    )
    .map((clause) => clause.trim())
    .filter((clause) => clause !== "")
    .map((clause) => ({ clause, parsed: readAgeClause(clause) }));
  const ages = parts.flatMap(({ parsed }) => (parsed === null ? [] : [parsed]));
  // Someone is drawn as they look, else as old as they are; a number says it better than a word.
  const looked = ages.filter(({ apparent }) => apparent);
  const [first] = (looked.length > 0 ? looked : ages).toSorted(
    (a, b) => Number(b.exact) - Number(a.exact) || Number(b.counted) - Number(a.counted),
  );
  if (first === undefined) return { age: DEFAULT_AGE, stated: false };
  const asideHedged = parts.some(({ clause, parsed }) => parsed === null && HEDGED.test(clause));
  const age = clamp(first.year, FIGURE_RANGE.age);
  return {
    age,
    stated: first.exact && !asideHedged && age === first.year,
  };
}

const real = (text: string | undefined): number => Number((text ?? "0").replace(",", "."));

/** Whole centimetres, from metres, centimetres or feet and inches; "1.68" alone is metres. */
export function readHeight(text: string): number | undefined {
  const metres = /(?<![\d.,])([12][.,]\d{1,2}) ?m(?:et|\b)|(?<![\d.,])([12]) ?m ?(\d{2})\b/i.exec(
    text,
  );
  if (metres !== null) {
    const [, decimal, whole, rest] = metres;
    return Math.round(100 * (whole === undefined ? real(decimal) : real(whole) + real(rest) / 100));
  }
  const cm = /(?<![\d.,])(\d{2,3}(?:[.,]\d+)?)[- ]?(?:cm\b|centimet)/i.exec(text);
  if (cm !== null) return Math.round(real(cm[1]));
  const feet =
    /(?<!\d)([3-8]) ?(?:'|’|′|ft\.?|feet|foot)(?:[- ]?(\d{1,2}(?:[.,]\d+)?) ?(?:"|”|″|''|in\b|inch|$|\b))?/i.exec(
      text,
    );
  if (feet !== null) return Math.round(real(feet[1]) * 30.48 + real(feet[2]) * 2.54);
  const bare = /^\W*(?:about |around )?([12][.,]\d{2})\W*$/i.exec(text);
  return bare === null ? undefined : Math.round(100 * real(bare[1]));
}

/** Kilograms, from kilograms, pounds or stone and pounds. */
export function readWeight(text: string): number | undefined {
  const stone =
    /(?<![\d.,])(\d{1,2}(?:[.,]\d+)?)[- ]?(?:st\b|stones?\b)(?:[ ,]*(?:and )?(\d{1,2})(?: ?(?:lbs?|pounds?))?\b)?/i.exec(
      text,
    );
  if (stone !== null) return real(stone[1]) * 6.3503 + real(stone[2]) * 0.45359;
  const match = /(?<![\d.,])(\d{2,3}(?:[.,]\d+)?)[- ]?(kg|kilo|lbs?\b|pounds?)/i.exec(text);
  if (match === null) return undefined;
  return real(match[1]) * ((match[2] ?? "").toLowerCase().startsWith("k") ? 1 : 0.45359);
}

const CUPS = ["AA", "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"];
/** US/UK double-letter cup offsets in EU steps (AA=0 .. K=11). */
const CUP_INDEX: Readonly<Record<string, number>> = {
  AA: 0,
  A: 1,
  B: 2,
  C: 3,
  D: 4,
  DD: 5,
  E: 5,
  DDD: 6,
  EE: 6,
  F: 6,
  FF: 7,
  G: 7,
  GG: 8,
  H: 8,
  HH: 9,
  I: 9,
  J: 10,
  JJ: 11,
  K: 12,
};
/** Complete ordered UK cup progression: DD < E/DDD/EE < F < FF < G < GG < H < HH/I < J < JJ < K. */
const UK_CUP_INDEX: Readonly<Record<string, number>> = {
  AA: 0,
  A: 1,
  B: 2,
  C: 3,
  D: 4,
  DD: 5,
  E: 6,
  DDD: 6,
  EE: 6,
  F: 7,
  FF: 8,
  G: 9,
  GG: 10,
  H: 11,
  HH: 12,
  I: 12,
  J: 13,
  JJ: 14,
  K: 15,
};
/** Upper volume of each cup on a 75 band; a wider band holds more under the same letter. */
const CUP_ML = [
  100, 150, 215, 300, 400, 520, 660, 820, 1000, 1200, 1430, 1690, 1980, 2280, 2600, 2940, 3300,
];

/** Clamps weight to an integer kilogram whose BMI stays strictly within `FIGURE_RANGE.bmi`. */
export function boundWeightForHeight(
  rawWeight: number,
  heightCm: number,
): { weight: number; bmi: number; clamped: boolean } {
  const squared = (heightCm / 100) ** 2;
  const minW = Math.ceil(FIGURE_RANGE.bmi[0] * squared);
  const maxW = Math.floor(FIGURE_RANGE.bmi[1] * squared);
  const weight = clamp(Math.round(rawWeight), [minW, maxW]);
  return {
    weight,
    bmi: weight / squared,
    clamped: Math.abs(weight - rawWeight) >= 1,
  };
}

/** Estimates breast volume (ml per side) from a stated bust circumference and EU underband. */
export function breastFromBustGirth(bustGirthCm: number, bandCm: number): number {
  const cupIdx = clamp(Math.round((bustGirthCm - bandCm - 11) / 2), [0, CUP_ML.length - 2]);
  const step = clamp(cupIdx + 1 + Math.round((bandCm - 75) / 5), [1, CUP_ML.length - 1]);
  const low = CUP_ML[step - 1] ?? 100;
  const high = CUP_ML[step] ?? 1600;
  return clamp(Math.round((low + high) / 2), FIGURE_RANGE.breast);
}

/** Whether the card's breast text states an explicit cup size or bust size word. */
export function hasStatedBustSize(breastsText: string, usualBand: number): boolean {
  if (readBust(breastsText, usualBand) !== undefined) return true;
  const bustText = withoutNippleClauses(breastsText).replace(LOCAL_BREAST_POLE_PHRASE, " ");
  return firstOf(bustText, BUST_WORDS) !== undefined;
}

/** A stated cup size as the card writes it, with its millilitres on each side; without a band, on the usual one. */
export function readBust(
  text: string,
  usualBand: number,
): { ml: number; words: string } | undefined {
  const match =
    /\b(?:(EU|UK|US)\s+)?(?:(\d{2,3}) ?(AA|DDD|DD|EE|FF|GG|HH|JJ|[A-K])(?:[- ]?cups?)?|(AA|DDD|DD|EE|FF|GG|HH|JJ|[A-K])[- ]?cups?)\b/.exec(
      text,
    );
  if (match === null) return undefined;
  const [words, region, stated, withBand, alone] = match;
  const letter = (withBand ?? alone ?? "").toUpperCase();
  // A band below 60 is counted in inches (US/UK sizing).
  const inchBand = stated !== undefined && Number(stated) < 60;
  const band =
    stated === undefined ? usualBand : inchBand ? Number(stated) * 2.54 - 10 : Number(stated);
  // Keep one monotonic progression per regional system; never switch tables mid-sequence by letter.
  const uk = region === "UK" || (region === undefined && inchBand);
  const idx = (uk ? UK_CUP_INDEX : CUP_INDEX)[letter] ?? CUPS.indexOf(letter);
  if (idx < 0) return undefined;
  const step = idx + 1 + Math.round((band - 75) / 5);
  const at = Math.min(CUP_ML.length - 1, Math.max(1, step));
  return { ml: ((CUP_ML[at - 1] ?? 0) + (CUP_ML[at] ?? 0)) / 2, words };
}

/**
 * Bust, waist and hips of "90-60-90" as centimetres, in the unit beside them;
 * without one, a waist below 50 is counted in inches. `exact` unless the model
 * has to stop short of waist/hips.
 */
function readGirths(text: string): {
  girths: FigureSpec["girths"];
  bustGirth: number | null;
} {
  const match =
    /\b(\d{2,3})[A-K]{0,3} ?[-–/] ?(\d{2,3}) ?[-–/] ?(\d{2,3})(?: ?(?:in )?(cm\b|centimet)| ?(in\b|inch|"|”|″)|(?!\d))/i.exec(
      text,
    );
  if (match === null) return { girths: null, bustGirth: null };
  const metric = match[4] !== undefined || (match[5] === undefined && Number(match[2]) >= 50);
  const scale = metric ? 1 : 2.54;
  const [bust, waist, hips] = [match[1], match[2], match[3]].map((v) => real(v) * scale) as [
    number,
    number,
    number,
  ];
  const held = { waist: clamp(waist, FIGURE_RANGE.waist), hips: clamp(hips, FIGURE_RANGE.hips) };
  return {
    girths: { ...held, exact: held.waist === waist && held.hips === hips },
    bustGirth: clamp(bust, FIGURE_RANGE.bustGirth),
  };
}

/** Negated build/appearance descriptor phrase ("not overly muscular", "never fat", "neither plump nor thin"). */
const NEGATED_BUILD_DESC =
  /\b(?:not|never|no longer|neither|nor)\s+(?:an?\s+)?(?:(?:very|too|overly|particularly|especially|really|quite)\s+)?(?:[\p{L}-]+(?:\s+(?:or|nor)\s+(?:(?:very|too|overly|particularly|really)\s+)?[\p{L}-]+)*)/giu;

/** Strips negated build words when they directly negate a build adjective rather than introducing a contrast. */
function stripNegatedBuild(text: string): string {
  return text.replace(NEGATED_BUILD_DESC, (full) => {
    const body = full.replace(/^\b(?:not|never|no longer|neither|nor)\s+/i, "");
    return BUILD_WORDS.some(([re]) => re.test(body)) || PART_WORDS.some(([re]) => re.test(body))
      ? " "
      : full;
  });
}

/**
 * What a build's words say together: the first to speak of a value in the text
 * sets it. What is said of one part ("a tiny waist", "thick muscular thighs",
 * "broad shoulders") is taken out first so it never skews global BMI, while
 * keeping its regional girth and proportion cues.
 */
function readBuild(text: string): Build {
  const parts: Build[] = [];
  const cleaned = stripNegatedBuild(text);
  const whole = cleaned.replace(
    BODY_PART,
    (phrase, _with, listed?: string, plain?: string, offset = 0, source = "") => {
      const part = listed ?? plain ?? phrase;
      const before = source.slice(Math.max(0, offset - 28), offset);
      if (
        /\b(?:not|never|no|without|neither|nor)\s+(?:an?\s+)?$/i.test(before) ||
        /\b(?:not|never|no|without|neither|nor)\b/i.test(part)
      ) {
        return " ";
      }
      const said = firstOf(part, PART_WORDS);
      if (said !== undefined) parts.push(said);
      const activity = firstOf(part, BUILD_WORDS)?.activity;
      if (activity !== undefined && activity > 2) parts.push({ activity });
      return " ";
    },
  );
  const wholeMatches = allInOrder(whole, BUILD_WORDS);
  const shape = parts.filter((part) => part.waist !== undefined || part.hips !== undefined);
  const partProps = parts.filter((part) => part.proportions !== undefined);
  const trained = parts.filter((part) => !shape.includes(part) && !partProps.includes(part));
  const merged = Object.assign(
    {},
    ...[...shape, ...wholeMatches, ...trained].toReversed(),
  ) as Build;
  // Explicit training/muscle cues ("slim, muscular", "petite, athletic") win activity over size words.
  const maxTrained = wholeMatches.reduce(
    (best, item) =>
      item.activity !== undefined && item.activity >= 3 && item.activity > best
        ? item.activity
        : best,
    -1,
  );
  if (maxTrained >= 3) merged.activity = maxTrained;
  const proportions: Partial<Omit<FigureProportions, "bustGirth">> = {};
  for (const source of [...partProps, ...wholeMatches]) {
    if (source.proportions === undefined) continue;
    for (const [k, v] of Object.entries(source.proportions) as [
      keyof Omit<FigureProportions, "bustGirth">,
      number | undefined,
    ][]) {
      if (v !== undefined) proportions[k] ??= v;
    }
  }
  return Object.keys(proportions).length === 0 ? merged : { ...merged, proportions };
}

/** Shares of the face model's groups: every group a word names, evenly; the typical European mix without one. */
function readGroups(anchor: FigureSubject["anchor"]): {
  shares: Record<FigureGroup, number>;
  stated: boolean;
} {
  const named = allOf(anchor.ethnicity, GROUP_WORDS);
  const shares = Object.fromEntries(FIGURE_GROUPS.map((group) => [group, 0])) as Record<
    FigureGroup,
    number
  >;
  // "African American" and "Korean American" name where someone lives, not a second parent.
  const parents =
    /[a-z] ?-? ?american\b/i.test(anchor.ethnicity) && named.length > 1
      ? allOf(anchor.ethnicity.replace(/(?<!native )\bamericans?\b/gi, ""), GROUP_WORDS)
      : named;
  for (const parent of parents) {
    for (const group of FIGURE_GROUPS) shares[group] += (parent[group] ?? 0) / parents.length;
  }
  if (parents.length === 0) shares.white = 1;
  return { shares, stated: parents.length > 0 };
}

/** A small stable number from a name, so one person's open features never change between visits. */
export function figureSeed(name: string): number {
  let hash = 2166136261;
  for (const char of name.normalize("NFKC").toLowerCase()) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619);
  }
  return hash >>> 0;
}

/** The clauses of a description, so an adjective reaches only the noun beside it. */
const clauses = (text: string): string[] => text.split(/[,;.]|\band\b|\bwith\b|\bbut\b/i);

/** How far an intensifier carries the word after it. */
const degree = (clause: string): number =>
  /\b(?:slightly|somewhat|a little|fairly)\b/i.test(clause)
    ? 0.5
    : /\b(?:very|extremely|remarkably|strikingly)\b/i.test(clause)
      ? 1.35
      : 1;

const NEGATED_FACE_ADJ =
  /\b(?:not|never|no|without|neither)\s+(?:an?\s+)?(?:(?:very|too|overly|particularly|really)\s+)?(?:[\p{L}-]+(?:\s+(?:or|nor)\s+(?:(?:very|too|overly)\s+)?[\p{L}-]+)*)/giu;

function readFace(anchor: FigureSubject["anchor"]): Partial<Record<FaceTrait, number>> {
  const traits: Partial<Record<FaceTrait, number>> = {};
  const read = (text: string, about?: RegExp) => {
    for (const rawClause of clauses(text)) {
      for (const { noun, traits: measured } of FACE_WORDS) {
        if (!noun.test(about === undefined ? rawClause : `${rawClause} ${about.source}`)) continue;
        // Strip negated trait adjectives ("not a wide nose", "no high cheekbones") before matching.
        const clause = rawClause.replace(NEGATED_FACE_ADJ, (full) =>
          measured.some(({ words }) => firstOf(full, words) !== undefined) ? " " : full,
        );
        for (const { trait, words } of measured) {
          const step = firstOf(clause, words);
          if (step !== undefined) traits[trait] ??= clamp(step * degree(clause), [-2.5, 2.5]);
        }
      }
    }
  };
  read(anchor.face);
  // The eyes' field often holds adjectives alone, as in "green, almond-shaped".
  read(anchor.eyes, /eyes/);
  return traits;
}

const NATURAL_HAIR: Record<FigureGroup, Rgb> = {
  middleEastern: [0.014, 0.009, 0.0065],
  asian: [0.0085, 0.0068, 0.006],
  white: [0.062, 0.031, 0.0155],
  black: [0.0085, 0.0068, 0.006],
};

function readHair(
  anchor: FigureSubject["anchor"],
  male: number,
  age: number,
  groups: Record<FigureGroup, number>,
): FigureHair {
  const text = anchor.hair;
  const main = FIGURE_GROUPS.reduce((most, group) => (groups[group] > groups[most] ? group : most));
  const natural = NATURAL_HAIR[main];
  const grey = Math.min(1, Math.max(0, (age - 45) / 35)) * 0.85;
  const inherited: Rgb = [0, 1, 2].map(
    (i) => (natural[i] ?? 0) * (1 - grey) + 0.34 * grey,
  ) as unknown as Rgb;
  // What follows "tips", "ends" or "highlights" colours the lengths, not the roots.
  const ends =
    /([\p{L} -]+?)[- ](?:tips|ends|highlights|streaks)\b|\b(?:tips|ends|highlights|streaks) (?:of|in|dyed) ([\p{L} -]+)|\bfad(?:es|ing) (?:in)?to ([\p{L} -]+)/iu.exec(
      text,
    );
  const endWords =
    ends === null ? "" : ((ends[1] ?? ends[2] ?? ends[3] ?? "").split(/\bwith\b|,/).at(-1) ?? "");
  const root =
    firstOf(endWords === "" ? text : text.replace(endWords, ""), HAIR_COLOURS) ?? inherited;
  const curl =
    firstOf(text, CURL_WORDS) ??
    { middleEastern: 0.22, asian: 0.03, white: 0.12, black: 0.9 }[main];
  const tie = firstOf(text, TIE_WORDS) ?? "loose";
  // Shaved sides, an undercut or a fade say nothing of the hair above them.
  const crown = text.replace(new RegExp(SIDES_ONLY, "gi"), " ");
  const stated = firstOf(crown, HAIR_LENGTHS);
  const cut = SIDES_ONLY.test(text);
  // An undercut or a fade on loose hair is a short cut; tied hair is long enough to tie.
  const usual = tie !== "loose" ? 0.5 : cut ? 0.055 : male > 0.5 ? 0.07 : 0.42;
  const rawLength = stated ?? usual;
  const length = tie !== "loose" && rawLength > 0 && rawLength < 0.22 ? 0.22 : rawLength;
  const faded = cut || /\b(?:mohawk|crew[- ]?cut)\b/i.test(text);
  const noFringe = /\b(?:no|without|lacks?|free of)\s+(?:a\s+)?(?:bangs|fringe)\b/i.test(text);
  return {
    length,
    sides: faded
      ? Math.min(length, 0.012)
      : length < 0.14
        ? length * (male > 0.5 ? 0.42 : 0.75)
        : length,
    curl,
    volume: /\b(?:thick|full|voluminous|big|lush|wild|bushy|mane|dense)\b/i.test(text)
      ? 0.85
      : /\b(?:thin(?:ning)?|fine|flat|limp|sparse|sleek)\b/i.test(text)
        ? 0.25
        : 0.5,
    mess: /\b(?:messy|tousled|wild|unruly|unkempt|dishevel(?:l)?ed|shaggy|bed-?head|untamed)\b/i.test(
      text,
    )
      ? 1
      : /\b(?:sleek|neat|combed|slick(?:ed)?|polished|tidy)\b/i.test(text)
        ? 0.1
        : 0.4,
    tie: length <= 0 ? "loose" : tie,
    parting: /\b(?:slick(?:ed)?|swept|combed|brushed) back\b/i.test(text)
      ? "back"
      : /\bside[- ](?:part|swept)/i.test(text) || male > 0.5
        ? "side"
        : "middle",
    fringe: !noFringe && /\b(?:bangs|fringe)\b/i.test(text),
    locks: /\b(?:dreadlocks|dreads|locs|dreadlocked)\b/i.test(text),
    root,
    tip: firstOf(endWords, HAIR_COLOURS) ?? root,
  };
}

const BEARDS: Words<FigureBeard> = [
  [/\b(?:clean-?shaven|beardless|smooth-?shaven|no beard)\b/i, "none"],
  [/\b(?:stubble|stubbly|unshaven|five o'?clock shadow|scruff(?:y)?)\b/i, "stubble"],
  [/\b(?:goatee|van dyke)\b/i, "goatee"],
  [/\b(?:short|trimmed|neat|close-?cropped|light) beard\b/i, "short"],
  [/\b(?:beard(?:ed)?)\b/i, "full"],
  [/\b(?:moustache|mustache)\b/i, "moustache"],
];

const HAIR_CLAUSE = /\b(?:pubic|hair|pubes|bush|patch|triangle|mound|mons|strip|grooming)\b/i;
const NON_HAIR_ANATOMY =
  /\b(?:skin|shaft|cock|penis|balls|scrotum|testes|lips|labia|vulva|clit|pussy|glans|head|tip|length|girth|size|inch(?:es)?|cm|placeholder)\b/i;

const PUBIC_LABEL: Record<FigurePubic, string> = {
  natural: "Natural",
  trimmed: "Trimmed",
  none: "No pubic hair",
};

const NEGATED_TERM =
  "(?:(?:clean[- ]?|neatly\\s+)?(?:shaved|shaven|waxed|bare|hairless|depilated|bald|trimmed|cropped|manicured))";
const NEGATED_GROOMING = new RegExp(
  `\\b(?:not|never|no longer|neither)\\s+${NEGATED_TERM}(?:(?:\\s*,\\s*${NEGATED_TERM})*\\s*,?\\s+(?:or|nor)\\s+${NEGATED_TERM})*\\b`,
  "gi",
);

/**
 * Reads pubic grooming from the `genitals` field while stripping negated
 * grooming terms (including coordinated "or"/"nor" lists) before matching
 * positive keywords and scoping ambiguous adjectives ("smooth", "short", "thick")
 * to hair clauses.
 */
function readPubic(raw: string): { pubic: FigurePubic; stated: boolean } {
  const text = raw.trim();
  if (text === "") return { pubic: "natural", stated: false };

  const hadNegation = NEGATED_GROOMING.test(text);
  NEGATED_GROOMING.lastIndex = 0;

  // Strip negated grooming tokens and coordinated "or"/"nor" lists before classification so
  // "not shaved or trimmed", "not trimmed or shaved", and "not clean shaven" never hit positive
  // removal/trimming branches, while a separate positive clause ("not shaved, neatly trimmed") wins.
  const cleaned = text.replace(NEGATED_GROOMING, " ");
  const list = clauses(cleaned)
    .map((c) => c.trim())
    .filter((c) => c !== "");

  const inspect = (subset: readonly string[], allowAmbiguous: boolean): FigurePubic | undefined => {
    for (const clause of subset) {
      if (
        /\b(?:no|without|lacks?|zero|devoid of|free of)\s+(?:pubic\s+)?(?:hair|pubes|bush)\b/i.test(
          clause,
        ) ||
        /\b(?:clean[- ]?shaven|shaved|shaven|hairless|waxed|brazilian|depilated)\b/i.test(clause)
      ) {
        return "none";
      }
      if (/\b(?:trimmed|landing strip|cropped|well-?groomed|manicured)\b/i.test(clause)) {
        return "trimmed";
      }
      if (/\b(?:bushy|hairy|unshaven|untrimmed)\b/i.test(clause)) return "natural";
      if (allowAmbiguous) {
        if (/\b(?:bare|smooth|bald)\b/i.test(clause)) return "none";
        if (/\b(?:neat(?:ly)?|short|groomed)\b/i.test(clause)) return "trimmed";
        if (/\b(?:natural|full|thick|dense|wild)\b/i.test(clause)) return "natural";
      }
    }
    return undefined;
  };

  // 1. Positive hair-scoped clauses first (highest specificity).
  const fromHairClause = inspect(
    list.filter((c) => HAIR_CLAUSE.test(c)),
    true,
  );
  if (fromHairClause !== undefined) return { pubic: fromHairClause, stated: true };

  // 2. Unambiguous positive grooming words anywhere else in the field.
  const unambiguous = inspect(list, false);
  if (unambiguous !== undefined) return { pubic: unambiguous, stated: true };

  // 3. Standalone grooming-only description with no unrelated anatomy nouns.
  if (!NON_HAIR_ANATOMY.test(cleaned)) {
    const standalone = inspect(list, true);
    if (standalone !== undefined) return { pubic: standalone, stated: true };
  }

  // 4. Fallback when only a negation ("not shaved", "not waxed", "not shaved or trimmed") was stated.
  if (hadNegation) return { pubic: "natural", stated: true };

  return { pubic: "natural", stated: false };
}

const LOCAL_NIPPLE_NOUN = /\b(?:nipples?|nips?|areolas?|areolae)\b/i;
const BODY_OR_BUST_NOUN = /\b(?:skin(?:ned)?|complexion|breasts?|bust|chest|boobs?|tits?)\b/i;
const LOCAL_NIPPLE_PHRASE =
  /\b(?:(?:bearing|having|showing|featuring|(?:topped|capped|tipped)\s+with)\s+(?:(?!\b(?:skin(?:ned)?|complexion|breasts?|bust|chest|boobs?|tits?)\b)[a-z0-9-]+\s+)*|(?:(?!\b(?:skin(?:ned)?|complexion|breasts?|bust|chest|boobs?|tits?)\b)[a-z0-9-]+\s+){0,8})(?:nipples?|nips?|areolas?|areolae)\b/gi;
const LOCAL_BREAST_POLE_PHRASE =
  /\b(?:(?:full|heavy|flat|slight)[-\s]+(?:upper|lower|top|bottom)(?:[-\s]+(?:pole|half))?|(?:top|bottom)[-\s]+heavy|heavy[-\s]+hanging)\b/gi;

/** Removes local nipple/areola phrases (including coordinated adjectives & parentheticals) while preserving body skin and bust words. */
function withoutNippleClauses(text: string): string {
  const kept: string[] = [];
  for (const part of splitClauses(text, false)) {
    if (!LOCAL_NIPPLE_NOUN.test(part)) {
      kept.push(part);
    } else if (BODY_OR_BUST_NOUN.test(part)) {
      const cleaned = part.replace(LOCAL_NIPPLE_PHRASE, " ").trim();
      if (cleaned !== "") kept.push(cleaned);
    }
  }
  return kept.join(", ");
}

const NEGATED_FRECKLES =
  /\b(?:no|without|lacks?|free of|never|not|un)\s*[- ]?(?:freckle(?:s|d)?)\b|\bfreckle[- ]?free\b/gi;

/** The skin's tone, its undertone, its freckles and, for one who is not human, its colour. */
function readSkin(anchor: FigureSubject["anchor"], groups: Record<FigureGroup, number>) {
  const text = withoutNippleClauses(anchor.skin);
  const inherited = FIGURE_GROUPS.reduce(
    (sum, group) => sum + groups[group] * GROUP_TONE[group],
    0,
  );
  const inheritedUndertone = FIGURE_GROUPS.reduce(
    (sum, group) => sum + groups[group] * GROUP_UNDERTONE[group],
    0,
  );
  const coloured = /^\W*(?:[\p{L}-]+ ){0,2}[\p{L}-]+\W*$/u.test(text)
    ? text
    : (/((?:[\p{L}-]+ ){1,2})(?:skin(?:ned)?|scales|fur|complexion)\b/iu.exec(text)?.[1] ?? "");
  const tone = firstOf(text, TONE_WORDS);
  const undertone = firstOf(text, UNDERTONE_WORDS);
  const tint = tone === undefined ? firstOf(coloured, TINT_WORDS) : undefined;
  const freckleSource = `${text} ${anchor.face}`.replace(NEGATED_FRECKLES, " ");
  const freckled = /\bfreckle(?:s|d)?\b/i.test(freckleSource);
  return {
    stated: tone !== undefined || tint !== undefined,
    skin: {
      tone: tint === undefined ? (tone ?? inherited) : 0.2,
      undertone: clamp(undertone ?? inheritedUndertone, [-1, 1]),
      freckles: freckled
        ? /\b(?:light|few|faint|dusting|sprinkl)/i.test(freckleSource)
          ? 0.55
          : 1
        : 0,
      tint: tint ?? null,
    },
  };
}

const FLAT_NON_FEMALE_CHEST =
  /\b(?:flat[- ]?chest(?:ed)?|no breasts?|breastless|masculine chest|male chest|pectorals?|pecs)\b/i;

/** Whose body statistics someone has: `other` also marks a gender the card never states. */
function readMale({ gender, breasts }: FigureSubject["anchor"]): number {
  if (gender === "male") return 1;
  if (gender === "female") return 0;
  const b = breasts.trim();
  if (b === "" || (FLAT_NON_FEMALE_CHEST.test(b) && readBust(b, 75) === undefined)) return 0.5;
  return 0;
}

/** What a figure of this person is built from; pass an explicit `seed` to keep identity across renames. */
export function readFigure({ anchor }: FigureSubject, explicitSeed?: number): FigureSpec {
  const { age, stated: ageStated } = readAge(anchor.age);
  const male = readMale(anchor);
  const { shares: groups, stated: groupStated } = readGroups(anchor);
  const facts: FigureFact[] = [];
  const fact = (key: FigureFact["key"], value: string, stated: boolean) =>
    facts.push({ key, value, from: stated ? "card" : "estimate" });
  fact("age", String(age), ageStated);

  const build = readBuild(anchor.build);
  const usualHeight = 163 + 13.5 * male - 5 * groups.asian;
  const statedHeight = readHeight(anchor.height);
  const heightWords = readBuild(anchor.height).height;
  const height = clamp(
    statedHeight ?? Math.round(usualHeight + (heightWords ?? build.height ?? 0)),
    FIGURE_RANGE.height,
  );
  fact("height", `${height} cm`, statedHeight === height);

  const squared = (height / 100) ** 2;
  const statedWeight = readWeight(anchor.weight);
  const rawWeight = statedWeight ?? (build.bmi ?? 21.6 + 1.6 * male + 0.045 * (age - 25)) * squared;
  const { weight, bmi, clamped: weightClamped } = boundWeightForHeight(rawWeight, height);
  fact("weight", `${weight} kg`, statedWeight !== undefined && !weightClamped);

  const { girths, bustGirth } = readGirths(`${anchor.build} ${anchor.breasts}`);
  const waist = clamp(build.waist ?? 0, [-14, 24]);
  const cleanAss = stripNegatedSeatText(anchor.ass);
  const hips = clamp((build.hips ?? 0) + 0.6 * (firstOf(cleanAss, SEAT_WORDS) ?? 0), [-12, 18]);
  const glutes = clamp(
    firstOf(cleanAss, SEAT_GLUTE_WORDS) ?? build.proportions?.glutes ?? 0,
    [-2, 2],
  );
  const proportions: FigureProportions = {
    ...DEFAULT_PROPORTIONS,
    ...build.proportions,
    glutes,
    bustGirth,
  };
  const buildWords = anchor.build.trim();
  fact("build", buildWords === "" ? "Typical for the weight" : buildWords, buildWords !== "");

  let breast = 0;
  if (male < 0.5) {
    const band = clamp(Math.round((56 + 0.95 * bmi) / 5) * 5, [60, 110]);
    const cup = readBust(anchor.breasts, band);
    const bustText = withoutNippleClauses(anchor.breasts).replace(LOCAL_BREAST_POLE_PHRASE, " ");
    const words = firstOf(bustText, BUST_WORDS);
    const fromGirth =
      cup === undefined && words === undefined && bustGirth !== null
        ? breastFromBustGirth(bustGirth, band)
        : undefined;
    breast = clamp(cup?.ml ?? words ?? fromGirth ?? 290 + 26 * (bmi - 21), FIGURE_RANGE.breast);
    fact("bust", cup?.words ?? cupOf(breast, band), cup !== undefined);
  }

  const { skin, stated: skinStated } = readSkin(anchor, groups);
  fact(
    "skin",
    skinStated ? anchor.skin : groupStated ? `Typical for ${anchor.ethnicity}` : "Fair",
    skinStated,
  );
  const face = readFace(anchor);
  fact(
    "face",
    anchor.face === "" ? "Typical features" : anchor.face,
    FACE_TRAITS.some((trait) => face[trait] !== undefined),
  );
  const eyes = firstOf(anchor.eyes, EYE_WORDS);
  const dark = groups.asian + groups.black + groups.middleEastern > 0.5;
  fact(
    "eyes",
    eyes === undefined ? (dark ? "Dark brown" : "Brown") : anchor.eyes,
    eyes !== undefined,
  );
  fact("hair", anchor.hair === "" ? "Typical for the person" : anchor.hair, anchor.hair !== "");
  const { pubic, stated: pubicStated } = readPubic(anchor.genitals);
  fact("grooming", PUBIC_LABEL[pubic], pubicStated);

  const seed = explicitSeed !== undefined ? explicitSeed >>> 0 : figureSeed(anchor.name);
  const activity = build.activity ?? 1.4;
  const intimate = readIntimate({
    breastsText: anchor.breasts,
    assText: anchor.ass,
    buildText: anchor.build,
    genitalsText: anchor.genitals,
    skinText: anchor.skin,
    male,
    breastMl: breast,
    glutesSd: glutes,
    tone: skin.tone,
    groups,
    height,
    bmi,
    age,
    activity,
    seed,
  });

  return {
    male,
    age,
    height,
    weight,
    activity,
    waist,
    hips,
    girths,
    breast,
    proportions,
    groups,
    face,
    skin,
    eyes: eyes ??
      firstOf(dark ? "dark brown" : "brown", EYE_WORDS) ?? {
        inner: [0.16, 0.075, 0.03],
        outer: [0.075, 0.036, 0.016],
      },
    hair: readHair(anchor, male, age, groups),
    beard: male < 0.5 ? "none" : (firstOf(`${anchor.face}, ${anchor.hair}`, BEARDS) ?? "none"),
    pubic,
    intimate,
    seed,
    facts,
  };
}

/**
 * Average natural waist and hip girths in centimetres calibrated against the
 * 6,066-subject ANSUR II anthropometric survey (height allometry at fixed BMI
 * prevents short people from getting over-wide hips and tall people narrow waists).
 */
export const typicalGirths = (
  bmi: number,
  male: number,
  heightCm?: number,
): { waist: number; hips: number } => {
  const refH = 163 + 12 * male;
  const dH = (heightCm ?? refH) - refH;
  return {
    waist: (2.36 + 0.01 * male) * bmi + (22.4 + 4.4 * male) + (0.285 + 0.055 * male) * dH,
    hips: (1.83 - 0.13 * male) * bmi + (55.5 - 0.7 * male) + (0.39 - 0.01 * male) * dH,
  };
};

/** The EU cup a volume comes to on a band. */
export function cupOf(ml: number, band: number): string {
  const step = CUP_ML.findIndex((most) => ml <= most * 1.001);
  const at = (step < 0 ? CUP_ML.length - 1 : step) - 1 - Math.round((band - 75) / 5);
  return `EU ${band}${CUPS[Math.min(CUPS.length - 1, Math.max(0, at))]}`;
}
