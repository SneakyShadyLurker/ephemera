import { createHash } from "node:crypto";
import {
  emptyCastAnchor,
  FACE_TRAITS,
  faceValues,
  isFaceShape,
  profileToFigureSpec,
  resolveFigureSubject,
} from "@ephemera/core";
import { beforeAll, describe, expect, it } from "vitest";
import { Engine, type Shape } from "../sim/engine.ts";
import { shippedModel, specOf } from "../testing.ts";
import { Faces } from "./face.ts";
import { inRegion } from "./model.ts";
import { expressionAt } from "./motion.ts";
import {
  type PortraitLandmarks,
  type PortraitPoint,
  projectPortrait,
  projectPortrait68,
} from "./portrait.ts";
import { atOnce } from "./work.ts";

const original = specOf({});
const other = specOf({
  name: "Alma River",
  age: "66",
  face: "high forehead, round cheeks, full lips",
});
let engine: Engine;
let face: Faces;
let standing: Shape;
beforeAll(() => {
  const model = shippedModel();
  engine = new Engine(model);
  face = new Faces(model);
  standing = atOnce(engine.build(original));
});

describe("GNM face detail", () => {
  it("shifts open landmarks on the same head and blends mixed references", () => {
    const width = (ethnicity: string) => {
      const { faceReference } = specOf({ ethnicity });
      // Isolate the survey from the existing group shapes and body fit.
      const { skin } = atOnce(engine.build({ ...original, faceReference: faceReference! }));
      const points = projectPortrait68(engine.model, skin);
      return points[35]![0] - points[31]![0];
    };
    const nordic = width("Swedish"),
      east = width("Japanese");
    const mixed = width("Swedish and Japanese");
    expect(east - nordic).toBeGreaterThan(0.3);
    expect(mixed).toBeGreaterThan(nordic);
    expect(mixed).toBeLessThan(east);

    // Measure the effect of just the nasal target on each generated head.
    // Missing data must not pull the uncovered share towards the mean.
    const movement = (ethnicity: string) => {
      const { faceReference, ...base } = specOf({ ethnicity });
      const neutral = face.shape(base);
      const adjusted = face.shape({
        ...base,
        faceReference: { noseWidth: faceReference!.noseWidth! },
      });
      return adjusted.reduce((peak, v, i) => Math.max(peak, Math.abs(v - neutral[i]!)), 0);
    };
    expect(movement("Haitian and French") / movement("French")).toBeCloseTo(0.5, 2);
  }, 15000);

  it("separates nearby references on one seed and gives the card the final proportions", () => {
    const contour = (ethnicity: string, description = "") =>
      projectPortrait68(
        engine.model,
        anotherFace({ ...specOf({ ethnicity, face: description }), seed: 987 }),
      );
    for (const [a, b] of [
      ["European", "Eastern European"],
      ["South American", "Latin American"],
      ["Southeast Asian", "Vietnamese"],
      ["West African", "Central African"],
      ["Nordic", "Baltic"],
    ] as const) {
      const difference = deviation(contour(a), contour(b));
      expect(difference).toBeGreaterThan(1);
      expect(difference).toBeLessThan(5);
    }
    for (const name of ["German", "Japanese"]) {
      const length = (shape: string) => {
        const points = contour(name, shape);
        return points[8]![1] - points[27]![1];
      };
      expect(length("long face") - length("short face")).toBeGreaterThan(4);
    }
  });

  it("locks an unstated measurement at the sampled shape and nudges it in either direction", () => {
    const entry = {
      id: "11111111-1111-4111-8111-111111111111",
      role: "principal" as const,
      aka: [],
      anchor: { ...emptyCastAnchor("Pat", "female"), age: "32" },
    };
    const sample = (seed: number, noseWidth?: number) => {
      const subject = resolveFigureSubject({
        entry,
        newSeed: () => seed,
        overrides: noseWidth === undefined ? undefined : { face: { noseWidth } },
      });
      return atOnce(engine.build(profileToFigureSpec(subject))).skin;
    };
    const width = (skin: Float32Array) => {
      const points = projectPortrait68(engine.model, skin);
      return Math.abs(points[35]![0] - points[31]![0]);
    };
    // Check narrowing a narrow nose and widening a wide one, away from the mean.
    const narrow = sample(0);
    const wide = sample(1);
    expect(sample(0, 0).every((v, i) => v === narrow[i])).toBe(true);
    expect(width(sample(0, -0.1))).toBeLessThan(width(narrow));
    expect(width(sample(1, 0.1))).toBeGreaterThan(width(wide));
    const surveyed = { ...entry, anchor: { ...entry.anchor, ethnicity: "Japanese" } };
    const base = resolveFigureSubject({ entry: surveyed, newSeed: () => 987 });
    const spec = profileToFigureSpec(base);
    const { eyeWidth, noseProjection } = faceValues(spec);
    const locked = resolveFigureSubject({
      entry: surveyed,
      prior: base,
      overrides: { face: { eyeWidth, noseProjection } },
    });
    expect(atOnce(engine.build(profileToFigureSpec(locked))).skin).toEqual(
      atOnce(engine.build(spec)).skin,
    );
  }, 15000);

  it("keeps moving a broad jaw through the upper range without narrowing a stated nose", () => {
    const subject = { ...specOf({ ethnicity: "Japanese", face: "wide nose" }), seed: 987 };
    const contour = (jawWidth: number) =>
      projectPortrait68(engine.model, anotherFace({ ...subject, faceLocks: { jawWidth } }));
    const inner = contour(1);
    const outer = contour(2.5);
    const jaw = (p: Contour) => p[13]![0] - p[3]![0];
    const nose = (p: Contour) => p[35]![0] - p[31]![0];
    expect(jaw(outer) - jaw(inner)).toBeGreaterThan(1);
    expect(Math.abs(nose(outer) - nose(contour(0)))).toBeLessThan(0.5);
  });

  it("keeps deterministic offsets for the conditional identity model across descriptions", () => {
    // Include two descriptions of the same seed and a different seed.
    const portrait = (spec: typeof original) =>
      createHash("sha256").update(face.shape(spec)).digest("hex");
    expect(portrait(original)).toBe(
      "64fee433db10c09dff22da5b838507cd3dc088d905d92b506408f7da1efe2e4f",
    );
    expect(
      portrait(
        specOf(
          {
            face: "high cheekbones, thin lips, a square jaw and a prominent chin",
            eyes: "deep set eyes",
          },
          "male",
        ),
      ),
    ).toBe("230cb4f2947af03cc487a3455b72c3c633c2ebea1f184ba6aa3c7ede67ffcaf9");
    expect(portrait(other)).toBe(
      "a0cdd8cdc470bb96b74be00c97126a24b27f7260da5608bd9d70a32a3b1a8f08",
    );
  });

  it("keeps simultaneous shape extremes visible without pulling individual features out of place", () => {
    const entry = {
      id: "11111111-1111-4111-8111-111111111111",
      role: "principal" as const,
      aka: [],
      anchor: { ...emptyCastAnchor("Pat", "female"), age: "30", ethnicity: "Slovak" },
    };
    const base = resolveFigureSubject({ entry, newSeed: () => 371 });
    const extremes = Object.fromEntries(
      FACE_TRAITS.filter(isFaceShape).map((key, i) => [key, i % 2 ? -2.5 : 2.5]),
    );
    const edited = resolveFigureSubject({ entry, prior: base, overrides: { face: extremes } });
    const a = face.shape(profileToFigureSpec(base));
    const b = face.shape(profileToFigureSpec(edited));
    const distances = Array.from(engine.model.facial.vertices, (v) => {
      const d = (k: number) => 1000 * (b[3 * v + k]! - a[3 * v + k]!);
      return Math.hypot(d(0), d(1), d(2));
    });
    expect(Math.max(...distances)).toBeLessThan(8);
    expect(Math.hypot(...distances) / Math.sqrt(distances.length)).toBeGreaterThan(1);
  });

  it("keeps all 100 modes, with deterministic fine relief off the lids and lips", () => {
    const { model } = engine;
    const { vertices, residual, chart, lining } = model.facial;
    expect(model.faces + residual.length / (3 * vertices.length)).toBe(100);
    const skin = standing.skin.filter((_, i) => i % 4 !== 3);
    const relief = face.detail(original, skin);
    expect(relief).toEqual(standing.facialRelief);
    expect(relief).not.toEqual(face.detail(other, skin));
    const fixed = inRegion(model, "eye_sockets", "upper_lip", "lower_lip", "mouth_sock");
    expect(relief.every((h, i) => (fixed(vertices[i]!) ? h === 0 : Math.abs(h) <= 0.000681))).toBe(
      true,
    );
    expect(relief.filter((h) => Math.abs(h) > 0.00001).length).toBeGreaterThan(1000);
    expect(chart.every((value) => value >= 0 && value <= 1)).toBe(true);
    expect(lining.filter((w) => w > 0).length).toBe(1006);
    expect(lining.filter((w) => w > 0 && w < 255).length).toBeGreaterThan(100);
  });

  it("moves the cheeks, brows and jaw in the right direction during motion", () => {
    const { model } = engine;
    const [smile, brow, jaw] = model.facial.actions;
    const peak = (values: Float32Array, region: string) => {
      const inside = inRegion(model, region);
      return values.reduce(
        (y, v, i) => (i % 3 === 1 && inside(Math.floor(i / 3)) ? Math.max(v, y) : y),
        0,
      );
    };
    expect(peak(smile, "left_cheek_region")).toBeGreaterThan(0.001);
    expect(peak(brow, "right_brow_region")).toBeGreaterThan(0.001);
    expect(
      peak(
        jaw.map((v) => -v),
        "lower_lip",
      ),
    ).toBeGreaterThan(0.003);
    expect(peak(jaw, "upper_lip")).toBeGreaterThan(0);
    expect(expressionAt("idle", 3.7, 1.3, 1, 1)[1]).toBe(0);
    expect(expressionAt("walk", 1, 0, 1, 0.13)[2]).toBeGreaterThan(0.5);
    expect(model.facial.oralQuads.every((v) => v * 6 < model.facial.oral.length)).toBe(true);
  });
});

