import type { CharacterCard } from "../card/schema.ts";
import type { ChatTurn, SpeakerNames } from "../chat.ts";
import { SUBJECT_COUNTS } from "../creator/limits.ts";
import { taggedCardKind } from "../creator/saved-art-source.ts";
import { CREATOR_TAGS } from "../creator/sheet.ts";
import { canonFields, canonLore } from "../memory/canon.ts";
import { transcriptLines } from "../memory/prompt.ts";
import { tagged } from "../prompt/tagged.ts";
import { effectiveCastAnchor, namedInTurns } from "./effective.ts";
import { CAST_LIMITS as L } from "./limits.ts";
import {
  type CastAnchorField,
  type CastRegister,
  type CastStateField,
  castFieldsOf,
  setAnchorFields,
} from "./register.ts";

/*
 * The keeper's and the cast sheet's prompts: Ephemera's own text. The
 * provider is asked for a JSON object without being sent its schema, so the
 * instructions describe it key by key. Both instructions are static, so the
 * provider's prefix cache covers them. Pure: the server sends what these
 * return and validates the answer.
 */

/** The anchor's keys, in the present block's order, with what each holds; `man` says a man's intimate body. */
const anchorKeys = (
  man: string,
): string => `- "age": the exact age, such as "18"; for one who is not human, as canon puts it.
- "ethnicity": the ethnicity, or the kind if not human.
- "skin": the skin tone.
- "face": the face's shape, with the nose and the lips.
- "experience": the sexual experience.
- "relationship": the relationship status.
- "height": in centimetres, such as "164cm".
- "weight": in kilograms, such as "58kg".
- "build": the body's build; never the chest.
- "hair": colour, length and style, with its texture.
- "eyes": colour, with their shape.
- "breasts": for a woman, one exact EU cup size (never a range), then their size and shape, the nipples and areolae.
- "genitals": for a woman, the pussy described graphically, with its lips, clit and hair. ${man}
- "ass": its size and shape.
- "personality": personality keywords.
- "fetishes": keywords, such as "cum, pregnancy".
- "taboos": keywords; "none" only for someone said to have none.
Metric units throughout. Each detail appears once: build never mentions the chest, and no state field repeats the body. Every value reads on its own and names what it describes, as in "green almond-shaped eyes", "wavy brown bob with a loose texture", "freckled fair skin with a pink undertone" or "oval face, small upturned nose, full lips"; never a bare "blue" or "round". Every value holds at most ${L.field} characters, "breasts", "genitals" and "ass" at most ${L.longField}; a longer one is cut, so write within the bound.`;

/** How keeper and sheet put a source's stated facts into the anchor's fields. */
const EXTRACTED = `Record only what the source states and add nothing. Keep its descriptive words, put into the field's form: stated measures converted to metric, a stated cup size converted to EU. Where it gives no cup size, describe the breasts as it does and give none. Where it gives no exact age, write the age as it does, such as "in her forties". Where it gives no height or weight, leave them empty. Never write that a detail is unknown or not stated: leave its key out.`;

/** Keys as a sentence lists them: each quoted, the last joined by `type`'s word. */
const keyList = (keys: readonly string[], type: "conjunction" | "disjunction"): string =>
  new Intl.ListFormat("en-GB", { type }).format(keys.map((key) => `"${key}"`));

/** The keeper instructions' first sentence, for the mock upstream to know the call by. */
export const KEEPER_OPENING =
  "You keep the cast register of a private roleplay; you do not write the story.";

/*
 * Where a rule stands decides whether a model follows it, so new rules join
 * the rule list or the key they govern, and the worked example changes only
 * with a measurement (`scripts/roleplay/keeper.ts`): a knowledge item and a
 * hidden field added to it made one model send fewer discoveries at an
 * introduction and more unusable answers. The knowledge shape is shown
 * inline beside its key instead.
 *
 * Wording is as fragile as place. On a fixture whose turns call for a
 * promotion, the role was sent in 95 of 100 answers with these instructions
 * and in 74 to 91 with any edit tried before their last paragraph, a
 * harmless one included (two words of a list swapped, one example height
 * changed). Rewording the last sentence cost nothing; a rule added before it
 * took the batch over (63 of 100). So a sentence here changes only for a
 * gain that was measured, side by side with some hundred calls per arm on a
 * fixture that needs something else from the same batch.
 */

