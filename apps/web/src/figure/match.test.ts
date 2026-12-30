import {
  emptyCastAnchor,
  FIGURE_PORTRAIT_COEFFICIENTS,
  type FigurePortraitFace,
  type FigureUserOverrides,
  figurePortraitFaceSchema,
  portraitFaceKey,
  profileToFigureSpec,
  resolveFigureSubject,
} from "@ephemera/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Face } from "./body/prediction/types.ts";
import { FigurePlate } from "./FigurePlate.tsx";
import { applyPortraitFace, canMatch, type Match, type Sitter, toPortraitFace } from "./match.ts";
import { isFaceTakenByOther, reconcileChosenFace } from "./PortraitPanel.tsx";
import type { FigurePerson } from "./people.ts";

function sitter(
  overrides?: FigureUserOverrides,
  gender: "male" | "female" = "female",
  face = "",
  portraitFace?: FigurePortraitFace,
): FigurePerson {
  const name = "Mara";
  const id = "11111111-1111-4111-8111-111111111111";
  const subject = resolveFigureSubject({
    entry: {
      id,
      role: "principal",
      aka: [],
      anchor: { ...emptyCastAnchor(name, gender), face, age: "28", hair: "long dark hair" },
    },
    overrides,
    portraitFace,
  });
  return {
    id,
    name,
    specKey: "from-card",
    profileSubject: subject,
    spec: { ...profileToFigureSpec(subject), statedAdult: true },
  };
}

const coefficients = Array.from({ length: FIGURE_PORTRAIT_COEFFICIENTS }, (_, i) =>
  i === 0 ? 0.5 : i === 1 ? -0.25 : 0,
);
const otherCoefficients = Array.from({ length: FIGURE_PORTRAIT_COEFFICIENTS }, (_, i) =>
  i === 0 ? -0.4 : 0,
);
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
const secondFace: Face = { ...face, id: "second", coefficients: otherCoefficients };
const match: Match = { face, skin: true, hair: true };

const applyScanMatch = (
  person: FigurePerson,
  chosen: Match | undefined,
  prior?: FigurePortraitFace,
): Sitter =>
  chosen === undefined
    ? person
    : applyPortraitFace(
        person,
        toPortraitFace(person, chosen, undefined, prior),
        chosen.face.portrait,
      );

