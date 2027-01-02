import {
  emptyCastAnchor,
  FIGURE_PORTRAIT_COEFFICIENTS,
  type FigurePortraitFace,
  type FigureUserOverrides,
  portraitFaceKey,
  profileToFigureSpec,
  resolveFigureSubject,
} from "@ephemera/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Face } from "./body/prediction/types.ts";
import { FigurePlate } from "./FigurePlate.tsx";
import { applyPortraitFace, canMatch, type Match, toPortraitFace } from "./match.ts";
import { isFaceTakenByOther, reconcileChosenFace } from "./PortraitPanel.tsx";
import type { FigurePerson } from "./people.ts";

function person(
  overrides?: FigureUserOverrides,
  gender: "male" | "female" = "female",
  portraitFace?: FigurePortraitFace,
  face = "",
): FigurePerson {
  const id = "11111111-1111-4111-8111-111111111111";
  const anchor = { ...emptyCastAnchor("Mara", gender), face, age: "28", hair: "long dark hair" };
  const subject = resolveFigureSubject({
    entry: { id, role: "principal", aka: [], anchor },
    overrides,
    portraitFace,
  });
  const spec = { ...profileToFigureSpec(subject), statedAdult: true };
  return {
    id,
    name: "Mara",
    specKey: "from-card",
    profileSubject: subject,
    spec,
    cardDevelopment: {},
  };
}

const coefficients = Array.from({ length: FIGURE_PORTRAIT_COEFFICIENTS }, (_, i) => (i ? 0 : 0.5));
const skin = { tone: 0.72, undertone: 0.4, sample: [0.3, 0.2, 0.1] as const };
const hair = { root: [0.1, 0.1, 0.2] as const, tip: [0.18, 0.18, 0.3] as const };
const face: Face = {
  id: "first",
  size: 156,
  coefficients,
  thumbnail: new Uint8ClampedArray(),
  portrait: {
    kind: "gnm",
    local: new Uint16Array(),
    offsets: new Float32Array(),
    seam: new Uint8Array(),
  },
  colours: { skin, hair: { ...hair, sample: hair.root } },
};
const secondFace: Face = { ...face, id: "second", coefficients: coefficients.map((v) => -v) };
const match: Match = { face, skin: true, hair: true };
const matched = (who: FigurePerson, chosen: Match) =>
  applyPortraitFace(who, toPortraitFace(who, chosen), chosen.face.portrait);