/**
 * The hidden fields the instructions name as standing beside the shown one.
 * `activity` is among them although `applyCastChanges` ends a hidden activity
 * when a later change writes the shown one (`CAST_HIDDEN_BESIDE_SHOWN` leaves
 * it out). The sentence stays as measured: without the word, promotions in
 * the same batch fell from 95 to 87 of 100, and an added exception fared no
 * better. The keeper loses little by it. A hidden value needs a quote from
 * the batch's turns, so it could carry a concealed action into the next batch
 * only where those turns show it again, and there it records it again anyway,
 * which stands beside the shown activity of the same change.
 */
export const KEEPER_HIDDEN_BESIDE_SHOWN: readonly CastStateField[] = [
  "position",
  "activity",
  "mood",
];
const KEEPER_INSTRUCTIONS = `${KEEPER_OPENING} The model that tells the story reads the register with every reply in place of describing people again, so the register keeps every detail of every person consistent for the rest of the story.

The register holds one entry per NPC, male and female, and never the player, whose name the message gives. An entry has a role, "principal" or "minor"; a gender, "female", "male" or "other"; an anchor, written once and fixed after; and a state that follows the scene. An entry's key is the NPC's full name as the story writes it.

The anchor's keys, in this order:
${anchorKeys("For a man, his cock and balls. Outside a Scenario principal's canonical completion, only once a turn shows them; until then leave it empty.")}

The state's keys:
- "present": true while the NPC is in the scene, false once they left it. Whoever you give a state is taken as present, so someone the turns only speak of gets no state, and a new NPC in the scene always gets one.
- "outfit": every garment they have on now, outer layers to underwear and footwear, each with its colour and material as shown and, once a turn establishes it, how it shapes the body, such as "padded push-up bra" or "chest binder"; a piece taken off leaves it.
- "disarray": the state of their clothes, only while not worn as normal: undone, open, pushed aside, pulled up or down, wet, torn or stained, garment by garment; then the pieces taken off and where they are now.
- "position": where they are and their posture.
- "activity": what they are doing.
- "mood": how they seem to feel from player-observable cues, never a private emotion.
- "arousal": only while it outwardly shows or is communicated.
- "injuries": only while seen or communicated.
- "intoxication": only while perceptibly drunk or high.
Each state value reads on its own as well and names what it describes, as in "grey hoodie over black jeans" or "leaning on the bar by the door"; never a bare "grey" or "sitting". Every state value holds at most ${L.field} characters, "outfit" and "disarray" at most ${L.longField}; a longer one is cut, so write within the bound.

Rules:
- Answer only with changes. Every entry, key and field you leave out stays as it is; a state field that no longer holds is sent as "", such as arousal that has passed, an injury healed or clothes set right again.
- The canonical anchor is the NPC's complete truth, not what the player knows. An anchor field once set is fixed: never send it again, never paraphrase or correct it. Fill an empty one only.
- Outside a Scenario's invention, an anchor comes only from explicit canon and turn evidence. ${EXTRACTED} Leave every field they do not settle empty or omitted, regardless of role. Never invent details to complete a record or expose hidden anatomy or history.
- <lore>, when the message has it, is canon about the world and its people. An NPC a lore entry describes takes anchor fields from it once the turns bring them in; add no entry for a lore person the turns do not show.
- For a new NPC in a Scenario (the message then opens with "Kind: Scenario"), invent the anchor by role at introduction, preserving every established fact. A new principal gets one complete, coherent canonical anchor: invent what remains hidden, including anatomy, personality and preferences. A new minor gets the looks alone: "age", "ethnicity", "skin", "face", "height", "weight", "build", "hair" and "eyes", invented where the turns leave them open. A minor's "experience", "relationship", "breasts", "genitals", "ass", "personality", "fetishes" and "taboos" hold only what the turns show and stay empty otherwise. When you promote a Scenario's minor to "principal", complete the anchor in the same answer: fill every field still empty, coherent with what is set. Do the same for a Scenario principal the message's task names with its empty fields. These are the only permitted gap fillings. Invented canon is not player discovery.
- Name everyone who left the scene in "absent".
- When a known NPC is named more fully, such as "Ilse" becoming "Ilse Brandt", key the change by the full name and give the earlier one in "was".
- Never write an entry for the player, by any of their names.
- Role: "principal" is a continuing figure, such as a subject of the card, a recurring relationship or someone with goals of their own; "minor" is everyone else. A new NPC starts minor unless the introduction clearly establishes a continuing principal figure. Promote an NPC to "principal" when later turns establish recurring importance, a developing relationship, independent goals or sustained narrative focus. Name, gender, age, physical detail and sexual relevance alone never decide role.
- The register shows every entry's "role". Check it for each NPC these turns involve: one it shows as "minor" whom the turns now establish as a continuing figure is promoted in this answer, by "role":"principal" in their change. A role you leave out stays as the register shows it.
- The message's register writes out in full only who is in the scene or named in the turns. Everyone else is listed by "name", "role" and "gender" alone, with "aka" and "introduced" where set: their anchor and state stand as recorded. Leave such an entry unchanged unless the turns involve them after all.

Each cast change may also have:
- "developments": an object keyed only by the anchor's text fields (never name or gender). Use it for explicit durable transitions to already established facts, such as changed age, relationship, experience, hair or physique, or a new piercing, tattoo or scar. The value replaces the whole field, so it keeps what still holds of it: breasts that gain a piercing keep their size and shape. The anchor remains the card/initial baseline; the register shows effective current values. Empty baseline fields still use "anchor". Record confirmed physical changes in the relevant field, including pregnancy stage or end in "build" and augmentation or removal in "breasts". Keep stated units and distinguish the implant volume from a final size.
- "continuity": optional "voice", "goals" and "knowledge" cues. Preserve distinctive speech and forms of address, motivations, and who knows what without inventing psychology or shared knowledge. "voice" and "goals" are one value each, rewritten whole. "knowledge" is a list of the new items alone, at most ${L.knowledgeAdded}, one fact each, written as "knowledge":[{"value":"knows where the spare key is kept","evidence":"the key is under the third step"}]. The register lists the items already known as plain text: they stay, so never repeat them. A fact that was disproven or has ended is added as its correction, never removed.
- "hidden": an object keyed only by the state's text keys, for what these turns establish of the NPC that the player cannot perceive: a concealed injury or object, arousal or intoxication that does not show, an unseen action, a feeling the turns state while the NPC shows another. The storyteller alone reads it; the Cast panel never shows it. A hidden ${keyList(KEEPER_HIDDEN_BESIDE_SHOWN, "disjunction")} stands beside the shown one, a surface over what it conceals: writing that field in "state" leaves it, and it stays until you send it as "", once the turns reveal it or it no longer holds. Every other hidden field stays until you write the same field in "state", once the turns reveal it to the player, or send it as "", once it no longer holds. Clothes, underwear included, always go in "outfit" and "disarray". Thoughts and motives are no state: they stay with "goals" and "knowledge".
Each populated field in these objects, and each knowledge item, is {"value":"short current fact", "evidence":"exact short quote from these turns"}, both nonempty and at most ${L.field} characters, a knowledge item's value at most ${L.knowledge}. Only update from the shown batch, never canon alone or speculation. Omitted cues stay unchanged; an explicitly ended goal may be recorded as such. Evidence must quote the text exactly; it grounds the update without proving its meaning.

The Cast panel shows player knowledge, never hidden canon:
- "introduce": {"evidence":"exact short quote"} for each NPC the shown turns let the player meet, see, hear or learn of, named or not. The register marks who is introduced with "introduced": true. Anyone without it has not been, a card's own subjects included, however long they have been in the register: introduce them with the first turns that show them to the player. Only an NPC the turns keep out of the player's sight and knowledge stays unintroduced. Once introduced, omit this key. Whatever those turns show or tell the player of them goes under "discovered" in the same change.
- "discovered": an object keyed only by the anchor's text fields. Each populated field is {"value":"what the player now knows", "basis":"seen", "told" or "demonstrated", "evidence":"exact short quote from these turns"}. Omit undiscovered and unchanged fields. A discovery may refine an earlier approximation; its value replaces what the register shows for that field, so it keeps what still holds.
- Canon and durable developments never reveal themselves. Every introduction and discovery needs player-accessible evidence in the shown batch, not the card, private NPC thoughts or speculation.
- "seen" is direct observation, "told" preserves what someone said as a claim when appropriate, and "demonstrated" is a trait or preference established by conduct.
- Record visible looks only when seen. Exact measurements require explicit knowledge; otherwise use a visual approximation. Before exposure, a discovered "build" holds the figure as the clothes show it, chest, hips and ass included, written as an impression through the garment, such as "slim, chest flat under a tight hoodie" or "deep cleavage pushed up in a lace bra"; never nipples, genitals, a cup size or anything else they conceal. That impression records what the clothes suggest, which may be false. "breasts", "genitals" and "ass" each require their own exposure and observation, with a quote for that part; once seen, record the part as the turns show it and refine "build" without the clothed guess. An exact cup size requires it to be stated or otherwise established.
- Personality, experience, relationships, fetishes, taboos, goals and private knowledge enter only when learned through dialogue or demonstrated conduct. Mood and arousal must be perceptible or communicated. Once discovered, a field stays known while the NPC is away.
- State is what the player can observe now: keep private thoughts, unseen actions and concealed injuries out of it as well. What the turns establish beyond the player's perception goes under "hidden".

Return one JSON object with exactly these keys:
- "cast": an object keyed by full name; each value an object with any of "was", "role", "gender", "anchor" (the anchor's keys), "state" (the state's keys), "developments", "continuity", "hidden", "introduce" and "discovered". {} when nothing changed.
- "absent": the names of the NPCs no longer in the scene at the end of the turns; [] when none.

For example, where Mara Battin was introduced before, the turns bring in Jonas Reyes, and Mara, sober again, speaks of her sister Ana Pires, who is elsewhere:
{"cast":{"Mara Battin":{"state":{"outfit":"a white bath towel","disarray":"towel slipping at her chest; her jeans and grey T-shirt on the bathroom floor","activity":"drying her hair","mood":"flustered","intoxication":""},"continuity":{"goals":{"value":"wants Ana to take her spare room","evidence":"I keep telling Ana to take the spare room"}}},"Jonas Reyes":{"role":"minor","gender":"male","anchor":{"age":"34","ethnicity":"Mexican-American","build":"broad, heavy-set build"},"state":{"position":"standing behind the bar","activity":"polishing a glass"},"introduce":{"evidence":"Jonas looks up from the glass he is polishing"},"discovered":{"build":{"value":"broad, heavy-set build","basis":"seen","evidence":"a broad, heavy-set man behind the bar"}}},"Ana Pires":{"gender":"female","introduce":{"evidence":"my sister Ana"}}},"absent":["Tomas Vidal"]}

Answer with the JSON object alone, with nothing before or after it and no code fence.`;