describe("portrait face matching and persistence helpers", () => {
  it("uses a separate key per crop and colour choice and never edits the saved sitter", () => {
    const person = sitter();
    const before = structuredClone(person);
    const all = applyScanMatch(person, match);
    const shape = applyScanMatch(person, { ...match, skin: false, hair: false });
    const second = applyScanMatch(person, { ...match, face: secondFace });
    expect(new Set([person, all, shape, second].map((s) => s.specKey)).size).toBe(4);
    expect(all.fit?.portrait).toEqual({
      kind: "gnm-coefficients",
      coefficients,
      portrait: face.portrait,
    });
    expect(all.fit?.faceId).toBe(portraitFaceKey(coefficients));
    expect(all.spec.skin).toMatchObject({ tone: skin.tone, undertone: skin.undertone });
    expect(all.spec.hair).toEqual({ ...person.spec.hair, ...hair });
    expect(shape.spec).toEqual(before.spec);
    expect(person).toEqual(before);
    expect(applyPortraitFace(person, undefined)).toBe(person);

    // Persisted payload round-trips without the precomputed surface and yields the same spec & key.
    const persisted = toPortraitFace(person, match, 7);
    expect(persisted).toEqual({
      coefficients,
      portraitVersion: 7,
      skin: { tone: skin.tone, undertone: skin.undertone },
      hair: { root: [...hair.root], tip: [...hair.tip] },
    });
    const reloaded = applyPortraitFace(person, persisted);
    expect(reloaded.spec).toEqual(all.spec);
    expect(reloaded.specKey).toBe(all.specKey);
    expect(reloaded.fit).toEqual({
      faceId: portraitFaceKey(coefficients),
      portrait: { kind: "gnm-coefficients", coefficients },
      skin: true,
      hair: true,
    });
  });

  it("honours each skin edit independently and preserves hidden saved colours when updating the same crop", () => {
    const person = sitter({ skin: { tone: 0, freckles: 0.8 } });
    expect(applyScanMatch(person, match).spec.skin).toMatchObject({
      tone: 0,
      freckles: 0.8,
      undertone: skin.undertone,
    });
    const rosy = sitter({ skin: { undertone: -0.8 } });
    expect(applyScanMatch(rosy, match).spec.skin).toMatchObject({
      tone: skin.tone,
      undertone: -0.8,
    });
    const both = sitter({ skin: { tone: 0.1, undertone: 0.2 } });
    expect(canMatch(both, face)).toEqual({ skin: false, hair: true });
    expect(applyScanMatch(both, match).spec.skin).toBe(both.spec.skin);
    expect(toPortraitFace(both, match).skin).toBeUndefined();

    // When both skin controls are locked and hidden, updating hair on the same face keeps the prior saved skin sample.
    const prior = toPortraitFace(sitter(), match, 3);
    const updatedHairOnly = toPortraitFace(both, { face, skin: true, hair: false }, 3, prior);
    expect(updatedHairOnly.skin).toEqual(prior.skin);
    expect(updatedHairOnly.hair).toBeUndefined();
    // Switching to a different crop drops the old crop's skin sample instead of inheriting it.
    const switchedCrop = toPortraitFace(
      both,
      { face: secondFace, skin: true, hair: false },
      3,
      prior,
    );
    expect(switchedCrop.skin).toBeUndefined();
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
    const fitted = applyScanMatch(fantasy, match);
    expect(fitted.spec).toEqual(fantasy.spec);
    expect(fitted.fit).toEqual({
      faceId: portraitFaceKey(coefficients),
      portrait: { kind: "gnm-coefficients", coefficients, portrait: face.portrait },
      skin: false,
      hair: false,
    });
    expect(toPortraitFace(fantasy, match)).toEqual({ coefficients });
  });

  it("keeps a joint match tied to its source crop and respects individual locks across reload", () => {
    const person = sitter({ face: { browHeight: 0, noseWidth: -1.3 }, beard: "none" });
    const details = {
      traits: { browHeight: 1.2, browGap: 0.4 },
      iris: [0.1, 0.22, 0.46] as [number, number, number],
      beard: "stubble" as const,
    };
    const paired = {
      ...secondFace,
      primaryKey: portraitFaceKey(coefficients),
      colours: { details },
    };
    const payload = { ...match, face: paired, details: true };
    const persisted = figurePortraitFaceSchema.parse(toPortraitFace(person, payload, 3));
    const restored = sitter(person.profileSubject?.overrides, "female", "wide nose", persisted);
    const { spec } = applyPortraitFace(restored, persisted);
    // Keep the card shape under the portrait. Apply the lock only after registration.
    expect(spec.face).toMatchObject({ browHeight: 0, browGap: 0.4, noseWidth: 1.8 });
    expect(spec.faceLocks).toEqual({ noseWidth: -1.3 });
    const beard = (sitter: FigurePerson) => applyPortraitFace(sitter, persisted).spec.beard;
    expect(beard(sitter())).toBe("none");
    expect(beard(sitter(undefined, "male"))).toBe("stubble");
    expect(beard(sitter(undefined, "male", "clean shaven"))).toBe("none");
    expect(beard(sitter(undefined, "male", "without facial hair"))).toBe("none");
    expect(beard(sitter(undefined, "male", "clean-shaven scalp"))).toBe("stubble");
    expect(beard(sitter(undefined, "male", "short beard"))).toBe("short");
    expect(beard(sitter({ beard: "none" }, "male"))).toBe("none");
    expect(spec.eyes.inner).toEqual(details.iris);
    expect(toPortraitFace(person, { ...payload, details: false }, 3, persisted)).not.toHaveProperty(
      "details",
    );
    const unavailable = { ...payload, face: { ...paired, colours: {} } };
    expect(toPortraitFace(person, unavailable, 3, persisted).details).toEqual(details);
    expect(toPortraitFace(person, { ...unavailable, face }, 3, persisted)).not.toHaveProperty(
      "details",
    );
    const saved = new Map([[person.id, persisted]]);
    expect(reconcileChosenFace([secondFace, face], undefined, saved, person.id)).toBe(face);
    expect(isFaceTakenByOther(saved, "other", coefficients)).toBe(true);
    expect(isFaceTakenByOther(saved, "other", otherCoefficients, paired.primaryKey)).toBe(true);
    expect(
      figurePortraitFaceSchema.safeParse({ ...persisted, details: { traits: { noseWidth: 2 } } })
        .success,
    ).toBe(false);
  });

  it("reconciles group crop selection against other sitters' saved faces", () => {
    const aSaved = new Map<string, FigurePortraitFace>([["person-a", { coefficients }]]);
    expect(isFaceTakenByOther(aSaved, "person-b", coefficients)).toBe(true);
    expect(isFaceTakenByOther(aSaved, "person-a", coefficients)).toBe(false);
    // Person B had selected face 1 before A's save landed; reconcile moves B to face 2.
    expect(reconcileChosenFace([face, secondFace], face, aSaved, "person-b")).toBe(secondFace);
    // With no prior selection, reconcile prefers the person's own saved face over an earlier free crop.
    const bSaved = new Map<string, FigurePortraitFace>([
      ["person-b", { coefficients: otherCoefficients }],
    ]);
    expect(reconcileChosenFace([face, secondFace], undefined, bSaved, "person-b")).toBe(secondFace);
    // When every crop is taken by others, reconcile returns undefined instead of leaving a taken crop active.
    const allTaken = new Map<string, FigurePortraitFace>([
      ["person-a", { coefficients }],
      ["person-c", { coefficients: otherCoefficients }],
    ]);
    expect(reconcileChosenFace([face, secondFace], face, allTaken, "person-b")).toBeUndefined();
  });
});

