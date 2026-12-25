import { z } from "zod";
import { isRecord } from "../card/json.ts";
import { withoutUndefined } from "../json.ts";
import { clampKeys, clampText, cutText } from "../memory/clamp.ts";
import { saysGone, withoutFiller } from "./filler.ts";
import { castKey } from "./key.ts";
import { castFieldLimit, CAST_LIMITS as L } from "./limits.ts";
import { asSeenStranger } from "./measures.ts";

/*
 * The cast register's shapes: one entry per NPC, a fixed anchor and a
 * volatile state, and the two answers that write them (the keeper's changes,
 * the sheet's entries). Chat content once filled from a chat: tab and request
 * memory only. `chat.ts` imports this file, so it imports nothing that
 * imports `chat.ts`.
 */

const field = z.string().trim().max(L.field);
/** An anchor or state field's text, within its key's bound. */
const text = (key: string) => z.string().trim().max(castFieldLimit(key));
const name = z.string().trim().min(1).max(L.name);

/** Fixed once written: the keeper fills empty fields, never rewrites set ones. */
export const castAnchorSchema = z.strictObject({
  /** The full name, as the chat writes it. */
  name,
  gender: z.enum(["female", "male", "other"]),
  age: text("age"),
  ethnicity: text("ethnicity"),
  skin: text("skin"),
  face: text("face"),
  /** Sexual experience. */
  experience: text("experience"),
  /** Relationship status. */
  relationship: text("relationship"),
  height: text("height"),
  weight: text("weight"),
  build: text("build"),
  hair: text("hair"),
  eyes: text("eyes"),
  /** The body beneath the clothes, a field per part, so each is learned and changed on its own. */
  breasts: text("breasts"),
  /** "" for a male until a turn or the card establishes it. */
  genitals: text("genitals"),
  ass: text("ass"),
  /** Keywords. */
  personality: text("personality"),
  /** Keywords. */
  fetishes: text("fetishes"),
  /** Keywords; "none" for someone who has none, "" while nobody has said. */
  taboos: text("taboos"),
});
export type CastAnchor = z.infer<typeof castAnchorSchema>;
export type CastGender = CastAnchor["gender"];

/**
 * The anchor's text fields, each optional: durable story changes, separate
 * from the card/initial baseline (tab memory only), and the anchor a keeper
 * change or a sheet item carries.
 */
const castDevelopmentsSchema = castAnchorSchema.omit({ name: true, gender: true }).partial();
type CastDevelopments = z.infer<typeof castDevelopmentsSchema>;

/** By anchor field, what the player knows or sees: `true` for the anchor's own value, else its text. */
export const castKnownSchema = z.strictObject(
  Object.fromEntries(
    Object.keys(castDevelopmentsSchema.shape).map((key) => [
      key,
      z.union([z.literal(true), text(key).min(1)]).exactOptional(),
    ]),
  ) as Record<
    keyof CastDevelopments,
    z.ZodExactOptional<z.ZodUnion<readonly [z.ZodLiteral<true>, z.ZodString]>>
  >,
);
export type CastKnown = z.infer<typeof castKnownSchema>;

/** A remembered person: fixed details only, name and gender required, with no chat identity or scene state. */
export const rememberedCastAnchorSchema = castAnchorSchema.partial().extend({
  name: castAnchorSchema.shape.name,
  gender: castAnchorSchema.shape.gender,
});
/** The same person as a notebook line holds them, with what the player has learned of them. */
export const rememberedCastSchema = rememberedCastAnchorSchema.extend({
  known: castKnownSchema.exactOptional(),
});
export type RememberedCast = z.infer<typeof rememberedCastSchema>;

/**
 * Compact continuity cues, never part of a stored sheet or memory Cast line.
 * Voice and goals are one text each, rewritten whole; knowledge is a list
 * that grows by item, oldest first.
 */
export const castContinuitySchema = z.strictObject({
  voice: field.exactOptional(),
  goals: field.exactOptional(),
  knowledge: z.array(text("knowledge").min(1)).max(L.knowledgeItems).exactOptional(),
});

