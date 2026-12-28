import {
  emptyCastAnchor,
  type FigureUserOverrides,
  profileToFigureSpec,
  resolveFigureSubject,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import type { Face } from "./body/prediction/types.ts";
import { canMatch, matchSitter } from "./match.ts";
import type { FigurePerson } from "./people.ts";

function sitter(overrides?: FigureUserOverrides): FigurePerson {
  const name = "Mara";
  const id = "11111111-1111-4111-8111-111111111111";
  const subject = resolveFigureSubject({
    entry: {
      id,
      role: "principal",
      aka: [],
      anchor: { ...emptyCastAnchor(name, "female"), hair: "long dark hair" },
    },
    overrides,
  });
  return {
    id,
    name,
    specKey: "from-card",
    profileSubject: subject,
    spec: profileToFigureSpec(subject),
  };
}

const skin = { tone: 0.72, undertone: 0.4, sample: [0.3, 0.2, 0.1] as const };
const hair = { root: [0.1, 0.1, 0.2] as const, tip: [0.18, 0.18, 0.3] as const };
const face: Face = {
  id: "first",
  size: 156,
  thumbnail: new Uint8ClampedArray(),
  portrait: {
    kind: "gnm",
    local: new Uint16Array(),
    offsets: new Float32Array(),
    seam: new Uint8Array(),
  },
  colours: { skin, hair: { ...hair, sample: hair.root } },
};
const match = { face, skin: true, hair: true };

describe("temporary portrait matches", () => {
  it("uses a separate key per crop and colour choice and never edits the saved sitter", () => {
    const person = sitter();
    const before = structuredClone(person);
    const all = matchSitter(person, match);
    const shape = matchSitter(person, { ...match, skin: false, hair: false });
    const second = matchSitter(person, { ...match, face: { ...face, id: "second" } });
    expect(new Set([person, all, shape, second].map((s) => s.specKey)).size).toBe(4);
    expect(all.fit?.portrait).toBe(face.portrait);
    expect(all.spec.skin).toMatchObject({ tone: skin.tone, undertone: skin.undertone });
    expect(all.spec.hair).toEqual({ ...person.spec.hair, ...hair });
    expect(shape.spec).toEqual(before.spec);
    expect(person).toEqual(before);
    expect(matchSitter(person, undefined)).toBe(person);
  });
  it("honours each skin edit independently and rechecks locks when the profile changes", () => {
    const person = sitter({ skin: { tone: 0, freckles: 0.8 } });
    expect(matchSitter(person, match).spec.skin).toMatchObject({
      tone: 0,
      freckles: 0.8,
      undertone: skin.undertone,
    });
    const rosy = sitter({ skin: { undertone: -0.8 } });
    expect(matchSitter(rosy, match).spec.skin).toMatchObject({ tone: skin.tone, undertone: -0.8 });
    const both = sitter({ skin: { tone: 0.1, undertone: 0.2 } });
    expect(canMatch(both, face)).toEqual({ skin: false, hair: true });
    expect(matchSitter(both, match).spec.skin).toBe(both.spec.skin);
  });
  it("does not recolour fantasy skin, add hair or invent missing samples", () => {
    const person = sitter();
    expect(canMatch(person, { ...face, colours: {} })).toEqual({ skin: false, hair: false });
    const fantasy = {
      ...person,
      spec: {
        ...person.spec,
        skin: { ...person.spec.skin, tint: [0.2, 0.1, 0.8] as const },
        hair: { ...person.spec.hair, length: 0 },
      },
    };
    const fitted = matchSitter(fantasy, match);
    expect(fitted.spec).toEqual(fantasy.spec);
    expect(fitted.fit).toEqual({
      faceId: face.id,
      portrait: face.portrait,
      skin: false,
      hair: false,
    });
  });
});
