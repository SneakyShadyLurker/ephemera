import { castFieldLimit } from "../cast/limits.ts";
import type { CastAnchor, CastSheetEntry } from "../cast/register.ts";
import { taggedCardKind } from "../creator/saved-art-source.ts";
import { HAIR_STYLES, hairDetails } from "./hair.ts";
import { groupBreastModifiers, isBreastShape, vulvaContinuation } from "./intimate.ts";
import { HAIR_ACCENT, withoutWornColours } from "./pigment.ts";
import {
  attachedNipple,
  BUILD_WORDS,
  BUST_NOUN_SRC,
  bodyTerms,
  breastDegrees,
  bustInWords,
  CURL_WORDS,
  EYE_WORDS,
  FACE_WORDS,
  firstOf,
  HAIR_COLOURS,
  HAIR_LENGTHS,
  hasSeatSize,
  PART_WORDS,
  SEAT_FULL,
  SEAT_MODIFIER,
  SEAT_NOUN,
  SEAT_VERY_FULL,
  SEAT_WORD,
  SEAT_WORDS,
  seatDegrees,
  TIE_WORDS,
  TINT_WORDS,
  TONE_WORDS,
  UNDERTONE_WORDS,
} from "./words.ts";

/** A single complete, unambiguous description. Never assign one person's text to a group. */
export function figureCardAppearance(
  card: { tags: readonly string[]; description: string },
  entries: readonly Pick<CastSheetEntry, "role">[],
): string {
  if (
    taggedCardKind(card.tags) !== "subject" ||
    card.tags.some((tag) => {
      const kind = taggedCardKind([tag]);
      return kind !== null && kind !== "subject";
    }) ||
    entries.length !== 1 ||
    entries[0]?.role !== "principal"
  )
    return "";
  const tags = card.description.matchAll(/<\/?appearance\s*>/gi);
  const open = tags.next().value;
  const close = tags.next().value;
  if (!open || !close || open[0][1] === "/" || close[0][1] !== "/" || !tags.next().done) return "";
  return card.description.slice(open.index + open[0].length, close.index).trim();
}

// A past fit or target can govern a whole list ("used to have a 70 cm
// waist and 95 cm hips"). An independent present predicate starts over.
const beforeTrait = (text: string, at: number) =>
  text
    .slice(Math.max(0, at - 200), at)
    .split(
      /[;!?\r\n]|\.(?!\d)|\b(?:but|now|currently|instead|today|presently|these days|however)\b|(?:,|\band\b)\s*(?=(?:(?:she|he|they)\s+)?(?:has|have|is|are|wears?|wearing|puts? on|applies|applied|weighs|stands|measures)\b)/i,
    )
    .at(-1) ?? "";
const PAST_OR_PLANNED =
  /\b(?:used to|no longer|previous(?:ly)?|former(?:ly)?|once (?:had|weighed|wore)|target|goal|ideal|desired|wants?|plans?|planning|considering|hopes?|wishes?|aims?|before (?:surgery|pregnancy|augmentation))\b/i;