/** A grounded value for the field `key`: its text within the key's bound, evidence within `field`. */
const groundedValue = (key: string) =>
  z.strictObject({
    value: text(key).min(1),
    evidence: z.string().trim().min(1).max(L.field),
  });
type GroundedValue = ReturnType<ReturnType<typeof groundedValue>["exactOptional"]>;
type HiddenValue = z.ZodExactOptional<
  z.ZodUnion<readonly [ReturnType<typeof groundedValue>, z.ZodLiteral<"">]>
>;
const discoveryValue = (key: string) =>
  groundedValue(key).extend({
    basis: z.enum(["seen", "told", "demonstrated"]),
  });
type DiscoveryValue = ReturnType<ReturnType<typeof discoveryValue>["exactOptional"]>;
const discoveriesChange = z.strictObject(
  Object.fromEntries(
    Object.keys(castDevelopmentsSchema.shape).map((key) => [
      key,
      discoveryValue(key).exactOptional(),
    ]),
  ) as Record<keyof CastDevelopments, DiscoveryValue>,
);
export type CastDiscoveries = z.infer<typeof discoveriesChange>;
const introduction = z.strictObject({ evidence: z.string().trim().min(1).max(L.field) });
const developmentsChange = z.strictObject(
  Object.fromEntries(
    Object.keys(castDevelopmentsSchema.shape).map((key) => [
      key,
      groundedValue(key).exactOptional(),
    ]),
  ) as Record<keyof CastDevelopments, GroundedValue>,
);
const continuityChange = z.strictObject({
  voice: groundedValue("voice").exactOptional(),
  goals: groundedValue("goals").exactOptional(),
  /** Items to add; the entry keeps the ones it has. */
  knowledge: z.array(groundedValue("knowledge")).max(L.knowledgeAdded).exactOptional(),
});

/** Volatile: the keeper rewrites what changed. */
export const castStateSchema = z.strictObject({
  present: z.boolean(),
  /** Every garment worn now, underwear and footwear included. */
  outfit: text("outfit"),
  /** The clothes' state while not worn as normal: undone, pushed aside, wet, torn; pieces taken off and where. */
  disarray: text("disarray"),
  position: text("position"),
  activity: text("activity"),
  mood: text("mood"),
  arousal: text("arousal"),
  injuries: text("injuries"),
  intoxication: text("intoxication"),
});
export type CastState = z.infer<typeof castStateSchema>;

/** The state's text fields, in state order. */
export type CastStateField = Exclude<keyof CastState, "present">;
export const CAST_STATE_FIELDS = Object.keys(castStateSchema.shape).filter(
  (key): key is CastStateField => key !== "present",
);

/**
 * The state fields whose hidden value stands beside a shown one, in state
 * order: a surface and what it conceals, such as a smile over anger or a
 * seat taken over the place it was chosen to watch. Writing the shown field
 * leaves such a hidden field in place. The other fields are facts a reveal
 * replaces, or an action that is over in a moment, so writing the shown
 * field ends their hidden one unless the same change sends it again.
 */
export const CAST_HIDDEN_BESIDE_SHOWN: readonly CastStateField[] = ["position", "mood"];

/**
 * The hidden fields that belong to the scene an entry is in, in state order:
 * where it stood and what it did unseen. They end when the entry leaves the
 * scene; its other hidden fields stay with it and return with it.
 */
export const CAST_HIDDEN_OF_SCENE: readonly CastStateField[] = ["position", "activity"];

/**
 * What the turns established of an NPC beyond the player's perception, by
 * the state's text keys: read by the narrator and the keeper alone, never
 * by the panel's roster and record fields, a scene picture, a memory call
 * or a stored sheet. The owner may look at it in the record's folded
 * section of its own and end a field there, never edit one.
 */