describe("a face matched to a portrait", () => {
  it("takes the shape and the chosen colours, and comes back the same from its saved numbers", () => {
    const who = person();
    const before = structuredClone(who);
    const all = matched(who, match);
    expect(all.spec.skin).toMatchObject({ tone: skin.tone, undertone: skin.undertone });
    expect(all.spec.hair).toEqual({ ...who.spec.hair, ...hair });
    const shapeOnly = matched(who, { face, skin: false, hair: false });
    expect(shapeOnly.spec).toEqual(who.spec);
    expect(new Set([who, all, shapeOnly].map(({ specKey }) => specKey)).size).toBe(3);
    expect(who).toEqual(before);

    const saved = toPortraitFace(who, match, 7);
    expect(saved).toEqual({
      atAge: who.spec.age,
      coefficients,
      portraitVersion: 7,
      skin: { tone: skin.tone, undertone: skin.undertone },
      hair,
    });
    const older = person({ age: 73 });
    expect(applyPortraitFace(older, saved).spec.portraitAge).toBe(who.spec.age);
    expect(toPortraitFace(older, match, 7, saved).atAge).toBe(who.spec.age);
    const primaryKey = portraitFaceKey(coefficients);
    const view = { ...face, primaryKey, coefficients: coefficients.map((v) => v * 0.9) };
    const refined = toPortraitFace(older, { ...match, face: view }, 7, saved);
    expect(refined).toMatchObject({ atAge: who.spec.age, primaryKey });
    const locked = person({ skin: { tone: 0.1, undertone: 0.2 } });
    expect(toPortraitFace(locked, { ...match, face: view }, 7, saved).skin).toEqual(saved.skin);
    expect(toPortraitFace(locked, { ...match, face: secondFace }, 7, saved).skin).toBeUndefined();
    expect(toPortraitFace(older, match, 7, refined)).toEqual(saved);
    const reloaded = applyPortraitFace(who, saved);
    expect(reloaded).toMatchObject({ spec: all.spec, specKey: all.specKey });
    expect(reloaded.fit?.portrait).toEqual({ kind: "gnm-coefficients", coefficients });
  });

  it("leaves what the user set, and what a picture cannot give", () => {
    const toned = person({ skin: { tone: 0 } });
    expect(matched(toned, match).spec.skin).toMatchObject({ tone: 0, undertone: skin.undertone });
    const both = person({ skin: { tone: 0.1, undertone: 0.2 } });
    expect(canMatch(both, face)).toEqual({ skin: false, hair: true });
    expect(matched(both, match).spec.skin).toEqual(both.spec.skin);

    const who = person();
    const fantasy = {
      ...who,
      spec: {
        ...who.spec,
        skin: { ...who.spec.skin, tint: [0.2, 0.1, 0.8] as const },
        hair: { ...who.spec.hair, length: 0 },
      },
    };
    expect(matched(fantasy, match).spec).toEqual(fantasy.spec);
  });

  it("adds the details it measured around the user's own and the card's", () => {
    const details = {
      traits: { browHeight: 1.2, browGap: 0.4, lidCrease: -1.6, flush: 1.45 },
      warmth: [0.2, -0.2, 0.3, 0.1, 0.4] as [number, number, number, number, number],
      iris: [0.1, 0.22, 0.46] as [number, number, number],
      beard: "stubble" as const,
    };
    const measured = { ...match, face: { ...face, colours: { details } }, details: true };
    const edits = { face: { browHeight: 0, noseWidth: -1.3, lidCrease: 0, flush: 0 } };
    const saved = toPortraitFace(person(edits), measured, 3);
    const { spec } = applyPortraitFace(person(edits, "female", saved, "wide nose"), saved);
    expect(spec.face).toMatchObject({ browHeight: 0, browGap: 0.4 });
    // The edit moves the matched surface. Beneath it stays the card's own shape.
    expect(spec.faceLocks).toEqual({ noseWidth: -1.3, lidCrease: 0 });
    expect(spec.portraitLidCrease).toBe(-1.6);
    expect(spec.face.flush).toBe(0);
    expect(spec.faceWarmth).toEqual([0, 0, 0.3, 0.1, 0.4]);
    // Locking the same warmth still replaces the sampled left-right variation.
    const warm = (face: NonNullable<FigureUserOverrides["face"]>) =>
      applyPortraitFace(person({ face }, "female", saved, "rosy cheeks"), saved);
    const unlocked = warm({ noseWidth: -1.3 });
    const pinned = warm({ noseWidth: -1.3, flush: details.traits.flush });
    expect(pinned.spec.face.flush).toBe(unlocked.spec.face.flush);
    expect(pinned.spec.faceWarmth).not.toEqual(unlocked.spec.faceWarmth);
    expect(pinned.specKey).not.toBe(unlocked.specKey);
    expect(spec.eyes.inner).toEqual(details.iris);
    const dyed = person({
      hairColour: { root: [0, 0, 0], tip: [1, 0, 0] },
      eyeColour: { inner: [0, 1, 0], outer: [0, 0, 0] },
    });
    const sampled = { ...toPortraitFace(person(), match), ...saved };
    const locked = applyPortraitFace(dyed, sampled);
    expect(locked.spec.hair).toEqual(dyed.spec.hair);
    expect(locked.spec.eyes).toEqual(dyed.spec.eyes);
    expect(locked.fit).toMatchObject({ hair: false, eyes: false });
    expect(toPortraitFace(dyed, match, 3, sampled).hair).toEqual(sampled.hair);
    expect(applyPortraitFace(person(), sampled).fit).toMatchObject({ hair: true, eyes: true });
    const beard = (words: string, overrides?: FigureUserOverrides) =>
      applyPortraitFace(person(overrides, "male", saved, words), saved).spec.beard;
    expect(beard("")).toBe("stubble");
    expect(beard("short beard")).toBe("short");
    expect(beard("clean shaven")).toBe("none");
    expect(beard("", { beard: "none" })).toBe("none");
    // Choosing the card's original clean shave still replaces visible stubble.
    const portrait = applyPortraitFace(person(undefined, "male", saved), saved);
    const shaved = applyPortraitFace(person({ beard: "none" }, "male", saved), saved);
    expect(shaved.specKey).not.toBe(portrait.specKey);
  });

  it("belongs to one person of a group", () => {
    const saved = new Map<string, FigurePortraitFace>([["a", { coefficients }]]);
    expect(isFaceTakenByOther(saved, "b", coefficients)).toBe(true);
    expect(isFaceTakenByOther(saved, "a", coefficients)).toBe(false);
    // B had chosen the first face before A's was saved.
    expect(reconcileChosenFace([face, secondFace], face, saved, "b")).toBe(secondFace);
    expect(reconcileChosenFace([secondFace, face], undefined, saved, "a")).toBe(face);
    saved.set("c", { coefficients: [...secondFace.coefficients] });
    expect(reconcileChosenFace([face, secondFace], face, saved, "b")).toBeUndefined();
  });
});

it("draws nobody without a stated adult age", () => {
  onTestFinished(() => void vi.unstubAllEnvs());
  vi.stubEnv("DEV", false);
  const plate = (statedAdult: boolean) => {
    const who = person();
    return renderToStaticMarkup(
      createElement(FigurePlate, {
        sitters: [{ ...who, spec: { ...who.spec, statedAdult } }],
        reading: false,
        onAvailable: () => {},
        label: "Figure of Mara",
        onBuilt: () => {},
      }),
    );
  };
  expect(plate(false)).toBe("");
  expect(plate(true)).toContain('aria-label="State"');
});
