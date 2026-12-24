import { tagged } from "../prompt/tagged.ts";
import { effectiveCastAnchor, namedInTurns } from "./effective.ts";
import {
  CAST_ANCHOR_FIELDS,
  CAST_STATE_FIELDS,
  type CastAnchor,
  type CastAnchorField,
  type CastEntry,
  type CastRegister,
  type CastState,
  type CastStateField,
  emptyCastAnchor,
  emptyCastState,
} from "./register.ts";

/*
 * The register as the narrator and the scene picture read it: the fixed
 * anchors as a source block, the volatile state as a depth-1 line, the
 * present people's looks as scene notes. Chat content: built for one
 * request, never stored. One rendering rule for all three: a field under
 * its key, "; " between fields.
 */

/** An age as the line prints it: a bare number as "N years old", any other wording as written. */
const ageText = (age: string): string => (/^\d+$/.test(age) ? `${age} years old` : age);

/** An anchor field as a line prints it. */
const anchorText = (anchor: CastAnchor, field: CastAnchorField): string =>
  field === "age" ? ageText(anchor.age) : anchor[field];

/**
 * A field under its key, as the narrator's lines print it; "" for an empty
 * one. A value that opens with its own key, as "fetishes: none; taboos:
 * none" does, stands as written.
 */
const labelled = (label: string, value: string): string =>
  value === "" || value.toLowerCase().startsWith(`${label}:`) ? value : `${label}: ${value}`;

/** A narrator line: its parts, empty ones left out. Values hold commas of their own, so "; " parts them. */
const line = (parts: readonly string[]): string => parts.filter((part) => part !== "").join("; ");

/** The anchor fields given, each under its key. */
const anchorParts = (anchor: CastAnchor, fields: readonly CastAnchorField[]): string[] =>
  fields.map((field) => labelled(field, anchorText(anchor, field)));

/**
 * What `<cast>` holds of a minor entry beyond name and gender: enough to
 * know them by. The block sits before the chat history and goes out with
 * every reply, so it keeps the full anchor for principals alone.
 */
const MINOR_IDENTITY: readonly CastAnchorField[] = ["age", "build", "hair"];
/** A minor's other anchor fields: the narrator reads them in `Cast now` while the entry is present. */
const MINOR_DETAILS = CAST_ANCHOR_FIELDS.filter((field) => !MINOR_IDENTITY.includes(field));

/** What follows the name on the line of an entry's hidden state. */
const HIDDEN_LABEL = "hidden from the player";

/** An entry's baseline line: the name, the gender once known, then the fields its role carries. */
const anchorLine = ({ anchor, role }: CastEntry): string =>
  line([
    anchor.name,
    anchor.gender === "other" ? "" : `gender: ${anchor.gender}`,
    ...anchorParts(anchor, role === "minor" ? MINOR_IDENTITY : CAST_ANCHOR_FIELDS),
  ]);

const header =
  "Every NPC's card or initial baseline, the player excepted and minor figures in brief: preserve these details unless current durable overrides in Cast now take precedence for changed fields.";
const opening = (behind: boolean) =>
  behind
    ? "Cast now, recorded before the latest reply; where the latest turns differ, they win:"
    : "Cast now:";

/**
 * The `<cast>` source block: one line per entry in register order, present
 * and away alike (an away NPC may return); a principal's whole baseline
 * anchor, a minor's identity. "" for an empty register. It changes only
 * when an entry does, so a provider's prefix cache keeps it.
 */
export function castAnchorsText(register: CastRegister): string {
  if (register.entries.length === 0) return "";
  return tagged("cast", [header, ...register.entries.map(anchorLine)].join("\n"));
}

/**
 * A present entry's lines: its state in state order, then what the turns
 * established beyond the player's perception.
 */
function presentLines(entry: CastEntry): string[] {
  const { name } = entry.anchor;
  const state = line([
    name,
    "present",
    ...CAST_STATE_FIELDS.map((field) => labelled(field, entry.state[field])),
  ]);
  const hidden = line(
    CAST_STATE_FIELDS.map((field) => labelled(field, entry.hidden?.[field] ?? "")),
  );
  return [state, ...(hidden === "" ? [] : [`${name} ${HIDDEN_LABEL}: ${hidden}`])];
}

