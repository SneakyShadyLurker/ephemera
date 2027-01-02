import {
  FACE_TRAITS,
  type FaceValues,
  type FigurePortraitFace,
  isFaceShape,
  portraitFaceKey,
} from "@ephemera/core";
import type { DensePortrait, PortraitCoefficients } from "./body/dense.ts";
import type { Face } from "./body/prediction/types.ts";
import type { FigurePerson } from "./people.ts";

export interface Match {
  face: Face;
  details?: boolean;
  skin: boolean;
  hair: boolean;
}

interface SitterFit {
  /** Deterministic digest of the 170 identity coefficients (stable across reloads and scans). */
  faceId: string;
  /** Compact GNM Head v4 coefficients, optionally paired with a precomputed head surface. */
  portrait: PortraitCoefficients;
  eyes: boolean;
  skin: boolean;
  hair: boolean;
}

export interface Sitter extends FigurePerson {
  fit?: SitterFit;
}

function canMatchColours(person: FigurePerson, colours: { skin?: unknown; hair?: unknown }) {
  const locked = person.profileSubject?.overrides?.skin;
  return {
    skin:
      !!colours.skin &&
      person.spec.skin.tint === null &&
      (locked?.tone === undefined || locked.undertone === undefined),
    hair:
      !!colours.hair &&
      person.spec.hair.length > 0 &&
      !person.profileSubject?.overrides?.hairColour &&
      !person.currentColours?.hair,
  };
}

export function canMatch(person: FigurePerson, face: Face) {
  return canMatchColours(person, face.colours);
}

/**
 * Builds the compact persisted portrait-face payload from a chosen crop and colour toggles.
 * When refining the same original crop while a colour control is temporarily hidden
 * (e.g. both skin sliders locked by anatomy edits), preserves the previously saved sample
 * so resetting anatomy later restores it instead of losing the user's choice.
 */
export function toPortraitFace(
  person: FigurePerson,
  match: Match,
  portraitVersion?: number,
  prior?: FigurePortraitFace,
): FigurePortraitFace {
  const allowed = canMatch(person, match.face);
  const key = portraitFaceKey(match.face.coefficients);
  const priorKey = prior && portraitFaceKey(prior.coefficients);
  // A new angle can refine the coefficients of the same original crop.
  const source = match.face.primaryKey ?? key;
  const sameSource = prior !== undefined && (prior.primaryKey ?? priorKey) === source;
  const details = match.face.colours.details
    ? match.details
      ? match.face.colours.details
      : undefined
    : sameSource
      ? prior.details
      : undefined;
  const skin = allowed.skin
    ? match.skin && match.face.colours.skin
      ? {
          tone: match.face.colours.skin.tone,
          undertone: match.face.colours.skin.undertone,
        }
      : undefined
    : sameSource
      ? prior.skin
      : undefined;
  const hair = allowed.hair
    ? match.hair && match.face.colours.hair
      ? {
          root: [...match.face.colours.hair.root] as [number, number, number],
          tip: [...match.face.colours.hair.tip] as [number, number, number],
        }
      : undefined
    : sameSource
      ? prior.hair
      : undefined;
  return {
    atAge: (sameSource ? prior.atAge : undefined) ?? person.spec.age,
    coefficients: [...match.face.coefficients],
    ...(source !== key ? { primaryKey: source } : {}),
    ...(details ? { details } : {}),
    ...(portraitVersion === undefined ? {} : { portraitVersion }),
    ...(skin === undefined ? {} : { skin }),
    ...(hair === undefined ? {} : { hair }),
  };
}

/**
 * Applies a persisted or freshly scanned portrait face onto a person for rendering.
 * The editor always receives the original person. Rechecks individual skin locks and
 * card constraints (fantasy skin tint, baldness) after every profile refresh or edit.
 */
export function applyPortraitFace(
  person: FigurePerson,
  saved: FigurePortraitFace | undefined,
  precomputed?: DensePortrait,
): Sitter {
  if (!saved) return person;
  const allowed = canMatchColours(person, saved);
  const locked = person.profileSubject?.overrides?.skin;
  const skin = allowed.skin && saved.skin ? saved.skin : undefined;
  const hair = allowed.hair && saved.hair ? saved.hair : undefined;
  const spec = { ...person.spec };
  // The dental draw and the registered surface use the same original prior.
  if (saved.atAge !== undefined && saved.atAge !== spec.age) spec.portraitAge = saved.atAge;
  delete spec.faceGroups;
  delete spec.faceVariation;
  const edits = person.profileSubject?.overrides;
  const faceLocks: FaceValues = {};
  const lockedTraits: FaceValues = {};
  for (const key of FACE_TRAITS) {
    const value = edits?.face?.[key];
    if (typeof value !== "number") continue;
    if (isFaceShape(key)) faceLocks[key] = value;
    else lockedTraits[key] = value;
  }
  if (Object.keys(faceLocks).length) spec.faceLocks = faceLocks;
  const details = saved.details;
  const matchIris =
    !!details?.iris && !edits?.eyeColour && !spec.eyes.right && !person.currentColours?.eyes;
  if (details) {
    const { lidCrease, ...traits } = details.traits;
    if (lidCrease !== undefined) spec.portraitLidCrease = lidCrease;
    spec.face = { ...spec.face, ...traits, ...lockedTraits };
    if (details.warmth && spec.skin.tint === null) {
      const [, , nose, chin, brow] = details.warmth;
      spec.faceWarmth =
        lockedTraits.flush === undefined ? details.warmth : [0, 0, nose, chin, brow];
    }
    if (details.mark) spec.faceMark = details.mark;
    if (details.brow) spec.browColour = details.brow;
    if (locked?.freckles === undefined) {
      if (details.freckles !== undefined) spec.faceFreckles = details.freckles;
      if (details.spots) spec.faceSpots = details.spots;
    }
    if (matchIris && details.iris) {
      const [r, g, b] = details.iris;
      spec.eyes = { inner: [r, g, b], outer: details.irisRim ?? [r * 0.53, g * 0.54, b * 0.56] };
    }
    if (
      details.beard &&
      spec.male >= 0.5 &&
      !spec.cleanShaven &&
      edits?.beard === undefined &&
      spec.beard === "none"
    ) {
      spec.beard = details.beard;
    }
  }
  if (skin)
    spec.skin = {
      ...spec.skin,
      tone: locked?.tone ?? skin.tone,
      undertone: locked?.undertone ?? skin.undertone,
    };
  if (hair) spec.hair = { ...spec.hair, root: hair.root, tip: hair.tip };
  else if (saved.hair && (edits?.hairColour || person.currentColours?.hair))
    spec.naturalHair = saved.hair.root;
  const faceId = portraitFaceKey(saved.coefficients);
  const skinKey = skin ? `${spec.skin.tone},${spec.skin.undertone}` : "";
  const hairKey = hair ? `${hair.root.join(",")},${hair.tip.join(",")}` : "";
  return {
    ...person,
    spec,
    fit: {
      faceId,
      portrait: {
        kind: "gnm-coefficients",
        coefficients: saved.coefficients,
        ...(precomputed === undefined ? {} : { portrait: precomputed }),
      },
      eyes: matchIris,
      skin: !!skin,
      hair: !!hair,
    },
    specKey: `${person.specKey}:${faceId}:${skinKey}:${hairKey}:${JSON.stringify([spec.portraitAge, faceLocks, lockedTraits, details, locked?.freckles, spec.beard])}`,
  };
}
