import type {
  BreastShape,
  ButtShape,
  FigureGroup,
  FigureIntimate,
  ForeskinKind,
  LabiaMinoraKind,
  NippleShape,
  VulvaShape,
} from "./spec.ts";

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
  /\b(?:skin(?:ned)?|complexion|breasts?|bust|chest|boobs?|tits?|nipples?|nips?|areolas?|areolae|balls?|scrotum|testes|testicles|sac|foreskin|prepuce|head|glans|tip|hair|pubic|pubes|bush|patch|strip|penis|cock|dick|phallus|shaft|vulva|vagina|pussy|labia|majora|minora|clit(?:oris)?|hood|mound|mons|vestibule|fourchette)\b/i;
const PAREN_CLAUSE_CONTENT = new RegExp(`\\d|${PAREN_PART_CONTENT.source}`, "i");

const AND_BOUNDARY_NOUN =
  /\d|\b(?:skin(?:ned)?|complexion|breasts?|bust|chest|boobs?|tits?|nipples?|nips?|areolas?|areolae|buds?|tips?|penis|cock|dick|phallus|shaft|member|scrotum|testes|testicles|balls?|sac|foreskin|prepuce|head|glans|vulva|vagina|pussy|labia|majora|minora|lips?|clit(?:oris)?|hood|mound|mons|vestibule|fourchette|hair|pubic|pubes|bush|patch|strip)\b/i;