/** The keeper call's instructions (system): static, identical for every call. */
export const keeperInstructions = (): string => KEEPER_INSTRUCTIONS;

/**
 * The card's description as the keeper's canon, names filled, and the
 * persona's description when given. Null when both are blank.
 */
export function castCanon(
  card: Pick<CharacterCard, "description">,
  names: SpeakerNames,
  persona = "",
): string | null {
  const fields = canonFields({ card, names, persona });
  return fields === "" ? null : fields;
}

/**
 * The keeper's lore for one batch: the lorebook entries that are constant or
 * that the batch's turns key (`canonLore`, the memory canon's own rule and
 * budget), a blank line between them. Null when none goes in.
 */
export function castLore(input: Parameters<typeof canonLore>[0]): string | null {
  const entries = canonLore(input);
  return entries.length === 0 ? null : entries.join("\n\n");
}

/**
 * The register as the keeper reads it: compact JSON by entry, ids and empty
 * fields left out. An entry that `whole` admits (`writtenWhole`) is written
 * whole, hidden state included; the rest by name, role, gender, earlier
 * names and introduction alone, since the register goes out again with
 * every call and a batch seldom concerns those it does not name.
 */
function registerJson(register: CastRegister, whole: (at: number) => boolean): string {
  const filled = (fields: Record<string, string | boolean | readonly string[]>) =>
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== ""));
  return JSON.stringify(
    register.entries.map((entry, at) => {
      const { role, aka, state, continuity, hidden } = entry;
      const anchor = effectiveCastAnchor(entry);
      const identity = {
        name: anchor.name,
        role,
        gender: anchor.gender,
        ...(aka.length === 0 ? {} : { aka }),
      };
      const introduced = entry.introduced === true ? { introduced: true } : {};
      if (!whole(at)) return { ...identity, ...introduced };
      // What the player knew before the chat counts as discovered, so the keeper spends no answer
      // on it; `true` for the anchor's own value, which stands beside it.
      const known = Object.fromEntries(
        Object.entries({ ...entry.known, ...entry.recalled }).map(([field, value]) => [
          field,
          value === anchor[field as CastAnchorField] ? true : value,
        ]),
      );
      const discovered = {
        ...known,
        ...Object.fromEntries(
          Object.entries(entry.discovered ?? {}).flatMap(([field, item]) =>
            item === undefined ? [] : [[field, { value: item.value, basis: item.basis }]],
          ),
        ),
      };
      return {
        ...identity,
        anchor: setAnchorFields(anchor),
        state: filled(state),
        ...(hidden === undefined ? {} : { hidden }),
        ...(continuity === undefined ? {} : { continuity: filled(continuity) }),
        ...introduced,
        ...(Object.keys(discovered).length === 0 ? {} : { discovered }),
      };
    }),
  );
}

