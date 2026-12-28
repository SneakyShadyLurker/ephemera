import {
  type CastSheetEntry,
  type CastSheetResponse,
  canShowCastFigure,
  type FigureProfileResponse,
  type FigureSpec,
  type FigureSubjectProfile,
  figureAppearanceHash,
  figureSeed,
  matchesFigureAppearanceHash,
  profileToFigureSpec,
  readFigure,
  rebindProfileToSheet,
  reconcilePriorSubjects,
  resolveFigureSubject,
  sha256Hex,
} from "@ephemera/core";

/** Someone the card describes, with the numbers their figure is built from. */
export interface FigurePerson {
  id: string;
  name: string;
  spec: FigureSpec;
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
): FigurePerson[] {
  if (!response?.current || !response.sheet) return [];
  if (profileResponse?.ageConflictRevision === response.sheet.revision) return [];
  const cast = response.sheet.entries;
  // Both the stored key and the identity match use the complete cast.
  // Selecting a subset first could give it a hidden neighbour's edits.
  const profile = profileResponse?.profile ?? null;
  const appearanceHash = cardTags !== undefined ? figureAppearanceHash(cast, cardTags) : undefined;
  const profileMatches =
    profile !== null &&
    (cardTags === undefined
      ? profileResponse?.current === true
      : matchesFigureAppearanceHash(profile.appearanceHash, cast, cardTags));
  const { fingerprint } = response.sheet;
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
      : readFigure(entry);
    const spec = { ...body, statedAdult: true };
    return {
      id: entry.id,
      name: entry.anchor.name,
      spec,
      specKey: sha256Hex(JSON.stringify(spec)),
      ...(profileSubject === undefined ? {} : { profileSubject }),
    };
  };
  if (profileMatches && profile !== null) {
    const bound = rebindProfileToSheet(
      profile,
      cast,
      appearanceHash ?? profileResponse?.appearanceHash ?? undefined,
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
        newSeed: () => figureSeed(entry.anchor.name),
      });
      return person(entry, resolved);
    });
  }
  return entries.map((entry) => person(entry));
}
