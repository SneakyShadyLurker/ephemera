import {
  type CastSheetResponse,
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
 * The people of a card's cast sheet, in the card's order; none before the cast was read.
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
  const entries = response?.sheet?.entries ?? [];
  if (entries.length === 0) return [];
  const profile = profileResponse?.profile ?? null;
  const appearanceHash =
    cardTags !== undefined ? figureAppearanceHash(entries, cardTags) : undefined;
  const profileMatches =
    profile !== null &&
    (cardTags === undefined
      ? profileResponse?.current === true
      : matchesFigureAppearanceHash(profile.appearanceHash, entries, cardTags));
  if (profileMatches && profile !== null) {
    const bound = rebindProfileToSheet(
      profile,
      entries,
      appearanceHash ?? profileResponse?.appearanceHash ?? undefined,
    ).profile;
    const byId = new Map(bound.subjects.map((subject) => [subject.id, subject]));
    return entries.map((entry) => {
      const matched = byId.get(entry.id);
      const spec =
        matched !== undefined ? profileToFigureSpec(matched, entry.anchor.hair) : readFigure(entry);
      return {
        id: entry.id,
        name: entry.anchor.name,
        spec,
        specKey: sha256Hex(JSON.stringify(spec)),
        ...(matched === undefined ? {} : { profileSubject: matched }),
      };
    });
  }
  // Stale stored profile on a sheet that matches the server's current appearance: preserve seeds & user locks.
  const canCarryStaleLocks =
    profile !== null &&
    appearanceHash !== undefined &&
    profileResponse?.appearanceHash === appearanceHash;
  if (canCarryStaleLocks && profile !== null) {
    const reconciled = reconcilePriorSubjects(entries, profile.subjects, false);
    return entries.map((entry, idx) => {
      const prior = reconciled[idx];
      if (prior === undefined) {
        const spec = readFigure(entry);
        return {
          id: entry.id,
          name: entry.anchor.name,
          spec,
          specKey: sha256Hex(JSON.stringify(spec)),
        };
      }
      const resolved = resolveFigureSubject({
        entry,
        prior,
        overrides: prior.overrides,
        newSeed: () => figureSeed(entry.anchor.name),
      });
      const spec = profileToFigureSpec(resolved);
      return {
        id: entry.id,
        name: entry.anchor.name,
        spec,
        specKey: sha256Hex(JSON.stringify(spec)),
        profileSubject: resolved,
      };
    });
  }
  return entries.map((entry) => {
    const spec = readFigure(entry);
    return {
      id: entry.id,
      name: entry.anchor.name,
      spec,
      specKey: sha256Hex(JSON.stringify(spec)),
    };
  });
}
