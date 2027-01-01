import type {
  ButtShape,
  FaceTrait,
  FigureGroup,
  FigureProportions,
  HairTie,
  Iris,
  Rgb,
} from "./spec.ts";

/*
 * The words cards use for looks, and what each means to the body model. A list
 * is read in order and its first match wins, so the longer phrase stands
 * before the word inside it.
 */

const ONES = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TEENS =
  "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SPELLED = new RegExp(
  `\\b(?:(${TENS.join("|")})(?:[- ](${ONES.join("|")}))?|(${TEENS.join("|")})|(${ONES.join("|")}))\\b`,
  "gi",
);
/** A text with its spelled numbers as digits. */
export const digits = (text: string): string =>
  text.replace(SPELLED, (_, ten?: string, one?: string, teen?: string, small?: string) => {
    const at = (list: readonly string[], word: string | undefined) =>
      list.indexOf(word?.toLowerCase() ?? "");
    if (teen !== undefined) return String(10 + at(TEENS, teen));
    if (small !== undefined) return String(1 + at(ONES, small));
    return String(20 + 10 * at(TENS, ten) + (one === undefined ? 0 : 1 + at(ONES, one)));
  });

export const DECADES = TENS.map((ten) => ten.replace(/y$/, "ies"));
export type Words<T> = readonly (readonly [RegExp, T])[];

/** The value of the first entry whose pattern the text holds. */
export const firstOf = <T>(text: string, words: Words<T>): T | undefined =>
  words.find(([pattern]) => pattern.test(text))?.[1];

/** The values of every entry the text holds. */
export const allOf = <T>(text: string, words: Words<T>): T[] =>
  words.flatMap(([pattern, value]) => (pattern.test(text) ? [value] : []));

/** The values of every entry the text holds, ordered by earliest match position in `text`. */
export const allInOrder = <T>(text: string, words: Words<T>): T[] =>
  words
    .flatMap(([pattern, value], tableIdx) => {
      const match = pattern.exec(text);
      return match === null ? [] : [{ index: match.index, tableIdx, value }];
    })
    .toSorted((a, b) => a.index - b.index || a.tableIdx - b.tableIdx)
    .map(({ value }) => value);

/** A time of life in words, as the year the figure is drawn at. */
export const AGE_WORDS: Words<number> = [
  [/\b(?:teen(?:s|age|aged|ager)?|adolescent)\b/i, 18],
  [/\byoung (?:adult|woman|man|lady)\b/i, 22],
  [/\bmiddle[- ]aged?\b/i, 48],
  [/\belderly\b/i, 74],
  [/\bolder\b/i, 60],
  [/\b(?:adult|grown|mature)\b/i, 30],
];

export interface Build {
  /** Body mass index where no weight is stated. */
  bmi?: number;
  /** Explicit whole-body size, stronger than a shape or training cue. */
  sizeBmi?: number;
  /** A suggestion from width alone, used only without a specific size. */
  widthBmi?: number;
  /** A whole-frame description outside the local size vocabulary. */
  unclassified?: true;
  /** Centimetres where no height is stated, beside the typical height. */
  height?: number;
  activity?: number;
  waist?: number;
  hips?: number;
  proportions?: Partial<Omit<FigureProportions, "bustGirth" | "underbustGirth">>;
}

/** Keep a silhouette attached to the whole frame. A pear-shaped seat
 * or an oval face does not by itself describe the body. */
export function bodyTerms(text: string): string {
  return (
    seatTerms(text)
      .replace(/^\s*(pear|apple|oval|diamond|spoon|rectangle|triangle)\s*$/i, "$1-shaped")
      // Visible or prominent bones say nothing about the tape or span.
      .replace(/\b(wide|broad|narrow|slim)[- ](?:pelvis|hip[- ]bones?)\b/gi, "$1 hips")
      .replace(
        /\b(?:pelvis|hip[- ]bones?)(?=(?::\s*|\s+)(?:(?:is|are)\s+)?(?:wide|broad|narrow|slim)\b)/gi,
        "hips",
      )
      .replace(/\bflat[- ]bellied\b/gi, "flat belly")
      .replace(/\b(narrow|wide|broad|slim)[- ]hipped\b/gi, "$1 hips")
      .replace(/\binverted[- ]triangle(?:[- ]shaped)?\b/gi, "inverted-triangle")
      .replace(/\b(top|bottom) hourglass\b/gi, "$1-hourglass")
      .replace(
        /\bbottom[- ]heavy(?= (?:build|body|frame|physique|silhouette|figure)\b)/gi,
        "pear-shaped",
      )
      .replace(
        /\b(pear|apple|oval|diamond|spoon|rectangle|(?<!inverted-)triangle)(?: shape\b|(?= (?:build|body|frame|physique|silhouette|figure)\b))/gi,
        "$1-shaped",
      )
      .replace(
        /\b(?:body(?: type| shape)?|build|figure|silhouette)\s*:\s*(pear|apple|oval|diamond|spoon|rectangle|triangle)\b(?![- ]shaped)/gi,
        "build: $1-shaped",
      )
  );
}

