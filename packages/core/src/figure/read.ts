import { castKey } from "../cast/key.ts";
import { castFieldLimit } from "../cast/limits.ts";
import type { CastSheetEntry } from "../cast/register.ts";
import { taggedCardKind } from "../creator/saved-art-source.ts";
import { resolveFrame, typicalGirths } from "./anthropometry.ts";
import {
  appearanceCues,
  describesFace,
  FACE_ITEM,
  faceList,
  faceModifier,
  isNippleAppearanceNoun,
  nippleNegativeCues,
  noncurrent,
  SKIN_MARK_NOUN,
  vulvaCues,
  withAppearanceCues,
  withoutDeniedMarks,
  withoutSeatDescriptions,
} from "./appearance.ts";
import {
  DEFAULT_IMPLANT_ML,
  implantStatus,
  physicalStatements,
  readPregnancy,
} from "./conditions.ts";
import { hairShape } from "./hair.ts";
import {
  chestPhrases,
  groupNippleModifiers,
  NEGATED_SEAT,
  normalizeModifierParens,
  readIntimate,
  readSeatCues,
  SEAT_LANDMARK,
  splitClauses,
} from "./intimate.ts";
import type { FigureExtractSubject, FigureUserOverrides } from "./profile.ts";
import { regionalReferences } from "./references.ts";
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
  type FigureSkin,
  type FigureSkinDetails,
  type FigureSpec,
  type FigureSubject,
  type FreckleZones,
  PUBIC_LABELS,
  type Rgb,
  type TanLines,
} from "./spec.ts";
import {
  AGE_WORDS,
  allInOrder,
  allOf,
  BODY_PART,
  BUILD_WORDS,
  BUST_NOUN_SRC,
  type Build,
  bodyTerms,
  bustInWords,
  DECADES,
  digits,
  EYE_WORDS,
  FACE_WORDS,
  firstOf,
  GROUP_TONE,
  GROUP_UNDERTONE,
  GROUP_WORDS,
  HAIR_COLOURS,
  IMPLANT_KIND,
  PART_WORDS,
  SEAT_NOUN,
  seatTerms,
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
function readHeight(text: string): number | undefined {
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

// Isolate human stature and body mass before calling the same unit converters
// as the cast fields. Other lengths, lifting records and clothing sizes can
// occur on the very same line. Ambiguous numbers belong to the structured read.
const STATURE =
  /(?<![\d.,])(?:[12]\d{2}(?:[.,]\d+)?[- ]?(?:cm\b(?!³)|centimet(?:er|re)s?\b)|[12](?:[.,]\d{1,2} ?m(?:et(?:er|re)s?)?\b| ?m ?\d{2}\b)|[4-8] ?(?:['’′]|ft\b\.?|feet\b|foot\b)(?:[- ]?\d{1,2}(?:[.,]\d+)? ?(?:["”″]|''|in\b|inch(?:es)?\b)?)?)/gi;
const BODY_MASS =
  /(?<![\d.,])(?:\d{2,3}(?:[.,]\d+)?[- ]?(?:kg|kilo(?:gram)?s?|lbs?|pounds?)\b|\d{1,2}(?:[.,]\d+)?[- ]?(?:st|stones?)\b(?:[ ,]*(?:and )?\d{1,2} ?(?:lbs?|pounds?))?)/gi;

/** Keep qualifiers and other evidence in a cast field when repairing a
 * measurement. In particular a measurement must never erase an age cue. */
function correctBodyMeasure(text: string, value: number, field: "height" | "weight"): string {
  const height = field === "height";
  const spoken = height ? readHeight(text) : readWeight(text);
  if (spoken === value) return text;
  const metric = `${Number(value.toFixed(2))}${height ? "cm" : "kg"}`;
  if (!text || /^(?:(?:about|around) )?\d+(?:[.,]\d+)?$/i.test(text)) return metric;
  const match = text.matchAll(height ? STATURE : BODY_MASS).next().value;
  return match
    ? text.slice(0, match.index) + metric + text.slice(match.index + match[0].length)
    : `${metric}, ${text}`;
}

function currentReading<T>(text: string, read: (source: string) => T | undefined) {
  // A positive current label wins even when an earlier measurement was
  // not marked as historical. Keep unrelated features on either side.
  let current: T | undefined;
  for (const [clause] of text.matchAll(
    /\b(?:now|currently|today|presently)\b(?:[^\n;!?.]|\.(?=\d))*/gi,
  ))
    current = read(clause) ?? current;
  return current ?? read(text);
}

function bodyMeasure(text: string, stature: boolean): number | undefined {
  const explicit = new Map<number, boolean>();
  const possible = new Map<number, boolean>();
  for (const match of text.matchAll(stature ? STATURE : BODY_MASS)) {
    const before = text.slice(Math.max(0, match.index - 60), match.index);
    const end = match.index + match[0].length;
    const after = text.slice(end, end + 60);
    if (noncurrent(text, match.index)) continue;
    const metric = /(?:cm|centimet|kilo|kg|m\b|m\d|met(?:er|re))/i.test(match[0]);
    const value = stature ? readHeight(match[0]) : readWeight(match[0]);
    if (value === undefined || !Number.isFinite(value) || (stature && (value < 120 || value > 250)))
      continue;
    if (
      /\b(?:brother|sister|mother|father|partner|bust|chest|waist|hips?|hair|inseam|wingspan|length|lifts?|lifting|press(?:es)?|carries|benches|squats?)\b[^,;.\n]{0,20}$/i.test(
        before,
      ) ||
      // A gain or loss is a difference, even beside an explicit current weight.
      /\b(?:lost|losing|gain(?:ed|ing)|dropp(?:ed|ing))\b[^\d,;.\n]{0,20}$/i.test(before) ||
      /^\s*(?:long|wide|across|around|bust|hips?|waist|hair|in heels|barbell|pack|of|heavier|lighter|gained|lost|taller|shorter)\b/i.test(
        after,
      )
    )
      continue;
    if (
      stature
        ? /\b(?:stands?|standing|height)\b[^,;.\n]{0,20}$/i.test(before) ||
          /^\s+tall\b/i.test(after)
        : /\b(?:weighs?|weighing|weight)\b[^,;.\n]{0,20}$/i.test(before)
    ) {
      explicit.set(value, metric);
      continue;
    }
    // A compact stat line may omit either or both labels. A lone length
    // or load in narrative prose could just as well describe equipment.
    const counterpart = stature ? BODY_MASS : STATURE;
    const adjacent = (gap: string) =>
      !/[\p{L}\d]/u.test(
        gap.replace(
          /\b(?:weight|weighing|weighs|and|tall|at|around|about|barefoot|with|roughly|in|height|approximately|a|of|just|under|over)\b/gi,
          "",
        ),
      );
    const paired =
      [...before.matchAll(counterpart)].some((m) =>
        adjacent(before.slice(m.index + m[0].length)),
      ) || [...after.matchAll(counterpart)].some((m) => adjacent(after.slice(0, m.index)));
    if (
      paired ||
      (/(?:^|[,;:\n]|(?:she|he|they) (?:is|are))\s*(?:(?:around|about|roughly) |~)?$/i.test(
        before,
      ) &&
        (/^\s*(?:[,;.\n]|$)/.test(after) ||
          (!stature && /^\s+(?:carried|distributed|spread)\b/i.test(after))))
    )
      possible.set(value, metric);
  }
  const values = explicit.size ? explicit : possible;
  if (values.size === 1) return values.keys().next().value;
  // Dual-unit descriptions normally round one of the figures, e.g.
  // "125 lb (56.7 kg)". Prefer the metric reading only when they agree.
  if (values.size === 2) {
    const [a, b] = Array.from(values);
    if (a && b && a[1] !== b[1] && Math.abs(a[0] - b[0]) <= (stature ? 1 : 0.5))
      return a[1] ? a[0] : b[0];
  }
  return undefined;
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

/** A cup letter alone is ambiguous. Use the same band estimate for parsing and display. */
export const estimatedBand = (bmi: number): number =>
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

function sizedCup(words: string, letter: string, band: number, uk: boolean, banded = false) {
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
  if (index < 0 || words.length > 480) return undefined;
  const step = index + cup.length - base.length;
  const euLetter = CUPS[step];
  // The cast stores EU sizes. Only convert a band when the card states one.
  const eu = !euLetter
    ? words
    : banded
      ? `EU ${Math.round(band / 5) * 5}${euLetter}`
      : `EU ${euLetter} cup`;
  return { ml: cupVolume(step, band), words, eu };
}

/** Search free-form build descriptions only for a plausible band AND cup.
 * Ignore units, decades like "30s", and adjectives after a measurement
 * such as "90-60-90 V-shaped back". A sizing system or cup suffix is explicit. */
function bandedBust(text: string) {
  for (const match of text.matchAll(BANDED_CUP)) {
    const [words, region, digits, separator, letter, unit] = match;
    if (!letter || noncurrent(text, match.index)) continue;
    const number = Number(digits);
    const inches = number >= 26 && number <= 56 && number % 2 === 0;
    if (!inches && !(number >= 55 && number <= 130 && number % 5 === 0)) continue;
    if (
      !region &&
      !unit &&
      (/^\s*(?:tights|stockings|hosiery|pantyhose|denier|fabric|jacket|trousers|jeans)\b/i.test(
        text.slice(match.index + words.length),
      ) ||
        /^(?:g|mm|[l-z])$/.test(letter) ||
        (separator === " " && letter.length === 1 && letter !== letter.toUpperCase()) ||
        /^-(?!(?:sized?|breasted|chested|busted)\b)[a-z]/i.test(
          text.slice(match.index + words.length),
        ))
    )
      continue;
    const band = inches ? number * 2.54 - 10 : number;
    return sizedCup(words, letter, band, region ? region.toUpperCase() === "UK" : inches, true);
  }
  return undefined;
}

/** A stated cup size as the card writes it, with its millilitres on each side. */
export function readBust(
  text: string,
  usualBand: number,
  scope: "field" | "prose" = "field",
): { ml: number; words: string; eu: string } | undefined {
  return currentReading(text, (source) => readCup(source, usualBand, scope));
}

function readCup(text: string, usualBand: number, scope: "field" | "prose") {
  const banded = bandedBust(text);
  if (banded) return banded;
  for (const match of text.matchAll(CUP_SIZE)) {
    if (noncurrent(text, match.index)) continue;
    const [words, region, before, after] = match;
    const letter = before ?? after;
    // "out of a cup" and "cup a handful" are ordinary prose.
    if (!letter || (letter === "a" && !region && !/cup size|-/i.test(words))) continue;
    if (scope === "prose" && /^a cup$/i.test(words) && /\ba cup of\b/i.test(text)) continue;
    return sizedCup(words, letter, usualBand, region?.toUpperCase() === "UK");
  }
  // In prose, an unbanded double letter needs an explicit owner.
  // Don't convert initials or a millimetre unit elsewhere on the card.
  if (scope === "prose") {
    for (const match of text.matchAll(FREE_CUP)) {
      const [words, letter] = match;
      if (!letter || letter === "mm" || noncurrent(text, match.index)) continue;
      const before = text.slice(Math.max(0, match.index - 40), match.index);
      const after = text.slice(match.index + words.length, match.index + words.length + 36);
      if (
        /\b(?:breasts?|bust|bra size)\s*(?::|=|are|is|size)?\s+$/i.test(before) ||
        /^(?:[- ]sized?)?\s+(?:breasts?|bust|bra)\b/i.test(after)
      )
        return sizedCup(words, letter, usualBand, true);
    }
    return undefined;
  }
  const leading = LEADING_CUP.exec(text.trim());
  // "a breast" is an article. Keep looking for a size in the rest of the description.
  if (leading?.[2] && (leading[1] || !/^a\s+(?:breasts?|bust|boobs?|tits?)\b/i.test(text.trim()))) {
    return sizedCup(leading[0], leading[2], usualBand, leading[1]?.toUpperCase() === "UK");
  }
  // "large GGs", "size GG" and "double G" are common without a cup suffix.
  for (const match of text.matchAll(FREE_CUP)) {
    const [words, letter] = match;
    if (letter && letter !== "mm" && !noncurrent(text, match.index))
      return sizedCup(words, letter, usualBand, true);
  }
  return undefined;
}

const GIRTHS = new RegExp(
  String.raw`\b(?!\d{4}[-/]\d{2}[-/]\d{2}\b)(\d{2,}(?:[.,]\d+)?) ?${CUP}? ?[-–/] ?(\d{2,3}(?:[.,]\d+)?) ?[-–/] ?(\d{2,3}(?:[.,]\d+)?)(?: ?(?:in )?(cm\b|centimet)| ?(in\b|inch|"|”|″)|(?!\d))`,
  "dgi",
);

const TAPE_PART = `(under[- ]?bust|rib[- ]?cage|(?:over[- ]?)?bust|chest|waist(?:line)?|hips?)`;
const TAPE_LENGTH =
  /\b(\d{2,}(?:[.,]\d+)?)\s*[- ]?(cm\b(?!³)|centimet(?:er|re)s?\b|in(?:ch(?:es)?)?\b|["”″])/gi;
const TAPE_LINK = String.raw`(?:[\s:=,]+(?:girth|circumference|measurement|is|are|now|currently|measur(?:es?|ing)|cinches|tapers|narrows|narrow|slim|small|wide|full|modest|just|at|around|of|to|roughly|nearly|near|about|approximately|approx\.?)){0,5}`;
const BEFORE_TAPE = new RegExp(String.raw`\b${TAPE_PART}\b${TAPE_LINK}[\s:=,~]+$`, "i");
const AFTER_TAPE = new RegExp(
  String.raw`^\s*(?:(?:at|around)\s+(?:(?:the|her|his|their)\s+)?)?${TAPE_PART}\b`,
  "i",
);

type GirthKey = "waist" | "hips" | "underbust" | "bustGirth";
type Tape = { key: GirthKey; cm: number; scale: number; at: number; number: string };

function tapeKey(part: string): GirthKey {
  if (/^waist/i.test(part)) return "waist";
  if (/^hip/i.test(part)) return "hips";
  if (/^(?:under|rib)/i.test(part)) return "underbust";
  return "bustGirth";
}

/** Keep the number's position so a cast read can correct it in place,
 * without touching the unit, labels, qualifiers or neighbouring features. */
function* tapes(text: string): Generator<Tape> {
  // Consume each label once. In "narrow ribcage, 62 cm waist, 94 cm hips"
  // the comma separates the previous feature from the next measurement.
  let start = 0;
  for (const match of text.matchAll(TAPE_LENGTH)) {
    const [words, value, unit] = match;
    if (!value || !unit) continue;
    const prefix = BEFORE_TAPE.exec(text.slice(Math.max(start, match.index - 80), match.index));
    const end = match.index + words.length;
    const suffix = AFTER_TAPE.exec(text.slice(end, end + 45));
    const useSuffix = suffix && (!prefix || prefix[0].includes(","));
    const part = useSuffix ? suffix[1] : prefix?.[1];
    if (!part || noncurrent(text, match.index)) continue;
    start = end + (useSuffix ? suffix[0].length : 0);
    const tail = text.slice(start, start + 45);
    // A comma alone separates traits. "Wide hips, 155 cm, 45 kg" gives
    // stature and mass, not a second use for the same length.
    if (
      !useSuffix &&
      prefix?.[0].includes(",") &&
      !/[:=]\s*$|\b(?:at|around|circumference|girth|measur\w*)\s*$/i.test(prefix[0]) &&
      !/^\s+(?:round|around|in circumference)\b/i.test(tail)
    )
      continue;
    if (/^\s+(?:wider|narrower|smaller|larger|across|wide|long|tall|below|above)\b/i.test(tail))
      continue;
    const scale = /^c/i.test(unit) ? 1 : 2.54;
    const cm = real(value) * scale;
    if (!Number.isFinite(cm)) continue;
    yield { key: tapeKey(part), cm, scale, at: match.index, number: value };
    // In a list like "waist 62 cm; hips 93;" the first unit applies to both.
    const next =
      /^\s*[,;]\s*(waist|hips?)\s*[:=]?\s*(\d{2,3}(?:[.,]\d+)?)(?=\s*(?:[,;.](?!\d)|$))/i.exec(
        tail,
      );
    if (next?.[1] && next[2])
      yield {
        key: tapeKey(next[1]),
        cm: real(next[2]) * scale,
        scale,
        at: start + next[0].length - next[2].length,
        number: next[2],
      };
  }
  const match = Array.from(text.matchAll(GIRTHS)).find(
    (item) => real(item[3]) >= 12 && real(item[4]) >= 20 && !noncurrent(text, item.index),
  );
  if (!match) return;
  const metric = match[5] !== undefined || (match[6] === undefined && real(match[3]) >= 50);
  const scale = metric ? 1 : 2.54;
  for (const [i, key] of [
    [1, "bustGirth"],
    [3, "waist"],
    [4, "hips"],
  ] as const) {
    // A band in "34DD-25-36" isn't a measurement around the fullest point.
    if (i === 1 && match[2]) continue;
    const number = match[i];
    const at = match.indices?.[i]?.[0];
    const cm = real(number) * scale;
    if (number && at !== undefined && Number.isFinite(cm)) yield { key, cm, scale, at, number };
  }
}

/** Resolve each independently so a single named measurement never invents its neighbour. */
function readGirths(text: string) {
  const values: Partial<Record<GirthKey, number>> = {};
  for (const { key, cm, at } of tapes(text)) {
    if (
      values[key] === undefined ||
      /\b(?:now|currently|today|presently)\b[^;.!?\n]*$/i.test(
        text.slice(Math.max(0, at - 120), at),
      )
    )
      values[key] = cm;
  }
  return { ...values, bustGirth: values.bustGirth ?? null };
}

function correctGirths(text: string, stated: ReturnType<typeof readGirths>): string {
  let result = text;
  const readings = Array.from(tapes(text)).sort((a, b) => b.at - a.at);
  let previous = text.length;
  for (const { key, cm, scale, at, number } of readings) {
    if (at === previous) continue;
    previous = at;
    const target = stated[key];
    if (target == null || Math.abs(target - cm) < 0.01) continue;
    const replacement = Number((target / scale).toFixed(2));
    result = result.slice(0, at) + replacement + result.slice(at + number.length);
  }
  return result;
}

export function heldGirths(waist?: number, hips?: number): FigureSpec["girths"] {
  if (waist === undefined && hips === undefined) return null;
  const w = waist === undefined ? undefined : clamp(waist, FIGURE_RANGE.waist);
  const h = hips === undefined ? undefined : clamp(hips, FIGURE_RANGE.hips);
  return {
    ...(w === undefined ? {} : { waist: w }),
    ...(h === undefined ? {} : { hips: h }),
    exact: w === waist && h === hips,
  };
}

// Output rates and milk quantities can appear beside a cup or a volume.
const MILK_OR_RATE =
  /^\s*(?:(?:of\s+)?(?:breast\s*)?milk|daily|hourly|weekly|(?:\/\s*|(?:per|an?)\s+)?(?:day|week|hour|hr|24\s*h(?:rs?|ours?)?))\b/i;

/** A change describes the destination. A comparison can also follow it. */
export function currentMeasurements(text: string) {
  return text
    .replace(/\b(?:(?:going|went) )?from\b[^;!?]*?\bto\s+/i, "to ")
    .replace(/\b(?:up|down) from\b[^,;]+/i, "");
}

interface Amount {
  ml: number;
  words: string;
  qualifier: string;
  each: boolean;
  total: boolean;
}

/** Model volume is the bilateral mean, before the independent asymmetry split. */
function perSide(volumes: Amount[], text: string) {
  const match =
    volumes.find((volume) => volume.each) ?? volumes.find((volume) => volume.total) ?? volumes[0];
  if (!match) return;
  const both =
    !match.each &&
    (match.total ||
      (volumes.length === 1 && /\b(?:total|combined|both breasts together)\b/i.test(text)));
  const count = both ? 2 : 1;
  return { ml: match.ml / count, words: match.words, qualifier: match.qualifier, count };
}

const IMPLANT_DOSE = new RegExp(
  String.raw`^\s+(?:of )?(?:${IMPLANT_KIND}\s+){0,3}implants?\b`,
  "i",
);
const SINGLE_IMPLANT = new RegExp(String.raw`\b(?:${IMPLANT_KIND}\s+){0,3}implant\b`, "i");
const IMPLANT_SIDE = new RegExp(
  String.raw`\b(left|right)\s+(?:(?:augmented|${IMPLANT_KIND}|\d+\s*(?:cc|ml))\s+){0,3}(?:breast|boob|implant)\b`,
  "i",
);
interface SideImplant {
  ml: number | undefined;
  description: string;
}

function* chestStatements(text: string) {
  for (const raw of physicalStatements(text)) {
    const clause = currentMeasurements(raw);
    if (/\b(?:implant|augmented|augmentation)\b/i.test(clause) && IMPLANT_SIDE.test(clause))
      yield* chestPhrases(clause);
    else yield clause;
  }
}
const SIDE_BEFORE_AMOUNT =
  /\b(left|right)\s+(?:breast|boob)(?:\s+volume)?\s*[:=]?\s*(?:(?:is|measures|of|about|at)\s+){0,2}$/i;

function clauseVolumes(text: string, augmented: boolean | undefined) {
  // Keep the qualifier with its own amount, in either order. A bare
  // "350 mL" can be followed by "(700 mL total)" or vice versa.
  const volumes: Amount[] = [];
  const implants: Amount[] = [];
  const sides: { left?: number; right?: number } = {};
  for (const match of text.matchAll(
    /(?<!\w)((?:\d{1,3}(?:[, \u00a0\u202f]\d{3})+|\d+)(?:[.,]\d+)?|[.,]\d+)\s*(ml|cc|cm³|millilit(?:re|er)s?|lit(?:re|er)s?|l)(?!\w)(?:\s*(?:(each|per (?:breast|side))|((?:in )?total|combined|both breasts together))\b)?/gi,
  )) {
    const [words, amount, unit, each, total] = match;
    if (!amount || !unit || noncurrent(text, match.index)) continue;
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
    if (!Number.isFinite(ml)) continue;
    // Keep an implant dose separate from the final volume, even in one
    // sentence. "350 cc implants, final volume 650 mL each" states both.
    const before = text.slice(Math.max(0, match.index - 85), match.index);
    const attached = IMPLANT_DOSE.test(suffix);
    if (attached && !augmented) continue;
    const dose =
      augmented &&
      (attached ||
        /\b(?:implants?|augmentation|boob job)\s*[,(:=]?\s*(?:(?:of|with|using|are|were|by|about|adding|adds?|size|volume)\s+){0,2}$/i.test(
          before,
        ) ||
        (implants.length > 0 &&
          !!total &&
          !/\b(?:final|resulting) (?:breast )?volume\b/i.test(before)));
    const qualifier = words.slice(words.indexOf(unit) + unit.length);
    if (!dose && !each && !total && ml <= FIGURE_RANGE.breast[1]) {
      const owner = SIDE_BEFORE_AMOUNT.exec(before)?.[1]?.toLowerCase();
      if (owner === "left" || owner === "right") sides[owner] = ml;
    }
    (dose ? implants : volumes).push({ ml, words, qualifier, each: !!each, total: !!total });
  }
  return {
    volume: perSide(volumes, implants.length ? "" : text),
    implant: perSide(implants, volumes.length ? "" : text),
    sides,
  };
}

/** A raw appearance can also describe a drink or a container. Only consider
 * volumes attached to the chest or implants, in the same short clause. */
export function breastVolumes(text: string, scope: "field" | "prose" = "prose") {
  let volumeMatch: ReturnType<typeof perSide>;
  let implantMatch: ReturnType<typeof perSide>;
  let left: number | undefined;
  let right: number | undefined;
  let augmented: boolean | undefined;
  const implants: Partial<Record<"left" | "right", SideImplant | null>> = {};
  for (const clause of chestStatements(text)) {
    const status = implantStatus(clause);
    const side =
      status !== undefined &&
      !/\b(?:implants|bilateral(?:ly)?|both|each|per (?:breast|side))\b/i.test(clause)
        ? IMPLANT_SIDE.exec(clause)?.[1]?.toLowerCase()
        : undefined;
    if (status !== undefined && !side) augmented = status;
    if (status === false) {
      if (side === "left" || side === "right") {
        // A named removal leaves the other side of a previous pair intact.
        if (augmented && implants.left === undefined && implants.right === undefined)
          implants[side === "left" ? "right" : "left"] = {
            ml: implantMatch?.ml,
            description: "implant",
          };
        implants[side] = null;
      } else {
        delete implants.left;
        delete implants.right;
        implantMatch = undefined;
      }
    }
    const size =
      /\b(?:breasts?|bust|boobs?)\b/i.test(clause) ||
      ((augmented || implants.left || implants.right) &&
        /\b(?:final|resulting) volume\b/i.test(clause));
    if (scope === "prose" && !status && !size) continue;
    if (scope === "prose" && /\b(?:bottle|drink|output|water|cup of|holds?)\b/i.test(clause))
      continue;
    const amounts = clauseVolumes(clause, status);
    left ??= amounts.sides.left;
    right ??= amounts.sides.right;
    volumeMatch ??= amounts.volume;
    if (status && (side === "left" || side === "right")) {
      implants[side] = {
        ml: amounts.implant?.ml,
        description: SINGLE_IMPLANT.exec(clause)?.[0].replace(/^breast /i, "") ?? "augmented",
      };
    } else if (amounts.implant) implantMatch = amounts.implant;
  }
  const pair = left !== undefined && right !== undefined ? { left, right } : undefined;
  const sideImplants =
    implants.left !== undefined || implants.right !== undefined ? implants : undefined;
  return {
    volume: pair ? (pair.left + pair.right) / 2 : volumeMatch?.ml,
    // Neither individual measurement is an editable phrase for the mean.
    volumeMatch: pair ? undefined : volumeMatch,
    pair,
    // A flat summary of a named implant is not a second procedure.
    implantMl: sideImplants ? undefined : implantMatch?.ml,
    implantMatch: sideImplants ? undefined : implantMatch,
    sideImplants,
    augmented: sideImplants ? undefined : augmented,
  };
}

/** One unit conversion shared by cast ingestion and the renderer. These
 * values stay in physical units before any restriction to the model's range. */
export function cardMeasurements(appearance: string, scope: "field" | "prose" = "prose") {
  return {
    height: currentReading(appearance, (text) => bodyMeasure(text, true)),
    weight: currentReading(appearance, (text) => bodyMeasure(text, false)),
    ...readGirths(appearance),
    ...breastVolumes(appearance, scope),
  };
}

/** Keep the same canonical field text in freshly read and older sheets.
 * Only explicit observations enter the cast. Estimates belong to the fit. */
export function readAppearance(sheet: FigureSubject["anchor"], appearance: string) {
  const stated = cardMeasurements(appearance);
  const cues = appearanceCues(appearance).filter(
    ({ noun }) => stated.augmented || !/implants?$/.test(noun),
  );
  if (!appearance) return { anchor: sheet, cues, stated };
  const anchor = { ...sheet };
  for (const field of ["height", "weight"] as const) {
    const value = stated[field];
    if (value === undefined) continue;
    const next = correctBodyMeasure(anchor[field], value, field);
    if (next.length <= castFieldLimit(field)) anchor[field] = next;
  }
  const add = (field: "build" | "breasts", detail: string) => {
    const next = anchor[field] ? `${anchor[field]}, ${detail}` : detail;
    if (next.length <= castFieldLimit(field)) anchor[field] = next;
  };
  for (const field of ["build", "breasts"] as const) {
    const next = correctGirths(anchor[field], stated);
    if (next.length <= castFieldLimit(field)) anchor[field] = next;
  }
  const existing = readGirths(`${anchor.build}. ${anchor.breasts}`);
  for (const key of ["waist", "hips", "bustGirth", "underbust"] as const) {
    const value = stated[key];
    if (value == null || existing[key] != null) continue;
    const chest = key === "bustGirth" || key === "underbust";
    if (chest && anchor.gender === "male") continue;
    const label = key === "bustGirth" ? "bust" : key;
    add(chest ? "breasts" : "build", `${label} ${Number(value.toFixed(2))}cm`);
  }
  const condition = readPregnancy(appearance, anchor.gender);
  const priorStage = readPregnancy(anchor.build, anchor.gender);
  if (condition && priorStage === undefined) add("build", condition.label);
  else if (
    condition !== undefined &&
    priorStage &&
    (!condition ||
      (!("unspecified" in condition.stage) && priorStage.stage.weeks !== condition.stage.weeks))
  ) {
    // Replace just a matching stage phrase. An estimated week from a
    // month or trimester must never become an exact week in the sheet.
    const build = anchor.build.replace(
      /\b(?:(?:\d{1,2}|[a-z]+(?:-[a-z]+)?)[- ](?:weeks?|months?) )?pregnant\b|\b(?:first|second|third|1st|2nd|3rd) trimester\b/gi,
      (phrase) =>
        digits(phrase.toLowerCase()).replace(/(\d)-/, "$1 ") === priorStage.label
          ? (condition?.label ?? "not pregnant")
          : phrase,
    );
    if (build.length <= castFieldLimit("build")) anchor.build = build;
  }
  const size = anchor.gender === "male" ? undefined : readBust(appearance, 75, "prose");
  const previous = readBust(anchor.breasts, 75);
  if (size && !previous) add("breasts", size.eu);
  else if (size && previous && size.eu !== previous.eu) {
    const next = anchor.breasts.replace(previous.words, size.eu);
    if (next.length <= castFieldLimit("breasts")) anchor.breasts = next;
  }
  if (
    anchor.gender !== "male" &&
    (stated.augmented || stated.sideImplants || stated.volume !== undefined)
  ) {
    const prior = breastVolumes(anchor.breasts, "field");
    // A previous summary can have lost the word "implant". Restore the
    // qualifier rather than preserving the dose as a second, false total.
    const dose = stated.implantMl;
    const mislabeled =
      dose !== undefined &&
      prior.implantMl === undefined &&
      prior.volume === dose &&
      prior.volumeMatch?.words;
    // Replace a conflicting quantity in its own role. Preserve side/total
    // qualifiers, shape and other details, and leave ambiguous repeats alone.
    const correct = (match: ReturnType<typeof perSide>, value: number | undefined) => {
      if (!match || value === undefined || match.ml === value) return;
      const { words, count, qualifier } = match;
      if (anchor.breasts.indexOf(words) !== anchor.breasts.lastIndexOf(words)) return;
      const next = anchor.breasts.replace(words, `${value * count} mL${qualifier}`);
      if (next.length <= castFieldLimit("breasts")) anchor.breasts = next;
    };
    correct(prior.implantMatch, dose);
    if (!mislabeled && !stated.pair) correct(prior.volumeMatch, stated.volume);
    for (const side of ["left", "right"] as const) {
      const implant = stated.sideImplants?.[side];
      if (!implant || prior.sideImplants?.[side]) continue;
      const amount = implant.ml === undefined ? "" : `${implant.ml} mL `;
      const detail = `${side} breast ${amount}${implant.description}`;
      // Older cast readings could expand a single implant to a pair.
      // Correct that generated label in place, preserving the rest.
      const former =
        prior.implantMl === undefined
          ? "breast augmentation"
          : `${prior.implantMl} mL implants per side`;
      const revised = anchor.breasts.replace(former, detail);
      if (revised !== anchor.breasts && revised.length <= castFieldLimit("breasts"))
        anchor.breasts = revised;
      else add("breasts", detail);
    }
    if (dose !== undefined && prior.implantMl === undefined) {
      const detail = `${dose} mL implants per side`;
      if (mislabeled) {
        const next = anchor.breasts.replace(mislabeled, detail);
        if (next.length <= castFieldLimit("breasts")) anchor.breasts = next;
      } else add("breasts", detail);
    } else if (stated.augmented && prior.augmented === undefined)
      add("breasts", "breast augmentation");
    if (stated.pair && !prior.pair)
      add("breasts", `left breast ${stated.pair.left} mL, right breast ${stated.pair.right} mL`);
    else if (stated.volume !== undefined && (prior.volume === undefined || mislabeled))
      add("breasts", `${stated.augmented ? "final volume " : ""}${stated.volume} mL per side`);
  }
  return { anchor: withAppearanceCues(anchor, cues), cues, stated };
}

/** Older extractions clipped values at these limits. Recover a larger
 * measurement only when the matching sheet still states it explicitly. */
export function restoreClippedMeasurements(
  anchor: Pick<FigureSubject["anchor"], "build" | "breasts">,
  saved: FigureExtractSubject,
): FigureExtractSubject {
  const restored = { ...saved };
  if ((saved.statedBreastMl ?? saved.breastMl) === 1600) {
    const ml = breastVolumes(anchor.breasts, "field").volume;
    if (ml !== undefined && ml > 1600) {
      restored.statedBreastMl = Math.min(ml, FIGURE_RANGE.breast[1]);
      delete restored.breastMl;
    }
  }
  if (saved.bustCm === 165) {
    const { bustGirth } = readGirths(`${anchor.build} ${anchor.breasts}`);
    if (bustGirth !== null && bustGirth > 165)
      restored.bustCm = clamp(bustGirth, FIGURE_RANGE.bustGirth);
  }
  return restored;
}

// Keep "no breast implants" and "no breast surgery" out of the size vocabulary.
const FLAT_CHEST = /\b(?:flat[- ]?chest(?:ed)?|no\s+(?:breasts|breast\s+tissue)|breastless)\b/i;

function resolvedTapes(
  anchor: Pick<FigureSubject["anchor"], "build" | "breasts" | "ass">,
  card: ReturnType<typeof cardMeasurements>,
  extracted: Measurements | undefined,
) {
  const local = readGirths(`${anchor.build} ${anchor.breasts}. ${anchor.ass}`);
  const waistCm = card.waist ?? extracted?.waistCm ?? local.waist;
  const hipsCm = card.hips ?? extracted?.hipsCm ?? local.hips;
  const bust = card.bustGirth ?? extracted?.bustCm ?? local.bustGirth;
  const under = card.underbust ?? extracted?.underbustCm ?? local.underbust;
  const bustGirth = bust === null ? null : clamp(bust, FIGURE_RANGE.bustGirth);
  const underbust = under === undefined ? undefined : clamp(under, FIGURE_RANGE.underbustGirth);
  return { waistCm, hipsCm, bustGirth, underbust };
}

/** A goal or past weight does not establish a current body mass index. */
function statedBmi(text: string) {
  for (const match of text.matchAll(
    /\b(?:bmi|body mass index)\s*(?:[:=]|is|of)?\s*(\d{2}(?:[.,]\d+)?)\b/gi,
  )) {
    const before = text.slice(Math.max(0, match.index - 40), match.index);
    if (
      /\b(?:target|goal|ideal|former|previous|old|desired|not|below|above)\b[^.;\n]*$/i.test(before)
    )
      continue;
    const value = real(match[1]);
    if (value >= FIGURE_RANGE.bmi[0] && value <= FIGURE_RANGE.bmi[1]) return value;
  }
  return undefined;
}

/** Resolve local and extracted measurements together, using the final body size.
 * Prefer literal measurements and cup labels to a model's inferred millilitres.
 */
function readMeasurements(
  anchor: Pick<FigureSubject["anchor"], "build" | "breasts">,
  bmi: number,
  typicalChest: number,
  extracted: Measurements | undefined,
  appearance: string,
  card: ReturnType<typeof cardMeasurements>,
  tapes: ReturnType<typeof resolvedTapes>,
) {
  const { bustGirth, underbust } = tapes;
  const band = underbust === undefined ? estimatedBand(bmi) : Math.round(underbust / 5) * 5;
  const text = withoutNippleClauses(groupNippleModifiers(anchor.breasts))
    .replace(LOCAL_BREAST_POLE_PHRASE, " ")
    .replace(NEGATED_BUILD_DESC, " ");
  // The cast reader converts sizes to EU cups and can round measurements.
  // Use the original card first for each field. Legacy breastMl could be
  // guessed, so it only applies when no literal volume or cup is available.
  const local = breastVolumes(anchor.breasts, "field");
  const implants =
    card.augmented === undefined ? (card.sideImplants ?? local.sideImplants) : undefined;
  const active = implants?.left || implants?.right;
  const augmented = implants ? (active ? undefined : false) : (card.augmented ?? local.augmented);
  const implantMl = implants ? undefined : (card.implantMl ?? local.implantMl);
  // Older summaries and extractions can mistake the implant for the
  // completed size. Preserve a genuinely independent final measurement.
  const finalVolume = (ml?: number) =>
    ml === implantMl || ml === implants?.left?.ml || ml === implants?.right?.ml ? undefined : ml;
  const pair = card.volume === undefined ? local.pair : card.pair;
  const volume =
    card.volume ??
    (pair && local.volume) ??
    finalVolume(extracted?.statedBreastMl) ??
    finalVolume(local.volume);
  const cup =
    readBust(appearance, band, "prose") ??
    (extracted?.cupSize ? readBust(extracted.cupSize, band) : undefined) ??
    readBust(anchor.breasts, band) ??
    bandedBust(anchor.build);
  const flat = FLAT_CHEST.test(text);
  // An implant does not erase the described result. When a tape or
  // implant dose is given, keep it ahead of qualitative size estimates.
  const inferred =
    active || (augmented && (bustGirth !== null || implantMl !== undefined))
      ? undefined
      : ((flat && !augmented ? 0 : extracted?.breastMl) ?? bustInWords(text));
  const raw =
    volume ??
    cup?.ml ??
    inferred ??
    estimatedVolume(bustGirth, underbust, bmi, typicalChest) +
      (augmented && bustGirth === null ? (implantMl ?? DEFAULT_IMPLANT_ML) : 0);
  // The smallest cup bounds estimates only. A literal volume can sit
  // anywhere between flat and that cup, just as it can in the editor.
  const baseMl =
    volume !== undefined || raw === 0
      ? clamp(raw, [0, FIGURE_RANGE.breast[1]])
      : clamp(raw, FIGURE_RANGE.breast);
  // A final volume, cup or tape already describes the result. Otherwise
  // add each implant to its named side and keep the bilateral mean editable.
  const addedMl = (implant?: SideImplant | null) =>
    implant ? Math.min(implant.ml ?? DEFAULT_IMPLANT_ML, FIGURE_RANGE.breast[1] - baseMl) : 0;
  const added =
    active && volume === undefined && !cup && bustGirth === null
      ? { baseMl, left: addedMl(implants.left), right: addedMl(implants.right) }
      : undefined;
  const breast = added ? baseMl + (added.left + added.right) / 2 : baseMl;
  const stated =
    volume !== undefined ? volume === breast : cup !== undefined || (flat && !augmented && !active);
  const label =
    breast === 0
      ? "Flat"
      : pair
        ? `Left ${pair.left} mL · right ${pair.right} mL`
        : volume !== undefined || (!added && cup === undefined && extracted?.breastMl !== undefined)
          ? `${breast} mL per side`
          : (cup?.words ?? cupOf(breast, band));
  return { breast, label, stated, augmented, pair, added, sideImplants: implants };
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

// A cast build may be in another language. It can support an extraction
// even without a local match. Labels, measurements and regional details
// alone carry no such evidence.
function unclassifiedFrame(phrase: string): boolean {
  if (
    /\d|\b(?:not|no|never|without|neither|unknown|unspecified|unclear|none|pregnan\w*|trimester|hair|skin|clothes|clothing|jacket|shoulders?|arms?|legs?|thighs?|waist|hips?|bust|breasts?|chest|belly|abdomen|stomach)\b/i.test(
      phrase,
    )
  )
    return false;
  const words = phrase.replace(
    /\b(?:an?|the|with|and|of|her|his|their|is|are|very|quite|rather|only|full|round|long[- ]legged|tall|short|tiny|leggy|height|weight|body|build|built|frame|figure|physique|woman|man|person|stated|provided|described|missing)\b/gi,
    " ",
  );
  return /\p{L}{3}/u.test(words);
}

/** Give "hips are wide" and "wide hips" the same owner. */
function partPhrases(text: string) {
  return text.replace(
    /\b(shoulders|waist|hips|thighs|legs|torso|arms|belly|tummy|stomach|abdomen|midriff|abs)(?::\s*|\s+)(?:(?:is|are|look|looks)\s+)?((?:(?:very|slightly|rather|quite)\s+)?[a-z-]+)\b/gi,
    (match, noun: string, word: string) => {
      const phrase = `${word} ${noun}`;
      return firstOf(phrase, PART_WORDS) ? phrase : match;
    },
  );
}

/**
 * What a build's words say together: the first to speak of a value in the text
 * sets it. What is said of one part ("a tiny waist", "thick muscular thighs",
 * "broad shoulders") is taken out first so it never skews global BMI, while
 * keeping its regional girth and proportion cues.
 */
function readBuild(text: string): Build {
  const parts: Build[] = [];
  const cleaned = partPhrases(
    withoutSeatDescriptions(stripNegatedBuild(bodyTerms(text)))
      .replace(/\b(?:breasts?|chest|bust)\b\s*(?::\s*|\s+(?:is|are)\s+)[a-z -]+/gi, " ")
      .replace(
        /\b(?:heavy|full|round|thick|soft|large|big|broad),\s*(?=[a-z-]+ (?:breasts?|chest|hips|thighs|legs|arms|shoulders)\b)/gi,
        "",
      ),
  );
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
      // Length and calibre are independent even when both modify "legs".
      if (/\blegs$/i.test(part)) {
        const thighs = firstOf(part.replace(/legs$/i, "thighs"), PART_WORDS)?.proportions?.thighs;
        if (thighs !== undefined)
          parts.push({ proportions: { thighs: clamp(thighs * degree(part), [-2, 2]) } });
      }
      if (said !== undefined) {
        const strength = degree(part);
        const scaled = { ...said };
        if (said.waist !== undefined) scaled.waist = said.waist * strength;
        if (said.hips !== undefined) scaled.hips = said.hips * strength;
        if (said.proportions)
          scaled.proportions = Object.fromEntries(
            Object.entries(said.proportions).map(([key, value]) => [
              key,
              clamp(value * strength, [-2, 2]),
            ]),
          );
        parts.push(scaled);
      }
      // Torso length sets leg balance. The remaining modifiers, such as
      // "muscular" or "V-shaped", still describe the build.
      if (/\btorso$/i.test(part))
        return part.replace(/\b(?:long|elongated|short|compact|torso)\b/gi, " ");
      const activity = firstOf(part, BUILD_WORDS)?.activity;
      if (activity !== undefined && activity > 2) parts.push({ activity });
      return " ";
    },
  );
  const description = whole.replace(
    /\b(?:low|little|very little|no|minimal|without|hardly any|barely any|not much|some|excess)?\s*(?:body[- ]fat|fat[- ]free|fat percentage)\b|\b(?:little|no|minimal|without|hardly any|barely any|not much|some) fat\b/gi,
    " ",
  );
  const wholeMatches = allInOrder(description, BUILD_WORDS);
  const shape = parts.filter((part) => part.waist !== undefined || part.hips !== undefined);
  const partProps = parts.filter((part) => part.proportions !== undefined);
  const trained = parts.filter((part) => !shape.includes(part) && !partProps.includes(part));
  const merged = Object.assign(
    {},
    ...[...shape, ...wholeMatches, ...trained].toReversed(),
  ) as Build;
  // Keep the most specific size in the stated direction. A phrase
  // like "soft, overweight" still contributes softness independently.
  for (const { sizeBmi } of wholeMatches) {
    if (sizeBmi === undefined || merged.sizeBmi === undefined) continue;
    if (merged.sizeBmi >= 25) merged.sizeBmi = Math.max(merged.sizeBmi, sizeBmi);
    else merged.sizeBmi = Math.min(merged.sizeBmi, sizeBmi);
  }
  if (
    merged.sizeBmi === undefined &&
    merged.bmi === undefined &&
    merged.widthBmi === undefined &&
    description.split(/[,;.\n]/).some(unclassifiedFrame)
  )
    merged.unclassified = true;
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
function readGroups(
  ethnicity: string,
  measured?: Measurements["groups"],
): {
  shares: Record<FigureGroup, number>;
  stated: boolean;
  origins: number;
} {
  const named = allOf(ethnicity, GROUP_WORDS);
  // "African American" and "Korean American" name where someone lives, not a second parent.
  const parents =
    /[a-z] ?-? ?american\b/i.test(ethnicity) && named.length > 1
      ? allOf(ethnicity.replace(/(?<!native )\bamericans?\b/gi, ""), GROUP_WORDS)
      : named;
  const shares = Object.fromEntries(FIGURE_GROUPS.map((group) => [group, 0])) as Record<
    FigureGroup,
    number
  >;
  if (measured) {
    const sum = FIGURE_GROUPS.reduce((total, key) => total + (measured[key] ?? 0), 0);
    if (sum > 0.01) {
      for (const key of FIGURE_GROUPS) shares[key] = (measured[key] ?? 0) / sum;
      return { shares, stated: true, origins: parents.length };
    }
  }
  for (const parent of parents) {
    for (const group of FIGURE_GROUPS) shares[group] += (parent[group] ?? 0) / parents.length;
  }
  if (parents.length === 0) shares.white = 1;
  return { shares, stated: parents.length > 0, origins: parents.length };
}

/** A small stable number from a name, so one person's open features never change between visits. */
export function figureSeed(name: string): number {
  let hash = 2166136261;
  for (const char of name.normalize("NFKC").toLowerCase()) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619);
  }
  return hash >>> 0;
}

/** Cast reads issue fresh entry IDs. The name is unique within a cast and
 * the card distinguishes namesakes. A saved seed then survives even a rename. */
export const figureSubjectSeed = (characterId: string, name: string): number =>
  figureSeed(`${characterId}:${castKey(name)}`);

/** The clauses of a description, so an adjective reaches only the noun beside it. */
const clauses = (text: string): string[] => text.split(/[,;.!?\r\n]|\b(?:and|with|but)\b/i);

/** How far an intensifier carries the word after it. */
const degree = (clause: string): number =>
  /\b(?:slightly|somewhat|a little|fairly)\b/i.test(clause)
    ? 0.5
    : /\b(?:very|extremely|remarkably|strikingly)\b/i.test(clause)
      ? 1.35
      : 1;

// Each clause has already been split at conjunctions and punctuation.
// A negation can cover a whole phrase, e.g. "no dark circles under the eyes".
const FACE_NEGATION = /\b(?:not|never|no|without|neither|nor|lacks?|free of|devoid of)\s+.*/i;
const FACE_OUTLINE =
  /^(?:an? +)?(?:oval|oblong|diamond|heart|pear|triangular|rectang(?:le|ular)|[a-z]+[- ]shaped)$/i;
const BODY_SITE =
  /\b(?:body|neck|collarbone|shoulders?|chest|breasts?|sternum|back|abdomen|stomach|belly|torso|navel|waist|hips?|thighs?|groin|buttocks?|butt|backside|ass|arse|bottom(?![- ]lips?\b)|rump|glutes?|genitals?|pubic|pussy|vulva|vagina|labia|penis|scrotum|(?:fore|upper )?arms?|wrists?|elbows?|hands?|fingers?|legs?|knees?|calves|calf|ankles?|feet|foot|toes?)\b/i;

// Approximate sites in the same template millimetres as a portrait mark.
// Positive x is the subject's left. Leave an unspecified cheek to the seed.
const MARK_SITES: readonly (readonly [RegExp, number, number])[] = [
  [/\bforehead\b/i, 19, 1640],
  [/\btemples?\b/i, 60, 1615],
  [/\bear[- ]?lobes?\b/i, 78, 1548],
  [/\bears?\b/i, 79, 1588],
  [/\b(?:eye)?brows?\b/i, 39, 1617],
  [/\blower (?:eye)?lids?\b/i, 33, 1597],
  [/\b(?:eye)?lids?\b/i, 33, 1608],
  [/\b(?:cheekbones?|eyes?)\b/i, 39, 1581],
  [/\b(?:nose|nostrils?)\b/i, 9, 1571],
  [/\bcheeks?\b/i, 43, 1560],
  [
    /\b(?:below|under|beneath) (?:(?:the|her|his|their) )?(?:(?:bottom|lower)[- ])?lip\b/i,
    14,
    1517,
  ],
  [/\b(?:above|over) (?:(?:the|her|his|their) )?(?:(?:top|upper)[- ])?lip\b/i, 16, 1547],
  [/\b(?:bottom|lower)[- ]lips?\b/i, 10, 1527],
  [/\b(?:top|upper)[- ]lips?\b/i, 10, 1539],
  [/\b(?:lips?|mouth)\b/i, 21, 1547],
  [/\bjaw(?:line)?\b/i, 43, 1520],
  [/\bchin\b/i, 10, 1501],
];

// Keep the site attached in "a mole, small and dark, above her lip".
const MARK_ADJECTIVE =
  /(?:small|tiny|large|big|dark|light|faint|faded|thin|short|long|round|flat|raised|pale|red|brown)/;
const MARK_ASIDE = new RegExp(
  String.raw`(${SKIN_MARK_NOUN.source}),[ \t]*${MARK_ADJECTIVE.source}(?:(?:,[ \t]*|[ \t]+and[ \t]+)${MARK_ADJECTIVE.source})?,[ \t]*(?=(?:above|below|under|over|on|by|near|beside|beneath|across|along)\b)`,
  "gi",
);
const facialClauses = (text: string) =>
  clauses(faceList(withoutDeniedMarks(text).replace(MARK_ASIDE, "$1 ")));

function facialMarks(
  anchor: FigureSubject["anchor"],
  appearance: string,
  traits: Partial<Record<FaceTrait, number>>,
  seed: number,
) {
  const sites: Pick<FigureSpec, "faceMark" | "faceScar"> = {};
  const source = (text: string, facial: boolean) => ({
    text,
    facial,
    current: facialClauses(text).filter((part) => !BODY_SITE.test(part)),
  });
  const sources = [
    source(appearance, false),
    source(anchor.face, true),
    source(anchor.eyes, true),
    source(anchor.skin, false),
  ];
  const blemish = /\b(?:acne|pimples?|blemish(?:es|ed)?)\b/i;
  if (
    sources.some(({ text }) => blemish.test(text)) &&
    !sources.some(({ current }) => current.some((part) => blemish.test(part)))
  )
    delete traits.blemishes;
  for (const [key, property, pattern] of [
    ["scar", "faceScar", /\b(?:scars?|scarred)\b/i],
    ["beautyMark", "faceMark", /\b(?:beauty (?:spot|mark)s?|moles?)\b/i],
  ] as const) {
    let mentioned = false;
    let found = false;
    let unlocated = false;
    for (const { text, facial, current } of sources) {
      if (pattern.test(text)) mentioned = true;
      for (const clause of current) {
        const match = pattern.exec(clause);
        if (!match) continue;
        const site = MARK_SITES.find(([where]) => where.test(clause));
        if (!site && !facial && !/\b(?:face|facial)\b/i.test(clause)) {
          // A bare "small mole" can corroborate an extracted facial mark.
          // Don't pick its location or let it hide a later named site.
          if (!clause.slice(match.index + match[0].length).trim()) unlocated = true;
          continue;
        }
        const side = /\bleft\b/i.test(clause) ? 1 : /\bright\b/i.test(clause) ? -1 : 0;
        if (site || side) {
          const sign = side || (seed & 1 ? 1 : -1);
          sites[property] = [sign * (site?.[1] ?? 43), site?.[2] ?? 1560];
        }
        traits[key] ??= 1.45 * degree(clause);
        found = true;
        break;
      }
      if (found) break;
    }
    // A body-only or negated mention can also mislead the model.
    if (mentioned && !found && !unlocated) delete traits[key];
  }
  return sites;
}

/** Give trailing qualifiers their subject. In "her jaw is strong but
 * narrow", read the final qualification first, as in "strong, narrow jaw". */
function bindPredicates(parts: string[]) {
  for (let i = 0; i + 1 < parts.length; i++) {
    const part = parts[i];
    if (!part || SKIN_MARK_NOUN.test(part) || BODY_SITE.test(part) || FACE_ITEM.test(part))
      continue;
    for (const { noun } of FACE_WORDS) {
      const match = noun.exec(part);
      if (!match || !describesFace(match[0], part.slice(match.index + match[0].length))) continue;
      const phrases = [part];
      while (phrases.length < 3) {
        const next = parts[i + 1];
        if (!next || !faceModifier(match[0], next)) break;
        i++;
        phrases.unshift(`${next} ${match[0]}`);
      }
      if (phrases.length > 1) parts.splice(i + 1 - phrases.length, phrases.length, ...phrases);
      break;
    }
  }
}

/** Look ahead at most two clauses, as in "long, narrow, upturned nose". */
function adjacentFeature(parts: string[], i: number): string {
  const next = parts[i + 1] ?? "";
  const last = parts[i + 2];
  // An outline before another loose adjective can belong to the same
  // object ("round, thin, wire-rimmed glasses"). Stop at a named feature.
  return last && (faceModifier(last, next) || (FACE_ITEM.test(last) && faceModifier("face", next)))
    ? `${next} ${last}`
    : next;
}

function readFace(anchor: FigureSubject["anchor"]): Partial<Record<FaceTrait, number>> {
  // A named jaw or chin is stronger evidence than the usual outline
  // implied by a face shape, whichever the card mentions first.
  const outline: Partial<Record<FaceTrait, number>> = {};
  const specific: typeof outline = {};
  const named = (part: string) => FACE_WORDS.some(({ noun }) => noun.test(part));
  const apply = (subject: string, clause: string, borrowed = false) => {
    for (const { noun, traits: measured } of FACE_WORDS) {
      if (!noun.test(subject)) continue;
      const traits = noun.test("face") ? outline : specific;
      for (const { trait, words } of measured) {
        const step = firstOf(clause, words);
        // In "small, full lips" small can narrow the mouth, but
        // the adjective beside the noun already describes fullness.
        if (step === undefined) continue;
        const nearer = borrowed ? firstOf(subject, words) : undefined;
        const strength = degree(clause);
        // Agreeing adjectives can still add intensity ("very full, pouty lips").
        if (nearer !== undefined && (nearer !== step || strength === 1 || degree(subject) !== 1))
          continue;
        traits[trait] ??= clamp(step * strength, [-2.5, 2.5]);
      }
    }
  };
  const read = (text: string, fallback = "") => {
    const parts = facialClauses(text)
      // Keep adjectives together on either side of an accessory, as in
      // "long, straight nose under his glasses" or "glasses on a narrow nose".
      .flatMap((part) =>
        FACE_ITEM.test(part)
          ? part.split(
              /\b(?:on|under|along|across|above|below|beneath|behind|over|through|around|by|wearing|framing|framed by|topped by)\b(?:\s+(?:her|his|their|the)\b)?/i,
            )
          : [part],
      )
      .map((part) => part.replace(FACE_NEGATION, "").trim());
    if (fallback === "face") bindPredicates(parts);
    for (const [i, part] of parts.entries()) {
      if (!part || BODY_SITE.test(part)) continue;
      // A feature can still name an accessory, as in "a small nose ring".
      if (FACE_ITEM.test(part)) {
        for (const { field, phrase } of appearanceCues(part))
          if (field === "face" || field === "eyes") apply(phrase, phrase);
        continue;
      }
      // In "a small mole above full lips" the size describes the mole.
      // Preserve the words at its location and place the mark separately.
      const mark = SKIN_MARK_NOUN.exec(part);
      const clause = mark && !named(part.slice(0, mark.index)) ? part.slice(mark.index) : part;
      const explicit = named(clause);
      let subject = explicit ? clause : fallback;
      let borrowed = false;
      if (!explicit && fallback === "face") {
        const adjacent = adjacentFeature(parts, i);
        if (FACE_ITEM.test(adjacent)) continue;
        if (
          adjacent &&
          !BODY_SITE.test(adjacent) &&
          !SKIN_MARK_NOUN.test(adjacent) &&
          faceModifier(adjacent, clause)
        ) {
          subject = adjacent;
          borrowed = true;
        } else if (!FACE_OUTLINE.test(clause)) {
          // A bare outline can precede a feature list, but "round,
          // wire-rimmed glasses" names an object outside that list.
          const next = parts[i + 1];
          if (parts.length === 1) {
            if (!faceModifier("face", clause)) continue;
          } else if (
            !/^(?:round|square)$/i.test(clause) ||
            (next &&
              !named(adjacent) &&
              !SKIN_MARK_NOUN.test(adjacent) &&
              !faceModifier("face", next))
          )
            continue;
        }
      }
      apply(subject, clause, borrowed);
    }
  };
  for (const phrase of anchor.face.split(/[;.!?\r\n]|\bwith\b/i)) read(phrase, "face");
  read(anchor.skin, "skin");
  read(
    anchor.hair
      .split(/[,;.]/)
      .filter((part) => /\bhairline\b/i.test(part))
      .join(", "),
  );
  // The eyes' field often holds adjectives alone, as in "green, almond-shaped".
  read(anchor.eyes, "eyes");
  return { ...outline, ...specific };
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

const BEARD_COLOUR = "(?:dark|light|black|brown|gr[ae]y|white|red|ginger|blond|sandy)";
const BEARD_TRIM = "(?:short|trimmed|neat(?:ly groomed)?|(?:close[- ]?)?cropped|light)";
// A beard or goatee includes the upper lip. Prefer it over an isolated
// moustache whichever order a card lists them in.
const BEARDS: Words<FigureBeard> = [
  [
    /\b(?:stubble|stubbly|unshaven|five o'?clock shadow|scruff(?:y)?|(?:three|3)[- ]day beard)\b/i,
    "stubble",
  ],
  [/\b(?:goatee|van dyke)\b/i, "goatee"],
  [new RegExp(`\\b${BEARD_TRIM}(?: ${BEARD_COLOUR}){0,2} beard\\b`, "i"), "short"],
  [/\b(?:beard(?:ed)?)\b/i, "full"],
  [/\b(?:moustache|mustache)\b/i, "moustache"],
];

const FACIAL_HAIR =
  `(?:(?:visible|noticeable|full|thick|long|${BEARD_TRIM}) )?(?:${BEARD_COLOUR} ){0,2}` +
  "(?:beard|mou?stache|goatee|facial hair|stubble)\\b";
const DENIED_HAIR = new RegExp(
  "\\b(?:beardless\\b|(?:beard|facial hair)(?:[- ]free| (?:is )?shaved(?: off)?|\\s*[:=]\\s*(?:none|no|absent|shaved|(?:clean|smooth)[- ]?shaven))\\b|" +
    `shav(?:ed|es|ing)(?: off)? (?:(?:his|her|their|the) )?${FACIAL_HAIR}|` +
    `(?:no|without|neither|lacks?|free of|devoid of|doesn't have|does not have) (?:a |any )?(?:(?:sign|hint|trace) of )?${FACIAL_HAIR}` +
    `(?:(?:, *${FACIAL_HAIR})*,? +(?:or|nor|and) ${FACIAL_HAIR})?)`,
  "gi",
);
const otherGrooming = (text: string) =>
  BODY_SITE.test(text) ||
  /\b(?:head|scalp|armpits?|underarms?|balls|cock|testes|pubes|on the sides)\b|^\s*hair\s*:/i.test(
    text,
  );

function readBeard(text: string, hair = false): FigureBeard | undefined {
  let clean = false;
  let best: FigureBeard | undefined;
  for (const line of text.split(/[;!?\r\n]|\.(?!\d)/)) {
    // Keep the site across a comma in a labelled measurement or hair list.
    let ambiguous = hair;
    const present = line.replace(DENIED_HAIR, (denial: string, index: number) => {
      if (/\b(?:beard(?:less)?|facial hair|stubble)\b/i.test(denial) && !noncurrent(line, index))
        clean = true;
      return " ";
    });
    for (const raw of clauses(present)) {
      // Read a label such as "Beard: short" like the equivalent "short beard".
      const clause = raw.replace(/\b(?:beard|facial hair)\s*[:=]\s*(.+)/i, (_, label: string) =>
        /\bmou?stache\b/i.test(label) ? label : `${label} beard`,
      );
      const facial = /\b(?:face|chin|cheeks?|jaw(?:line)?|facial hair)\b/i.test(clause);
      if (facial) ambiguous = false;
      if (otherGrooming(clause)) ambiguous = true;
      // A specific style wins over a general absence, e.g. "no beard,
      // just a moustache". A shaved head says nothing about either.
      for (const [pattern, style] of BEARDS) {
        if (style === best) break;
        if (style === "stubble" && ambiguous && !facial) continue;
        const match = pattern.exec(clause);
        if (match && !noncurrent(clause, match.index)) {
          best = style;
          break;
        }
      }
      const shave = /\b(?:clean|smooth)[- ]?shaven\b/i.exec(clause);
      if (shave && !ambiguous && !noncurrent(clause, shave.index)) clean = true;
    }
  }
  return best ?? (clean ? "none" : undefined);
}

const HAIR_CLAUSE =
  /\b(?:hair|pubes|bush|patch|triangle|strip|runway|bikini[- ]?(?:trim(?:med)?|wax(?:ed|ing)?)|regrowth|regrowing|regrown|growing\s+(?:back|in)|(?:few|couple|several)\s+days['’]?\s+(?:of\s+)?growth|short\s+growth|stubble|stubbly|grooming|brazilian\s+(?:wax(?:ed|ing)?|bikini\s+wax|grooming|bare|smooth)|hollywood\s+wax|waxed|shaved|shaven)\b/i;
const SKIN_MARK_WORD = /\b(?:scars?|tattoos?|piercings?|moles?|birthmarks?)\b/i;
const EXPLICIT_HAIR_NOUN =
  /\b(?:hair|pubes|bush|patch|triangle|strip|runway|regrowth|stubble|grooming)\b/i;
const PUBIC_SCOPE_ANCHOR =
  /\b(?:pubic|pubes|bush|bikini[- ]?line|bikini\s+trim|landing\s+strip|brazilian\s+(?:wax(?:ed|ing)?|bikini\s+wax|grooming|bare|smooth)|hollywood\s+wax|mons(?:\s+pubis)?|pubic\s+mound|vulva|pussy|vagina|labia|crotch|groin|genitals?|penis|cock|scrotum)\b/i;
const NON_PUBIC_SCOPE_BREAK =
  /\b(?:neck|throat|nape|collarbone|beard|jaw|jawline|chin|mustache|moustache|goatee|sideburns?|head|scalp|skull|crown|forehead|temples?|face|facial|mouth|upper\s+lip|lower\s+lip|cheeks?|eyebrows?|brows?|eyelashes?|lashes?|ears?|nose|chest|pectorals?|breasts?|nipples?|sternum|legs?|thighs?|calves|shins?|knees?|ankles?|feet|foot|toes?|arms?|forearms?|wrists?|elbows?|hands?|fingers?|armpits?|underarms?|axilla|(?<!growing\s+)back|shoulders?|haircut|eyes?|lips?|nails?|teeth|torso|abdomen|belly|stomach|navel|waist|hips?|buttocks?|butt|ass|arse|glutes?|she|he|they)\b/i;
const GROOMING_CONTINUATION =
  /\b(?:regrowth|regrowing|regrown|growing\s+(?:back|in)|stubble|stubbly|prickly|(?:few|couple|several)\s+days['’]?\s+(?:of\s+)?growth|short\s+growth|sparse\s+regrowth|landing\s+strip|runway|strip|triangle|bikini[- ]?trim(?:med)?|bushy|untamed|overgrown|shaved|shaven|waxed|lasered|depilated|sugared|hairless|trimmed|cropped|manicured|unshaven|unshaved|untrimmed)\b/i;
const NON_HAIR_ANATOMY =
  /\b(?:skin|mons(?:\s+pubis)?|mound|groin|crotch|scars?|tattoos?|piercings?|moles?|birthmarks?|marks?|shaft|cock|penis|balls|scrotum|testes|lips|labia|vulva|clit|pussy|glans|head|tip|length|girth|size|inch(?:es)?|cm|placeholder)\b/i;

// Up to 3 generic modifier words (excluding clause/conjunction delimiters) so denied styles with
// arbitrary adjectives ("no visible stubble", "no neat landing strip", "not clean-shaven",
// "not thick pubic hair") strip cleanly while preserving bare "no pubic hair" / "no bush" for "none".
const NEGATED_WORD =
  "(?:(?!\\b(?:and|or|nor|but|with|now|instead|only|still|yet|not|no|never|without|neither|except|leaving|into)\\b)[a-z]+(?:-[a-z]+)?)";
const NEGATED_VERB =
  "(?:(?:have|has|had|keep|keeps|kept|wear|wears|grow|grows|sport|sports|leave|leaves)\\s+)?";
const NEGATED_PREFIX = `(?:(?:an?|the|any|some)\\s+)?(?:${NEGATED_WORD}\\s+){0,3}`;
const FULL_HAIR_PHRASE =
  "(?:full|thick|heavy|dense|lush|wild|untamed|unruly|overgrown|abundant)\\s+(?:pubic\\s+)?(?:bush|hair|pubes|patch)";
const OF_HAIR_SUFFIX = "(?:\\s+of\\s+(?:[a-z]+(?:-[a-z]+)?\\s+){0,3}(?:pubic\\s+)?(?:hair|pubes))?";
const NEGATED_TERM_CORE = `(?:(?:clean[- ]?|razor[- ]?)?shav(?:ed|en)|waxed|lasered|laser[- ]?removed|laser\\s+hair\\s+removal|bare|hairless|depilated|sugared|bald|trimmed|cropped|well[- ]?groomed|manicured|regrowing|regrown|growing\\s+(?:back|in)|stubbly|prickly|bushy|untamed|unruly|overgrown|very\\s+hairy|${FULL_HAIR_PHRASE}|landing\\s+strip|pubic\\s+mohawk|postage\\s+stamp|bikini[- ]?trim(?:med)?|bermuda\\s+(?:triangle|trim)|heart[- ]?shaped\\s+(?:(?:pubic\\s+)?(?:patch|bush|hair|pubes)|pubic)|brazilian(?:\\s+(?:wax(?:ed|ing)?|bikini\\s+wax|grooming))?|hollywood\\s+wax|triangle${OF_HAIR_SUFFIX}|strip${OF_HAIR_SUFFIX}|runway|stubble|regrowth|fuzz)`;
const NEGATED_INTO_SHAPE = `(?:\\s+into\\s+(?:(?:an?|the)\\s+)?(?:${NEGATED_WORD}\\s+){0,3}(?:landing\\s+strip|vertical\\s+strip|strip|runway|triangle|patch)${OF_HAIR_SUFFIX})?`;
const NEGATED_TERM_SINGLE = new RegExp(
  `^${NEGATED_PREFIX}${NEGATED_TERM_CORE}${NEGATED_INTO_SHAPE}\\b`,
  "i",
);
const NEGATED_STRIP_SINGLE = new RegExp(
  `^${NEGATED_PREFIX}(?:${NEGATED_TERM_CORE}|full|thick|heavy|dense|lush|wild|smooth|neat(?:ly)?|short|groomed|shaped|natural)${NEGATED_INTO_SHAPE}\\b`,
  "i",
);
const NEGATED_STYLE_SINGLE = new RegExp(
  `^${NEGATED_PREFIX}(?:stubble|regrowth|fuzz|(?:few|couple|several)\\s+days['’]?\\s+(?:of\\s+)?growth|short\\s+growth|${FULL_HAIR_PHRASE}|landing\\s+strip|pubic\\s+mohawk|postage\\s+stamp|vertical\\s+strip|strip${OF_HAIR_SUFFIX}|runway|triangle${OF_HAIR_SUFFIX}|bikini[- ]?trim|bermuda\\s+(?:triangle|trim)|brazilian(?:\\s+(?:wax(?:ing)?|bikini\\s+wax))?|hollywood\\s+wax|patch)\\b`,
  "i",
);
const NEGATED_OPEN = new RegExp(`\\b(?:not|never|no longer|neither)\\s+${NEGATED_VERB}`, "gi");
const NEGATED_NOUN_OPEN = /\b(?:no|without|zero|free\s+of|minus)\s+/gi;
const NEGATED_OR_CONJ = /^\s*,?\s+(?:or|nor)\s+/i;
const NEGATED_NOUN_CONJ = /^\s*,?\s+(?:or|nor|and)\s+/i;

/**
 * Strips negated grooming phrases and arbitrarily long comma-separated lists closed by `or`/`nor`
 * (or `and` for `no`/`without` nouns) using an advancing cursor in O(N) time. A comma list is
 * committed only when its closing conjunction matches, so `"not shaved, neatly trimmed"` removes
 * only `"not shaved"`.
 */
function stripNegatedLists(
  input: string,
  openRe: RegExp,
  termRe: RegExp,
  conjRe: RegExp,
): { text: string; matched: boolean } {
  let out = "";
  let emitFrom = 0;
  let scanFrom = 0;
  let matched = false;
  for (;;) {
    openRe.lastIndex = scanFrom;
    const open = openRe.exec(input);
    if (open === null) break;
    const start = open.index;
    const afterOpen = start + open[0].length;
    const first = termRe.exec(input.slice(afterOpen));
    if (first === null) {
      scanFrom = afterOpen;
      continue;
    }
    matched = true;
    let end = afterOpen + first[0].length;
    let probe = end;
    for (let step = 0; step < 32; step++) {
      const rest = input.slice(probe);
      const conj = conjRe.exec(rest);
      if (conj !== null) {
        const nextTerm = termRe.exec(rest.slice(conj[0].length));
        if (nextTerm !== null) {
          end = probe + conj[0].length + nextTerm[0].length;
          probe = end;
          continue;
        }
        break;
      }
      const comma = /^\s*,\s*/.exec(rest);
      if (comma !== null) {
        const nextTerm = termRe.exec(rest.slice(comma[0].length));
        if (nextTerm !== null) {
          probe += comma[0].length + nextTerm[0].length;
          continue;
        }
      }
      break;
    }
    out += `${input.slice(emitFrom, start)} `;
    emitFrom = end;
    scanFrom = end;
  }
  if (!matched) return { text: input, matched: false };
  return { text: out + input.slice(emitFrom), matched: true };
}

/** Splits text into sentences and then clauses, preserving pubic scope across adjoining grooming qualifiers. */
function scopedClauses(cleaned: string, requirePubicScope: boolean): string[] {
  if (!requirePubicScope) {
    return clauses(cleaned)
      .map((c) => c.trim())
      .filter((c) => c !== "");
  }
  const kept: string[] = [];
  for (const sentence of cleaned.split(/[.!?;\n]+/)) {
    const parts = clauses(sentence)
      .map((c) => c.trim())
      .filter((c) => c !== "");
    let inScope = false;
    for (const part of parts) {
      if (PUBIC_SCOPE_ANCHOR.test(part)) {
        kept.push(part);
        inScope = true;
      } else if (inScope) {
        if (NON_PUBIC_SCOPE_BREAK.test(part)) {
          inScope = false;
        } else if (GROOMING_CONTINUATION.test(part)) {
          kept.push(part);
        } else {
          inScope = false;
        }
      }
    }
  }
  return kept;
}

/**
 * Reads pubic grooming from the `genitals` field (and strictly pubic-scoped clauses of
 * `appearance` when `genitals` leaves grooming unstated) while stripping negated grooming
 * terms before matching positive keywords and scoping ambiguous adjectives to hair clauses.
 */
function readPubic(raw: string, appearance = ""): { pubic: FigurePubic; stated: boolean } {
  const classify = (
    input: string,
    requirePubicScope: boolean,
  ): { pubic: FigurePubic; stated: boolean } => {
    const text = input.trim();
    if (text === "") return { pubic: "natural", stated: false };

    // Expand common negative contractions (straight and curly apostrophes) before negation
    // detection and stripping so "isn't thick or dense" / "isn’t short" match identically to "is not".
    const normalized = text
      .replace(
        /\b(is|are|was|were|do|does|did|has|have|had|would|could|should)n['’]t\b/gi,
        "$1 not",
      )
      .replace(/\b(?:won|can|ain)['’]t\b/gi, "not")
      .replace(/\bcannot\b/gi, "can not");

    const hadUnambiguousNegation =
      !requirePubicScope &&
      (stripNegatedLists(normalized, NEGATED_OPEN, NEGATED_TERM_SINGLE, NEGATED_OR_CONJ).matched ||
        stripNegatedLists(normalized, NEGATED_NOUN_OPEN, NEGATED_STYLE_SINGLE, NEGATED_NOUN_CONJ)
          .matched);

    // Strip negated grooming phrases and coordinated lists ("not shaved or trimmed",
    // "not shaved into a triangle", "not shaved, waxed, trimmed, cropped, lasered or stubbly",
    // "Her pubic hair isn't thick or dense.") before positive classification, while preserving
    // "no pubic hair" / "no bush" for the bare "none" rule.
    const afterVerbs = stripNegatedLists(
      normalized,
      NEGATED_OPEN,
      NEGATED_STRIP_SINGLE,
      NEGATED_OR_CONJ,
    ).text;
    const cleaned = stripNegatedLists(
      afterVerbs,
      NEGATED_NOUN_OPEN,
      NEGATED_STYLE_SINGLE,
      NEGATED_NOUN_CONJ,
    ).text;
    const hadNegation = hadUnambiguousNegation;
    const list = scopedClauses(cleaned, requirePubicScope);
    if (list.length === 0) {
      return hadNegation ? { pubic: "natural", stated: true } : { pubic: "natural", stated: false };
    }

    const inspect = (
      subset: readonly string[],
      allowAmbiguous: boolean,
    ): FigurePubic | undefined => {
      if (subset.length === 0) return undefined;
      const any = (pattern: RegExp) => subset.some((clause) => pattern.test(clause));
      // 1. Slow regrowth / stubbly growth after waxing or shaving (wins across clauses over "waxed, growing back").
      if (
        any(
          /\b(?:regrowth|regrowing|regrown|growing\s+(?:back|in)|stubble|stubbly|prickly|(?:few|couple|several)\s+days['’]?\s+(?:of\s+)?growth|short\s+growth|sparse\s+regrowth)\b/i,
        )
      ) {
        return "regrowth";
      }
      // 2. Sculpted styles (wins across clauses over removal verbs like "shaved into/with a triangle" or "shaved with a strip").
      if (
        any(
          /\b(?:landing\s+strip|runway|vertical\s+strip|(?:thin|narrow|small|neat)\s+strip|strip\s+of\s+(?:[a-z]+(?:-[a-z]+)?\s+){0,3}(?:pubic\s+)?(?:hair|pubes)|(?:into|leaving|except\s+for|with|as)\s+(?:an?\s+|the\s+)?(?:(?:vertical|thin|narrow|small|neat|trimmed|little|dark|black|brown|blonde?|red|auburn|ginger|short|soft|sparse|thick)\s+){0,3}strip|pubic\s+mohawk|postage\s+stamp)\b/i,
        ) ||
        any(
          /^(?:(?:just|only|except(?:\s+for)?|leaving|into)\s+)?(?:an?\s+|the\s+)?(?:(?:vertical|thin|narrow|small|neat|trimmed|little|dark|black|brown|blonde?|red|auburn|ginger|short|soft|sparse|thick)\s+){0,3}strip$/i,
        )
      ) {
        return "landingStrip";
      }
      if (
        any(
          /\b(?:(?:inverted|neat|small|tiny|shaped|trimmed|classic|groomed)\s+triangle|triangle\s+of\s+(?:[a-z]+(?:-[a-z]+)?\s+){0,3}(?:pubic\s+)?(?:hair|pubes)|(?:into|leaving|except\s+for|with|as)\s+(?:an?\s+|the\s+)?(?:(?:inverted|neat|small|tiny|shaped|trimmed|classic|groomed|little|narrow|thin|dark|black|brown|blonde?|red|auburn|ginger|short|soft|sparse|thick)\s+){0,3}triangle|bikini[- ]?trim(?:med)?|bikini[- ]?line\s+(?:trimmed|waxed|shaved|groomed|neat)|bermuda\s+(?:triangle|trim)|heart[- ]?shaped\s+(?:pubic|patch|bush|hair)|shaped\s+(?:patch|pubic))\b/i,
        ) ||
        any(
          /^(?:(?:just|only|except(?:\s+for)?|leaving|into)\s+)?(?:an?\s+|the\s+)?(?:(?:inverted|neat|small|tiny|shaped|trimmed|classic|groomed|little|narrow|thin|dark|black|brown|blonde?|red|auburn|ginger|short|soft|sparse|thick)\s+){0,3}triangle$/i,
        )
      ) {
        return "triangle";
      }
      // 3. Full / lush / bushy growth.
      if (
        any(
          /\b(?:bushy|(?:full|thick|heavy|dense|lush|wild|untamed|unruly|overgrown|abundant)\s+(?:pubic\s+)?(?:bush|hair|pubes|patch)|untamed|overgrown|very\s+hairy)\b/i,
        )
      ) {
        return "full";
      }
      // 4. Shaved vs waxed vs naturally hairless/bare.
      if (any(/\b(?:clean[- ]?shaven|razor[- ]?shaved|freshly\s+shaved|shaved|shaven)\b/i)) {
        return "shaved";
      }
      // Require explicit grooming context for "Brazilian" (or exact whole-field "brazilian" in genitals)
      // so nationality strings like "Brazilian by birth" or "Brazilian, born in Rio" never classify as waxed.
      const brazilianWax =
        /\b(?:waxed|brazilian\s+(?:wax(?:ed|ing)?|bikini\s+wax|grooming|bare|smooth|shave|shaved|laser)|hollywood\s+wax|lasered|laser\s+hair\s+removal|laser[- ]?removed|depilated|sugared)\b/i;
      if (any(brazilianWax) || (!requirePubicScope && /^brazilian$/i.test(text))) {
        return "waxed";
      }
      if (
        any(
          /\b(?:no|without|lacks?|zero|devoid\s+of|free\s+of)\s+(?:pubic\s+)?(?:hair|pubes|bush)\b/i,
        ) ||
        any(/\b(?:naturally\s+hairless|completely\s+hairless|hairless)\b/i) ||
        any(
          /\b(?:bald|bare)\s+(?:mons(?:\s+pubis)?|pubic\s+mound|mound|pubic\s+(?:area|region)|groin|crotch)\b/i,
        ) ||
        any(
          /\b(?:mons(?:\s+pubis)?|pubic\s+mound|mound|groin|crotch)\s+(?:(?:is|are)\s+(?:kept\s+)?|kept\s+|stays?\s+)(?:(?:completely|totally|entirely|naturally|smoothly|cleanly)\s+)?(?:bald|bare)\b/i,
        )
      ) {
        return "none";
      }
      // 5. Trimmed / cropped.
      if (any(/\b(?:trimmed|cropped|well[- ]?groomed|manicured)\b/i)) {
        return "trimmed";
      }
      // 6. Natural / untrimmed / unshaven.
      if (any(/\b(?:hairy|unshaven|unshaved|untrimmed)\b/i)) return "natural";
      // 7. Ambiguous words allowed only inside hair-scoped or standalone grooming clauses.
      if (allowAmbiguous) {
        if (any(/\btriangle\b/i)) return "triangle";
        if (any(/\bstrip\b/i)) return "landingStrip";
        if (any(/\b(?:full|thick|dense|wild|lush)\b/i)) return "full";
        if (any(/\b(?:bare|smooth|bald)\b/i)) return "none";
        if (any(/\b(?:neat(?:ly)?|short|groomed|shaped)\b/i)) return "trimmed";
        if (any(/\bnatural\b/i)) return "natural";
      }
      return undefined;
    };

    // 1. Evaluate unambiguous priority rules across ALL retained clauses first so regrowth/shape
    //    qualifiers in adjacent continuations ("shaved with a few days of growth", "shaved with a strip")
    //    always outrank earlier removal verbs.
    const unambiguous = inspect(list, false);
    if (unambiguous !== undefined) return { pubic: unambiguous, stated: true };

    // 2. Ambiguous grooming adjectives scoped strictly to hair/grooming clauses (excluding
    //    skin-mark clauses like "a short bikini-line scar" unless an explicit hair noun is present).
    const fromHairClause = inspect(
      list.filter(
        (c) => HAIR_CLAUSE.test(c) && (!SKIN_MARK_WORD.test(c) || EXPLICIT_HAIR_NOUN.test(c)),
      ),
      true,
    );
    if (fromHairClause !== undefined) return { pubic: fromHairClause, stated: true };

    // 3. Standalone grooming-only description with no unrelated anatomy nouns.
    if (!requirePubicScope && !NON_HAIR_ANATOMY.test(cleaned)) {
      const standalone = inspect(list, true);
      if (standalone !== undefined) return { pubic: standalone, stated: true };
    }

    // 4. Fallback when only a negation ("not shaved", "not waxed", "not shaved or trimmed") was stated.
    if (hadNegation) return { pubic: "natural", stated: true };

    return { pubic: "natural", stated: false };
  };

  const fromGenitals = classify(raw, false);
  if (fromGenitals.stated) return fromGenitals;
  if (appearance !== "") {
    const fromAppearance = classify(appearance, true);
    if (fromAppearance.stated) return fromAppearance;
  }
  return fromGenitals;
}

const LOCAL_NIPPLE_NOUN =
  /\b(?:nipples?|nips?|areolas?|areolae|(?:montgomery(?:['’]s)?|areolar)\s*(?:glands?|tubercles?|bumps?))\b/i;
const BODY_OR_BUST_NOUN = new RegExp(`\\b(?:skin(?:ned)?|complexion|${BUST_NOUN_SRC})\\b`, "i");
const LOCAL_NIPPLE_PHRASE = new RegExp(
  String.raw`\b(?:(?:bearing|having|showing|featuring|(?:topped|capped|tipped)\s+with)\s+(?:(?!${BODY_OR_BUST_NOUN.source})[a-z0-9-]+\s+)*|(?:(?!${BODY_OR_BUST_NOUN.source})[a-z0-9-]+\s+){0,8})${LOCAL_NIPPLE_NOUN.source}`,
  "gi",
);
// Standalone colour/shade or nipple-exclusive modifier clauses that belong to an immediately
// following comma-connected nipple/areola clause ("Pale, very pink nipples", "Bright pink, erect nipples"),
// excluding bust-size adjectives ("huge, dark nipples"), full predicates ("Her skin is dark, pink nipples"),
// and separate sentences/with-clauses ("Dark. Pink nipples.", "Dark with pink nipples").
const COLOR_PREFIX_WORD =
  "(?:very|slightly|somewhat|fairly|quite|rather|extremely|remarkably|strikingly|particularly|overly|bright|rich|warm|cool|muted|faint|pale|baby|light|soft|shell|dusty|dark|deep|pink|rosy|rose|mauve|berry|plum|peach(?:y)?|coral|blush|brown|tan|caramel|cinnamon|tawny|honey|chocolate|mocha|cocoa|espresso|ebony|black|puffy|puffed|poofy|inverted|recessed|retractile|dimpled|innie|bumpy|pebbled|saucer|silver[- ]?dollar|dinner[- ]?plate|dime[- ]?sized|feathered|soft[- ]?edged)";
const BARE_NIPPLE_COLOR_PREFIX = new RegExp(
  `^${COLOR_PREFIX_WORD}(?:[-\\s]+${COLOR_PREFIX_WORD})*$`,
  "i",
);
const NIPPLE_OWNER_CLAUSE_REJECT =
  /^(?:her|his|their|she|he|they|its|the|an?|no|not|without|never)\b|\b(?:is|are|was|were|be|been|have|has|had|looks?|seems?|appears?|sits?|stays?|remains?|shows?|bears?|features?)\b/i;
const LOCAL_BREAST_POLE_PHRASE =
  /\b(?:(?:full|heavy|flat|slight)[-\s]+(?:upper|lower|top|bottom)(?:[-\s]+(?:pole|half))?|(?:top|bottom)[-\s]+heavy|heavy[-\s]+hanging)\b/gi;

/** Removes local nipple/areola phrases (including coordinated adjectives & parentheticals) while preserving body skin and bust words. */
function withoutNippleClauses(text: string): string {
  const kept: string[] = [];
  const normalized = normalizeModifierParens(text, false);
  // Keep hard boundaries (sentences, semicolons, "with", "but") intact so a standalone skin tone
  // ("Dark. Pink nipples.", "Dark with pink nipples") never attaches to a later nipple phrase.
  for (const segment of normalized.split(/[;!?\r\n]+|(?<!\d)\.(?!\d)|\b(?:with|but)\b/i)) {
    const parts = splitClauses(segment, false);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part === undefined) continue;
      if (!LOCAL_NIPPLE_NOUN.test(part)) {
        if (BARE_NIPPLE_COLOR_PREFIX.test(part)) {
          let j = i + 1;
          while (j < parts.length && BARE_NIPPLE_COLOR_PREFIX.test(parts[j] ?? "")) j++;
          const owner = parts[j];
          if (
            owner !== undefined &&
            LOCAL_NIPPLE_NOUN.test(owner) &&
            !BODY_OR_BUST_NOUN.test(owner) &&
            !NIPPLE_OWNER_CLAUSE_REJECT.test(owner)
          ) {
            continue;
          }
        }
        kept.push(part);
      } else if (BODY_OR_BUST_NOUN.test(part)) {
        const cleaned = part.replace(LOCAL_NIPPLE_PHRASE, " ").trim();
        if (cleaned !== "") kept.push(cleaned);
      }
    }
  }
  return kept.join(", ");
}

/** Removes local nipple/areola phrases while preserving sentence, contrast (`but`/`with`),
 * and conjunction (`and`/`or`) boundaries needed by body skin mark and finish parsing. */
/** Removes local nipple/areola phrases while preserving sentence, contrast (`but`/`with`),
 * conjunction (`and`/`or`) boundaries, spacing around delimiters, and non-nipple body predicates. */
function withoutNippleOnly(text: string): string {
  if (!LOCAL_NIPPLE_NOUN.test(text)) return text;
  const normalized = normalizeModifierParens(text, false);
  const tokens = normalized.split(/([;!?\r\n]+|(?<!\d)\.(?!\d)|\b(?:with|but)\b)/gi);
  const out: string[] = [];
  for (let t = 0; t < tokens.length; t++) {
    const seg = tokens[t] ?? "";
    if (t % 2 === 1) {
      out.push(seg);
      continue;
    }
    if (!LOCAL_NIPPLE_NOUN.test(seg)) {
      out.push(seg);
      continue;
    }
    const lead = /^\s*/.exec(seg)?.[0] ?? "";
    const trail = /\s*$/.exec(seg)?.[0] ?? "";
    const parts = seg.split(/,\s*/);
    const kept: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = (parts[i] ?? "").trim();
      if (part === "") continue;
      if (!LOCAL_NIPPLE_NOUN.test(part)) {
        if (BARE_NIPPLE_COLOR_PREFIX.test(part)) {
          let j = i + 1;
          while (j < parts.length && BARE_NIPPLE_COLOR_PREFIX.test((parts[j] ?? "").trim())) j++;
          const owner = (parts[j] ?? "").trim();
          if (
            owner !== "" &&
            LOCAL_NIPPLE_NOUN.test(owner) &&
            !BODY_OR_BUST_NOUN.test(owner) &&
            !NIPPLE_OWNER_CLAUSE_REJECT.test(owner)
          ) {
            continue;
          }
        }
        kept.push(part);
      } else {
        const cleaned = part
          .replace(LOCAL_NIPPLE_PHRASE, " ")
          .replace(/^\s*(?:and|or)\b\s*/i, "")
          .replace(/\s*\b(?:and|or)\s*$/i, "")
          .trim();
        if (cleaned !== "" && !/^(?:and|or)$/i.test(cleaned)) kept.push(cleaned);
      }
    }
    out.push(kept.length > 0 ? `${lead}${kept.join(", ")}${trail}` : lead || trail);
  }
  return out.join("");
}

const NEGATED_FRECKLES =
  /\b(?:no|without|lacks?|free of|never|not|un)[ \t]*-?freckle[sd]?\b|\bfreckle[- ]?free\b/gi;
const FRECKLES = /\bfreckle[sd]?\b/i;
const freckleWords = (text: string) => withoutDeniedMarks(text).replace(NEGATED_FRECKLES, " ");

/** A model estimate must not restore freckles explicitly ruled out by the card. */
export function deniesFreckles(text: string) {
  return FRECKLES.test(text) && !FRECKLES.test(freckleWords(text));
}

// Explicit non-facial body parts (intentionally excludes generic "skin" so "facial skin"
// never satisfies a body location test).
const BODY_PART_LOCATION =
  /\b(?:body|shoulders?|back|chest|breasts?|collarbone|clavicle|neck|throat|arms?|forearms?|hands?|wrists?|torso|stomach|belly|abdomen|midriff|ribs?|flanks?|waist|hips?|thighs?|legs?|knees?|shins?|calves|ankles?|butt(?:ocks?)?|glutes?|ass|everywhere|all over)\b/i;
const FACE_ONLY_LOCATION =
  /\b(?:face|facial|cheeks?|cheekbones?|nose|bridge of (?:the |her |his |their )?nose|forehead|chin|jaw(?:line)?|lips?|mouth|eyes?|eyebrows?|brows?|temples?|ears?|earlobes?)\b/i;

const TAN_PATTERN_QUAL =
  /(?:bikini|swimsuit|strap|one[- ]?piece(?:[ \t]+swimsuit)?|shorts?|tank[- ]?top|athletic|t[- ]?shirt|sleeve|farmer['’]?s?)/;
const TAN_LINE_MOD =
  /(?:very|really|heavy|heavily|deep|deeply|dark|light|faint|pale|bronze|bronzed|golden|strong|sharp|harsh|distinct|obvious|noticeable|visible|prominent|subtle|slight)/;
const BODY_MARK_MOD = new RegExp(
  String.raw`(?:an?|the|any|single|body|skin|facial|other|real|small|large|tiny|signs?[ \t]+of|trace[ \t]+of|hint[ \t]+of|${TAN_LINE_MOD.source})`,
);
const BODY_MARK_DENY_PREFIX = new RegExp(
  String.raw`\b(?:no[ \t]+longer|no|not|never|neither|nor|without|lacks?|free[ \t]+of|devoid[ \t]+of|zero|(?:does|do|did|is|are|was|were|has|have)(?:n['’]t|[ \t]+not))\b(?:[ \t]+(?:ever|really|actually|at[ \t]+all))?(?:[ \t]+(?:ha(?:s|ve|d)|be|been|shows?|bears?|gets?|gotten|develops?|developed|wears?))?(?:[ \t]+${BODY_MARK_MOD.source}){0,5}[ \t]+$`,
  "i",
);
const PAST_MARK_PREFIX = new RegExp(
  String.raw`\b(?:used[ \t]+to|previous(?:ly)?|former(?:ly)?|once|before[ \t]+(?:surgery|pregnancy|treatment))(?:[ \t]+(?:ha(?:s|ve|d)|be|been|shows?|showed|bears?|bore|gets?|got))?(?:[ \t]+${BODY_MARK_MOD.source}){0,5}[ \t]+$`,
  "i",
);
const COORDINATED_TAN_QUALS = new RegExp(
  String.raw`(?:${TAN_PATTERN_QUAL.source}(?:(?:[ \t]*,[ \t]*|[ \t]+(?:and|or|nor)[ \t]+)${TAN_PATTERN_QUAL.source})*[ \t]+)`,
);
const BODY_MARK_TOKEN = new RegExp(
  String.raw`\b(?:stretch[- ]?marks?|striae|cellulite|dimpl(?:ed|ing)|body[- ]?hair|(?:arm|leg|chest|back|torso)[- ]?hair|${COORDINATED_TAN_QUALS.source}?tan[- ]?lines?|farmer['’]?s?[ \t]+tan|beauty[- ]?(?:spots?|marks?)|birthmarks?|scars?|scarred|scarring|moles?|nevi|spots?|acne|pimples?|blemish(?:es|ed)?|imperfections?|keratosis|freckles?|freckled|veins?|vascularity)\b`,
  "gi",
);
const NEXT_BODY_MARK = new RegExp(
  String.raw`^[ \t]*(?:(,)[ \t]*|,?[ \t]*(?:and|or|nor)[ \t]+)(?:${BODY_MARK_MOD.source}[ \t]+)*$`,
  "i",
);

/** Single-pass linear coordinated-list denial walker for body skin marks.
 * Handles lists such as "no stretch marks and cellulite", "no scars or subtle stretch marks",
 * and "no bikini or one-piece tan lines" while keeping non-coordinated follow-up descriptions
 * intact and distinguishing past mentions from explicit current denials. */
function scanBodyMarks(text: string): { cleaned: string; denied: string[]; kept: string[] } {
  const marks = [...text.matchAll(BODY_MARK_TOKEN)];
  const denied: string[] = [];
  const kept: string[] = [];
  let word = marks.pop();
  if (!word) return { cleaned: text, denied, kept };
  const joined = new Set<number>();
  let list = false;
  for (const before of marks.reverse()) {
    const next = NEXT_BODY_MARK.exec(text.slice(before.index + before[0].length, word.index));
    list = !!next && (!next[1] || (list && !/ed$/i.test(word[0])));
    if (list) joined.add(word.index);
    word = before;
  }
  let end = 0;
  let isDenied = false;
  const cleaned = text.replace(BODY_MARK_TOKEN, (match: string, start: number) => {
    const gap = text.slice(end, start);
    end = start + match.length;
    const localDeny = BODY_MARK_DENY_PREFIX.test(gap) || (isDenied && joined.has(start));
    const freeSuffix = /^[- ]free\b/i.test(text.slice(end, end + 6));
    if (localDeny || freeSuffix) {
      isDenied = true;
      denied.push(match);
      return " ";
    }
    isDenied = false;
    if (PAST_MARK_PREFIX.test(gap)) {
      return " ";
    }
    kept.push(match);
    return match;
  });
  return { cleaned, denied, kept };
}

const MIXED_CLAUSE_DELIM =
  /(\s*,\s*|\s+(?:but|though|although|however|while|whereas)\s+|\s+and\s+(?=(?:her|his|their|the|she|he|they|no|not|without|never|an?|some|few|many|scattered|faint|small|light|heavy)\b))/i;
const CONTRAST_DELIM = /\b(?:but|though|although|however|while|whereas)\b/i;

/** Keeps body-owned clauses (excluding `anchor.face` and face-only clauses from prose,
 * including "facial skin") while carrying a facial subject through coordinated predicates
 * ("Her facial skin has no acne and no scars") until a contrast or body location appears. */
function bodyScopedClauses(source: string): string {
  const out: string[] = [];
  for (const clause of source.split(/[;.!?\r\n]+/)) {
    const trimmed = clause.trim();
    if (trimmed === "") continue;
    // If a clause has no face location at all, keep whole (preserves coordinated lists & conjunctions).
    if (!FACE_ONLY_LOCATION.test(trimmed)) {
      out.push(trimmed);
      continue;
    }
    const tokens = trimmed.split(MIXED_CLAUSE_DELIM);
    const kept: string[] = [];
    let inFaceSubject = false;
    let afterContrast = false;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i] ?? "";
      if (i % 2 === 1) {
        afterContrast = CONTRAST_DELIM.test(tok);
        if (afterContrast) inFaceSubject = false;
        continue;
      }
      const p = tok.trim();
      if (p === "") continue;
      const hasFace = FACE_ONLY_LOCATION.test(p);
      const hasBody = BODY_PART_LOCATION.test(p);
      if (hasBody) {
        inFaceSubject = false;
        kept.push(p);
        continue;
      }
      if (hasFace) {
        inFaceSubject = true;
        continue;
      }
      const introducesSubject = /^(?:she|he|they)\b|^(?:her|his|their)\s+skin\b/i.test(p);
      if (inFaceSubject && !afterContrast && !introducesSubject) continue;
      inFaceSubject = false;
      kept.push(p);
    }
    if (kept.length > 0) out.push(kept.join(", "));
  }
  return out.join(". ");
}

/** Canonical body-scoped source for body skin trait denials (excludes `anchor.face`
 * and face-only clauses so "no facial scars" never suppresses a body scar). */
export function bodySkinDenialSource(
  anchor: Pick<FigureSubject["anchor"], "skin" | "build" | "ass" | "breasts">,
  appearance = "",
): string {
  const skinText = withoutNippleOnly(anchor.skin);
  return bodyScopedClauses(
    [skinText, anchor.build, anchor.ass, anchor.breasts, appearance].filter(Boolean).join(". "),
  );
}

const TAN_LINE_TOKEN = /(?:tan[- ]?lines?|farmer['’]?s?[ \t]+tan)$/i;

function tanTokenMatchesPattern(token: string, pattern: Exclude<TanLines, "none">): boolean {
  if (!TAN_LINE_TOKEN.test(token)) return false;
  switch (pattern) {
    case "bikini":
      return /\b(?:bikini|swimsuit|strap)\b/i.test(token);
    case "onePiece":
      return /\bone[- ]?piece\b/i.test(token);
    case "shorts":
      return /\b(?:shorts?|tank[- ]?top|athletic)\b/i.test(token);
    case "farmer":
      return /\b(?:farmer['’]?s?|t[- ]?shirt|sleeve)\b/i.test(token);
  }
}

/** Explicit card-level denial of tan lines (overall or for a specific named pattern)
 * so model estimates cannot invent them. */
export function deniesTanLines(text: string, pattern?: TanLines): boolean {
  const scoped = bodyScopedClauses(text);
  const { denied, kept } = scanBodyMarks(scoped);
  if (pattern && pattern !== "none") {
    if (kept.some((w) => tanTokenMatchesPattern(w, pattern))) return false;
    if (denied.some((w) => tanTokenMatchesPattern(w, pattern) || /^tan[- ]?lines?$/i.test(w))) {
      return true;
    }
  }
  if (kept.some((w) => TAN_LINE_TOKEN.test(w))) return false;
  if (denied.some((w) => TAN_LINE_TOKEN.test(w))) return true;
  return /\b(?:even|all[- ]over)\s+tan\b/i.test(scoped);
}

/** Explicit card-level denial of a body skin trait so a model estimate cannot override `0`. */
export function deniesSkinTrait(
  text: string,
  trait:
    | "moles"
    | "stretchMarks"
    | "blemishes"
    | "bodyHair"
    | "cellulite"
    | "scars"
    | "vascularity",
): boolean {
  const scoped = bodyScopedClauses(text);
  const { denied } = scanBodyMarks(scoped);
  switch (trait) {
    case "moles":
      return denied.some((w) => /^(?:moles?|nevi|beauty[- ]?(?:marks?|spots?))$/i.test(w));
    case "stretchMarks":
      return denied.some((w) => /^(?:stretch[- ]?marks?|striae)$/i.test(w));
    case "blemishes":
      return (
        denied.some((w) =>
          /^(?:blemish(?:es|ed)?|acne|pimples?|spots?|imperfections?|keratosis)$/i.test(w),
        ) ||
        /\b(?:flawless|unblemished|spotless|blemish[- ]?free|porcelain[- ]?clear)\b/i.test(scoped)
      );
    case "bodyHair":
      return (
        denied.some((w) => /^(?:body[- ]?hair|(?:arm|leg|chest|back|torso)[- ]?hair)$/i.test(w)) ||
        /\b(?:completely |totally |entirely )?(?:hairless|smooth[- ]?skinned|waxed smooth|depilated)(?:\s+(?:body|skin|legs?|arms?|chest|torso))?\b/i.test(
          scoped,
        )
      );
    case "cellulite":
      return denied.some((w) => /^(?:cellulite|dimpl(?:ed|ing))$/i.test(w));
    case "scars":
      return (
        denied.some((w) => /^(?:scars?|scarred|scarring)$/i.test(w)) ||
        /\b(?:unscarred|scar[- ]?free)\b/i.test(scoped)
      );
    case "vascularity":
      return denied.some((w) => /^(?:veins?|vascularity)$/i.test(w));
  }
}

const FINISH_OR_SUN_ADJ =
  /(?:oiled|oily|glistening|glossy|slick|sweat[- ]?sheen|greasy|dewy|luminous|glowing|radiant|moisturized|satiny|satin[- ]?smooth|very\s+dry|dry(?:\s+skin|[- ]?skinned)?|parched|chalky|flaky|powdery|matte|leathery|weathered|coarse|calloused|rough[- ]?skinned|rugged(?:\s+skin)?|sun[- ]?damaged|textured(?:\s+skin)?|visible\s+pores|slightly\s+rough|silky|silk[- ]?smooth|baby[- ]?smooth|velvet(?:y)?(?:\s+skin)?|porcelain[- ]?smooth|glass\s+skin|supple\s+smooth|heavily\s+tanned|deeply\s+tanned|sun[- ]?baked|sun[- ]?weathered|sun[- ]?kissed|sun[- ]?tanned|sun[- ]?browned|bronzed|tanned|beach[- ]?tanned)/i;
const FINISH_NEGATOR =
  /\b(?:not|never|hardly|scarcely|neither|no|without|far\s+from|anything\s+but|(?:is|are|was|were|does|do|did|has|have|can|wo|would|should)(?:n['’]t|\s+not))\b(?:\s+(?:ever|really|actually|at\s+all))?(?:\s+(?:be|been|being|look(?:s|ed|ing)?|feel(?:s|ing)?|felt|seem(?:s|ed|ing)?|appear(?:s|ed|ing)?|get(?:s|ting)?|got(?:ten)?|turn(?:s|ed|ing)?|stay(?:s|ed|ing)?|have|has|had))?/;
const NEGATED_FINISH_LIST = new RegExp(
  String.raw`${FINISH_NEGATOR.source}\s+(?:(?:very|particularly|overly|at\s+all|especially)\s+)?${FINISH_OR_SUN_ADJ.source}(?:(?:\s*,\s*|\s+(?:or|nor|and)\s+)(?:(?:very|particularly|overly)\s+)?${FINISH_OR_SUN_ADJ.source})*`,
  "gi",
);
const SKIN_NOUN_CLAUSE = /\b(?:skin(?:ned)?|complexion|body|torso|shoulders?|back|arms?|legs?)\b/i;
const NON_SKIN_NOUN =
  /\b(?:hair|locks|tresses|curls|mane|fur|lips?|mouth|eyes?|gaze|iris(?:es)?|lashes|brows?|eyebrows?|nails?|teeth|clothes?|clothing|dress|gown|shirt|top|blouse|pants|trousers|jeans|shorts|skirt|boots?|shoes?|jacket|coat|gloves?|stockings?|lingerie|leather|silk|satin|velvet|lace|fabric|cloth|voice|smile|laugh|makeup|lipstick|lipgloss)\b/i;
const CLAUSE_STOP_WORD =
  /(?:her|his|their|my|our|your|its|the|an?|with|in|on|of|at|to|from|is|are|was|were|has|have|had|she|he|they|but|though|although|while|whereas|however)\b/;
const NON_SKIN_NP = new RegExp(
  String.raw`\b${FINISH_OR_SUN_ADJ.source}(?:(?:\s*,\s*|\s+(?:and|or)\s+|\s+)(?!${SKIN_NOUN_CLAUSE.source}|${CLAUSE_STOP_WORD.source})[a-z'-]+){0,4}\s+${NON_SKIN_NOUN.source}`,
  "gi",
);
const NON_SKIN_PREDICATE = new RegExp(
  String.raw`${NON_SKIN_NOUN.source}\s+(?:is|are|was|were|looks?|feels?|stays?|remains?|has(?:\s+a)?)\s+(?:(?:(?!${SKIN_NOUN_CLAUSE.source}|${CLAUSE_STOP_WORD.source})[a-z'-]+(?:\s*,\s*|\s+(?:and|or)\s+|\s+)){0,4}${FINISH_OR_SUN_ADJ.source})+`,
  "gi",
);

/** Removes the interval union of `NON_SKIN_NP` and `NON_SKIN_PREDICATE` computed against
 * the original clause so overlapping matches ("silky black hair is glossy") never strand
 * a pre-noun modifier after predicate stripping. */
function stripNonSkinFinish(clause: string): string {
  const spans: Array<[number, number]> = [];
  for (const re of [NON_SKIN_NP, NON_SKIN_PREDICATE]) {
    for (const m of clause.matchAll(re)) {
      spans.push([m.index, m.index + m[0].length]);
    }
  }
  if (spans.length === 0) return clause.trim();
  spans.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of spans) {
    const last = merged.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  let out = "";
  let pos = 0;
  for (const [s, e] of merged) {
    out += `${clause.slice(pos, s)} `;
    pos = e;
  }
  out += clause.slice(pos);
  return out.trim();
}

/** Keeps unqualified adjectives from the dedicated `skin` field (with contrast boundaries
 * preserved) while requiring appearance-prose finish/grain/sun adjectives to belong to a
 * skin/body clause, stripping non-skin noun phrases/predicates even when overlapping or
 * separated by colour words, and stripping locally negated adjectives (including contracted
 * and perfect negatives). */
function skinFinishText(skinText: string, appearance: string): string {
  const fromAppearance: string[] = [];
  for (const clause of appearance.split(/[;.!?\r\n]+/)) {
    const cleaned = stripNonSkinFinish(clause);
    if (cleaned !== "" && SKIN_NOUN_CLAUSE.test(cleaned)) {
      fromAppearance.push(cleaned);
    }
  }
  const combined = [skinText, ...fromAppearance].filter(Boolean).join(". ");
  return combined.replace(NEGATED_FINISH_LIST, " ");
}

const NEGATED_TAN = new RegExp(
  String.raw`${FINISH_NEGATOR.source}\s+(?:(?:ever|really|very|deeply|heavily|lightly|dark|golden|deep|bronze|easily)\s+)*tann?(?:ed|ing|s)?\b`,
  "gi",
);
const NEGATED_TAN_TEST = new RegExp(NEGATED_TAN.source, "i");
const TAN_LINE_OR_NEGATED_TAN = new RegExp(
  String.raw`\b(?:(?:no|not|without|never|free\s+of|zero|any)\s+)?(?:(?:${TAN_LINE_MOD.source}|${TAN_PATTERN_QUAL.source})(?:\s*,\s*|\s+(?:and|or|nor)\s+|\s+)){0,5}tan[- ]?lines?\b|\b(?:(?:no|not|without|never|free\s+of|zero|any)\s+)?(?:${TAN_LINE_MOD.source}\s+){0,4}farmer['’]?s?\s+tan\b|${NEGATED_TAN.source}`,
  "gi",
);

/** Reads modular body skin traits (freckle zones, moles, sun exposure, tan lines, sheen,
 * grain, vascularity, stretch marks, blemishes, body hair, cellulite, and body scars)
 * from card anchors and `<appearance>` prose with strict negation and field scoping. */
function readBodySkinDetails(
  anchor: FigureSubject["anchor"],
  appearance: string,
  skinText: string,
  freckles: number,
  tone: number | undefined,
): Partial<FigureSkinDetails> {
  const bodySource = bodySkinDenialSource(anchor, appearance);
  const { cleaned: bodyOnly } = scanBodyMarks(bodySource);
  const { cleaned: skinOnly } = scanBodyMarks(bodyScopedClauses(skinText));
  const finishSource = skinFinishText(skinText, appearance);
  const out: Partial<FigureSkinDetails> = {};

  // 1. Freckle zones when freckles are present (uses face + body so face-only vs body zones work).
  if (freckles > 0) {
    const fText = freckleWords(
      [skinText, anchor.build, anchor.ass, anchor.breasts, anchor.face, appearance]
        .filter(Boolean)
        .join(". "),
    );
    if (
      /\b(?:body[- ]?freckles?|freckl(?:ed|es)\s+(?:all\s+over|everywhere|from\s+head\s+to\s+toe|(?:across|over|covering)\s+(?:her|his|their|the)?\s*(?:entire\s+|whole\s+)?body)|(?:legs?|thighs?|back|stomach|belly|torso)\b[^.;]{0,32}\bfreckl(?:ed|es)|\bfreckl(?:ed|es)\b[^.;]{0,36}\b(?:legs?|thighs?|back|stomach|belly|torso))\b/i.test(
        fText,
      )
    ) {
      out.freckleZones = "body";
    } else if (
      /\b(?:shoulders?|collarbones?|chest|arms?|forearms?|decolletage|d[eé]collet[eé])\b[^.;]{0,32}\bfreckl(?:ed|es)|\bfreckl(?:ed|es)\b[^.;]{0,36}\b(?:shoulders?|collarbones?|chest|arms?|forearms?|upper\s+back)\b/i.test(
        fText,
      )
    ) {
      out.freckleZones = "shoulders";
    } else if (
      /\b(?:only\s+on\s+(?:her|his|their|the)\s+(?:face|nose|cheeks?)|face[- ]?only\s+freckles?|freckles?\s+(?:only\s+)?(?:across|on|over)\s+(?:her|his|their|the)?\s*(?:nose|cheeks?|face)(?:\s+and\s+(?:nose|cheeks?))?)\b/i.test(
        fText,
      )
    ) {
      out.freckleZones = "face";
    }
  }

  // 2. Body moles / nevi (distinct from face-only beauty marks).
  if (deniesSkinTrait(bodySource, "moles")) {
    out.moles = 0;
  } else if (
    /\b(?:many|numerous|scattered|dotted\s+with|peppered\s+with|covered\s+in)\s+(?:small\s+|tiny\s+|dark\s+)?moles?\b/i.test(
      bodyOnly,
    )
  ) {
    out.moles = 0.82;
  } else if (
    (/\b(?:moles?|nevi|beauty[- ]?(?:marks?|spots?))\b/i.test(bodyOnly) &&
      BODY_PART_LOCATION.test(bodyOnly)) ||
    /\b(?:moles?|nevi|beauty[- ]?(?:marks?|spots?))\b/i.test(skinOnly)
  ) {
    out.moles = 0.58;
  }

  // 3. Tan lines & sun exposure.
  let tanLines: TanLines | undefined;
  if (deniesTanLines(bodySource)) {
    tanLines = "none";
  } else if (
    /\b(?:farmer['’]?s?\s+tan|t[- ]?shirt\s+tan[- ]?lines?|sleeve\s+tan[- ]?lines?)\b/i.test(
      bodyOnly,
    )
  ) {
    tanLines = "farmer";
  } else if (/\b(?:one[- ]?piece\s+(?:swimsuit\s+)?tan[- ]?lines?)\b/i.test(bodyOnly)) {
    tanLines = "onePiece";
  } else if (/\b(?:shorts?|tank[- ]?top|athletic)\s+tan[- ]?lines?\b/i.test(bodyOnly)) {
    tanLines = "shorts";
  } else if (/\b(?:bikini|swimsuit|strap|tan)\s*[- ]?lines?\b|\btan[- ]?lines?\b/i.test(bodyOnly)) {
    tanLines = "bikini";
  }
  if (tanLines !== undefined) out.tanLines = tanLines;

  if (
    /\b(?:heavily\s+tanned|deeply\s+tanned|sun[- ]?baked|sun[- ]?weathered|leathered\s+by\s+the\s+sun|bronzed\s+by\s+the\s+sun)\b/i.test(
      finishSource,
    )
  ) {
    out.sunExposure = 0.88;
  } else if (
    /\b(?:sun[- ]?kissed|sun[- ]?tanned|sun[- ]?browned|bronzed|tanned|outdoorsy|beach[- ]?tanned)\b/i.test(
      finishSource,
    ) ||
    (tanLines !== undefined && tanLines !== "none")
  ) {
    out.sunExposure = 0.68;
  } else if (
    /\b(?:untouched\s+by\s+(?:the\s+)?sun|sheltered|indoorsy|ghostly\s+pale|deathly\s+pale|vampiric)\b/i.test(
      bodySource,
    ) ||
    NEGATED_TAN_TEST.test(bodySource) ||
    (tone !== undefined && tone <= 0.04)
  ) {
    out.sunExposure = 0.08;
  }

  // 4. Body skin sheen (-1 dry/matte .. +1 dewy/oily/glossy).
  if (/\b(?:oiled|oily|glistening|glossy|slick|sweat[- ]?sheen|greasy)\b/i.test(finishSource)) {
    out.sheen = 0.72;
  } else if (
    /\b(?:dewy|luminous|glowing|radiant|moisturized|satiny|satin[- ]?smooth)\b/i.test(finishSource)
  ) {
    out.sheen = 0.42;
  } else if (/\b(?:very\s+dry|parched|chalky|flaky|powdery)\b/i.test(finishSource)) {
    out.sheen = -0.78;
  } else if (/\b(?:matte|dry\s+skin|dry[- ]?skinned)\b/i.test(finishSource)) {
    out.sheen = -0.48;
  }

  // 5. Body surface micro-grain (-1 silky smooth .. +1 weathered/coarse/textured).
  if (
    /\b(?:leathery|weathered|coarse|calloused|rough[- ]?skinned|rugged\s+skin|sun[- ]?damaged)\b/i.test(
      finishSource,
    )
  ) {
    out.grain = 0.72;
  } else if (/\b(?:textured\s+skin|visible\s+pores|slightly\s+rough)\b/i.test(finishSource)) {
    out.grain = 0.36;
  } else if (
    /\b(?:silky|silk[- ]?smooth|baby[- ]?smooth|velvet(?:y)?\s+skin|porcelain[- ]?smooth|glass\s+skin|supple\s+smooth)\b/i.test(
      finishSource,
    )
  ) {
    out.grain = -0.52;
  }

  // 6. Vascularity (0 faint .. 1 visible veins).
  if (deniesSkinTrait(bodySource, "vascularity")) {
    out.vascularity = 0;
  } else if (
    /\b(?:bulging\s+veins?|heavily\s+veined|very\s+vascular|prominent\s+veins?|ropey\s+veins?)\b/i.test(
      bodyOnly,
    )
  ) {
    out.vascularity = 0.9;
  } else if (
    /\b(?:veiny|vascular|visible\s+(?:blue\s+|green\s+)?veins?|faint\s+(?:blue\s+)?veins?|translucent\s+skin)\b/i.test(
      bodyOnly,
    )
  ) {
    out.vascularity = 0.65;
  }

  // 7. Stretch marks / striae.
  if (deniesSkinTrait(bodySource, "stretchMarks")) {
    out.stretchMarks = 0;
  } else if (
    /\b(?:heavy|deep|pronounced|prominent|extensive)\s+(?:stretch[- ]?marks?|striae)\b/i.test(
      bodyOnly,
    )
  ) {
    out.stretchMarks = 0.92;
  } else if (
    /\b(?:faint|light|subtle|slight|silver(?:y)?)\s+(?:stretch[- ]?marks?|striae)\b/i.test(bodyOnly)
  ) {
    out.stretchMarks = 0.44;
  } else if (/\b(?:stretch[- ]?marks?|striae|tiger\s+stripes)\b/i.test(bodyOnly)) {
    out.stretchMarks = 0.72;
  }

  // 8. Body blemishes / perifollicular stipple.
  if (deniesSkinTrait(bodySource, "blemishes")) {
    out.blemishes = 0;
  } else if (
    /\b(?:body\s+acne|bacne|shoulder\s+acne|back\s+acne|blemished\s+(?:skin|back|body)|pimples?\s+on\s+(?:her|his|their)?\s*(?:back|shoulders?|chest))\b/i.test(
      bodyOnly,
    )
  ) {
    out.blemishes = 0.82;
  } else if (
    /\b(?:keratosis|strawberry\s+(?:legs?|skin)|razor\s+bumps?|slight\s+imperfections?|minor\s+blemishes?|mild\s+blemishes?)\b/i.test(
      bodyOnly,
    )
  ) {
    out.blemishes = 0.48;
  }

  // 9. Body hair (arms, legs, torso; distinct from scalp & pubic hair).
  if (deniesSkinTrait(bodySource, "bodyHair")) {
    out.bodyHair = 0;
  } else if (
    /\b(?:very\s+hairy|thick\s+body\s+hair|carpet\s+of\s+chest\s+hair|hairy\s+(?:chest|torso|back|body)|furry\s+chest)\b/i.test(
      bodyOnly,
    )
  ) {
    out.bodyHair = 0.92;
  } else if (
    /\b(?:hairy\s+(?:arms?|legs?|forearms?)|chest\s+hair|happy\s+trail|treasure\s+trail|visible\s+body\s+hair|unshaven\s+legs?)\b/i.test(
      bodyOnly,
    )
  ) {
    out.bodyHair = 0.68;
  } else if (
    /\b(?:peach\s+fuzz|fine\s+body\s+hair|light\s+(?:arm|leg|body)\s+hair|downy\s+(?:arms?|skin))\b/i.test(
      bodyOnly,
    )
  ) {
    out.bodyHair = 0.28;
  }

  // 10. Cellulite.
  if (deniesSkinTrait(bodySource, "cellulite")) {
    out.cellulite = 0;
  } else if (/\b(?:heavy|pronounced|noticeable|deep)\s+cellulite\b/i.test(bodyOnly)) {
    out.cellulite = 0.88;
  } else if (
    /\b(?:slight|light|subtle|faint|mild)\s+cellulite\b|\bsoft\s+dimpled\s+(?:thighs?|butt|glutes?)\b/i.test(
      bodyOnly,
    )
  ) {
    out.cellulite = 0.46;
  } else if (
    /\bcellulite\b|\bdimpled\s+(?:thighs?|butt(?:ocks?)?|glutes?|hips?)\b/i.test(bodyOnly)
  ) {
    out.cellulite = 0.72;
  }

  // 11. Body scars (distinct from face-only scars).
  if (deniesSkinTrait(bodySource, "scars")) {
    out.scars = 0;
  } else if (
    /\b(?:covered\s+in\s+scars?|heavily\s+scarred|battle[- ]?scarred|crisscrossed\s+with\s+scars?|many\s+scars?|numerous\s+scars?)\b/i.test(
      bodyOnly,
    )
  ) {
    out.scars = 0.88;
  } else if (/\b(?:scars?|scarred|surgical\s+scar|c[- ]?section\s+scar)\b/i.test(bodyOnly)) {
    out.scars = /\b(?:faint|small|thin|light|old|pale)\b/i.test(bodyOnly) ? 0.42 : 0.65;
  }

  return out;
}

/** The skin's tone, its undertone, its freckles, modular body skin details and non-human tint. */
function readSkin(
  anchor: FigureSubject["anchor"],
  groups: Record<FigureGroup, number>,
  appearance = "",
): { stated: boolean; skin: FigureSkin } {
  const text = withoutNippleClauses(anchor.skin);
  const inherited = FIGURE_GROUPS.reduce(
    (sum, group) => sum + groups[group] * GROUP_TONE[group],
    0,
  );
  const inheritedUndertone = FIGURE_GROUPS.reduce(
    (sum, group) => sum + groups[group] * GROUP_UNDERTONE[group],
    0,
  );
  const toneSource = text.replace(TAN_LINE_OR_NEGATED_TAN, " ");
  const coloured = /^\W*(?:[\p{L}-]+ ){0,2}[\p{L}-]+\W*$/u.test(toneSource)
    ? toneSource
    : (/((?:[\p{L}-]+ ){1,2})(?:skin(?:ned)?|scales|fur|complexion)\b/iu.exec(toneSource)?.[1] ??
      "");
  const tone = firstOf(toneSource, TONE_WORDS);
  const undertone = firstOf(text, UNDERTONE_WORDS);
  const tint = tone === undefined ? firstOf(coloured, TINT_WORDS) : undefined;
  const freckleSource = freckleWords(`${text}. ${anchor.face}. ${appearance}`);
  const freckled = FRECKLES.test(freckleSource);
  const freckles = freckled
    ? /\b(?:light|few|faint|dusting|sprinkl)/i.test(freckleSource)
      ? 0.55
      : 1
    : 0;
  const details = readBodySkinDetails(
    anchor,
    appearance,
    withoutNippleOnly(anchor.skin),
    freckles,
    tone,
  );
  const freckleZones: FreckleZones | undefined = details.freckleZones;
  return {
    stated: tone !== undefined || tint !== undefined || Object.keys(details).length > 0,
    skin: {
      tone: tint === undefined ? (tone ?? inherited) : 0.2,
      undertone: clamp(undertone ?? inheritedUndertone, [-1, 1]),
      freckles,
      tint: tint ?? null,
      ...details,
      ...(freckleZones === undefined ? {} : { freckleZones }),
    },
  };
}

/** Whose body statistics someone has: `other` also marks a gender the card never states. */
function readMale({ gender, breasts }: FigureSubject["anchor"]): number {
  if (gender === "male") return 1;
  if (gender === "female") return 0;
  if (readBust(breasts, 75) !== undefined || breastVolumes(breasts, "field").volume !== undefined)
    return 0;
  const b = withoutNippleClauses(breasts).trim();
  const flatOrMale =
    FLAT_CHEST.test(b) || /\b(?:masculine chest|male chest|pectorals?|pecs)\b/i.test(b);
  if (b === "" || (flatOrMale && readBust(b, 75) === undefined)) return 0.5;
  return 0;
}

type Measurements = Pick<
  FigureExtractSubject,
  | "age"
  | "male"
  | "groups"
  | "activity"
  | "face"
  | "proportions"
  | "waistOffsetCm"
  | "hipsOffsetCm"
  | "heightCm"
  | "weightKg"
  | "bmi"
  | "bustCm"
  | "waistCm"
  | "hipsCm"
  | "underbustCm"
  | "cupSize"
  | "statedBreastMl"
  | "breastMl"
  | "intimate"
>;

/** An inferred intensity can refine a named trait, but cannot turn narrow
 * into broad. Later manual overrides still own their exact values. */
const measuredOffset = (direct?: number, model?: number): number | undefined =>
  direct !== undefined && model !== undefined && direct * model <= 0 ? direct : model;

function measuredTraits<K extends string>(
  baseline: Partial<Record<K, number>>,
  stated: Partial<Record<K, number>>,
  model?: Partial<Record<K, number>>,
): Partial<Record<K, number>> {
  const values = { ...baseline, ...stated };
  for (const key in model) {
    const offset = measuredOffset(stated[key], model[key]);
    if (offset !== undefined) values[key] = offset;
  }
  return values;
}

/** Resolve measurements before deriving band, volume and seeded shape from them.
 * Pass an explicit `seed` to keep identity across renames. */
export function readFigure(
  { anchor: sheet }: FigureSubject,
  explicitSeed?: number,
  extracted?: Measurements,
  appearance = "",
  edits?: Pick<
    FigureUserOverrides,
    | "height"
    | "weight"
    | "male"
    | "age"
    | "activity"
    | "intimate"
    | "waist"
    | "hips"
    | "waistCm"
    | "hipsCm"
  >,
  retained: readonly { key: FaceTrait; value: number | undefined }[] = [],
): FigureSpec {
  const { anchor, cues, stated: card } = readAppearance(sheet, appearance);
  const localAge = readAge(anchor.age);
  const age =
    edits?.age ?? (extracted?.age === undefined ? localAge.age : Math.round(extracted.age));
  const male = edits?.male ?? extracted?.male ?? readMale(anchor);
  const {
    frame: reference,
    head,
    face: openReference,
    sources,
  } = regionalReferences(anchor.ethnicity, male);
  const original = readGroups(anchor.ethnicity, extracted?.groups);
  const { shares: groups, stated: groupStated } = original;
  const { shares: faceGroups, origins } =
    head === anchor.ethnicity ? original : readGroups(head, extracted?.groups);
  const facts: FigureFact[] = [];
  const fact = (key: FigureFact["key"], value: string, stated: boolean) =>
    facts.push({ key, value, from: stated ? "card" : "estimate" });
  fact("age", String(age), extracted?.age !== undefined || localAge.stated);

  // A full cast field can leave no room for an additional phrase. The
  // sculpt still sees every regional cue, before broader summary terms.
  const cardWords = (...keys: (typeof cues)[number]["field"][]) =>
    cues
      .filter((cue) => keys.includes(cue.field))
      .map((cue) => cue.phrase)
      .join(", ");
  const face = measuredTraits(
    readFace(sheet),
    readFace({
      ...sheet,
      face: cardWords("face", "eyes"),
      eyes: "",
      skin: cardWords("skin"),
      hair: cardWords("hair"),
    }),
    extracted?.face,
  );
  // A local refit can gain or lose a measurement. Keep the saved locks
  // relative or absolute unless a fresh extraction supplies a measurement.
  for (const { key, value } of retained) {
    if (extracted?.face?.[key] !== undefined) continue;
    if (value === undefined) delete face[key];
    else face[key] ??= value;
  }
  const { sourceCount, ...references } = openReference(
    face,
    origins,
    (term) => readGroups(term, extracted?.groups).shares,
  );
  const direct = readBuild(cardWords("build"));
  // A cast can put the whole description in either field. Keep "flat
  // belly, full glutes" and "broad hips, flat glutes" on their own axes.
  const adjacent = appearanceCues(sheet.ass);
  const otherParts = adjacent
    .filter((cue) => cue.field === "build" && cue.noun !== "build")
    .map((cue) => cue.phrase);
  const sheetBuild = readBuild(
    otherParts.length ? [bodyTerms(sheet.build), ...otherParts].join(", ") : sheet.build,
  );
  const cardSeat = cardWords("ass");
  // Keep the seat's own qualifiers, including exclusions such as "no
  // dimples". Only remove modifiers that describe another body part.
  const seatField = otherParts.length
    ? partPhrases(bodyTerms(sheet.ass)).replace(BODY_PART, (part) =>
        SEAT_NOUN.test(part) ? part : " ",
      )
    : seatTerms(sheet.ass).replace(/^\s*(?:dump[- ]?truck|cake)\s*$/i, "huge");
  const buildSeat = SEAT_NOUN.test(seatTerms(sheet.build))
    ? appearanceCues(sheet.build)
        .filter((cue) => cue.field === "ass")
        .map((cue) => cue.phrase)
        .join(", ")
    : "";
  // Appearance cues carry positive phrases only. A denied silhouette in
  // prose still constrains a stored suggestion or seeded fallback.
  const exclusions = [...seatTerms(appearance).matchAll(NEGATED_SEAT)]
    .filter(
      (m) => (SEAT_NOUN.test(m[0]) || SEAT_LANDMARK.test(m[0])) && !noncurrent(m.input, m.index),
    )
    .map((m) => m[0]);
  const seat = readSeatCues(
    [cardSeat, seatField, buildSeat, ...exclusions],
    bodyTerms(anchor.build),
  );
  const build = { ...sheetBuild, ...direct };
  const statedHeight =
    card.height ??
    (extracted?.heightCm === undefined
      ? readHeight(anchor.height)
      : Math.round(extracted.heightCm));
  const waist = clamp(
    measuredOffset(direct.waist, extracted?.waistOffsetCm) ?? build.waist ?? 0,
    [-14, 24],
  );
  const hips = clamp(
    measuredOffset(direct.hips, extracted?.hipsOffsetCm) ?? (build.hips ?? 0) + 0.6 * seat.hips,
    [-12, 18],
  );
  const heightWords = readBuild(anchor.height).height;
  if (heightWords !== undefined) build.height = heightWords;
  const statedWeight = card.weight ?? extracted?.weightKg ?? readWeight(anchor.weight);
  const tapes = resolvedTapes(anchor, card, extracted);
  const { waistCm, hipsCm, bustGirth, underbust } = tapes;
  const {
    height,
    weight,
    bmi,
    clamped: weightClamped,
  } = resolveFrame({
    age,
    male,
    build,
    referenceHeight: reference?.stature,
    // A waist measured during pregnancy is still a shape constraint,
    // but it is poor evidence of underlying body mass.
    girths: heldGirths(
      waistCm !== undefined && readPregnancy(anchor.build, anchor.gender) ? undefined : waistCm,
      hipsCm,
    ),
    waist,
    hips,
    height: edits?.height ?? statedHeight,
    weight: statedWeight,
    editedWeight: edits?.weight,
    statedBmi: statedBmi(appearance) ?? statedBmi(`${sheet.build}, ${sheet.weight}`),
    inferredBmi: extracted?.bmi,
  });
  fact("height", `${height} cm`, statedHeight === height);
  fact("weight", `${weight} kg`, statedWeight !== undefined && !weightClamped);

  const measures = readMeasurements(
    anchor,
    bmi,
    typicalGirths(bmi, male, height).chest,
    extracted,
    appearance,
    card,
    tapes,
  );
  const regional = measuredTraits(
    sheetBuild.proportions ?? {},
    { ...direct.proportions, ...(seat.glutes === undefined ? {} : { glutes: seat.glutes }) },
    extracted?.proportions,
  );
  const proportions: FigureProportions = {
    ...DEFAULT_PROPORTIONS,
    legRatio: reference?.legRatio ?? DEFAULT_PROPORTIONS.legRatio,
    ...regional,
    bustGirth,
    ...(underbust === undefined ? {} : { underbustGirth: underbust }),
  };
  const glutes = proportions.glutes;
  const buildWords = anchor.build.trim();
  fact("build", buildWords === "" ? "Typical for the weight" : buildWords, buildWords !== "");

  // Keep the unspecified build while honouring a size stated on the original card.
  const hasBust = male < 0.5 || (male < 0.75 && measures.stated && measures.breast > 0);
  const breast = hasBust ? measures.breast : 0;
  if (hasBust) fact("bust", measures.label, measures.stated);

  const { skin, stated: skinStated } = readSkin(anchor, groups, appearance);
  fact(
    "skin",
    skinStated && anchor.skin.trim() !== ""
      ? anchor.skin
      : groupStated
        ? `Typical for ${anchor.ethnicity || "the person"}`
        : "Fair",
    skinStated && anchor.skin.trim() !== "",
  );
  const seed = explicitSeed !== undefined ? explicitSeed >>> 0 : figureSeed(anchor.name);
  const marks = facialMarks(sheet, appearance, face, seed);
  const beard = readBeard(appearance) ?? readBeard(sheet.face) ?? readBeard(sheet.hair, true);
  fact(
    "face",
    anchor.face === "" ? "Typical features" : anchor.face,
    FACE_TRAITS.some((trait) => face[trait] !== undefined),
  );
  const eyes = firstOf(cardWords("eyes"), EYE_WORDS) ?? firstOf(anchor.eyes, EYE_WORDS);
  const dark = groups.asian + groups.black + groups.middleEastern > 0.5;
  fact(
    "eyes",
    eyes === undefined ? (dark ? "Dark brown" : "Brown") : anchor.eyes,
    eyes !== undefined,
  );
  fact("hair", anchor.hair === "" ? "Typical for the person" : anchor.hair, anchor.hair !== "");
  const { pubic, stated: pubicStated } = readPubic(anchor.genitals, appearance);
  fact("grooming", PUBIC_LABELS[pubic], pubicStated);

  const activity =
    edits?.activity ?? direct.activity ?? extracted?.activity ?? build.activity ?? 1.4;
  const extraChestCues = cues
    .filter(
      ({ field, phrase }) => field === "breasts" && !anchor.breasts.toLowerCase().includes(phrase),
    )
    .map(({ phrase }) => phrase)
    .join(", ");
  const breastsBase = extraChestCues
    ? anchor.breasts
      ? `${anchor.breasts}, ${extraChestCues}`
      : extraChestCues
    : anchor.breasts;
  const intimate = readIntimate({
    statedBreasts: cues
      .filter(({ field, noun }) => field === "breasts" && !isNippleAppearanceNoun(noun))
      .map(({ phrase }) => phrase)
      .join(", "),
    suggestedBreasts: extracted?.intimate?.breasts,
    suggestedNipples: extracted?.intimate?.nipples,
    measuredBreasts: measures.pair,
    sideImplants: measures.sideImplants,
    addedImplants: hasBust ? measures.added : undefined,
    breastsText:
      measures.augmented === false
        ? breastsBase.replace(/\b(?:silicone|augmented|implants?|boob job)\b/gi, "")
        : measures.augmented
          ? `augmented, ${breastsBase}`
          : breastsBase,
    seat,
    suggestedButt: extracted?.intimate?.butt,
    buttShapeOverride: edits?.intimate?.buttShape,
    genitalsText: anchor.genitals,
    vulvaText: [vulvaCues(appearance), anchor.genitals].filter(Boolean).join(", "),
    suggestedVulva: extracted?.intimate?.vulva,
    skinText: anchor.skin,
    negativeAppearanceText: nippleNegativeCues(appearance),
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
    nippleShapeOverride: edits?.intimate?.nippleShape,
  });

  return {
    male,
    age,
    height,
    weight,
    activity,
    waist,
    hips,
    // A shape edit releases only its own tape. Check accuracy after replacing
    // measurements so an old out-of-range value cannot mark a new pair as estimated.
    girths: heldGirths(
      edits?.waistCm ?? (edits?.waist === undefined ? waistCm : undefined),
      edits?.hipsCm ?? (edits?.hips === undefined ? hipsCm : undefined),
    ),
    breast,
    proportions,
    // A missing description supplies no evidence for a particular head prior.
    // Keep the existing colour and body defaults independent of that choice.
    groups:
      groupStated || anchor.ethnicity.trim()
        ? groups
        : { middleEastern: 0.25, asian: 0.25, white: 0.25, black: 0.25 },
    ...(FIGURE_GROUPS.some((key) => groups[key] !== faceGroups[key]) && { faceGroups }),
    ...references,
    ...(sources.length && {
      faceVariation: {
        masks: sources.map((row) => figureSeed(`face:${row}`)),
        weight: 1 / sourceCount,
      },
    }),
    face,
    ...marks,
    skin,
    eyes: eyes ??
      firstOf(dark ? "dark brown" : "brown", EYE_WORDS) ?? {
        inner: [0.16, 0.075, 0.03],
        outer: [0.075, 0.036, 0.016],
      },
    hair: readHair(anchor, male, age, groups),
    beard: male < 0.5 ? "none" : (beard ?? "none"),
    ...(beard === "none" ? { cleanShaven: true as const } : {}),
    pubic,
    intimate,
    seed,
    facts,
  };
}

/** The EU cup a volume comes to on a band. */
function cupOf(ml: number, band: number): string {
  const shift = bandShift(band);
  const cup = CUPS.find((_, index) => ml <= cupEdge(Math.max(1, index + 1 + shift)) * 1.001);
  return cup ? `EU ${band}${cup}` : `${ml} mL per side`;
}