const castHiddenSchema = z.strictObject(
  Object.fromEntries(CAST_STATE_FIELDS.map((key) => [key, text(key).min(1).exactOptional()])) as {
    [K in CastStateField]: z.ZodExactOptional<z.ZodString>;
  },
);
/** A hidden field as a change writes it: a grounded value, or "" once it no longer holds. */
const hiddenChange = z.strictObject(
  Object.fromEntries(
    CAST_STATE_FIELDS.map((key) => [
      key,
      z.union([groundedValue(key), z.literal("")]).exactOptional(),
    ]),
  ) as Record<CastStateField, HiddenValue>,
);

export const castEntrySchema = z.strictObject({
  /** Assigned once at creation (an injected id function); never changes, renames included. */
  id: z.uuid(),
  role: z.enum(["principal", "minor"]),
  anchor: castAnchorSchema,
  developments: castDevelopmentsSchema.exactOptional(),
  continuity: castContinuitySchema.exactOptional(),
  /** Player knowledge in this chat; canonical anchor fields stay complete. */
  introduced: z.boolean().exactOptional(),
  discovered: discoveriesChange.exactOptional(),
  /**
   * What the player knows of them before the chat finds anything out, by the
   * anchor's text fields, as the card's sheet says it. The record shows it
   * where no discovery stands (`discoveredCastAnchor`); what the card keeps
   * from the player is not in it.
   */
  known: castDevelopmentsSchema.exactOptional(),
  /**
   * What the player learned of them in earlier chats, as the memory notebook
   * keeps it. Apart from `known`, which is the card's word alone and changes
   * with it. It shows above `known` and below what this chat discovers.
   */
  recalled: castDevelopmentsSchema.exactOptional(),
  /** The player knows them from before this chat, so `known` shows before a scene has them in it. */
  met: z.boolean().exactOptional(),
  /** Earlier names the chat used for this entry, for resolution. */
  aka: z.array(name).max(L.aka).default([]),
  /**
   * When the entry was last in the scene, as a count of keeper batches: one
   * past the register's highest, set on everyone present after a batch;
   * unset for someone never in a scene. It orders retirement alone: no
   * prompt and no sheet carries it.
   */
  seen: z.number().int().nonnegative().exactOptional(),
  state: castStateSchema,
  hidden: castHiddenSchema.exactOptional(),
});
export type CastEntry = z.infer<typeof castEntrySchema>;

/** Introduction order; the panel and both prompt texts keep it. */
export const castRegisterSchema = z.strictObject({
  entries: z.array(castEntrySchema).max(L.entries),
});
export type CastRegister = z.infer<typeof castRegisterSchema>;

/** The anchor's text fields, in the present block's order. */
export type CastAnchorField = Exclude<keyof CastAnchor, "name" | "gender">;
export const CAST_ANCHOR_FIELDS = Object.keys(castAnchorSchema.shape).filter(
  (key): key is CastAnchorField => key !== "name" && key !== "gender",
);

/** The body beneath the clothes: what only undressing shows, and what no discovery guesses at. */
export const CAST_BODY_FIELDS = [
  "breasts",
  "genitals",
  "ass",
] as const satisfies readonly CastAnchorField[];

/** The anchor's fields someone of this gender can have, so nobody asks a man for breasts. */
export const castFieldsOf = (gender: CastGender): readonly CastAnchorField[] =>
  gender === "male"
    ? CAST_ANCHOR_FIELDS.filter((field) => field !== "breasts")
    : CAST_ANCHOR_FIELDS;

/** An anchor with every text field empty. */
export const emptyCastAnchor = (anchorName: string, gender: CastGender): CastAnchor => ({
  name: anchorName,
  gender,
  ...(Object.fromEntries(CAST_ANCHOR_FIELDS.map((key) => [key, ""])) as Record<
    CastAnchorField,
    string
  >),
});

/** A state with every text field empty. */
export const emptyCastState = (present: boolean): CastState => ({
  present,
  ...(Object.fromEntries(CAST_STATE_FIELDS.map((key) => [key, ""])) as Record<
    CastStateField,
    string
  >),
});

