import type { CastGender } from "../cast/register.ts";
import { noncurrent } from "./appearance.ts";
import { digits, IMPLANT_KIND } from "./words.ts";

const uncertain =
  /\b(?:if|whether|maybe|might|may|could|would|will|wants?|wanted|plans?|planning|planned|hopes?|hoped|wishes?|worr(?:ied|ies)|consider(?:s|ed|ing)?|discuss(?:ed|es|ing)?|think(?:s|ing)?|thought (?:of|about)|suspects?|possibly|possible|imagines?|dreams?|pretends?|scheduled|getting (?:a |an |her )?(?:breast (?:implants?|augmentation)|implants?|boob job)|booking|booked|appointments?|consult(?:ed|ing|ation)?|research(?:ed|ing)?|advice|debating|proposal|class|counselling|trying|simulated|rumou?red|appears? to be|hoping|believes?|afraid|denies|denied|awaits?|waiting for|saving (?:up )?for|preparing (?:for|to)|going to|due to (?:get|have|undergo|receive)|to (?:get|have|undergo|receive|remove)|decid(?:ed|es|ing) (?:on|to)|asks?|seems?|threaten(?:s|ed)?|wonders?|before (?:she |he |they )?(?:became |got )?pregnant|pregnancy (?:test|scare)|tomorrow|next (?:week|year|month)|postponed|cancel(?:ed|led)|consideration|risk of|looking like|looks? (?:like|as if)|test(?:ed)? (?:for|whether))\b/i;
