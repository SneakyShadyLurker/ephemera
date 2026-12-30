import { castFieldLimit } from "../cast/limits.ts";
import type { CastAnchor, CastSheetEntry } from "../cast/register.ts";
import { taggedCardKind } from "../creator/saved-art-source.ts";
import {
  BUILD_WORDS,
  bustInWords,
  CURL_WORDS,
  EYE_WORDS,
  FACE_WORDS,
  firstOf,
  HAIR_COLOURS,
  HAIR_LENGTHS,
  PART_WORDS,
  SEAT_GLUTE_WORDS,
  SEAT_WORDS,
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
      /[;!?\r\n]|\.(?!\d)|\b(?:but|now|currently|instead|today|presently|these days|however)\b|(?:,|\band\b)\s*(?=(?:(?:she|he|they)\s+)?(?:has|have|is|are|wears|weighs|stands|measures)\b)/i,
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

const NOUNS = {
  build:
    /\b(?:build|frame|physique|figure|silhouette|body(?![- ](?:fat|hair|art|paint|language|weight|temperature|mass|piercings?)\b)|woman|man|person|shoulders|waist|hips|thighs|legs|arms|belly|tummy|stomach|abdomen|midriff|abs)\b/i,
  ass: /\b(?:buttocks?|butt|bottom|backside|glutes|ass|arse|rump)\b/i,
  breasts: /\b(?:(?:breast|silicone|saline) implants?|breasts?|bust|chest)\b/i,
  face: /\b(?:face|features|nose|lips?|mouth|chin|jaw(?:line)?|cheek(?:bones?|s)?|forehead|(?:eye)?brows?|eyelids?|lashes|temples?|ears?|earlobes?|nostrils?|philtrum|hairline|dimples?|skull|teeth)\b/i,
  eyes: /\beyes?\b/i,
  skin: /\b(?:skin|complexion)\b/i,
  hair: /\bhair\b/i,
};
type Field = keyof typeof NOUNS;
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
const SKIN_MARK =
  /\b(?:scars?|scarred|moles?|beauty[- ](?:spots?|marks?)|spots?|birthmarks?|acne|pimples?|blemish(?:ed|es)?|freckle[sd]?)\b/gi;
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
function describes(field: Field, noun: string, word: string): boolean {
  switch (field) {
    case "build":
      if (
        noun === "legs" &&
        /^(?:lean|slim|slender|strong|thin|toned|thick|muscular|shapely)$/.test(word)
      )
        return true;
      return WHOLE.test(noun)
        ? firstOf(`${word} ${noun}`, BUILD_WORDS) !== undefined
        : firstOf(`${word} ${noun}`, PART_WORDS) !== undefined;
    case "ass":
      return (
        firstOf(word, SEAT_WORDS) !== undefined ||
        firstOf(word, SEAT_GLUTE_WORDS) !== undefined ||
        /^(?:lifted|tight|high|low|soft|pert|sagging|athletic|compact)$/.test(word)
      );
    case "breasts":
      return (
        bustInWords(word) !== undefined ||
        /^(?:round|shallow|teardrop|conical|bell-shaped|pear-shaped|perky|pendulous|sagging|asymmetric|uneven|wide-set|close-set|natural|augmented|firm|soft)$/.test(
          word,
        )
      );
    case "eyes":
      if (firstOf(word, EYE_WORDS)) return true;
      return facial(noun, word);
    case "face":
      return facial(noun, word);
    case "skin":
      return (
        firstOf(word, TONE_WORDS) !== undefined ||
        firstOf(word, UNDERTONE_WORDS) !== undefined ||
        firstOf(word, TINT_WORDS) !== undefined ||
        word === "freckled"
      );
    case "hair":
      return (
        /^(?:long|short|bobbed|bob|layered|thick|thin|fine|dense|smooth|glossy|shaggy|shiny|soft|loose|messy|pixie)$/.test(
          word,
        ) ||
        firstOf(word, HAIR_COLOURS) !== undefined ||
        firstOf(word, HAIR_LENGTHS) !== undefined ||
        firstOf(word, CURL_WORDS) !== undefined ||
        firstOf(word, TIE_WORDS) !== undefined
      );
  }
}

function facial(noun: string, word: string): boolean {
  return FACE_WORDS.some(
    (feature) =>
      feature.noun.test(noun) &&
      feature.traits.some((trait) => firstOf(word, trait.words) !== undefined),
  );
}

export interface AppearanceCue {
  field: Field;
  noun: string;
  phrase: string;
}

/** A partial colour match must not bring an unrelated hyphenated suffix into canon. */
function compound(field: Field, noun: string, word: string) {
  return (
    /^(?:(?:bell|pear|diamond|heart|almond|v)-shaped|(?:close|deep|wide|narrow)-set|nipped-in|high-bridged|heavy-lidded|sun-kissed)$/.test(
      word,
    ) ||
    HAIR_LENGTHS.some(([pattern]) => pattern.exec(word)?.[0] === word) ||
    word.split("-").every((part) => SHADE.test(part) || describes(field, noun, part))
  );
}

/** Hair can end at another landmark. Keep that landmark in the hair
 * phrase and stop at any intervening subject, e.g. a belt at the waist. */
function hairModifiers(tail: string): string {
  const clean = tail
    .replace(
      /\b(?:worn|tied|pulled|gathered|swept|pinned)(?: back| up)? (?:in|into) (?:an? )?/g,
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
function standaloneBuild(clause: string): string | undefined {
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
    !words.some((word) =>
      /^(?:tall|short|lanky|slim|lean|slender|athletic|lithe|wiry|muscular|toned|waif(?:ish|[-]?like)?|skinny|thin|willowy|petite|stocky|burly|curvy|curvaceous|plump|overweight|obese|stout|portly|hefty|corpulent|heavy|chunky|beefy|bulky|tubby|frail|underweight|skeletal)$/.test(
        word,
      ),
    )
  )
    return undefined;
  return words.join(" ");
}

/** Read both "narrow shoulders" and "shoulders are narrow". Stop at a new
 * clause or an unrelated modifier, especially "slim waist, broad hips".
 * Bounded windows keep long imported cards linear in the number of words. */
export function appearanceCues(source: string): AppearanceCue[] {
  const text = withoutDeniedMarks(source)
    .toLowerCase()
    .replace(/[‐‑‒–—]/g, "-")
    .replace(/\b(heart|almond|pear|bell|diamond) shaped\b/g, "$1-shaped")
    .replace(/\b(wide|close|deep|narrow) set\b/g, "$1-set")
    .replace(/\bbottom[- ](?=lips?\b)/g, "lower ")
    .replace(/\btop[- ](?=lips?\b)/g, "upper ")
    .replace(/\b(shoulder|waist|chin|jaw|ear|hip|thigh|knee|ankle|floor) length\b/g, "$1-length")
    .replace(/\bnipped in\b/g, "nipped-in");
  const cues: AppearanceCue[] = [];
  for (const clause of text.split(/[.;!?\n]/)) {
    const build = standaloneBuild(clause);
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
  // A modifier already read after one noun can't also precede the next
  // one in a list such as "hips narrow, waist wide".
  let consumedThrough = 0;
  for (const match of text.matchAll(FEATURES)) {
    const noun = match[0];
    const field = (Object.keys(NOUNS) as Field[]).find((key) => NOUNS[key].test(noun));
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
      /^[- ](?:rings?|studs?|piercings?|tattoos?|chains?|belts?|jewell?ery)\b/.test(after) ||
      (noun === "bottom" && /^[- ](?:eyelids?|(?:eye)?lashes|teeth|tooth|half|of)\b/.test(after)) ||
      /^-(?:length|high|deep|level|long)\b/.test(after) ||
      (field === "hair" && /\b(?:pubic|body|facial|chest|arm|leg|underarm)\s+$/.test(before))
    )
      continue;
    const left =
      text
        .slice(Math.max(consumedThrough, match.index - 85), match.index)
        .match(/(?:\b[a-z]+(?:-[a-z]+)?,?[ \t]+){1,6}$/)?.[0]
        .replaceAll(",", "") ?? "";
    const tail =
      after.match(/^(?::\s*|[ \t]+)(?:(?:is|are|looks?|sits?|runs?)\s+)?([a-z, \t-]+)/)?.[1] ?? "";
    const words: string[] = [];
    // Preserve shared modifiers ("small and round") but stop before a
    // different owner ("hips narrow and full thighs").
    const right: string[] = [];
    const rest = field === "hair" ? hairModifiers(tail) : tail.replace(/^an? /, "");
    for (const piece of rest.split(/,|\band\b/).slice(0, 3)) {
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
      right.push(...local.split(/\s+/));
      if (next) break;
    }
    for (const [prefix, tokens] of [
      [true, left.trim().split(/\s+/).reverse()],
      [false, right],
    ] as const) {
      const found: string[] = [];
      for (const word of tokens) {
        if (prefix && WHOLE.test(noun) && /^(?:young|adult|mature|older)$/.test(word)) continue;
        if (word.includes("-") && !compound(field, noun, word)) break;
        if (NEGATIVE.test(word)) {
          if (prefix) found.length = 0;
          break;
        }
        if (PAIRED.test(word)) {
          if (!found.length || !prefix) break;
          continue;
        }
        if (field === "build" && !WHOLE.test(noun) && /^(?:smooth|pale|bare|tanned)$/.test(word))
          continue;
        if (
          ((field === "eyes" || field === "hair") && SHADE.test(word)) ||
          (/^lips?$/.test(noun) && /^(?:upper|lower)$/.test(word)) ||
          (field === "hair" && /^(?:high|low)$/.test(word))
        ) {
          found.push(word);
          continue;
        }
        if (!DEGREE.test(word) && !describes(field, noun, word)) break;
        found.push(word);
      }
      if (!found.some((word) => !DEGREE.test(word) && describes(field, noun, word))) continue;
      if (!prefix) {
        let cursor = 0;
        for (const word of found) {
          const at = after.indexOf(word, cursor);
          if (at >= 0) cursor = at + word.length;
        }
        consumedThrough = end + cursor;
      }
      words.push(...(prefix ? found.reverse() : found));
    }
    if (!words.length) continue;
    const label = WHOLE.test(noun) ? "build" : noun;
    let phrase = `${words.join(" ")} ${label}`;
    if (field === "hair") {
      phrase = phrase
        .replace(/\b(?:loose )?waves\b/g, "wavy")
        .replace(/\b((?:high |low )?(?:pony-?tail|bun|braid)) hair$/, "hair in a $1");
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
        return phrase.split(" ").every((word) => tokens.includes(word));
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
      if (!addsDetail) continue;
    }
    const value = current ? `${current}, ${phrase}` : phrase;
    if (value.length <= castFieldLimit(field)) result[field] = value;
  }
  return result;
}