type Projection = ReturnType<typeof projectPortrait>;
const project = (shape: Shape) => projectPortrait(engine.model, shape.skin);
const error = (a: Projection, b: Projection) => {
  const names = Object.keys(b) as PortraitPoint[];
  return Math.sqrt(
    names.reduce((sum, k) => sum + (a[k][0] - b[k][0]) ** 2 + (a[k][1] - b[k][1]) ** 2, 0) /
      names.length,
  );
};
function framed(p: Projection): Projection {
  const image = { ...p };
  for (const name of Object.keys(p) as PortraitPoint[]) {
    const [x, y] = p[name];
    image[name] = [5 * x - 2 * y - 2700, 2 * x + 5 * y + 7900];
  }
  return image;
}

function anotherFace(person = other) {
  const target = standing.skin.slice();
  const a = face.shape(original);
  const b = face.shape(person);
  for (let i = 0; i < engine.model.n; i++)
    for (let k = 0; k < 3; k++) target[4 * i + k]! += b[3 * i + k]! - a[3 * i + k]!;
  return target;
}

type Contour = ReturnType<typeof projectPortrait68>;
function deviation(a: Contour, b: Contour, include: (i: number) => boolean = () => true) {
  const errors = a.flatMap(([x, y], i) =>
    include(i) ? [(x - b[i]![0]) ** 2 + (y - b[i]![1]) ** 2] : [],
  );
  return Math.sqrt(errors.reduce((sum, value) => sum + value, 0) / errors.length);
}