const PRENOMINAL_MOD_WORD =
  "(?:not|never|very|quite|slightly|fairly|moderately|deeply|lightly|softly|darkly|pale|light|dark|deep|soft|baby|dusty|bright|shell|small|tiny|petite|delicate|dainty|little|modest|medium|ample|large|big|huge|wide|broad|narrow|slim|slender|thin|thick|fat|heavy|full|plump|puffy|puffed|pillowy|fleshy|round(?:ed)?|circular|oval|flat|flush|prominent|protruding|pronounced|noticeable|subtle|defined|distinct|long|short|tall|perky|pert|firm|tender|supple|sensitive|responsive|erectable|shy|bold|pointed|conical|button|pebble|inverted|recessed|inward|swollen|domed|stubby|erect|hard|classic|normal|regular|typical|standard|pink|rosy|rose|mauve|berry|plum|peach(?:y)?|coral|blush|brown|tan|caramel|cinnamon|tawny|honey|chocolate|mocha|cocoa|espresso|ebony|black|red|blonde?|auburn|ginger|grey|gray|white|smooth|sleek|textured|bumpy|pebbled|ridged|wrinkled|crinkled|freckled|mottled|ruffled|scalloped|frilly|winged|flared|draping|hanging|curly|wavy|straight|coarse|sparse|bushy|dense|neat|cropped|fluffy|wispy|silky|saucer|silver|dollar|dime|generous)";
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
export function splitClauses(text: string, splitNumericParens = true): string[] {
  const parenBreak = splitNumericParens ? PAREN_CLAUSE_CONTENT : PAREN_PART_CONTENT;
  const normalized = text.replace(/[([]([^()[\]]*)[)\]]/g, (_m, inner: string) =>
    parenBreak.test(inner)
      ? `, ${inner}, `
      : ` ${inner.replace(/[,;/]+|\b(?:and|with|but)\b/gi, " ")} `,
  );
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

const HAIR_ONLY_NOUN = /\b(?:pubic\s+hair|hair|pubes|bush|patch|strip|grooming)\b/i;
const PELVIC_SKIN_HEAD_SRC =
  "(?:penis|cock|dick|phallus|shaft|scrotum|testes|testicles|balls|glans|head|foreskin|prepuce|vulva|vagina|pussy|labia|majora|minora|lips|clit(?:oris)?|hood|mound|mons|skin|flesh|edges?|margins?|rims?)";
const PELVIC_SKIN_NOUN = new RegExp(`\\b${PELVIC_SKIN_HEAD_SRC}\\b`, "i");
const SKIN_ADJ_BEFORE_NOUN =
  "(?:inner|outer|upper|lower|major|minor|soft|smooth|sleek|delicate|plump|puffy|pillowy|fleshy|full|thin|thick|bare|hairless|shaved|exposed|visible|flushed|rosy|pink|pale|light|dark|deep|brown|ruffled|scalloped|frilly|crinkled|crenulated|winged|flared|draping|hanging|prominent|protruding|long|short|small|petite|large|tucked|hidden|parted|open|closed|asymmetric(?:al)?|uneven|curved|straight|intact|uncut|circumcised|hooded|swollen|taut|tight|compact)";
const HAIR_PRED_WORD =
  "(?:(?:very|quite|fairly|naturally|neatly|closely|lightly|deeply)\\s+)?(?:pale|light|dark|deep|black|jet[- ]?black|brown|brunette|blonde?|golden|red|auburn|ginger|copper|grey|gray|silver|white|pink|dyed|trimmed|untrimmed|shaved|shaven|clean[- ]?shaven|unshaven|waxed|natural|bushy|thick|dense|full|sparse|thin|fine|curly|wavy|straight|coarse|soft|short|long|cropped|stubbly|fluffy|wispy|silky|untamed|groomed|manicured|bare|bald|hairless)(?:\\s+(?:brown|black|blonde?|red|pink|grey|gray))?";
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
const AREOLA_NOUN = /\b(?:areolas?|areolae)\b/i;

const PRIMARY_MALE_NOUN =
  /\b(?:penis|cock|dick|phallus|shaft|scrotum|testes|testicles|balls|glans)\b/i;
const PRIMARY_FEMALE_NOUN =
  /\b(?:vulva|vagina|pussy|labia|majora|minora|clitoris|clit|vestibule|fourchette)\b/i;
const SECONDARY_MALE_HINT =
  /\b(?:foreskin|prepuce|uncircumcised|circumcised|uncut|grower|shower|erect|flaccid)\b/i;
const SECONDARY_FEMALE_HINT = /\b(?:innie|outie|mound|mons)\b/i;

const ANATOMY_NEG_TERM =
  "(?:labia\\s+(?:minora|majora)|(?:(?:inner|outer)(?:\\s+(?:and|or)\\s+(?:inner|outer))?)\\s+(?:labia|lips?)|clitoral\\s+(?:hood|glans)|pubic\\s+mound|mons\\s+pubis|penis|cock|dick|phallus|shaft|scrotum|testes|testicles|balls|glans|foreskin|prepuce|uncircumcised|circumcised|uncut|grower|shower|vulva|vagina|pussy|labia|majora|minora|clitoris|clit|innie|outie|mound|mons|vestibule|fourchette)";
const ANATOMY_QUALIFIER =
  "(?:a|an|any|real|visible|external|internal|intact|functional|prominent|protruding|exposed|hanging|small|large|big|tiny|petite|full|puffy|plump|pubic|male|female)";
const QUALIFIED_ANATOMY_NEG_TERM = `(?:${ANATOMY_QUALIFIER}\\s+){0,3}${ANATOMY_NEG_TERM}`;
const NEGATED_ORGAN_LIST = new RegExp(
  `\\b(?:no|not|neither|without|lacks?|missing|never)\\s+${QUALIFIED_ANATOMY_NEG_TERM}(?:\\s+(?:or|nor)\\s+${QUALIFIED_ANATOMY_NEG_TERM})*\\b|\\b(?:foreskin|prepuce)\\s+(?:removed|gone|absent)\\b`,
  "gi",
);

function resolveAnatomy(genitalsText: string, male: number): "male" | "female" {
  // Strip negated organ and secondary hint mentions ("no penis", "no foreskin", "foreskin removed") first.
  const positive = genitalsText.replace(NEGATED_ORGAN_LIST, " ");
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
    upperFullness: 1.41,
    lowerFullness: 1.16,
    spacing: -0.14,
    splay: -0.04,
    projection: 1.06,
    conicality: 0.66,
    ptosis: 0.08,
    firmness: 0.98,
    heightOffset: 0.14,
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

const BREAST_BODY_NOUN = /\b(?:breasts?|bust|chest|boobs?|tits?)\b/i;
const BREAST_LOCAL_NIPPLE =
  /\b(?:(?:bearing|having|showing|featuring)\s+)?(?:(?!\b(?:breasts?|bust|chest|boobs?|tits?)\b)[a-z-]+\s+){0,4}(?:nipples?|nips?|areolas?|areolae|buds?|tips?)\b/gi;

const BREAST_SHAPE_PATTERNS: readonly (readonly [BreastShape, RegExp])[] = [
  [
    "augmented",
    /\b(?:silicone|augmented|implants?|enhanced|bolt[- ]?ons?|fake\s*(?:breasts?|boobs?|tits?)|boob[- ]?job|surgically[- ]?enhanced)\b/i,
  ],
  ["eastWest", /\b(?:east[- ]?west|outward[- ]?(?:pointing|facing|angled)|splayed)\b/i],
  ["sideSet", /\b(?:side[- ]?set|wide[- ]?set|widely[- ]?spaced|far[- ]?apart)\b/i],
  [
    "closeSet",
    /\b(?:close[- ]?set|closely[- ]?spaced|narrow[- ]?gap|touching|deep[- ]?cleavage)\b/i,
  ],
  ["conical", /\b(?:conical|cone[- ]?shaped|pointed|torpedo|tapered|bullet|tubular)\b/i],
  ["bell", /\b(?:bell[- ]?shaped|bell|pear[- ]?shaped|bottom[- ]?heavy)\b/i],
  [
    "relaxed",
    /\b(?:relaxed|pendulous|low[- ]?hanging|sagg(?:y|ing)|droop(?:y|ing)|heavy[- ]?hanging)\b/i,
  ],
  ["athletic", /\b(?:athletic|muscular|broad[- ]?based|shallow|compact[- ]?firm)\b/i],
  ["slender", /\b(?:slender|narrow[- ]?based|elongated|long[- ]?narrow)\b/i],
  ["teardrop", /\b(?:tear[- ]?drop|natural[- ]?slope|sloped[- ]?upper)\b/i],
  [
    "round",
    /\b(?:round(?:ed)?|spherical|globular|full[- ]?round|apple[- ]?shaped|hemispherical)\b/i,
  ],
  ["perky", /\b(?:perky|pert|upturned|buoyant|high[- ]?set|lifted)\b/i],
  [
    "full",
    /\b(?:full[- ]?bodied|lush|plush[- ]?full|full\s*(?:breasts?|bust|chest|boobs?|tits?))\b/i,
  ],
  ["asymmetric", /\b(?:asymmetric(?:al)?|uneven|lopsided|mismatched)\b/i],
];

const NEG_DET = "(?:(?:an?|any|the)\\s+)?(?:(?:very|too|really|overly)\\s+)?";

const NEG_BREAST_TERM =
  "(?:(?:silicone|saline|gel|gummy[- ]?bear|cosmetic)\\s+)?(?:breast\\s+)?implants?|(?:silicone|augmented|fake|lush)\\s*(?:breasts?|bust|chest|boobs?|tits?)|boob[- ]?job|surgically[- ]?enhanced|full[- ]?bodied|plush[- ]?full|full[- ]?round|full[- ]?upper|full[- ]?lower|full\\s*(?:breasts?|bust|chest|boobs?|tits?)|natural[- ]?slope|sloped[- ]?upper|compact[- ]?firm|long[- ]?narrow|heavy[- ]?lower|prominent[- ]?projection|wide[- ]?based|silicone|augmented|enhanced|bolt[- ]?ons?|fake|lush|east[- ]?west|outward[- ]?(?:pointing|facing|angled)|splayed|side[- ]?set|wide[- ]?set|widely[- ]?spaced|far[- ]?apart|close[- ]?set|closely[- ]?spaced|narrow[- ]?gap|touching|deep[- ]?cleavage|conical|cone[- ]?shaped|pointed|torpedo|tapered|bullet|tubular|bell[- ]?shaped|bell|pear[- ]?shaped|bottom[- ]?heavy|top[- ]?heavy|relaxed|pendulous|low[- ]?hanging|sagg(?:y|ing)|droop(?:y|ing)|heavy[- ]?hanging|athletic|muscular|broad[- ]?based|shallow|slender|narrow[- ]?based|elongated|tear[- ]?drop|round(?:ed)?|spherical|globular|apple[- ]?shaped|hemispherical|asymmetric(?:al)?|uneven|lopsided|mismatched|perky|pert|upturned|buoyant|lifted|upright|firm|high[- ]?set|low[- ]?set|soft|plush|projected|big|large|huge|small|tiny|full";
const NEG_BREAST_NOUN = "(?:breasts?|bust|chest|boobs?|tits?)";
const NEG_BREAST_ITEM = `(?:${NEG_BREAST_TERM})(?:\\s+${NEG_DET}(?:${NEG_BREAST_TERM}))*(?:\\s+${NEG_BREAST_NOUN})?`;
const NEG_BREAST_RE = new RegExp(
  `\\b(?:not|never|no|without|neither)\\s+${NEG_DET}(${NEG_BREAST_ITEM}(?:\\s+(?:or|nor)\\s+${NEG_DET}${NEG_BREAST_ITEM})*)\\b`,
  "gi",
);

function breastDescriptorText(breastsText: string): string {
  const kept: string[] = [];
  for (const clause of splitClauses(breastsText)) {
    if (!NIPPLE_NOUN.test(clause)) {
      kept.push(clause);
    } else if (BREAST_BODY_NOUN.test(clause)) {
      const cleaned = clause.replace(BREAST_LOCAL_NIPPLE, " ").trim();
      if (cleaned !== "") kept.push(cleaned);
    }
  }
  return kept.join(", ");
}

function readBreasts(
  breastsText: string,
  breastMl: number,
  age: number,
  activity: number,
  rand: () => number,
): FigureIntimate["breasts"] {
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

  const raw = breastDescriptorText(breastsText);
  const excluded = new Set<BreastShape>();
  let negatedPerky = false;
  let negatedSaggy = false;
  let negatedAsym = false;
  let negatedAugmented = false;

  const cleaned = raw.replace(NEG_BREAST_RE, (full) => {
    for (const [shape, re] of BREAST_SHAPE_PATTERNS) {
      if (re.test(full)) excluded.add(shape);
    }
    if (/\b(?:perky|pert|firm|high[- ]?set|buoyant|lifted|upright)\b/i.test(full))
      negatedPerky = true;
    if (/\b(?:sagg(?:y|ing)|droop(?:y|ing)|pendulous|relaxed|low[- ]?hanging)\b/i.test(full))
      negatedSaggy = true;
    if (/\b(?:asymmetric(?:al)?|uneven|lopsided|mismatched)\b/i.test(full)) negatedAsym = true;
    if (
      /\b(?:silicone|augmented|implants?|bolt[- ]?ons?|boob[- ]?job|surgically[- ]?enhanced|fake)\b/i.test(
        full,
      )
    )
      negatedAugmented = true;
    return " ";
  });

  // Match explicit breast silhouette (preferring non-asymmetric shape when paired with "asymmetric").
  let shape: BreastShape | undefined;
  let explicitShape = false;
  for (const [candidate, re] of BREAST_SHAPE_PATTERNS) {
    if (candidate === "asymmetric" || excluded.has(candidate)) continue;
    if (re.test(cleaned)) {
      shape = candidate;
      explicitShape = true;
      break;
    }
  }
  const hasAsymWord =
    !negatedAsym && /\b(?:asymmetric(?:al)?|uneven|lopsided|mismatched)\b/i.test(cleaned);
  if (shape === undefined && hasAsymWord) {
    shape = "asymmetric";
    explicitShape = true;
  }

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
  const agePtosis = clamp((age - 26) / 50, 0, 1) * 0.24;
  const volPtosis = breastMl > 0 ? clamp((breastMl - 340) / 1400, -0.05, 0.2) : 0;
  const volLower = breastMl > 0 ? clamp((breastMl - 340) / 1600, -0.06, 0.14) : 0;
  const isRigidShape = shape === "augmented" || shape === "perky" || shape === "athletic";

  let upperFullness = preset.upperFullness + (rUpper - 0.5) * 0.14;
  let lowerFullness =
    preset.lowerFullness + (rLower - 0.5) * 0.14 + volLower * (shape === "augmented" ? 0.25 : 1);
  let spacing = preset.spacing + (rSpace - 0.5) * 0.12;
  let splay = preset.splay + (rSplay - 0.5) * 0.14;
  let projection = preset.projection + (rProj - 0.5) * 0.14;
  const conicality = preset.conicality + (rCon - 0.5) * 0.12;
  let ptosis =
    preset.ptosis +
    (rPtosis - 0.5) * 0.1 +
    (shape === "augmented" ? 0.08 : isRigidShape || shape === "round" ? 0.35 : 1) *
      (agePtosis + volPtosis);
  let firmness =
    preset.firmness + (rFirm - 0.5) * 0.12 - (shape === "augmented" ? 0.03 : 0.18) * agePtosis;
  let heightOffset =
    preset.heightOffset + (rHeight - 0.5) * 0.1 - agePtosis * (shape === "augmented" ? 0.06 : 0.26);

  // Secondary descriptive modifiers compose cleanly on top of any silhouette without erasing its archetype.
  if (
    !negatedPerky &&
    /\b(?:perky|pert|firm|upright|high[- ]?set|buoyant|lifted)\b/i.test(cleaned)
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
  if (!negatedAugmented && /\b(?:silicone|augmented|implants?|bolt[- ]?ons?)\b/i.test(cleaned)) {
    firmness = Math.max(firmness, 0.94);
    ptosis = Math.min(ptosis, 0.1);
    upperFullness = Math.max(upperFullness, 1.36);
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
  if (/\bleft\s+(?:breast\s+)?(?:bigger|larger|fuller)\b/i.test(cleaned)) explicitSide = 1;
  else if (/\bright\s+(?:breast\s+)?(?:bigger|larger|fuller)\b/i.test(cleaned)) explicitSide = -1;
  const asymSign = explicitSide !== 0 ? explicitSide : rAsymSign < 0.56 ? 1 : -1;
  const asymMag =
    shape === "asymmetric" || hasAsymWord || explicitSide !== 0
      ? 0.16 + 0.06 * rAsymMag
      : negatedAsym
        ? 0.015 * rAsymMag
        : 0.015 + 0.035 * rAsymMag;
  const asymmetry = asymSign * asymMag;

  return {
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

const BUTT_SHAPE_PATTERNS: readonly (readonly [ButtShape, RegExp])[] = [
  ["bubble", /\b(?:bubble|shelf|high[- ]?set|perky[- ]?round|popping|brazillian|bbl)\b/i],
  [
    "heart",
    /\b(?:heart[- ]?shaped|upside[- ]?down\s*heart|inverted\s*heart|a[- ]?shaped?|peach(?:y)?)\b/i,
  ],
  ["pear", /\b(?:pear[- ]?shaped|bottom[- ]?heavy|wide[- ]?bottom|plump[- ]?lower)\b/i],
  ["square", /\b(?:square|h[- ]?shaped?|boxy|straight[- ]?hipped)\b/i],
  ["vShape", /\b(?:v[- ]?shaped?|inverted\s*triangle|tapered)\b/i],
  ["athletic", /\b(?:athletic|muscular|toned|sculpted|firm|tight|squat(?:ter)?|fit|strong)\b/i],
  [
    "saggy",
    /\b(?:sagg(?:y|ing)|droop(?:y|ing)|low[- ]?hanging|relaxed|soft[- ]?heavy|pendulous|teardrop)\b/i,
  ],
  ["flat", /\b(?:flat|pancake|slight|no\s*ass|no\s*butt|minimal|narrow|tiny|bony)\b/i],
  [
    "round",
    /\b(?:round(?:ed)?|apple|full|plump|curvy|juicy|thick|thicc|generous|big|large|huge|massive)\b/i,
  ],
];

/** Explicit silhouette-only patterns for hard negation exclusion (size-only cues never veto an independent positive shape). */
const BUTT_SHAPE_EXCLUSION_PATTERNS: readonly (readonly [ButtShape, RegExp])[] = [
  ["bubble", /\b(?:bubble|shelf|high[- ]?set|perky[- ]?round|popping|brazillian|bbl)\b/i],
  [
    "heart",
    /\b(?:heart[- ]?shaped|upside[- ]?down\s*heart|inverted\s*heart|a[- ]?shaped?|peach(?:y)?)\b/i,
  ],
  ["pear", /\b(?:pear[- ]?shaped|bottom[- ]?heavy|wide[- ]?bottom|plump[- ]?lower)\b/i],
  ["square", /\b(?:square|h[- ]?shaped?|boxy|straight[- ]?hipped)\b/i],
  ["vShape", /\b(?:v[- ]?shaped?|inverted\s*triangle|tapered)\b/i],
  ["athletic", /\b(?:athletic|muscular|toned|sculpted|firm|tight|squat(?:ter)?|fit|strong)\b/i],
  [
    "saggy",
    /\b(?:sagg(?:y|ing)|droop(?:y|ing)|low[- ]?hanging|relaxed|soft[- ]?heavy|pendulous|teardrop)\b/i,
  ],
  ["flat", /\b(?:flat|pancake|no\s*ass|no\s*butt)\b/i],
  ["round", /\b(?:round(?:ed)?|apple)\b/i],
];

const NEG_BUTT_TERM =
  "(?:upside[- ]?down\\s*heart|inverted\\s*heart|inverted\\s*triangle|perky[- ]?round|straight[- ]?hipped|wide[- ]?bottom|plump[- ]?lower|soft[- ]?heavy|venus\\s*dimples?|back\\s*dimples?|violin[- ]?hips?|hip[- ]?dips?|dimples?|bubble|shelf|high[- ]?set|popping|brazillian|bbl|heart[- ]?shaped|a[- ]?shaped?|peach(?:y)?|pear[- ]?shaped|bottom[- ]?heavy|square|h[- ]?shaped?|boxy|v[- ]?shaped?|tapered|athletic|muscular|toned|sculpted|firm|tight|squat(?:ter)?|fit|strong|sagg(?:y|ing)|droop(?:y|ing)|low[- ]?hanging|relaxed|pendulous|teardrop|flat|pancake|slight|minimal|narrow|small|slim|petite|tiny|bony|round(?:ed)?|apple|full|plump|curvy|juicy|thick|thicc|generous|wide|prominent|shapely|big|large|huge|massive|enormous|gigantic|phat|perky|pert|high|lifted|soft|plush|heavy|low[- ]?set)";
const NEG_BUTT_NOUN = "(?:butt(?:ocks?)?|ass|rear|glutes?|behind|bottom|hips?)";
const NEG_BUTT_ITEM = `(?:${NEG_BUTT_TERM})(?:\\s+${NEG_DET}(?:${NEG_BUTT_TERM}))*(?:\\s+${NEG_BUTT_NOUN})?`;
const NEG_BUTT_RE = new RegExp(
  `\\b(?:not|never|no|without|neither)\\s+${NEG_DET}(${NEG_BUTT_ITEM}(?:\\s+(?:or|nor)\\s+${NEG_DET}${NEG_BUTT_ITEM})*)\\b`,
  "gi",
);

/** Strips negated seat/glute descriptors so size and shape tables never fire on excluded terms. */
export function stripNegatedSeatText(text: string): string {
  return text.replace(NEG_BUTT_RE, " ");
}

function readButt(
  assText: string,
  buildText: string,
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

  const excluded = new Set<ButtShape>();
  const softExcluded = new Set<ButtShape>();
  let negatedHipDip = false;
  let negatedDimples = false;
  let negatedPerky = false;
  let negatedSaggy = false;
  const cleanSource = (src: string) =>
    src.replace(NEG_BUTT_RE, (full) => {
      for (const [candidate, re] of BUTT_SHAPE_EXCLUSION_PATTERNS) {
        if (re.test(full)) excluded.add(candidate);
      }
      for (const [candidate, re] of BUTT_SHAPE_PATTERNS) {
        if (re.test(full)) softExcluded.add(candidate);
      }
      if (/\b(?:hip[- ]?dips?|violin[- ]?hips?)\b/i.test(full)) negatedHipDip = true;
      if (/\b(?:dimples?|venus\s*dimples?|back\s*dimples?)\b/i.test(full)) negatedDimples = true;
      if (/\b(?:perky|pert|firm|tight|high[- ]?set|lifted)\b/i.test(full)) negatedPerky = true;
      if (/\b(?:sagg(?:y|ing)|droop(?:y|ing)|low[- ]?hanging|pendulous)\b/i.test(full))
        negatedSaggy = true;
      return " ";
    });

  const cleanedAss = cleanSource(assText);
  const cleanedBuild = cleanSource(buildText);

  let shape: ButtShape | undefined;
  for (const [candidate, re] of BUTT_SHAPE_PATTERNS) {
    if (!excluded.has(candidate) && re.test(cleanedAss)) {
      shape = candidate;
      break;
    }
  }
  // Fall back to explicit butt/silhouette cues from build ("pear-shaped", "hourglass", "athletic") when ass is quiet.
  if (shape === undefined) {
    if (!excluded.has("pear") && /\bpear[- ]?shaped\b/i.test(cleanedBuild)) shape = "pear";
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
  let hipDip = preset.hipDip + (rDip - 0.5) * 0.16 + male * 0.12;
  let cleftDepth = preset.cleftDepth + (rCleft - 0.5) * 0.14 + Math.max(0, gluteBoost) * 0.08;
  let lift =
    preset.lift +
    (rLift - 0.5) * 0.1 -
    ageDrop * (shape === "athletic" || shape === "bubble" ? 0.08 : 0.18);
  let dimples = preset.dimples + (rDimple - 0.5) * 0.22;

  if (!negatedPerky && /\b(?:perky|pert|high|lifted|firm|tight)\b/i.test(cleanedAss)) {
    lift = Math.max(lift, 0.22 + 0.08 * rLift);
    upperFullness += 0.1;
  }
  if (!negatedSaggy && /\b(?:soft|plush|heavy|low[- ]?set)\b/i.test(cleanedAss)) {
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
  if (/\b(?:huge|massive|enormous|gigantic|phat)\b/i.test(cleanedAss)) {
    projection += 0.2;
    lowerFullness += 0.12;
    width += 0.1;
    cleftDepth += 0.16;
  }

  return {
    shape,
    upperFullness: clamp(upperFullness, 0.45, 1.48),
    lowerFullness: clamp(lowerFullness, 0.55, 1.5),
    projection: clamp(projection, 0.55, 1.55),
    width: clamp(width, 0.72, 1.38),
    hipDip: clamp(hipDip, 0.0, 1.0),
    cleftDepth: clamp(cleftDepth, 0.55, 1.5),
    lift: clamp(lift, -0.45, 0.45),
    dimples: clamp(dimples, 0.1, 1.0),
  };
}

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
          [0.48, "classic"],
          [0.68, "puffy"],
          [0.84, "prominent"],
          [0.94, "flat"],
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

const MIXED_BREAST_PREFIX =
  /\b(?:(?!\b(?:nipples?|nips?|areolas?|areolae|buds?|tips?)\b)[a-z-]+\s+){0,3}(?:breasts?|bust|chest|boobs?|tits?)\b/gi;
const NIP_COLOR_WORD =
  "(?:(?:pale|baby|light|soft|shell|dusty|dark|deep|very\\s*dark)\\s+)?(?:pink|rosy|rose|mauve|berry|plum|peach(?:y)?|coral|blush|brown|tan|caramel|cinnamon|tawny|honey|chocolate|mocha|cocoa|espresso|ebony|black|dark)";
const NIP_TRAIT_WORD =
  "(?:inverted|recessed|inward|puffy|puffed|swollen|domed|flat|flush|prominent|long|protruding|tall|perky|thick|stubby|erect|hard|classic|normal|regular|typical|standard|tiny|small|petite|delicate|little|large|big|fat|wide|broad|generous|huge|saucer|silver\\s*dollar|dime|narrow)";
const NIP_NEG_TERM = `(?:${NIP_COLOR_WORD}|${NIP_TRAIT_WORD})`;
const NEG_NIP_RE = new RegExp(
  `\\b(?:not|never|no|without|neither)\\s+(?:an?\\s+)?(?:(?:very|too|really)\\s+)?${NIP_NEG_TERM}(?:\\s+(?:or|nor)\\s+(?:an?\\s+)?(?:(?:very|too|really)\\s+)?${NIP_NEG_TERM})*\\b`,
  "gi",
);
const LOCAL_NIP_IN_AR = new RegExp(
  `\\b(?:(?:and\\s+)?${PRENOMINAL_MOD_WORD}\\s+){0,5}(?:nipples?|nips?)(?:\\s+(?:and\\s+)?(?!${PRENOMINAL_MOD_WORD}(?:\\s+(?:and\\s+)?${PRENOMINAL_MOD_WORD}){0,3}\\s+(?:areolas?|areolae)\\b)${PRENOMINAL_MOD_WORD}){0,4}\\b`,
  "gi",
);
const LOCAL_AR_IN_NIP = new RegExp(
  `\\b(?:(?:and\\s+)?${PRENOMINAL_MOD_WORD}\\s+){0,5}(?:areolas?|areolae)(?:\\s+(?:and\\s+)?(?!${PRENOMINAL_MOD_WORD}(?:\\s+(?:and\\s+)?${PRENOMINAL_MOD_WORD}){0,3}\\s+(?:nipples?|nips?)\\b)${PRENOMINAL_MOD_WORD}){0,4}\\b`,
  "gi",
);

function readNipples(
  breastsText: string,
  skinText: string,
  male: number,
  breastMl: number,
  tone: number,
  groups: Readonly<Record<FigureGroup, number>>,
  age: number,
  rand: () => number,
): FigureIntimate["nipples"] {
  // Draw all baseline random variates unconditionally so card edits never shift unrelated traits.
  const rPig = rand();
  const rRose = rand();
  const rShape = rand();
  const rAr = rand();
  const rPapH = rand();
  const rPapW = rand();
  const rMont = rand();

  const chestClauses = [
    ...splitClauses(breastsText, false),
    ...splitClauses(skinText, false).filter((c) => NIPPLE_NOUN.test(c)),
  ];
  const nippleClauses = chestClauses
    .filter((c) => NIPPLE_NOUN.test(c))
    .map((c) => (BREAST_BODY_NOUN.test(c) ? c.replace(MIXED_BREAST_PREFIX, " ").trim() : c));
  const areolaClauses = nippleClauses.filter((c) => AREOLA_NOUN.test(c));

  // Strip negated nipple/areola colors, shapes, and sizes (including mixed coordinated "or"/"nor" lists)
  // in one unified pass BEFORE color, shape, or numeric size matching.
  const excludedShapes = new Set<NippleShape>();
  const stripNipNeg = (s: string): string =>
    s.replace(NEG_NIP_RE, (full) => {
      if (/\b(?:inverted|recessed|inward)\b/i.test(full)) excludedShapes.add("inverted");
      if (/\b(?:puffy|puffed|swollen|domed)\b/i.test(full)) excludedShapes.add("puffy");
      if (/\b(?:flat|flush)\b/i.test(full)) excludedShapes.add("flat");
      if (/\b(?:prominent|long|protruding|tall|perky|thick|stubby|erect|hard)\b/i.test(full))
        excludedShapes.add("prominent");
      if (/\b(?:classic|normal|regular|typical|standard)\b/i.test(full))
        excludedShapes.add("classic");
      return " ";
    });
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
  }

  let shape: NippleShape;
  if (/\b(?:inverted|recessed|inward)\b/i.test(cleanedNip)) shape = "inverted";
  else if (/\b(?:puffy|puffed|swollen|domed)\b/i.test(cleanedNip)) shape = "puffy";
  else if (/\b(?:flat|flush)\b/i.test(cleanedNip)) shape = "flat";
  else if (/\b(?:prominent|long|protruding|tall|perky|thick|stubby|erect|hard)\b/i.test(cleanedNip))
    shape = "prominent";
  else if (/\b(?:classic|normal|regular|typical|standard)\b/i.test(cleanedNip)) shape = "classic";
  else shape = pickNippleFallback(rShape, male, excludedShapes);

  // Areola diameter scale: scope out local nipple phrases in mixed clauses ("small nipples surrounded by large areolas").
  const bustLift = breastMl > 0 ? clamp((breastMl - 280) / 1400, -0.08, 0.2) : 0;
  let areolaScale = 0.84 + 0.34 * rAr + bustLift + ageDark * 0.4;
  const arScoped = cleanedArClauses
    .map((c) => (/\bnipples?|nips?\b/i.test(c) ? c.replace(LOCAL_NIP_IN_AR, " ").trim() : c))
    .join(", ");
  if (
    /\b(?:tiny|small|petite|dime|narrow|little)\b/i.test(arScoped) &&
    AREOLA_NOUN.test(arScoped)
  ) {
    areolaScale = 0.7 + 0.08 * rAr;
  } else if (
    /\b(?:huge|very\s*large|saucer|silver\s*dollar)\b/i.test(arScoped) &&
    AREOLA_NOUN.test(arScoped)
  ) {
    areolaScale = 1.46 + 0.12 * rAr;
  } else if (
    /\b(?:large|wide|broad|big|generous)\b/i.test(arScoped) &&
    AREOLA_NOUN.test(arScoped)
  ) {
    areolaScale = 1.28 + 0.14 * rAr;
  }

  // Papilla projection & width: strip local areola phrases in mixed clauses and match both prefix
  // ("tiny nipples", "large and dark nipples") and post-nominal/parenthesized ("nipples (tiny)") orders.
  let papillaScale = 0.82 + 0.36 * rPapH;
  let papillaWidth = 0.85 + 0.3 * rPapW;
  const nipOnly = cleanedNipClauses
    .filter((c) => !AREOLA_NOUN.test(c) || /\bnipples?|nips?\b/i.test(c))
    .map((c) => (AREOLA_NOUN.test(c) ? c.replace(LOCAL_AR_IN_NIP, " ").trim() : c))
    .join(", ");
  const hasNipSize = (words: string): boolean =>
    new RegExp(
      `\\b(?:${words})\\s+(?:(?:and\\s+)?${PRENOMINAL_MOD_WORD}\\s+){0,4}(?:nipples?|nips?)\\b|\\b(?:nipples?|nips?)\\s+(?:(?:are|is|look(?:s)?|seem(?:s)?|stay(?:s)?|remain(?:s)?)\\s+)?(?:(?:and\\s+)?${PRENOMINAL_MOD_WORD}\\s+){0,3}(?:${words})\\b`,
      "i",
    ).test(nipOnly);
  if (hasNipSize("tiny|small|petite|delicate|little")) {
    papillaScale = 0.72 + 0.08 * rPapH;
    papillaWidth = 0.78 + 0.08 * rPapW;
  } else if (hasNipSize("long|tall|protruding|prominent")) {
    papillaScale = 1.38 + 0.18 * rPapH;
  } else if (hasNipSize("large|big|thick|fat|wide")) {
    papillaScale = 1.28 + 0.16 * rPapH;
    papillaWidth = 1.28 + 0.14 * rPapW;
  }
  if (shape === "prominent") papillaScale = Math.max(papillaScale, 1.28);
  if (shape === "flat") papillaScale = Math.min(papillaScale, 0.76);

  const montgomery = clamp(0.32 + 0.58 * rMont + (breastMl > 450 ? 0.1 : 0), 0.15, 1);

  return {
    areolaScale: clamp(areolaScale, 0.62, 1.62),
    papillaScale: clamp(papillaScale, 0.65, 1.65),
    papillaWidth: clamp(papillaWidth, 0.72, 1.45),
    shape,
    pigmentShift: clamp(pigmentShift, -1, 1),
    roseShift: clamp(roseShift, -0.5, 1),
    montgomery,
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
  /\b(?:balls?|scrotum|testes|testicles|sac|foreskin|prepuce|head|glans|tip|hair|pubic|pubes|bush|patch|strip)\b/i;
const SHAFT_PART = /\b(?:penis|cock|dick|phallus|shaft|member|length|girth)\b/i;
const NON_SHAFT_MOD_PHRASE =
  /\b(?:(?!\b(?:penis|cock|dick|phallus|shaft|member|but|and|with|has|have)\b)[a-z0-9.-]+\s+){1,3}(?:balls?|scrotum|testes|testicles|sac|foreskin|prepuce|head|glans|tip|pubic\s+hair|hair|pubes|bush|patch|strip)\b/gi;

/** Strips clauses and local phrases attached to non-shaft parts (hair, balls, foreskin, glans) so they never resize the shaft. */
function shaftDescriptorText(text: string): string {
  const kept: string[] = [];
  for (const clause of splitClauses(text)) {
    const hasOther = NON_SHAFT_PART.test(clause);
    if (!hasOther) {
      kept.push(clause);
    } else if (SHAFT_PART.test(clause)) {
      kept.push(clause.replace(NON_SHAFT_MOD_PHRASE, " "));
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
const VULVA_ASYM_RE = new RegExp(`\\b(?:${VULVA_ASYM_SRC})\\b`, "i");

const VULVA_SHAPE_PATTERNS: readonly (readonly [VulvaShape, RegExp])[] = [
  [
    "butterfly",
    /\b(?:butterfly|winged\s*(?:labia|lips)|flared\s*(?:labia|lips)|ruffled\s*(?:labia|lips|wings))\b/i,
  ],
  [
    "curtain",
    /\b(?:curtain(?:s)?|draping\s*(?:labia|lips)|hanging\s*(?:labia|lips)|ribbon\s*(?:labia|lips)|long\s*(?:labia|inner|lips))\b/i,
  ],
  [
    "horseshoe",
    /\b(?:horseshoe|upper[- ]?parted|v[- ]?shaped\s*cleft|anterior\s*(?:labia|lips))\b/i,
  ],
  ["tulip", /\b(?:tulip|flower[- ]?bud|peeking\s*(?:labia|inner|lips|bud)|petal[- ]?bud)\b/i],
  [
    "open",
    /\b(?:open\s*(?:vulva|cleft|majora|outer)|parted\s*(?:outer|majora|lips|cleft)|wide\s*cleft|exposed\s*(?:vestibule|inner))\b/i,
  ],
  [
    "closed",
    /\b(?:barbie|closed\s*(?:vulva|cleft|slit)|tight\s*slit|innie|tucked|neat(?:ly)?\s*tucked|hidden\s*(?:labia|lips)|small\s*(?:labia|lips)|petite\s*(?:labia|lips))\b/i,
  ],
  [
    "puffy",
    /\b(?:puffy\s*(?:vulva|mound|outer|lips)|pillowy\s*(?:vulva|mound|outer|lips)|plump\s*(?:vulva|mound|outer|lips))\b/i,
  ],
  ["asymmetric", VULVA_ASYM_RE],
];

const PROMINENT_MINORA_SRC =
  "outie|prominent\\s*(?:labia|inner|lips)|long\\s*(?:labia|inner|lips)|butterfly|curtain(?:s)?|draping\\s*(?:labia|lips)|hanging\\s*(?:labia|lips)|flared\\s*(?:labia|lips)|protruding\\s*(?:labia|lips)|visible\\s*inner(?:\\s*lips)?|winged\\s*(?:labia|lips)|ruffled\\s*(?:labia|lips|wings)";
const TUCKED_MINORA_SRC =
  "innie|barbie|closed\\s*(?:vulva|cleft|slit)|tucked|neat(?:ly)?\\s*tucked|hidden\\s*(?:labia|lips)|small\\s*(?:labia|lips)|petite\\s*(?:labia|lips)";
const FLUSH_MINORA_SRC =
  "flush|medium\\s*(?:labia|lips)|tulip|horseshoe|peeking\\s*(?:labia|inner|lips)";
const PROMINENT_MINORA_RE = new RegExp(`\\b(?:${PROMINENT_MINORA_SRC})\\b`, "i");
const TUCKED_MINORA_RE = new RegExp(`\\b(?:${TUCKED_MINORA_SRC})\\b`, "i");
const FLUSH_MINORA_RE = new RegExp(`\\b(?:${FLUSH_MINORA_SRC})\\b`, "i");
const GENERIC_TUCKED_RE =
  /\b(?:innie|tucked|neat(?:ly)?\s*tucked|hidden\s*(?:labia|lips)|small\s*(?:labia|lips)|petite\s*(?:labia|lips))\b/i;
const GENERIC_FLUSH_RE = /\b(?:flush|medium\s*(?:labia|lips))\b/i;
const GENERIC_PROMINENT_RE =
  /\b(?:outie|prominent\s*(?:labia|inner|lips)|long\s*(?:labia|inner|lips)|protruding\s*(?:labia|lips)|visible\s*inner(?:\s*lips)?)\b/i;
const VULVA_NEG_ITEM = `(?:${PROMINENT_MINORA_SRC}|${TUCKED_MINORA_SRC}|${FLUSH_MINORA_SRC}|open\\s*(?:vulva|cleft|majora|outer)|parted\\s*(?:outer|majora|lips|cleft)|${VULVA_ASYM_SRC}|puffy\\s*(?:vulva|mound|mons|outer|lips)|pillowy\\s*(?:vulva|mound|mons|outer|lips)|plump\\s*(?:vulva|mound|mons|outer|lips)|puffy|plump|pillowy|fleshy|full\\s*(?:mound|mons|outer|lips|vulva)|slim|lean|delicate|flat\\s*(?:mound|mons)|petite\\s*outer|ruffled|scalloped|frilly|hooded(?:\\s*clit(?:oris)?)?|(?:exposed|visible|covered)\\s*clit(?:oris)?|(?:parted|retracted|deep|snug)\\s*hood|(?:prominent|large|big|swollen|pronounced|tiny|small|petite|hidden)\\s*(?:clit(?:oris)?|hood)|(?:pale|baby|light|soft|bright|dark|deep|very\\s*dark)\\s+(?:pink|rosy|peach|brown|plum|mauve|purple)|pink|rosy|peach|dark|brown|plum|mauve|purple|deep)`;
const NEG_VULVA_RE = new RegExp(
  `\\b(?:not|never|no|without|neither)\\s+(?:an?\\s+)?(?:(?:very|too|really)\\s+)?(${VULVA_NEG_ITEM})(?:\\s+(?:or|nor)\\s+(?:an?\\s+)?(?:(?:very|too|really)\\s+)?(${VULVA_NEG_ITEM}))*\\b`,
  "gi",
);

function readVulva(
  genitalsText: string,
  tone: number,
  groups: Readonly<Record<FigureGroup, number>>,
  bmi: number,
  rand: () => number,
): FigureIntimate["vulva"] {
  // Unconditional baseline draws so card overrides never shift unrelated traits.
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

  const text = genitalsText.trim();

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
    if (VULVA_ASYM_RE.test(full)) negatedAsym = true;
    return " ";
  });

  // 1. Resolve explicit or fallback VulvaShape archetype.
  const hasAsymWord = !negatedAsym && VULVA_ASYM_RE.test(cleanedVulva);
  const explicitProminent = PROMINENT_MINORA_RE.test(cleanedVulva);
  const explicitTucked = TUCKED_MINORA_RE.test(cleanedVulva);
  const explicitFlush = FLUSH_MINORA_RE.test(cleanedVulva);

  let shape: VulvaShape | undefined;
  for (const [candidate, re] of VULVA_SHAPE_PATTERNS) {
    if (candidate === "asymmetric" || excludedShapes.has(candidate)) continue;
    // Do not let generic "puffy mound" shadow an explicit prominent outie ("prominent outie labia, plump mound").
    if (candidate === "puffy" && (explicitProminent || explicitFlush)) continue;
    if (re.test(cleanedVulva)) {
      shape = candidate;
      break;
    }
  }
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

  const preset = VULVA_PRESETS[shape];
  const bmiShift = clamp((bmi - 22) / 28, -0.18, 0.24);

  // 2. Outer majora, mons, spread, and cleft reach with natural per-person variations.
  let majoraFullness = preset.majoraFullness + (rMaj - 0.5) * 0.2 + bmiShift;
  let majoraSpread = preset.majoraSpread + (rSpread - 0.5) * 0.16;
  let monsFullness = preset.monsFullness + (rMons - 0.5) * 0.18 + bmiShift * 0.85;
  const cleftLength = preset.cleftLength + (rCleft - 0.5) * 0.12;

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
  let minora: LabiaMinoraKind = preset.minora;
  let minoraScale = preset.minoraScale + (rMinScale - 0.5) * 0.22;
  let minoraThickness = preset.minoraThickness + (rThick - 0.5) * 0.2;
  let minoraRuffle = preset.minoraRuffle + (rRuffle - 0.5) * 0.18;
  const minoraPeak = preset.minoraPeak + (rPeak - 0.5) * 0.12;
  let minoraFlare = preset.minoraFlare + (rFlare - 0.5) * 0.16;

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

  if (/\b(?:ruffled|scalloped|frilly|crinkled|crenulated)\b/i.test(cleanedVulva)) {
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
  if (/\b(?:flared|winged|butterfly)\b/i.test(cleanedVulva)) {
    minoraFlare = Math.max(minoraFlare, 0.84 + 0.12 * rFlare);
  } else if (/\b(?:curtain(?:s)?|draping|hanging)\b/i.test(cleanedVulva)) {
    minoraFlare = Math.min(minoraFlare, 0.22);
  }

  // 4. Natural left/right labial asymmetry (+left fuller, -right fuller).
  let explicitSide: 1 | -1 | 0 = 0;
  if (
    /\bleft\s+(?:labia|lip|inner\s*lip)\s+(?:longer|larger|bigger|fuller)\b/i.test(cleanedVulva)
  ) {
    explicitSide = 1;
  } else if (
    /\bright\s+(?:labia|lip|inner\s*lip)\s+(?:longer|larger|bigger|fuller)\b/i.test(cleanedVulva)
  ) {
    explicitSide = -1;
  }
  const asymSign = explicitSide !== 0 ? explicitSide : rAsymSign < 0.52 ? 1 : -1;
  const asymmetry =
    shape === "asymmetric" || hasAsymWord || explicitSide !== 0
      ? asymSign * (0.38 + 0.14 * rAsym)
      : negatedAsym
        ? (rAsym - 0.5) * 0.08
        : (rAsym - 0.5) * 0.42;

  // 5. Clitoral hood & glans scale + prepuce coverage.
  let clitorisScale = 0.86 + 0.3 * rClit;
  if (
    /\b(?:prominent|large|big|swollen|pronounced)\s*(?:clit(?:oris)?|hood)\b/i.test(cleanedVulva)
  ) {
    clitorisScale = 1.28 + 0.14 * rClit;
  } else if (/\b(?:tiny|small|petite|hidden)\s*(?:clit(?:oris)?|hood)\b/i.test(cleanedVulva)) {
    clitorisScale = 0.74 + 0.08 * rClit;
  }

  let hoodCoverage = preset.hoodCoverage + (rHood - 0.5) * 0.16;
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
    -0.1 * groups.white * (1 - tone) +
    0.1 * groups.asian +
    0.18 * groups.middleEastern +
    0.26 * groups.black +
    (rPig - 0.5) * 0.26;
  if (/\b(?:pale\s*pink|bright\s*pink|pink|rosy|peach)\b/i.test(vulvaPigText)) pigmentShift = -0.48;
  else if (/\b(?:dark|brown|plum|mauve|purple|deep)\b/i.test(vulvaPigText)) pigmentShift = 0.62;

  let marginDarkening =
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

/** Reads complete intimate anatomy parameters for a character from card fields and stable seed. */
export function readIntimate(input: {
  breastsText: string;
  assText?: string;
  buildText?: string;
  genitalsText: string;
  skinText: string;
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
}): FigureIntimate {
  return {
    anatomy: resolveAnatomy(input.genitalsText, input.male),
    breasts: readBreasts(
      input.breastsText,
      input.breastMl,
      input.age,
      input.activity,
      prng(input.seed ^ 0x4f7a2d91),
    ),
    butt: readButt(
      input.assText ?? "",
      input.buildText ?? "",
      input.male,
      input.glutesSd ?? 0,
      input.age,
      input.activity,
      input.bmi,
      prng(input.seed ^ 0x2c6e91b7),
    ),
    nipples: readNipples(
      input.breastsText,
      input.skinText,
      input.male,
      input.breastMl,
      input.tone,
      input.groups,
      input.age,
      prng(input.seed ^ 0x3b8c91d5),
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
      input.genitalsText,
      input.tone,
      input.groups,
      input.bmi,
      prng(input.seed ^ 0x91e4c2a1),
    ),
  };
}