const changeSchema = z.strictObject({
  /** The entry's earlier name, when the chat learned the full one ("Ilse" to "Ilse Brandt"). */
  was: name.exactOptional(),
  role: castEntrySchema.shape.role.exactOptional(),
  gender: castAnchorSchema.shape.gender.exactOptional(),
  anchor: castDevelopmentsSchema.exactOptional(),
  state: castStateSchema.partial().exactOptional(),
  developments: developmentsChange.exactOptional(),
  continuity: continuityChange.exactOptional(),
  hidden: hiddenChange.exactOptional(),
  introduce: introduction.exactOptional(),
  discovered: discoveriesChange.exactOptional(),
});
export type CastChange = z.infer<typeof changeSchema>;

/** The keeper's answer: changes only. */
export const castChangesSchema = z.strictObject({
  /** By full name: fields to set on that NPC, a new NPC's whole anchor. */
  cast: z.record(name, changeSchema),
  /** Names no longer in the scene at the end of the turn. */
  absent: z.array(name).default([]),
});
export type CastChanges = z.infer<typeof castChangesSchema>;

/** How models write a gender beyond the schema's three words, in lower case. */
const GENDER_WORDS = new Map<string, CastGender>([
  ["female", "female"],
  ["f", "female"],
  ["woman", "female"],
  ["girl", "female"],
  ["male", "male"],
  ["m", "male"],
  ["man", "male"],
  ["boy", "male"],
  ["other", "other"],
]);

/** A gender as the schema names it, whatever its case; undefined for a word it does not know. */
const readGender = (value: unknown): CastGender | undefined =>
  typeof value === "string" ? GENDER_WORDS.get(value.trim().toLowerCase()) : undefined;

/** A model's text for `key` within its bound, "" where it only says that nothing is known. */
const clampField = (key: string, value: unknown): unknown => {
  const clamped = clampText(value, castFieldLimit(key));
  return typeof clamped === "string" ? withoutFiller(clamped) : clamped;
};

/**
 * A state field's text: "" where it says the thing is gone, which ends it,
 * and undefined where it only says that nothing is known, which says nothing
 * of what was there.
 */
const clampState = (key: string, value: unknown): unknown => {
  const clamped = clampText(castFieldText(value), castFieldLimit(key));
  if (typeof clamped !== "string") return clamped;
  return saysGone(key, clamped) ? "" : withoutFiller(clamped) || undefined;
};

/** A field a model wrote as a list of strings, such as personality keywords, as one comma-joined text. */
export const castFieldText = (value: unknown): unknown =>
  Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value.join(", ")
    : value;

const fieldClamps = (keys: readonly string[]) =>
  Object.fromEntries(
    keys.map((key) => [key, (value: unknown) => clampField(key, castFieldText(value))]),
  );
const anchorClamps = fieldClamps(CAST_ANCHOR_FIELDS);
const keep = (value: unknown): unknown => value;

/** A name cut to its bound; a blank one is none. */
const clampName = (value: unknown): unknown => clampText(value, L.name);

