import {
  type CastEntry,
  type CastRegister,
  type CastSheet,
  type CastSheetEntry,
  type CastSheetResponse,
  canShowCastFigure,
  cardFigureChanges,
  castFigureChanges,
  developFigure,
  type FigureDevelopment,
  type FigureProfileResponse,
  type FigureSpec,
  type FigureSubjectProfile,
  figureSource,
  figureSubjectSeed,
  mergeFigureChanges,
  profileToFigureSpec,
  readFigure,
  rebindProfileToSheet,
  reconcilePriorSubjects,
  resolveFigureSubject,
  sameDetail,
  sha256Hex,
} from "@ephemera/core";

import type { ChatCast } from "../chat/cast-slice.ts";

/** Someone the card describes, with the numbers their figure is built from. */
export interface FigurePerson {
  id: string;
  name: string;
  spec: FigureSpec;
  /** Card measurements and stage only. The editor never inherits story developments. */
  cardDevelopment: FigureDevelopment;
  /** Active changes, for the facts panel only. */
  current?: string;
  /** Deterministic content digest of `spec` so studio effects avoid JSON round-trips. */
  specKey: string;
  /** Matching persisted subject profile (or stale-resolved subject carrying user locks). */
  profileSubject?: FigureSubjectProfile;
}

/**
 * The adults of a current cast sheet, in card order. Match stored readings
 * before selecting the people but never take an age from a fitted body.
 * Uses persisted `figure_profiles` subjects (rebound one-to-one on cast rereads) when
 * `profile.appearanceHash` matches the active cast appearance. When a stored profile is
 * stale for the current server-matched cast sheet (e.g. no model configured or extraction
 * unavailable), resolves fresh local baselines while preserving matched prior seeds and
 * user-locked overrides so locks never disappear.
 */
export function figurePeople(
  response: CastSheetResponse | undefined,
  profileResponse?: FigureProfileResponse,
  cardTags?: readonly string[],
  appearance = "",
): FigurePerson[] {
  if (!response?.current || !response.sheet) return [];
  if (profileResponse?.ageConflictRevision === response.sheet.revision) return [];
  const cast = response.sheet.entries;
  // Both the stored key and the identity match use the complete cast.
  // Selecting a subset first could give it a hidden neighbour's edits.
  const profile = profileResponse?.profile ?? null;
  const source =
    cardTags === undefined
      ? undefined
      : figureSource(cast, cardTags, appearance, profile?.appearanceHash);
  const appearanceHash = source?.appearanceHash;
  const profileMatches = profile !== null && (source?.matches ?? profileResponse?.current === true);
  const { fingerprint, characterId } = response.sheet;
  const measured =
    profileMatches && profile ? reconcilePriorSubjects(cast, profile.subjects, true) : [];
  const entries = cast.filter(
    (entry, i) =>
      !profileResponse?.pendingAgeIds?.includes(entry.id) &&
      canShowCastFigure(entry, { fingerprint, extracted: measured[i]?.extracted }),
  );
  if (entries.length === 0) return [];
  const person = (entry: CastSheetEntry, profileSubject?: FigureSubjectProfile): FigurePerson => {
    const body = profileSubject
      ? profileToFigureSpec(profileSubject, profileMatches ? entry.anchor.hair : "")
      : readFigure(entry, figureSubjectSeed(characterId, entry.anchor.name), undefined, appearance);
    const spec = { ...body, statedAdult: true };
    return {
      id: entry.id,
      name: entry.anchor.name,
      spec,
      cardDevelopment: cardFigureChanges(entry, appearance),
      specKey: sha256Hex(JSON.stringify(spec)),
      ...(profileSubject === undefined ? {} : { profileSubject }),
    };
  };
  if (profileMatches && profile !== null) {
    const bound = rebindProfileToSheet(
      profile,
      cast,
      appearanceHash ?? profileResponse?.appearanceHash ?? undefined,
      source,
    ).profile;
    const byId = new Map(bound.subjects.map((subject) => [subject.id, subject]));
    return entries.map((entry) => person(entry, byId.get(entry.id)));
  }
  // Stale stored profile on a sheet that matches the server's current appearance: preserve seeds & user locks.
  const canCarryStaleLocks =
    profile !== null &&
    appearanceHash !== undefined &&
    profileResponse?.appearanceHash === appearanceHash;
  if (canCarryStaleLocks && profile !== null) {
    const reconciled = reconcilePriorSubjects(cast, profile.subjects, false);
    return cast.flatMap((entry, idx) => {
      if (!entries.includes(entry)) return [];
      const prior = reconciled[idx];
      if (prior === undefined) return person(entry);
      const resolved = resolveFigureSubject({
        entry,
        prior,
        overrides: prior.overrides,
        appearance,
      });
      return person(entry, resolved);
    });
  }
  return entries.map((entry) => person(entry));
}