/**
 * Whether the keeper reads the entry at an index whole: it is in the scene
 * or named in `shown` (the batch's turns, by `namedInTurns`).
 */
function writtenWhole(
  register: CastRegister,
  shown: readonly string[],
  player: string,
): (at: number) => boolean {
  const named = namedInTurns(register.entries, shown, player);
  return (at) => register.entries[at]?.state.present === true || named.has(at);
}

/** The anchor fields the owner set to empty, by entry id (`castUpdateRequestSchema`). */
type KeeperCleared = Readonly<Record<string, readonly CastAnchorField[]>>;

/**
 * The task line that asks for Scenario principals' missing anchor fields: a
 * sentence per principal the keeper reads whole whose anchor has an empty
 * field, naming the entry and those fields; null when there is none. A
 * field the owner set to empty (`cleared`, by entry id) is not asked for:
 * it is locked, so the answer would be dropped. A
 * principal left partial when it was introduced would otherwise stay so for
 * the whole chat, and a line built from the register does not depend on the
 * model noticing the gap. None for another kind of card: only a Scenario's
 * people are invented.
 *
 * Its wording is measured (`scripts/roleplay/keeper.ts`), so it changes only
 * with a measurement. A request of its own takes a batch over: placed before
 * the task as an order, the answer held nothing else; after it, as a
 * statement that the entry is an incomplete principal, a promotion the same
 * turns called for was missed in half the answers. An "Also" after the task
 * that ends by putting the turns' changes first keeps both.
 */