/** One change within bounds: unknown keys dropped, strings cut, a blank `was` and an unreadable gender none. */
function clampChange(value: unknown): unknown {
  const groundedClamp = (key: string) => (item: unknown) =>
    clampKeys(item, {
      value: (value) => clampField(key, value),
      evidence: (value) => clampText(value, L.field),
    });
  const groundedClamps = (keys: readonly string[]) =>
    Object.fromEntries(keys.map((key) => [key, groundedClamp(key)]));
  const usable = (key: string) => (item: unknown) => groundedValue(key).validate(item);
  // An ungrounded development or continuity cue says nothing, but must not discard
  // the NPC's valid anchor, state or other cues.
  const grounded = (fields: unknown): unknown =>
    isRecord(fields)
      ? Object.fromEntries(Object.entries(fields).filter(([key, item]) => usable(key)(item)))
      : fields;
  // Knowledge is a list of items to add: one item written alone is a list of one, an unusable
  // item says nothing, and the first `knowledgeAdded` are kept.
  const knowledge = (items: unknown): unknown =>
    (Array.isArray(items) ? items : [items])
      .map(groundedClamp("knowledge"))
      .filter(usable("knowledge"))
      .slice(0, L.knowledgeAdded);
  // A hidden field ends as "": so does a blank string and an item whose value is blank. Any
  // other string has no evidence and says nothing.
  const hidden = (key: string) => (item: unknown) => {
    if (typeof item === "string") return item.trim() === "" ? "" : undefined;
    if (!isRecord(item)) return item;
    const value = clampState(key, item.value);
    return value === "" ? "" : { value, evidence: clampText(item.evidence, L.field) };
  };
  const clamped = clampKeys(value, {
    was: clampName,
    role: keep,
    gender: readGender,
    anchor: (anchor) => clampKeys(anchor, anchorClamps),
    state: (state) => {
      const clamped = clampKeys(state, {
        present: keep,
        ...Object.fromEntries(
          CAST_STATE_FIELDS.map((key) => [key, (value: unknown) => clampState(key, value)]),
        ),
      });
      return isRecord(clamped) ? withoutUndefined(clamped) : clamped;
    },
    developments: (fields) => grounded(clampKeys(fields, groundedClamps(CAST_ANCHOR_FIELDS))),
    continuity: (fields) => {
      const cues = grounded(clampKeys(fields, groundedClamps(["voice", "goals"])));
      return isRecord(cues) && isRecord(fields) && "knowledge" in fields
        ? { ...cues, knowledge: knowledge(fields.knowledge) }
        : cues;
    },
    hidden: (fields) => {
      const clamped = clampKeys(
        fields,
        Object.fromEntries(CAST_STATE_FIELDS.map((key) => [key, hidden(key)])),
      );
      return isRecord(clamped)
        ? Object.fromEntries(
            Object.entries(clamped).filter(([key, item]) => item === "" || usable(key)(item)),
          )
        : clamped;
    },
    introduce: (item) => clampKeys(item, { evidence: (value) => clampText(value, L.field) }),
    discovered: (fields) => {
      const clamped = clampKeys(
        fields,
        Object.fromEntries(
          CAST_ANCHOR_FIELDS.map((key) => [
            key,
            (item: unknown) =>
              clampKeys(item, {
                value: (value) => clampField(key, value),
                basis: keep,
                evidence: (value) => clampText(value, L.field),
              }),
          ]),
        ),
      );
      if (!isRecord(clamped)) return clamped;
      // An unusable discovery cannot establish player knowledge, but must not discard
      // the NPC's valid anchor, introduction, state or other discoveries.
      return Object.fromEntries(
        Object.entries(clamped).filter(([key, item]) => discoveryValue(key).validate(item)),
      );
    },
  });
  if (isRecord(clamped) && clamped.was === "") delete clamped.was;
  // A gender it cannot read says nothing: the entry keeps the one it has.
  if (isRecord(clamped) && clamped.gender === undefined) delete clamped.gender;
  // An introduction without evidence cannot introduce anyone, but must not discard the NPC.
  if (isRecord(clamped) && "introduce" in clamped && !introduction.validate(clamped.introduce))
    delete clamped.introduce;
  return clamped;
}

/**
 * An answer whose `cast` object holds the `absent` list: what a model one
 * closing brace short writes. The list moves to where the answer's shape
 * has it; no NPC's change is a list.
 */
function withHoistedAbsent(value: unknown): unknown {
  if (!isRecord(value) || "absent" in value || !isRecord(value.cast)) return value;
  const { absent, ...cast } = value.cast;
  return Array.isArray(absent) ? { ...value, cast, absent } : value;
}

/**
 * The keeper's answer, parsed from JSON, brought within `CAST_LIMITS` before
 * `castChangesSchema` reads it: strings cut, keys the schema does not name
 * dropped, blank names, unreadable genders and unusable introductions,
 * discovery items, developments, continuity cues and hidden fields dropped, a
 * knowledge item written alone read as a list of one and the list cut to
 * `knowledgeAdded`, a field written as a list of strings joined, a change
 * that is no object dropped, an `absent` list inside `cast` moved out, `cast`
 * capped at `entries`. Other values it cannot mend still fail the schema.
 */