/** A keeper's unseen developments and its hidden scene state stay private.
 * Only accept a bare replacement size when the same value was discovered
 * and established as a change, or the owner explicitly corrected it. */
function liveChanges(entry: CastEntry, corrections: ChatCast["corrections"]) {
  const changes: FigureDevelopment[] = [];
  for (const key of ["build", "weight", "breasts"] as const) {
    // The correction replaces this discovery. An empty string clears it.
    const edit = corrections[entry.id]?.anchor[key];
    const text = edit ?? entry.discovered?.[key]?.value;
    if (!text) continue;
    const updated = entry.developments?.[key];
    const replacement = edit !== undefined || (!!updated && sameDetail(text, updated));
    changes.push(castFigureChanges({ [key]: text, gender: entry.anchor.gender }, replacement));
  }
  return mergeFigureChanges(...changes);
}

/** Never pass these projections to the editor, portrait matcher or server.
 * bindSheetIds preserves sheet order when it assigns a chat's own ids. */
export function currentFigures(
  people: readonly FigurePerson[],
  sheet: CastSheet,
  memory: FigureProfileResponse["memory"],
  live?: {
    sheet: NonNullable<ChatCast["sheet"]>;
    register: CastRegister;
    corrections: ChatCast["corrections"];
  },
) {
  const results = new Map<string, FigurePerson>();
  const bound =
    live && live.sheet.fingerprint === sheet.fingerprint && live.sheet.revision === sheet.revision
      ? live
      : undefined;
  for (const person of people) {
    const index = sheet.entries.findIndex(({ id }) => id === person.id);
    const entry = sheet.entries[index];
    if (!entry) continue;
    const saved =
      memory?.sheetRevision === sheet.revision
        ? memory.changes.find(({ id }) => id === person.id)
        : undefined;
    const chatId = bound?.sheet.entries[index]?.id;
    const active = chatId ? bound?.register.entries.find(({ id }) => id === chatId) : undefined;
    const liveUpdate = active && bound ? liveChanges(active, bound.corrections) : {};
    const baseline = person.cardDevelopment;
    const change = mergeFigureChanges(baseline, saved, liveUpdate);
    const projected = developFigure(
      person.spec,
      change,
      person.profileSubject?.overrides,
      baseline,
    );
    if (projected) {
      const spec = Object.keys(liveUpdate).length
        ? { ...projected.spec, liveCast: true as const }
        : projected.spec;
      results.set(person.id, {
        ...person,
        spec,
        current: projected.current,
        specKey: sha256Hex(JSON.stringify(spec)),
      });
    }
  }
  return results;
}

/**
 * Whether a chat shows a card's figures (`ready`), leads to the page that
 * measures them (`unread`) or leaves the portrait (`none`). Unlike the
 * figure's page, which draws the adults of a mixed cast one by one when
 * asked, a chat draws nobody unless everyone on the card is a confirmed
 * adult: the figure stands there unasked, through scenes with all of them.
 */
export function chatFigureStatus({
  cast,
  conflicting,
  confirmed,
  current,
  readable,
}: {
  /** How many people the card has. */
  cast: number;
  /** How many of them have no adult age, or conflicting ones. */
  conflicting: number;
  /** How many the saved readings confirm as adults. */
  confirmed: number;
  /** The saved profile measures the card as it is. */
  current: boolean;
  /** A model can read the card for the ages still open. */
  readable: boolean;
}): "ready" | "unread" | "none" {
  if (cast === 0 || conflicting > 0) return "none";
  const everyone = confirmed === cast;
  if (current && everyone) return "ready";
  // A profile can outlive an age read from older words of the card: its page reads that again.
  return everyone || readable ? "unread" : "none";
}
