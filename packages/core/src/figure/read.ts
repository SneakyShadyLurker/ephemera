import type { CastSheetEntry } from "../cast/register.ts";
import { taggedCardKind } from "../creator/saved-art-source.ts";
import { hairShape } from "./hair.ts";
import { readIntimate, splitClauses, stripNegatedSeatText } from "./intimate.ts";
import type { FigureExtractSubject } from "./profile.ts";
import {
  DEFAULT_PROPORTIONS,
  FACE_TRAITS,
  type FaceTrait,
  FIGURE_APPEARANCE_FIELDS,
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
  type Build,
  bustInWords,
  EYE_WORDS,
  FACE_WORDS,
  firstOf,
  GROUP_TONE,
  GROUP_UNDERTONE,
  GROUP_WORDS,
  HAIR_COLOURS,
  PART_WORDS,
  SEAT_GLUTE_WORDS,
  SEAT_WORDS,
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
/** A vague estimate needs more margin than a stated year. */
const MIN_APPROXIMATE_AGE = 25;

function statedAdultAge(raw: string): number | undefined {
  const stated = /^(?:aged?\s*:?\s*)?(\d{2,3})(?:[ -]?(?:years?|yrs?)(?:[ -]old)?|\s*y\/?o)?\.?$/i;
  const years = Number(stated.exec(digits(raw.trim()))?.[1]);
  return years >= FIGURE_RANGE.age[0] && years <= LONG_LIVED ? years : undefined;
}

// The saved cast can give a decade ("late twenties") for age by sight.
// It can also repeat the stated year when the player knows the person.
// Accept the complete value only. A number buried in a phrase, a default
// age or an anatomy edit is never evidence about either of these fields.
const ADULT_DECADE = new RegExp(
  `^(?:in (?:her|his|their) )?(?:(?:early|mid|late)(?:[ -]to[ -](?:mid|late))?[ -]?)?(?:${DECADES.join("|")}|[2-9]0['’]?s)$`,
  "i",
);

function adultAppearance(value: string | undefined): boolean {
  if (!value) return false;
  const age = digits(value.trim()).replace(/^(?:looks?|appears?|seems?) (?:to be )?/i, "");
  const range = /^(\d{2,3})\s*(?:[-–]|to)\s*(\d{2,3})$/i.exec(age);
  if (range) return range.slice(1).every((part) => statedAdultAge(part) !== undefined);
  const estimate = /^(?:about|around|roughly|approximately|~)\s*(.+)$/i.exec(age);
  // Give approximate years a margin. The card itself still needs an exact age.
  if (estimate) return (statedAdultAge(estimate[1] ?? "") ?? 0) >= MIN_APPROXIMATE_AGE;
  return (
    statedAdultAge(age) !== undefined ||
    ADULT_DECADE.test(age) ||
    /^(?:(?:(?:young|older) )?adult|middle[ -]aged)$/i.test(age)
  );
}

// Read ages near an appearance cue, up to the next sentence or a
// measurement. A comma can introduce the estimate ("young, maybe 15").
const APPARENT_AGE =
  /\b(?:look(?:s|ed|ing)?|appear(?:s|ed|ing|ance)?|seem(?:s|ed)?|physically|biologically|visibly|outwardly|aged?|pass(?:es|ed|ing)? (?:for|as)|(?:mis)?taken for|(?:mistakes?|mistook) (?:her|him|them) for|as young as|could be|(?:body|face|build|figure|girl|boy) of)\b[^#.;!?\n]{0,48}?\b(?:1[0-7]|\d)(?:ish)?\b/;
const AGE_ESTIMATE =
  /\b(?:barely|maybe|perhaps|probably|about|around|roughly|approximately|at most|(?:no|not) (?:more|older) than|only|just) (?:1[0-7]|\d)(?:ish)?\b/;
// A past life stage by itself says nothing about the current body.
// Check it when the description says development stopped there.
const STOPPED_AGING =
  /\b(?:(?:stopped|ceased) (?:age?ing|growing|developing|maturing)|(?:never|not|[a-z]+n['’]t) (?:aged|grown|developed|matured)|frozen|stuck|halted|locked|arrested|unchanged|forever|eternally|permanently|trapped)\b/;
const ARRESTED_DEVELOPMENT = new RegExp(
  String.raw`(?:${STOPPED_AGING.source}|\b(?:body|face|build) of\b)[^#.;!?\n]{0,48}?\b(?:1[0-7]|\d|childhood|puberty|(?:pre ?)?adolescence)\b`,
);
const PAST_PUBERTY = /\b(?:after|since|post|past|beyond|following) puberty\b/g;
const CHILD_DESCRIPTION =
  /\b(?:under ?aged?|(?:pre ?)?pub(?:erty|escent|ertal)|child(?:ren|ish|like| sized)?|(?:kid|toddler|infant|tween|pre ?teen|(?:pre ?)?adolescent|juvenile|teen(?:age[dr]?)?|loli(?:ta)?|shota|(?:little|young) (?:girl|boy))s?)\b/;
const SCHOOL =
  /(?:(?:junior|senior) high(?: ?school)?|(?:grade|primary|elementary|middle|high|secondary) ?school)/;
const GRADE =
  /(?:(?:[1-9]|1[0-2])(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth) grade/;
const SCHOOL_AGE = new RegExp(
  String.raw`\b(?:kindergart(?:en)?ers?|kindergartners?|school ?(?:aged?|girls?|boys?|kids?|child(?:ren)?|ers?)|${SCHOOL.source}(?:ers?)?|${GRADE.source}(?:rs?)?|in (?:grade|year) (?:[1-9]|1[0-2]))\b`,
);
const HALF_AGE =
  /\bhalf (?:(?:her|his|their|the) (?:(?:actual|real|stated|true) )?age|as old as (?:she|he|they))\b/;
const AGE_INTERVAL =
  /\b((?:in|for|over)(?: (?:the )?(?:past|last))? )?(half a|a dozen|a|\d+) *(years?|yrs?|decades?)\b(?! (?:old|of age)\b)(?: (younger|older|ago)\b)?/g;
const VAGUELY_YOUNGER =
  /\b(?:younger than (?:(?:her|his|their) (?:(?:actual|real|stated|true) )?(?:age|years)|she is|he is|they are)|(?:years?|yrs?|decades?|much|far|slightly|a lot|a bit) younger(?! than)|(?:look(?:s|ing)?|appear(?:s|ing)?|seems?)\b[^#.;!?\n]{0,40}?\byounger(?! than))\b/;
// A count can have adjectives ("two long braids"). Don't read past a
// preposition or an age unit into a later plural ("14 in photos").
const OBJECT_COUNT =
  /\b\d+ (?:(?!(?:and|or|but|to|is|at|as|on|in|by|for|with|without|than|despite|years?|yrs?|y\/?o|old)\b)[a-z]+ ){0,2}(?!(?:years|yrs|decades|looks|appears|seems|tops)\b)[a-z]{2,}s\b/g;

// Exempt only a parent role, a counted family or a trace left by a
// past event. A preposition alone can introduce a current comparison
// ("indistinguishable from a child", "unchanged since her teens").
const PARENTHOOD =
  /\b(?:(?:(?:mother|mom|mum|father|dad|parent) of|gave birth to|(?:from|after) (?:having|bearing|carrying|raising|nursing|breast ?feeding)) (?:(?:her|his|their|the|a|first|second|third|last|several|many|\d+) ){0,3}|(?:from|after|by|with|having|raising|nursing) (?:(?:her|his|their) )?(?:\d+|several|many) )(?:children|child|kids?|babies|baby)\b(?!['’]| (?:like|sized)\b)/g;
const PAST_STAGE = new RegExp(
  String.raw`\b(?:(?:scars?|marks?|injur(?:y|ies)|acne|tattoos?|moles?|freckles?) (?:from|since|during) (?:(?:her|his|their) )?(?:(?:early|mid|late) )?(?:teens|teenage years|childhood|before puberty|${SCHOOL.source}|${GRADE.source})|(?:ex|former|retired) ${SCHOOL.source})\b`,
  "g",
);

function describesUnderageAppearance(raw: string, years: number): boolean {
  if (!raw) return false;
  const words = digits(raw.normalize("NFKC").toLowerCase())
    .replace(/[-‐‑–—]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\bchild (?:bearing|birth)\b/g, "#")
    .replace(/\b(?:a )?couple(?: of)?(?= (?:years?|yrs?|decades?) (?:younger|older)\b)/g, "2")
    .replace(PARENTHOOD, "#")
    .replace(/\b(?:mother|mom|mum|father|dad|parent) of \d+\b(?! (?:years?|yrs?)\b)/g, "#")
    .replace(PAST_STAGE, "#");
  if (
    CHILD_DESCRIPTION.test(words.replace(PAST_PUBERTY, "#")) ||
    SCHOOL_AGE.test(words) ||
    (years / 2 < FIGURE_RANGE.age[0] && HALF_AGE.test(words))
  ) {
    return true;
  }
  // A duration only reduces the apparent age when development stopped.
  // Keep a bare age ("looks 15 years old") for the absolute checks below.
  let tooYoung = false;
  const text = words
    .replace(AGE_INTERVAL, (span, prefix, amount, unit, suffix, offset: number) => {
      if (!prefix && !suffix) return span;
      if (suffix === "older") return "#";
      if (suffix !== "younger") {
        const clause = words
          .slice(Math.max(0, offset - 72), offset)
          .split(/[#.;,!?\n]/)
          .at(-1);
        if (!clause || !STOPPED_AGING.test(clause)) return " ";
      }
      const count =
        amount === "half a" ? 0.5 : amount === "a dozen" ? 12 : amount === "a" ? 1 : Number(amount);
      if (years - count * (unit.startsWith("decade") ? 10 : 1) < FIGURE_RANGE.age[0])
        tooYoung = true;
      return "#";
    })
    // Ordinarily "one" introduces a noun ("under one eye"). A year
    // or an age unit still counts, as does a number ending the clause.
    .replace(/\b1 (?!(?:years?|yrs?|y\/?o|old|in appearance)\b)(?=[a-z])/g, " ")
    .replace(/\b\d+ (?:days?|weeks?|months?|hours?)\b/g, "#")
    .replace(OBJECT_COUNT, "#")
    .replace(
      /\b\d+(?:[.,]\d+)?(?:in\b|\s*(?:['"’′″%]|(?:percent|mm|cm|m|(?:centi|milli)?met(?:er|re)s?|ft|foot|feet|inch(?:es)?|kg|kilo(?:gram)?s?|lbs?|pounds?|st|stones?|scars?|moles?|freckles?|tattoos?|packs?|streaks?|sides?)\b))/g,
      "#",
    )
    .replace(/\b(?:size|cup) \d+\b/g, "#");
  return (
    tooYoung ||
    (years < MIN_APPROXIMATE_AGE && VAGUELY_YOUNGER.test(text)) ||
    /\ba minor(?=$|[.,;:!?]| (?:with|who|in|despite|at|and|but|though)\b)/.test(text) ||
    /\b(?:under|younger than|not yet|almost|nearly) (?:1[0-8]|\d)\b/.test(text) ||
    /\b(?:1[0-7]|\d)\s*(?:y\/?o|y\.o|yrs?|years? (?:old|of age)|looking|in appearance)\b/.test(
      text,
    ) ||
    AGE_ESTIMATE.test(text) ||
    APPARENT_AGE.test(text) ||
    ARRESTED_DEVELOPMENT.test(text)
  );
}

/** An unreadable answer can be retried. It is not evidence against the saved measurements. */
export function extractedAgeStatus(age: unknown): "ok" | "conflict" | "invalid" {
  if (age === undefined || age === null || age === "") return "ok";
  if (typeof age === "number") return age < FIGURE_RANGE.age[0] ? "conflict" : "ok";
  if (typeof age !== "string") return "invalid";
  if (adultAppearance(age)) return "ok";
  return /\b(?:1[0-7]|\d)(?:ish|y\/?o|yrs?)?\b/i.test(digits(age)) ||
    describesUnderageAppearance(age, 0)
    ? "conflict"
    : "invalid";
}

/** Incompatible or missing card facts preclude even measuring the figure. */
export function figureAgeConflict({ anchor, known }: CastSheetEntry) {
  const years = statedAdultAge(anchor.age);
  if (years === undefined || !adultAppearance(known?.age)) return "age";
  return FIGURE_APPEARANCE_FIELDS.find(
    (field) =>
      field !== "age" &&
      (describesUnderageAppearance(anchor[field], years) ||
        describesUnderageAppearance(known?.[field] ?? "", years)),
  );
}

/** A copied year (known.age = true on the original sheet) needs an
 * apparent age from the card. Old extractions fitted every year into
 * the body model's range, so they cannot supply that reading either. */
export function canShowCastFigure(
  entry: CastSheetEntry,
  reading?: { fingerprint: string; extracted: FigureExtractSubject | undefined },
): boolean {
  if (figureAgeConflict(entry) !== undefined) return false;
  const age = reading?.extracted?.age;
  if (age !== undefined && !reading?.extracted?.ageSource) return false;
  if (statedAdultAge(entry.known?.age ?? "") !== statedAdultAge(entry.anchor.age)) return true;
  return age !== undefined && reading?.extracted?.ageSource === reading?.fingerprint;
}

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
export function readAge(raw: string): { age: number; stated: boolean } {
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

const CUPS = ["AA", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
// UK brands double D, then F onwards, skipping I. In particular a GG
// without a band or country is a UK cup, the same step as EU J.
const UK_CUPS = [
  "AA",
  "A",
  "B",
  "C",
  "D",
  "DD",
  "E",
  ..."FGHJKLMNOPQRSTUVWXYZ".split("").flatMap((letter) => [letter, letter + letter]),
];
/** Upper volume of each cup on a 75 band; a wider band holds more under the same letter. */
const LAST_CUPS = [2940, 3300] as const;
const CUP_ML = [
  100,
  150,
  215,
  300,
  400,
  520,
  660,
  820,
  1000,
  1200,
  1430,
  1690,
  1980,
  2280,
  2600,
  ...LAST_CUPS,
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

/** A cup letter alone is ambiguous. Use the same band estimate for parsing and display. */
const estimatedBand = (bmi: number): number =>
  clamp(Math.round((56 + 0.95 * bmi) / 5) * 5, [60, 110]);

/** Extrapolate in length, not mL. Equal increments of cup diameter
 * add progressively more volume beyond the measured size table. */
function cupEdge(step: number): number {
  const measured = CUP_ML[step];
  if (measured !== undefined) return measured;
  const last = Math.cbrt(LAST_CUPS[1]);
  const extra = step - (CUP_ML.length - 1);
  return Math.round((last + extra * (last - Math.cbrt(LAST_CUPS[0]))) ** 3);
}

const bandShift = (bandCm: number) => Math.round((bandCm - 75) / 5);

function cupVolume(index: number, bandCm: number): number {
  const step = Math.max(1, index + 1 + bandShift(bandCm));
  return (cupEdge(step - 1) + cupEdge(step)) / 2;
}

/** Estimates breast volume (ml per side) from a stated bust circumference and EU underband. */
export function breastFromBustGirth(bustGirthCm: number, bandCm: number): number {
  const steps = (bustGirthCm - bandCm - 11) / 2;
  const last = CUP_ML.length - 2 - bandShift(bandCm);
  if (steps > last) {
    // On the settled model, another cm of cube-root volume adds about
    // 6 cm to the tape. Extending the cup alphabet here overestimates
    // projection. Join the last calibrated cup at its centre.
    const length = Math.cbrt(cupVolume(last, bandCm)) + (2 * (steps - last)) / 6;
    return clamp(Math.round(length ** 3), FIGURE_RANGE.breast);
  }
  const index = Math.max(0, Math.round(steps));
  return clamp(cupVolume(index, bandCm), FIGURE_RANGE.breast);
}

/** When the ribcage is unknown, the band estimate can understate the
 * width of a large frame. Leave room for the same chest the fitter would
 * build without a tape. Only the excess should increase the estimate. */
function estimatedVolume(
  bust: number | null,
  underbust: number | undefined,
  bmi: number,
  typicalChest: number,
): number {
  const usual = 290 + 26 * (bmi - 21);
  if (bust === null) return usual;
  if (underbust !== undefined) return breastFromBustGirth(bust, underbust);
  const band = estimatedBand(bmi);
  const step = CUP_ML.findIndex((limit) => usual <= limit);
  const impliedChest = band + 11 + 2 * (step - 1 - bandShift(band));
  const frame = Math.max(0, typicalChest - impliedChest);
  return breastFromBustGirth(bust - frame, band);
}

// Keep the same grammar for "36GGs", "GG cup", "triple-D" and free text.
// The alternatives are noncapturing so tape triples keep their group indices.
const REPEATED = [..."DEFGHJKLMNOPQRSTUVWXYZ"].map((letter) => `${letter}{2,}`).join("|");
const MULTI_CUP = `(?:AA|${REPEATED}|(?:double|triple)[- ]?[D-HJ-Z])`;
const CUP = `(${MULTI_CUP}|[A-Z])`;
const BANDED_CUP = new RegExp(
  `\\b(?:(EU|UK|US)\\s*)?(\\d{2,3})([ -]?)${CUP}(?:[’']?s)?([- ]?cups?)?\\b`,
  "gi",
);
const CUP_SIZE = new RegExp(
  `(?<!\\w['’])\\b(?:(EU|UK|US)\\s*)?(?:${CUP}[- ]?cups?|cup(?: size)?[: ]+${CUP})\\b`,
  "gi",
);
const LEADING_CUP = new RegExp(
  `^(?:(EU|UK|US)\\s*)?${CUP}(?=\\s*[,;.(]|$|[- ](?:sized?|breasts?|bust|boobs?|tits?)\\b)`,
  "i",
);

const FREE_CUP = new RegExp(`(?<!['’])\\b(${MULTI_CUP})(?:[’']?s)?\\b`, "gi");

function sizedCup(words: string, letter: string, band: number, uk: boolean) {
  const cup = letter
    .toUpperCase()
    .replace(/^DOUBLE[- ]?([A-Z])$/, "$1$1")
    .replace(/^TRIPLE[- ]?([A-Z])$/, "$1$1$1");
  // DDD and DDDD continue after DD. Use that progression for nonstandard
  // repetitions too, without changing the order of ordinary UK sizes.
  const base = cup.slice(0, 2);
  const index =
    uk || cup.length > 1
      ? UK_CUPS.indexOf(base === "EE" ? "E" : base === "I" ? "HH" : base)
      : CUPS.indexOf(base);
  if (index < 0) return undefined;
  return { ml: cupVolume(index + cup.length - base.length, band), words };
}

/** Search free-form build descriptions only for a plausible band AND cup.
 * Ignore units, decades like "30s", and adjectives after a measurement
 * such as "90-60-90 V-shaped back". A sizing system or cup suffix is explicit. */
function bandedBust(text: string) {
  for (const match of text.matchAll(BANDED_CUP)) {
    const [words, region, digits, separator, letter, unit] = match;
    if (!letter) continue;
    const number = Number(digits);
    const inches = number >= 26 && number <= 56 && number % 2 === 0;
    if (!inches && !(number >= 55 && number <= 130 && number % 5 === 0)) continue;
    if (
      !region &&
      !unit &&
      (/^(?:g|mm|[l-z])$/.test(letter) ||
        (separator === " " && letter.length === 1 && letter !== letter.toUpperCase()) ||
        /^-(?!(?:sized?|breasted|chested|busted)\b)[a-z]/i.test(
          text.slice(match.index + words.length),
        ))
    )
      continue;
    const band = inches ? number * 2.54 - 10 : number;
    return sizedCup(words, letter, band, region ? region.toUpperCase() === "UK" : inches);
  }
  return undefined;
}

/** A stated cup size as the card writes it, with its millilitres on each side. */
export function readBust(
  text: string,
  usualBand: number,
): { ml: number; words: string } | undefined {
  const banded = bandedBust(text);
  if (banded) return banded;
  for (const [words, region, before, after] of text.matchAll(CUP_SIZE)) {
    const letter = before ?? after;
    // "out of a cup" and "cup a handful" are ordinary prose.
    if (!letter || (letter === "a" && !region && !/cup size|-/i.test(words))) continue;
    return sizedCup(words, letter, usualBand, region?.toUpperCase() === "UK");
  }
  const leading = LEADING_CUP.exec(text.trim());
  // "a breast" is an article. Keep looking for a size in the rest of the description.
  if (leading?.[2] && (leading[1] || !/^a\s+(?:breasts?|bust|boobs?|tits?)\b/i.test(text.trim()))) {
    return sizedCup(leading[0], leading[2], usualBand, leading[1]?.toUpperCase() === "UK");
  }
  // "large GGs", "size GG" and "double G" are common without a cup suffix.
  for (const [words, letter] of text.matchAll(FREE_CUP)) {
    if (letter && letter !== "mm") return sizedCup(words, letter, usualBand, true);
  }
  return undefined;
}

const GIRTHS = new RegExp(
  String.raw`\b(\d{2,}) ?${CUP}? ?[-–/] ?(\d{2,3}) ?[-–/] ?(\d{2,3})(?: ?(?:in )?(cm\b|centimet)| ?(in\b|inch|"|”|″)|(?!\d))`,
  "i",
);

/** A bra band in "34DD-25-36" isn't a measurement around the fullest point. */
function readGirths(text: string): {
  girths: FigureSpec["girths"];
  bustGirth: number | null;
  underbust: number | undefined;
} {
  let underbust: number | undefined;
  let bustGirth: number | null = null;
  const tape =
    /\b(?:(under[- ]?bust)|(?:over[- ]?)?bust|chest)(?: (?:girth|circumference|measurement))?\s*[:=]?\s*(\d{2,}(?:[.,]\d+)?)\s*(cm\b|centimet\w*|in\b|inches\b|["”″])/gi;
  for (const [, under, value, unit = "cm"] of text.matchAll(tape)) {
    const cm = real(value) * (/^c/i.test(unit) ? 1 : 2.54);
    if (under) underbust = clamp(cm, FIGURE_RANGE.underbustGirth);
    else bustGirth = clamp(cm, FIGURE_RANGE.bustGirth);
  }
  const match = GIRTHS.exec(text);
  if (match === null) return { girths: null, bustGirth, underbust };
  const metric = match[5] !== undefined || (match[6] === undefined && Number(match[3]) >= 50);
  const scale = metric ? 1 : 2.54;
  const waist = real(match[3]) * scale;
  const hips = real(match[4]) * scale;
  const held = { waist: clamp(waist, FIGURE_RANGE.waist), hips: clamp(hips, FIGURE_RANGE.hips) };
  if (!match[2]) bustGirth ??= clamp(real(match[1]) * scale, FIGURE_RANGE.bustGirth);
  return {
    girths: { ...held, exact: held.waist === waist && held.hips === hips },
    bustGirth,
    underbust,
  };
}

// Output rates and milk quantities can appear beside a cup or a volume.
const MILK_OR_RATE =
  /^\s*(?:(?:of\s+)?(?:breast\s*)?milk|daily|hourly|weekly|(?:\/\s*|(?:per|an?)\s+)?(?:day|week|hour|hr|24\s*h(?:rs?|ours?)?))\b/i;

/** Model volume is the bilateral mean, before the independent asymmetry split. */
function statedVolume(text: string): number | undefined {
  // Keep the qualifier with its own amount, in either order. A bare
  // "350 mL" can be followed by "(700 mL total)" or vice versa.
  const volumes = [];
  for (const match of text.matchAll(
    /(?<!\w)((?:\d{1,3}(?:[, \u00a0\u202f]\d{3})+|\d+)(?:[.,]\d+)?|[.,]\d+)\s*(ml|cc|cm³|millilit(?:re|er)s?|lit(?:re|er)s?|l)(?!\w)(?:\s*(?:(each|per (?:breast|side))|((?:in )?total|combined|both breasts together))\b)?/gi,
  )) {
    const [words, amount, unit, each, total] = match;
    if (!amount || !unit) continue;
    const suffix = text.slice(match.index + words.length);
    if (MILK_OR_RATE.test(suffix)) continue;
    // "34L" and "UK 32L cup" are bra sizes. An explicit qualifier,
    // a decimal or the word litres disambiguates a volume on the same line.
    if (
      unit.length === 1 &&
      !each &&
      !total &&
      /^\d{2,3}$/.test(amount) &&
      bandedBust(words.toUpperCase())
    ) {
      const prefix = text.slice(0, match.index);
      if (
        /\b(?:EU|US|UK)\s*$/i.test(prefix) ||
        /^[- ]?cups?\b/i.test(suffix) ||
        (unit === "L" && !/\s/.test(words))
      )
        continue;
    }
    const litres = /^l/i.test(unit);
    const compact = amount.replaceAll(/\s/g, "");
    // A single comma in litres is normally a decimal separator.
    const grouped = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(compact);
    const digits =
      grouped && (!litres || /,\d{3}[.,]/.test(compact)) ? compact.replaceAll(",", "") : compact;
    const ml = real(digits) * (litres ? 1000 : 1);
    if (Number.isFinite(ml)) volumes.push({ ml, each, total });
  }
  const each = volumes.find((volume) => volume.each);
  const total = volumes.find((volume) => volume.total);
  const match = each ?? total ?? volumes[0];
  if (!match) return undefined;
  const bilateral =
    each === undefined &&
    (total !== undefined ||
      (volumes.length === 1 && /\b(?:total|combined|both breasts together)\b/i.test(text)));
  return match.ml / (bilateral ? 2 : 1);
}

/** Older extractions clipped values at these limits. Recover a larger
 * measurement only when the matching sheet still states it explicitly. */
export function restoreClippedMeasurements(
  anchor: Pick<FigureSubject["anchor"], "build" | "breasts">,
  saved: FigureExtractSubject,
): FigureExtractSubject {
  const restored = { ...saved };
  if ((saved.statedBreastMl ?? saved.breastMl) === 1600) {
    const ml = statedVolume(anchor.breasts);
    if (ml !== undefined && ml > 1600) {
      restored.statedBreastMl = Math.min(ml, FIGURE_RANGE.breast[1]);
      delete restored.breastMl;
    }
  }
  if (saved.bustCm === 165) {
    const { bustGirth } = readGirths(`${anchor.build} ${anchor.breasts}`);
    if (bustGirth !== null && bustGirth > 165) restored.bustCm = bustGirth;
  }
  return restored;
}

// Keep "no breast implants" and "no breast surgery" out of the size vocabulary.
const FLAT_CHEST = /\b(?:flat[- ]?chest(?:ed)?|no\s+(?:breasts|breast\s+tissue)|breastless)\b/i;

/** Resolve local and extracted measurements together, using the final body size.
 * Prefer literal measurements and cup labels to a model's inferred millilitres.
 */
function readMeasurements(
  anchor: Pick<FigureSubject["anchor"], "build" | "breasts">,
  bmi: number,
  typicalChest: number,
  extracted?: Measurements,
) {
  const {
    girths,
    bustGirth: localBust,
    underbust: localUnderbust,
  } = readGirths(`${anchor.build} ${anchor.breasts}`);
  const bustGirth = extracted?.bustCm ?? localBust;
  const underbust = extracted?.underbustCm ?? localUnderbust;
  const band = underbust === undefined ? estimatedBand(bmi) : Math.round(underbust / 5) * 5;
  const text = withoutNippleClauses(
    anchor.breasts.replace(
      NIPPLE_MODIFIERS,
      (_, prefix: string, adjectives: string) => prefix + adjectives.replaceAll(",", " "),
    ),
  )
    .replace(LOCAL_BREAST_POLE_PHRASE, " ")
    .replace(NEGATED_BUILD_DESC, " ");
  // The cast reader converts sizes to EU cups and can round measurements.
  // Use the original card first for each field. Legacy breastMl could be
  // guessed, so it only applies when no literal volume or cup is available.
  const volume = extracted?.statedBreastMl ?? statedVolume(anchor.breasts);
  const cup =
    (extracted?.cupSize ? readBust(extracted.cupSize, band) : undefined) ??
    readBust(anchor.breasts, band) ??
    bandedBust(anchor.build);
  const flat = FLAT_CHEST.test(text);
  const raw =
    volume ??
    cup?.ml ??
    (flat ? 0 : extracted?.breastMl) ??
    bustInWords(text) ??
    estimatedVolume(bustGirth, underbust, bmi, typicalChest);
  // The smallest cup bounds estimates only. A literal volume can sit
  // anywhere between flat and that cup, just as it can in the editor.
  const breast =
    volume !== undefined || raw === 0
      ? clamp(raw, [0, FIGURE_RANGE.breast[1]])
      : clamp(raw, FIGURE_RANGE.breast);
  const stated = volume !== undefined ? volume === breast : cup !== undefined || flat;
  const label =
    breast === 0
      ? "Flat"
      : volume !== undefined || (cup === undefined && extracted?.breastMl !== undefined)
        ? `${breast} mL per side`
        : (cup?.words ?? cupOf(breast, band));
  return { girths, bustGirth, underbust, breast, label, stated };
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
  const proportions: NonNullable<Build["proportions"]> = {};
  for (const source of [...partProps, ...wholeMatches]) {
    if (source.proportions === undefined) continue;
    for (const [k, v] of Object.entries(source.proportions) as [
      keyof typeof proportions,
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
  return {
    ...hairShape(text, male, { middleEastern: 0.22, asian: 0.03, white: 0.12, black: 0.9 }[main]),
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
// Group adjectives after an explicit introduction such as "with tiny,
// pale pink nipples". In a plain list each comma can start a new feature.
const NIPPLE_MODIFIERS = new RegExp(
  String.raw`(\b(?:with|bearing|featuring|having|showing)\s+)((?:(?!${BODY_OR_BUST_NOUN.source}|(?:with|on|bearing|featuring)\b)[a-z-]+(?:,\s*|\s+)){1,8})(?=${LOCAL_NIPPLE_NOUN.source})`,
  "gi",
);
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

/** Whose body statistics someone has: `other` also marks a gender the card never states. */
function readMale({ gender, breasts }: FigureSubject["anchor"]): number {
  if (gender === "male") return 1;
  if (gender === "female") return 0;
  const b = breasts.trim();
  const flatOrMale =
    FLAT_CHEST.test(b) || /\b(?:masculine chest|male chest|pectorals?|pecs)\b/i.test(b);
  if (b === "" || (flatOrMale && readBust(b, 75) === undefined)) return 0.5;
  return 0;
}

type Measurements = Pick<
  FigureExtractSubject,
  | "age"
  | "male"
  | "activity"
  | "heightCm"
  | "weightKg"
  | "bmi"
  | "bustCm"
  | "underbustCm"
  | "cupSize"
  | "statedBreastMl"
  | "breastMl"
>;

/** Resolve measurements before deriving band, volume and seeded shape from them.
 * Pass an explicit `seed` to keep identity across renames. */
export function readFigure(
  { anchor }: FigureSubject,
  explicitSeed?: number,
  extracted?: Measurements,
): FigureSpec {
  const localAge = readAge(anchor.age);
  const age = extracted?.age === undefined ? localAge.age : Math.round(extracted.age);
  const male = extracted?.male ?? readMale(anchor);
  const { shares: groups, stated: groupStated } = readGroups(anchor);
  const facts: FigureFact[] = [];
  const fact = (key: FigureFact["key"], value: string, stated: boolean) =>
    facts.push({ key, value, from: stated ? "card" : "estimate" });
  fact("age", String(age), extracted?.age !== undefined || localAge.stated);

  const build = readBuild(anchor.build);
  const usualHeight = 163 + 13.5 * male - 5 * groups.asian;
  const statedHeight =
    extracted?.heightCm === undefined ? readHeight(anchor.height) : Math.round(extracted.heightCm);
  const heightWords = readBuild(anchor.height).height;
  const height = clamp(
    statedHeight ?? Math.round(usualHeight + (heightWords ?? build.height ?? 0)),
    FIGURE_RANGE.height,
  );
  fact("height", `${height} cm`, statedHeight === height);

  const squared = (height / 100) ** 2;
  const statedWeight = extracted?.weightKg ?? readWeight(anchor.weight);
  const rawWeight =
    statedWeight ??
    (extracted?.bmi ?? build.bmi ?? 21.6 + 1.6 * male + 0.045 * (age - 25)) * squared;
  const { weight, bmi, clamped: weightClamped } = boundWeightForHeight(rawWeight, height);
  fact("weight", `${weight} kg`, statedWeight !== undefined && !weightClamped);

  const measures = readMeasurements(anchor, bmi, typicalGirths(bmi, male, height).chest, extracted);
  const { girths, bustGirth } = measures;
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
    ...(measures.underbust === undefined ? {} : { underbustGirth: measures.underbust }),
  };
  const buildWords = anchor.build.trim();
  fact("build", buildWords === "" ? "Typical for the weight" : buildWords, buildWords !== "");

  // Keep the unspecified build while honouring a size stated on the original card.
  const hasBust = male < 0.5 || (male < 0.75 && measures.stated && measures.breast > 0);
  const breast = hasBust ? measures.breast : 0;
  if (hasBust) fact("bust", measures.label, measures.stated);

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
  const activity = extracted?.activity ?? build.activity ?? 1.4;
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
 * Average natural torso girths in centimetres calibrated against the
 * 6,066-subject ANSUR II anthropometric survey (height allometry at fixed BMI
 * prevents short people from getting over-wide hips and tall people narrow waists).
 */
export const typicalGirths = (
  bmi: number,
  male: number,
  heightCm?: number,
): { waist: number; hips: number; chest: number } => {
  const refH = 163 + 12 * male;
  const dH = (heightCm ?? refH) - refH;
  const femaleChest = 47.2 + 1.87 * bmi;
  const maleChest = 53.6 + 1.88 * bmi;
  return {
    chest: femaleChest + (maleChest - femaleChest) * male + (0.28 + (0.315 - 0.28) * male) * dH,
    waist: (2.36 + 0.01 * male) * bmi + (22.4 + 4.4 * male) + (0.285 + 0.055 * male) * dH,
    hips: (1.83 - 0.13 * male) * bmi + (55.5 - 0.7 * male) + (0.39 - 0.01 * male) * dH,
  };
};

/** The EU cup a volume comes to on a band. */
export function cupOf(ml: number, band: number): string {
  const shift = bandShift(band);
  const cup = CUPS.find((_, index) => ml <= cupEdge(Math.max(1, index + 1 + shift)) * 1.001);
  return cup ? `EU ${band}${cup}` : `${ml} mL per side`;
}