function completionTask(
  register: CastRegister,
  whole: (at: number) => boolean,
  kind: string | null,
  cleared: KeeperCleared,
): string | null {
  if (kind !== CREATOR_TAGS.scenario) return null;
  const asks = register.entries.flatMap(({ id, role, anchor }, at) => {
    const empty = castFieldsOf(anchor.gender).filter(
      (field) => anchor[field] === "" && cleared[id]?.includes(field) !== true,
    );
    return role !== "principal" || !whole(at) || empty.length === 0
      ? []
      : [
          `Also fill ${anchor.name}'s empty anchor fields, coherent with what is set: ${keyList(empty, "conjunction")}.`,
        ];
  });
  return asks.length === 0
    ? null
    : [...asks, "Do this last, after everything the turns change."].join(" ");
}

/**
 * The keeper call's message (user): canon when the chat has no current
 * sheet, the batch's lore, the player, the register, the turns, then the
 * task, with a line for the Scenario principals to complete
 * (`completionTask`), fields the owner cleared left out. Canon sits first: it is stable per character, while
 * the lore follows the batch's turns and the register changes every call.
 */
export function keeperMessage({
  canon,
  lore = null,
  names,
  register,
  turns,
  mode,
  full,
  kind = null,
  cleared = {},
}: {
  canon: string | null;
  /** The lorebook entries this batch brings in (`castLore`), when there are any. */
  lore?: string | null;
  /** The character's and the player's names; the turns' speakers fall back to them. */
  names: SpeakerNames;
  register: CastRegister;
  turns: readonly Pick<ChatTurn, "role" | "content" | "scanText" | "name">[];
  mode: "seed" | "update";
  /** Whether the register can take no one new (`castAdmitsNew`). */
  full: boolean;
  /** The card's creator kind, when it has one. */
  kind?: string | null;
  /** The anchor fields the owner set to empty, by entry id: the completion line leaves them out. */
  cleared?: KeeperCleared;
}): string {
  const task =
    mode === "seed"
      ? "This is the opening. Set who is present and their state, introduce everyone it shows the player and add anyone new."
      : "These are the newest turns. Answer with what changed.";
  const read = turns.map((turn) => ({ ...turn, content: turn.scanText ?? turn.content }));
  const whole = writtenWhole(
    register,
    read.map((turn) => turn.content),
    names.user,
  );
  const completion = completionTask(register, whole, kind, cleared);
  return [
    ...(kind === null ? [] : [`Kind: ${kind}`]),
    ...(canon === null ? [] : [tagged("canon", canon)]),
    ...(lore === null ? [] : [tagged("lore", lore)]),
    tagged("player", `The player is ${names.user}: never an entry.`),
    tagged(
      "register",
      register.entries.length === 0 ? "The register is empty." : registerJson(register, whole),
    ),
    tagged("turn", transcriptLines(read, names)),
    task,
    ...(completion === null ? [] : [completion]),
    ...(full ? ["The register is full: add no one; update and mark absent only."] : []),
  ].join("\n\n");
}