describe("local portrait fitting", () => {
  it("fits a known second face through scale, translation and roll without changing the body or the next build", () => {
    const { model } = engine;
    const marks = projectPortrait(model, anotherFace());
    const fit = atOnce(engine.build(original, framed(marks)));
    expect(error(project(fit), marks)).toBeLessThan(error(project(standing), marks) * 0.55);
    const head = new Set(model.facial.vertices);
    let peak = 0;
    for (let i = 0; i < model.n; i++) {
      const dist = Math.hypot(
        ...[0, 1, 2].map((j) => fit.skin[4 * i + j]! - standing.skin[4 * i + j]!),
      );
      peak = Math.max(peak, dist);
      if (!head.has(i) && dist !== 0) throw new Error(`Moved body vertex ${i}`);
      if (head.has(i) && fit.skin[4 * i] !== fit.clothedSkin[4 * i])
        throw new Error("Clothing displaced the face");
    }
    expect(peak).toBeGreaterThan(0.001);
    expect(peak).toBeLessThanOrEqual(0.005001);
    expect(fit.rig.joints).not.toEqual(standing.rig.joints);
    expect(atOnce(engine.build(original)).skin).toEqual(standing.skin);
  }, 15000);

  it("recognises its own projection and disregards a zero confidence point", () => {
    const p = project(standing);
    const marks = { ...p, chin: [99999, 0, 0] as const };
    const work = engine.build(original, marks);
    // The caller can reuse its coordinates while the solve is yielding.
    marks.leftEye = marks.rightEye;
    const same = atOnce(work);
    expect(same.skin).toEqual(standing.skin);
    const withReference = {
      ...original,
      faceGroups: { black: 1, white: 0, middleEastern: 0, asian: 0 },
      faceVariation: { masks: [1234], weight: 1 },
      faceReference: { jawWidth: 1, eyeSpacing: -1 },
    };
    expect(atOnce(engine.build(withReference, p)).skin).toEqual(standing.skin);
  });

  it("reconstructs withheld GNM landmarks despite a low-confidence outlier", () => {
    const { model } = engine;
    const target = projectPortrait68(model, anotherFace());
    const withheld = (index: number) => index % 5 === 1;
    const marks = target.map(([x, y], i) => {
      if (withheld(i)) return null;
      const u = x * 2 - y * 3 - 4100,
        v = x * 3 + y * 2 + 3400;
      return i === 55 ? ([u + 100, v - 200, 0.01] as const) : ([u, v] as const);
    });
    const fit = atOnce(engine.build(original, marks));
    const actual = projectPortrait68(model, fit.skin);
    expect(deviation(actual, target, withheld)).toBeLessThan(1);
    expect(deviation(actual, target)).toBeLessThan(
      0.5 * deviation(projectPortrait68(model, standing.skin), target),
    );
  });

  it("does not bake a portrait's smile and open jaw into the resting face", () => {
    const { model } = engine;
    const [smile, , jaw] = model.facial.actions;
    const posing = standing.skin.slice();
    for (let i = 0; i < model.skinCount; i++)
      for (let k = 0; k < 3; k++)
        posing[4 * i + k]! += 0.8 * smile[3 * i + k]! + 0.4 * jaw[3 * i + k]!;
    const marks = projectPortrait68(model, posing).map((mark, i) => (i % 5 === 1 ? null : mark));
    const fit = atOnce(engine.build(original, marks));
    expect(
      deviation(projectPortrait68(model, fit.skin), projectPortrait68(model, standing.skin)),
    ).toBeLessThan(0.2);
  });

  it("absorbs small camera rotations even with one unreliable eyelid point", () => {
    const { model } = engine;
    const camera = standing.skin.slice();
    const yaw = 0.14,
      pitch = -0.11;
    for (let i = 0; i < camera.length; i += 4) {
      const x = camera[i]!,
        y = camera[i + 1]!,
        z = camera[i + 2]!;
      camera[i] = x * Math.cos(yaw) + z * Math.sin(yaw);
      camera[i + 1] =
        y * Math.cos(pitch) - (z * Math.cos(yaw) - x * Math.sin(yaw)) * Math.sin(pitch);
    }
    const marks = projectPortrait68(model, camera).map(([x, y], i) =>
      i === 43 ? ([x + 120, y - 120, 0.01] as const) : ([x, y] as const),
    );
    const fitted = atOnce(engine.build(original, marks));
    expect(
      deviation(projectPortrait68(model, fitted.skin), projectPortrait68(model, standing.skin)),
    ).toBeLessThan(0.2);
  });

  it("rejects malformed, mirrored and insufficient observations before scheduling body work", () => {
    const p = project(standing);
    const tryFit = (marks: PortraitLandmarks) => engine.build(original, marks);
    expect(() => tryFit({ leftEye: p.leftEye, rightEye: p.rightEye })).toThrow(RangeError);
    expect(() => tryFit({ ...p, chin: [NaN, 2] })).toThrow(RangeError);
    expect(() => tryFit({ ...p, chin: [1, 2, 1.5] })).toThrow(RangeError);
    expect(() => tryFit({ ...p, noseTip: [1e9, 2] })).toThrow(RangeError);
    expect(() => tryFit({ ...p, leftEye: p.rightEye })).toThrow(RangeError);
    expect(() => tryFit({ ...p, leftEye: p.rightEye, rightEye: p.leftEye })).toThrow(RangeError);
    expect(() => tryFit([])).toThrow(RangeError);
    expect(() => tryFit(Array(68).fill(null))).toThrow(RangeError);
  });
});