function detailsOf(entry: CastEntry): string[] {
  if (entry.role !== "minor") return [];
  const details = line(anchorParts(effectiveCastAnchor(entry), MINOR_DETAILS));
  return details === "" ? [] : [`${entry.anchor.name} details: ${details}`];
}

function continuityLines(entry: CastEntry, named: ReadonlySet<string>): string[] {
  const effective = effectiveCastAnchor(entry);
  const overrides = Object.keys(entry.developments ?? {}).map((key) => {
    const field = key as keyof NonNullable<CastEntry["developments"]>;
    return `${field}: ${effective[field] || "unknown"}`;
  });
  const {
    voice = "",
    goals = "",
    knowledge = [],
  } = (entry.state.present || named.has(entry.id) ? entry.continuity : undefined) ?? {};
  const cues = [
    labelled("voice", voice),
    labelled("goals", goals),
    ...knowledge.map((item) => labelled("knowledge", item)),
  ].filter((cue) => cue !== "");
  return [
    ...(overrides.length === 0
      ? []
      : [`${effective.name} current durable overrides: ${overrides.join("; ")}`]),
    ...(cues.length === 0 ? [] : [`${effective.name} continuity: ${cues.join("; ")}`]),
  ];
}

/**
 * The `Cast now` message the narrator reads at depth 1: every entry's
 * durable overrides, cues and minor details for present or recently named
 * people, scene state for present people only, then the away ones by name.
 * "" for an empty register. `behind` says the register was read before the
 * newest reply: the opening line then puts the latest turns first.
 */
export function castStateText(
  register: CastRegister,
  behind = false,
  named = new Set<string>(),
): string {
  if (register.entries.length === 0) return "";
  const present = register.entries.filter((entry) => entry.state.present);
  const away = register.entries.filter((entry) => !entry.state.present);
  const lines = [
    ...register.entries.flatMap((entry) => continuityLines(entry, named)),
    ...present.flatMap((entry) => [...presentLines(entry), ...detailsOf(entry)]),
    ...away.flatMap((entry) => (named.has(entry.id) ? detailsOf(entry) : [])),
    ...(away.length === 0 ? [] : [`Away: ${away.map((entry) => entry.anchor.name).join(", ")}`]),
  ];
  return `[${opening(behind)}\n${lines.join("\n")}]`;
}

/** Request-only selection. Keep register order in the prefix even when priority changes. */
export function narratorCast(
  register: CastRegister,
  shown: readonly string[],
  player: string,
  behind: boolean,
  budget?: { limit: number; count: (text: string) => number },
): { anchors: string; state: string; tokens?: number } {
  const { entries } = register;
  const latest = namedInTurns(entries, shown.slice(-1), player);
  const mentions = new Set([...latest, ...namedInTurns(entries, shown.slice(0, -1), player)]);
  const requested = new Set(entries.filter((_, at) => latest.has(at)));
  const named = new Set(entries.filter((_, at) => mentions.has(at)).map((entry) => entry.id));
  const render = (selected: CastRegister) => ({
    anchors: castAnchorsText(selected),
    state: castStateText(selected, behind, named),
  });
  if (budget === undefined || entries.length === 0) return render(register);
  const { count, limit } = budget;
  // Charge the shared wrappers once, then each row once. The final prompt
  // fit additionally counts message framing, preset templates and joins.
  const overhead = count(tagged("cast", header)) + count(`[${opening(behind)}\nAway: ]`);
  let room = limit - overhead;
  const priority = (entry: CastEntry) =>
    requested.has(entry)
      ? 4
      : entry.state.present
        ? 3
        : named.has(entry.id)
          ? 2
          : entry.role === "principal" || entry.developments
            ? 1
            : 0;
  const ranked = entries.toSorted(
    (a, b) => priority(b) - priority(a) || (b.seen ?? 0) - (a.seen ?? 0),
  );
  const selected = new Map<CastEntry, CastEntry>();
  const admit = (entry: CastEntry, candidate: CastEntry) => {
    const tokens =
      count(`${anchorLine(candidate)}\n`) +
      count(
        [
          ...continuityLines(candidate, named),
          ...(candidate.state.present ? presentLines(candidate) : [candidate.anchor.name]),
          ...(candidate.state.present || named.has(candidate.id) ? detailsOf(candidate) : []),
          "",
        ].join("\n"),
      );
    if (tokens > room) return false;
    room -= tokens;
    selected.set(entry, candidate);
    return true;
  };
  for (const entry of ranked) {
    if (room <= 0) break;
    if (admit(entry, entry) || priority(entry) < 2) continue;
    const { continuity: _cues, ...withoutCues } = entry;
    if (entry.continuity && admit(entry, withoutCues)) continue;
    // Keep an oversized foreground identity, without stale baselines or a
    // partial quote. Avoid presenting an away person's last scene as current.
    const anchor = effectiveCastAnchor(entry);
    const { age, hair, eyes, build } = anchor;
    const compact = {
      id: entry.id,
      role: entry.role,
      aka: [],
      anchor: { ...emptyCastAnchor(anchor.name, anchor.gender), age, hair, eyes, build },
      state: emptyCastState(entry.state.present),
    };
    if (entry.state.present && admit(entry, { ...compact, state: entry.state })) continue;
    if (!admit(entry, compact))
      admit(entry, { ...compact, anchor: emptyCastAnchor(anchor.name, anchor.gender) });
  }
  const measure = (rows: ReadonlyMap<CastEntry, CastEntry>) => {
    const output = render({ entries: entries.flatMap((entry) => rows.get(entry) ?? []) });
    const tokens = rows.size === 0 ? 0 : count(output.anchors) + count(output.state);
    return { ...output, tokens };
  };
  const full = measure(selected);
  if (full.tokens <= limit) return full;
  // Joins can cost more than the per-row estimates. Find the longest
  // fitting priority prefix, still rendering it in register order.
  const rankedRows = [...selected];
  let low = 0;
  let high = rankedRows.length;
  let best = { anchors: "", state: "", tokens: 0 };
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    const candidate = measure(new Map(rankedRows.slice(0, mid)));
    if (candidate.tokens <= limit) {
      best = candidate;
      low = mid;
    } else {
      high = mid;
    }
  }
  return best;
}

