import type { FigureSpec } from "@ephemera/core";
import { beforeAll, describe, expect, it } from "vitest";
import { Anatomy, breasts } from "../body/anatomy.ts";
import { Faces } from "../body/face.ts";
import { type BodyOutline, Fitter } from "../body/fit.ts";
import { inRegion, volume } from "../body/model.ts";
import { bodyVolume } from "../body/person.ts";
import { atOnce } from "../body/work.ts";
import { anchorOnSurface } from "../render/nipples.ts";
import { shippedModel, specOf } from "../testing.ts";
import { contactSlope } from "./contact.ts";
import { coloredCageOf, DynamicTissueCpu } from "./dynamic.ts";
import { Engine, positions, type Shape } from "./engine.ts";

let engine: Engine;
beforeAll(() => {
  engine = new Engine(shippedModel());
});
const build = (spec: FigureSpec): Shape => atOnce(engine.build(spec));
/** Litres inside the skin. */
function litres({ skin }: Shape): number {
  return 1000 * volume(positions(skin), engine.model.skinQuads);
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

  it("grows the abdomen by stage without refitting the ribcage or legs as a heavier body", () => {
    const spec = specOf({
      height: "157 cm",
      weight: "43 kg",
      build: "waifish, waist 57 cm, hips 84 cm, underbust 63 cm",
      breasts: "UK 30GG",
    });
    const middle = build({ ...spec, pregnancyWeeks: 20 });
    const late = build({ ...spec, pregnancyWeeks: 40 });
    const measured = {
      ...spec,
      pregnancyWeeks: 24,
      measuredPregnancyWeeks: 24,
      girths: { waist: 72, hips: 84, exact: true },
    };
    const start = build(measured);
    const advanced = build({ ...measured, pregnancyWeeks: 40 });
    expect(Math.abs(start.waist - 72)).toBeLessThan(1);
    expect(advanced.waist).toBeGreaterThan(start.waist + 10);
    expect(advanced.waist).toBeLessThan(start.waist + 20);
    expect(Math.abs(advanced.underbust - 63)).toBeLessThan(1);
    expect(Math.abs(advanced.hips - 84)).toBeLessThan(1);
    expect(middle.waist).toBeGreaterThan(58);
    expect(late.waist).toBeGreaterThan(middle.waist + 12);
    expect(Math.abs(late.underbust - 63)).toBeLessThan(1);
    expect(Math.abs(late.hips - 84)).toBeLessThan(1);
    expect(late.residual).toBeLessThan(3e-3);
    expect(late.skin.every(Number.isFinite)).toBe(true);
    const fit = new Fitter(engine.model);
    const thigh = (shape: Shape) => fit.measure(positions(shape.skin), "thigh");
    expect(Math.abs(thigh(late) - thigh(middle))).toBeLessThan(0.005);
  });

  it("follows the words for its shape", () => {
    const plain = build(specOf({ height: "168cm", weight: "62kg" }));
    const hourglass = build(specOf({ height: "168cm", weight: "62kg", build: "hourglass figure" }));
    expect(hourglass.waist).toBeLessThan(plain.waist - 3);
    expect(hourglass.hips).toBeGreaterThan(plain.hips + 2);
  });

  it.each([90, 105])("holds a stated %i cm chest alongside cup size, age and training", (chest) => {
    const shape = build(
      specOf({
        age: "25",
        height: "170cm",
        weight: "65kg",
        build: `athletic, ${chest}-70-95`,
        breasts: "EU 75D, round breasts",
      }),
    );
    expect(Math.abs(shape.chest - chest)).toBeLessThan(0.5);
    const intended = 1000 * bodyVolume(65, shape.composition.fatPercent);
    expect(Math.abs(litres(shape) - intended)).toBeLessThan(0.25);
    expect(Math.abs(shape.waist - 70)).toBeLessThan(1.5);
    expect(Math.abs(shape.hips - 95)).toBeLessThan(1.5);
    expect(shape.residual).toBeLessThan(3e-3);
  });

  it.each([
    ["168cm", "60kg", 180],
    ["165cm", "122kg", 132],
  ])("fits a bust tape without a band or volume at %s and %s", (height, weight, chest) => {
    const spec = specOf({ height, weight, build: `bust ${chest} cm` });
    expect(Math.abs(build(spec).chest - chest)).toBeLessThan(2);
    if (chest === 132) {
      // This tape is typical for the frame. It should not triple the volume.
      expect(Math.abs(spec.breast - specOf({ height, weight }).breast)).toBeLessThan(100);
    }
  });

  it("fits a stated ribcage independently of the volume and full chest tape", () => {
    for (const underbust of [75, 80]) {
      const shape = build(
        specOf({
          height: "168cm",
          weight: "60kg",
          build: `underbust ${underbust} cm, bust 92 cm`,
          breasts: "365 mL each, teardrop",
        }),
      );
      expect(Math.abs(shape.underbust - underbust)).toBeLessThan(1.5);
      expect(Math.abs(shape.chest - 92)).toBeLessThan(1.5);
    }
  });

  it.each([
    specOf({ height: "185cm", weight: "98kg", build: "muscular build, chest 111cm" }, "male"),
    specOf({
      height: "174cm",
      weight: "61kg",
      build: "athletic, narrow waist, bust 90cm, underbust 76cm",
      breasts: "EU 75C",
    }),
    specOf({
      height: "172cm",
      weight: "75kg",
      build: "pear-shaped, bust 106cm",
      breasts: "EU 80F",
    }),
  ])("holds the chest tape on the settled torso at $height cm", (spec) => {
    const shape = build(spec);
    const { bustGirth, underbustGirth } = spec.proportions;
    expect(Math.abs(shape.chest - bustGirth!)).toBeLessThan(1);
    if (underbustGirth !== undefined)
      expect(Math.abs(shape.underbust - underbustGirth)).toBeLessThan(1);
    expect(shape.residual).toBeLessThan(3e-3);
    const target = 1000 * bodyVolume(spec.weight, shape.composition.fatPercent);
    expect(Math.abs(litres(shape) / target - 1)).toBeLessThan(0.02);
  });

  it("reduces held-out silhouette errors on the settled clothing envelope", () => {
    // Independent crops of the round rear and side plates. Hold out alternate rows.
    const rows = (y: number[], widths: number[]) => y.map((at, i) => [at, widths[i]!] as const);
    const rear = { yaw: Math.PI, waistY: 235, hipY: 751, hipWidth: 952 };
    const side = { yaw: Math.PI / 2, waistY: 255, hipY: 765, hipWidth: 596 };
    const views: BodyOutline[] = [
      { ...rear, samples: rows([235, 493, 1009, 1267], [645, 826, 1005, 969]) },
      { ...side, samples: rows([255, 510, 1020, 1275], [429, 553, 518, 455]) },
    ];
    const heldOut: BodyOutline[] = [
      { ...rear, samples: rows([364, 622, 880, 1138], [717, 911, 980, 1011]) },
      { ...side, samples: rows([383, 638, 893, 1148], [488, 581, 597, 476]) },
    ];
    const spec = specOf({ height: "168cm", weight: "60kg", build: "90-70-95", ass: "round butt" });
    const error = (shape: Shape) =>
      engine.outlineErrors(shape, heldOut).reduce((sum, px) => sum + Math.abs(px), 0);
    const baseline = error(build(spec));
    const fitted = atOnce(engine.build(spec, undefined, views));
    expect(error(fitted)).toBeLessThan(0.9 * baseline);
    expect(Math.abs(fitted.hips - 95)).toBeLessThan(1.5);
  });

  it("comes out the same every time, whoever was built before", () => {
    const spec = specOf({ height: "172cm", weight: "70kg" });
    const first = build(spec);
    build(specOf({ height: "188cm", weight: "110kg" }, "male"));
    expect(build(spec).skin).toEqual(first.skin);
    // At equal stature and mass, even hand contours have their own identity.
    // Measure changes in distances so a change in pose alone cannot pass.
    const second = build({ ...spec, seed: spec.seed ^ 0x55aa });
    const hand = inRegion(engine.model, "left_hand");
    const span = (shape: Shape, i: number, j: number) =>
      Math.hypot(
        shape.skin[4 * i]! - shape.skin[4 * j]!,
        shape.skin[4 * i + 1]! - shape.skin[4 * j + 1]!,
        shape.skin[4 * i + 2]! - shape.skin[4 * j + 2]!,
      );
    let start = -1;
    let change = 0;
    for (let i = 0; i < engine.model.skinCount; i++) {
      if (!hand(i)) continue;
      if (start < 0) start = i;
      change = Math.max(change, Math.abs(span(first, start, i) - span(second, start, i)));
    }
    expect(change).toBeGreaterThan(0.0002);
    expect(Math.abs(second.height - spec.height)).toBeLessThan(0.7);
  });

  it("keeps a shallow outward-facing landmark on each dome at high body weight", () => {
    const spec = specOf({ breasts: "east-west breasts" });
    spec.intimate.breasts.splay = 0.85;
    const shape = build({ ...spec, age: 60, height: 165, weight: 145, breast: 80 });
    const { model } = engine;
    for (const [x, y] of [shape.nippleLeft, shape.nippleRight]) {
      const { stencil, tpl } = anchorOnSurface(model, shape.skin, x, y, 0.08, shape.traits);
      let peak = 0,
        h = 0;
      for (let v = 0; v < model.skinCount; v++) {
        if (x * model.template[3 * v]! > 0) peak = Math.max(peak, shape.traits[4 * v + 2]!);
      }
      for (let i = 0; i < stencil.length; i += 4)
        h += stencil[i + 1]! * shape.traits[4 * stencil[i]! + 2]!;
      expect(peak).toBeGreaterThan(0.005);
      expect(h).toBeGreaterThan(0.7 * peak);
      expect(tpl[2]).toBeGreaterThan(0.08);
    }
  });

  it("uses the same body boundary for the rest mesh and motion constraints", () => {
    const { rig } = build({ ...specOf({}, "male"), male: 0.75 });
    expect(rig.female).toBe(false);
    expect(rig.skinBindings.length).toBe(4 * engine.model.skinCount);
    expect(rig.axillaryTether.some(Boolean)).toBe(false);
    expect(
      rig.patches.some(
        (limb, k) => k < 4 * engine.model.cage.nodes.length && k % 4 === 3 && limb !== 0,
      ),
    ).toBe(false);
  });

  it("does not restore the scanned chest when the card specifies zero volume", () => {
    const flat = specOf({ height: "168cm", weight: "60kg", breasts: "flat chest" });
    const zero = build(flat);
    const gain = litres(build({ ...flat, breast: 80 })) - litres(zero);
    // Both sides use the same fitted wall. Allow for compression after settling.
    expect(gain).toBeCloseTo(0.16, 1);
    // The first millilitre must not move the attachment down the ribcage.
    const point = (s: Shape) =>
      anchorOnSurface(engine.model, s.skin, ...s.nippleLeft, 0.08, s.traits).pos;
    for (const male of [flat.male, 0.5]) {
      const base = male === flat.male ? zero : build({ ...flat, male });
      const tiny = build({ ...flat, male, breast: 1 });
      const start = point(base);
      expect(Math.hypot(...point(tiny).map((x, i) => x - start[i]!))).toBeLessThan(0.001);
      expect(Math.abs(tiny.areolaRadius - base.areolaRadius)).toBeLessThan(0.0001);
    }
  });

  it("fits a large cup on a slight frame without widening the measured waist and hips", () => {
    const frame = {
      age: "32",
      height: "157cm",
      weight: "43kg",
      build: "waifish, waist 57cm, hips 84cm, underbust 66cm",
    };
    const plain = build(specOf(frame));
    const full = build(specOf({ ...frame, breasts: "GG cup" }));
    expect(full.chest).toBeGreaterThan(plain.chest + 5);
    expect(Math.abs(full.waist - 57)).toBeLessThan(1);
    expect(Math.abs(full.hips - 84)).toBeLessThan(1);
    expect(Math.abs(full.underbust - 66)).toBeLessThan(1);
    expect(full.residual).toBeLessThan(3e-3);
  });

  it("allocates measured displaced volume to each side before gravity and contact", () => {
    const { template, skinQuads, skinCount } = engine.model;
    const anatomy = new Anatomy(engine.model);
    const chest = template.slice();
    atOnce(anatomy.flattenChest(chest));
    const base = volume(chest, skinQuads);
    const preset = specOf({ breasts: "EU 75D, asymmetric breasts" }).intimate.breasts;
    for (const size of [80, 460, 1600, 5000, 25_000, 100_000]) {
      for (const asymmetry of [-0.21, 0.21]) {
        const { height, direction } = breasts(anatomy, chest, size, { ...preset, asymmetry });
        for (const side of [-1, 1]) {
          const skin = chest.slice();
          for (let v = 0; v < skinCount; v++) {
            if (template[3 * v]! * side <= 0) continue;
            for (let k = 3 * v; k < 3 * v + 3; k++) skin[k]! += height[v]! * direction[k]!;
          }
          const ml = 1e6 * (volume(skin, skinQuads) - base);
          expect(Math.abs(ml - size * (1 + side * asymmetry))).toBeLessThan(0.02);
        }
      }
    }
  });

  it("changes load and settlement continuously with size, age and body composition on the same saved profile", () => {
    const spec = specOf({
      height: "168cm",
      weight: "60kg",
      breasts: "EU 75D, round breasts",
      ass: "round butt",
    });
    const sample = (age: number, weight: number, breast: number, profile = spec) => {
      const shape = build({ ...profile, age, weight, breast });
      const { rig, residual } = shape;
      expect(residual).toBeLessThan(3e-3);
      const {
        cage: { nodes },
        template: T,
      } = engine.model;
      const n = nodes.length;
      let chest = 0,
        hips = 0,
        drop = 0,
        seatDrop = 0;
      for (let i = 0; i < n; i++) {
        const a = 3 * nodes[i]!;
        if (!rig.nodeInvMass[n + i] || !rig.nodeInvMass[2 * n + i]) continue;
        const mass = 1 / rig.nodeInvMass[n + i]! + 1 / rig.nodeInvMass[2 * n + i]!;
        const y = 3 * (2 * n + i) + 1;
        const sag = rig.standingCageX[y]! - rig.settledCage[y]!;
        if (rig.overhang[i]) {
          chest += mass;
          drop += sag * mass;
        } else if (
          Math.abs(T[a]!) < 0.16 &&
          T[a + 1]! > 0.75 &&
          T[a + 1]! < 0.94 &&
          T[a + 2]! < -0.065
        ) {
          hips += mass;
          seatDrop += sag * mass;
        }
      }
      return { shape, chest, hips, drop: drop / chest, seatDrop: seatDrop / hips };
    };
    const young = sample(28, 60, 460);
    const older = sample(80, 60, 460);
    const larger = sample(28, 60, 1500);
    const heavy = sample(28, 60, 5000);
    const oversized = sample(28, 60, 25_000);
    const heavier = sample(28, 95, 460);
    expect(young.drop).toBeGreaterThan(0.002);
    expect(larger.chest).toBeGreaterThan(2 * young.chest);
    expect(larger.drop).toBeGreaterThan(young.drop + 0.005);
    // The free pole carries its added mass below the original chest band.
    // The same tissue must not change the waist and hip tapes under it.
    expect(heavy.chest).toBeGreaterThan(2 * larger.chest);
    expect(oversized.chest).toBeGreaterThan(4 * heavy.chest);
    expect(heavy.drop).toBeGreaterThan(larger.drop);
    expect(oversized.drop).toBeGreaterThan(heavy.drop);
    expect(oversized.shape.chest).toBeGreaterThan(1.3 * heavy.shape.chest);
    expect(Math.abs(oversized.shape.waist - heavy.shape.waist)).toBeLessThan(1);
    expect(Math.abs(oversized.shape.hips - heavy.shape.hips)).toBeLessThan(1);
    expect(older.drop).toBeGreaterThan(young.drop + 0.002);
    expect(older.seatDrop).toBeGreaterThan(young.seatDrop + 0.001);
    expect(heavier.hips).toBeGreaterThan(1.5 * young.hips);
    expect(heavier.seatDrop).toBeGreaterThan(young.seatDrop + 0.002);

    // A saved soft profile can retain its placement after a switch to implants.
    const implant = specOf({ height: "168cm", weight: "60kg", breasts: "augmented breasts" });
    implant.intimate.breasts.firmness = 0.1;
    implant.intimate.breasts.ptosis = 1;
    const supported = sample(90, 60, 1600, implant);
    expect(supported.drop).toBeGreaterThan(0);
    expect(supported.drop).toBeLessThan(0.009);
  }, 30_000);

  it("retains positive active cell volumes at the sternum, flank and lower pole under heavy loads", () => {
    const colored = coloredCageOf(engine.model);
    for (const [age, height, weight, breast, kind, ass, asymmetry] of [
      [28, 168, 60, 5000, "side-set"],
      [28, 168, 60, 25_000, "close-set"],
      [90, 145, 32, 1600, "relaxed pendulous"],
      [90, 145, 32, 1600, "athletic"],
      [90, 155, 95, 1600, "augmented"],
      [31, 149, 121, 1587, "conical"],
      [84, 147, 95, 1563, "side-set", "square butt", 0.0538],
      [88, 149, 98, 578, "augmented", "athletic muscular glutes", 0.04672],
      [64, 155, 113, 552, "close-set", "athletic muscular glutes", -0.02982],
    ] as const) {
      const spec = specOf({
        height: "168cm",
        weight: "60kg",
        breasts: `EU 75D, ${kind} breasts`,
        ...(ass ? { ass } : {}),
      });
      if (asymmetry !== undefined) spec.intimate.breasts.asymmetry = asymmetry;
      const { rig, residual, skin, traits } = build({ ...spec, age, height, weight, breast });
      expect(residual).toBeLessThan(3e-3);
      // Both sides must flatten against the same tangent under load.
      // Wider roots can still leave a gap even with a large volume.
      const z = rig.trunkField!.sternumZ;
      const slope = contactSlope(rig.breastSites, rig.settledCage, z);
      const points = [0, 0];
      let clearance = Infinity;
      for (let v = 0; v < engine.model.skinCount; v++) {
        if (traits[4 * v + 2]! <= 0.005) continue;
        const side = Math.sign(engine.model.template[3 * v]!);
        const gap = side * (skin[4 * v]! - slope * Math.max(0, skin[4 * v + 2]! - z));
        clearance = Math.min(clearance, gap);
        if (gap < 0.0001) points[side > 0 ? 0 : 1]!++;
      }
      expect(clearance).toBeGreaterThan(0);
      if (breast === 25_000) expect(Math.min(...points)).toBeGreaterThan(2);
      if (breast === 5000) expect(clearance).toBeGreaterThan(0.005);
      let lost = 0;
      for (let e = 0; e < colored.tetCount; e++) {
        if (engine.preSculptValid[colored.tetOrder[e]!] && !rig.tetMat[e * 4]) lost++;
      }
      expect(lost).toBe(0);
      const stats = new DynamicTissueCpu(engine.model, rig).volumeStats();
      expect(stats.minJ).toBeGreaterThan(0);
    }
  }, 30_000);

  it("conserves bilateral breast volume for asymmetric chests above 1600 mL", () => {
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
    expect(fitter.measure(positions(broad.skin), "shoulders")).toBeGreaterThan(
      fitter.measure(positions(narrow.skin), "shoulders") + 0.025,
    );
    expect(fitter.measure(positions(broad.skin), "arm")).toBeGreaterThan(
      fitter.measure(positions(narrow.skin), "arm") + 0.015,
    );

    const longLegged = build({
      ...baseSpec,
      proportions: { ...baseSpec.proportions, legRatio: 1.5, glutes: 1.4 },
    });
    const shortLegged = build({
      ...baseSpec,
      proportions: { ...baseSpec.proportions, legRatio: -1.5, glutes: -1.4 },
    });
    expect(fitter.measure(positions(longLegged.skin), "legRatio")).toBeGreaterThan(
      fitter.measure(positions(shortLegged.skin), "legRatio") + 0.015,
    );
    expect(fitter.measure(positions(longLegged.skin), "glute")).toBeGreaterThan(
      fitter.measure(positions(shortLegged.skin), "glute") + 0.005,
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

  it("keeps the residual shapes in range without giving up stature or volume on a demanding fit", () => {
    const { model } = engine;
    const fitter = new Fitter(model);
    const mean = new Float64Array(model.k);
    mean[model.skeletal + 1] = 1.3;
    const fit = atOnce(
      fitter.fit(
        {
          height: [1.7, 0.0005],
          volume: [0.06326, 0.0002],
          waist: [0.7, 0.004],
          hips: [0.95, 0.004],
          chest: [1.15, 0.004],
        },
        mean,
        new Float64Array(model.k).fill(1),
      ),
    );
    expect(Math.max(...fit.z.subarray(model.skeletal).map(Math.abs))).toBeLessThanOrEqual(3);
    expect(Math.abs(fitter.height(fit.P) - 1.7)).toBeLessThan(0.0005);
    expect(Math.abs(volume(fit.P, model.skinQuads) - 0.06326)).toBeLessThan(0.0002);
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

  it("fits a larger hip tape through the seat and keeps breadth independent of the abdomen", () => {
    const fitter = new Fitter(engine.model);
    const profile = (hips: number, words = "", ass = "") => {
      const shape = build(
        specOf({
          height: "168 cm",
          weight: "60 kg",
          build: `waist 66 cm, hips ${hips} cm, ${words}`,
          ass,
        }),
      );
      expect(Math.abs(shape.hips - hips)).toBeLessThan(1);
      expect(Math.abs(shape.waist - 66)).toBeLessThan(1);
      const skin = positions(shape.skin);
      // Check the physical tape independently. The widest ring can lie
      // several centimetres below the outline's hip landmark.
      const crotch = fitter.floor(skin) + fitter.measure(skin, "legRatio");
      const top = skin[3 * fitter.front(0.9) + 1]!;
      let peak = 0;
      for (let y = crotch; y <= top; y += 0.005) peak = Math.max(peak, fitter.girth(skin, y).value);
      expect(Math.abs(100 * peak - hips)).toBeLessThan(1);
      const front = (y: number) => skin[3 * fitter.front(y) + 2]!;
      // Check the whole lower midline on settled skin, including points
      // above and below the one used by the fitter.
      const abdomen = Math.max(...[0.89, 0.92, 0.95, 0.98, 1.01, 1.04].map(front)) - front(1.055);
      const breadth = fitter.measure(skin, "hipBreadth");
      let rear = Infinity;
      const template = engine.model.template;
      for (let i = 0; i < skin.length; i += 3) {
        if (template[i + 1]! > 0.78 && template[i + 1]! < 0.93 && Math.abs(template[i]!) < 0.14)
          rear = Math.min(rear, skin[i + 2]!);
      }
      return {
        abdomen,
        fromRibs: abdomen + front(1.055) - front(1.145),
        breadth,
        lower: fitter.measure(skin, "lowerHipBreadth"),
        depth: front(1.055) - rear,
      };
    };
    const small = profile(90);
    const large = profile(110);
    expect(large.abdomen).toBeLessThan(0.018);
    expect(large.fromRibs).toBeLessThan(0.025);
    expect(large.lower / large.breadth).toBeLessThan(1.14);
    expect(large.breadth - small.breadth).toBeLessThan(0.067);
    expect(large.depth - small.depth).toBeGreaterThan(0.025);
    const wide = profile(100, "broad hips", "round glutes");
    const narrow = profile(100, "narrow hips", "round glutes");
    expect(wide.breadth - narrow.breadth).toBeGreaterThan(0.012);
    expect(narrow.depth).toBeGreaterThan(wide.depth);
    const flat = profile(100, "broad hips", "flat glutes");
    expect(wide.depth - flat.depth).toBeGreaterThan(0.012);
  });

  it("matches ANSUR II height-allometric hip, chest, and arm proportions across stature and sex", () => {
    const fitter = new Fitter(engine.model);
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
    expect(Math.abs(fitter.tape(positions(avgMan.skin), "chest") - 99.9)).toBeLessThan(2.0);
    // Live mid-humerus slice ensures average male upper arm is never narrower than smaller female arm.
    expect(fitter.measure(positions(avgMan.skin), "arm")).toBeGreaterThan(
      fitter.measure(positions(avgWoman.skin), "arm"),
    );
  });
});