// A single negated adjective ("not a wide waist, broad hips") is local.
export function noncurrent(text: string, at: number): boolean {
  const clause = beforeTrait(text, at);
  return (
    PAST_OR_PLANNED.test(clause) ||
    /\b(?:(?:does|did|do|is|was|were|has|have)n['’]t|(?:does|did|do|has|have|was|were) not|never)\b|\b(?:waist|hips?|chest|bust|weight|size|measurements?) (?:was|were)\b/i.test(
      clause,
    ) ||
    /\bnot\b[^,]*$|\b(?:was|were|wore|weighed|no)\s+(?:an?\s+)?$/i.test(clause) ||
    /^\d+(?:[.,]\d+)?\s*(?:cm|kg|inches|lb|[a-z]{1,2})(?:\s+(?:waist|hips?|bust|chest))?\s+(?:is|was) (?:her |his |their )?(?:goal|target)\b/i.test(
      text.slice(at, at + 60),
    )
  );
}

export const REMOVED =
  /\b(?:no(?: longer)?|not wearing|without|removed|took off|taken off|takes off|washed off|wiped off)\b/i;

/** A removal clears a previous look. A plan or a past look changes nothing. */
export function wearingNow(text: string, at: number) {
  const before = beforeTrait(text, at);
  if (
    /\b(?:might|could|would|will|wants?|plans?|planning|considering|hopes?|wishes?|used to|previously|formerly)\b/i.test(
      before,
    )
  )
    return;
  if (REMOVED.test(before)) return "remove";
  if (!noncurrent(text, at)) return "wear";
}

const NIPPLE_APPEARANCE_NOUN =
  /^(?:nipples?|nips?|areolas?|areolae|(?:montgomery(?:['’]s)?|areolar)\s+(?:glands?|tubercles?|bumps?))$/i;

export function isNippleAppearanceNoun(noun: string): boolean {
  return NIPPLE_APPEARANCE_NOUN.test(noun);
}

const NIPPLE_CUE_MOD =
  /^(?:classic|normal|regular|typical|standard|petite|tiny|small|delicate|dainty|little|button|dime|dime-sized|narrow|puffy|puffed|swollen|domed|pillowy|mounded|plump|raised|poofy|prominent|long|protruding|tall|perky|erect|hard|pronounced|projecting|elongated|pert|stiff|jutting|pebble-hard|pencil-eraser|broad|bulbous|mushroom|thick|stubby|wide-based|stout|chunky|wide|fat|large|big|generous|conical|pointed|pointy|tapered|cone-shaped|bullet-shaped|flat|flush|low-profile|barely-raised|inverted|recessed|inward|retractile|dimpled|innie|sunken|indented|grade-i|grade-ii|grade-iii|bumpy|pebbled|textured|crinkled|wrinkled|ridged|smooth|sleek|unblemished|saucer|silver-dollar|dinner-plate|expansive|huge|oversized|crisp|sharp|defined|distinct|neat|feathered|blended|blurred|soft-edged|mottled|faded|firm|taut|tight|resilient|soft|supple|yielding|squishy|tender|asymmetric|asymmetrical|uneven|visible|noticeable|extra|pink|rosy|rose|mauve|berry|plum|peach|peachy|coral|blush|brown|tan|caramel|cinnamon|tawny|honey|chocolate|mocha|cocoa|espresso|ebony|black|dark)$/;
const NIPPLE_SHADE = /^(?:pale|baby|light|soft|shell|dusty|dark|deep)$/;
const NIPPLE_DEGREE =
  /^(?:deeply|permanently|severely|fully|strongly|mildly|partially|gently|softly)$/;

const NOUNS = {
  build:
    /\b(?:build|frame|physique|figure|silhouette|body(?![- ](?:fat|hair|art|paint|language|weight|temperature|mass|piercings?)\b)|woman|man|person|shoulders|waist|hips|thighs|legs|torso|arms|belly|tummy|stomach|abdomen|midriff|abs)\b/i,
  ass: SEAT_NOUN,
  breasts: new RegExp(
    `\\b(?:(?:(?:breast|silicone|saline) )?implants?|${BUST_NOUN_SRC}|(?:montgomery(?:['’]s)?|areolar)\\s+(?:glands?|tubercles?|bumps?)|nipples?|nips?|areolas?|areolae)\\b`,
    "i",
  ),
  face: /\b(?:face|features|nose|lips?|mouth|chin|jaw(?:line)?|cheek(?:bones?|s)?|forehead|(?:eye)?brows?|eyelids?|lashes|temples?|ears?|earlobes?|nostrils?|philtrum|hairline|dimples?|skull|teeth)\b/i,
  eyes: /\b(?:eyes?|iris(?:es)?)\b/i,
  skin: /\b(?:skin|complexion)\b/i,
  hair: /\bhair\b/i,
};
type Field = keyof typeof NOUNS;
const fieldOf = (noun: string) =>
  (Object.keys(NOUNS) as Field[]).find((key) => NOUNS[key].test(noun));
const FEATURES = new RegExp(
  Object.values(NOUNS)
    .map((re) => re.source)
    .join("|"),
  "gi",
);
const WHOLE = /^(?:build|frame|physique|figure|silhouette|body|woman|man|person)$/i;
const NEGATIVE = /^(?:not|no|never|neither|nor|without|hardly)$/i;
const DEGREE =
  /^(?:very|slightly|somewhat|fairly|extremely|remarkably|strikingly|particularly|overly|quite|rather)$/i;
const PAIRED = /^(?:a|an|and|or)$/;
const FEATURE = new RegExp(`(?:${FEATURES.source})(?!-length\\b)`, "i");
const HAIR_END =
  /\b(?:to|past|reaches|reaching|skims|brushing|brushes|grazes|grazing)\s+(?:(?:just|below|above|past|down|her|his|their|the)\s+){0,3}(ears?|jaw|chin|shoulders?|waist|hips?|thighs?|knees?|ankles?)\b/;
// Negation must govern the mark itself. "Never had freckles" rules them
// out, while "never hides her freckles" describes a visible feature.
const DENIED_MARK =
  /\b(?:no|not|never|neither|nor|without|lacks?|free of|devoid of|(?:does|do|did|is|has|have)(?:n['’]t| not))\b(?:[ \t]+(?:ha(?:s|ve|d)|shows?|bears?|gets?|develops?))?(?:[ \t]+(?:an?|the|any|single|visible|facial|other|obvious|noticeable|small|large|tiny|dark|light|faint|prominent|signs? of|trace of|hint of)){0,4}[ \t]+$/i;
const ACCESSORY =
  /\b(?:rings?|studs?|piercings?|barbells?|shields?|clamps?|pasties|covers?|tattoos?|chains?|belts?|jewell?ery|hoops?|earrings?)\b/;
const WORN_ON_FEATURE = new RegExp(String.raw`^(?:[^\S\r\n]|-)+${ACCESSORY.source}`);
export const FACE_ITEM = new RegExp(
  String.raw`${ACCESSORY.source}|\b(?:(?:eye|sun)?glasses|spectacles|frames|framed by|goggles|mask|pendants?|necklace|beard|stubble|goatee|mou?stache|hair|bangs|fringe)\b`,
  "i",
);
export const SKIN_MARK_NOUN =
  /\b(?:scars?|moles?|beauty[- ](?:spots?|marks?)|spots?|birthmarks?|acne|pimples?|blemish(?:es)?|freckles?)\b/i;
const SKIN_MARK = new RegExp(
  String.raw`${SKIN_MARK_NOUN.source}|\b(?:scarred|blemished|freckled)\b`,
  "gi",
);
const NEXT_MARK =
  /^[ \t]*(?:(,)[ \t]*|,?[ \t]*(?:and|or|nor)[ \t]+)(?:(?:any|visible|facial|other|obvious|noticeable|small|large|dark|prominent|signs? of)[ \t]+)*$/i;

/** Strip denied skin marks before splitting a description into features.
 * Only a closing conjunction makes preceding commas part of a denial.
 * Walk back once so even a long list on an imported card stays linear. */
export function withoutDeniedMarks(text: string): string {
  const marks = [...text.matchAll(SKIN_MARK)];
  let word = marks.pop();
  if (!word) return text;
  const joined = new Set<number>();
  let list = false;
  for (const before of marks.reverse()) {
    const next = NEXT_MARK.exec(text.slice(before.index + before[0].length, word.index));
    // "No scars, moles or spots" is a list. "No scars, freckled, rosy
    // cheeks" and "no scars, small mole" start a new description.
    list = !!next && (!next[1] || (list && !/ed$/i.test(word[0])));
    if (list) joined.add(word.index);
    word = before;
  }
  let end = 0;
  let denied = false;
  return text.replace(SKIN_MARK, (word: string, start: number) => {
    const gap = text.slice(end, start);
    end = start + word.length;
    denied =
      DENIED_MARK.test(gap) ||
      PAST_OR_PLANNED.test(beforeTrait(text, start)) ||
      (denied && joined.has(start));
    return denied || /^[- ]free\b/i.test(text.slice(end, end + 6)) ? " " : word;
  });
}
const SHADE = /^(?:pale|light|icy|deep|bright|rich|strawberry|sandy|dirty|dyed|naturally)$/;

/** Reuse the sculptor's vocabulary. Only recognized modifiers, attached to
 * their noun, may fill in gaps in a cast field. Never copy a line of prose. */
const CUT_WORDS = new Set(HAIR_STYLES.flatMap((name) => name.toLowerCase().split(" ")));
const namedTie = new RegExp(
  String.raw`\b(${HAIR_STYLES.filter((name) => / (ponytail|bun|braid)$/.test(name)).join("|")}|(?:low |loose )?bun|pony-?tail|braid) hair$`,
  "i",
);

function describes(field: Field, noun: string, word: string): boolean {
  switch (field) {
    case "build":
      if (
        noun === "legs" &&
        /^(?:lean|slim|slender|strong|thin|toned|thick|muscular|shapely)$/.test(word)
      )
        return true;
      if (noun === "torso" && firstOf(word, BUILD_WORDS) !== undefined) return true;
      return WHOLE.test(noun)
        ? firstOf(`${word} ${noun}`, BUILD_WORDS) !== undefined
        : firstOf(`${word} ${noun}`, PART_WORDS) !== undefined;
    case "ass":
      return SEAT_MODIFIER.test(word);
    case "breasts":
      if (NIPPLE_APPEARANCE_NOUN.test(noun)) return NIPPLE_CUE_MOD.test(word);
      return (
        bustInWords(word) !== undefined ||
        isBreastShape(word) ||
        /^(?:natural(?:ly|-looking)?|anatomic(?:al)?|(?:high|low)-profile|mild(?:ly)?|gently|firm|soft|fake|cute|full|upper|lower|slope|spaced|widely|closely|set|apart|far|close|wide|east|west|tear|drop|torpedo|shaped|like|low|high|upward|outward|pointing|facing|heavy|based|broad|narrow)$/.test(
          word,
        )
      );
    case "eyes":
      if (firstOf(word, EYE_WORDS) || /^(?:rims?|rings?|outer|inner|centre|center)$/.test(word))
        return true;
      return describesFace(noun, word);
    case "face":
      return describesFace(noun, word);
    case "skin":
      return (
        firstOf(word, TONE_WORDS) !== undefined ||
        firstOf(word, UNDERTONE_WORDS) !== undefined ||
        firstOf(word, TINT_WORDS) !== undefined ||
        word === "freckled"
      );
    case "hair":
      return (
        CUT_WORDS.has(word) ||
        HAIR_ACCENT.test(word) ||
        /^(?:blunt|slicked|coarse|wiry|wispy|oily|greasy|oiled|static|frizzy|flyaways?|wet|damp|soaked|windswept|windblown|breezy|roots?|split-dyed?|long|short|bobbed|bob|layered|thick|thin|fine|dense|smooth|glossy|shaggy|shiny|soft|loose|messy|pixie)$/.test(
          word,
        ) ||
        firstOf(word, HAIR_COLOURS) !== undefined ||
        firstOf(word, HAIR_LENGTHS) !== undefined ||
        firstOf(word, CURL_WORDS) !== undefined ||
        firstOf(word, TIE_WORDS) !== undefined
      );
  }
}

/** A comma before a conjunction separates the same two adjectives once. */
export const faceList = (text: string) => text.replace(/,[ \t]*(?=(?:and|but)\b)/gi, " ");

/** Detached adjectives can share a noun. Require each whole word to
 * describe it, so "long-haired" cannot supply a nose length. */
export function faceModifier(subject: string, text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/^(?:a little|an?)\s+/, "")
    .replace(/\s+(shaped|bridged|set)\b/g, "-$1")
    .split(/\s+/)
    .filter((word) => !DEGREE.test(word));
  return words.length > 0 && words.every((word) => describesFace(subject, word, true));
}

export function describesFace(noun: string, word: string, whole = false): boolean {
  const matches = (pattern: RegExp) => {
    if (!whole) return pattern.test(word);
    const match = pattern.exec(word)?.[0];
    return match !== undefined && (match === word || word === `${match}-shaped`);
  };
  return FACE_WORDS.some(
    (feature) =>
      feature.noun.test(noun) &&
      feature.traits.some((trait) => trait.words.some(([pattern]) => matches(pattern))),
  );
}

interface AppearanceCue {
  field: Field;
  noun: string;
  phrase: string;
}

/** A partial colour match must not bring an unrelated hyphenated suffix into canon. */
function compound(field: Field, noun: string, word: string) {
  return (
    (field === "face" && faceModifier(noun, word)) ||
    (field === "ass" && SEAT_WORD.test(word)) ||
    (field === "hair" && CUT_WORDS.has(word)) ||
    (field === "breasts" &&
      (isBreastShape(word) ||
        /^(?:high-profile|natural-looking|itty-bitty|teeny-tiny)$/.test(word))) ||
    /^(?:(?:bell|pear|apple|oval|spoon|triangle|rectangle|diamond|heart|almond|v|cone|bullet)-shaped|inverted-triangle|(?:top|bottom)-hourglass|(?:close|deep|wide|narrow)-set|nipped-in|high-bridged|heavy-lidded|sun-kissed|dime-sized|silver-dollar|dinner-plate|low-profile|wide-based|soft-edged|barely-raised|pebble-hard|pencil-eraser|grade-i{1,3})$/.test(
      word,
    ) ||
    HAIR_LENGTHS.some(([pattern]) => pattern.exec(word)?.[0] === word) ||
    word.split("-").every((part) => SHADE.test(part) || describes(field, noun, part))
  );
}

/** Hair can end at another landmark. Keep that landmark in the hair
 * phrase and stop at any intervening subject, e.g. a belt at the waist. */
const colourIntro = new RegExp(
  String.raw`\b(?:with|has|fad(?:es|ing) (?:in)?to) (?:an? )?(?=(?:[a-z-]+ ){0,3}${HAIR_ACCENT.source})`,
  "g",
);
function hairModifiers(tail: string): string {
  const clean = tail
    .replace(/^now /, "")
    .replace(/\bwind and rain\b/g, "windswept wet")
    .replace(colourIntro, "")
    .replace(
      /\bfad(?:es|ing) (?:in)?to ((?:(?:light|dark|pale|strawberry|honey|platinum|ice|ash|golden|dirty) )?[a-z-]+)\b/g,
      (phrase, tone: string) => (firstOf(tone, HAIR_COLOURS) ? `${tone} tips` : phrase),
    )
    .replace(/\band (?:a )?(?=(?:blunt )?(?:bangs|fringe)\b)/g, "")
    .replace(
      /\b(?:cut|worn|tied|pulled|gathered|swept|pinned)(?: back| up)? (?:in|into) (?:an? )?/g,
      "",
    )
    .replace(/^(?:falls?|hangs?|flows?|cascades?|tumbles?) (?:in )?/, "")
    .replace(/^(?:in |into )?(?:an? )?/, "");
  const end = HAIR_END.exec(clean);
  if (!end?.[1]) return clean;
  const before = clean.slice(0, end.index);
  if (
    before
      .split(/[, \t]+/)
      .some(
        (word) =>
          word &&
          !SHADE.test(word) &&
          !DEGREE.test(word) &&
          !PAIRED.test(word) &&
          !/^(?:falls?|hangs?|flows?|cascades?|tumbles?|down|in|that)$/.test(word) &&
          !describes("hair", "hair", word),
      )
  )
    return clean;
  return `${end[1].replace(/s$/, "")}-length ${before}`;
}

// Short descriptions can be complete without a noun ("She is tall and
// waifish"). Accept only a whole list of known descriptors at the start
// of a sentence. Never treat "thick hair" or "slim arms" as body mass.
function standaloneBuild(clause: string, besideSeat = false): string | undefined {
  const head = clause
    .trimStart()
    .slice(0, 100)
    .replace(/\bwith\b.*$/, "")
    .replace(/^(?:she is|he is|they are|she['’]s|he['’]s)\s+/, "")
    .replace(/,\s*$/, "")
    .trim();
  if (!head || head.length > 65) return undefined;
  const words = head.split(/(?:\s*,\s*|\s+(?:and|but)\s+|\s+)/).filter(Boolean);
  if (
    !words.every(
      (word) =>
        DEGREE.test(word) ||
        (/^[a-z]+(?:-[a-z]+)?$/.test(word) &&
          (!word.includes("-") || compound("build", "build", word)) &&
          describes("build", "build", word)),
    )
  )
    return undefined;
  if (
    !words.some(
      (word) =>
        firstOf(word, BUILD_WORDS)?.hips !== undefined ||
        (besideSeat && frameItem(word)) ||
        /^(?:tall|short|lanky|slim|lean|slender|athletic|lithe|wiry|muscular|toned|waif(?:ish|[-]?like)?|skinny|thin|willowy|petite|stocky|burly|curvy|curvaceous|plump|overweight|obese|stout|portly|hefty|corpulent|heavy|chunky|beefy|bulky|tubby|frail|underweight|skeletal)$/.test(
          word,
        ),
    )
  )
    return undefined;
  return words.join(" ");
}

// A bare list can name stature, build and regional shape in succession.
// In the absence of an explicit subject, leave size and softness with
// the noun ("slim, plump, round buttocks").
function frameItem(item: string, stated = false) {
  const words = item
    .trim()
    .split(/\s+(?:and\s+)?/i)
    .filter((word) => !DEGREE.test(word));
  return (
    words.length > 0 &&
    words.every(
      (word) =>
        firstOf(word, BUILD_WORDS) !== undefined &&
        (stated || !(SEAT_FULL.test(word) || /^(?:small|soft|firm|shapely)$/i.test(word))),
    )
  );
}

function seatPrefix(before: string) {
  let start = before.length;
  for (let i = 0; i < 6; i++) {
    const m = /\b([a-z]+(?:-[a-z]+)?),?[ \t]+$/i.exec(before.slice(0, start));
    if (!m?.[1] || !(SEAT_WORD.test(m[1]) || DEGREE.test(m[1]) || /^and$/i.test(m[1]))) break;
    start = m.index;
  }
  // A conjunction at the edge belongs to the preceding list, as in
  // "tall and slim, big butt".
  let prefix = before.slice(start).replace(/^and[ \t]+/i, "");
  const intro = before.slice(0, before.length - prefix.length);
  if (/\b(?:with|an?|their|his|her|has|have|having|features?|sports?)\s+$/i.test(intro))
    return prefix;
  let statedBuild = /\b(?:is|are|(?:she|he)['’]s)\s+$/i.test(intro);
  while (prefix.includes(",")) {
    const comma = prefix.indexOf(",");
    if (!frameItem(prefix.slice(0, comma), statedBuild)) break;
    prefix = prefix.slice(comma + 1).trimStart();
    // Only the first item directly follows "is". Preserve later frame
    // words but let "plump, round buttocks" stay together.
    statedBuild = false;
  }
  return prefix;
}

// "Small, perky breasts" and "small and narrow waist" each start a new
// phrase. Use the next noun's own vocabulary to recognise its whole list.
function modifiesNextFeature(text: string): boolean {
  const next = FEATURE.exec(text);
  if (!next) return false;
  const before = text.slice(0, next.index).trim();
  if (!before) return true;
  // A conjunction closing a list before a comma ends that group.
  if (/[;.!?\n]|\band\b[^,]*,/i.test(before)) return false;
  const noun = next[0].toLowerCase();
  const field = fieldOf(noun);
  if (!field) return false;
  return before
    .toLowerCase()
    .split(/[, \t]+/)
    .every((word) => word === "and" || DEGREE.test(word) || describes(field, noun, word));
}

// The first modifier after a copula belongs to the seat. Check subsequent
// groups before consuming any of their words.
function seatSuffix(after: string) {
  const intro = /^(?::\s*|[ \t]+)(?:(?:is|are|looks?|sits?|runs?)\s+)?(?:an?\s+)?/i.exec(after);
  if (!intro) return "";
  let end = 0;
  let at = intro[0].length;
  let separator = "";
  for (let i = 0; i < 6; i++) {
    if (i === 0 || separator.trim()) {
      const [item = ""] = after.slice(at).split(/[,;.!?\n]|\b(?:and|but|with|for|on|in)\b/i, 1);
      if (FEATURE.test(item)) break;
      if (separator.trim() === ",") {
        if (modifiesNextFeature(after.slice(at))) break;
        // A trailing "petite" can describe the person after "big".
        // Inside "small, petite, and round" it stays with the seat.
        const prior = after.slice(0, end);
        if (
          hasSeatSize(item) &&
          frameItem(item) &&
          (SEAT_FULL.test(prior) || SEAT_VERY_FULL.test(prior)) &&
          !/^(?:,|\band\b)/i.test(after.slice(at + item.length))
        )
          break;
      }
    }
    // Keep source offsets for the build reader, including coordinated
    // degrees such as "round and a little plump".
    const token = /^(?:a[ \t]+little[ \t]+)?([a-z-]+)\b/i.exec(after.slice(at));
    const next = token?.[1];
    if (!token || !next || !(SEAT_WORD.test(next) || DEGREE.test(next))) break;
    at += token[0].length;
    if (!DEGREE.test(next)) end = at;
    separator = /^(?:,[ \t]*|[ \t]+)(?:and[ \t]+)?/i.exec(after.slice(at))?.[0] ?? "";
    if (!separator) break;
    at += separator.length;
  }
  return after.slice(0, end);
}

const SEAT_FEATURE = new RegExp(SEAT_NOUN.source, "gi");

/** Leave the frame and adjacent parts for the build reader. */
export function withoutSeatDescriptions(text: string): string {
  let result = "";
  let start = 0;
  for (const match of text.matchAll(SEAT_FEATURE)) {
    const prefix = seatPrefix(text.slice(Math.max(start, match.index - 85), match.index));
    result += `${text.slice(start, match.index - prefix.length)} `;
    const end = match.index + match[0].length;
    start = end + seatSuffix(text.slice(end, end + 85)).length;
  }
  return result + text.slice(start);
}

/** Read both "narrow shoulders" and "shoulders are narrow". Stop at a new
 * clause or an unrelated modifier, especially "slim waist, broad hips".
 * Bounded windows keep long imported cards linear in the number of words. */
export function appearanceCues(source: string): AppearanceCue[] {
  const text = bodyTerms(withoutWornColours(withoutDeniedMarks(source)))
    .toLowerCase()
    .replace(
      /\b(heart|almond|pear|apple|oval|spoon|triangle|rectangle|bell|diamond|cone|bullet|v) shaped\b/g,
      "$1-shaped",
    )
    // A named style can be the only reference to hair in a sentence.
    .replace(
      /\b(?:has|wears|sports) (?:an? )?(?:[a-z-]+ ){0,4}(?:pony-?tail|pigtails|cornrows|dreadlocks|braids?|buns?|bob|pixie|mullet|crop|cut|mohawk)\b(?! hair|[- ]top\b)/g,
      (phrase) =>
        /\bhair\b/.test(phrase) || (/\b(?:crop|cut)$/.test(phrase) && !hairDetails(phrase).style)
          ? phrase
          : `${phrase} hair`,
    )
    // "Her left eye is blue and her right is green" names both irises.
    .replace(
      /\b((?:left|right) (?:eye|iris) [a-z -]{1,36}?) (?:and|while|but) (?:her|his|their) (left|right) is\b/g,
      "$1, $2 eye is",
    )
    .replace(
      /\b(one (?:[a-z-]+ ){0,3}(?:eye|iris)(?: is [a-z -]{1,28}?)?)(?:, |,? and )(?:the )?other(?: (?:eye|iris))?(?: is)? /g,
      "$1, one eye is ",
    )
    .replace(/\b([a-z]+)-tipped\b/g, (phrase, tone: string) =>
      firstOf(tone, HAIR_COLOURS) ? `${tone} tips` : phrase,
    )
    .replace(/\b(wide|close|deep|narrow) set\b/g, "$1-set")
    .replace(/\bhigh profile\b/g, "high-profile")
    .replace(/\bitty bitty\b/g, "itty-bitty")
    .replace(/\bdime sized\b/g, "dime-sized")
    .replace(/\bsilver dollar\b/g, "silver-dollar")
    .replace(/\bdinner plate\b/g, "dinner-plate")
    .replace(/\blow profile\b/g, "low-profile")
    .replace(/\bwide based\b/g, "wide-based")
    .replace(
      /\bsoft(?:\s+(?:at|around|along)\s+(?:the\s+|their\s+)?(?:edges?|borders?|margins?|rims?)|[- ]?(?:edged?|edges|borders?))\b/g,
      "soft-edged",
    )
    .replace(/\bbarely raised\b/g, "barely-raised")
    .replace(/\bpebble hard\b/g, "pebble-hard")
    .replace(/\bpencil eraser\b/g, "pencil-eraser")
    .replace(/\bgrade[- ]?(?:3|iii)\b/g, "grade-iii")
    .replace(/\bgrade[- ]?(?:2|ii)\b/g, "grade-ii")
    .replace(/\bgrade[- ]?(?:1|i)\b/g, "grade-i")
    .replace(
      /\b(nipples?|nips?|inverted|recessed|sunken|indented)\s*\(\s*(grade-i{1,3})\s*\)/g,
      "$1 $2",
    )
    .replace(/\b(nipples?|nips?|inverted|recessed|sunken|indented),\s*(grade-i{1,3})\b/g, "$1 $2")
    .replace(/\bbottom[- ](?=lips?\b)/g, "lower ")
    .replace(/\btop[- ](?=lips?\b)/g, "upper ")
    .replace(/\b(shoulder|waist|chin|jaw|ear|hip|thigh|knee|ankle|floor) length\b/g, "$1-length")
    .replace(/\bnipped in\b/g, "nipped-in");
  const cues: AppearanceCue[] = [];
  for (const clause of text.split(/[.;!?\n]/)) {
    const frame = withoutSeatDescriptions(clause);
    const build = standaloneBuild(frame, frame !== clause);
    if (build) cues.push({ field: "build", noun: "build", phrase: `${build} build` });
  }
  // A dusting across the nose or cheeks is often described on its own.
  for (const match of text.matchAll(/\bfreckles?\b(?![- ]free)|\bfreckled\b/g)) {
    const before = text.slice(Math.max(0, match.index - 50), match.index);
    if (/\b(?:fake|drawn|painted|faux)[ \t]+$/.test(before)) continue;
    const faint = /\b(?:light|few|faint|dusting|sprinkling|lightly)\b[^,;.\n]{0,20}$/.test(before);
    cues.push({ field: "skin", noun: "freckles", phrase: faint ? "faint freckles" : "freckles" });
    break;
  }
  // Keep the side and direction of comparisons together.
  const sideAsymRe =
    /\b(left|right)\s+(breast|boob|nipple|areola)\s+(?:(?:is|looks?|seems?|sits?|appears?)\s+)?(?:(?:slightly|noticeably|a\s+bit|a\s+little|somewhat|visibly|much)\s+)?(larger|bigger|fuller|higher|smaller)\b|\b(larger|bigger|fuller|higher|smaller)\s+(left|right)\s+(breast|boob|nipple|areola)\b/g;
  for (const m of text.matchAll(sideAsymRe)) {
    const before = text.slice(Math.max(0, m.index - 85), m.index);
    const afterMatch = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
    if (
      noncurrent(text, m.index) ||
      WORN_ON_FEATURE.test(afterMatch) ||
      /\b(?:tattoo|photo(?:graph)?|picture|portrait|painting|print) (?:of|showing|depicting)\b[^,;.\n]*$/.test(
        before,
      ) ||
      /\b(?:another|other|than|beside|partner|brother|sister|mother|father)\b[^.;\n]*$/.test(before)
    )
      continue;
    const side = m[1] ?? m[5];
    const part = m[2] ?? m[6];
    const comp = m[3] ?? m[4];
    if (side && part && comp) {
      cues.push({ field: "breasts", noun: part, phrase: `${side} ${part} ${comp}` });
    }
  }
  // A modifier already read after one noun can't also precede the next
  // one in a list such as "hips narrow, waist wide".
  let consumedThrough = 0;
  let previousChest: { end: number; side: string } | undefined;
  for (const match of text.matchAll(FEATURES)) {
    const noun = match[0];
    const field = fieldOf(noun);
    if (!field) continue;
    const before = text.slice(Math.max(0, match.index - 85), match.index);
    const end = match.index + noun.length;
    const after = text.slice(end, end + 85);
    if (
      /\b(?:tattoo|photo(?:graph)?|picture|portrait|painting|print) (?:of|showing|depicting)\b[^,;.\n]*$/.test(
        before,
      )
    )
      continue;
    if (
      /^(?:man|woman|person)$/.test(noun) &&
      /\b(?:another|other|than|beside|partner|brother|sister|mother|father)\b[^.;\n]*$/.test(before)
    )
      continue;
    if (
      noncurrent(text, match.index) ||
      /\b(?:without|lacks?|no)\s+(?:[a-z-]+\s+){0,3}$/.test(before.split(/\band\b/).at(-1) ?? "") ||
      WORN_ON_FEATURE.test(after) ||
      (noun === "bottom" && /^[- ](?:eyelids?|(?:eye)?lashes|teeth|tooth|half|of)\b/.test(after)) ||
      /^-(?:length|high|deep|level|long)\b/.test(after) ||
      (field === "hair" &&
        (/\b(?:pubic|body|facial|chest|arm|leg|underarm)\s+$/.test(before) ||
          /^[- ](?:tie|clip|band|pin|ribbon|bow)s?\b/.test(after)))
    )
      continue;
    const lead = text.slice(Math.max(consumedThrough, match.index - 85), match.index);
    if (noun === "hairline" && /\breceding\s+$/.test(lead))
      cues.push({ field: "hair", noun: "hair", phrase: "receding hairline" });
    let left: string;
    let following = after;
    if (field === "ass") {
      const prefix = seatPrefix(lead);
      const prior = lead.slice(0, lead.length - prefix.length);
      if (/\b(?:not|never|neither|nor|hardly)\s+(?:an?\s+)?$/.test(prior)) continue;
      left = prefix.replaceAll(",", "");
      following = seatDegrees(seatSuffix(after)).replace(/,\s+and\b/g, ",");
    } else {
      left =
        lead
          .match(/(?:\b[a-z]+(?:-[a-z]+)?,?[ \t]+){1,6}$/)?.[0]
          .replaceAll(",", field === "face" ? " and" : "") ?? "";
    }
    const tail =
      following.match(/^(?::\s*|[ \t]+)(?:(?:is|are|looks?|sits?|runs?)\s+)?([a-z, \t-]+)/)?.[1] ??
      "";
    const words: string[] = [];
    let side = "";
    // Preserve shared modifiers ("small and round") but stop before a
    // different owner ("hips narrow and full thighs").
    const right: string[] = [];
    let rest =
      field === "hair"
        ? hairModifiers(tail)
        : field === "eyes"
          ? tail.replace(/\b(?:with|have|has) (?:a )?(?=(?:[a-z-]+ ){1,3}(?:rings?|rims?)\b)/g, "")
          : (field === "breasts" ? breastDegrees(tail) : tail).replace(/^an? /, "");
    // Keep multiword contours together before the adjective scan stops
    // at a linker, as in "full breasts that hang low".
    if (field === "breasts" && NIPPLE_APPEARANCE_NOUN.test(noun)) {
      rest = groupBreastModifiers(rest);
    } else if (field === "breasts") {
      rest = rest
        .replace(/^(?:(?:that|which) )?hangs? (?:low|down)\b/, "hanging")
        .replace(/\bwith deep cleavage\b/, "close-set")
        .replace(/\bwith (?:a )?slightly (?:sag|droop|ptosis)\b/, "slightly drooping");
    }
    const pieces =
      field === "face" ? faceList(rest).split(/,|\b(?:and|but)\b/) : rest.split(/,|\band\b/);
    for (const piece of field === "ass" ? pieces : pieces.slice(0, 3)) {
      const next = FEATURE.exec(piece);
      if (
        next &&
        (right.length ||
          !/\b(?:for|relative|compared|on|with|framed|ending|beneath|above|under)\b/.test(
            piece.slice(0, next.index),
          ))
      )
        break;
      const local = piece.slice(0, next?.index).trim();
      if (!local) break;
      if (field === "face" && right.length) right.push("and");
      right.push(...local.split(/\s+/));
      if (next) break;
    }
    for (const [prefix, tokens] of [
      [true, (field === "breasts" ? breastDegrees(left) : left).trim().split(/\s+/).reverse()],
      [false, right],
    ] as const) {
      const found: string[] = [];
      for (const word of tokens) {
        if (prefix && field === "eyes" && /^(?:rings?|rims?)$/.test(word)) break;
        if (prefix && field === "eyes" && word === "one") {
          side = word;
          break;
        }
        if (prefix && (field === "breasts" || field === "eyes") && /^(?:left|right)$/.test(word)) {
          side = word;
          continue;
        }
        if (prefix && WHOLE.test(noun) && /^(?:young|adult|mature|older)$/.test(word)) continue;
        // These describe the eyes or the surface of the jaw. They don't
        // interrupt a measurement as a separate piercing or beard would.
        if (
          prefix &&
          ((field === "eyes" && word === "piercing") ||
            (field === "face" && /^(?:stubble|beard)-covered$/.test(word)))
        )
          continue;
        if (word.includes("-") && !compound(field, noun, word)) break;
        if (NEGATIVE.test(word)) {
          if (prefix) found.length = 0;
          break;
        }
        if (PAIRED.test(word) || (field === "face" && word === "but")) {
          if (!found.length || (!prefix && !(field === "face" && word === "and"))) break;
          // Keep the boundary in "strong, narrow jaw" so the adjective
          // next to the noun keeps priority when the reader fits the face.
          if (field === "face" && (word === "and" || word === "but") && found.at(-1) !== "and")
            found.push("and");
          continue;
        }
        if (field === "build" && !WHOLE.test(noun) && /^(?:smooth|pale|bare|tanned)$/.test(word))
          continue;
        const isNipNoun = field === "breasts" && NIPPLE_APPEARANCE_NOUN.test(noun);
        if (
          ((field === "eyes" || field === "hair") && SHADE.test(word)) ||
          (isNipNoun && (NIPPLE_SHADE.test(word) || NIPPLE_DEGREE.test(word))) ||
          (/^lips?$/.test(noun) && /^(?:upper|lower)$/.test(word)) ||
          (field === "hair" && /^(?:high|low)$/.test(word)) ||
          (field === "eyes" && /^(?:left|right|one|other|ice|icy|sky)$/.test(word))
        ) {
          found.push(word);
          continue;
        }
        if (!DEGREE.test(word) && !describes(field, noun, word)) break;
        found.push(word);
      }
      if (found.at(-1) === "and") found.pop();
      const isNipNoun = field === "breasts" && NIPPLE_APPEARANCE_NOUN.test(noun);
      if (
        !found.some(
          (word) =>
            !DEGREE.test(word) &&
            !(
              isNipNoun &&
              (NIPPLE_DEGREE.test(word) || (NIPPLE_SHADE.test(word) && !NIPPLE_CUE_MOD.test(word)))
            ) &&
            describes(field, noun, word),
        )
      )
        continue;
      if (!prefix) {
        let cursor = 0;
        for (const word of found) {
          if (field === "face" && word === "and") continue;
          const at = after.indexOf(word, cursor);
          if (at >= 0) cursor = at + word.length;
        }
        consumedThrough = end + cursor;
      }
      words.push(...(prefix ? found.reverse() : found));
    }
    // Keep an attached singular feature with its owner, as in "left
    // breast with a puffy nipple". A new body part or sentence ends it.
    if (
      field === "breasts" &&
      !side &&
      previousChest?.side &&
      match.index - previousChest.end <= 85 &&
      attachedNipple(text.slice(previousChest.end, match.index), noun)
    )
      side = previousChest.side;
    // An implant can intervene between a breast and its own nipple.
    // Keep the original sentence boundary and distance for the next noun.
    if (side || !/\bimplant$/.test(noun))
      previousChest = field === "breasts" ? { end, side } : undefined;
    if (field === "hair") {
      // Hair shares lists with body measurements. Require a clear attachment,
      // e.g. "46 cm long hair", "Hair: 30 cm" or "12 mm crown, 4 mm sides".
      const prefix = lead.match(
        /\b(\d{1,4}(?:[.,]\d+)?[- ]*(?:mm|cm|inches|inch|in|m))\b[- ]((?:[a-z-]+ ){0,3})$/,
      );
      if (
        prefix?.[1] &&
        prefix[2]
          ?.trim()
          .split(/\s+/)
          .every((part) => !part || describes("hair", noun, part))
      )
        words.push(prefix[1]);
      const measures = after.match(
        /^(?::\s*|\s+)(?:[a-z, -]+, )?((?:(?:(?:crown|sides?|nape|length)[: ]+)?\d+(?:[.,]\d+)?[- ]*(?:mm|cm|m|inches|inch|in|[µμu]m|microns?)\b(?: (?:(?:on|at) (?:the )?)?(?:crown|top|sides?|nape|strands?|long))?(?:, | and )?){1,3})/,
      );
      if (measures?.[1]) {
        const dimensions = measures[1].trim().replace(/,$/, "");
        const rest = after.slice(measures[0].lastIndexOf(dimensions) + dimensions.length);
        const labelled =
          /\b(?:crown|top|sides?|nape|strands?|length|long|microns?)\b|[µμu]m\b/.test(dimensions);
        if (labelled || (after.startsWith(":") && /^\s*($|[,;.\n])/.test(rest)))
          words.push(dimensions);
      }
    }
    if (!words.length) continue;
    const label = WHOLE.test(noun) ? "build" : noun.replace(/\bmontgomery['’]s\b/i, "montgomery");
    let phrase = [...(side ? [side] : []), ...words, label].join(" ");
    if (field === "hair") {
      phrase = phrase
        .replace(/(?<!pinned |beach |shoulder )\b(?:loose )?waves\b/g, "wavy")
        .replace(namedTie, "hair in a $1");
    }
    if (noun === "hips") phrase = phrase.replace(/\bflare\b/, "flared");
    cues.push({ field, noun: label, phrase });
  }
  return cues;
}

/** Replace a conflicting short label ("broad shoulders") only when the
 * card gives the same dimension. Preserve any extra prose or qualifiers. */
function sameDimension(field: Field, noun: string, prior: string, phrase: string): boolean {
  const match = /^([a-z-]+) ([a-z]+)$/.exec(prior);
  if (!match || match[2] !== noun || !match[1] || !describes(field, noun, match[1])) return false;
  const shares = (table: readonly (readonly [RegExp, unknown])[]) =>
    table.some(([pattern]) => pattern.test(prior)) &&
    table.some(([pattern]) => pattern.test(phrase));
  if (field === "build") return shares(PART_WORDS);
  if (field === "eyes" && shares(EYE_WORDS)) return true;
  if (field === "ass") return shares(SEAT_WORDS);
  if (field === "skin") return shares(TONE_WORDS);
  if (field === "hair") return shares(HAIR_COLOURS) || shares(HAIR_LENGTHS) || shares(CURL_WORDS);
  return FACE_WORDS.some(
    (feature) => feature.noun.test(noun) && feature.traits.some(({ words }) => shares(words)),
  );
}

/** Supplement compressed anchors with complete phrases only. Never truncate a
 * prior field or pass these additions to the separate player knowledge record. */
export function withAppearanceCues(anchor: CastAnchor, cues: readonly AppearanceCue[]): CastAnchor {
  const result = { ...anchor };
  const stated = new Set(cues.map(({ phrase }) => phrase));
  for (const { field, noun, phrase } of cues) {
    if (field === "breasts" && anchor.gender === "male") continue;
    const current = result[field];
    if (noun === "freckles" && /\bfreckle(?:s|d)?\b/i.test(`${anchor.skin} ${anchor.face}`))
      continue;
    const present = current
      .toLowerCase()
      .split(/[,;.]/)
      .some((part) => {
        const tokens = part.split(/[^a-z-]+/);
        return phrase
          .split(" ")
          .every((word) => (field === "face" && word === "and") || tokens.includes(word));
      });
    if (present) continue;
    const parts = current.split(/(\s*[,;.]\s*|\s+and\s+)/i);
    const index = parts.findIndex(
      (part) =>
        !stated.has(part.toLowerCase()) && sameDimension(field, noun, part.toLowerCase(), phrase),
    );
    if (index >= 0) {
      parts[index] = phrase;
      const revised = parts.join("");
      if (revised.length <= castFieldLimit(field)) result[field] = revised;
      continue;
    }
    if (field === "skin" && noun !== "freckles" && NOUNS.skin.test(current)) continue;
    if (field === "hair" && NOUNS.hair.test(current)) {
      const addsDetail = [HAIR_COLOURS, HAIR_LENGTHS, CURL_WORDS, TIE_WORDS].some(
        (table) =>
          table.some(([match]) => match.test(phrase)) &&
          !table.some(([match]) => match.test(current)),
      );
      const detail = hairDetails(phrase);
      if (
        !addsDetail &&
        !detail.style &&
        !detail.condition &&
        !detail.dressing &&
        !HAIR_ACCENT.test(phrase) &&
        !/\b\d\b/.test(phrase)
      )
        continue;
    }
    const value = current ? `${current}, ${phrase}` : phrase;
    if (value.length <= castFieldLimit(field)) result[field] = value;
  }
  return result;
}

const NEG_APPEARANCE_CUE = /\b(?:not|never|no|without|neither|nor|lack(?:s|ing)?|free\s+of)\b/i;
const NIPPLE_NEG_SCOPE_NOUN =
  /\b(?:nipples?|nips?|areolas?|areolae|(?:montgomery(?:['’]s)?|areolar)\s*(?:glands?|tubercles?|bumps?))\b/i;
const APPEARANCE_OTHER_PERSON =
  /\b(?:another|other|than|beside|partner|brother|sister|mother|father)\b/i;
const APPEARANCE_DEPICTION =
  /\b(?:tattoo|photo(?:graph)?|picture|portrait|painting|print) (?:of|showing|depicting)\b/i;

/** Keep ambiguous words such as "innie", "petals" and "lips" anchored to
 * their own anatomical subject, including short coordinated descriptions. */
export function vulvaCues(source: string): string {
  const region =
    /\b(?:vulva|vagina|pussy|genitals?|labia(?: (?:majora|minora))?|labium(?: (?:majus|minus))?|(?:inner|outer) (?:lips?|labia)|clitoris|clit|clitoral hood)\b/i;
  if (!region.test(source)) return "";
  const parts: string[] = [];
  for (const sentence of source.split(/[;.!?\r\n]+/)) {
    const subject = sentence.replace(
      /\bthan (?:the |her )?(?:other|left|right|(?:inner|outer) (?:lips|labia)|labia (?:minora|majora))\b/gi,
      "",
    );
    if (
      PAST_OR_PLANNED.test(subject) ||
      APPEARANCE_OTHER_PERSON.test(subject) ||
      APPEARANCE_DEPICTION.test(subject)
    )
      continue;
    let noun = "";
    for (const raw of sentence.split(/,|\b(?:and|but)\b/i)) {
      const part = raw.trim();
      if (!part) continue;
      if (
        /\b(?:belly[- ]?button|navel|nipples?|areolae?|tattoos?|piercings?|jewel(?:le)?ry|prints?|flowers?(?![- ]bud\b))\b/i.test(
          part,
        )
      ) {
        noun = "";
        continue;
      }
      const local = part.match(region)?.[0];
      if (local) {
        noun = local;
        parts.push(part);
      } else if (noun) {
        const continuation = vulvaContinuation(part, noun);
        if (continuation) parts.push(continuation);
        else noun = "";
      }
    }
  }
  return parts.join(", ");
}

// Split a sentence at an explicit contrast or temporal transition ONLY when followed by an
// independent present subject+verb clause ("used to ..., but her nipples are not inverted",
// "used to ..., and now her nipples are not inverted", "used to ..., however, her nipples are not inverted"),
// keeping coordinated objects ("used to have breasts but no prominent Montgomery glands"),
// inline adverbs ("are currently not inverted", "her sister now shows ..."), and bare denials intact.
const PRESENT_FINITE_VERB =
  "(?:are|is|am|have|has|do(?:es)?|aren['’]t|isn['’]t|haven['’]t|hasn['’]t|don['’]t|doesn['’]t|look(?:s)?|seem(?:s)?|appear(?:s)?|stay(?:s)?|remain(?:s)?|sit(?:s)?|stand(?:s)?|feel(?:s)?|lack(?:s)?|show(?:s)?|bear(?:s)?|feature(?:s)?)";
const TIME_TRANSITION = "(?:now|currently|today|presently|these\\s+days)";
const INDEPENDENT_PRESENT_LOOKAHEAD = `(?=(?:${TIME_TRANSITION}(?:,\\s*|\\s+))?(?:(?:she|he|they|her|his|their|the)\\b|${NIPPLE_NEG_SCOPE_NOUN.source})[^;!?]*\\b${PRESENT_FINITE_VERB}\\b)`;
const INDEPENDENT_CONTRAST = new RegExp(
  `(?:,\\s*|\\s+)\\b(?:but|however|whereas|while)\\b(?:,\\s*|\\s+)${INDEPENDENT_PRESENT_LOOKAHEAD}` +
    `|(?:,\\s*(?:and\\s+)?|\\s+and\\s+)\\b${TIME_TRANSITION}\\b(?:,\\s*|\\s+)${INDEPENDENT_PRESENT_LOOKAHEAD}`,
  "i",
);

/**
 * Extracts current, subject-scoped clauses from `<appearance>` that negate
 * nipple, areola, or Montgomery-gland traits so local fallback selection honors
 * exclusions without writing negative prose into canonical cast anchors.
 */
export function nippleNegativeCues(source: string): string {
  if (!source || !NIPPLE_NEG_SCOPE_NOUN.test(source) || !NEG_APPEARANCE_CUE.test(source)) return "";
  const normalized = source
    .replace(/[‐‑‒–—]/g, "-")
    .replace(/\bgrade[- ]?(?:3|iii)\b/gi, "grade-iii")
    .replace(/\bgrade[- ]?(?:2|ii)\b/gi, "grade-ii")
    .replace(/\bgrade[- ]?(?:1|i)\b/gi, "grade-i");
  const out: string[] = [];
  for (const rawSentence of normalized.split(/[;!?\r\n]+|(?<!\d)\.(?!\d)/)) {
    for (const rawPred of rawSentence.split(INDEPENDENT_CONTRAST)) {
      const pred = rawPred.trim();
      if (!pred || !NIPPLE_NEG_SCOPE_NOUN.test(pred) || !NEG_APPEARANCE_CUE.test(pred)) continue;
      // Check governing time, ownership, and depiction on the full predicate BEFORE splitting "with" complements
      // ("She used to have breasts with no prominent Montgomery glands", "A portrait of her sister now shows ...").
      if (
        PAST_OR_PLANNED.test(pred) ||
        APPEARANCE_OTHER_PERSON.test(pred) ||
        APPEARANCE_DEPICTION.test(pred)
      )
        continue;
      const withParts = pred.split(/\bwith\b/i).map((p) => p.trim());
      // Keep a named breast with its own negated feature through "with".
      if (
        withParts.length > 1 &&
        !/\b(?:left|right)\s+(?:breast|boob|nipple|areola)\b/i.test(pred) &&
        withParts.some((p) => NIPPLE_NEG_SCOPE_NOUN.test(p))
      ) {
        for (const part of withParts) {
          if (part && NIPPLE_NEG_SCOPE_NOUN.test(part) && NEG_APPEARANCE_CUE.test(part)) {
            out.push(part);
          }
        }
      } else {
        out.push(pred);
      }
    }
  }
  return out.join(". ");
}