/** Read size, frame, training and regional features independently. */
export const BUILD_WORDS: Words<Build> = [
  [/\b(?:morbidly obese|obese)\b/i, { sizeBmi: 38, activity: 0 }],
  [/\b(?:fat|very heavy|bbw|rotund|corpulent)\b/i, { sizeBmi: 34, activity: 0 }],
  [
    /\b(?:chubby|plump|pudgy|overweight|plus[- ]size[d]?|heavy[- ]?(?:set|build|frame)|stout|hefty|portly|chunky|beefy|bulky|tubby|heavy(?=$|[,;. ]*(?:build|frame|woman|man|person|physique|body)\b|[,;.]))\b/i,
    { sizeBmi: 29.5, activity: 1 },
  ],
  [/\b(?:full[- ]figured|rubenesque)\b/i, { sizeBmi: 27, activity: 2, hips: 5 }],
  [/\b(?:thick|thicc)\b/i, { bmi: 24, activity: 2, hips: 5 }],
  [
    /\b(?:bodybuilder|massively muscular|hulking|heavily muscled|jacked)\b/i,
    { bmi: 30, activity: 4, waist: -3, proportions: { shoulders: 1.5, arms: 1.5, thighs: 1.2 } },
  ],
  [
    /\b(?:very muscular|muscular|muscled|brawny|ripped|chiselled|chiseled|powerful(?:ly)?)\b/i,
    { bmi: 26.5, activity: 4, waist: -2, proportions: { shoulders: 0.9, arms: 1.0, thighs: 0.8 } },
  ],
  [
    /\b(?:stocky|burly|barrel[- ]chested|heavy[- ]shouldered)\b/i,
    { bmi: 27, activity: 3, proportions: { shoulders: 1.1 } },
  ],
  [/\b(?:broad|sturdy|solid)\b/i, { widthBmi: 24, activity: 2, proportions: { shoulders: 1.1 } }],
  // Whole silhouettes supply a starting balance. A description of a
  // particular region takes precedence, independently for each dimension.
  [/\btop[- ]hourglass\b/i, { waist: -5, hips: 1, proportions: { shoulders: 0.6 } }],
  [/\bbottom[- ]hourglass\b/i, { waist: -5, hips: 6, proportions: { thighs: 0.6, glutes: 0.8 } }],
  [/\bhourglass\b/i, { bmi: 22.5, waist: -5, hips: 5, proportions: { glutes: 0.5 } }],
  [
    /\b(?:inverted[- ]triangle|v[- ]shaped|v[- ]taper)\b/i,
    { waist: -2, hips: -2, proportions: { shoulders: 1, hipBreadth: -0.5, arms: 0.4 } },
  ],
  [
    /\b(?:pear[- ]shaped|spoon[- ]shaped|(?<!inverted[- ])triangle[- ]shaped)\b/i,
    {
      bmi: 24,
      waist: -2,
      hips: 7,
      proportions: { shoulders: -0.5, hipBreadth: 0.5, thighs: 0.9, glutes: 0.8 },
    },
  ],
  [
    /\b(?:apple|oval|diamond)[- ]shaped\b/i,
    { waist: 5, hips: -1, proportions: { belly: 0.8, thighs: -0.35 } },
  ],
  [
    /\b(?:rectangular|rectangle[- ]shaped|straight[- ](?:up[- ]and[- ]down|figure|build|frame|body))\b/i,
    { waist: 3, hips: -2, proportions: { glutes: -0.3 } },
  ],
  [/\b(?:voluptuous|buxom)\b/i, { bmi: 24, waist: -3, hips: 5, proportions: { glutes: 0.6 } }],
  [
    /\b(?:curvy|curvaceous|curves|shapely)\b/i,
    { bmi: 24, waist: -3, hips: 4, proportions: { glutes: 0.6 } },
  ],
  [
    /\b(?:athletic|toned|fit|sporty|well[- ]trained|firm|wiry|lithe|sinewy)\b/i,
    { bmi: 21.5, activity: 3, proportions: { belly: -0.6 } },
  ],
  [
    /\b(?:emaciated|gaunt|bony|underweight|skeletal|frail|skinny|scrawny|rail[- ]thin|very thin|waif(?:ish|[- ]?like)?)\b/i,
    { sizeBmi: 17.4, activity: 1, proportions: { shoulders: -0.6, arms: -0.8, thighs: -0.8 } },
  ],
  [
    /\b(?:thin|slender|willowy|svelte|slight|lanky|gangly|delicate|dainty)\b/i,
    { bmi: 18.9, activity: 1.5, proportions: { shoulders: -0.4 } },
  ],
  [/\b(?:slim|lean|trim|petite|small[- ]framed)\b/i, { bmi: 19.8, activity: 2 }],
  [/\b(?:soft|cuddly|dad bod)\b/i, { bmi: 22.8, activity: 0.5, proportions: { belly: 0.7 } }],
  [/\b(?:average|medium|normal|ordinary)\b/i, { bmi: 22.8, activity: 1 }],
  [/\b(?:very tall|towering|statuesque)\b/i, { height: 13 }],
  [/\b(?:long-?legged|leggy)\b/i, { height: 8, proportions: { legRatio: 1.2 } }],
  [/\b(?:tall|lanky)\b/i, { height: 8 }],
  [/\b(?:very short|tiny|diminutive)\b/i, { height: -13 }],
  [/\b(?:petite|short|small)\b/i, { height: -8 }],
];

export const SEAT_NOUN =
  /\b(?:butt(?:[- ]?cheeks?|ocks?)?|bottom|backside|glutes?|gluteal (?:muscles?|region|area)|gluteus maximus|ass|arse|rump|rear(?: end)?|seat|bum|boot(?:y|ie)|derri[eè]re|posterior|tush(?:y|ie)?|heinie|hiney|keister|caboose)\b(?!-)/i;

/** Canonicalize whole expressions before splitting a card into modifiers.
 * The same words can occur in the short seat field without a noun. */
export function seatTerms(text: string): string {
  return text
    .replace(/[‐‑‒–—]/g, "-")
    .replace(
      /\b(bubble|pancake|peach|shelf|round|flat|fat|phat)-?(butt|booty|bum|ass)\b/gi,
      "$1 $2",
    )
    .replace(/\bapple-?bottom\b/gi, "apple bottom")
    .replace(/\b(?:badonkadonk|badonk|donk)\b/gi, "huge butt")
    .replace(/\bbuns of steel\b/gi, "muscular glutes")
    .replace(
      /\b(?:(?:almost|virtually|basically)\s+)?no\s+(?:ass|butt)\b(?=\s*(?:at all\b|and\b|[,.;!?]|$))/gi,
      "flat butt",
    )
    .replace(/\bdump[- ]?truck(?=\s+(?:ass|butt|booty|bum)\b)/gi, "huge")
    .replace(/\b(?:upside[- ]?down|inverted)[- ]heart(?:[- ]shaped?)?\b/gi, "heart-shaped")
    .replace(/\b(?:a-shaped?|a shaped)\b/gi, "a-shaped")
    .replace(/\b(h|v|heart|pear|peach|apple)[- ]shaped?\b/gi, "$1-shaped")
    .replace(
      /\b(?:well[- ]defined|well[- ]developed)(?= (?:glutes?|gluteal muscles?|buttocks?)\b)/gi,
      "sculpted",
    )
    .replace(/\b(bottom|top) heavy\b/gi, "$1-heavy")
    .replace(/\b(high|low) (set|hanging|slung)\b/gi, "$1-$2");
}
const PARTS =
  "shoulders|shouldered|arms|hands|fingers|legs|torso|thighs|calves|feet|ankles|wrists|neck|back|chest|chested|stomach|abdomen|midriff|tummy|belly|potbelly|paunch|abs|waist|waisted|hips|hipped|bust|breasts|limbs|" +
  SEAT_NOUN.source;
