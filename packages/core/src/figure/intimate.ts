import type {
  BreastProfile,
  BreastShape,
  ButtShape,
  FigureGroup,
  FigureIntimate,
  ForeskinKind,
  LabiaMinoraKind,
  NippleProfile,
  NippleShape,
  VulvaShape,
} from "./spec.ts";
import { breastVolumeFor } from "./spec.ts";
import {
  attachedNipple,
  BUST_NOUN_SRC,
  breastDegrees,
  firstOf,
  hasSeatSize,
  SEAT_GLUTE_WORDS,
  SEAT_IMPLIED,
  SEAT_MODIFIER,
  SEAT_NOUN,
  SEAT_SHAPES,
  SEAT_VERY_FULL,
  SEAT_WORDS,
  seatDegrees,
  type Words,
} from "./words.ts";

/*
 * Parses intimate anatomical variations (nipples/areolae, penis/scrotum, and
 * vulva/labia) from card fields while filling unstated traits from realistic
 * skin-tone, ancestry, age, body-composition and per-person seeded distributions.
 * Each trait group uses its own deterministic PRNG stream and unconditional
 * baseline draws so editing one trait never rerolls unrelated seeded defaults.
 */

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Deterministic Mulberry32 generator seeded from the character's stable seed. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PAREN_PART_CONTENT =
  /\b(?:skin(?:ned)?|complexion|breasts?|bust|chest|boobs?|tits?|nipples?|nips?|areolas?|areolae|(?:montgomery(?:['’]s)?|areolar)\s*(?:glands?|tubercles?|bumps?)|balls?|scrotum|testes|testicles|sac|foreskin|prepuce|head|glans|tip|hair|pubic|pubes|bush|patch|strip|runway|triangle|regrowth|regrowing|regrown|stubble|stubbly|grooming|penis|cock|dick|phallus|shaft|vulva|vagina|pussy|labia|majora|minora|clit(?:oris)?|hood|mound|mons|vestibule|fourchette)\b/i;
const PAREN_CLAUSE_CONTENT = new RegExp(`\\d|${PAREN_PART_CONTENT.source}`, "i");

const AND_BOUNDARY_NOUN =
  /\d|\b(?:skin(?:ned)?|complexion|breasts?|bust|chest|boobs?|tits?|nipples?|nips?|areolas?|areolae|(?:montgomery(?:['’]s)?|areolar)\s*(?:glands?|tubercles?|bumps?)|buds?|tips?|penis|cock|dick|phallus|shaft|member|scrotum|testes|testicles|balls?|sac|foreskin|prepuce|head|glans|vulva|vagina|pussy|labia|majora|minora|lips?|clit(?:oris)?|hood|mound|mons|vestibule|fourchette|hair|pubic|pubes|bush|patch|strip|runway|triangle|regrowth|regrowing|regrown|stubble|stubbly|grooming)\b/i;

const PRENOMINAL_MOD_WORD =
  "(?:not|never|very|too|really|quite|rather|slightly|somewhat|fairly|moderately|extremely|remarkably|strikingly|particularly|overly|deeply|lightly|softly|darkly|pale|light|dark|deep|soft|baby|dusty|bright|shell|small|tiny|petite|delicate|dainty|little|modest|medium|ample|large|big|huge|oversized|wide|broad|narrow|slim|slender|thin|thick|fat|stout|chunky|heavy|full|plump|puffy|puffed|poofy|mounded|raised|pillowy|fleshy|round(?:ed)?|circular|oval|flat|flush|low[- ]?profile|barely[- ]?raised|prominent|protruding|projecting|elongated|pronounced|visible|extra|noticeable|subtle|defined|distinct|crisp|sharp|feathered|blended|blurred|soft[- ]?edged|long|short|tall|perky|pert|firm|taut|tight|stiff|jutting|pebble[- ]?hard|pencil[- ]?eraser|resilient|tender|supple|yielding|squishy|sensitive|responsive|erectable|retractile|shy|bold|pointed|pointy|conical|cone[- ]?shaped|bullet[- ]?shaped|tapered|bulbous|mushroom|wide[- ]?based|button|pebble|inverted|recessed|inward|dimpled|innie|sunken|indented|swollen|domed|stubby|erect|hard|classic|normal|regular|typical|standard|pink|rosy|rose|mauve|berry|plum|peach(?:y)?|coral|blush|brown|tan|caramel|cinnamon|tawny|honey|chocolate|mocha|cocoa|espresso|ebony|black|red|blonde?|auburn|ginger|grey|gray|white|smooth|sleek|unblemished|textured|bumpy|pebbled|ridged|wrinkled|crinkled|freckled|mottled|ruffled|scalloped|frilly|winged|flared|draping|hanging|asymmetric(?:al)?|uneven|curly|wavy|straight|coarse|sparse|bushy|dense|neat|cropped|fluffy|wispy|silky|saucer|silver[- ]?dollar|dinner[- ]?plate|dime(?:[- ]?sized)?|generous|expansive)";
const BARE_PRENOMINAL_MOD = new RegExp(
  `^${PRENOMINAL_MOD_WORD}(?:\\s+(?:and\\s+)?${PRENOMINAL_MOD_WORD})*$`,
  "i",
);
const CLAUSE_CONNECTOR_TAIL = new RegExp(
  `\\b(?:on|over|in|by|around|surround(?:s|ing|ed)?|against|atop|under|beneath|within|inside|fram(?:e|es|ing|ed)|encircl(?:e|es|ing|ed)|ring(?:s|ing|ed)?|through|into|onto|bear(?:s|ing)?|hav(?:e|ing)|has|show(?:s|ing|ed|n)?|featur(?:e|es|ing|ed)|top(?:s|ping|ped)?|cap(?:s|ping|ped)?|tip(?:s|ping|ped)?|protrud(?:e|es|ing|ed)|sit(?:s|ting)?|rest(?:s|ing|ed)?|perch(?:es|ing|ed)?)\\s+${PRENOMINAL_MOD_WORD}(?:\\s+(?:and\\s+)?${PRENOMINAL_MOD_WORD})*$`,
  "i",
);

/**
 * Splits text into punctuation/conjunction clauses without breaking decimals (`7.5`),
 * modifier-only parentheticals (`nipples (dark and large)`), or coordinated pre-nominal
 * adjectives modifying one shared noun (`large smooth and pink nipples`,
 * `large areolas surround small round and pink nipples`). Independent clauses
 * such as `right larger and small nipples` or `well endowed and neatly trimmed pubic hair`
 * stay separate. Pass `splitNumericParens = false` for chest/skin filtering so numeric
 * local parentheticals (`nipples (large, 8 mm)`) remain attached to their owning noun.
 */
export function normalizeModifierParens(text: string, splitNumericParens = true): string {
  const parenBreak = splitNumericParens ? PAREN_CLAUSE_CONTENT : PAREN_PART_CONTENT;
  return text.replace(/[([]([^()[\]]*)[)\]]/g, (_m, inner: string) =>
    parenBreak.test(inner)
      ? `, ${inner}, `
      : ` ${inner.replace(/[,;/]+|\b(?:and|with|but)\b/gi, " ")} `,
  );
}

export function splitClauses(text: string, splitNumericParens = true): string[] {
  const normalized = normalizeModifierParens(text, splitNumericParens);
  const out: string[] = [];
  for (const seg of normalized.split(/[,;\n/]+|(?<!\d)\.(?!\d)|\bwith\b|\bbut\b/i)) {
    const rawParts = seg
      .split(/\band\b/i)
      .map((part) => part.trim())
      .filter((part) => part !== "");
    const sub: string[] = [];
    for (let idx = 0; idx < rawParts.length; idx++) {
      const part = rawParts[idx];
      if (part === undefined) continue;
      const prev = sub[sub.length - 1];
      const hasLaterNoun = rawParts.slice(idx).some((p) => AND_BOUNDARY_NOUN.test(p));
      if (
        prev !== undefined &&
        hasLaterNoun &&
        (BARE_PRENOMINAL_MOD.test(prev) || CLAUSE_CONNECTOR_TAIL.test(prev))
      ) {
        sub[sub.length - 1] = `${prev} and ${part}`;
      } else {
        sub.push(part);
      }
    }
    out.push(...sub);
  }
  return out;
}

const HAIR_ONLY_NOUN =
  /\b(?:pubic\s+hair|hair|pubes|bush|patch|strip|runway|triangle|regrowth|stubble|grooming)\b/i;
const PELVIC_SKIN_HEAD_SRC =
  "(?:penis|cock|dick|phallus|shaft|scrotum|testes|testicles|balls|glans|head|foreskin|prepuce|vulva|vagina|pussy|labia|majora|minora|lips|clit(?:oris)?|hood|mound|mons|skin|flesh|edges?|margins?|rims?)";
const PELVIC_SKIN_NOUN = new RegExp(`\\b${PELVIC_SKIN_HEAD_SRC}\\b`, "i");
const SKIN_ADJ_BEFORE_NOUN =
  "(?:inner|outer|upper|lower|major|minor|soft|smooth|sleek|delicate|plump|puffy|pillowy|fleshy|full|thin|thick|bare|hairless|shaved|exposed|visible|flushed|rosy|pink|pale|light|dark|deep|brown|ruffled|scalloped|frilly|crinkled|crenulated|winged|flared|draping|hanging|prominent|protruding|long|short|small|petite|large|tucked|hidden|parted|open|closed|asymmetric(?:al)?|uneven|curved|straight|intact|uncut|circumcised|hooded|swollen|taut|tight|compact)";
const HAIR_PRED_WORD =
  "(?:(?:very|quite|fairly|naturally|neatly|closely|lightly|deeply|slowly|freshly)\\s+)?(?:pale|light|dark|deep|black|jet[- ]?black|brown|brunette|blonde?|golden|red|auburn|ginger|copper|grey|gray|silver|white|pink|dyed|trimmed|untrimmed|shaved|shaven|clean[- ]?shaven|unshaven|unshaved|waxed|brazilian|hollywood|lasered|depilated|natural|bushy|thick|dense|full|sparse|thin|fine|curly|wavy|straight|coarse|soft|short|long|cropped|stubbly|prickly|regrowing|regrown|fluffy|wispy|silky|untamed|overgrown|groomed|manicured|shaped|bare|bald|hairless)(?:\\s+(?:brown|black|blonde?|red|pink|grey|gray))?";
const HAIR_POST_PRED_RE = new RegExp(
  `\\b(?:pubic\\s+hair|hair|pubes|bush|patch|strip)\\s+(?:is|are|looks?|appears?|grows?)\\s+${HAIR_PRED_WORD}(?:\\s+(?:and|or)\\s+(?!${HAIR_PRED_WORD}(?:\\s+${SKIN_ADJ_BEFORE_NOUN}){0,3}\\s+${PELVIC_SKIN_HEAD_SRC}\\b)${HAIR_PRED_WORD})*\\b`,
  "gi",
);
const LOCAL_HAIR_PHRASE = new RegExp(
  `\\b(?:(?!\\b(?:penis|cock|dick|phallus|shaft|scrotum|balls|glans|vulva|vagina|pussy|labia|lips|clit(?:oris)?|hood|skin|flesh)\\b)[a-z-]+\\s+){0,3}(?:pubic\\s+hair|hair|pubes|bush|patch|strip)(?:\\s+${HAIR_PRED_WORD})?\\b`,
  "gi",
);

/** Removes hair-scoped clauses and phrases (including post-nominal hair predicates) so pubic hair colour never tints pelvic skin pigmentation. */
function withoutHairText(text: string): string {
  const preCleaned = text.replace(HAIR_POST_PRED_RE, " ");
  const kept: string[] = [];
  for (const clause of splitClauses(preCleaned)) {
    if (!HAIR_ONLY_NOUN.test(clause)) {
      kept.push(clause);
    } else if (PELVIC_SKIN_NOUN.test(clause)) {
      const cleaned = clause.replace(LOCAL_HAIR_PHRASE, " ").trim();
      if (cleaned !== "") kept.push(cleaned);
    }
  }
  return kept.join(", ");
}

const NIPPLE_NOUN = /\b(?:nipples?|nips?|areolas?|areolae|buds?|tips?)\b/i;
const GLAND_NOUN_SRC = "(?:montgomery(?:['’]s)?|areolar)\\s*(?:glands?|tubercles?|bumps?)";
const GLAND_NOUN = new RegExp(`\\b${GLAND_NOUN_SRC}\\b`, "i");
const NIPPLE_OR_GLAND_NOUN = new RegExp(
  `\\b(?:nipples?|nips?|areolas?|areolae|buds?|tips?|${GLAND_NOUN_SRC})\\b`,
  "i",
);
const AREOLA_NOUN = /\b(?:areolas?|areolae)\b/i;
const GLAND_MOD =
  "(?:an?|very|too|really|any|noticeable|visible|prominent|raised|large|pronounced|bumpy|pebbled|extra|distinct)";
const NEG_GLAND_SRC =
  `\\b(?:no|not|without|never|lack(?:s|ing)?|free\\s+of)\\s+${GLAND_MOD}?(?:\\s*(?:,|or|nor|and)?\\s*${GLAND_MOD}){0,5}\\s*${GLAND_NOUN_SRC}\\b` +
  `|\\b${GLAND_NOUN_SRC}\\s+(?:are|is|look(?:s)?|seem(?:s)?|stay(?:s)?|remain(?:s)?)\\s+(?:not|never|hardly|barely|scarcely)(?:\\s*(?:,|or|nor|and)?\\s*${GLAND_MOD}){1,5}\\b`;
const NEG_GLAND_RE = new RegExp(NEG_GLAND_SRC, "gi");
const HAS_NEG_GLAND_RE = new RegExp(NEG_GLAND_SRC, "i");
const OTHER_BODY_NOUN = new RegExp(
  `\\b(?:skin|complexion|freckles?|scars?|moles?|spots?|blemishes?|acne|${BUST_NOUN_SRC}|cleavage|mounds?|globes?|orbs?|twins?|melons?)\\b`,
  "i",
);

const PRIMARY_MALE_NOUN =
  /\b(?:penis|cock|dick|phallus|shaft|scrotum|testes|testicles|balls|glans)\b/i;
const PRIMARY_FEMALE_NOUN =
  /\b(?:vulva|vagina|pussy|labia|labium|majora|minora|clitoris|clit|vestibule|fourchette)\b/i;
const SECONDARY_MALE_HINT =
  /\b(?:foreskin|prepuce|uncircumcised|circumcised|uncut|grower|shower|erect|flaccid)\b/i;
const SECONDARY_FEMALE_HINT = /\b(?:innie|outie|mound|mons)\b/i;

const ANATOMY_NEG_TERM =
  "(?:labia\\s+(?:minora|majora)|(?:(?:inner|outer)(?:\\s+(?:and|or)\\s+(?:inner|outer))?)\\s+(?:labia|lips?)|clitoral\\s+(?:hood|glans)|pubic\\s+mound|mons\\s+pubis|penis|cock|dick|phallus|shaft|scrotum|testes|testicles|balls|glans|foreskin|prepuce|uncircumcised|circumcised|uncut|grower|shower|vulva|vagina|pussy|labia|labium|majora|minora|clitoris|clit|innie|outie|mound|mons|vestibule|fourchette)";
const ANATOMY_QUALIFIER =
  "(?:a|an|any|real|visible|external|internal|intact|functional|prominent|protruding|exposed|hanging|dangling|pendulous|draped|small|large|big|tiny|petite|full|puffy|plump|pubic|male|female)";
const QUALIFIED_ANATOMY_NEG_TERM = `(?:${ANATOMY_QUALIFIER}\\s+){0,3}${ANATOMY_NEG_TERM}`;
const NEGATED_ORGAN_LIST = new RegExp(
  `\\b(?:no|not|neither|without|lacks?|missing|never)\\s+${QUALIFIED_ANATOMY_NEG_TERM}(?:\\s+(?:or|nor)\\s+${QUALIFIED_ANATOMY_NEG_TERM})*\\b|\\b(?:foreskin|prepuce)\\s+(?:removed|gone|absent)\\b`,
  "gi",
);

function genitalWording(text: string): string {
  return text
    .replace(/\binn(?:ie|y|ies)\b/gi, "innie")
    .replace(/\boutt?(?:ie|y|ies)\b/gi, "outie")
    .replace(/’/g, "'")
    .replace(/\b(is|are|do|does|has|have)n't\b/gi, "$1 not")
    .replace(/\b(?:not|never)\s+have\b/gi, "without");
}

function resolveAnatomy(genitalsText: string, male: number): "male" | "female" {
  // Strip negated organ and secondary hint mentions ("no penis", "no foreskin", "foreskin removed") first.
  const positive = genitalWording(genitalsText)
    .replace(NEGATED_ORGAN_LIST, " ")
    .replace(/\bclitoral\s+glans\b/gi, "clitoris");
  const hasPrimaryMale = PRIMARY_MALE_NOUN.test(positive);
  const hasPrimaryFemale = PRIMARY_FEMALE_NOUN.test(positive);
  if (hasPrimaryMale && !hasPrimaryFemale) return "male";
  if (hasPrimaryFemale && !hasPrimaryMale) return "female";
  if (!hasPrimaryMale && !hasPrimaryFemale) {
    const hasSecondaryMale = SECONDARY_MALE_HINT.test(positive);
    const hasSecondaryFemale = SECONDARY_FEMALE_HINT.test(positive);
    if (hasSecondaryMale && !hasSecondaryFemale) return "male";
    if (hasSecondaryFemale && !hasSecondaryMale) return "female";
  }
  return male > 0.5 ? "male" : "female";
}

interface BreastPreset {
  upperFullness: number;
  lowerFullness: number;
  spacing: number;
  splay: number;
  projection: number;
  conicality: number;
  ptosis: number;
  firmness: number;
  heightOffset: number;
}

const BREAST_PRESETS: Readonly<Record<BreastShape, BreastPreset>> = {
  round: {
    upperFullness: 1.24,
    lowerFullness: 1.12,
    spacing: -0.04,
    splay: -0.02,
    projection: 1.04,
    conicality: 0.72,
    ptosis: 0.18,
    firmness: 0.68,
    heightOffset: 0.1,
  },
  perky: {
    upperFullness: 0.94,
    lowerFullness: 1.08,
    spacing: 0.02,
    splay: 0.02,
    projection: 1.04,
    conicality: 0.9,
    ptosis: 0.08,
    firmness: 0.86,
    heightOffset: 0.22,
  },
  augmented: {
    upperFullness: 1.28,
    lowerFullness: 1.24,
    spacing: -0.1,
    splay: -0.02,
    projection: 1.08,
    conicality: 0.72,
    ptosis: 0.08,
    firmness: 0.94,
    heightOffset: 0.11,
  },
  full: {
    upperFullness: 1.22,
    lowerFullness: 1.32,
    spacing: -0.1,
    splay: 0.06,
    projection: 1.12,
    conicality: 0.76,
    ptosis: 0.34,
    firmness: 0.46,
    heightOffset: 0.02,
  },
  teardrop: {
    upperFullness: 0.76,
    lowerFullness: 1.18,
    spacing: 0.04,
    splay: 0.1,
    projection: 1.04,
    conicality: 0.94,
    ptosis: 0.34,
    firmness: 0.54,
    heightOffset: 0.0,
  },
  bell: {
    upperFullness: 0.58,
    lowerFullness: 1.42,
    spacing: 0.06,
    splay: 0.14,
    projection: 1.06,
    conicality: 0.86,
    ptosis: 0.62,
    firmness: 0.34,
    heightOffset: -0.1,
  },
  athletic: {
    upperFullness: 0.94,
    lowerFullness: 0.84,
    spacing: 0.18,
    splay: 0.16,
    projection: 0.78,
    conicality: 0.86,
    ptosis: 0.11,
    firmness: 0.82,
    heightOffset: 0.18,
  },
  eastWest: {
    upperFullness: 0.82,
    lowerFullness: 1.06,
    spacing: 0.18,
    splay: 0.66,
    projection: 1.0,
    conicality: 0.98,
    ptosis: 0.32,
    firmness: 0.52,
    heightOffset: 0.0,
  },
  sideSet: {
    upperFullness: 0.88,
    lowerFullness: 1.08,
    spacing: 0.54,
    splay: 0.26,
    projection: 0.94,
    conicality: 0.86,
    ptosis: 0.28,
    firmness: 0.56,
    heightOffset: 0.02,
  },
  closeSet: {
    upperFullness: 1.14,
    lowerFullness: 1.12,
    spacing: -0.32,
    splay: -0.14,
    projection: 1.08,
    conicality: 0.82,
    ptosis: 0.24,
    firmness: 0.62,
    heightOffset: 0.08,
  },
  slender: {
    upperFullness: 0.7,
    lowerFullness: 0.98,
    spacing: 0.1,
    splay: 0.04,
    projection: 1.08,
    conicality: 1.06,
    ptosis: 0.36,
    firmness: 0.5,
    heightOffset: -0.02,
  },
  conical: {
    upperFullness: 0.78,
    lowerFullness: 0.88,
    spacing: 0.04,
    splay: -0.1,
    projection: 1.02,
    conicality: 1.22,
    ptosis: 0.16,
    firmness: 0.68,
    heightOffset: 0.08,
  },
  relaxed: {
    upperFullness: 0.48,
    lowerFullness: 1.4,
    spacing: 0.12,
    splay: 0.22,
    projection: 1.08,
    conicality: 0.94,
    ptosis: 0.92,
    firmness: 0.18,
    heightOffset: -0.26,
  },
  asymmetric: {
    upperFullness: 0.84,
    lowerFullness: 1.14,
    spacing: 0.06,
    splay: 0.12,
    projection: 1.02,
    conicality: 0.94,
    ptosis: 0.36,
    firmness: 0.52,
    heightOffset: 0.0,
  },
};

export function breastShapePreset(shape: BreastShape): BreastPreset {
  return { ...BREAST_PRESETS[shape] };
}

/** Deterministic bilateral breast asymmetry for a chosen shape preset. */
export function breastShapeAsymmetry(shape: BreastShape, seed: number): number {
  const roll = prng((seed ^ 0x51a7b319) >>> 0);
  const sign = roll() < 0.56 ? 1 : -1;
  const mag =
    shape === "asymmetric"
      ? 0.16 + 0.06 * roll()
      : shape === "augmented"
        ? 0.005 + 0.01 * roll()
        : 0.015 + 0.035 * roll();
  return clamp(sign * mag, -0.24, 0.24);
}

const BREAST_BODY_NOUN = new RegExp(`\\b${BUST_NOUN_SRC}\\b`, "i");
const BREAST_LOCAL_NIPPLE = new RegExp(
  `\\b(?:(?:bearing|having|showing|featuring)\\s+)?(?:(?!\\b${BUST_NOUN_SRC}\\b)(?:and\\s+)?[a-z-]+\\s+){0,6}(?:nipples?|nips?|areolas?|areolae|buds?|tips?|${GLAND_NOUN_SRC})\\b`,
  "gi",
);
// Only group comma-separated gland modifiers after an explicit introduction ("with firm, visible areolar glands")
// so a preceding breast predicate ("breasts are asymmetric, prominent Montgomery glands") keeps its clause boundary.
const WITH_GLAND_COMMA_GROUP = new RegExp(
  `(\\b(?:with|bearing|featuring|having|has|have|showing)\\s+)((?:${PRENOMINAL_MOD_WORD}(?:\\s*,\\s*|\\s+and\\s+|\\s+)){1,6})(?=${GLAND_NOUN_SRC}\\b)`,
  "gi",
);
const SINGLE_PRENOMINAL_MOD = new RegExp(
  `^${PRENOMINAL_MOD_WORD}(?:\\s+${PRENOMINAL_MOD_WORD})*$`,
  "i",
);
const BARE_GLAND_NP = new RegExp(`^(?:${PRENOMINAL_MOD_WORD}\\s+){0,4}${GLAND_NOUN_SRC}\\b`, "i");
const GLAND_NP_REJECT =
  /^(?:no|not|never|without|her|his|their|she|he|they|its|the|an?|some|many|few|several)\b|\b(?:is|are|was|were|be|been|have|has|had|looks?|seems?|appears?|sits?|stays?|remains?)\b/i;

// Specific silhouettes outrank general fullness. Match the same terms
// in the dedicated field, scoped appearance prose and negated lists.
const BREAST_TERMS: readonly (readonly [BreastShape, string])[] = [
  [
    "augmented",
    `silicone|augmented|implants?|enhanced|bolt[- ]?ons?|fake\\s*${BUST_NOUN_SRC}|boob[- ]?job|surgically[- ]?enhanced`,
  ],
  [
    "eastWest",
    "east[- ]?(?:and[- ]?)?west|outward[- ]?(?:pointing|facing|angled)|splayed|divergent",
  ],
  ["sideSet", "side[- ]?set|wide[- ]?set|widely[- ]?spaced|far[- ]?apart|wide[- ]?spaced"],
  [
    "closeSet",
    "close[- ]?set|closely[- ]?spaced|close[- ]?together|narrow[- ]?gap|touching|deep[- ]?cleavage",
  ],
  [
    "conical",
    "conical|cone[- ]?(?:shaped|like)|point(?:ed|y)|(?:torpedo(?:es)?|bullets?|rockets?)(?:[- ]?(?:shaped|like))?|tapered|tubular|tuberous",
  ],
  ["bell", "bell(?:[- ]?(?:shaped|like))?|pear[- ]?(?:shaped|like)|bottom[- ]?heavy"],
  [
    "relaxed",
    "relaxed|pendulous|ptotic|ptosis|(?:low[- ]?|heavy[- ]?|free[- ]?)?hanging|hangs?[- ]?(?:low|down)|sag(?:gy|ging|s)?|droop(?:s|y|ing)?|downturned",
  ],
  ["athletic", "athletic|muscular|broad[- ]?based|shallow|compact[- ]?firm"],
  ["slender", "slender|narrow[- ]?based|elongated|long[- ]?(?:and[- ]?)?narrow"],
  [
    "teardrop",
    "(?:tear|rain|water)[- ]?drops?(?:[- ]?shaped)?|drop[- ]?shaped|natural[- ]?slope|slop(?:ed|ing)[- ]?upper|ski[- ]?slope",
  ],
  [
    "round",
    "round(?:ed)?|spherical|globular|orb[- ]?shaped|full[- ]?round|apple[- ]?shaped|hemispherical",
  ],
  [
    "perky",
    "perky|pert|upturned|buoyant|high[- ]?set|lifted|youthful|upward[- ]?(?:facing|pointing)|sprightly",
  ],
  [
    "full",
    "full[- ]?bodied|lush|plush[- ]?full|plump|voluminous|full(?![- ](?:upper|lower|of|cups?|volume)\\b)",
  ],
  ["asymmetric", "asymmetric(?:al)?|uneven|lopsided|mismatched|unequal"],
];
const BREAST_SHAPE_PATTERNS = BREAST_TERMS.map(
  ([shape, terms]) => [shape, new RegExp(`\\b(?:${terms})\\b`, "i")] as const,
);
const SHAPE_WORD = new RegExp(`^(?:${BREAST_TERMS.map(([, terms]) => terms).join("|")})$`, "i");

export function isBreastShape(word: string): boolean {
  // In prose an implant is a noun with its own scope, e.g. a dental
  // implant in a list of features. Its type is checked by implantStatus.
  return !/^implants?$/i.test(word) && SHAPE_WORD.test(word);
}

const NEG_DET = "(?:(?:an?|any|the)\\s+)?(?:(?:very|too|really|overly)\\s+)?";
const CONTOUR_TERMS = [
  ...BREAST_TERMS.map(([, terms]) => terms),
  "full[- ]?(?:upper|lower)|top[- ]?heavy|heavy[- ]?lower|prominent[- ]?projection|wide[- ]?based",
  "upright|firm|low[- ]?set|soft|plush|projected|(?:low|high)[- ]?profile|anatomic(?:al)?",
].join("|");
const HAS_CONTOUR = new RegExp(`\\b(?:${CONTOUR_TERMS})\\b`, "i");
const NEG_BREAST_TERM = [
  "(?:(?:silicone|saline|gel|gummy[- ]?bear|cosmetic)\\s+)?(?:breast\\s+)?implants?",
  CONTOUR_TERMS,
  "fake|big|large|huge|small|tiny|full",
].join("|");
const NEG_BREAST_NOUN = BUST_NOUN_SRC;
const NEG_BREAST_ITEM = `(?:${NEG_BREAST_TERM})(?:\\s+${NEG_DET}(?:${NEG_BREAST_TERM}))*(?:\\s+${NEG_BREAST_NOUN})?`;
const NEG_BREAST_RE = new RegExp(
  `\\b(?:not|never|no|without|neither)\\s+${NEG_DET}(${NEG_BREAST_ITEM}(?:\\s+(?:or|nor)\\s+${NEG_DET}${NEG_BREAST_ITEM})*)\\b`,
  "gi",
);

function breastDescriptorText(breastsText: string): string {
  const grouped = normalizeModifierParens(
    breastsText.replace(
      WITH_GLAND_COMMA_GROUP,
      (_, intro: string, mods: string) => intro + mods.replace(/,/g, " "),
    ),
    true,
  );
  const kept: string[] = [];
  // Keep hard boundaries intact so standalone gland lists starting a sentence or field
  // ("EU 75C. Firm, visible areolar glands.") drop their leading modifiers while explicit
  // breast predicates ("EU 75C. Round and firm, no visible Montgomery glands.") stay intact.
  for (const segment of grouped.split(/[;!?\r\n]+|(?<!\d)\.(?!\d)|\b(?:with|but)\b/i)) {
    const clauses = splitClauses(segment);
    for (let i = 0; i < clauses.length; i++) {
      const clause = clauses[i];
      if (clause === undefined) continue;
      if (!NIPPLE_OR_GLAND_NOUN.test(clause)) {
        if (i === 0 && SINGLE_PRENOMINAL_MOD.test(clause)) {
          let j = 1;
          while (j < clauses.length && SINGLE_PRENOMINAL_MOD.test(clauses[j] ?? "")) j++;
          const owner = clauses[j];
          if (
            owner !== undefined &&
            GLAND_NOUN.test(owner) &&
            !BREAST_BODY_NOUN.test(owner) &&
            !GLAND_NP_REJECT.test(owner) &&
            BARE_GLAND_NP.test(owner)
          ) {
            i = j;
            continue;
          }
        }
        kept.push(clause);
      } else if (BREAST_BODY_NOUN.test(clause)) {
        const cleaned = clause.replace(BREAST_LOCAL_NIPPLE, " ").trim();
        if (cleaned !== "") kept.push(cleaned);
      }
    }
  }
  return kept.join(", ");
}

export function readBreasts(
  breastsText: string,
  breastMl: number,
  age: number,
  activity: number,
  seed: number,
  options?: {
    stated?: string;
    suggested?: Partial<BreastPreset & { shape: BreastShape; asymmetry: number }> | undefined;
    shared?: BreastProfile;
    naturalBase?: boolean;
  },
): FigureIntimate["breasts"] {
  const rand = prng(seed ^ 0x4f7a2d91);
  // Unconditional draws so editing one descriptor never perturbs unrelated seeded variations.
  const rShape = rand();
  const rUpper = rand();
  const rLower = rand();
  const rSpace = rand();
  const rSplay = rand();
  const rProj = rand();
  const rCon = rand();
  const rPtosis = rand();
  const rAsymSign = rand();
  const rAsymMag = rand();
  const rHeight = rand();
  const rFirm = rand();

  const raw = breastDegrees(breastDescriptorText(breastsText));
  const excluded = new Set<BreastShape>();
  if (options?.naturalBase) excluded.add("augmented");
  let negatedPerky = false;
  let negatedSaggy = false;
  let negatedAsym = false;

  const cleaned = raw.replace(NEG_BREAST_RE, (full) => {
    for (const [shape, re] of BREAST_SHAPE_PATTERNS) {
      if (re.test(full)) excluded.add(shape);
    }
    if (excluded.has("perky") || /\b(?:firm|upright)\b/i.test(full)) negatedPerky = true;
    if (excluded.has("relaxed")) negatedSaggy = true;
    if (excluded.has("asymmetric")) negatedAsym = true;
    return " ";
  });

  // Prefer a complete cue in the original prose to a condensed summary.
  // An explicit implant still determines the material under that contour.
  const named = (words: string) =>
    BREAST_SHAPE_PATTERNS.find(
      ([candidate, re]) => !excluded.has(candidate) && re.test(words),
    )?.[0];
  const summary = named(cleaned);
  const local = options?.stated ? named(breastDescriptorText(options.stated)) : undefined;
  // Fullness and asymmetry can accompany a more specific contour. A
  // short phrase from the prose must not erase one recorded in the sheet.
  const explicitShape =
    local && local !== "full" && local !== "asymmetric" && summary !== "augmented"
      ? local
      : (summary ?? local);
  const hasAsymWord =
    !negatedAsym && /\b(?:asymmetric(?:al)?|uneven|lopsided|mismatched|unequal)\b/i.test(cleaned);
  const fallback = options?.shared?.shape;
  let shape = explicitShape ?? (fallback && !excluded.has(fallback) ? fallback : undefined);
  if (shape === undefined) {
    // Realistic natural population distribution weighted gently by athleticism, age, and volume.
    const table: readonly [number, BreastShape][] =
      activity >= 2.8 && breastMl < 360
        ? [
            [0.3, "athletic"],
            [0.52, "perky"],
            [0.7, "teardrop"],
            [0.82, "round"],
            [0.9, "sideSet"],
            [0.95, "conical"],
            [1, "eastWest"],
          ]
        : breastMl >= 560
          ? [
              [0.26, "teardrop"],
              [0.44, "full"],
              [0.62, "bell"],
              [0.76, "round"],
              [0.86, "relaxed"],
              [0.93, "closeSet"],
              [1, "sideSet"],
            ]
          : [
              [0.24, "teardrop"],
              [0.38, "perky"],
              [0.52, "round"],
              [0.62, "full"],
              [0.71, "bell"],
              [0.79, "eastWest"],
              [0.86, "sideSet"],
              [0.92, "closeSet"],
              [0.96, "conical"],
              [1, "athletic"],
            ];
    for (const [cut, candidate] of table) {
      if (rShape < cut && !excluded.has(candidate)) {
        shape = candidate;
        break;
      }
    }
    if (shape === undefined) {
      shape = table.find(([, c]) => !excluded.has(c))?.[1] ?? "teardrop";
    }
  }

  const preset = BREAST_PRESETS[shape];
  const implanted = shape === "augmented";
  const agePtosis = implanted ? 0 : clamp((age - 26) / 50, 0, 1) * 0.24;
  const volPtosis = !implanted && breastMl > 0 ? clamp((breastMl - 340) / 1400, -0.05, 0.2) : 0;
  const volLower = breastMl > 0 ? clamp((breastMl - 340) / 1600, -0.06, 0.14) : 0;
  const firm = shape === "perky" || shape === "athletic" || shape === "round";

  // Apply local modifiers to the fitted pair. An explicitly different
  // silhouette starts from its own preset, without the other shape's cues.
  const inherited = !explicitShape && options?.shared?.shape === shape ? options.shared : undefined;
  let upperFullness = inherited?.upperFullness ?? preset.upperFullness + (rUpper - 0.5) * 0.14;
  let lowerFullness =
    inherited?.lowerFullness ??
    preset.lowerFullness + (rLower - 0.5) * 0.14 + volLower * (implanted ? 0.25 : 1);
  let spacing = inherited?.spacing ?? preset.spacing + (rSpace - 0.5) * 0.12;
  let splay = inherited?.splay ?? preset.splay + (rSplay - 0.5) * 0.14;
  let projection = inherited?.projection ?? preset.projection + (rProj - 0.5) * 0.14;
  const conicality = inherited?.conicality ?? preset.conicality + (rCon - 0.5) * 0.12;
  let ptosis =
    inherited?.ptosis ??
    preset.ptosis + (rPtosis - 0.5) * 0.1 + (firm ? 0.35 : 1) * (agePtosis + volPtosis);
  let firmness = inherited?.firmness ?? preset.firmness + (rFirm - 0.5) * 0.12 - 0.18 * agePtosis;
  let heightOffset =
    inherited?.heightOffset ?? preset.heightOffset + (rHeight - 0.5) * 0.1 - agePtosis * 0.26;

  // Secondary descriptive modifiers compose cleanly on top of any silhouette without erasing its archetype.
  if (
    !negatedPerky &&
    /\b(?:perky|pert|youthful|firm|upright|high[- ]?set|buoyant|lifted)\b/i.test(cleaned)
  ) {
    ptosis = Math.min(ptosis, 0.12 + 0.06 * rPtosis);
    firmness = Math.max(firmness, 0.78 + 0.1 * rFirm);
    upperFullness += 0.1;
    heightOffset = Math.max(heightOffset, 0.16 + 0.08 * rHeight);
  }
  if (!negatedSaggy && /\b(?:soft|plush|low[- ]?set|heavy[- ]?lower)\b/i.test(cleaned)) {
    ptosis += 0.16;
    firmness -= 0.16;
    lowerFullness += 0.12;
    heightOffset -= 0.08;
  }
  const mildDrop =
    shape === "relaxed" &&
    /\b(?:mild(?:ly)?|slight(?:ly)?|gentl[ey]|light(?:ly)?)\s+(?:sag\w*|droop\w*|ptos\w*|ptotic|relaxed|pendulous)\b/i.test(
      cleaned,
    );
  if (mildDrop) {
    ptosis = 0.39 + 0.08 * rPtosis;
    firmness = 0.44 + 0.12 * rFirm;
    heightOffset = -0.07 + 0.08 * rHeight;
    upperFullness = 0.74 + 0.12 * rUpper;
    lowerFullness = 1.16 + 0.1 * rLower;
  }
  const slopedImplant =
    implanted &&
    /\b(?:anatomic(?:al)?|(?:tear|rain|water)[- ]?drops?(?:[- ]?shaped)?|natural[- ]?(?:slope|looking)|sloping[- ]?upper)\b/i.test(
      cleaned,
    );
  if (implanted) {
    firmness = Math.max(firmness, 0.94);
    ptosis = Math.min(ptosis, 0.1);
    // Support describes the core. Contour and projection describe the
    // result on this chest and need not imply a spherical upper pole.
    if (slopedImplant) {
      upperFullness = 0.91 + 0.14 * rUpper;
      lowerFullness = 1.18 + 0.12 * rLower;
    } else if (
      !inherited &&
      !/\b(?:round|spherical|high[- ]?profile|bolt[- ]?ons?)\b/i.test(cleaned)
    ) {
      upperFullness = 1.14 + 0.26 * rUpper;
    }
    if (/\b(?:high|extra[- ]?high)[- ]?profile\b/i.test(cleaned)) projection = 1.22 + 0.1 * rProj;
    else if (/\blow[- ]?profile\b/i.test(cleaned)) projection = 0.86 + 0.1 * rProj;
  }
  if (/\b(?:full[- ]?upper|top[- ]?heavy)\b/i.test(cleaned)) {
    upperFullness += 0.24;
  }
  if (/\b(?:full[- ]?lower|bottom[- ]?heavy)\b/i.test(cleaned)) {
    lowerFullness += 0.22;
    upperFullness -= 0.1;
  }
  if (/\b(?:wide[- ]?set|widely[- ]?spaced|far[- ]?apart)\b/i.test(cleaned)) {
    spacing = Math.max(spacing, 0.34 + 0.14 * rSpace);
  } else if (/\b(?:close[- ]?set|closely[- ]?spaced|deep[- ]?cleavage)\b/i.test(cleaned)) {
    spacing = Math.min(spacing, -0.26 - 0.08 * rSpace);
  }
  if (/\b(?:east[- ]?west|splayed|outward[- ]?(?:pointing|facing))\b/i.test(cleaned)) {
    splay = Math.max(splay, 0.62 + 0.16 * rSplay);
  }
  if (/\b(?:projected|narrow[- ]?based|prominent[- ]?projection)\b/i.test(cleaned)) {
    projection = Math.max(projection, 1.2 + 0.14 * rProj);
  } else if (/\b(?:broad[- ]?based|wide[- ]?based|shallow)\b/i.test(cleaned)) {
    projection = Math.min(projection, 0.82 - 0.06 * rProj);
  }
  if (negatedSaggy && !explicitShape) {
    ptosis = Math.min(ptosis, 0.32);
  }

  // Natural bilateral breast asymmetry (most humans have subtle 1-5% asymmetry; asymmetric/directional 16-22%).
  let explicitSide: 1 | -1 | 0 = 0;
  const comparison = new RegExp(
    `\\b(left|right)\\s+(?:${BUST_NOUN_SRC}\\s+)?(?:is\\s+)?(?:(?:slightly|noticeably|much)\\s+)?(bigger|larger|fuller|smaller)\\b`,
    "i",
  ).exec(cleaned);
  if (comparison) {
    const left = comparison[1]?.toLowerCase() === "left";
    explicitSide = left !== (comparison[2]?.toLowerCase() === "smaller") ? 1 : -1;
  }
  const asymSign = explicitSide !== 0 ? explicitSide : rAsymSign < 0.56 ? 1 : -1;
  const asymMag =
    shape === "asymmetric" || hasAsymWord || explicitSide !== 0
      ? 0.16 + 0.06 * rAsymMag
      : negatedAsym
        ? 0.015 * rAsymMag
        : 0.015 + 0.035 * rAsymMag;
  const asymmetry = asymSign * asymMag;

  const localProfile = {
    shape,
    upperFullness: clamp(upperFullness, 0.45, 1.42),
    lowerFullness: clamp(lowerFullness, 0.72, 1.48),
    spacing: clamp(spacing, -0.38, 0.55),
    splay: clamp(splay, -0.2, 0.85),
    projection: clamp(projection, 0.72, 1.42),
    conicality: clamp(conicality, 0.65, 1.45),
    ptosis: clamp(ptosis, 0.08, 1.0),
    firmness: clamp(firmness, 0.1, 1.0),
    asymmetry: clamp(asymmetry, -0.24, 0.24),
    heightOffset: clamp(heightOffset, -0.35, 0.35),
  };
  const suggestion = options?.suggested;
  if (!suggestion || mildDrop || slopedImplant) return localProfile;
  // A guessed shape must not replace a named contour or restore one that
  // the author specifically ruled out. Apply user edits after this fit.
  if (suggestion.shape && suggestion.shape !== shape) {
    if (explicitShape || excluded.has(suggestion.shape)) return localProfile;
    return {
      ...breastShapePreset(suggestion.shape),
      shape: suggestion.shape,
      ...suggestion,
      asymmetry:
        explicitSide || hasAsymWord || negatedAsym
          ? localProfile.asymmetry
          : (suggestion.asymmetry ?? breastShapeAsymmetry(suggestion.shape, seed)),
    };
  }
  return {
    ...localProfile,
    ...suggestion,
    ...(explicitSide || hasAsymWord || negatedAsym ? { asymmetry: localProfile.asymmetry } : {}),
  };
}

interface ButtPreset {
  upperFullness: number;
  lowerFullness: number;
  projection: number;
  width: number;
  hipDip: number;
  cleftDepth: number;
  lift: number;
  dimples: number;
}

const BUTT_PRESETS: Readonly<Record<ButtShape, ButtPreset>> = {
  round: {
    upperFullness: 1.18,
    lowerFullness: 1.18,
    projection: 1.24,
    width: 1.08,
    hipDip: 0.14,
    cleftDepth: 1.24,
    lift: 0.08,
    dimples: 0.52,
  },
  bubble: {
    upperFullness: 1.42,
    lowerFullness: 1.24,
    projection: 1.46,
    width: 1.06,
    hipDip: 0.1,
    cleftDepth: 1.42,
    lift: 0.26,
    dimples: 0.68,
  },
  heart: {
    upperFullness: 0.96,
    lowerFullness: 1.38,
    projection: 1.28,
    width: 1.22,
    hipDip: 0.16,
    cleftDepth: 1.3,
    lift: -0.04,
    dimples: 0.62,
  },
  pear: {
    upperFullness: 0.76,
    lowerFullness: 1.46,
    projection: 1.2,
    width: 1.32,
    hipDip: 0.2,
    cleftDepth: 1.22,
    lift: -0.14,
    dimples: 0.45,
  },
  square: {
    upperFullness: 1.08,
    lowerFullness: 0.9,
    projection: 0.92,
    width: 1.06,
    hipDip: 0.64,
    cleftDepth: 0.92,
    lift: 0.04,
    dimples: 0.38,
  },
  vShape: {
    upperFullness: 1.04,
    lowerFullness: 0.68,
    projection: 0.86,
    width: 0.82,
    hipDip: 0.48,
    cleftDepth: 0.88,
    lift: 0.14,
    dimples: 0.42,
  },
  athletic: {
    upperFullness: 1.26,
    lowerFullness: 0.96,
    projection: 1.18,
    width: 0.98,
    hipDip: 0.72,
    cleftDepth: 1.18,
    lift: 0.28,
    dimples: 0.74,
  },
  saggy: {
    upperFullness: 0.56,
    lowerFullness: 1.36,
    projection: 1.02,
    width: 1.14,
    hipDip: 0.36,
    cleftDepth: 1.08,
    lift: -0.34,
    dimples: 0.28,
  },
  flat: {
    upperFullness: 0.54,
    lowerFullness: 0.62,
    projection: 0.62,
    width: 0.84,
    hipDip: 0.42,
    cleftDepth: 0.68,
    lift: -0.04,
    dimples: 0.24,
  },
};

export const DEFAULT_BUTT: FigureIntimate["butt"] = {
  shape: "round",
  ...BUTT_PRESETS.round,
};

export function buttShapePreset(shape: ButtShape): ButtPreset {
  return { ...BUTT_PRESETS[shape] };
}

export const SEAT_LANDMARK = /\b(?:(?:venus|back)\s*dimples?|violin[- ]?hips?|hip[- ]?dips?)\b/i;
const NEG_BUTT_TERM = `(?:${SEAT_MODIFIER.source}|${SEAT_LANDMARK.source}|\\bdimples?\\b)`;
const NEG_BUTT_NOUN = `(?:${SEAT_NOUN.source}|behind|hips?)`;
const NEG_BUTT_ITEM = `(?:${NEG_BUTT_TERM})(?:\\s+${NEG_DET}(?:${NEG_BUTT_TERM}))*(?:\\s+${NEG_BUTT_NOUN})?`;
// Keep the owner of "her butt is not flat" in the match. Unqualified
// denials such as "not flat" elsewhere may refer to a different part.
const SEAT_PREDICATE = `(?:${SEAT_NOUN.source}\\s+(?:is|are|looks?|seems?)\\s+)?`;
export const NEGATED_SEAT = new RegExp(
  `${SEAT_PREDICATE}\\b(?:not|never|no|without|neither)\\s+${NEG_DET}(${NEG_BUTT_ITEM}(?:\\s+(?:or|nor)\\s+${NEG_DET}${NEG_BUTT_ITEM})*)\\b`,
  "gi",
);

/** Resolve each trait from the card, seat field and regional build phrase
 * in that order. A size in one field can qualify a shape in another. */
export function readSeatCues(sources: readonly string[], buildText: string) {
  const excluded = new Set<ButtShape>();
  const softExcluded = new Set<ButtShape>();
  let negatedHipDip = false;
  let negatedDimples = false;
  let negatedPerky = false;
  let negatedSaggy = false;
  const cleanSource = (src: string, region = true) =>
    src.replace(NEGATED_SEAT, (full) => {
      if (/\b(?:hip[- ]?dips?|violin[- ]?hips?)\b/i.test(full)) negatedHipDip = true;
      if (/\bdimples?\b/i.test(full)) negatedDimples = true;
      if (!region && !SEAT_NOUN.test(full)) return " ";
      for (const [re, candidate] of SEAT_SHAPES) {
        if (re.test(full)) excluded.add(candidate);
      }
      for (const [re, candidate] of SEAT_IMPLIED) {
        if (re.test(full)) softExcluded.add(candidate);
      }
      if (/\b(?:perky|pert|firm|tight|high[- ]?set|lifted)\b/i.test(full)) negatedPerky = true;
      if (/\b(?:sagg(?:y|ing)|droop(?:y|ing)|low[- ]?hanging|pendulous)\b/i.test(full))
        negatedSaggy = true;
      return " ";
    });

  const phrases = sources.map((text) => cleanSource(seatDegrees(text)));
  const cleanedBuild = cleanSource(buildText, false);
  const size = phrases.find(hasSeatSize) ?? "";
  const measured = (words: Words<number>) =>
    firstOf(size, words) ??
    phrases.map((text) => firstOf(text, words)).find((v) => v !== undefined);
  const family = (words: Words<ButtShape>) => {
    for (const text of phrases) {
      const match = words.find(([re, candidate]) => !excluded.has(candidate) && re.test(text));
      if (match) return match[1];
    }
    return undefined;
  };
  return {
    named: family(SEAT_SHAPES),
    implied: family(SEAT_IMPLIED),
    hips: measured(SEAT_WORDS) ?? 0,
    glutes: measured(SEAT_GLUTE_WORDS),
    veryFull: SEAT_VERY_FULL.test(size),
    cleanedAss: phrases.join(", "),
    cleanedBuild,
    excluded,
    softExcluded,
    negatedHipDip,
    negatedDimples,
    negatedPerky,
    negatedSaggy,
  };
}

function readButt(
  seat: ReturnType<typeof readSeatCues>,
  suggested: Partial<FigureIntimate["butt"]> | undefined,
  override: ButtShape | undefined,
  male: number,
  glutesSd: number,
  age: number,
  activity: number,
  bmi: number,
  rand: () => number,
): FigureIntimate["butt"] {
  const rShape = rand();
  const rUpper = rand();
  const rLower = rand();
  const rProj = rand();
  const rWidth = rand();
  const rDip = rand();
  const rCleft = rand();
  const rLift = rand();
  const rDimple = rand();

  const {
    cleanedAss,
    cleanedBuild,
    excluded,
    softExcluded,
    negatedHipDip,
    negatedDimples,
    negatedPerky,
    negatedSaggy,
  } = seat;
  // Choose the family once, before applying the seeded proportions.
  const inferred = suggested?.shape;
  let shape =
    override ??
    seat.named ??
    (inferred && !excluded.has(inferred) ? inferred : undefined) ??
    seat.implied;
  // Fall back to explicit butt/silhouette cues from build ("pear-shaped", "hourglass", "athletic") when ass is quiet.
  if (shape === undefined) {
    if (!excluded.has("pear") && /\b(?:pear|spoon)[- ]?shaped\b/i.test(cleanedBuild))
      shape = "pear";
    else if (!excluded.has("heart") && /\bhourglass\b/i.test(cleanedBuild)) shape = "heart";
    else if (
      !excluded.has("athletic") &&
      /\b(?:bodybuilder|muscular|athletic|toned|fit|ripped|chisel(?:l)?ed)\b/i.test(cleanedBuild)
    ) {
      shape = "athletic";
    }
  }
  if (shape === undefined) {
    const table: readonly [number, ButtShape][] =
      male > 0.5
        ? activity >= 2.6
          ? [
              [0.44, "athletic"],
              [0.68, "square"],
              [0.86, "vShape"],
              [0.95, "round"],
              [1, "flat"],
            ]
          : [
              [0.36, "square"],
              [0.62, "vShape"],
              [0.8, "athletic"],
              [0.92, "flat"],
              [1, "round"],
            ]
        : activity >= 2.8
          ? [
              [0.34, "athletic"],
              [0.58, "round"],
              [0.76, "heart"],
              [0.88, "bubble"],
              [0.95, "square"],
              [1, "pear"],
            ]
          : bmi >= 27
            ? [
                [0.28, "pear"],
                [0.52, "heart"],
                [0.74, "round"],
                [0.86, "saggy"],
                [0.94, "bubble"],
                [1, "square"],
              ]
            : [
                [0.24, "heart"],
                [0.46, "round"],
                [0.62, "pear"],
                [0.74, "bubble"],
                [0.84, "square"],
                [0.92, "athletic"],
                [0.96, "vShape"],
                [1, "flat"],
              ];
    for (const [cut, candidate] of table) {
      if (rShape < cut && !excluded.has(candidate) && !softExcluded.has(candidate)) {
        shape = candidate;
        break;
      }
    }
    shape ??=
      table.find(([, c]) => !excluded.has(c) && !softExcluded.has(c))?.[1] ??
      table.find(([, c]) => !excluded.has(c))?.[1] ??
      "round";
  }

  const preset = BUTT_PRESETS[shape];
  const ageDrop = clamp((age - 28) / 52, 0, 1);
  const gluteBoost = clamp(glutesSd, -2, 2);
  const maleShift = male * 0.14;

  let upperFullness = preset.upperFullness + (rUpper - 0.5) * 0.14 + gluteBoost * 0.08;
  let lowerFullness = preset.lowerFullness + (rLower - 0.5) * 0.14 + gluteBoost * 0.1;
  let projection = preset.projection + (rProj - 0.5) * 0.16 + gluteBoost * 0.14 - maleShift;
  let width = preset.width + (rWidth - 0.5) * 0.12 + gluteBoost * 0.05 - maleShift * 0.8;
  // A sparse extraction without a family cannot describe an explicit
  // silhouette. A manual selection always gets its own fitted proportions.
  const detail =
    override === undefined &&
    (inferred === shape || (inferred === undefined && seat.named === undefined))
      ? suggested
      : undefined;
  let hipDip = detail?.hipDip ?? preset.hipDip + (rDip - 0.5) * 0.16 + male * 0.12;
  let cleftDepth = preset.cleftDepth + (rCleft - 0.5) * 0.14 + Math.max(0, gluteBoost) * 0.08;
  let lift =
    preset.lift +
    (rLift - 0.5) * 0.1 -
    ageDrop * (shape === "athletic" || shape === "bubble" ? 0.08 : 0.18);
  let dimples = detail?.dimples ?? preset.dimples + (rDimple - 0.5) * 0.22;

  if (!negatedPerky && /\b(?:perky|pert|high|lifted|firm|tight)\b/i.test(cleanedAss)) {
    lift = Math.max(lift, 0.22 + 0.08 * rLift);
    upperFullness += 0.1;
  }
  if (
    !negatedSaggy &&
    /\b(?:soft|plush|fat|jiggly|(?<!top-)heavy|low[- ]?set)\b/i.test(cleanedAss)
  ) {
    lowerFullness += 0.12;
    lift -= 0.1;
  }
  if (
    !negatedHipDip &&
    /\b(?:hip[- ]?dips?|violin[- ]?hips?)\b/i.test(`${cleanedAss} ${cleanedBuild}`)
  ) {
    hipDip = Math.max(hipDip, 0.78 + 0.14 * rDip);
  } else if (negatedHipDip) {
    hipDip = Math.min(hipDip, 0.12);
  }
  if (
    !negatedDimples &&
    /\b(?:dimples?|venus\s*dimples?|back\s*dimples?)\b/i.test(`${cleanedAss} ${cleanedBuild}`)
  ) {
    dimples = Math.max(dimples, 0.82 + 0.14 * rDimple);
  } else if (negatedDimples) {
    dimples = Math.min(dimples, 0.14);
  }
  if (seat.veryFull) {
    projection += 0.2;
    lowerFullness += 0.12;
    width += 0.1;
    cleftDepth += 0.16;
  }

  return {
    upperFullness: clamp(detail?.upperFullness ?? upperFullness, 0.45, 1.48),
    lowerFullness: clamp(detail?.lowerFullness ?? lowerFullness, 0.55, 1.5),
    projection: clamp(detail?.projection ?? projection, 0.55, 1.55),
    width: clamp(detail?.width ?? width, 0.72, 1.38),
    hipDip: clamp(hipDip, 0.0, 1.0),
    cleftDepth: clamp(detail?.cleftDepth ?? cleftDepth, 0.55, 1.5),
    lift: clamp(detail?.lift ?? lift, -0.45, 0.45),
    dimples: clamp(dimples, 0.1, 1.0),
    shape,
  };
}

interface NipplePreset {
  areolaScale: number;
  papillaScale: number;
  papillaWidth: number;
  montgomery: number;
  puffiness: number;
  borderSoftness: number;
  firmness: number;
  texture: number;
  inversion: number;
}

/** Canonical anatomical parameters for the 10 distinct human nipple & areola phenotypes. */
const NIPPLE_PRESETS: Readonly<Record<NippleShape, NipplePreset>> = {
  classic: {
    areolaScale: 1.0,
    papillaScale: 1.0,
    papillaWidth: 1.0,
    montgomery: 0.44,
    puffiness: 0.22,
    borderSoftness: 0.42,
    firmness: 0.54,
    texture: 0.48,
    inversion: 0,
  },
  petite: {
    areolaScale: 0.72,
    papillaScale: 0.76,
    papillaWidth: 0.78,
    montgomery: 0.26,
    puffiness: 0.14,
    borderSoftness: 0.24,
    firmness: 0.64,
    texture: 0.34,
    inversion: 0,
  },
  puffy: {
    areolaScale: 1.18,
    papillaScale: 0.92,
    papillaWidth: 1.08,
    montgomery: 0.42,
    puffiness: 0.92,
    borderSoftness: 0.52,
    firmness: 0.28,
    texture: 0.44,
    inversion: 0,
  },
  prominent: {
    areolaScale: 1.02,
    papillaScale: 1.46,
    papillaWidth: 1.04,
    montgomery: 0.48,
    puffiness: 0.2,
    borderSoftness: 0.44,
    firmness: 0.58,
    texture: 0.62,
    inversion: 0,
  },
  broad: {
    areolaScale: 1.14,
    papillaScale: 1.12,
    papillaWidth: 1.4,
    montgomery: 0.54,
    puffiness: 0.32,
    borderSoftness: 0.48,
    firmness: 0.48,
    texture: 0.72,
    inversion: 0,
  },
  conical: {
    areolaScale: 0.98,
    papillaScale: 1.16,
    papillaWidth: 1.06,
    montgomery: 0.38,
    puffiness: 0.5,
    borderSoftness: 0.38,
    firmness: 0.6,
    texture: 0.46,
    inversion: 0,
  },
  flat: {
    areolaScale: 0.96,
    papillaScale: 0.68,
    papillaWidth: 0.94,
    montgomery: 0.34,
    puffiness: 0.06,
    borderSoftness: 0.46,
    firmness: 0.46,
    texture: 0.36,
    inversion: 0,
  },
  inverted: {
    areolaScale: 0.98,
    papillaScale: 0.78,
    papillaWidth: 0.96,
    montgomery: 0.4,
    puffiness: 0.16,
    borderSoftness: 0.44,
    firmness: 0.42,
    texture: 0.42,
    inversion: 0.72,
  },
  bumpy: {
    areolaScale: 1.12,
    papillaScale: 1.02,
    papillaWidth: 1.04,
    montgomery: 0.92,
    puffiness: 0.28,
    borderSoftness: 0.52,
    firmness: 0.54,
    texture: 0.84,
    inversion: 0,
  },
  saucer: {
    areolaScale: 1.52,
    papillaScale: 0.94,
    papillaWidth: 1.02,
    montgomery: 0.52,
    puffiness: 0.18,
    borderSoftness: 0.82,
    firmness: 0.44,
    texture: 0.56,
    inversion: 0,
  },
};

export function nippleShapePreset(shape: NippleShape): NipplePreset {
  return { ...NIPPLE_PRESETS[shape] };
}

/** Backwards-compatible defaults for profiles saved before the v5 nipple expansion. */
export const DEFAULT_NIPPLE_EXTRAS = {
  puffiness: 0.22,
  borderSoftness: 0.42,
  firmness: 0.54,
  asymmetry: 0,
  texture: 0.48,
  inversion: 0,
} as const;

function pickNippleFallback(
  roll: number,
  male: number,
  excluded: ReadonlySet<NippleShape>,
): NippleShape {
  const table: readonly [number, NippleShape][] =
    male > 0.5
      ? [
          [0.62, "classic"],
          [0.78, "flat"],
          [0.9, "prominent"],
          [0.96, "puffy"],
          [1, "inverted"],
        ]
      : [
          [0.28, "classic"],
          [0.42, "puffy"],
          [0.53, "petite"],
          [0.63, "prominent"],
          [0.71, "broad"],
          [0.78, "conical"],
          [0.84, "bumpy"],
          [0.9, "saucer"],
          [0.95, "flat"],
          [1, "inverted"],
        ];
  for (const [cut, shape] of table) {
    if (roll < cut && !excluded.has(shape)) return shape;
  }
  for (const [, shape] of table) {
    if (!excluded.has(shape)) return shape;
  }
  return "classic";
}

const MIXED_BREAST_PREFIX = new RegExp(
  String.raw`\b(?:(?!${NIPPLE_NOUN.source})[a-z-]+\s+){0,3}${BUST_NOUN_SRC}\b`,
  "gi",
);
const NIP_BASE_COLOR_WORD =
  "(?:pink|rosy|rose|mauve|berry|plum|peach(?:y)?|coral|blush|brown|tan|caramel|cinnamon|tawny|honey|chocolate|mocha|cocoa|espresso|ebony|black|dark)";
const NIP_COLOR_WORD = `(?:(?:pale|baby|light|soft|shell|dusty|dark|deep|very[-\\s]*dark)[-\\s]+)?${NIP_BASE_COLOR_WORD}`;
const NIP_COLOR_LIST = new RegExp(
  String.raw`\b(${NIP_COLOR_WORD}),\s*(?=(?:${PRENOMINAL_MOD_WORD}\s+){0,4}${NIPPLE_NOUN.source})`,
  "gi",
);
const BEFORE_NIPPLE = new RegExp(
  String.raw`\b(?:with|and|has|have|bearing|featuring|features|having|showing|shows|left|right)\s+(?:(?:an?|the|her|his|their|left|right)\s+){0,2}(?:(?:${PRENOMINAL_MOD_WORD}|and)(?:\s*,\s*|\s+)){1,8}(?=${NIPPLE_OR_GLAND_NOUN.source})`,
  "gi",
);
const BEFORE_BREAST = new RegExp(
  String.raw`(?<=,)[ \t]*(?:${PRENOMINAL_MOD_WORD},[ \t]*){1,4}(?=(?:${PRENOMINAL_MOD_WORD}[ \t]+){0,5}${BUST_NOUN_SRC}\b)`,
  "gi",
);

/** The following noun owns its list in "inverted, tiny, perky breasts". */
export function groupBreastModifiers(text: string): string {
  return text.replace(BEFORE_BREAST, (list) => list.replace(/,[ \t]*/g, " "));
}

const NIPPLE_LIST_ITEM = String.raw`,[ \t]*(?:${PRENOMINAL_MOD_WORD}[ \t]+){0,4}${PRENOMINAL_MOD_WORD}(?=[ \t]*(?:[,;.!?\r\n]|$|(?:and|but|while|with)\b))`;
const AFTER_NIPPLE = new RegExp(
  String.raw`\b(?:nipple|nip|areola|bud|tip)\b(?:\s+(?:is|looks|seems))?(?:\s+${PRENOMINAL_MOD_WORD}){0,6}(?:${NIPPLE_LIST_ITEM}){1,4}`,
  "gi",
);

/** Group an introduced list before assigning a side or reading size. In
 * "left breast has a flat, pink nipple", flat describes only the nipple. */
export function groupNippleModifiers(text: string): string {
  if (!text.includes(",")) return text;
  const join = (list: string) => list.replace(/,\s*/g, " ");
  const grouped = text.replace(BEFORE_NIPPLE, join).replace(NIP_COLOR_LIST, "$1 ");
  return /\b(?:left|right)\b/i.test(grouped)
    ? groupBreastModifiers(grouped).replace(AFTER_NIPPLE, join)
    : grouped;
}
const SOFT_SHADE_RE = new RegExp(`\\bsoft[-\\s]+${NIP_COLOR_WORD}\\b`, "gi");
const NIP_TRAIT_WORD =
  "(?:inverted|recessed|inward|retractile|dimpled|innie|sunken|indented|grade[- ]?(?:1|2|3|iii|ii|i)|puffy|puffed|poofy|swollen|domed|mounded|plump|raised|pillowy|flat|flush|low[- ]?profile|barely[- ]?raised|prominent|long|protruding|projecting|elongated|pronounced|tall|perky|pert|erect|hard|stiff|jutting|pebble[- ]?hard|pencil[- ]?eraser|broad|bulbous|mushroom|thick|stubby|wide[- ]?based|stout|chunky|conical|pointed|pointy|tapered|cone[- ]?shaped|bullet[- ]?shaped|bumpy|pebbled|textured|crinkled|wrinkled|ridged|smooth|sleek|unblemished|feathered|blended|blurred|soft[- ]?edged?|mottled|faded|crisp|sharp|defined|distinct|neat|firm|taut|soft|supple|yielding|classic|normal|regular|typical|standard|tiny|small|petite|delicate|dainty|button|little|large|big|fat|wide|generous|huge|oversized|saucer|silver[- ]?dollar|dinner[- ]?plate|expansive|dime(?:[- ]?sized)?|narrow|asymmetric(?:al)?|uneven|montgomery(?:['’]s)?\\s*(?:glands?|tubercles?|bumps?))";
const GRADE_NEG_PREFIX = "(?:not|never|no|without|neither)";
const GRADE_TOKEN = "grade[- ]?(?:1|2|3|iii|ii|i)\\b";
const NEG_GRADE_INV_SRC = `\\b${GRADE_NEG_PREFIX}\\s+(?:(?:an?|any)\\s+)?(?:very\\s+)?(?:${GRADE_TOKEN}(?:(?:\\s*,\\s*(?:(?:or|nor|and)\\s+)?|\\s+(?:or|nor|and)\\s+)(?:(?:an?|any)\\s+)?${GRADE_TOKEN}){0,3}(?:\\s+(?:inverted|recessed|sunken|indented))?|(?:deeply|permanently|severely|fully|strongly|slightly|mildly|partially|gently)(?:\\s+[a-z-]+)?\\s+(?:inverted|recessed|sunken|indented))\\b`;
const NEG_GRADE_INV_RE = new RegExp(NEG_GRADE_INV_SRC, "gi");
const HAS_NEG_GRADE_INV_RE = new RegExp(NEG_GRADE_INV_SRC, "i");
const NIP_NEG_TERM = `(?:${NIP_COLOR_WORD}|${NIP_TRAIT_WORD})`;
const NEG_NIP_SRC = `\\b(?:not|never|no|without|neither)\\s+(?:an?\\s+)?(?:(?:very|too|really)\\s+)?${NIP_NEG_TERM}(?:\\s+(?:or|nor)\\s+(?:an?\\s+)?(?:(?:very|too|really)\\s+)?${NIP_NEG_TERM})*\\b`;
const NEG_NIP_RE = new RegExp(NEG_NIP_SRC, "gi");
const HAS_NEG_NIP_RE = new RegExp(NEG_NIP_SRC, "i");
const SIDE_SIZE_COMP = "(?:larger|bigger|fuller)";
const SIDE_COPULA =
  "(?:(?:is|looks?|seems?|sits?|appears?)\\s+)?(?:(?:slightly|noticeably|a\\s+bit|a\\s+little|somewhat|visibly|much)\\s+)?";
const NO_ACCESSORY_SUFFIX =
  "(?!(?:[^\\S\\r\\n]|-)+(?:rings?|studs?|piercings?|barbells?|shields?|clamps?|pasties|covers?|tattoos?|chains?|belts?|jewell?ery)\\b)";
const LEFT_LARGER_RE = new RegExp(
  `\\b(?:left\\s+(?:nipple|areola)${NO_ACCESSORY_SUFFIX}\\s+${SIDE_COPULA}${SIDE_SIZE_COMP}|${SIDE_SIZE_COMP}\\s+left\\s+(?:nipple|areola)${NO_ACCESSORY_SUFFIX})\\b`,
  "i",
);
const RIGHT_LARGER_RE = new RegExp(
  `\\b(?:right\\s+(?:nipple|areola)${NO_ACCESSORY_SUFFIX}\\s+${SIDE_COPULA}${SIDE_SIZE_COMP}|${SIDE_SIZE_COMP}\\s+right\\s+(?:nipple|areola)${NO_ACCESSORY_SUFFIX})\\b`,
  "i",
);
const LEFT_HIGHER_RE = new RegExp(
  `\\b(?:left\\s+(?:nipple|areola)${NO_ACCESSORY_SUFFIX}\\s+${SIDE_COPULA}higher|higher\\s+left\\s+(?:nipple|areola)${NO_ACCESSORY_SUFFIX})\\b`,
  "i",
);
const RIGHT_HIGHER_RE = new RegExp(
  `\\b(?:right\\s+(?:nipple|areola)${NO_ACCESSORY_SUFFIX}\\s+${SIDE_COPULA}higher|higher\\s+right\\s+(?:nipple|areola)${NO_ACCESSORY_SUFFIX})\\b`,
  "i",
);
const LOCAL_NIP_IN_AR = new RegExp(
  `\\b(?:(?:and\\s+)?${PRENOMINAL_MOD_WORD}\\s+){0,5}(?:nipples?|nips?)(?:\\s+(?:and\\s+)?(?!${PRENOMINAL_MOD_WORD}(?:\\s+(?:and\\s+)?${PRENOMINAL_MOD_WORD}){0,3}\\s+(?:areolas?|areolae)\\b)${PRENOMINAL_MOD_WORD}){0,4}\\b`,
  "gi",
);
const POST_DEGREE = "(?:a\\s+(?:little|bit)|[a-z]+ly)";
const POST_MOD_ITEM = `(?:(?:${POST_DEGREE}\\s+){0,2}${PRENOMINAL_MOD_WORD})`;
const NEXT_NIP_GUARD = `(?!${POST_MOD_ITEM}(?:\\s+(?:and\\s+)?${POST_MOD_ITEM}){0,3}\\s+(?:nipples?|nips?)\\b)`;
const POST_PRED_MODS = `(?:\\s+(?:(?:that|which)\\s+)?(?:(?:are|is|look(?:s)?|seem(?:s)?|stay(?:s)?|remain(?:s)?)\\s+)?${NEXT_NIP_GUARD}${POST_MOD_ITEM}(?:\\s+(?:and\\s+)?${NEXT_NIP_GUARD}${POST_MOD_ITEM}){0,4})?`;
const LOCAL_AR_IN_NIP = new RegExp(
  `\\b(?:(?:and\\s+)?${PRENOMINAL_MOD_WORD}\\s+){0,5}(?:areolas?|areolae)${POST_PRED_MODS}\\b`,
  "gi",
);
const LOCAL_GLAND_IN_NIP = new RegExp(
  `\\b(?:(?:and\\s+)?${PRENOMINAL_MOD_WORD}\\s+){0,5}${GLAND_NOUN_SRC}${POST_PRED_MODS}\\b`,
  "gi",
);

interface NippleReading {
  profile: FigureIntimate["nipples"];
  stated: Partial<Omit<NippleProfile, "shape">>;
  papilla: NippleShape | undefined;
}

/** An areola's size and surface can be common to different papillae.
 * The projection and cushion of a prominent nipple cannot describe a flat one. */
function nippleTraits(traits: NippleReading["stated"], sameShape: boolean) {
  if (sameShape) return traits;
  const {
    papillaScale: _scale,
    papillaWidth: _width,
    puffiness: _puff,
    firmness: _firmness,
    inversion: _depth,
    ...surface
  } = traits;
  return surface;
}

function readNipples(
  breastsText: string,
  skinText: string,
  male: number,
  breastMl: number,
  tone: number,
  groups: Readonly<Record<FigureGroup, number>>,
  age: number,
  rand: () => number,
  nippleShapeOverride?: NippleShape,
  excludeInverted?: boolean,
  negativeAppearanceText = "",
  shared?: NippleReading,
): NippleReading {
  // Carry declared properties across the pair, leaving each local
  // shape's own seeded dimensions intact where the card is silent.
  const declared: Exclude<keyof NippleProfile, "shape">[] = [];
  // Draw all baseline random variates unconditionally so card edits never shift unrelated traits.
  const rPig = rand();
  const rRose = rand();
  const rShape = rand();
  const rAr = rand();
  const rPapH = rand();
  const rPapW = rand();
  const rMont = rand();
  const rPuff = rand();
  const rBorder = rand();
  const rFirm = rand();
  const rAsym = rand();
  const rTex = rand();
  const rInv = rand();

  const excludedShapes = new Set<NippleShape>();
  if (excludeInverted) excludedShapes.add("inverted");
  let negatedBumpy = false;
  let negatedAsym = false;
  let negatedDeepInv = false;
  let negatedMildInv = false;
  // Consume negated modified gland phrases ("no prominent Montgomery glands") and negated
  // degree-scoped inversion phrases ("not deeply inverted") before generic adjective negation.
  const stripGlandNeg = (s: string): string =>
    s.replace(NEG_GLAND_RE, () => {
      excludedShapes.add("bumpy");
      negatedBumpy = true;
      return " ";
    });
  const stripDegreeInvNeg = (s: string): string =>
    s.replace(NEG_GRADE_INV_RE, (full) => {
      if (/\b(?:deeply|permanently|severely|fully|strongly|grade[- ]?(?:3|iii))\b/i.test(full)) {
        negatedDeepInv = true;
      }
      if (/\b(?:slightly|mildly|partially|gently|grade[- ]?(?:1|i)\b)\b/i.test(full)) {
        negatedMildInv = true;
      }
      if (
        /\bgrade[- ]?(?:1|i)\b/i.test(full) &&
        /\bgrade[- ]?(?:2|ii)\b/i.test(full) &&
        /\bgrade[- ]?(?:3|iii)\b/i.test(full)
      ) {
        excludedShapes.add("inverted");
      }
      return " ";
    });
  const stripNipNeg = (s: string): string =>
    stripDegreeInvNeg(stripGlandNeg(s)).replace(NEG_NIP_RE, (full) => {
      if (
        /\b(?:inverted|recessed|inward|retractile|dimpled|innie|sunken|indented|grade[- ]?(?:1|2|3|iii|ii|i))\b/i.test(
          full,
        )
      )
        excludedShapes.add("inverted");
      if (/\b(?:puffy|puffed|poofy|swollen|domed|mounded|plump|raised|pillowy)\b/i.test(full))
        excludedShapes.add("puffy");
      if (/\b(?:flat|flush|low[- ]?profile|barely[- ]?raised)\b/i.test(full))
        excludedShapes.add("flat");
      if (
        /\b(?:prominent|long|protruding|projecting|elongated|pronounced|tall|perky|pert|erect|hard|stiff|jutting|pebble[- ]?hard|pencil[- ]?eraser)\b/i.test(
          full,
        )
      )
        excludedShapes.add("prominent");
      if (
        /\b(?:broad|bulbous|mushroom|thick|stubby|wide[- ]?based|stout|chunky|wide|fat)\b/i.test(
          full,
        )
      )
        excludedShapes.add("broad");
      if (/\b(?:conical|pointed|pointy|tapered|cone[- ]?shaped|bullet[- ]?shaped)\b/i.test(full))
        excludedShapes.add("conical");
      if (/\b(?:petite|tiny|small|delicate|dainty|button|little|dime(?:[- ]?sized)?)\b/i.test(full))
        excludedShapes.add("petite");
      if (/\b(?:bumpy|pebbled|montgomery)\b/i.test(full)) {
        excludedShapes.add("bumpy");
        negatedBumpy = true;
      }
      if (/\b(?:saucer|silver[- ]?dollar|dinner[- ]?plate|expansive|oversized)\b/i.test(full))
        excludedShapes.add("saucer");
      if (/\b(?:classic|normal|regular|typical|standard)\b/i.test(full))
        excludedShapes.add("classic");
      if (/\b(?:asymmetric(?:al)?|uneven)\b/i.test(full)) negatedAsym = true;
      return " ";
    });

  let hasPositiveGland = false;
  // Resolve coordinated exclusions within each field BEFORE filtering nounless clauses
  // so lists in either `breasts` or `skin` ("not inverted, not bumpy, not conical, not saucer nipples") survive.
  // Gland-only clauses (without a nipple/areola noun) are evaluated purely for gland polarity so surrounding
  // body-skin prose ("pale pink skin without visible areolar glands") never overrides explicit nipple traits.
  const hasAnyNipNeg = (c: string): boolean =>
    HAS_NEG_NIP_RE.test(c) || HAS_NEG_GLAND_RE.test(c) || HAS_NEG_GRADE_INV_RE.test(c);
  const UNRELATED_SUBJECT_RE =
    /\b(?:she|he|they|her|his|their|eyes?|hair|face|nose|lips?|chin|jaw|shoulders?|waist|hips?|thighs?|legs?|arms?|belly|butt|ass|glutes|build|frame|height|weight|voice)\b/i;
  const NEW_CLAUSE_SUBJECT_RE = /^(?:her|his|their|she|he|they|its|the)\b/i;
  const CONTINUATION_PRED_RE =
    /^(?:is|are|was|were|looks?|seems?|appears?|sits?|rests?|stays?|remains?|surrounded|framed|encircled|ringed|bordered|lined|edged|set|perched|placed|positioned|located|covered|dotted|dusted|sprinkled|speckled|marked|tinted|shaded|with|on|in|by|over|under|beneath|above|below|around|against|atop|across|along)\b/i;
  const collectFieldNippleClauses = (text: string, negationsOnly = false): string[] => {
    const kept: string[] = [];
    for (const sentence of text.split(/[;!?\r\n]+|(?<!\d)\.(?!\d)/)) {
      const protectedSentence = sentence.replace(NEG_GRADE_INV_RE, (m) =>
        m.replace(/\s*,\s*(?:(?:or|nor|and)\s+)?|\s+\band\b\s+/gi, " or "),
      );
      const clauses = splitClauses(protectedSentence, false);
      for (let i = 0; i < clauses.length; i++) {
        const c = clauses[i];
        if (
          c === undefined ||
          NIPPLE_OR_GLAND_NOUN.test(c) ||
          OTHER_BODY_NOUN.test(c) ||
          UNRELATED_SUBJECT_RE.test(c) ||
          !hasAnyNipNeg(c)
        ) {
          continue;
        }
        let targetIsNipple = false;
        let ownedByLaterBodyNoun = false;
        for (let j = i + 1; j < clauses.length; j++) {
          const next = clauses[j];
          if (next === undefined) continue;
          const nipIdx = next.search(NIPPLE_OR_GLAND_NOUN);
          const otherIdx = next.search(OTHER_BODY_NOUN);
          if (nipIdx >= 0 && (otherIdx < 0 || nipIdx < otherIdx)) {
            targetIsNipple = true;
            break;
          }
          if (otherIdx >= 0) {
            // A bare following noun phrase ("no bumpy, raised scars surround her nipples") owns the
            // negated modifier list forward; a new subject ("her skin is pale") or participial/
            // prepositional continuation ("surrounded by smooth skin") does not.
            if (!NEW_CLAUSE_SUBJECT_RE.test(next) && !CONTINUATION_PRED_RE.test(next)) {
              ownedByLaterBodyNoun = true;
            }
            break;
          }
        }
        // Bind trailing negated predicates ("Her nipples are pink, not inverted, and her skin is pale")
        // backward to a preceding nipple noun in the same sentence, unless a determiner negation
        // ("no bumpy, ...") or bare following body noun phrase owns it forward.
        if (!targetIsNipple && !ownedByLaterBodyNoun && !/^(?:no|without)\b/i.test(c)) {
          for (let j = i - 1; j >= 0; j--) {
            const prev = clauses[j];
            if (prev === undefined) continue;
            if (NIPPLE_OR_GLAND_NOUN.test(prev)) {
              targetIsNipple = true;
              break;
            }
            if (OTHER_BODY_NOUN.test(prev) || UNRELATED_SUBJECT_RE.test(prev)) break;
          }
        }
        if (targetIsNipple) stripNipNeg(c);
      }
      for (const c of clauses) {
        if (!NIPPLE_OR_GLAND_NOUN.test(c)) continue;
        if (negationsOnly) {
          if (NIPPLE_NOUN.test(c)) stripNipNeg(c);
          else stripGlandNeg(c);
          continue;
        }
        if (NIPPLE_NOUN.test(c)) {
          kept.push(BREAST_BODY_NOUN.test(c) ? c.replace(MIXED_BREAST_PREFIX, " ").trim() : c);
        } else {
          const afterNeg = stripGlandNeg(c);
          if (GLAND_NOUN.test(afterNeg)) hasPositiveGland = true;
        }
      }
    }
    return kept;
  };

  if (negativeAppearanceText) collectFieldNippleClauses(negativeAppearanceText, true);
  const nippleClauses = [
    ...collectFieldNippleClauses(breastsText),
    ...collectFieldNippleClauses(skinText),
  ];
  const areolaClauses = nippleClauses.filter((c) => AREOLA_NOUN.test(c));
  const cleanedNipClauses = nippleClauses.map(stripNipNeg);
  const cleanedArClauses = areolaClauses.map(stripNipNeg);
  const cleanedNip = cleanedNipClauses.join(", ");

  // Phenotype baseline: fair European skews rosy/pink; East Asian warmer dusty-tan;
  // Middle Eastern/South Asian richer cinnamon-mauve; deep Black rich espresso-umber.
  const ageDark = clamp((age - 24) / 55, 0, 1) * 0.14;
  let pigmentShift =
    -0.12 * groups.white +
    0.08 * groups.asian +
    0.16 * groups.middleEastern +
    0.22 * groups.black +
    ageDark +
    (rPig - 0.5) * 0.28;
  let roseShift =
    0.32 * groups.white * (1 - tone * 0.85) -
    0.06 * groups.asian +
    0.04 * groups.middleEastern -
    0.28 * groups.black +
    (rRose - 0.5) * 0.26;

  // Color overrides from negation-cleaned nipple/areola clauses (check "dusty rose" before "rose").
  let hasColour = true;
  if (/\b(?:pale|baby|light|soft|shell)\s*pink\b/i.test(cleanedNip)) {
    pigmentShift = -0.68;
    roseShift = 0.85;
  } else if (/\b(?:dusty\s*rose|mauve|berry|plum)\b/i.test(cleanedNip)) {
    pigmentShift = 0.08;
    roseShift = 0.45;
  } else if (/\b(?:pink|rosy|rose|peach(?:y)?|coral|blush)\b/i.test(cleanedNip)) {
    pigmentShift = -0.35;
    roseShift = 0.65;
  } else if (/\b(?:light\s*brown|tan|caramel|cinnamon|tawny|honey)\b/i.test(cleanedNip)) {
    pigmentShift = 0.28;
    roseShift = -0.15;
  } else if (
    /\b(?:dark\s*brown|espresso|ebony|black|very\s*dark|deep\s*brown)\b/i.test(cleanedNip)
  ) {
    pigmentShift = 0.85;
    roseShift = -0.4;
  } else if (/\b(?:brown|chocolate|mocha|cocoa|dark)\b/i.test(cleanedNip)) {
    pigmentShift = 0.55;
    roseShift = -0.25;
  } else hasColour = false;
  if (hasColour) declared.push("pigmentShift", "roseShift");

  // Scope areola vs papilla clauses first so mixed phrases ("flat nipples with wide areolas",
  // "petite button nipples with large areolas") keep papilla shape and areola scale independent.
  const arScoped = cleanedArClauses
    .map((c) => (/\bnipples?|nips?\b/i.test(c) ? c.replace(LOCAL_NIP_IN_AR, " ").trim() : c))
    .join(", ");
  const nipOnly = cleanedNipClauses
    .filter((c) => (!AREOLA_NOUN.test(c) && !GLAND_NOUN.test(c)) || /\bnipples?|nips?\b/i.test(c))
    .map((c) => {
      let s = c;
      if (AREOLA_NOUN.test(s)) s = s.replace(LOCAL_AR_IN_NIP, " ");
      if (GLAND_NOUN.test(s)) s = s.replace(LOCAL_GLAND_IN_NIP, " ");
      return s.trim();
    })
    .join(", ");

  const hasExplicitSmallAr =
    /\b(?:tiny|small|petite|dime(?:[- ]?sized)?|narrow|little)\b/i.test(arScoped) &&
    AREOLA_NOUN.test(arScoped);
  const hasExplicitLargeAr =
    /\b(?:large|wide|broad|big|generous|huge|oversized|very\s*large|saucer|silver[- ]?dollar|dinner[- ]?plate|expansive)\b/i.test(
      arScoped,
    ) && AREOLA_NOUN.test(arScoped);
  const hasExplicitLargeNip = /\b(?:large|big|thick|fat|wide|broad|bulbous)\b/i.test(nipOnly);

  // Tier 1: resolve explicit papilla shapes from nipOnly first so areola width, puffiness,
  // or gland modifiers never override a stated papilla phenotype.
  // Tier 2: fall back to areola-driven and gland-driven phenotypes when papilla shape is unstated.
  let papilla: NippleShape | undefined;
  if (
    /\b(?:inverted|recessed|inward|retractile|dimpled|innie|sunken|indented|grade[- ]?(?:1|2|3|iii|ii|i))\b/i.test(
      nipOnly,
    )
  )
    papilla = "inverted";
  else if (/\b(?:puffy|puffed|poofy|swollen|domed|mounded|pillowy)\b/i.test(nipOnly))
    papilla = "puffy";
  else if (
    /\b(?:conical|pointed|pointy|tapered|cone[- ]?shaped|bullet[- ]?shaped)\b/i.test(nipOnly)
  )
    papilla = "conical";
  else if (/\b(?:flat|flush|low[- ]?profile|barely[- ]?raised)\b/i.test(nipOnly)) papilla = "flat";
  else if (
    /\b(?:broad|bulbous|mushroom|thick|stubby|wide[- ]?based|stout|chunky|wide|fat)\b/i.test(
      nipOnly,
    )
  )
    papilla = "broad";
  else if (
    /\b(?:prominent|long|protruding|projecting|elongated|pronounced|tall|perky|pert|erect|hard|stiff|jutting|pebble[- ]?hard|pencil[- ]?eraser)\b/i.test(
      nipOnly,
    )
  )
    papilla = "prominent";
  else if (/\b(?:petite|dainty|button)\b/i.test(nipOnly)) papilla = "petite";
  else if (/\b(?:bumpy|pebbled)\b/i.test(nipOnly)) papilla = "bumpy";
  else if (/\b(?:classic|normal|regular|typical|standard)\b/i.test(nipOnly)) papilla = "classic";
  else if (!excludedShapes.has("petite") && /\b(?:tiny|small|delicate|little)\b/i.test(nipOnly))
    papilla = "petite";

  // A named papilla still takes priority when the card describes
  // the surrounding areola on just one side.
  let parsedShape: NippleShape;
  if (papilla) parsedShape = papilla;
  else if (shared?.papilla && !excludedShapes.has(shared.papilla)) parsedShape = shared.papilla;
  else if (
    /\b(?:inverted|recessed|inward|retractile|dimpled|innie|sunken|indented|grade[- ]?(?:1|2|3|iii|ii|i))\b/i.test(
      cleanedNip,
    )
  )
    parsedShape = "inverted";
  else if (
    /\b(?:puffy|puffed|poofy|swollen|domed|mounded|pillowy)\b/i.test(cleanedNip) ||
    (/\b(?:plump|raised)\b/i.test(arScoped) && AREOLA_NOUN.test(arScoped))
  )
    parsedShape = "puffy";
  else if (
    /\b(?:conical|pointed|pointy|tapered|cone[- ]?shaped|bullet[- ]?shaped)\b/i.test(cleanedNip)
  )
    parsedShape = "conical";
  else if (/\b(?:flat|flush|low[- ]?profile|barely[- ]?raised)\b/i.test(cleanedNip))
    parsedShape = "flat";
  else if (
    /\b(?:bumpy|pebbled)\b/i.test(cleanedNip) ||
    (!negatedBumpy && (hasPositiveGland || GLAND_NOUN.test(cleanedNip)))
  )
    parsedShape = "bumpy";
  else if (
    /\b(?:saucer|silver[- ]?dollar|dinner[- ]?plate|expansive|oversized)\b/i.test(cleanedNip) ||
    (/\b(?:wide|broad|huge|very\s*large|oversized)\b/i.test(arScoped) && AREOLA_NOUN.test(arScoped))
  )
    parsedShape = "saucer";
  else if (/\b(?:classic|normal|regular|typical|standard)\b/i.test(cleanedNip))
    parsedShape = "classic";
  else if (!excludedShapes.has("petite") && hasExplicitSmallAr && !hasExplicitLargeNip)
    parsedShape = "petite";
  else {
    const fallbackExcluded = new Set(excludedShapes);
    if (hasExplicitLargeAr) fallbackExcluded.add("petite");
    if (hasExplicitLargeNip) {
      fallbackExcluded.add("petite");
      fallbackExcluded.add("flat");
    }
    parsedShape =
      shared && !fallbackExcluded.has(shared.profile.shape)
        ? shared.profile.shape
        : pickNippleFallback(rShape, male, fallbackExcluded);
  }

  if (excludeInverted && parsedShape === "inverted") {
    parsedShape = pickNippleFallback(rShape, male, excludedShapes);
  }

  // When an explicit shape override/extraction selects the archetype, build from its preset BEFORE
  // overlaying explicit local card dimensions so shape edits never overwrite local card measurements.
  const shape: NippleShape = nippleShapeOverride ?? parsedShape;
  const preset = NIPPLE_PRESETS[shape];

  // Areola diameter scale: scope out local nipple phrases in mixed clauses ("small nipples surrounded by large areolas").
  const bustLift = breastMl > 0 ? clamp((breastMl - 280) / 1400, -0.08, 0.2) : 0;
  let areolaScale = preset.areolaScale + (rAr - 0.5) * 0.26 + bustLift + ageDark * 0.4;
  if (hasExplicitSmallAr) {
    declared.push("areolaScale");
    areolaScale = 0.66 + 0.1 * rAr;
  } else if (
    /\b(?:huge|oversized|very\s*large|saucer|silver[- ]?dollar|dinner[- ]?plate|expansive)\b/i.test(
      arScoped,
    ) &&
    AREOLA_NOUN.test(arScoped)
  ) {
    declared.push("areolaScale");
    areolaScale = 1.48 + 0.14 * rAr;
  } else if (
    /\b(?:large|wide|broad|big|generous)\b/i.test(arScoped) &&
    AREOLA_NOUN.test(arScoped)
  ) {
    declared.push("areolaScale");
    areolaScale = 1.28 + 0.14 * rAr;
  }

  // Papilla projection & width: strip local areola phrases in mixed clauses and match both prefix
  // ("tiny nipples", "large and dark nipples") and post-nominal/parenthesized ("nipples (tiny)") orders.
  let papillaScale = preset.papillaScale + (rPapH - 0.5) * 0.28;
  let papillaWidth = preset.papillaWidth + (rPapW - 0.5) * 0.24;
  const hasNipSize = (words: string): boolean =>
    new RegExp(
      `\\b(?:${words})\\s+(?:(?:and\\s+)?${PRENOMINAL_MOD_WORD}\\s+){0,4}(?:nipples?|nips?)\\b|\\b(?:nipples?|nips?)\\s+(?:(?:are|is|look(?:s)?|seem(?:s)?|stay(?:s)?|remain(?:s)?)\\s+)?(?:(?:and\\s+)?${PRENOMINAL_MOD_WORD}\\s+){0,3}(?:${words})\\b`,
      "i",
    ).test(nipOnly);
  if (hasNipSize("tiny|small|petite|delicate|dainty|little")) {
    papillaScale = 0.72 + 0.08 * rPapH;
    papillaWidth = 0.78 + 0.08 * rPapW;
    declared.push("papillaScale", "papillaWidth");
  } else if (hasNipSize("long|tall|protruding|prominent")) {
    papillaScale = 1.38 + 0.18 * rPapH;
    declared.push("papillaScale");
  } else if (hasNipSize("large|big|thick|fat|wide|broad|bulbous")) {
    papillaScale = 1.28 + 0.16 * rPapH;
    papillaWidth = 1.28 + 0.14 * rPapW;
    declared.push("papillaScale", "papillaWidth");
  } else {
    if (shape === "prominent") papillaScale = Math.max(papillaScale, 1.3);
    if (shape === "flat") papillaScale = Math.min(papillaScale, 0.76);
    if (shape === "broad") papillaWidth = Math.max(papillaWidth, 1.28);
    if (shape === "petite") {
      papillaScale = Math.min(papillaScale, 0.84);
      papillaWidth = Math.min(papillaWidth, 0.88);
    }
  }

  let montgomery = preset.montgomery + (rMont - 0.5) * 0.28 + (breastMl > 450 ? 0.08 : 0);
  if (negatedBumpy || /\b(?:smooth|sleek|unblemished)\b/i.test(cleanedNip)) {
    declared.push("montgomery");
    montgomery = Math.min(montgomery, 0.22 + 0.08 * rMont);
  } else if (
    shape === "bumpy" ||
    hasPositiveGland ||
    /\b(?:bumpy|pebbled)\b/i.test(cleanedNip) ||
    GLAND_NOUN.test(cleanedNip)
  ) {
    declared.push("montgomery");
    montgomery = Math.max(montgomery, 0.84 + 0.14 * rMont);
  }

  let puffiness = preset.puffiness + (rPuff - 0.5) * 0.16;
  const hasPuffyAreola =
    /\b(?:puffy|puffed|poofy|swollen|domed|mounded|pillowy)\b/i.test(arScoped) ||
    (/\b(?:plump|raised)\b/i.test(arScoped) && AREOLA_NOUN.test(arScoped));
  if (hasPuffyAreola) declared.push("puffiness");
  if (shape === "puffy" || hasPuffyAreola) puffiness = Math.max(puffiness, 0.84 + 0.14 * rPuff);
  else if (shape === "flat") puffiness = Math.min(puffiness, 0.12);

  let borderSoftness =
    preset.borderSoftness + (rBorder - 0.5) * 0.22 + tone * 0.14 + ageDark * 0.45;
  if (/\b(?:crisp|sharp|defined|distinct|neat)\b/i.test(arScoped)) {
    declared.push("borderSoftness");
    borderSoftness = 0.16 + 0.1 * rBorder;
  } else if (
    /\b(?:feathered|blended|blurred|soft[- ]?edged?|mottled|faded)\b|\bsoft\s+(?:at|around|along)\s+(?:the\s+|their\s+)?(?:edges?|borders?|margins?|rims?)\b/i.test(
      cleanedNip,
    )
  ) {
    declared.push("borderSoftness");
    borderSoftness = 0.78 + 0.18 * rBorder;
  }

  // Strip shade ("soft pink", "soft-pink", "soft dusty rose") and border ("soft-edged", "soft at the edges") idioms before reading mechanical softness.
  const firmnessText = cleanedNip
    .replace(SOFT_SHADE_RE, " ")
    .replace(
      /\bsoft(?:[- ]?(?:edged?|edges|borders?|margins?|rims?)|\s+(?:at|around|along)\s+(?:the\s+|their\s+)?(?:edges?|borders?|margins?|rims?))\b/gi,
      " ",
    );
  let firmness = preset.firmness + (rFirm - 0.5) * 0.22 - ageDark * 0.3;
  if (/\b(?:firm|taut|tight|hard|perky|resilient)\b/i.test(firmnessText)) {
    declared.push("firmness");
    firmness = Math.max(firmness, 0.74 + 0.18 * rFirm);
  } else if (/\b(?:soft|supple|yielding|squishy|pillowy|tender)\b/i.test(firmnessText)) {
    declared.push("firmness");
    firmness = Math.min(firmness, 0.26 + 0.12 * rFirm);
  }

  let asymmetry = (rAsym - 0.5) * 0.12;
  if (negatedAsym) {
    asymmetry = 0;
  } else if (LEFT_LARGER_RE.test(cleanedNip)) {
    asymmetry = 0.2 + 0.1 * rAsym;
  } else if (RIGHT_LARGER_RE.test(cleanedNip)) {
    asymmetry = -(0.2 + 0.1 * rAsym);
  } else if (LEFT_HIGHER_RE.test(cleanedNip)) {
    asymmetry = 0.2 + 0.1 * rAsym;
  } else if (RIGHT_HIGHER_RE.test(cleanedNip)) {
    asymmetry = -(0.2 + 0.1 * rAsym);
  } else if (/\b(?:asymmetric(?:al)?|uneven)\b/i.test(cleanedNip)) {
    asymmetry = (rAsym < 0.5 ? -1 : 1) * (0.18 + 0.12 * Math.abs(rAsym - 0.5) * 2);
  }

  let texture = preset.texture + (rTex - 0.5) * 0.22 + ageDark * 0.35;
  if (/\b(?:smooth|sleek)\b/i.test(cleanedNip)) {
    declared.push("texture");
    texture = Math.min(texture, 0.24 + 0.1 * rTex);
  } else if (/\b(?:textured|pebbled|crinkled|wrinkled|ridged|bumpy)\b/i.test(cleanedNip)) {
    declared.push("texture");
    texture = Math.max(texture, 0.74 + 0.2 * rTex);
  }

  let inversion = shape === "inverted" ? preset.inversion + (rInv - 0.5) * 0.24 : 0;
  if (shape === "inverted") {
    if (
      !negatedDeepInv &&
      /\b(?:(?:deeply|permanently|severely|fully|strongly)(?:\s+[a-z-]+)?\s+(?:inverted|recessed|sunken|indented)|grade[- ]?(?:3|iii))\b/i.test(
        cleanedNip,
      )
    ) {
      declared.push("inversion");
      inversion = 0.88 + 0.1 * rInv;
    } else if (
      !negatedMildInv &&
      /\b(?:(?:slightly|mildly|partially|gently)(?:\s+[a-z-]+)?\s+(?:inverted|recessed|indented)|grade[- ]?(?:1|i)\b|shy|retractile)\b/i.test(
        cleanedNip,
      )
    ) {
      declared.push("inversion");
      inversion = 0.38 + 0.14 * rInv;
    }
  }

  const profile = {
    areolaScale: clamp(areolaScale, 0.55, 1.75),
    papillaScale: clamp(papillaScale, 0.55, 1.75),
    papillaWidth: clamp(papillaWidth, 0.65, 1.55),
    shape,
    pigmentShift: clamp(pigmentShift, -1, 1),
    roseShift: clamp(roseShift, -0.5, 1),
    montgomery: clamp(montgomery, 0.1, 1),
    puffiness: clamp(puffiness, 0, 1),
    borderSoftness: clamp(borderSoftness, 0.1, 1),
    firmness: clamp(firmness, 0.1, 1),
    asymmetry: clamp(asymmetry, -0.35, 0.35),
    texture: clamp(texture, 0.15, 1),
    inversion: clamp(inversion, 0, 1),
  };
  const stated: NippleReading["stated"] = {};
  for (const key of declared) stated[key] = profile[key];
  return {
    profile,
    stated,
    papilla: papilla === shape ? papilla : undefined,
  };
}

interface ParsedPenisMeasures {
  erectLength?: number;
  flaccidLength?: number;
  erectGirth?: number;
  flaccidGirth?: number;
}

// "around" before a number means "approximately" ("around 7 inches long"), while after a number
// it denotes circumference ("5 inches around").
const PREFIX_GIRTH_LABEL = /\b(?:girth|thick(?:ness)?|circumference|wide)\b/i;
const SUFFIX_GIRTH_LABEL = /\b(?:girth|thick(?:ness)?|around|circumference|wide)\b/i;
const LENGTH_LABEL = /\b(?:long|length|shaft)\b/i;
const FLACCID_LABEL = /\b(?:flaccid|soft|relaxed)\b/i;
const ERECT_LABEL = /\b(?:erect|hard|stiff|aroused)\b/i;
const SUFFIX_TOKEN =
  /^\s*(?:(?:in|of|when|while)\s+)?(girth|thick(?:ness)?|around|circumference|wide|long|length|shaft|flaccid|soft|relaxed|erect|hard|stiff|aroused)\b(?!\s*:)/i;
const MEASURE_RE =
  /(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?[\s-]*(?:(cm\b|centimet(?:er|re)s?\b)|(in(?:ch(?:es)?)?\b|"))/gi;

/**
 * Parses clause-local cm/inch measurements into erect/flaccid length and girth.
 * Resolves intervening boundary labels right-to-left across 2, 3, or more
 * unpunctuated measurements so prefixes introducing a later number
 * ("19 cm erect girth 12 cm flaccid girth 10 cm") stay with that number.
 */
function parsePenisMeasures(text: string): ParsedPenisMeasures {
  interface SuffixTok {
    word: string;
    dim: "girth" | "length" | undefined;
    state: "soft" | "erect" | undefined;
    hasPrep: boolean;
    endOffset: number;
  }
  const scanSuffixes = (seg: string): SuffixTok[] => {
    const out: SuffixTok[] = [];
    let scanDim: "girth" | "length" | undefined;
    let scanState: "soft" | "erect" | undefined;
    let offset = 0;
    for (let step = 0; step < 2; step++) {
      const tok = SUFFIX_TOKEN.exec(seg.slice(offset));
      if (tok === null) break;
      const word = tok[1] ?? "";
      const tokDim = SUFFIX_GIRTH_LABEL.test(word)
        ? "girth"
        : LENGTH_LABEL.test(word)
          ? "length"
          : undefined;
      const tokState = FLACCID_LABEL.test(word)
        ? "soft"
        : ERECT_LABEL.test(word)
          ? "erect"
          : undefined;
      if (tokDim !== undefined && scanDim !== undefined) break;
      if (tokState !== undefined && scanState !== undefined) break;
      const hasPrep = /^\s*(?:in|of|when|while)\b/i.test(tok[0]);
      offset += tok[0].length;
      if (tokDim !== undefined) scanDim = tokDim;
      if (tokState !== undefined) scanState = tokState;
      out.push({ word, dim: tokDim, state: tokState, hasPrep, endOffset: offset });
    }
    return out;
  };

  const out: ParsedPenisMeasures = {};
  for (const clause of splitClauses(text)) {
    const matches = [...clause.matchAll(MEASURE_RE)];
    if (matches.length === 0) continue;

    // Partition the clause into gaps around each measurement: gap[0] m[0] gap[1] m[1] ... gap[n].
    const gaps: string[] = [];
    for (let i = 0; i <= matches.length; i++) {
      const prevEnd =
        i === 0 ? 0 : (matches[i - 1]?.index ?? 0) + (matches[i - 1]?.[0].length ?? 0);
      const nextStart = i < matches.length ? (matches[i]?.index ?? clause.length) : clause.length;
      gaps.push(clause.slice(prevEnd, nextStart));
    }

    const suffixConsumed = new Array<number>(matches.length).fill(0);
    const suffixDim: ("girth" | "length" | undefined)[] = new Array(matches.length);
    const suffixState: ("soft" | "erect" | undefined)[] = new Array(matches.length);
    const forcedDim: ("girth" | "length" | undefined)[] = new Array(matches.length);
    const forcedState: ("soft" | "erect" | undefined)[] = new Array(matches.length);

    // Pass 1 (left-to-right): propagate prefixes forced onto m[i] (gap[0], colon labels, or tokens conflicting with m[i-1]'s forced prefix).
    for (let i = 0; i < matches.length; i++) {
      const preGap = gaps[i] ?? "";
      let forcedSegment: string;
      if (i === 0) {
        forcedSegment = preGap;
      } else {
        const prevTokens = scanSuffixes(preGap);
        let prevEnd = 0;
        for (const tk of prevTokens) {
          if (
            (tk.dim !== undefined && forcedDim[i - 1] !== undefined) ||
            (tk.state !== undefined && forcedState[i - 1] !== undefined)
          ) {
            break;
          }
          prevEnd = tk.endOffset;
        }
        forcedSegment = preGap.slice(prevEnd);
      }
      forcedDim[i] = PREFIX_GIRTH_LABEL.test(forcedSegment)
        ? "girth"
        : LENGTH_LABEL.test(forcedSegment)
          ? "length"
          : undefined;
      forcedState[i] = FLACCID_LABEL.test(forcedSegment)
        ? "soft"
        : ERECT_LABEL.test(forcedSegment)
          ? "erect"
          : undefined;
    }

    // Pass 2 (right-to-left): resolve how many trailing tokens belong as suffix to m[i] vs prefix to m[i+1].
    for (let i = matches.length - 1; i >= 0; i--) {
      const preGap = gaps[i] ?? "";
      const postGap = gaps[i + 1] ?? "";
      const preLabels = scanSuffixes(preGap);
      // Whether m[i] already owns a prefix label (forced by pass 1, colon-marked, or >=2 labels in preGap).
      const preHasOwnLabel =
        forcedDim[i] !== undefined ||
        forcedState[i] !== undefined ||
        (i > 0 && preLabels.length >= 2);

      const allTokens = scanSuffixes(postGap);
      const tokens = [...allTokens];
      // Stop suffix tokens before any label that conflicts with m[i]'s forced prefix.
      for (let k = 0; k < tokens.length; k++) {
        const tk = tokens[k];
        if (
          tk !== undefined &&
          ((tk.dim !== undefined && forcedDim[i] !== undefined) ||
            (tk.state !== undefined && forcedState[i] !== undefined))
        ) {
          tokens.length = k;
          break;
        }
      }

      if (i + 1 < matches.length && tokens.length > 0) {
        let claimedNextDim = suffixDim[i + 1] !== undefined;
        let claimedNextState = suffixState[i + 1] !== undefined;
        for (const rem of allTokens.slice(tokens.length)) {
          if (rem.dim !== undefined) claimedNextDim = true;
          if (rem.state !== undefined) claimedNextState = true;
        }
        const allEnd = allTokens[allTokens.length - 1]?.endOffset ?? 0;
        if (postGap.slice(allEnd).trim() === "") {
          while (tokens.length > 0) {
            const lastTok = tokens[tokens.length - 1];
            if (lastTok === undefined) break;
            const mHasLabelBeforeLast = preHasOwnLabel || tokens.length > 1;
            const nextNeedsIt = lastTok.dim !== undefined ? !claimedNextDim : !claimedNextState;
            if (
              !mHasLabelBeforeLast ||
              lastTok.hasPrep ||
              lastTok.word.toLowerCase() === "around" ||
              !nextNeedsIt
            ) {
              break;
            }
            if (lastTok.dim !== undefined) claimedNextDim = true;
            if (lastTok.state !== undefined) claimedNextState = true;
            tokens.pop();
          }
        }
      }

      for (const tok of tokens) {
        if (tok.dim !== undefined) suffixDim[i] = tok.dim;
        if (tok.state !== undefined) suffixState[i] = tok.state;
        suffixConsumed[i] = tok.endOffset;
      }
    }

    // Apply left-to-right using each gap's unclaimed remainder as prefix for m[i] plus resolved suffix for m[i].
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      if (m === undefined) continue;
      const a = Number(m[1]);
      const b = m[2] !== undefined ? Number(m[2]) : a;
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      const avg = 0.5 * (a + b);
      const cm = m[3] !== undefined ? avg : avg * 2.54;
      if (cm < 5 || cm > 32) continue;

      const preGap = gaps[i] ?? "";
      const prefix = i === 0 ? preGap : preGap.slice(suffixConsumed[i - 1] ?? 0);
      const prefixDim: "girth" | "length" | undefined = PREFIX_GIRTH_LABEL.test(prefix)
        ? "girth"
        : LENGTH_LABEL.test(prefix)
          ? "length"
          : undefined;
      const prefixState: "soft" | "erect" | undefined = FLACCID_LABEL.test(prefix)
        ? "soft"
        : ERECT_LABEL.test(prefix)
          ? "erect"
          : undefined;

      const dim = prefixDim ?? suffixDim[i];
      const state = prefixState ?? suffixState[i];
      const isGirth = dim === "girth";
      const isSoft = state === "soft";
      if (isGirth) {
        if (isSoft) out.flaccidGirth ??= cm;
        else out.erectGirth ??= cm;
      } else if (isSoft) {
        out.flaccidLength ??= cm;
      } else {
        out.erectLength ??= cm;
      }
    }
  }
  return out;
}

const NON_SHAFT_PART =
  /\b(?:balls?|scrotum|testes|testicles|sac|foreskin|prepuce|head|glans|tip|hair|pubic|pubes|bush|patch|strip|runway|triangle|regrowth|regrowing|regrown|stubble|stubbly|grooming|groin|crotch|bikini[- ]?line|scars?|tattoos?|piercings?|moles?|birthmarks?|marks?)\b/i;
const SHAFT_PART = /\b(?:penis|cock|dick|phallus|shaft|member|length|girth)\b/i;
const NON_SHAFT_MOD_PHRASE =
  /\b(?:(?!\b(?:penis|cock|dick|phallus|shaft|member|but|and|with|has|have|erect|flaccid|soft|hard|cm|mm|inches?|in)\b)[a-z0-9.-]+\s+){1,3}(?:balls?|scrotum|testes|testicles|sac|foreskin|prepuce|head|glans|tip|pubic\s+hair|hair|pubes|bush|patch|strip|runway|triangle|regrowth|regrowing|regrown|stubble|stubbly|grooming|groin|crotch|bikini[- ]?line|scars?|tattoos?|piercings?|moles?|birthmarks?|marks?)\b/gi;

/** Single-word modifier test for linear-time prenominal grooming/non-shaft grouping (no overlapping regex repetition). */
const SHAFT_MOD_WORD = new RegExp(`^(?:${PRENOMINAL_MOD_WORD})$`, "i");
const GROOMING_MOD_WORD =
  /^(?:very|slightly|fairly|quite|really|soft(?:ly)?|light(?:ly)?|dark(?:ly)?|pale|deep|fine|thin|narrow|slim|short|small|tiny|little|neat(?:ly)?|sparse|thick|dense|bushy|heavy|full|coarse|curly|wavy|straight|silky|fluffy|wispy|prickly|stubbly|trimmed|cropped|shaved|shaven|waxed|groomed|landing|bikini|vertical|inverted|black|brown|blonde?|red|auburn|ginger|copper|grey|gray|white)$/i;
const LEADING_ARTICLE = /^(?:an?|the|his|her)\b/i;
const MEASUREMENT_LANDMARK =
  /\b(?:measured|measuring)\s+(?:from|at|to)\s+(?:the\s+)?(?:groin|crotch|pubic(?:\s+bone)?|pelvis|base)\b/gi;
const CLAUSE_PREDICATE_VERB = /\b(?:is|are|was|were|has|have|had|looks?|feels?|hangs?|sits?)\b/i;
const TRAILING_ARTICLE_MOD =
  /\b(?:has|have|had|keeps?|wears?|with|sports?|shows?|features?)\s+((?:an?|the|his|her)\s+[a-z-]+(?:\s+[a-z-]+){0,3})$/i;

/** Returns whether a clause consists solely of optional leading article + modifier words (no digits or nouns). */
function isModifierOnlyClause(clause: string, groomingOnly: boolean): boolean {
  if (/\d/.test(clause)) return false;
  const words = clause.trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (first === undefined) return false;
  const start = LEADING_ARTICLE.test(first) ? 1 : 0;
  if (start >= words.length) return false;
  for (let i = start; i < words.length; i++) {
    const w = words[i];
    if (w === undefined) continue;
    if (groomingOnly) {
      if (!GROOMING_MOD_WORD.test(w)) return false;
    } else if (!SHAFT_MOD_WORD.test(w) && !GROOMING_MOD_WORD.test(w)) {
      return false;
    }
  }
  return true;
}

/** Strips clauses and local phrases attached to non-shaft parts (hair, balls, foreskin, glans, groin scars) so they never resize the shaft. */
function shaftDescriptorText(text: string): string {
  // Isolate parentheticals containing measurements or body parts as semicolon boundaries so
  // content inside parens ("19 cm erect (9 cm soft, light stubble)") never merges outward.
  const parenExpanded = text.replace(/[([]([^()[\]]*)[)\]]/g, (_m, inner: string) =>
    PAREN_CLAUSE_CONTENT.test(inner)
      ? `; ${inner}; `
      : ` ${inner.replace(/[,;/]+|\b(?:and|with|but)\b/gi, " ")} `,
  );
  // Split into O(N) clause tokens while preserving each inter-clause separator.
  const pieces: { text: string; sep: string }[] = [];
  const delim =
    /([,;\n/]+|\s*\+\s*(?=[a-z0-9])|\s*&\s*|(?<!\d)\.(?!\d)|\b(?:with|but|and|plus)\b)/gi;
  let last = 0;
  let prevSep = "";
  for (const m of parenExpanded.matchAll(delim)) {
    const sep = m[0];
    const seg = parenExpanded.slice(last, m.index).trim();
    if (seg !== "") pieces.push({ text: seg, sep: prevSep });
    prevSep = sep;
    last = m.index + sep.length;
  }
  const tail = parenExpanded.slice(last).trim();
  if (tail !== "") pieces.push({ text: tail, sep: prevSep });

  const drop = new Array<boolean>(pieces.length).fill(false);
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    if (piece === undefined) continue;
    // Strip measurement-origin landmarks ("measured from the groin") before non-shaft filtering
    // so explicit shaft measurements ("9 cm soft measured from the groin") stay intact.
    const effective = piece.text.replace(MEASUREMENT_LANDMARK, " ").trim();
    piece.text = effective;
    if (NON_SHAFT_PART.test(effective) && !SHAFT_PART.test(effective)) {
      drop[i] = true;
    }
  }
  // Propagate drop backward across comma / "and" / "&" into adjacent prenominal modifier-only
  // clauses ("a short, dark regrowth", "a short & thick regrowth", "He has a short and thick regrowth")
  // while stopping at independent subject+predicate clauses ("His penis is long and thick, scrotum is shaved"),
  // left-coordinated shaft predicates, and explicit measurements ("9 cm soft, light stubble").
  for (let i = pieces.length - 2; i >= 0; i--) {
    if (drop[i] || !drop[i + 1]) continue;
    const curPiece = pieces[i];
    const next = pieces[i + 1];
    if (curPiece === undefined || next === undefined) continue;
    if (LEADING_ARTICLE.test(next.text) || CLAUSE_PREDICATE_VERB.test(next.text)) continue;
    const sep = next.sep.trim().toLowerCase();
    const isCoord = sep === "and" || sep === "&";
    const isComma = sep === ",";
    if (!isCoord && !isComma) continue;
    const cur = curPiece.text;
    if (SHAFT_PART.test(cur) || NON_SHAFT_PART.test(cur)) continue;
    const hasArt = LEADING_ARTICLE.test(cur);
    const curSep = curPiece.sep.trim().toLowerCase();
    if (isComma && !hasArt && (curSep === "and" || curSep === "&")) continue;
    if (isModifierOnlyClause(cur, isComma && !hasArt)) {
      drop[i] = true;
    } else {
      const suffix = TRAILING_ARTICLE_MOD.exec(cur);
      const trailing = suffix?.[1];
      if (trailing !== undefined && isModifierOnlyClause(trailing, false)) {
        curPiece.text = cur.slice(0, cur.length - trailing.length).trim();
      }
    }
  }

  const kept: string[] = [];
  for (let i = 0; i < pieces.length; i++) {
    if (drop[i]) continue;
    const piece = pieces[i];
    if (piece === undefined) continue;
    const clause = piece.text;
    if (!NON_SHAFT_PART.test(clause)) {
      kept.push(clause);
    } else if (SHAFT_PART.test(clause)) {
      const stripped = clause
        .replace(NON_SHAFT_MOD_PHRASE, " ")
        .replace(new RegExp(NON_SHAFT_PART.source, "gi"), " ");
      kept.push(stripped);
    }
  }
  return kept.join(", ");
}

const PENIS_NEG_WORD =
  "(?:monster|massive|huge|enormous|gigantic|footlong|horse|well[- ]?endowed|hung|large|big|long|generous|impressive|above[- ]?average|small|tiny|modest|petite|short|micro|thick|girthy|fat|wide|heavy|broad|stout|slender|slim|thin|narrow|lean|grower|shower|straight|curved?\\s*(?:up(?:ward)?|down(?:ward)?|(?:to\\s+the\\s+)?(?:left|right))|leans?\\s+(?:to\\s+the\\s+)?(?:left|right)|upward\\s*curve|downward\\s*curve|banana|mushroom|flared|bulbous|tapered|pointed|(?:broad|wide|thick|narrow|slim)\\s*head|(?:heavy|large|big|tight|high|small)\\s*(?:balls|scrotum)|low[- ]?hanging|full\\s*sac|compact|(?:pale|light|soft|bright|dark|deep|very\\s*dark)\\s+(?:pink|rosy|brown|tan|chocolate|ebony|plum|purple|red)|pale|pink|rosy|dark|brown|deep|chocolate|ebony)";
const NEG_PENIS_TRAIT_RE = new RegExp(
  `\\b(?:not|never|no|without|neither)\\s+(?:an?\\s+)?(?:(?:very|too|really)\\s+)?${PENIS_NEG_WORD}(?:\\s+(?:or|nor)\\s+(?:an?\\s+)?(?:(?:very|too|really)\\s+)?${PENIS_NEG_WORD})*\\b`,
  "gi",
);

function readPenis(
  genitalsText: string,
  tone: number,
  groups: Readonly<Record<FigureGroup, number>>,
  height: number,
  age: number,
  rand: () => number,
): FigureIntimate["penis"] {
  // Unconditional baseline draws so local overrides never perturb unrelated defaults.
  const rLen1 = rand();
  const rLen2 = rand();
  const rGirth1 = rand();
  const rGirth2 = rand();
  const rRatio = rand();
  const rFlaccidG = rand();
  const rFore = rand();
  const rPrep = rand();
  const rAngle = rand();
  const rCurveUp = rand();
  const rCurveSide = rand();
  const rFlare = rand();
  const rScrot = rand();
  const rLeft = rand();
  const rPig = rand();

  const text = genitalsText.trim();
  const cleanedText = text.replace(NEG_PENIS_TRAIT_RE, " ");
  const shaftText = shaftDescriptorText(cleanedText);
  const hScale = clamp((height - 176) / 140, -0.08, 0.12);
  const measures = parsePenisMeasures(shaftDescriptorText(text));

  // Grower vs. shower ratio: realistic wide human spectrum (0.48 to 0.82).
  let flaccidRatio = 0.56 + 0.18 * rRatio;
  if (/\bgrower\b/i.test(cleanedText)) flaccidRatio = 0.48 + 0.08 * rRatio;
  else if (/\bshower\b/i.test(cleanedText)) flaccidRatio = 0.72 + 0.1 * rRatio;

  const bellLen = rLen1 + rLen2 - 1;
  const bellGirth = rGirth1 + rGirth2 - 1;
  let erectLength = 15.2 * (1 + hScale) + bellLen * 2.6;
  let erectGirth = 12.6 * (1 + hScale * 0.6) + bellGirth * 1.5;

  if (measures.erectLength !== undefined) {
    erectLength = measures.erectLength;
  } else if (measures.flaccidLength !== undefined) {
    erectLength = measures.flaccidLength / flaccidRatio;
  } else if (/\b(?:monster|massive|huge|enormous|gigantic|footlong|horse)\b/i.test(shaftText)) {
    erectLength = 20.8 + 2.2 * rLen1;
  } else if (/\b(?:well[- ]?endowed|hung|large|big|long|generous|impressive)\b/i.test(shaftText)) {
    erectLength = 17.8 + 2.0 * rLen1;
  } else if (/\b(?:above[- ]?average)\b/i.test(shaftText)) {
    erectLength = 16.5 + 1.2 * rLen1;
  } else if (/\b(?:small|tiny|modest|petite|short|micro)\b/i.test(shaftText)) {
    erectLength = 11.8 + 1.5 * rLen1;
  }

  if (measures.erectGirth !== undefined) {
    erectGirth = measures.erectGirth;
  } else if (measures.flaccidGirth !== undefined) {
    erectGirth = measures.flaccidGirth / 0.8;
  } else if (/\b(?:soda\s*can|massive\s*girth|enormously?\s*thick)\b/i.test(shaftText)) {
    erectGirth = 15.4 + 0.9 * rGirth1;
  } else if (/\b(?:thick|girthy|fat|wide|heavy|broad|stout)\b/i.test(shaftText)) {
    erectGirth = 13.9 + 1.3 * rGirth1;
  } else if (/\b(?:slender|slim|thin|narrow|lean)\b/i.test(shaftText)) {
    erectGirth = 10.9 + 0.9 * rGirth1;
  }

  const clampedErectLen = clamp(erectLength, 11.0, 24.0);
  const flaccidLength = clamp(
    measures.flaccidLength ?? clampedErectLen * flaccidRatio,
    6.0,
    Math.min(13.5, clampedErectLen),
  );
  const clampedErectGirth = clamp(erectGirth, 10.0, 16.5);
  const flaccidGirth = clamp(
    measures.flaccidGirth ?? clampedErectGirth * (0.76 + 0.08 * rFlaccidG),
    7.0,
    Math.min(12.0, clampedErectGirth),
  );

  // Circumcision / foreskin state: resolve explicit negations & removal phrases before bare "foreskin".
  let foreskin: ForeskinKind;
  const negUncut =
    /\b(?:not|never|no|without)\s+(?:uncircumcised|un-?cut|intact|foreskin)\b/i.test(text) ||
    /\bforeskin\s+(?:removed|gone|absent)\b/i.test(text);
  const negCut = /\b(?:not|never)\s+(?:circumcised|cut)\b/i.test(text);
  if (negUncut) {
    foreskin = "circumcised";
  } else if (
    /\b(?:partial(?:ly)?\s*(?:circumcised|covered)|short\s*foreskin|half[- ]?covered)\b/i.test(text)
  ) {
    foreskin = "partial";
  } else if (negCut || /\b(?:uncircumcised|un-?cut|intact|hooded)\b/i.test(text)) {
    foreskin = "intact";
  } else if (/\b(?:circumcised|cut)\b/i.test(text)) {
    foreskin = "circumcised";
  } else if (/\bforeskin\b/i.test(text)) {
    foreskin = "intact";
  } else {
    foreskin = rFore < 0.58 ? "intact" : rFore < 0.88 ? "circumcised" : "partial";
  }
  const prepuceDetail = foreskin === "circumcised" ? 0.35 + 0.38 * rPrep : 0.25 + 0.7 * rPrep;

  // Erection angle & natural curvature (+curveSide = anatomical left, matching +x).
  const ageAngle = clamp((age - 22) / 60, 0, 1) * 14;
  let erectAngle = 22 - ageAngle + (rAngle - 0.5) * 26;
  let curveUp = (rCurveUp - 0.35) * 0.55;
  let curveSide = (rCurveSide - 0.5) * 0.44;
  if (/\b(?:straight)\b/i.test(cleanedText)) {
    curveUp = 0.04;
    curveSide = 0;
  }
  if (/\b(?:curved?\s*up(?:ward)?|upward\s*curve|banana)\b/i.test(cleanedText)) {
    curveUp = 0.65 + 0.28 * rCurveUp;
    erectAngle = Math.max(erectAngle, 20);
  } else if (/\b(?:curved?\s*down(?:ward)?|downward\s*curve)\b/i.test(cleanedText)) {
    curveUp = -(0.38 + 0.18 * rCurveUp);
    erectAngle = Math.min(erectAngle, 6);
  }
  if (/\b(?:curves?|curved|leans?)\s+(?:to\s+the\s+)?left\b/i.test(cleanedText)) {
    curveSide = 0.38 + 0.24 * rCurveSide;
  } else if (/\b(?:curves?|curved|leans?)\s+(?:to\s+the\s+)?right\b/i.test(cleanedText)) {
    curveSide = -(0.38 + 0.24 * rCurveSide);
  }

  // Glans corona flare.
  let glansFlare = 0.88 + 0.28 * rFlare;
  if (/\b(?:mushroom|flared|broad\s*head|wide\s*head|thick\s*head|bulbous)\b/i.test(cleanedText)) {
    glansFlare = 1.24 + 0.1 * rFlare;
  } else if (/\b(?:tapered|pointed|narrow\s*head|slim\s*head)\b/i.test(cleanedText)) {
    glansFlare = 0.72 + 0.1 * rFlare;
  }

  // Scrotal hang & fullness.
  let scrotumHang = 0.85 + 0.35 * rScrot + clamp((age - 30) / 60, 0, 1) * 0.16;
  if (
    /\b(?:heavy\s*balls|low[- ]?hanging|large\s*balls|big\s*balls|full\s*sac)\b/i.test(cleanedText)
  ) {
    scrotumHang = 1.28 + 0.14 * rScrot;
  } else if (
    /\b(?:tight\s*(?:balls|scrotum)|high\s*(?:balls|scrotum)|small\s*balls|compact)\b/i.test(
      cleanedText,
    )
  ) {
    scrotumHang = 0.7 + 0.08 * rScrot;
  }
  const leftLower: 1 | -1 = rLeft < 0.76 ? 1 : -1;

  // Phenotype intimate hyperpigmentation baseline + card words (ignoring pubic hair color).
  const penisPigText = withoutHairText(cleanedText);
  let pigmentShift =
    -0.08 * groups.white * (1 - tone) +
    0.08 * groups.asian +
    0.16 * groups.middleEastern +
    0.24 * groups.black +
    (rPig - 0.5) * 0.22;
  if (/\b(?:pale|pink|rosy)\b/i.test(penisPigText)) pigmentShift = -0.45;
  else if (/\b(?:dark|brown|deep|chocolate|ebony)\b/i.test(penisPigText)) pigmentShift = 0.55;

  return {
    flaccidLength,
    erectLength: clampedErectLen,
    flaccidGirth,
    erectGirth: clampedErectGirth,
    foreskin,
    prepuceDetail: clamp(prepuceDetail, 0.15, 1.0),
    erectAngle: clamp(erectAngle, -10, 38),
    curveUp: clamp(curveUp, -0.6, 1.0),
    curveSide: clamp(curveSide, -0.7, 0.7),
    glansFlare: clamp(glansFlare, 0.65, 1.35),
    scrotumHang: clamp(scrotumHang, 0.65, 1.45),
    leftLower,
    pigmentShift: clamp(pigmentShift, -0.6, 0.8),
  };
}

interface VulvaPreset {
  minora: LabiaMinoraKind;
  majoraFullness: number;
  majoraSpread: number;
  monsFullness: number;
  cleftLength: number;
  minoraScale: number;
  minoraThickness: number;
  minoraRuffle: number;
  minoraPeak: number;
  minoraFlare: number;
  hoodCoverage: number;
  marginDarkening: number;
}

const VULVA_PRESETS: Readonly<Record<VulvaShape, VulvaPreset>> = {
  closed: {
    minora: "tucked",
    majoraFullness: 1.08,
    majoraSpread: 0.62,
    monsFullness: 1.02,
    cleftLength: 0.92,
    minoraScale: 0.54,
    minoraThickness: 0.82,
    minoraRuffle: 0.16,
    minoraPeak: 0.44,
    minoraFlare: 0.1,
    hoodCoverage: 0.88,
    marginDarkening: 0.34,
  },
  tulip: {
    minora: "flush",
    majoraFullness: 1.22,
    majoraSpread: 0.96,
    monsFullness: 1.14,
    cleftLength: 0.98,
    minoraScale: 1.04,
    minoraThickness: 1.18,
    minoraRuffle: 0.32,
    minoraPeak: 0.42,
    minoraFlare: 0.32,
    hoodCoverage: 0.72,
    marginDarkening: 0.48,
  },
  horseshoe: {
    minora: "flush",
    majoraFullness: 0.94,
    majoraSpread: 1.16,
    monsFullness: 0.96,
    cleftLength: 1.02,
    minoraScale: 1.12,
    minoraThickness: 0.96,
    minoraRuffle: 0.44,
    minoraPeak: 0.28,
    minoraFlare: 0.48,
    hoodCoverage: 0.42,
    marginDarkening: 0.55,
  },
  curtain: {
    minora: "prominent",
    majoraFullness: 0.86,
    majoraSpread: 0.92,
    monsFullness: 0.9,
    cleftLength: 1.1,
    minoraScale: 1.44,
    minoraThickness: 0.78,
    minoraRuffle: 0.24,
    minoraPeak: 0.62,
    minoraFlare: 0.16,
    hoodCoverage: 0.76,
    marginDarkening: 0.68,
  },
  butterfly: {
    minora: "prominent",
    majoraFullness: 0.92,
    majoraSpread: 1.06,
    monsFullness: 0.96,
    cleftLength: 1.06,
    minoraScale: 1.64,
    minoraThickness: 0.92,
    minoraRuffle: 0.92,
    minoraPeak: 0.43,
    minoraFlare: 0.94,
    hoodCoverage: 0.62,
    marginDarkening: 0.82,
  },
  asymmetric: {
    minora: "prominent",
    majoraFullness: 0.96,
    majoraSpread: 0.98,
    monsFullness: 0.98,
    cleftLength: 1.02,
    minoraScale: 1.28,
    minoraThickness: 0.94,
    minoraRuffle: 0.62,
    minoraPeak: 0.48,
    minoraFlare: 0.6,
    hoodCoverage: 0.64,
    marginDarkening: 0.64,
  },
  puffy: {
    minora: "tucked",
    majoraFullness: 1.38,
    majoraSpread: 0.72,
    monsFullness: 1.38,
    cleftLength: 0.96,
    minoraScale: 0.68,
    minoraThickness: 1.14,
    minoraRuffle: 0.24,
    minoraPeak: 0.46,
    minoraFlare: 0.16,
    hoodCoverage: 0.84,
    marginDarkening: 0.42,
  },
  open: {
    minora: "flush",
    majoraFullness: 0.72,
    majoraSpread: 1.36,
    monsFullness: 0.76,
    cleftLength: 1.06,
    minoraScale: 1.04,
    minoraThickness: 0.88,
    minoraRuffle: 0.38,
    minoraPeak: 0.42,
    minoraFlare: 0.42,
    hoodCoverage: 0.34,
    marginDarkening: 0.56,
  },
};

const VULVA_ASYM_SRC = "asymmetric(?:al)?|uneven|one[- ]?sided|lopsided";

export function vulvaShapePreset(shape: VulvaShape): VulvaPreset {
  return { ...VULVA_PRESETS[shape] };
}

/** Deterministic left/right labial asymmetry for a chosen vulva shape preset. */
export function vulvaShapeAsymmetry(shape: VulvaShape, seed: number): number {
  const roll = prng((seed ^ 0x62b8c42a) >>> 0);
  const sign = roll() < 0.52 ? 1 : -1;
  const raw = shape === "asymmetric" ? sign * (0.38 + 0.14 * roll()) : (roll() - 0.5) * 0.42;
  return clamp(raw, -0.55, 0.55);
}

// Canonicalize only descriptions of this region. A bare "innie" elsewhere
// can refer to a navel or nipple, and "lips" can describe a face.
function vulvaWording(text: string): string {
  return (
    genitalWording(text)
      .replace(/[‐‑‒–—]/g, "-")
      .replace(
        /\b(?:cute|dainty|little|pretty)\s+(?=(?:innie|outie|(?:inner |outer )?(?:lips|petals|labia))\b)/gi,
        "",
      )
      .replace(/\blabia[-\s]+minora\b/gi, "inner lips")
      .replace(/\blabia[-\s]+majora\b/gi, "outer lips")
      .replace(/\blabium[-\s]+minus\b/gi, "inner lip")
      .replace(/\blabium[-\s]+majus\b/gi, "outer lip")
      .replace(/\b(inner|outer)[- ]labia\b/gi, "$1 lips")
      .replace(/\b(?:dangly|hanging|drooping)\b/gi, "dangling")
      // Preserve the directional qualifier before moving adjectives before nouns.
      .replace(/\b(?:open|parted)\s+(?:at\s+the\s+top|anteriorly)\b/gi, "horseshoe")
      .replace(
        /\b(?:vulva|vagina|pussy|genitals?)\s+(?:is|are)\s+((?:not |never )?)(puffy|pillowy|plump|closed|open)\b/gi,
        "$1$2 vulva",
      )
      .replace(
        /\b((?:left|right|one) (?:inner )?(?:lips?|labia|labium|petals?)) (?:hangs?|protrudes?) (?:slightly )?(?:lower|farther|further|more)\b/gi,
        "$1 longer",
      )
      // Keep comparisons between folds distinct from left/right differences.
      .replace(
        /\b(?:outer lips (?:fully |completely )?(?:cover|hide|conceal) (?:the |her )?inner lips|inner lips (?:are )?(?:fully |completely )?(?:covered|hidden|concealed) by (?:the |her )?outer lips)\b/gi,
        "tucked inner lips",
      )
      .replace(
        /\binner lips (?:are )?(?:longer|larger) than (?:the |her )?outer lips\b/gi,
        "protruding inner lips",
      )
      .replace(
        /\b((?:inner |outer )?(?:lips|labia|petals))\s+(?:(?:that |which )?(?:are|stay|remain)\s+)?((?:not |never |neither )?)(?:neatly |slightly )?(tucked|hidden|visible|prominent|parted|open|closed|puffy|plump|pillowy|flared|winged|ruffled|uneven|dangling|pendulous|draping|draped|short|long|separated|protruding)\b/gi,
        "$2$3 $1",
      )
      .replace(
        /\b((?:inner )?(?:lips|labia|petals))\s+(?:that |which )?(?:(?:do not|never)\s+)?(hang|dangle|drape|droop|peek|flare|protrude|stick out|extend(?:ing)? (?:past|beyond))\b/gi,
        (phrase: string, noun: string, verb: string) => {
          const denied = /\b(?:not|never)\b/i.test(phrase) ? "not " : "";
          const word = /^(?:hang|dangle|drape|droop)$/i.test(verb)
            ? "dangling"
            : /^peek$/i.test(verb)
              ? "peeking"
              : /^flare$/i.test(verb)
                ? "flared"
                : "protruding";
          return `${denied}${word} ${noun}`;
        },
      )
      .replace(
        /\b(?:longer|larger|bigger|fuller)\s+(left|right)\s+((?:inner )?(?:lips?|labia|labium|petals?))\b/gi,
        "$1 $2 longer",
      )
  );
}

const SIDE_SRC = String.raw`(?:inner\s+)?(?:lips?|labia|labium|petals?)\s+(?:(?:is|are)\s+)?(?:slightly\s+)?(?:longer|larger|bigger|fuller)`;
const VULVA_ASYM_RE = new RegExp(
  `\\b(?:${VULVA_ASYM_SRC}|(?:left|right|one)\\s+${SIDE_SRC})\\b`,
  "i",
);
const LONGER_SIDE = new RegExp(`\\b(?:left|right)\\s+${SIDE_SRC}\\b`, "i");
const GENERIC_TUCKED_RE =
  /\b(?:innie|(?:neat(?:ly)?\s*)?tucked(?:\s+(?:inner )?(?:labia|lips|petals))?|(?:hidden|small|short|petite)\s*(?:inner )?(?:labia|lips|petals))\b/i;
const GENERIC_FLUSH_RE = /\b(?:flush|medium\s*(?:inner )?(?:labia|lips))\b/i;
const GENERIC_PROMINENT_RE =
  /\b(?:outie|(?:prominent|long|protruding)\s*(?:inner\s*)?(?:labia|lips|petals)|(?:visible|prominent|long|protruding)\s*inner(?:\s*lips)?)\b/i;

// One vocabulary for both direct and negated descriptions. Prefer a named
// silhouette to a generic description of how much of a margin is visible.
const VULVA_SHAPE_PATTERNS: readonly (readonly [VulvaShape, RegExp])[] = [
  [
    "butterfly",
    /\b(?:butterfly(?:\s+wings)?|(?:winged|flared|ruffled|frilly|scalloped)\s*(?:inner\s*)?(?:labia|lips|wings|petals))\b/i,
  ],
  [
    "curtain",
    /\b(?:curtains?|(?:draping|draped|dangling|pendulous|ribbon(?:[- ]like)?|long)\s*(?:inner\s*)?(?:labia|lips|petals)|long\s*inner)\b/i,
  ],
  [
    "horseshoe",
    /\b(?:horse[- ]?shoe|upper[- ]?parted|v[- ]?shaped\s*cleft|anterior\s*(?:labia|lips)|anteriorly\s+(?:parted|open))\b/i,
  ],
  [
    "tulip",
    /\b(?:tulip|(?:flower|petal)[- ]?bud|(?:peeking|peek[- ]?a[- ]?boo)\s*(?:inner\s*)?(?:labia|lips|petals|bud)|peeking\s*inner)\b/i,
  ],
  [
    "open",
    /\b(?:(?:open|parted|separated)\s*(?:vulva|vagina|pussy|cleft|majora|outer(?:\s*lips)?)|parted\s*(?:lips|petals)|wide\s*cleft|exposed\s*(?:vestibule|inner))\b/i,
  ],
  [
    "closed",
    new RegExp(
      `\\b(?:barbie|closed\\s*(?:vulva|vagina|pussy|cleft|slit|outer lips)|tight\\s*slit|closed[- ]bud|${GENERIC_TUCKED_RE.source})\\b`,
      "i",
    ),
  ],
  [
    "puffy",
    /\b(?:puffy|pillowy|plump|cushiony|full)\s*(?:vulva|mound|outer(?:\s*lips)?|labia|lips|petals)\b/i,
  ],
  ["asymmetric", VULVA_ASYM_RE],
];

const VULVA_TERMS = [
  ...VULVA_SHAPE_PATTERNS.map(([, pattern]) => pattern.source),
  GENERIC_PROMINENT_RE.source,
  GENERIC_FLUSH_RE.source,
].join("|");
// A shared noun can be omitted from either side of "neither X nor Y".
// Consume the same free modifiers that would otherwise change the fit.
const FLARED_RE = /\b(?:flared|winged|butterfly)\b/i;
const DRAPED_RE = /\b(?:curtain(?:s)?|draping|draped|dangling|pendulous)\b/i;
const RUFFLED_RE = /\b(?:ruffled|scalloped|frilly|crinkled|crenulated)\b/i;
const VULVA_NEG_ITEM = `(?:${VULVA_TERMS}|(?:puffy|pillowy|plump)\\s*mons|puffy|plump|pillowy|fleshy|full\\s*(?:mound|mons|outer|lips|vulva)|slim|lean|delicate|flat\\s*(?:mound|mons)|petite\\s*outer|${FLARED_RE.source}|${DRAPED_RE.source}|${RUFFLED_RE.source}|hooded(?:\\s*clit(?:oris)?)?|(?:exposed|visible|covered)\\s*clit(?:oris)?|(?:parted|retracted|deep|snug)\\s*hood|(?:prominent|large|big|swollen|pronounced|tiny|small|petite|hidden)\\s*(?:clit(?:oris)?|hood)|(?:pale|baby|light|soft|bright|dark|deep|very\\s*dark)\\s+(?:pink|rosy|peach|brown|plum|mauve|purple)|pink|rosy|peach|dark|brown|plum|mauve|purple|deep)`;
const NEG_VULVA_RE = new RegExp(
  `\\b(?:not|never|no|without|neither)\\s+(?:an?\\s+)?(?:(?:very|too|really|cute|little)\\s+)?(?:${VULVA_NEG_ITEM})\\b(?:\\s+(?:or|nor)\\s+(?:an?\\s+)?(?:(?:very|too|really|cute|little)\\s+)?(?:${VULVA_NEG_ITEM})\\b)*`,
  "gi",
);

// A coordinated modifier can borrow the preceding noun, but only when
// the whole fragment describes a shape. Never carry a cue into new prose.
const VULVA_PREDICATE = new RegExp(
  `^(?:(?:an?|is|are|very|slightly|quite|cute|little|pretty|not|no|never|without)\\s+){0,4}(?:${VULVA_TERMS})$`,
  "i",
);

export function vulvaContinuation(part: string, subject: string): string {
  const phrase = vulvaWording(part);
  if (VULVA_PREDICATE.test(phrase) || !phrase.replace(NEG_VULVA_RE, "").trim()) return part;
  const noun = /^(?:vagina|pussy|genitals?)$/i.test(subject) ? "vulva" : subject;
  const complete = vulvaWording(`${part} ${noun}`);
  return VULVA_PREDICATE.test(complete) ? complete : "";
}

function readVulva(
  genitalsText: string,
  tone: number,
  groups: Readonly<Record<FigureGroup, number>>,
  bmi: number,
  seed: number,
  suggested?: Partial<FigureIntimate["vulva"]>,
): FigureIntimate["vulva"] {
  // Unconditional baseline draws so card overrides never shift unrelated traits.
  const rand = prng(seed ^ 0x91e4c2a1);
  const rMaj = rand();
  const rMinKind = rand();
  const rMinScale = rand();
  const rAsym = rand();
  const rClit = rand();
  const rPig = rand();
  const rShape = rand();
  const rSpread = rand();
  const rMons = rand();
  const rCleft = rand();
  const rThick = rand();
  const rRuffle = rand();
  const rPeak = rand();
  const rFlare = rand();
  const rHood = rand();
  const rMargin = rand();
  const rAsymSign = rand();

  const text = vulvaWording(genitalsText.trim());

  // Strip negated vulva shapes, labia minora kinds, sizes, and colors (including mixed "or"/"nor" lists) in one pass.
  const excludedMinora = new Set<LabiaMinoraKind>();
  const excludedShapes = new Set<VulvaShape>();
  let negatedAsym = false;
  const cleanedVulva = text.replace(NEG_VULVA_RE, (full) => {
    if (GENERIC_TUCKED_RE.test(full)) excludedMinora.add("tucked");
    if (GENERIC_FLUSH_RE.test(full)) excludedMinora.add("flush");
    if (GENERIC_PROMINENT_RE.test(full)) excludedMinora.add("prominent");
    for (const [candidate, re] of VULVA_SHAPE_PATTERNS) {
      if (re.test(full)) excludedShapes.add(candidate);
    }
    if (/\b(?:puffy|plump|pillowy)\b/i.test(full)) excludedShapes.add("puffy");
    if (FLARED_RE.test(full)) excludedShapes.add("butterfly");
    if (DRAPED_RE.test(full)) excludedShapes.add("curtain");
    if (VULVA_ASYM_RE.test(full)) negatedAsym = true;
    return " ";
  });

  // 1. Resolve explicit or fallback VulvaShape archetype.
  const hasAsymWord = !negatedAsym && VULVA_ASYM_RE.test(cleanedVulva);
  const genericProminent = GENERIC_PROMINENT_RE.test(cleanedVulva);
  const genericFlush = GENERIC_FLUSH_RE.test(cleanedVulva);

  let shape: VulvaShape | undefined;
  for (const [candidate, re] of VULVA_SHAPE_PATTERNS) {
    if (candidate === "asymmetric" || excludedShapes.has(candidate)) continue;
    // Do not let generic "puffy mound" shadow an explicit prominent outie ("prominent outie labia, plump mound").
    if (candidate === "puffy" && (genericProminent || genericFlush)) continue;
    if (re.test(cleanedVulva)) {
      shape = candidate;
      break;
    }
  }
  const explicitProminent = genericProminent || shape === "curtain" || shape === "butterfly";
  const explicitTucked = shape === "closed" || GENERIC_TUCKED_RE.test(cleanedVulva);
  const explicitFlush = genericFlush || shape === "tulip" || shape === "horseshoe";
  const statedShape = shape ?? (hasAsymWord ? "asymmetric" : undefined);
  if (shape === undefined) {
    const generalTable: readonly [number, VulvaShape][] = [
      [0.2, "closed"],
      [0.37, "tulip"],
      [0.5, "horseshoe"],
      [0.64, "curtain"],
      [0.77, "butterfly"],
      [0.86, "asymmetric"],
      [0.94, "puffy"],
      [1, "open"],
    ];
    const pickAllowed = (
      candidates: readonly [number, VulvaShape][],
      preferredKind: LabiaMinoraKind,
      fallback: VulvaShape,
    ): VulvaShape => {
      for (const [cut, candidate] of candidates) {
        if (rShape < cut && !excludedShapes.has(candidate)) return candidate;
      }
      const inShort = candidates.find(([, c]) => !excludedShapes.has(c))?.[1];
      if (inShort !== undefined) return inShort;
      const sameKind = generalTable.find(
        ([, c]) => !excludedShapes.has(c) && VULVA_PRESETS[c].minora === preferredKind,
      )?.[1];
      if (sameKind !== undefined) return sameKind;
      return generalTable.find(([, c]) => !excludedShapes.has(c))?.[1] ?? fallback;
    };
    if (hasAsymWord && !excludedShapes.has("asymmetric")) {
      shape = "asymmetric";
    } else if (explicitProminent) {
      shape = pickAllowed(
        [
          [0.58, "butterfly"],
          [1, "curtain"],
        ],
        "prominent",
        "butterfly",
      );
    } else if (explicitTucked) {
      shape = pickAllowed(
        [
          [0.72, "closed"],
          [1, "puffy"],
        ],
        "tucked",
        "closed",
      );
    } else if (explicitFlush) {
      shape = pickAllowed(
        [
          [0.55, "tulip"],
          [0.85, "horseshoe"],
          [1, "open"],
        ],
        "flush",
        "tulip",
      );
    } else {
      for (const [cut, candidate] of generalTable) {
        const presetKind = VULVA_PRESETS[candidate].minora;
        if (rMinKind < cut && !excludedShapes.has(candidate) && !excludedMinora.has(presetKind)) {
          shape = candidate;
          break;
        }
      }
      if (shape === undefined) {
        shape =
          generalTable.find(
            ([, c]) => !excludedShapes.has(c) && !excludedMinora.has(VULVA_PRESETS[c].minora),
          )?.[1] ??
          generalTable.find(([, c]) => !excludedShapes.has(c))?.[1] ??
          "tulip";
      }
    }
  }

  // A concrete card description owns the silhouette and laterality. Reject
  // a conflicting set of fold dimensions together, keeping independent traits.
  const proposal = suggested?.shape;
  const statedKind = explicitProminent
    ? "prominent"
    : explicitTucked
      ? "tucked"
      : explicitFlush
        ? "flush"
        : undefined;
  const conflicts = (kind: LabiaMinoraKind) =>
    excludedMinora.has(kind) || (statedKind !== undefined && statedKind !== kind);
  const conflict =
    (proposal &&
      (excludedShapes.has(proposal) ||
        (statedShape && proposal !== statedShape) ||
        conflicts(VULVA_PRESETS[proposal].minora))) ||
    (suggested?.minora && conflicts(suggested.minora));
  const dimensions = conflict ? undefined : suggested;
  const newShape = dimensions?.shape !== undefined && dimensions.shape !== shape;
  shape = dimensions?.shape ?? shape;
  const preset = VULVA_PRESETS[shape];
  const fit = newShape
    ? { ...preset, asymmetry: vulvaShapeAsymmetry(shape, seed), ...dimensions }
    : dimensions;
  const bmiShift = clamp((bmi - 22) / 28, -0.18, 0.24);

  // 2. Outer majora, mons, spread, and cleft reach with natural per-person variations.
  let majoraFullness = fit?.majoraFullness ?? preset.majoraFullness + (rMaj - 0.5) * 0.2 + bmiShift;
  let majoraSpread = fit?.majoraSpread ?? preset.majoraSpread + (rSpread - 0.5) * 0.16;
  let monsFullness =
    fit?.monsFullness ?? preset.monsFullness + (rMons - 0.5) * 0.18 + bmiShift * 0.85;
  const cleftLength = fit?.cleftLength ?? preset.cleftLength + (rCleft - 0.5) * 0.12;

  if (
    /\b(?:puffy|plump|pillowy|fleshy|full\s*(?:mound|mons|outer|lips|vulva))\b/i.test(cleanedVulva)
  ) {
    majoraFullness = Math.max(majoraFullness, 1.24 + 0.16 * rMaj);
    monsFullness = Math.max(monsFullness, 1.24 + 0.16 * rMons);
  } else if (
    /\b(?:slim|lean|delicate|flat\s*(?:mound|mons)|petite\s*outer)\b/i.test(cleanedVulva)
  ) {
    majoraFullness = Math.min(majoraFullness, 0.72 + 0.1 * rMaj);
    monsFullness = Math.min(monsFullness, 0.74 + 0.1 * rMons);
  }
  if (
    /\b(?:parted\s*(?:outer|majora|lips|cleft|vulva)|open\s*(?:cleft|outer|majora|vulva)|wide\s*cleft)\b/i.test(
      cleanedVulva,
    )
  ) {
    majoraSpread = Math.max(majoraSpread, 1.24 + 0.14 * rSpread);
  } else if (/\b(?:closed\s*(?:slit|cleft)|tight\s*slit)\b/i.test(cleanedVulva)) {
    majoraSpread = Math.min(majoraSpread, 0.64 + 0.08 * rSpread);
  }

  // 3. Labia minora presentation & detailed shape variations.
  let minora: LabiaMinoraKind = fit?.minora ?? preset.minora;
  let minoraScale = fit?.minoraScale ?? preset.minoraScale + (rMinScale - 0.5) * 0.22;
  let minoraThickness = fit?.minoraThickness ?? preset.minoraThickness + (rThick - 0.5) * 0.2;
  let minoraRuffle = fit?.minoraRuffle ?? preset.minoraRuffle + (rRuffle - 0.5) * 0.18;
  const minoraPeak = fit?.minoraPeak ?? preset.minoraPeak + (rPeak - 0.5) * 0.12;
  let minoraFlare = fit?.minoraFlare ?? preset.minoraFlare + (rFlare - 0.5) * 0.16;

  if (explicitProminent) {
    minora = "prominent";
    minoraScale = Math.max(minoraScale, 1.28 + 0.28 * rMinScale);
  } else if (explicitTucked) {
    minora = "tucked";
    minoraScale = Math.min(minoraScale, 0.52 + 0.18 * rMinScale);
  } else if (explicitFlush) {
    minora = "flush";
    minoraScale = clamp(minoraScale, 0.78, 1.16);
  }

  if (RUFFLED_RE.test(cleanedVulva)) {
    minoraRuffle = Math.max(minoraRuffle, 0.8 + 0.16 * rRuffle);
  } else if (
    /\b(?:smooth\s*(?:inner\s*)?(?:labia|lips|edges?)|sleek\s*(?:labia|lips))\b/i.test(cleanedVulva)
  ) {
    minoraRuffle = Math.min(minoraRuffle, 0.18 + 0.08 * rRuffle);
  }
  if (/\b(?:thick|fleshy|plump)\s+(?:inner\s+)?(?:labia|lips)\b/i.test(cleanedVulva)) {
    minoraThickness = Math.max(minoraThickness, 1.24 + 0.14 * rThick);
  } else if (/\b(?:thin|delicate|wafer|fine)\s+(?:inner\s+)?(?:labia|lips)\b/i.test(cleanedVulva)) {
    minoraThickness = Math.min(minoraThickness, 0.74 + 0.08 * rThick);
  }
  if (FLARED_RE.test(cleanedVulva)) {
    minoraFlare = Math.max(minoraFlare, 0.84 + 0.12 * rFlare);
  } else if (DRAPED_RE.test(cleanedVulva)) {
    minoraFlare = Math.min(minoraFlare, 0.22);
  }

  // 4. Natural left/right labial asymmetry (+left fuller, -right fuller).
  const side = cleanedVulva.match(LONGER_SIDE)?.[0];
  const explicitSide = side ? (/^left/i.test(side) ? 1 : -1) : 0;
  const asymSign = explicitSide !== 0 ? explicitSide : rAsymSign < 0.52 ? 1 : -1;
  const offset = asymSign * (0.38 + 0.14 * rAsym);
  const asymmetry = hasAsymWord
    ? offset
    : negatedAsym
      ? (rAsym - 0.5) * 0.08
      : (fit?.asymmetry ?? (shape === "asymmetric" ? offset : (rAsym - 0.5) * 0.42));

  // 5. Clitoral hood & glans scale + prepuce coverage.
  let clitorisScale = suggested?.clitorisScale ?? 0.86 + 0.3 * rClit;
  if (
    /\b(?:prominent|large|big|swollen|pronounced)\s*(?:clit(?:oris)?|hood)\b/i.test(cleanedVulva)
  ) {
    clitorisScale = 1.28 + 0.14 * rClit;
  } else if (/\b(?:tiny|small|petite|hidden)\s*(?:clit(?:oris)?|hood)\b/i.test(cleanedVulva)) {
    clitorisScale = 0.74 + 0.08 * rClit;
  }

  let hoodCoverage =
    suggested?.hoodCoverage ?? fit?.hoodCoverage ?? preset.hoodCoverage + (rHood - 0.5) * 0.16;
  if (
    /\b(?:exposed\s*clit(?:oris)?|parted\s*hood|retracted\s*hood|visible\s*clit(?:oris)?)\b/i.test(
      cleanedVulva,
    )
  ) {
    hoodCoverage = 0.28 + 0.1 * rHood;
  } else if (
    /\b(?:deep\s*hood|hooded\s*clit(?:oris)?|covered\s*clit(?:oris)?|snug\s*hood)\b/i.test(
      cleanedVulva,
    )
  ) {
    hoodCoverage = 0.88 + 0.1 * rHood;
  }

  // 6. Phenotype intimate pigmentation + margin melanin gradient (ignoring pubic hair color).
  const vulvaPigText = withoutHairText(cleanedVulva);
  let pigmentShift =
    suggested?.pigmentShift ??
    -0.1 * groups.white * (1 - tone) +
      0.1 * groups.asian +
      0.18 * groups.middleEastern +
      0.26 * groups.black +
      (rPig - 0.5) * 0.26;
  if (/\b(?:pale\s*pink|bright\s*pink|pink|rosy|peach)\b/i.test(vulvaPigText)) pigmentShift = -0.48;
  else if (/\b(?:dark|brown|plum|mauve|purple|deep)\b/i.test(vulvaPigText)) pigmentShift = 0.62;

  let marginDarkening =
    suggested?.marginDarkening ??
    fit?.marginDarkening ??
    preset.marginDarkening +
      0.24 * tone +
      0.16 * (groups.middleEastern + groups.black) -
      0.08 * groups.white * (1 - tone) +
      (rMargin - 0.5) * 0.22;
  if (/\b(?:dark(?:er)?\s*(?:edges?|margins?|rims?|tips?)|two[- ]?tone)\b/i.test(cleanedVulva)) {
    marginDarkening = 0.86 + 0.12 * rMargin;
  } else if (/\b(?:uniform\s*pink|even\s*pink|pale\s*pink)\b/i.test(cleanedVulva)) {
    marginDarkening = 0.18 + 0.08 * rMargin;
  }

  return {
    shape,
    majoraFullness: clamp(majoraFullness, 0.62, 1.5),
    majoraSpread: clamp(majoraSpread, 0.55, 1.45),
    monsFullness: clamp(monsFullness, 0.65, 1.5),
    cleftLength: clamp(cleftLength, 0.82, 1.18),
    minora,
    minoraScale: clamp(minoraScale, 0.45, 1.75),
    minoraThickness: clamp(minoraThickness, 0.65, 1.45),
    minoraRuffle: clamp(minoraRuffle, 0.1, 1.0),
    minoraPeak: clamp(minoraPeak, 0.24, 0.72),
    minoraFlare: clamp(minoraFlare, 0.05, 1.0),
    asymmetry: clamp(asymmetry, -0.55, 0.55),
    clitorisScale: clamp(clitorisScale, 0.7, 1.45),
    hoodCoverage: clamp(hoodCoverage, 0.25, 1.0),
    pigmentShift: clamp(pigmentShift, -0.6, 0.9),
    marginDarkening: clamp(marginDarkening, 0.15, 1.0),
  };
}

const NEXT_CHEST_OWNER = new RegExp(
  String.raw`,(?!\d)|\b(?:and|but|with|while)\s+(?=(?:(?:her|his|their|the|an?|natural|augmented|${PRENOMINAL_MOD_WORD})\s+){0,6}(?:left|right)\b)`,
  "i",
);

/** A new named side ends the preceding description, including its dose. */
export function chestPhrases(sentence: string) {
  return sentence.split(NEXT_CHEST_OWNER);
}

/** Comparisons belong to the pair. Keep the modifiers attached to a
 * named side, including a nipple described in the same clause. */
function chestClauses(text: string) {
  const parts: { common: string[]; left: string[]; right: string[] } = {
    common: [],
    left: [],
    right: [],
  };
  const grouped = groupNippleModifiers(text);
  if (!/\b(?:left|right)\b/i.test(grouped)) return { ...parts, common: [grouped] };
  for (const sentence of grouped.split(/[;!?\r\n]|\.(?!\d)/)) {
    let previous: "left" | "right" | undefined;
    for (const clause of chestPhrases(sentence)) {
      const owner = /\b(left|right)\b/i.exec(clause)?.[1]?.toLowerCase();
      const feature =
        BREAST_BODY_NOUN.exec(clause) ??
        /\bimplant\b/i.exec(clause) ??
        NIPPLE_OR_GLAND_NOUN.exec(clause);
      if (
        !owner &&
        previous &&
        (feature
          ? attachedNipple(clause.slice(0, feature.index), feature[0])
          : HAS_CONTOUR.test(clause))
      ) {
        parts[previous].push(clause);
        continue;
      }
      previous = undefined;
      if ((owner !== "left" && owner !== "right") || !feature) {
        parts.common.push(clause);
        continue;
      }
      if (BREAST_BODY_NOUN.test(feature[0])) previous = owner;
      const comparison = /\b(larger|smaller|bigger|fuller|higher)\b/i.exec(clause);
      if (comparison) {
        const smaller = comparison[0].toLowerCase() === "smaller";
        const larger = smaller ? (owner === "left" ? "right" : "left") : owner;
        parts.common.push(`${larger} ${feature[0]} ${smaller ? "larger" : comparison[0]}`);
        // A comparison alone must not replace the shared profile.
        if (!/\b(?:and|with|but)\b/i.test(clause)) continue;
      }
      parts[owner].push(clause);
    }
  }
  return parts;
}

/** Keep the placement bias smaller than a pronounced difference in volume.
 * The measured split itself must preserve the full difference. */
export function breastSplit(left: number, right: number) {
  const measuredLeftShare = left / (left + right);
  return { measuredLeftShare, asymmetry: clamp(2 * measuredLeftShare - 1, -0.24, 0.24) };
}

/** Reads complete intimate anatomy parameters for a character from card fields and stable seed. */
export function readIntimate(input: {
  breastsText: string;
  statedBreasts?: string;
  measuredBreasts?: { left: number; right: number } | undefined;
  addedImplants?: { baseMl: number; left: number; right: number } | undefined;
  sideImplants?: Partial<Record<"left" | "right", { description: string } | null>> | undefined;
  suggestedBreasts?: Partial<BreastPreset & { shape: BreastShape; asymmetry: number }> | undefined;
  suggestedNipples?: Partial<NippleProfile & { asymmetry: number }> | undefined;
  seat: ReturnType<typeof readSeatCues>;
  suggestedButt?: Partial<FigureIntimate["butt"]> | undefined;
  buttShapeOverride?: ButtShape | undefined;
  genitalsText: string;
  vulvaText: string;
  suggestedVulva?: Partial<FigureIntimate["vulva"]> | undefined;
  skinText: string;
  negativeAppearanceText?: string;
  male: number;
  breastMl: number;
  glutesSd?: number;
  tone: number;
  groups: Readonly<Record<FigureGroup, number>>;
  height: number;
  bmi: number;
  age: number;
  activity: number;
  seed: number;
  nippleShapeOverride?: NippleShape | undefined;
}): FigureIntimate {
  const clauses = chestClauses(input.breastsText);
  const common = clauses.common.join(", ");
  const negative = chestClauses(input.negativeAppearanceText ?? "");
  const localReading = (side: "left" | "right") => {
    const implant = input.sideImplants?.[side];
    if (implant) clauses[side].push(`${side} breast ${implant.description}`);
    const local = clauses[side].join(", ");
    const contour = local && breastDescriptorText(local);
    // A named nipple alone doesn't describe the breast it belongs to.
    const hasContour =
      (BREAST_BODY_NOUN.test(contour) || /\bimplant\b/i.test(contour)) && HAS_CONTOUR.test(contour);
    const hasNipple = NIPPLE_OR_GLAND_NOUN.test(local) || negative[side].length > 0;
    return { side, local, hasContour, hasNipple };
  };
  const sides = [localReading("left"), localReading("right")];
  // Fit the natural tissue before adding a dose. The opposite breast
  // keeps its previous size, support and seeded variation.
  const added = input.addedImplants;
  const baseMl = added?.baseMl ?? input.breastMl;
  const breasts = readBreasts(common, baseMl, input.age, input.activity, input.seed, {
    stated: chestClauses(input.statedBreasts ?? "").common.join(", "),
    // A single inferred profile cannot identify which side it describes.
    suggested: sides.some(({ hasContour }) => hasContour) ? undefined : input.suggestedBreasts,
    naturalBase: !!input.sideImplants,
  });
  const pair = added
    ? {
        left: breastVolumeFor(baseMl, breasts, 1) + added.left,
        right: breastVolumeFor(baseMl, breasts, -1) + added.right,
      }
    : input.measuredBreasts;
  if (pair && pair.left + pair.right > 0)
    Object.assign(breasts, breastSplit(pair.left, pair.right));
  // The extractor supplies one profile. On a sided card it may describe
  // just one nipple, so let the local nouns select the shapes first.
  const sided = sides.some(({ hasNipple }) => hasNipple);
  const { shape, asymmetry, inversion, ...dimensions } = input.suggestedNipples ?? {};
  const depth = inversion !== undefined && inversion > 0.05 ? inversion : undefined;
  const suggested = shape ?? (depth !== undefined ? "inverted" : undefined);
  const override = input.nippleShapeOverride ?? (sided ? undefined : suggested);
  const excludeInverted = !override && !sided && inversion !== undefined && inversion <= 0.05;
  const nipple = (text: string, source?: NippleReading, volume = baseMl, side?: "left" | "right") =>
    readNipples(
      text,
      source ? "" : input.skinText,
      input.male,
      volume,
      input.tone,
      input.groups,
      input.age,
      prng(input.seed ^ 0x3b8c91d5),
      source ? undefined : override,
      excludeInverted,
      (side ? negative.common.concat(negative[side]) : negative.common).join(". "),
      source,
    );
  const shared = nipple(common);
  const nipples = shared.profile;
  const dimensionsFor = (target: NippleShape) =>
    nippleTraits(dimensions, !sided || target === (suggested ?? nipples.shape));
  Object.assign(nipples, dimensionsFor(nipples.shape));
  if (asymmetry !== undefined) nipples.asymmetry = asymmetry;
  if (nipples.shape === "inverted" && depth !== undefined) nipples.inversion = depth;
  for (const { side, local, hasContour, hasNipple } of sides) {
    const volume = pair?.[side] ?? input.breastMl;
    if (hasContour) {
      const { asymmetry: _split, ...profile } = readBreasts(
        local,
        volume,
        input.age,
        input.activity,
        input.seed,
        { shared: breasts, naturalBase: input.sideImplants?.[side] === null },
      );
      breasts[side] = profile;
    }
    if (hasNipple) {
      const {
        profile: { asymmetry: _split, ...profile },
        stated,
      } = nipple(local, shared, volume, side);
      nipples[side] = {
        ...profile,
        ...nippleTraits(shared.stated, profile.shape === nipples.shape),
        ...dimensionsFor(profile.shape),
        ...stated,
        inversion:
          profile.shape === "inverted"
            ? (stated.inversion ?? depth ?? (nipples.inversion || profile.inversion))
            : 0,
      };
    }
  }
  return {
    anatomy: resolveAnatomy(input.genitalsText, input.male),
    breasts,
    nipples,
    butt: readButt(
      input.seat,
      input.suggestedButt,
      input.buttShapeOverride,
      input.male,
      input.glutesSd ?? 0,
      input.age,
      input.activity,
      input.bmi,
      prng(input.seed ^ 0x2c6e91b7),
    ),
    penis: readPenis(
      input.genitalsText,
      input.tone,
      input.groups,
      input.height,
      input.age,
      prng(input.seed ^ 0x5c2f81a3),
    ),
    vulva: readVulva(
      input.vulvaText,
      input.tone,
      input.groups,
      input.bmi,
      input.seed,
      input.suggestedVulva,
    ),
  };
}