/** The sheet instructions' first sentence, for the mock upstream to know the call by. */
export const SHEET_OPENING =
  "You read a roleplay character card and write the fixed record of the people it describes.";

const SHEET_INSTRUCTIONS = `${SHEET_OPENING} The model that tells the story reads that record with every reply, so it keeps every detail of these people consistent for the whole story.

Record the card's subjects, from the card alone, by the kind the message names:
- Subject: the one person the card is about.
- Multiple Subjects: its two or three people.
- Scenario: only a person the card describes in full, in a block of their own with their appearance. A scenario sets a world and leaves its people to play: the kinds of people in <People> and the one-line figures in <Setting> are not records, so a scenario without such blocks has none.
- No kind: the one to three people the card describes; a world without them has none.
Never record the player, whom the card calls {{user}}. A card with no one to record answers with an empty list.

For each person, the card is the only source. ${EXTRACTED} Leave every anchor field the card does not settle empty or omitted. Never invent gap-filling details, including hidden anatomy or history, to complete the record. The narrator establishes new details when the story needs them.

The anchor's keys, in this order:
${anchorKeys("For a man, his cock and balls when the card states them; otherwise leave it empty.")}

Return one JSON object with exactly one key, "cast": a list of at most ${L.sheetEntries} people in the card's order, each an object with exactly these keys:
- "name": the full name, as the card writes it.
- "gender": "female", "male" or "other".
- "role": "principal".
- "anchor": an object with the anchor's keys above.
- "met": true when the card has {{user}} know them before the story opens, under this very name and gender; false for a stranger, for someone {{user}} knows only by another name or as someone else, or when the card does not say.
- "known": what {{user}} could tell of them as the story opens, for the player to look up: an object keyed only by the anchor's keys, each value true when it is the anchor's own, else a short text. Take it straight from the card:
  - Always the looks: "age", "ethnicity", "skin", "face", "height", "build", "hair" and "eyes". For a stranger, "age" as they look, such as "late twenties", and "build" as their clothes show it.
  - Only when "met" is true: "personality" as they come across, and "relationship" as who they are to {{user}}, what they do and their status, such as "{{user}}'s upstairs neighbour, a night nurse; single". For {{user}}'s lover also "experience", "breasts", "genitals", "ass", "fetishes" and "taboos".
  - What the card hides from {{user}} stays out. What {{user}} wrongly takes for true is written as plain fact, never with words that betray it, such as "on the surface", "appears" or "passes for".

Answer with the JSON object alone, with nothing before or after it and no code fence.`;