/** A word that may describe a part: none that begins another thought, and no other part. */
const LOCAL = `(?!(?:with|and|but|has|have|having|of|on|in|for|a|an|the|her|his|their|build|built|frame|body|figure|physique|curves|${PARTS})\\b)\\p{L}+(?:-\\p{L}+)*?`;
/** A part of the body with every word for it; after "with", its list of them too ("with thick, strong arms"). */
export const BODY_PART = new RegExp(
  `\\b(with (?:(?:a|an|her|his|their) )?)((?:${LOCAL}(?:,| and|, and)? ){0,4}${LOCAL}[- ](?:${PARTS}))\\b|(?<![\\p{L}-])((?:${LOCAL} ){0,3}${LOCAL}[- ](?:${PARTS}))\\b|\\b(?:paunch|(?:pot|beer)[- ]?belly)\\b`,
  "giu",
);
/** What such a phrase says of the girths and regional proportions. */
export const PART_WORDS: Words<Build> = [
  [
    /\b(?:wide|broad|child-?bearing|flar(?:e|ed|ing))\b.*\bhip(?:s|ped)$/i,
    { hips: 5, proportions: { hipBreadth: 1 } },
  ],
  [
    /\b(?:narrow|slim|slender|small|slight)\b.*\bhip(?:s|ped)$/i,
    { hips: -4, proportions: { hipBreadth: -1 } },
  ],
  [
    /\b(?:full|generous|curv(?:y|ed)|round(?:ed)?|large|prominent)\b.*\bhip(?:s|ped)$/i,
    { hips: 5 },
  ],
  [/\bmodest\b.*\bhips$/i, { hips: -2 }],
  [
    /\b(?:narrow|tiny|small|pinched|tight|nipped[- ]in|cinched|thin|slim|slender|trim|wasp|tapered)\b.*\bwaist(?:ed)?$/i,
    { waist: -5 },
  ],
  [/\b(?:defined|neat)\b.*\bwaist(?:ed)?$/i, { waist: -2 }],
  [/\b(?:thick|wide|broad)\b.*\bwaist(?:ed)?$/i, { waist: 5 }],
  [/\b(?:beer|pot)[- ]?belly$|\bpaunch$/i, { waist: 9, activity: 0, proportions: { belly: 1.5 } }],
  [
    /\b(?:flat|tight|taut|firm|toned|washboard|defined|(?:rock[- ])?hard)\b.*\b(?:stomach|belly|tummy|midriff|abdomen|abs)$/i,
    { proportions: { belly: -1.1 } },
  ],
  [
    /\b(?:soft|round(?:ed)?|chubby|protruding|plump)\b.*\b(?:stomach|belly|tummy|midriff|abdomen)$/i,
    { proportions: { belly: 1.0 } },
  ],
  [
    /\b(?:narrow|slim|slender|petite|delicate|small|slight)\b.*\bshoulder(?:s|ed)$/i,
    { proportions: { shoulders: -1.25 } },
  ],
  [
    /\b(?:broad|wide|heavy|powerful|square|muscular|strong)\b.*\bshoulder(?:s|ed)$/i,
    { proportions: { shoulders: 1.35 } },
  ],
  [/\b(?:long|endless|statuesque|willowy)\b.*\blegs$/i, { proportions: { legRatio: 1.3 } }],
  [/\b(?:short|stubby|compact)\b.*\blegs$/i, { proportions: { legRatio: -1.1 } }],
  [/\b(?:long|elongated)\b.*\btorso$/i, { proportions: { legRatio: -1 } }],
  [/\b(?:short|compact)\b.*\btorso$/i, { proportions: { legRatio: 1 } }],
  [
    /\b(?:thick|thicc|heavy|full|plump|curvy|muscular|powerful|strong|solid)\b.*\bthighs$/i,
    { proportions: { thighs: 1.3 } },
  ],
  [/\b(?:firm|toned|defined)\b.*\bthighs$/i, { proportions: { thighs: 0.6 } }],
  [/\b(?:slim|slender|thin|skinny|lean|lithe)\b.*\bthighs$/i, { proportions: { thighs: -1.1 } }],
  // Strength and definition can accompany slim arms. Fit their calibre
  // from explicit size words and let training influence activity separately.
  [
    /\b(?:slim|slender|thin|delicate|slight|skinny|lean|wiry)\b.*\barms$/i,
    { proportions: { arms: -1.1 } },
  ],
  [
    /\b(?:thick|muscular|strong|heavy|brawny|powerful|bulky|toned|defined)\b.*\barms$/i,
    { proportions: { arms: 1.2 } },
  ],
];

/** A named silhouette outranks tone, then size. Keep each expression in
 * one place for the cast field, prose reader and negation handling. */
export const SEAT_SHAPES: Words<ButtShape> = [
  [/\b(?:bubble|shelf|high[- ]?set|perky[- ]?round|popping|brazill?ian|bbl)\b/i, "bubble"],
  [/\b(?:heart(?:[- ]?shaped?)?|a-shaped?|a shaped|peach(?:y|[- ]?shaped?)?)\b/i, "heart"],
  [/\b(?:pear(?:[- ]?shaped?)?|bottom[- ]?heavy|wide[- ]?bottom|plump[- ]?lower)\b/i, "pear"],
  [/\b(?:square|h[- ]?shaped?|boxy|rectangular|straight[- ]?hipped)\b/i, "square"],
  [/\b(?:v[- ]?shaped?|inverted[- ]?triangle|top[- ]?heavy|tapered)\b/i, "vShape"],
  [
    /\b(?:sagg(?:y|ing)|droop(?:y|ing)|low[- ]?(?:hanging|slung)|relaxed|soft[- ]?heavy|pendulous|ptotic|teardrop)\b/i,
    "saggy",
  ],
  [/\b(?:flat|pancake)\b/i, "flat"],
  [/\b(?:round(?:ed)?|globular|apple(?:[- ]?shaped?)?)\b/i, "round"],
  [
    /\b(?:athletic|muscular|toned|sculpted|defined|firm|tight|taut|squat(?:ter)?|fit|strong)\b/i,
    "athletic",
  ],
];

export const SEAT_VERY_FULL = /\b(?:huge|massive|enormous|gigantic|phat)\b/i;
export const SEAT_FULL =
  /\b(?:big(?:ger)?|large|fat|wide|full(?:er)?|ample|thick|thicc+|plump|generous|(?<!top-)heavy|voluminous|juicy|jiggly)\b/i;
const small = /\b(?:small|little|narrow|tiny|slim|petite|slight|compact|minimal|bony)\b/i;
export const hasSeatSize = (text: string) =>
  small.test(text) || SEAT_FULL.test(text) || SEAT_VERY_FULL.test(text);
const round = /\b(?:round(?:ed)?|globular|curvy)\b/i;

export const SEAT_IMPLIED: Words<ButtShape> = [
  [SEAT_VERY_FULL, "round"],
  [/\b(?:slight|minimal|narrow|tiny|bony)\b/i, "flat"],
  [SEAT_FULL, "round"],
  [/\bcurvy\b/i, "round"],
];

/** The seat's size in words, as centimetres on the hips. */
export const SEAT_WORDS: Words<number> = [
  [SEAT_VERY_FULL, 9],
  [small, -4],
  [SEAT_FULL, 5],
  [/\bflat\b/i, -4],
  [round, 2],
  [/\bbubble\b/i, 2],
];

/** The seat's posterior projection in SD, beside its hip-width contribution. */
export const SEAT_GLUTE_WORDS: Words<number> = [
  [/\b(?:flat|pancake)\b/i, -1.3],
  [SEAT_VERY_FULL, 1.5],
  [small, -0.75],
  [/\bbubble\b/i, 1.5],
  [/\b(?:protruding|projecting|pronounced|voluminous)\b/i, 1.3],
  [SEAT_FULL, 1],
  [/\b(?:prominent|perky|heart[- ]shaped)\b/i, 1],
  [round, 0.55],
  [/\b(?:firm|shapely|toned)\b/i, 0.55],
];