/** The anchor fields a scene picture shows: the looks. */
const PEOPLE_ANCHOR: readonly CastAnchorField[] = [
  "age",
  "ethnicity",
  "skin",
  "face",
  "height",
  "weight",
  "build",
  "hair",
  "eyes",
  "breasts",
  "genitals",
  "ass",
];
/** The state fields a scene picture shows: the outfit as it is worn and how the entry stands. */
const PEOPLE_STATE: readonly CastStateField[] = [
  "outfit",
  "disarray",
  "position",
  "activity",
  "mood",
  "injuries",
];

/**
 * What a scene picture shows of a present entry, as a narrator line prints
 * it: the name, then its looks, outfit as worn and how it stands, each under
 * its key.
 */
const peopleLine = (anchor: CastAnchor, state: CastState): string =>
  line([
    anchor.name,
    ...anchorParts(anchor, PEOPLE_ANCHOR),
    ...PEOPLE_STATE.map((field) => labelled(field, state[field])),
  ]);

/** The `<people>` notes of a scene picture: a line per present entry; "" when no one is present. */
export const castPeopleNotes = (register: CastRegister): string =>
  register.entries
    .filter((entry) => entry.state.present)
    .map((entry) => peopleLine(effectiveCastAnchor(entry), entry.state))
    .join("\n");

/** What a portrait of one person shows of the fixed fields: how they look, and who that makes them. */
const PERSON_ANCHOR = [
  "age",
  "ethnicity",
  "skin",
  "face",
  "height",
  "weight",
  "build",
  "hair",
  "eyes",
  "personality",
] as const satisfies readonly CastAnchorField[];
/** And of the state: what they last wore, and how they last seemed. */
const PERSON_STATE = ["outfit", "mood", "injuries"] as const satisfies readonly CastStateField[];

/**
 * The notes a portrait of one person of the cast is painted from: a line per
 * field. Pass the entry as the player knows it (`discoveredCastEntry`), so
 * the picture tells nothing the record does not; the name stays out, since
 * image models know none. "" for someone nothing is known of yet.
 */
export function castPersonNotes({ anchor, state }: CastEntry): string {
  const looks = PERSON_ANCHOR.map((field) => labelled(field, anchorText(anchor, field)));
  const now = PERSON_STATE.map((field) => labelled(field, state[field]));
  const known = [...looks, ...now].filter((part) => part !== "");
  if (known.length === 0) return "";
  return [anchor.gender === "other" ? "" : `gender: ${anchor.gender}`, ...known]
    .filter((part) => part !== "")
    .join("\n");
}