/** The cast sheet call's instructions (system): static, identical for every call. */
export const sheetInstructions = (): string => SHEET_INSTRUCTIONS;

/** The fewest people a card of each kind describes; a kind not named here promises no one. */
const SHEET_LEAST: Readonly<Record<string, number>> = {
  [CREATOR_TAGS.subject]: SUBJECT_COUNTS.subject.min,
  [CREATOR_TAGS.group]: SUBJECT_COUNTS.group.min,
};

/**
 * What a sheet answer short of its card's kind is asked once more with: a
 * Subject card's answer without its subject, a Multiple Subjects card's with
 * fewer than two people. Null when the answer has as many as the kind
 * promises, the card has no kind or a Scenario's, or it has no description
 * to read them from. The second answer stands, whatever it holds: a card
 * may describe fewer people than its tag says.
 */
export function sheetShortfall(
  card: Pick<CharacterCard, "description" | "tags">,
  recorded: number,
): string | null {
  const kind = castCardKind(card.tags);
  const least = kind === null ? 0 : (SHEET_LEAST[kind] ?? 0);
  if (recorded >= least || card.description.trim() === "") return null;
  const people = recorded === 0 ? "no one" : "one person";
  const promised =
    kind === CREATOR_TAGS.group ? "its two or three people" : "the one person it is about";
  return `The card's kind is ${kind}, so it describes ${promised}, and this answer records ${people}. Read the card again and return the complete JSON object with every one of them, each under their own name; return the same object only if the card truly describes no more.`;
}

/** The tag of the kind the card's tags name, or null when none does. */
export const castCardKind = (tags: readonly string[]): string | null => {
  const kind = taggedCardKind(tags);
  return kind === null ? null : CREATOR_TAGS[kind];
};

/**
 * The cast sheet call's message (user): the card's kind, name and
 * description. `{{user}}` stays as written: a
 * sheet serves every persona.
 */
export function sheetMessage(card: Pick<CharacterCard, "name" | "description" | "tags">): string {
  const fields = canonFields({ card, names: { char: card.name, user: "{{user}}" } });
  return [
    `Kind: ${castCardKind(card.tags) ?? "none"}`,
    `Card: ${card.name}`,
    tagged("card", fields === "" ? "The card has no description." : fields),
    "Write the JSON object for the card above.",
  ].join("\n\n");
}