const seatTermsList = new Set(
  [...SEAT_SHAPES, ...SEAT_IMPLIED, ...SEAT_WORDS, ...SEAT_GLUTE_WORDS].map(([re]) => re.source),
);
seatTermsList.add(/\b(?:lifted|high|low|soft|smooth|pert|cute|plush|low[- ]?set)\b/i.source);
export const SEAT_MODIFIER = new RegExp(`(?:${[...seatTermsList].join("|")})`, "i");
export const SEAT_WORD = new RegExp(`^${SEAT_MODIFIER.source}$`, "i");

// "A little plump" qualifies the adjective. Before a noun, as in
// "a little round bubble butt", the article introduces a size.
const seatDegree = new RegExp(
  String.raw`\ba[ \t]+little[ \t]+([a-z-]+)\b(?!(?:[ \t]+[a-z-]+){0,3}[ \t]+${SEAT_NOUN.source})`,
  "gi",
);
export function seatDegrees(text: string): string {
  return text.replace(seatDegree, (phrase, word: string) =>
    SEAT_WORD.test(word) ? `slightly ${word}` : phrase,
  );
}

/** Keep "the size of a melon" and "melon-sized" on the same scale.
 * A comparison with a smaller object can indicate the next size up. */
function sizeComparison(objects: string, smaller?: string): RegExp {
  const article = "(?:(?:an?|her|the|your|their) )?(?:[a-z-]+ ){0,2}";
  const larger = smaller ? `|(?:larger|bigger) than ${article}(?:${smaller})s?` : "";
  return new RegExp(
    String.raw`\b(?:(?:${objects})[- ]sized?|(?:(?:as )?(?:big|large) as|size of) ${article}(?:${objects})s?${larger})\b`,
    "i",
  );
}

const HEAD_SIZE = "(?:human )?head|(?:water)?melon";
const BASKETBALL_SIZE = "basket[- ]?ball";
const TORSO_SIZE = "torso|beach[- ]?ball";

const BUST_COMPARISONS: Words<number> = [
  [sizeComparison(TORSO_SIZE, `${BASKETBALL_SIZE}|${TORSO_SIZE}`), 20000],
  [sizeComparison(BASKETBALL_SIZE, HEAD_SIZE), 7500],
  [sizeComparison(HEAD_SIZE), 4000],
];

const BUST_WORDS: Words<number> = [
  [/\bbarely[- ](?:there|any|an? A|noticeable|visible|developed|a handful)\b/i, 110],
  [/\b(?:hyper[- ]?(?:breasts?|busty?|boobs?|tits?|sized?)|^hyper$)\b/i, 20000],
  [
    /\b(?:absurdly|impossibly|fantastically|unrealistically) (?:over[- ]?sized|huge|large|big)\b/i,
    7500,
  ],
  [/\b(?:gigantic|colossal|gargantuan|giant|humongous|ginormous|monstrous)\b/i, 4000],
  [/\b(?:enormous|immense|massive|oversized|over-sized|extremely large)\b/i, 2400],
  [/\b(?:huge|very busty|extra[- ]large|jumbo|whopping|extremely busty)\b/i, 1500],
  [/\b(?:very large|very big|buxom|busty|well[- ]endowed|full[- ]busted)\b/i, 950],
  [/\b(?:large|big)\b/i, 640],
  [/\b(?:flat|tiny|itty[- ]bitty|teeny[- ]tiny)\b/i, 110],
  [/\b(?:small|modest|petite|slight|little|dainty|palm[- ]sized?)\b/i, 190],
  [/\b(?:medium|average|moderate)\b/i, 340],
  [/\b(?:heavy|ample|full|generous|voluptuous)\b/i, 640],
];

const HYPERTROPHY: Words<number> = [
  [/(?<!\b(?:no|without)\s+)\bgigantomastia\b/i, 4000],
  [/(?<!\b(?:no|without)\s+)\bmacromastia\b/i, 1500],
];

// Use the same local modifier boundaries as the build reader. "Tiny" can
// describe a frame or a top on either side of the actual size description.
const OTHER_FEATURE = new RegExp(
  String.raw`\b(?:${LOCAL}\s+){0,3}${LOCAL}[- ](?:frame|build|waist|stomach|belly|tummy|abdomen|abs|hips|top|shirt|dress|bikini)\b`,
  "giu",
);
export const IMPLANT_KIND =
  "(?:breast|silicone|saline|round|teardrop|anatomic(?:al)?|(?:high|low|moderate)[- ]profile)";

/** Keep noun boundaries identical when assigning size, shape and local
 * nipple modifiers. Ambiguous metaphors stay in the dedicated field. */
export const BUST_NOUN_SRC =
  "(?:breasts?|bust|chest|bosom|boobs?|boobies|booby|boobas?|tits?|titties|titty|tiddies|tiddy|ta[- ]?tas|knockers|bubbies|fun[- ]?bags|bazongas|gazongas|honkers|milkers)";
const BUST_NOUN = new RegExp(`\\b(?:${BUST_NOUN_SRC}|mounds?)\\b`, "i");
const A_LITTLE = new RegExp(`\\ba\\s+little(?=\\s+(?!${BUST_NOUN_SRC}\\b)[a-z])`, "gi");

/** "A little heavy" qualifies the adjective. "Little breasts" states a size. */
export function breastDegrees(text: string): string {
  return text
    .replace(A_LITTLE, "slightly")
    .replace(
      /\b(?:(?:very\s+)?little|slight)(?=\s+(?:sag(?:ging)?|droop(?:ing)?|ptosis|lift|slope|firmness)\b)/gi,
      "slightly",
    );
}

/** A singular feature can belong to the breast just named, even after
 * comma-separated modifiers or a measurement. A sentence ends that link. */
