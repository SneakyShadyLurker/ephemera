import type { FigureSpec } from "@ephemera/core";
import { beforeAll, describe, expect, it } from "vitest";
import { Faces } from "../body/face.ts";
import { Fitter } from "../body/fit.ts";
import { volume } from "../body/model.ts";
import { atOnce } from "../body/work.ts";
import { shippedModel, specOf } from "../testing.ts";
import { Engine, type Shape } from "./engine.ts";

let engine: Engine;
beforeAll(() => {
  engine = new Engine(shippedModel());
});
const build = (spec: FigureSpec): Shape => atOnce(engine.build(spec));
/** Litres inside the skin. */
function litres({ skin }: Shape): number {
  const { n, skinQuads } = engine.model;
  const P = Float32Array.from({ length: 3 * n }, (_, i) => skin[4 * Math.floor(i / 3) + (i % 3)]!);
  return 1000 * volume(P, skinQuads);
}

describe("a body", () => {
  it.each([
    ["a slim woman", specOf({ height: "168cm", weight: "60kg", breasts: "EU 75C" }), 60],
    ["a heavy woman", specOf({ age: "45", height: "160cm", weight: "95kg", build: "plump" }), 95],
    [
      "a muscular man",
      specOf({ height: "190cm", weight: "98kg", build: "very muscular" }, "male"),
      98,
    ],
  ])("of %s stands at rest with the card's height and weight", (_, spec, kilograms) => {
    const shape = build(spec);
    expect(shape.skin.every(Number.isFinite)).toBe(true);
    expect(Math.abs(shape.height - spec.height)).toBeLessThan(0.7);
    // A body weighs about as many kilograms as it fills litres; muscle is denser, fat lighter.
    expect(Math.abs(litres(shape) / kilograms - 1)).toBeLessThan(0.1);
    expect(shape.residual).toBeLessThan(3e-3);
  });

  it("follows the words for its shape", () => {
    const plain = build(specOf({ height: "168cm", weight: "62kg" }));
    const hourglass = build(specOf({ height: "168cm", weight: "62kg", build: "hourglass figure" }));
    expect(hourglass.waist).toBeLessThan(plain.waist - 3);
    expect(hourglass.hips).toBeGreaterThan(plain.hips + 2);
  });

  it("meets girths the card states, beside training and age that would move them", () => {
    const shape = build(
      specOf({ age: "25", height: "170cm", weight: "65kg", build: "athletic, 90-70-95" }),
    );
    expect(Math.abs(shape.waist - 70)).toBeLessThan(1.5);
    expect(Math.abs(shape.hips - 95)).toBeLessThan(1.5);
  });

  it("comes out the same every time, whoever was built before", () => {
    const spec = specOf({ height: "172cm", weight: "70kg" });
    const first = build(spec);
    build(specOf({ height: "188cm", weight: "110kg" }, "male"));
    expect(build(spec).skin).toEqual(first.skin);
  });

  it("sculpts all distinct breast shapes with converged gravity settle and exact bilateral apex tracking", () => {
    const shapes = [
      "round",
      "teardrop",
      "bell-shaped",
      "athletic",
      "east-west",
      "side-set",
      "close-set",
      "slender",
      "conical",
      "relaxed pendulous",
      "asymmetric, left larger",
    ] as const;
    const built = new Map<string, Shape>();
    for (const desc of shapes) {
      const spec = specOf({
        age: "28",
        height: "168cm",
        weight: "60kg",
        breasts: `EU 75D, ${desc}`,
      });
      const shape = build(spec);
      expect(shape.skin.every(Number.isFinite)).toBe(true);
      expect(shape.residual).toBeLessThan(3e-3);
      expect(Math.abs(litres(shape) / 60 - 1)).toBeLessThan(0.1);
      expect(shape.nippleLeft[0]).toBeGreaterThan(0.05);
      expect(shape.nippleRight[0]).toBeLessThan(-0.05);
      built.set(desc, shape);
    }

    const round = built.get("round")!;
    const athletic = built.get("athletic")!;
    const conical = built.get("conical")!;
    const closeSet = built.get("close-set")!;
    const sideSet = built.get("side-set")!;
    const eastWest = built.get("east-west")!;
    const relaxed = built.get("relaxed pendulous")!;
    const asym = built.get("asymmetric, left larger")!;

    // Close-set breasts place apexes closer to midline than side-set and east-west.
    expect(closeSet.nipple[0]).toBeLessThan(sideSet.nipple[0] - 0.008);
    expect(closeSet.nipple[0]).toBeLessThan(eastWest.nipple[0] - 0.008);

    // Relaxed pendulous breasts settle lower under soft-tissue gravity than firm round/athletic ones.
    const maxZPointY = (shape: Shape, side: 1 | -1) => {
      const T = engine.model.template;
      let bestZ = -Infinity;
      let bestY = 0;
      for (let v = 0; v < engine.model.skinCount; v++) {
        if (T[3 * v]! * side > 0.03 && shape.traits[4 * v + 2]! > 0.005) {
          const z = shape.skin[4 * v + 2]!;
          if (z > bestZ) {
            bestZ = z;
            bestY = shape.skin[4 * v + 1]!;
          }
        }
      }
      return { bestZ, bestY };
    };
    expect(maxZPointY(relaxed, 1).bestY).toBeLessThan(maxZPointY(round, 1).bestY - 0.01);
    expect(maxZPointY(relaxed, 1).bestY).toBeLessThan(maxZPointY(athletic, 1).bestY - 0.01);

    // Conical breasts project further forward for the same volume than broad athletic breasts.
    const maxMoundH = (shape: Shape, side: 1 | -1) => {
      const T = engine.model.template;
      let best = 0;
      for (let v = 0; v < engine.model.skinCount; v++) {
        if (T[3 * v]! * side > 0.03 && shape.traits[4 * v + 2]! > best)
          best = shape.traits[4 * v + 2]!;
      }
      return best;
    };
    expect(maxMoundH(conical, 1)).toBeGreaterThan(maxMoundH(athletic, 1) + 0.004);

    // Asymmetric (left larger) builds a larger left breast (+x) and distinct bilateral apexes.
    expect(maxMoundH(asym, 1)).toBeGreaterThan(maxMoundH(asym, -1) + 0.003);
    expect(asym.nippleLeft[1]).toBeLessThan(asym.nippleRight[1] - 0.001);
  }, 30_000);

  it("conserves bilateral breast volume for asymmetric chests at the top of the supported range", () => {
    const symMax = build(
      specOf({ age: "28", height: "168cm", weight: "68kg", breasts: "EU 75K, teardrop" }),
    );
    const asymMax = build(
      specOf({
        age: "28",
        height: "168cm",
        weight: "68kg",
        breasts: "EU 75K, asymmetric, left larger",
      }),
    );
    expect(asymMax.residual).toBeLessThan(3e-3);
    expect(Math.abs(litres(asymMax) - litres(symMax))).toBeLessThan(0.04);
  });

  it("moves regional body proportions while keeping stated height, weight, and convergence", () => {
    const fitter = new Fitter(engine.model);
    const toPositions = ({ skin }: Shape) =>
      Float32Array.from(
        { length: 3 * engine.model.n },
        (_, i) => skin[4 * Math.floor(i / 3) + (i % 3)]!,
      );
    const baseSpec = specOf({ age: "28", height: "174cm", weight: "70kg" }, "male");
    const broad = build({
      ...baseSpec,
      proportions: { ...baseSpec.proportions, shoulders: 1.5, arms: 1.4 },
    });
    const narrow = build({
      ...baseSpec,
      proportions: { ...baseSpec.proportions, shoulders: -1.5, arms: -1.4 },
    });
    expect(broad.residual).toBeLessThan(3e-3);
    expect(narrow.residual).toBeLessThan(3e-3);
    expect(Math.abs(broad.height - 174)).toBeLessThan(0.8);
    expect(Math.abs(narrow.height - 174)).toBeLessThan(0.8);
    expect(fitter.measure(toPositions(broad), "shoulders")).toBeGreaterThan(
      fitter.measure(toPositions(narrow), "shoulders") + 0.025,
    );
    expect(fitter.measure(toPositions(broad), "arm")).toBeGreaterThan(
      fitter.measure(toPositions(narrow), "arm") + 0.015,
    );

    const longLegged = build({
      ...baseSpec,
      proportions: { ...baseSpec.proportions, legRatio: 1.5, glutes: 1.4 },
    });
    const shortLegged = build({
      ...baseSpec,
      proportions: { ...baseSpec.proportions, legRatio: -1.5, glutes: -1.4 },
    });
    expect(fitter.measure(toPositions(longLegged), "legRatio")).toBeGreaterThan(
      fitter.measure(toPositions(shortLegged), "legRatio") + 0.015,
    );
    expect(fitter.measure(toPositions(longLegged), "glute")).toBeGreaterThan(
      fitter.measure(toPositions(shortLegged), "glute") + 0.005,
    );
  });

  it("applies the expanded facial landmarks cleanly", () => {
    const faces = new Faces(engine.model);
    const base = specOf({ age: "28" });
    const wideEyes = faces.shape({ ...base, face: { eyeSpacing: 2 } });
    const narrowEyes = faces.shape({ ...base, face: { eyeSpacing: -2 } });
    let maxDiff = 0;
    for (let i = 0; i < wideEyes.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(wideEyes[i]! - narrowEyes[i]!));
    }
    expect(maxDiff).toBeGreaterThan(0.002);
    expect(wideEyes.every(Number.isFinite)).toBe(true);
  });

  it("never reuses a stale or partial volume gradient across seeded fits", () => {
    const { model } = engine;
    const fitter = new Fitter(model);
    const mean = new Float64Array(model.k);
    mean[model.skeletal + 1] = -1.2;
    const fixed = new Float64Array(model.k);
    const free = new Float64Array(model.k).fill(1);
    const targetVol = 0.06747966138;

    // 1. A fit with fixed directions must not poison a subsequent seeded fit that frees them.
    const fixedSeed = atOnce(fitter.fit({ volume: [targetVol, 0.0002] }, mean, fixed, 2));
    expect(fixedSeed.volGrad).toBeUndefined();
    const unseeded = atOnce(fitter.fit({ volume: [targetVol, 0.0002] }, fixedSeed.z, free, 6));
    const seeded = atOnce(
      fitter.fit({ volume: [targetVol, 0.0002] }, fixedSeed.z, free, 6, fixedSeed),
    );
    expect(Math.abs(volume(seeded.P, model.skinQuads) - targetVol)).toBeLessThan(0.0005);
    expect(
      Math.abs(volume(seeded.P, model.skinQuads) - volume(unseeded.P, model.skinQuads)),
    ).toBeLessThan(1e-4);

    // 2. A 1-pass fit that takes a large step must invalidate its exported volume gradient.
    const bigTarget = 0.12;
    const stage1 = atOnce(fitter.fit({ volume: [bigTarget, 0.0002] }, mean, free, 1));
    expect(stage1.volGrad).toBeUndefined();
    const stage2Seeded = atOnce(
      fitter.fit({ volume: [bigTarget, 0.0002] }, stage1.z, free, 1, stage1),
    );
    const stage2Plain = atOnce(
      fitter.fit({ volume: [bigTarget, 0.0002] }, stage1.z, free, 1, { z: stage1.z, P: stage1.P }),
    );
    expect(
      Math.abs(volume(stage2Seeded.P, model.skinQuads) - volume(stage2Plain.P, model.skinQuads)),
    ).toBeLessThan(1e-5);
  });

  it("matches ANSUR II height-allometric hip, chest, and arm proportions across stature and sex", () => {
    const fitter = new Fitter(engine.model);
    const toP = ({ skin }: Shape) =>
      Float32Array.from(
        { length: 3 * engine.model.n },
        (_, i) => skin[4 * Math.floor(i / 3) + (i % 3)]!,
      );
    // Short vs tall women at identical BMI (~24.1): ANSUR II hip means 95.9 cm (153cm) vs 103.1 cm (172cm).
    const shortWoman = build(specOf({ age: "28", height: "153cm", weight: "57kg" }));
    const tallWoman = build(specOf({ age: "28", height: "172cm", weight: "71kg" }));
    expect(Math.abs(shortWoman.hips - 95.9)).toBeLessThan(2.5);
    expect(Math.abs(tallWoman.hips - 103.1)).toBeLessThan(2.5);
    expect(tallWoman.hips).toBeGreaterThan(shortWoman.hips + 4);
    expect(tallWoman.waist).toBeGreaterThan(shortWoman.waist + 3);

    // Average ANSUR II male (176 cm, 76 kg, BMI 24.5): hip mean 96.9 cm, chest mean 99.9 cm.
    const avgMan = build(specOf({ age: "30", height: "176cm", weight: "76kg" }, "male"));
    const avgWoman = build(specOf({ age: "29", height: "163cm", weight: "65kg" }));
    expect(Math.abs(avgMan.hips - 96.9)).toBeLessThan(2.0);
    expect(Math.abs(fitter.tape(toP(avgMan), "chest") - 99.9)).toBeLessThan(2.0);
    // Live mid-humerus slice ensures average male upper arm is never narrower than smaller female arm.
    expect(fitter.measure(toP(avgMan), "arm")).toBeGreaterThan(
      fitter.measure(toP(avgWoman), "arm"),
    );
  });
});