export const clampCastChanges = (value: unknown): unknown =>
  clampKeys(withHoistedAbsent(value), {
    cast: (cast) =>
      isRecord(cast)
        ? Object.fromEntries(
            Object.entries(cast)
              .map(([key, change]) => [clampName(key), clampChange(change)] as const)
              // A change that is no object says nothing of anyone, and must not discard the others.
              .filter(([key, change]) => key !== "" && isRecord(change))
              .slice(0, L.entries),
          )
        : cast,
    absent: (absent) =>
      Array.isArray(absent)
        ? absent
            .map(clampName)
            .filter((item) => item !== "")
            .slice(0, L.entries)
        : absent,
  });

const sheetItemSchema = z.strictObject({
  name,
  gender: castAnchorSchema.shape.gender,
  role: castEntrySchema.shape.role.default("principal"),
  anchor: castDevelopmentsSchema,
  /** Whether the card has the player know them already when the story opens. */
  met: z.boolean().default(false),
  known: castKnownSchema.default({}),
});

/** What the sheet call returns: the card's subjects, their anchors and what the player knows of them. */
export const castSheetAnswerSchema = z.strictObject({
  cast: z.array(sheetItemSchema).max(L.sheetEntries),
});
export type CastSheetAnswer = z.infer<typeof castSheetAnswerSchema>;

/** A stored sheet entry: an entry without its state. */
export const castSheetEntrySchema = castEntrySchema.omit({
  state: true,
  developments: true,
  continuity: true,
  introduced: true,
  discovered: true,
  recalled: true,
  seen: true,
  hidden: true,
});
export type CastSheetEntry = z.infer<typeof castSheetEntrySchema>;
/** Someone laid over a chat's register: of the card's sheet, or remembered, with what the player learned of them before. */
export type CastSeedEntry = CastSheetEntry & Pick<CastEntry, "recalled">;

/**
 * A text that opens by saying the field is not known, as models write one
 * they should leave out. What an aside in brackets adds, `withoutFiller` weighs.
 */
const NOT_KNOWN = /^(?:\w+ )?(?:unknown|unclear|not known)\s*(?:[.,;:].*)?$/i;

/**
 * What the player knows as a sheet answer writes it: by anchor field, `true`
 * or a text within the field's bound. A bare list of fields reads as `true`
 * for each, and the word written as a text as itself. Anything else says
 * nothing, and must not discard the person.
 */
export function clampCastKnown(value: unknown): Record<string, string | true> {
  const fields = Array.isArray(value)
    ? Object.fromEntries(
        value.flatMap((key): [string, true][] => (typeof key === "string" ? [[key, true]] : [])),
      )
    : value;
  if (!isRecord(fields)) return {};
  return Object.fromEntries(
    CAST_ANCHOR_FIELDS.flatMap((key): [CastAnchorField, string | true][] => {
      const raw = castFieldText(fields[key]);
      // What opens by saying it is not known says nothing the player could look up.
      if (typeof raw === "string" && NOT_KNOWN.test(raw.trim())) return [];
      const said = clampField(key, raw);
      if (said === true || said === "true") return [[key, true]];
      return typeof said === "string" && said !== "" && said !== "false" ? [[key, said]] : [];
    }),
  );
}

/**
 * The sheet call's answer, parsed from JSON, brought within `CAST_LIMITS`
 * before `castSheetAnswerSchema` reads it: strings cut, unknown keys
 * dropped, a missing or unreadable gender `other`, nameless and duplicate people (by
 * `castKey`, first wins) dropped, at most `sheetEntries` kept, and what the
 * player knows cut to the anchor's fields (`clampCastKnown`).
 */