const ended =
  /\b(?:no longer pregnant|(?:not|isn['’]t) (?:(?:currently|actually|yet|still|really|any longer) )?pregnant|non[- ]pregnant|not expecting (?:a |her |their )?(?:baby|child|twins)|gave birth|has given birth|(?:had|delivered) (?:(?:a|the|her|their|his) )?(?:(?:healthy|beautiful|little|premature|stillborn|first|second|third) ){0,3}(?:child|baby|twins|triplets|son|daughter)(?![- ](?:bump|shower|monitor|clothes|name|pictures?|photos?))|post[- ]?partum|pregnancy (?:has |was |has been )?(?:ended|terminated)|miscarried|(?:had|suffered|experienced) (?:an? )?(?:miscarriage|abortion|stillbirth)(?! (?:scare|risk))|(?:ended|terminated) (?:her |their |the )?pregnancy)\b/i;
const pregnancy =
  /\b(?:pregnant|expecting (?:a |her |their )?(?:baby|child|twins)|(?:first|second|third|1st|2nd|3rd) trimester|(?:weeks?|months?) (?:into|of) (?:her |the )?pregnancy|(?:week|month)s?[- ](?:along|pregnancy|bump(?! (?:on|above|near|over|by|from)\b))|(?:week|month) \d+ of (?:her )?pregnancy|pregnancy (?:is )?at (?:week|month|\d+)|baby bump)\b/i;

/** Ignore a relative mentioned before a condition, not a child named by
 * the delivery itself ("delivered her daughter"). */
export function beforePhysicalChange(text: string) {
  const start =
    /\b(?:pregnant|expecting|pregnancy|trimester|baby bump|breast|implants?|weighs?|waist|hips|bust|chest)\b/i.exec(
      text,
    );
  return text.slice(
    0,
    Math.min(start?.index ?? text.length, ended.exec(text)?.index ?? text.length),
  );
}

// Bind plans and doubts to their own predicate, keeping the measurements
// in a list together. "Pregnant and plans to move" still states a pregnancy.
// "Plans to get pregnant and have surgery" proposes both.
const nextPredicate =
  /(?:,\s*(?:(?:and|but)\s+)?|\s+(?:and|but|while|although)\s+)(?=(?:(?:she|he|they)\s+)?(?:is|are|has|had|got|attends?|attended|booked|scheduled|decided|asked|seems?|feels?|wants?|plans?|planning|hopes?|hoping|wishes?|expects?|think(?:s|ing)?|consider(?:s|ing)?|worr(?:ied|ies)|afraid|may|might|could|would|will|now|currently)\b)/i;
export function* physicalStatements(text: string) {
  for (const sentence of text.split(/[;!\n]|\.(?!\d)/)) {
    if (sentence.includes("?")) continue;
    for (const raw of sentence.split(nextPredicate)) {
      const clause = raw.trim();
      // May can be a month. Will and May can also be the other parent.
      const doubt = uncertain.exec(
        clause.replace(
          /\b(?:in|since|by|on|for|until|of|due|last|this|early|late|mid)[ -]may\b|\bMay (?=\d)|\b(?:with|by) (?:will|may)\b|\b(?:will|may)['’]s\b/gi,
          (date) => " ".repeat(date.length),
        ),
      );
      if (!doubt) {
        if (clause) yield clause;
        continue;
      }
      // A relative clause can concern the child ("a girl they want to
      // name ..."). Its plans do not qualify the earlier pregnancy.
      const before = clause.slice(0, doubt.index);
      if (
        /\b(?:baby|child|twins|boy|girl) (?:whom? |that )?(?:she|they|he) $/i.test(before) &&
        pregnancy.test(before)
      )
        yield before.trimEnd();
    }
  }
}

const ordinals = "first second third fourth fifth sixth seventh eighth ninth tenth".split(" ");

// Only the stated units go back to the cast. Approximate weeks belong to
// the figure, never to canon.
function timing(text: string, index: number) {
  const dates = text.matchAll(
    /\b(\d{1,2})[- ]*(weeks?|wks?|months?|mos?)\b|\b(week|month)\s+(\d{1,2})\b/g,
  );
  let nearest: { distance: number; n: number; months: boolean } | undefined;
  let remaining: number | undefined;
  for (const match of dates) {
    const n = Number(match[1] ?? match[4]);
    const months = (match[2] ?? match[3])?.startsWith("m") === true;
    if (/\bdue in\s*$/i.test(text.slice(Math.max(0, match.index - 16), match.index))) {
      remaining = months ? Math.round(n * 4.35) : n;
      continue;
    }
    if (
      /^\s+(?:ago|until|before|after|left|remaining)\b/.test(
        text.slice(match.index + match[0].length),
      )
    )
      continue;
    const distance = Math.min(
      Math.abs(index - match.index),
      Math.abs(index - match.index - match[0].length),
    );
    if (n > 0 && n <= (months ? 10 : 42) && distance < (nearest?.distance ?? 40))
      nearest = { distance, n, months };
  }
  if (nearest) {
    const { n, months } = nearest;
    const unit = months ? "month" : "week";
    return {
      stage: { weeks: months ? Math.min(40, Math.round(n * 4.35)) : n, estimated: months },
      label: `${n} ${unit}${n === 1 ? "" : "s"} pregnant`,
    };
  }
  if (remaining !== undefined && remaining >= 0 && remaining < 40) {
    return { stage: { weeks: 40 - remaining, estimated: true }, label: "pregnant" };
  }
  const trimester = /\b(first|second|third|1st|2nd|3rd) trimester\b/.exec(text);
  const weeks = /\b(?:full[- ]term|due soon|about to give birth)\b/.test(text)
    ? 39
    : /\b(?:(?:1st|first) trimester|early (?:in (?:her )?)?pregnancy|newly pregnant)\b/.test(text)
      ? 9
      : /\b(?:(?:3rd|third) trimester|late (?:in (?:her )?)?pregnancy|(?:heavily|very) pregnant)\b/.test(
            text,
          )
        ? 34
        : 21;
  return {
    stage: {
      weeks,
      estimated: true,
      ...(weeks === 21 && !trimester ? { unspecified: true as const } : {}),
    },
    label: trimester?.[0] ?? "pregnant",
  };
}

/** No mention leaves other sources alone. An explicit end clears an earlier
 * reading. A relative's condition never applies to this person. */
export function readPregnancy(text: string, gender: CastGender) {
  if (!pregnancy.test(text) && !ended.test(text)) return;
  let result: ReturnType<typeof timing> | null | undefined;
  // A relative due date describes a current pregnancy. Normalize only
  // here so a procedure due next month still counts as a plan.
  const dated = text
    .replace(/\bdue next (week|month)\b/gi, "due in 1 $1")
    .replace(/\bdue tomorrow\b/gi, "due soon");
  for (const raw of physicalStatements(dated)) {
    if (/\bbaby bump (?:from|after) (?:eating|a meal|lunch|dinner)\b/i.test(raw)) continue;
    const clause = digits(raw.toLowerCase())
      .replace(
        /\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)(?=[- ]month\b)/g,
        (word) => String(ordinals.indexOf(word) + 1),
      )
      .replace(/(\d)(?:st|nd|rd|th)(?=[- ](?:week|month)\b)/g, "$1");
    const end = ended.exec(clause);
    const match = end ?? pregnancy.exec(clause);
    if (!match) continue;
    const before = clause.slice(0, match.index);
    // Both parents can be expecting a child. Require a physical statement
    // for an expectant father, while still respecting an explicit pregnancy.
    if (gender === "male" && /^expecting\b/.test(match[0])) continue;
    const after = clause.slice(match.index + match[0].length);
    if (
      /^\s+(?:(?:boy|girl) )?(?:last (?:year|month)|(?:\d+|a|an) (?:weeks?|months?|years?) ago|in \d{4})\b/i.test(
        after,
      )
    )
      continue;
    if (
      /\b(?:friend|mother|wife|partner|girlfriend|daughter|sister)\s+(?:is|was|who|looks|has|had|became|got|gave|delivered|miscarried|terminated|suffered|experienced)\b/i.test(
        before,
      )
    )
      continue;
    if (end) {
      if (!noncurrent(clause, end.index)) result = null;
      continue;
    }
    // A possession like "has a pregnant roommate" is about that person.
    if (
      /\b(?:has|had|meets?|met|visiting|helping|carrying) (?:a |an |her |his |their )?(?:very |heavily )?$/i.test(
        before,
      ) &&
      /^pregnant \p{L}/iu.test(clause.slice(match.index))
    )
      continue;
    if (
      !noncurrent(clause, match.index) &&
      !/\bhad (?:a |her |the )?$/i.test(before) &&
      !/\b(?:was|had been|having been|used to be|formerly|previously|once|last year|back when|before becoming|(?:from|after|since) being)\b/i.test(
        before,
      ) &&
      !/^\s+(?:(?:back )?(?:in|during) (?:high school|school|college|university|her teens)|as a teenager|when (?:she|they) (?:was|were)|years ago|twice|\d+ times)\b/i.test(
        after,
      ) &&
      !/\bpregnant (?:friend|sister|mother|wife|partner|daughter|roommate|girlfriend|before)\b/i.test(
        clause,
      )
    ) {
      const current = timing(clause, match.index);
      if (!result || !("unspecified" in current.stage)) result = current;
    }
  }
  return result;
}

const removed =
  /\b(?:implants?(?:,? but they)? (?:(?:was|were|has been|have been) )?(?:removed|taken out)|(?:(?:removed|lost)|no longer (?:has|have)) (?:her |the )?(?:(?:left|right) )?(?:breast )?implants?|explant(?:ed|ation)?)\b/i;
const augmented = new RegExp(
  String.raw`\b(?:breast augmentation|augmentation mammoplasty|surgical breast (?:enhancement|enlargement)|augmented (?:her |their )?(?:breasts?|bust|chest)|boob job|(?:${IMPLANT_KIND}\s+){1,3}implants?|\d+\s*(?:cc|ml|cm³)(?: each| per side)? (?:${IMPLANT_KIND}\s+){0,3}implants?|implants? (?:of |are )?\d+\s*(?:cc|ml|cm³))\b`,
  "i",
);
const placedImplant =
  /\b(?:(?:left|right) (?:breast|boob) (?:(?:has|contains|with) (?:an? )?implant|(?:is )?augmented)|implant (?:in|on) (?:her |the )?(?:left|right) breast)\b/i;

/** The state is unknown without a confirmed procedure. Use the same
 * interpretation for the original card, a cast field and a memory. */
export function implantStatus(clause: string): boolean | undefined {
  if (
    /\b(?:dental|tooth|cochlear|hearing|hip|knee|retinal|contraceptive) implants?\b/i.test(clause)
  )
    return;
  const removal = removed.exec(clause);
  if (removal)
    return noncurrent(clause, removal.index) ||
      /\b(?:not|never|(?:has|did|have|had)n['’]t)\b/i.test(removal[0])
      ? undefined
      : false;
  const change = augmented.exec(clause) ?? placedImplant.exec(clause);
  if (
    change &&
    !noncurrent(clause, change.index) &&
    !/\b(?:no|without|declined|refused|against|before|turned down|cancelled|rejected)\b[^,;]*$/i.test(
      clause.slice(0, change.index),
    )
  )
    return true;
}

/** Median implant size per side when a procedure gives no measurement. */
export const DEFAULT_IMPLANT_ML = 300;