export function attachedNipple(bridge: string, noun: string): boolean {
  return (
    /^(?:nipple|nip|areola|(?:montgomery(?:['’]s)?|areolar)\s+(?:glands?|tubercles?|bumps?))$/i.test(
      noun,
    ) &&
    !/[;!?\r\n]|\.(?!\d)/.test(bridge) &&
    /\b(?:with|has|having|bearing|features?|featuring|shows?|showing|tipped|topped|capped|and)\b/i.test(
      bridge,
    )
  );
}

/** Comparisons outrank the adjectives inside them. A short size field can
 * omit the noun altogether. "Heavy" alone carries less information than
 * a specific size or a description of hypertrophy. */
export function bustInWords(text: string): number | undefined {
  const comparison = firstOf(text, BUST_COMPARISONS);
  if (comparison !== undefined) return comparison;
  const local = breastDegrees(text).replace(OTHER_FEATURE, " ");
  const noun = BUST_NOUN.exec(local);
  const attached = noun && firstOf(local.slice(0, noun.index).trim(), BUST_WORDS);
  const size = attached ?? firstOf(local, BUST_WORDS);
  const hypertrophy = firstOf(text, HYPERTROPHY);
  return hypertrophy === undefined ? size : Math.max(hypertrophy, size ?? 0);
}

type Shares = Partial<Record<FigureGroup, number>>;
/** Which of the face model's four groups a word points to; several words share evenly. */
export const GROUP_WORDS: Words<Shares> = [
  [
    /\b(?:japanese|chinese|korean|(?<!south[- ])asian|vietnamese|thai|taiwanese|mongolian|filipin[oa]|indonesian|malaysian|singaporean|tibetan|cambodian|laotian|burmese|hmong|inuit)\b/i,
    { asian: 1 },
  ],
  [
    /\b(?:black|african|afro|nigerian|ghanaian|kenyan|ethiopian|somali|jamaican|haitian|senegalese|congolese|ugandan|zulu|sudanese|caribbean)\b/i,
    { black: 1 },
  ],
  [
    /\b(?:arab(?:ic|ian)?|persian|iranian|iraqi|turkish|lebanese|syrian|egyptian|moroccan|israeli|middle[- ]eastern|kurdish|afghan|jordanian|saudi|yemeni|algerian|tunisian|libyan|armenian)\b/i,
    { middleEastern: 1 },
  ],
  [
    /\b(?:(?<!american )(?<!native )indian|pakistani|bangladeshi|bengali|punjabi|tamil|sri lankan|nepali|south[- ]asian|desi)\b/i,
    { middleEastern: 0.6, white: 0.15, black: 0.25 },
  ],
  [
    /\b(?:native american|american indian|indigenous|first nations|navajo|cherokee|lakota|maori|polynesian|hawaiian|samoan)\b/i,
    { asian: 0.65, white: 0.2, black: 0.15 },
  ],
  [
    /\b(?:mexican|latin[oax]|hispanic|colombian|peruvian|venezuelan|chilean|cuban|puerto rican|dominican|brazilian|guatemalan|bolivian|ecuadorian|salvadoran|honduran)\b/i,
    { white: 0.45, asian: 0.25, middleEastern: 0.2, black: 0.1 },
  ],
  [
    /\b(?:italian|greek|spanish|portuguese|sicilian|mediterranean|maltese)\b/i,
    { white: 0.75, middleEastern: 0.25 },
  ],
  [
    /\b(?:white|caucasian|european|(?<!native )american|canadian|australian|british|english|scottish|irish|welsh|german|austrian|swiss|french|dutch|belgian|nordic|scandinavian|swedish|norwegian|danish|finnish|icelandic|polish|russian|ukrainian|belarusian|czech|slovak|slavic|hungarian|romanian|bulgarian|serbian|croatian|bosnian|slovenian|lithuanian|latvian|estonian|jewish)\b/i,
    { white: 1 },
  ],
];

/** A skin's tone from 0, very fair, to 1, very deep. */
export const TONE_WORDS: Words<number> = [
  [
    /\b(?:porcelain|alabaster|milky|ghostly|snow(?:y|-white)?|very (?:pale|fair)|paper[- ]white|deathly pale)\b/i,
    0.03,
  ],
  [
    /\b(?:ebony|jet[- ]black|very dark|deep(?:est)? (?:brown|black)|onyx|blue-black|deep dark)\b/i,
    0.95,
  ],
  [/\b(?:light brown|caramel|honey(?:ed)?|toffee|cinnamon)\b/i, 0.52],
  [/\b(?:dark brown|dark|chocolate|mahogany|umber|espresso)\b/i, 0.82],
  [/\b(?:warm brown|brown|copper|russet|bronze)\b/i, 0.64],
  [/\b(?:olive)\b/i, 0.36],
  [/\b(?:light(?:ly)? tan(?:ned)?|sun[- ]kissed|golden)\b/i, 0.34],
  [/\b(?:tan|tanned|bronzed|swarthy|sun-?browned|weathered)\b/i, 0.43],
  [/\b(?:pale|fair|ivory|cream(?:y)?|pallid|white)\b/i, 0.09],
  [/\b(?:light|peach(?:y)?|rosy|beige|pink)\b/i, 0.18],
];

/** Skin undertone from -1 (cool/rosy) through 0 (neutral) to +1 (warm/olive/golden). */
export const UNDERTONE_WORDS: Words<number> = [
  [/\b(?:olive|yellow(?:ish)?|sallow|ochre)\b/i, 0.72],
  [
    /\b(?:warm|golden|honey(?:ed)?|amber|caramel|bronze(?:d)?|sun[- ]kissed|peachy|copper)\b/i,
    0.55,
  ],
  [/\b(?:cool|rosy|pink(?:ish)?|porcelain|alabaster|ruddy|flushed|blush|blue undertone)\b/i, -0.58],
  [/\bneutral\b/i, 0],
];

/** The undertone where the card names none, by group. */
export const GROUP_UNDERTONE: Readonly<Record<FigureGroup, number>> = {
  middleEastern: 0.32,
  asian: 0.36,
  white: -0.08,
  black: 0.14,
};

/** The tone where the card names none, by group. */
export const GROUP_TONE: Readonly<Record<FigureGroup, number>> = {
  middleEastern: 0.38,
  asian: 0.22,
  white: 0.15,
  black: 0.78,
};

/** Skin no human has. The word has to stand by the skin itself, never beside an undertone or veins. */
export const TINT_WORDS: Words<Rgb> = [
  [/\b(?:green|emerald|jade)\b/i, [0.2, 0.42, 0.13]],
  [/\b(?:teal|turquoise|aqua)\b/i, [0.1, 0.42, 0.42]],
  [/\b(?:blue|azure|cobalt|cerulean)\b/i, [0.13, 0.28, 0.6]],
  [/\b(?:purple|violet|lavender|lilac)\b/i, [0.36, 0.2, 0.56]],
  [/\b(?:crimson|scarlet|red)\b/i, [0.6, 0.07, 0.05]],
  [/\b(?:grey|gray|slate|silver)\b/i, [0.34, 0.35, 0.38]],
];

export const EYE_WORDS: Words<Iris> = [
  [/\bhazel\b/i, { inner: [0.2, 0.115, 0.035], outer: [0.105, 0.13, 0.05] }],
  [
    /\b(?:amber|gold(?:en)?|honey|yellow)\b/i,
    { inner: [0.42, 0.22, 0.03], outer: [0.24, 0.115, 0.02] },
  ],
  [
    /\b(?:violet|purple|lavender|amethyst)\b/i,
    { inner: [0.25, 0.15, 0.42], outer: [0.12, 0.06, 0.26] },
  ],
  [/\b(?:red|crimson|scarlet|ruby)\b/i, { inner: [0.5, 0.04, 0.03], outer: [0.24, 0.015, 0.015] }],
  [/\b(?:pink|rose)\b/i, { inner: [0.55, 0.2, 0.26], outer: [0.34, 0.09, 0.14] }],
  [
    /\b(?:ice|icy|pale|light|sky)[- ]?blue\b/i,
    { inner: [0.36, 0.5, 0.62], outer: [0.16, 0.28, 0.42] },
  ],
  [
    /\b(?:blue-?gr[ea]y|gr[ea]y-?blue|steel|stormy)\b/i,
    { inner: [0.26, 0.32, 0.38], outer: [0.12, 0.17, 0.23] },
  ],
  [/\bgr[ea]y-?green|green-?gr[ea]y\b/i, { inner: [0.24, 0.29, 0.2], outer: [0.11, 0.155, 0.11] }],
  [
    /\b(?:blue-?green|green-?blue|teal|turquoise|aqua|sea)\b/i,
    { inner: [0.17, 0.36, 0.34], outer: [0.06, 0.18, 0.2] },
  ],
  [
    /\b(?:blue|sapphire|cobalt|azure|cerulean)\b/i,
    { inner: [0.19, 0.33, 0.5], outer: [0.07, 0.15, 0.31] },
  ],
  [
    /\b(?:green|emerald|jade|moss|olive)\b/i,
    { inner: [0.19, 0.28, 0.09], outer: [0.075, 0.15, 0.06] },
  ],
  [/\b(?:gr[ea]y|silver(?:y)?|slate)\b/i, { inner: [0.31, 0.33, 0.34], outer: [0.15, 0.17, 0.19] }],
  [
    /\b(?:dark brown|deep brown|black|onyx|obsidian|dark|espresso)\b/i,
    { inner: [0.1, 0.044, 0.018], outer: [0.042, 0.018, 0.009] },
  ],
  [
    /\b(?:light brown|caramel|copper)\b/i,
    { inner: [0.29, 0.15, 0.055], outer: [0.15, 0.072, 0.028] },
  ],
  [
    /\b(?:brown|chestnut|chocolate|mahogany)\b/i,
    { inner: [0.16, 0.075, 0.03], outer: [0.075, 0.036, 0.016] },
  ],
];

/** Hair colours in linear light, as light leaves a full head of it. */
export const HAIR_COLOURS: Words<Rgb> = [
  [/\bstrawberry[- ]blonde?\b/i, [0.46, 0.2, 0.085]],
  [
    /\b(?:platinum(?:[- ]blonde?)?|white[- ]blonde?|ice[- ]blonde?|bleach(?:ed)?)\b/i,
    [0.72, 0.62, 0.46],
  ],
  [/\b(?:dirty|dark|sandy|ash(?:en|y)?|dishwater)[- ]blonde?\b/i, [0.24, 0.155, 0.078]],
  [/\b(?:honey|golden)[- ]blonde?\b/i, [0.44, 0.255, 0.085]],
  [/\b(?:blonde?|flaxen|golden|gold|wheat|straw)\b/i, [0.48, 0.32, 0.14]],
  [/\b(?:jet|raven|ink(?:y)?|midnight|pitch)[- ]?(?:black|dark)?\b/i, [0.0065, 0.006, 0.0068]],
  [/\b(?:pink|magenta|rose|fuchsia)\b/i, [0.62, 0.1, 0.24]],
  [/\b(?:purple|violet|lavender|lilac|plum)\b/i, [0.2, 0.055, 0.34]],
  [/\b(?:teal|turquoise|aqua|cyan|mint)\b/i, [0.035, 0.3, 0.3]],
  [/\b(?:blue|navy|azure|cobalt|indigo)\b/i, [0.03, 0.085, 0.36]],
  [/\b(?:green|emerald)\b/i, [0.04, 0.22, 0.06]],
  [/\b(?:salt[- ]and[- ]pepper|greying|graying|grizzled)\b/i, [0.12, 0.115, 0.11]],
  [/\b(?:silver(?:y)?|gr[ea]y|steel|ash(?:en|y)?)\b/i, [0.36, 0.355, 0.35]],
  [/\b(?:white|snow(?:y)?)\b/i, [0.74, 0.72, 0.68]],
  [/\b(?:auburn|mahogany|burgundy|wine)\b/i, [0.105, 0.025, 0.012]],
  [/\b(?:ginger|copper|orange|fiery|carrot)\b/i, [0.36, 0.088, 0.018]],
  [/\b(?:crimson|scarlet|bright red)\b/i, [0.38, 0.018, 0.018]],
  [/\b(?:red|redhead(?:ed)?|russet)\b/i, [0.25, 0.05, 0.016]],
  [/\b(?:light brown|caramel|honey|tawny|mousy)\b/i, [0.15, 0.08, 0.037]],
  [/\b(?:dark brown|deep brown|espresso|brunette|umber|dark)\b/i, [0.026, 0.0135, 0.0075]],
  [/\b(?:chestnut|chocolate)\b/i, [0.062, 0.025, 0.0115]],
  [/\bbrown\b/i, [0.062, 0.031, 0.0155]],
  [/\bblack\b/i, [0.0085, 0.0068, 0.006]],
];

/** A cut that is short at the sides or the nape alone. */
export const SIDES_ONLY =
  /\b(?:shaved|shaven|buzzed|faded|short|cropped|clipped)[- ](?:sides?|nape|back(?: and sides)?|undercut)\b|\b(?:sides?|nape) (?:shaved|shaven|buzzed)\b|\bundercut\b|\bfaded?\b/i;

/** Hair length in metres, along the crown. */
export const HAIR_LENGTHS: Words<number> = [
  [/\b(?:bald|hairless|shaved head|shaven head|no hair)\b/i, 0],
  [/\b(?:shaved|shaven|close-?cropped|military)\b/i, 0.009],
  [/\b(?:floor|ankle|knee|thigh)[- ]length\b/i, 0.98],
  [/\b(?:hip|ass|tailbone)[- ]length\b|\bto (?:her|his|their) hips\b/i, 0.84],
  [
    /\b(?:waist)[- ]length\b|\b(?:to|down to|past) (?:her|his|their|the) waist\b|\bvery long\b/i,
    0.74,
  ],
  [/\b(?:mid-?|lower )back\b/i, 0.62],
  [/\b(?:cropped|short back and sides|very short)\b/i, 0.055],
  [/\b(?:chin|jaw|ear)[- ]length\b/i, 0.25],
  [/\bshoulder(?:[- ]length|-?\s?blades?)?\b/i, 0.36],
  [/\b(?:collarbone|lob|mid(?:dle|um)?[- ]length|medium)\b/i, 0.42],
];

export const CURL_WORDS: Words<number> = [
  [/\b(?:coil|frizzy)\b/i, 0.95],
  [/\b(?:curly|curls|curled)\b/i, 0.68],
  [/\b(?:wav(?:y|es)|tousled)\b/i, 0.36],
  [/\b(?:straight|sleek|silky)\b/i, 0.02],
];

export const TIE_WORDS: Words<HairTie> = [
  [/\b(?:twin ?tails|pigtails|bunches)\b/i, "twintails"],
  [/\b(?:two|twin|double|french|dutch) (?:braids|plaits)\b/i, "braids"],
  [/\b(?:braid(?:ed|s)?|plait(?:ed|s)?)\b/i, "braid"],
  [/\b(?:bun|chignon|top-?knot|up-?do|pinned up|coiled up|french twist)\b/i, "bun"],
  [/\b(?:pony-?tail|tied (?:back|up)|pulled back)\b/i, "ponytail"],
];

/** The adjectives beside a feature, as steps along its measure. */
const more = (words: string, step: number) =>
  [new RegExp(`\\b(?:${words})\\b`, "i"), step] as const;
/** By the noun a clause is about: what its adjectives do to which measures. */
const MEASURES: readonly {
  noun: RegExp;
  traits: readonly { trait: FaceTrait; words: Words<number> }[];
}[] = [
  {
    noun: /\bnose\b/i,
    traits: [
      {
        trait: "noseWidth",
        words: [
          more("wide|broad|flat|large|big", 1.8),
          more("narrow|slim|thin|small|petite|button|delicate|straight|aquiline|dainty|fine", -1.3),
        ],
      },
      {
        trait: "noseLength",
        words: [
          more("long|large|big|aquiline|hooked|prominent|roman|strong", 1.6),
          more("small|short|petite|button|snub|dainty|tiny|cute", -1.5),
        ],
      },
      {
        trait: "noseTilt",
        words: [
          more("upturned|snub|button|turned-up|ski-slope", 1.9),
          more("hooked|aquiline|roman|drooping", -1.6),
        ],
      },
      {
        trait: "noseBridge",
        words: [
          more("high(?:[- ]?bridged)?|prominent|aquiline|roman|strong|ridged", 1.5),
          more("flat|low(?:[- ]?bridged)?|shallow|button", -1.4),
        ],
      },
    ],
  },
  {
    noun: /\b(?:lips?|mouth)\b/i,
    traits: [
      {
        trait: "lips",
        words: [
          more(
            "(?:full|plump|thick|pouty|lush|big|voluptuous|pillowy)(?! (?:upper|lower) lip)",
            1.8,
          ),
          more("(?:thin|narrow|small)(?! (?:upper|lower) lip)", -1.7),
        ],
      },
      {
        trait: "mouthWidth",
        words: [
          more("wide|broad|generous", 1.6),
          more("small|narrow|rosebud|bow-shaped|cupid's bow", -1.3),
        ],
      },
      {
        trait: "lipRatio",
        words: [
          more("heavy lower|full lower|pouty lower", 1.4),
          more("full upper|prominent upper", -1.2),
        ],
      },
    ],
  },
  {
    noun: /\bjaw(?:line)?\b/i,
    traits: [
      {
        trait: "jawWidth",
        words: [
          more("strong|square|wide|broad|heavy|chiselled|chiseled|defined|sharp", 1.6),
          more("soft|narrow|delicate|slim|slender", -1.3),
        ],
      },
    ],
  },
  {
    noun: /\bchin\b/i,
    traits: [
      {
        trait: "chinWidth",
        words: [
          more("pointed|narrow|small|delicate|sharp", -1.7),
          more("wide|square|strong|broad", 1.4),
        ],
      },
      {
        trait: "chinProjection",
        words: [
          more("prominent|jutting|strong|protruding|forward", 1.5),
          more("receding|weak|soft|tucked|small", -1.4),
        ],
      },
    ],
  },
  {
    noun: /\bcheek(?:bones?|s)?\b/i,
    traits: [
      {
        trait: "cheekbones",
        words: [
          more("high|prominent|sharp|pronounced|defined|chiselled|chiseled|wide", 1.7),
          more("round|soft|chubby|full", 0.7),
          more("hollow|flat", -1),
        ],
      },
      {
        trait: "cheekFullness",
        words: [
          more("chubby|plump|full|round|soft|rosy|apple", 1.5),
          more("hollow|gaunt|sunken|lean|sculpted|gaunt", -1.5),
        ],
      },
    ],
  },
  {
    noun: /\bforehead\b/i,
    traits: [
      {
        trait: "foreheadHeight",
        words: [more("high|tall|broad|wide", 1.4), more("low|narrow|short", -1.4)],
      },
    ],
  },
  {
    noun: /\b(?:brow[- ]?ridge|heavy brow)\b/i,
    traits: [
      {
        trait: "browRidge",
        words: [
          more("heavy|prominent|strong|pronounced|thick|deep", 1.5),
          more("soft|smooth|delicate|flat|light", -1.3),
        ],
      },
    ],
  },
  {
    noun: /\b(?:face|features)\b/i,
    traits: [
      {
        trait: "faceWidth",
        words: [
          more("round|wide|broad|square|full", 1.5),
          more("narrow|slim|long|thin|oblong|gaunt|slender", -1.5),
          more("oval", -0.4),
        ],
      },
      {
        trait: "faceLength",
        words: [
          more("long|oblong|narrow|oval|rectang(?:le|ular)", 1),
          more("round|short|heart", -1),
        ],
      },
      {
        trait: "jawWidth",
        words: [
          more("square|angular|rectang(?:le|ular)|pear", 1.7),
          more("heart|triangular|oval|delicate|diamond|v[- ]shaped", -1.2),
          more("round", 0.5),
        ],
      },
      {
        trait: "chinWidth",
        words: [
          more("heart|triangular|diamond|v[- ]shaped", -1.7),
          more("square|rectang(?:le|ular)", 1.4),
        ],
      },
      { trait: "cheekbones", words: [more("heart|angular|sharp|diamond|sculpted", 1.2)] },
      {
        trait: "cheekFullness",
        words: [more("chubby|plump|cherubic", 1.3), more("gaunt|hollow", -1.4)],
      },
    ],
  },
  {
    noun: /\beyes?\b/i,
    traits: [
      {
        trait: "eyeSize",
        words: [
          more("large|big|wide(?![- ]set)|round|doe", 1.7),
          more("small|narrow(?![- ]set)|sleepy", -1.4),
        ],
      },
      {
        trait: "eyeTilt",
        words: [
          more("downturned|droopy|sad", -1.6),
          more("almond(?:-shaped)?|upturned|cat-?like|slanted|fox|feline", 1.4),
        ],
      },
      {
        trait: "eyeSpacing",
        words: [
          more("wide[- ]?set|widely[- ]?spaced|far[- ]?apart", 1.5),
          more("close[- ]?set|closely[- ]?spaced|narrow[- ]?set", -1.5),
        ],
      },
      {
        trait: "eyeDepth",
        words: [
          more("deep[- ]?set|sunken|recessed|heavy[- ]?lidded", 1.5),
          more("prominent|protruding|shallow", -1.4),
        ],
      },
    ],
  },
];

function detail(trait: FaceTrait, high: string, low?: string, strength = 1.45) {
  return {
    trait,
    words: low ? [more(high, strength), more(low, -strength)] : [more(high, strength)],
  };
}

/** The local reader and the appearance-block reader share the same descriptors. */
export const FACE_WORDS: typeof MEASURES = [
  ...MEASURES,
  {
    noun: /\b(?:skull|head)\b/i,
    traits: [
      detail("skullWidth", "wide|broad", "narrow"),
      detail("skullDepth", "long|deep", "short|flat"),
    ],
  },
  {
    noun: /\bforehead\b/i,
    traits: [detail("foreheadSlope", "sloping|receding|slanted", "vertical|straight")],
  },
  { noun: /\btemples?\b/i, traits: [detail("hollowTemples", "sunken|hollow", "full|round")] },
  {
    noun: /\bmid[- ]?face\b/i,
    traits: [detail("midfaceLength", "long|elongated", "short|compact")],
  },
  {
    noun: /\b(?:eyes?|(?:eye|mono)?lids?)\b/i,
    traits: [
      detail("hooding", "hooded|heavy[- ]?lidded|overhanging", "unhooded|exposed"),
      detail("eyeWidth", "wide(?![- ]?set)|elongated", "narrow(?![- ]?set)|short"),
      detail("almond", "almond(?:[- ]shaped)?|feline|cat[- ]?like", "round|doe"),
      detail("innerFold", "epicanthic|monolids?|single[- ]lidded"),
      detail("lidCrease", "high crease|double[- ]?lidded", "low crease|monolids?"),
      detail("lowerLid", "baggy|puffy|bags", "taut"),
      detail("underEye", "dark circles|shadows|sunken"),
      detail("lidBalance", "higher left|drooping right", "higher right|drooping left"),
    ],
  },
  {
    noun: /\b(?:eye)?lashes\b/i,
    traits: [detail("lashLength", "long|sweeping|lush", "short|sparse")],
  },
  {
    noun: /\b(?:eye)?brows?\b/i,
    traits: [
      detail("browThickness", "thick|bushy|broad|heavy", "thin|fine|pencil[- ]thin"),
      detail("browDensity", "dense|bushy|full|dark|bold", "sparse|wispy|faint"),
      detail("browArch", "arched|angular|curved|sweeping", "straight|flat"),
      detail("browHeight", "high|raised", "low|lowered"),
      detail("browGap", "wide[- ]set|far apart", "close[- ]set|joined|meeting"),
      detail("browTail", "upswept|upturned", "downturned|drooping"),
      detail("browBalance", "raised left|higher left", "raised right|higher right"),
    ],
  },
  {
    noun: /\b(?:nose|nasal|nostrils?)\b/i,
    traits: [
      detail("noseBend", "crooked|broken|bent|leftward|deviated", "rightward"),
      detail("noseCurve", "convex|aquiline|hooked|roman|hump", "concave|scooped|ski[- ]slope"),
      detail("noseProjection", "projecting|prominent|protruding", "flat|recessed"),
      detail("noseRoot", "deep root|deep nasal root", "shallow root"),
      detail(
        "tipWidth",
        "bulbous|round[- ]tipped|broad tip|fleshy",
        "pointed|pinched|sharp|sharp[- ]tipped",
      ),
      detail("nostrilTilt", "upturned|flared", "downturned|drooping"),
      detail("wingThickness", "flared|fleshy|thick", "pinched|thin"),
    ],
  },
  {
    noun: /\b(?:cheeks?|cheekbones?|dimples?)\b/i,
    traits: [
      detail("malarHeight", "high|raised", "low"),
      detail("malarDepth", "projecting|prominent|sharp", "flat|shallow"),
      detail("dimples", "dimples?|dimpled"),
      detail("flush", "rosy|flushed|ruddy", "pale|ashen"),
    ],
  },
  {
    noun: /\b(?:lips?|mouth|smile|cupid['’]s bow)\b/i,
    traits: [
      detail("lipProjection", "pouty|pouting|protruding", "recessed|inverted"),
      detail("upperLip", "full upper|plump upper|thick upper", "thin upper|narrow upper"),
      detail("lowerLip", "full lower|plump lower|thick lower", "thin lower|narrow lower"),
      detail("cupidsBow", "cupid['’]s bow|heart[- ]shaped|bow[- ]shaped", "flat|straight"),
      detail("mouthCorners", "upturned|smiling|cheerful", "downturned|frowning|sad"),
      detail("smileBalance", "wry|crooked|asymmetric|lopsided|left smirk", "right smirk"),
      detail("lipColour", "red|rose|rosy|pink|crimson|dark", "pale|light|colourless"),
      detail("lipContrast", "two[- ]tone|darker upper|dark upper", "evenly pigmented"),
    ],
  },
  {
    noun: /\bphiltrum\b/i,
    traits: [
      detail("philtrumLength", "long", "short"),
      detail("philtrumDepth", "deep|pronounced", "shallow|flat"),
    ],
  },
  {
    noun: /\b(?:teeth|incisors?)\b/i,
    traits: [
      detail("toothSize", "big|large|long", "small|short"),
      detail("toothGap", "gap|gapped|spaced"),
    ],
  },
  {
    noun: /\b(?:face|features|jaw(?:line)?)\b/i,
    traits: [
      detail("definition", "defined|chiseled|chiselled|sharp|angular|sculpted", "soft|round"),
    ],
  },
  {
    noun: /\bjaw(?:line)?\b/i,
    traits: [
      detail("jawAngle", "angular|square|sharp", "sloping|round"),
      detail("ramus", "tall|long", "short"),
    ],
  },
  {
    noun: /\bchin\b/i,
    traits: [
      detail("chinCleft", "cleft|dimpled|split"),
      detail("chinHeight", "long|tall", "short|small"),
    ],
  },
  {
    noun: /\bears?\b/i,
    traits: [
      detail("earHeight", "large|long|tall", "small|tiny"),
      detail("earProjection", "prominent|sticking out|protruding", "flat|close"),
      detail("earTilt", "tilted|slanted", "upright"),
    ],
  },
  {
    noun: /\b(?:ear)?lobes?\b/i,
    traits: [
      detail("earlobe", "large|long|pendulous", "small|short"),
      detail("lobeAttachment", "attached|fused", "free|detached"),
    ],
  },
  { noun: /\bhairline\b/i, traits: [detail("hairline", "receding|high", "low")] },
  {
    noun: /\b(?:face|cheeks?|skin|forehead)\b/i,
    traits: [
      detail("lines", "wrinkled|lined|weathered|creased", "smooth|unlined"),
      detail("blemishes", "acne|blemishes|blemished|pimples", "clear|unblemished"),
      detail("skinGrain", "rough|coarse|large pores|prominent pores", "silky|smooth|poreless"),
      detail("sheen", "oily|glossy|dewy|shiny", "dry|matte"),
    ],
  },
];