export const clampCastSheetAnswer = (value: unknown): unknown =>
  clampKeys(value, {
    cast: (cast) => {
      if (!Array.isArray(cast)) return cast;
      const seen = new Set<string>();
      return cast
        .map((item) => {
          const clamped = clampKeys(item, {
            name: clampName,
            gender: readGender,
            role: keep,
            anchor: (anchor) => clampKeys(anchor, anchorClamps),
            met: (met) => met === true,
            known: clampCastKnown,
          });
          if (isRecord(clamped)) clamped.gender ??= "other";
          return clamped;
        })
        .filter((item) => {
          if (!isRecord(item)) return true;
          if (typeof item.name !== "string") return true;
          if (item.name === "") return false;
          const key = castKey(item.name);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .slice(0, L.sheetEntries);
    },
  });

/** The fields of a partial anchor that hold text. */
export const setAnchorFields = (
  anchor: Partial<Record<CastAnchorField, string | undefined>>,
): Partial<Record<CastAnchorField, string>> =>
  Object.fromEntries(
    CAST_ANCHOR_FIELDS.flatMap((key) => {
      const value = anchor[key];
      return value === undefined || value === "" ? [] : [[key, value]];
    }),
  );

/** What a stranger can be known by: the looks a person shows. Traits, ties and history are for someone met. */
export const STRANGER_KNOWS: readonly CastAnchorField[] = [
  "age",
  "ethnicity",
  "skin",
  "face",
  "height",
  "build",
  "hair",
  "eyes",
];

/**
 * The sheet answer as stored entries: one per person in order, `id` from
 * `newId`, missing anchor fields empty, what the player knows as texts: a
 * `true` is the anchor's own value, and nothing where the anchor has none.
 * A field the answer leaves out is not known, whoever they are, and a
 * stranger is known by looks alone (`STRANGER_KNOWS`), as sight tells them.
 * `clampCastSheetAnswer` already dropped duplicates and
 * `castSheetAnswerSchema` bounds the count.
 */
export const sheetEntriesFromAnswer = (
  answer: CastSheetAnswer,
  newId: () => string,
): CastSheetEntry[] =>
  answer.cast.map((item) => {
    const anchor = { ...emptyCastAnchor(item.name, item.gender), ...setAnchorFields(item.anchor) };
    const known: Partial<Record<CastAnchorField, string>> = {};
    for (const key of CAST_ANCHOR_FIELDS) {
      const said = item.met || STRANGER_KNOWS.includes(key) ? item.known[key] : undefined;
      const value = said === true ? anchor[key] : said || "";
      // A stranger is known by sight, which estimates what the card has to the unit.
      const told = item.met ? value : asSeenStranger(key, value);
      if (told !== "") known[key] = told;
    }
    return {
      id: newId(),
      role: item.role,
      anchor,
      aka: [],
      ...(Object.keys(known).length === 0 ? {} : { known }),
      ...(item.met ? { met: true } : {}),
    };
  });

/** An owner's correction of an entry's fields, as the panel writes it. */
export interface CastCorrectionPatch {
  anchor?: Partial<CastAnchor>;
  state?: Partial<CastState>;
}

/**
 * An owner's correction within `CAST_LIMITS`, as the register's schema takes
 * it: every text trimmed and cut to its bound. Null for a blank name, which
 * no entry may have.
 */
export function clampCastCorrection(patch: CastCorrectionPatch): CastCorrectionPatch | null {
  const anchor: Partial<CastAnchor> = { ...patch.anchor };
  for (const key of CAST_ANCHOR_FIELDS) {
    const value = anchor[key];
    if (value !== undefined) anchor[key] = cutText(value, castFieldLimit(key));
  }
  if (anchor.name !== undefined) {
    anchor.name = cutText(anchor.name, L.name);
    if (anchor.name === "") return null;
  }
  const state: Partial<CastState> = { ...patch.state };
  for (const key of CAST_STATE_FIELDS) {
    const value = state[key];
    if (value !== undefined) state[key] = cutText(value, castFieldLimit(key));
  }
  return {
    ...(patch.anchor === undefined ? {} : { anchor }),
    ...(patch.state === undefined ? {} : { state }),
  };
}
