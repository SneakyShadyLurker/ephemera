import { noncurrent } from "./appearance.ts";
import { castOwners, namedStatements } from "./statements.ts";

export const BEARINGS = ["Neutral", "Confident", "Shy", "Tired"] as const;
export type Bearing = (typeof BEARINGS)[number];
export function readBearing(text: string): Bearing | undefined {
  for (const m of text.matchAll(
    /\b(confident|self-assured|assertive|bold|shy|bashful|timid|reserved|tired|weary|exhausted|sleepy|neutral|relaxed)\b/gi,
  )) {
    if (noncurrent(text, m.index)) continue;
    if (/shy|bashful|timid|reserved/i.test(m[0])) return "Shy";
    if (/tired|weary|exhausted|sleepy/i.test(m[0])) return "Tired";
    if (/neutral|relaxed/i.test(m[0])) return "Neutral";
    return "Confident";
  }
}

const actions = {
  Greet:
    /^(?:waves?(?: (?:hello|back|at|to|a hand))?|greets?|hello|hi|hey|good (?:morning|evening|afternoon))\b/i,
  Laugh: /^(?:laughs?|chuckles?|giggles?|bursts? (?:out laughing|into laughter))\b/i,
  Blush: /^(?:blush(?:es)?|flush(?:es)?|looks? away (?:shyly|in embarrassment))\b/i,
  Startle: /^(?:gasps?|startles?|recoils?|eyes widen|jumps? in surprise)\b/i,
  "Fold arms": /^(?:(?:cross|fold)(?:es|s)? (?:her|his|their|my) arms|scowls?)\b/i,
  Stretch: /^(?:yawns?|stretch(?:es)?(?: sleepily| (?:her|his|their|my) arms)?)\b/i,
  "Lean in": /^(?:leans? (?:in|closer|forward)|tilts? (?:her|his|their|my) head|looks? curious)\b/i,
};
export type FigureGesture = keyof typeof actions;
export const GESTURES = Object.keys(actions) as FigureGesture[];
const gesture = (text: string) => GESTURES.find((key) => actions[key].test(text));

/** One cue from a newly completed reply. Named actors take precedence over
 * a solo first-person action. Never guess which of several people spoke. */
export function replyGesture(reply: string, cast: readonly { id: string; name: string }[]) {
  const text = reply.replace(/[*_“”"]/g, "").trim();
  const owners = castOwners(cast, (actor) => [actor.name]);
  const names = [...owners.keys()].sort((a, b) => b.length - a.length);
  const solo = cast.length === 1 ? cast[0] : undefined;
  if (solo) names.push("i", "she", "he", "they");
  let action: FigureGesture | undefined;
  for (const { owner, predicate } of namedStatements(text, names)) {
    const actor = owners.get(owner);
    const cue = gesture(predicate);
    if (actor && cue) return { id: actor.id, cue };
    if (solo && !actor) action ??= cue;
  }
  if (solo) {
    const cue = action ?? gesture(text);
    if (cue) return { id: solo.id, cue };
  }
}
