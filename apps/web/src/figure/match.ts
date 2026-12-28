import type { DensePortrait } from "./body/dense.ts";
import type { Face } from "./body/prediction/types.ts";
import type { FigurePerson } from "./people.ts";

export interface Match {
  face: Face;
  skin: boolean;
  hair: boolean;
}

export interface Sitter extends FigurePerson {
  fit?: { faceId: string; portrait: DensePortrait; skin: boolean; hair: boolean };
}

export function canMatch(person: FigurePerson, face: Face) {
  const locked = person.profileSubject?.overrides?.skin;
  return {
    skin:
      !!face.colours.skin &&
      person.spec.skin.tint === null &&
      (locked?.tone === undefined || locked.undertone === undefined),
    hair: !!face.colours.hair && person.spec.hair.length > 0,
  };
}

/** A temporary rendering override. The editor always receives the original
 * person. Recheck individual locks after every profile refresh or edit. */
export function matchSitter(person: FigurePerson, match: Match | undefined): Sitter {
  if (!match) return person;
  const { face } = match;
  const { portrait, colours } = face;
  const allowed = canMatch(person, face);
  const locked = person.profileSubject?.overrides?.skin;
  const skin = allowed.skin && match.skin && colours.skin;
  const hair = allowed.hair && match.hair && colours.hair;
  const spec = { ...person.spec };
  if (skin)
    spec.skin = {
      ...spec.skin,
      tone: locked?.tone ?? skin.tone,
      undertone: locked?.undertone ?? skin.undertone,
    };
  if (hair) spec.hair = { ...spec.hair, root: hair.root, tip: hair.tip };
  return {
    ...person,
    spec,
    fit: { faceId: face.id, portrait, skin: !!skin, hair: !!hair },
    specKey: `${person.specKey}:${face.id}:${!!skin}:${!!hair}`,
  };
}