describe("FigurePlate bare default and development-only controls", () => {
  it("leaves Clothing and Clay out of production and keeps State available for matched faces", () => {
    onTestFinished(() => void vi.unstubAllEnvs());
    vi.stubEnv("DEV", false);
    const matched = applyScanMatch(sitter(), match);
    const unverified = { ...matched, spec: { ...matched.spec, statedAdult: false } };
    expect(
      renderToStaticMarkup(
        createElement(FigurePlate, {
          sitters: [unverified],
          reading: false,
          onAvailable: () => {},
          label: "Unverified",
          onBuilt: () => {},
        }),
      ),
    ).toBe("");
    const liveHtml = renderToStaticMarkup(
      createElement(FigurePlate, {
        sitters: [matched],
        reading: false,
        onAvailable: () => {},
        label: "Figure of Mara",
        onBuilt: () => {},
      }),
    );
    expect(liveHtml).not.toContain('aria-label="Clothing"');
    expect(liveHtml).not.toContain(">Clothed<");
    expect(liveHtml).not.toContain(">Clay<");
    expect(liveHtml).toContain(">Path tracing<");
    expect(liveHtml).toContain('aria-label="State"');
    expect(liveHtml).toContain(">Relaxed<");
    expect(liveHtml).toContain(">Aroused<");

    vi.stubEnv("DEV", true);
    const devHtml = renderToStaticMarkup(
      createElement(FigurePlate, {
        sitters: [matched],
        reading: false,
        onAvailable: () => {},
        label: "Figure of Mara",
        onBuilt: () => {},
      }),
    );
    expect(devHtml).toContain('aria-label="Clothing"');
    expect(devHtml).toContain(">Bare<");
    expect(devHtml).toContain(">Clothed<");
    expect(devHtml).toContain(">Clay<");
    // Development mode still defaults to Bare so State controls remain visible.
    expect(devHtml).toContain('aria-label="State"');
  });
});
