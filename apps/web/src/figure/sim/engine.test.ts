import type { FigureSpec } from "@ephemera/core";
import { beforeAll, describe, expect, it } from "vitest";
import { Anatomy, breasts } from "../body/anatomy.ts";
import { Faces } from "../body/face.ts";
import { type BodyOutline, Fitter } from "../body/fit.ts";
import { inRegion, volume } from "../body/model.ts";
import { bodyVolume } from "../body/person.ts";
import { atOnce } from "../body/work.ts";
import { anchorOnSurface } from "../render/nipples.ts";
import { applyLevel3 } from "../render/subdivide.ts";
import { buildMeshTopology } from "../render/surface.ts";
import { shippedModel, specOf } from "../testing.ts";
import { contactSlope } from "./contact.ts";
import { coloredCageOf, DynamicTissueCpu } from "./dynamic.ts";
import { Engine, positions, type Shape } from "./engine.ts";

let engine: Engine;
beforeAll(() => {
  engine = new Engine(shippedModel());
});
const build = (spec: FigureSpec): Shape => atOnce(engine.build(spec));
const axis = (shape: Shape, side: 1 | -1) => {
  const [x, y] = side === 1 ? shape.nippleLeft : shape.nippleRight;
  return anchorOnSurface(engine.model, shape.skin, x, y, 0.08, shape.traits).N;
};

function hipContour(shape: Shape) {
  const T = engine.model.template;
  let cleftZ = -Infinity;
  let cheekZ = Infinity;
  let upperSum = 0;
  let upperN = 0;
  let lowerMaxX = 0;
  for (let v = 0; v < engine.model.skinCount; v++) {
    const tx = T[3 * v]!;
    const ty = T[3 * v + 1]!;
    const tz = T[3 * v + 2]!;
    if (tz > -0.02) continue;
    const x = shape.skin[4 * v]!;
    const z = shape.skin[4 * v + 2]!;
    if (Math.abs(ty - 0.83) < 0.015) {
      if (Math.abs(tx) < 0.012 && z > cleftZ) cleftZ = z;
      if (tx > 0.05 && tx < 0.11 && z < cheekZ) cheekZ = z;
    }
    if (tx > 0.05 && tx < 0.11 && ty > 0.865 && ty < 0.92) {
      upperSum += -z;
      upperN++;
    }
    if (tx > 0.11 && ty > 0.77 && ty < 0.83 && x > lowerMaxX) lowerMaxX = x;
  }
  const cleftDepth = cleftZ - cheekZ;
  return {
    cleftDepth,
    upperProj: upperSum / Math.max(1, upperN),
    lowerWidth: lowerMaxX,
  };
}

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

  it("sculpts all 14 distinct breast shapes with sternal separation, converged gravity settle and exact bilateral apex tracking", () => {
    const shapes: readonly (readonly [string, string])[] = [
      ["round", "round breasts"],
      ["perky", "perky breasts"],
      ["augmented", "silicone augmented breasts"],
      ["full", "full breasts"],
      ["teardrop", "teardrop breasts"],
      ["bell", "bell-shaped breasts"],
      ["athletic", "athletic breasts"],
      ["eastWest", "east-west breasts"],
      ["sideSet", "side-set breasts"],
      ["closeSet", "close-set breasts"],
      ["slender", "slender breasts"],
      ["conical", "conical breasts"],
      ["relaxed", "relaxed pendulous breasts"],
      ["asymmetric", "asymmetric breasts, left larger"],
    ];
    const built = new Map<string, Shape>();
    const resolvedShapes = new Set<string>();
    const T = engine.model.template;
    for (const [expectedShape, desc] of shapes) {
      const spec = specOf({
        age: "28",
        height: "168cm",
        weight: "60kg",
        breasts: `EU 75D, ${desc}`,
      });
      expect(spec.intimate.breasts.shape).toBe(expectedShape);
      resolvedShapes.add(spec.intimate.breasts.shape);
      const shape = build(spec);
      expect(shape.skin.every(Number.isFinite)).toBe(true);
      expect(shape.residual).toBeLessThan(3e-3);
      expect(Math.abs(litres(shape) / 60 - 1)).toBeLessThan(0.1);
      expect(shape.nippleLeft[0]).toBeGreaterThan(0.05);
      expect(shape.nippleRight[0]).toBeLessThan(-0.05);
      // Verify strict sternal separation: midline chest tissue stays anchored (zero uniboob bridge).
      let maxMidMound = 0;
      for (let v = 0; v < engine.model.skinCount; v++) {
        if (
          Math.abs(T[3 * v]!) < 0.007 &&
          T[3 * v + 1]! > 1.15 &&
          T[3 * v + 1]! < 1.32 &&
          T[3 * v + 2]! > 0.05
        ) {
          maxMidMound = Math.max(maxMidMound, shape.traits[4 * v + 2]!);
        }
      }
      expect(maxMidMound).toBeLessThan(0.001);
      // Volume alone can pass with a narrow, overprojected cone. Measure
      // the settled span of the material above half relief on each side.
      for (const side of [-1, 1]) {
        let peak = 0;
        for (let v = 0; v < engine.model.skinCount; v++) {
          if (side * T[3 * v]! > 0) peak = Math.max(peak, shape.traits[4 * v + 2]!);
        }
        let inner = Infinity;
        let outer = -Infinity;
        for (let v = 0; v < engine.model.skinCount; v++) {
          if (side * T[3 * v]! <= 0 || shape.traits[4 * v + 2]! < 0.5 * peak) continue;
          const x = side * shape.skin[4 * v]!;
          inner = Math.min(inner, x);
          outer = Math.max(outer, x);
        }
        expect(outer - inner, expectedShape).toBeGreaterThan(1.25 * peak);
        if (expectedShape === "teardrop") {
          expect(outer - inner).toBeGreaterThan(0.085);
          expect(peak).toBeLessThan(0.056);
        }
      }
      built.set(expectedShape, shape);
    }
    expect(resolvedShapes.size).toBe(14);

    const round = built.get("round")!;
    const perky = built.get("perky")!;
    const augmented = built.get("augmented")!;
    const full = built.get("full")!;
    const athletic = built.get("athletic")!;
    const conical = built.get("conical")!;
    const closeSet = built.get("closeSet")!;
    const sideSet = built.get("sideSet")!;
    const eastWest = built.get("eastWest")!;
    const relaxed = built.get("relaxed")!;
    const asym = built.get("asymmetric")!;

    // A wide footprint and a divergent axis are distinct reference features.
    // Check both sides on the actual refined, gravity-loaded skin.
    for (const side of [1, -1] as const) {
      expect(axis(eastWest, side)[0] * side).toBeGreaterThan(axis(sideSet, side)[0] * side + 0.07);
      expect(axis(perky, side)[1]).toBeGreaterThan(0.04);
      expect(axis(relaxed, side)[1]).toBeLessThan(-0.12);
    }

    // Close-set breasts place apexes closer to midline than side-set and east-west.
    expect(closeSet.nipple[0]).toBeLessThan(sideSet.nipple[0] - 0.008);
    expect(closeSet.nipple[0]).toBeLessThan(eastWest.nipple[0] - 0.008);

    // Relaxed pendulous breasts settle lower under soft-tissue gravity than firm augmented/perky/round/athletic ones.
    const maxZPointY = (shape: Shape, side: 1 | -1) => {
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
    expect(maxZPointY(relaxed, 1).bestY).toBeLessThan(maxZPointY(perky, 1).bestY - 0.015);
    expect(maxZPointY(relaxed, 1).bestY).toBeLessThan(maxZPointY(augmented, 1).bestY - 0.02);
    expect(maxZPointY(relaxed, 1).bestY).toBeLessThan(maxZPointY(athletic, 1).bestY - 0.01);
    // Silicone augmented sits noticeably higher with fuller upper pole than soft full/teardrop shapes.
    expect(augmented.nippleLeft[1]).toBeGreaterThan(full.nippleLeft[1] + 0.012);

    // Conical breasts project further forward for the same volume than broad athletic breasts.
    const maxMoundH = (shape: Shape, side: 1 | -1) => {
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
  }, 45_000);

  it.each([
    [18, 165, 44, 80],
    [90, 155, 95, 1600],
  ] as const)(
    "preserves spacing, projection and fold identity at age %i, %i cm, %i kg, %i ml",
    (age, height, weight, breast) => {
      const pair = (breasts: string, ass: string) =>
        build({
          ...specOf({ breasts, ass }),
          age,
          height,
          weight,
          breast,
        });
      const lifted = pair("perky breasts", "high bubble butt");
      const low = pair("relaxed pendulous breasts", "saggy drooping butt");
      const wide = pair("side-set breasts", "pear-shaped butt");
      const narrow = pair("close-set breasts", "V-shaped butt");
      const outward = pair("east-west breasts", "flat pancake butt");
      expect(lifted.nipple[1]).toBeGreaterThan(low.nipple[1] + 0.015);
      expect(wide.nipple[0]).toBeGreaterThan(narrow.nipple[0] + 0.008);
      for (const side of [1, -1] as const) {
        expect(side * axis(outward, side)[0]).toBeGreaterThan(side * axis(wide, side)[0] + 0.07);
      }
      const top = hipContour(lifted).upperProj;
      expect(top).toBeGreaterThan(hipContour(low).upperProj + 0.008);
      expect(top).toBeGreaterThan(hipContour(outward).upperProj + 0.01);
      expect(hipContour(wide).lowerWidth).toBeGreaterThan(hipContour(narrow).lowerWidth + 0.004);
    },
    30_000,
  );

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

  it("sculpts all 9 distinct butt shapes with genuine bilateral cheek separation and distinct silhouettes", () => {
    const T = engine.model.template;
    const buttDescs = [
      ["round", "round butt"],
      ["bubble", "high bubble butt"],
      ["heart", "heart-shaped butt"],
      ["pear", "pear-shaped butt"],
      ["square", "square butt"],
      ["vShape", "V-shaped butt"],
      ["athletic", "athletic muscular glutes"],
      ["saggy", "saggy drooping butt"],
      ["flat", "flat pancake butt"],
    ] as const;

    const metrics = new Map<
      string,
      { cleftDepth: number; upperProj: number; lowerWidth: number }
    >();
    const resolvedButts = new Set<string>();
    for (const [key, ass] of buttDescs) {
      const spec = specOf({ age: "28", height: "168cm", weight: "60kg", ass });
      expect(spec.intimate.butt.shape).toBe(key);
      resolvedButts.add(spec.intimate.butt.shape);
      const shape = build(spec);
      expect(shape.skin.every(Number.isFinite)).toBe(true);
      expect(shape.residual).toBeLessThan(3e-3);
      const contour = hipContour(shape);
      const { cleftDepth } = contour;
      // Every shape separates left & right butt cheeks cleanly across the midline (no unibutt fusion).
      expect(cleftDepth).toBeGreaterThan(key === "flat" ? 0.01 : 0.022);
      metrics.set(key, contour);
    }

    expect(resolvedButts.size).toBe(9);
    const bubble = metrics.get("bubble")!;
    const flat = metrics.get("flat")!;
    const saggy = metrics.get("saggy")!;
    const pear = metrics.get("pear")!;
    const vShape = metrics.get("vShape")!;
    expect(bubble.cleftDepth).toBeGreaterThan(flat.cleftDepth + 0.015);
    expect(bubble.upperProj).toBeGreaterThan(saggy.upperProj + 0.008);
    expect(bubble.upperProj).toBeGreaterThan(flat.upperProj + 0.01);
    expect(pear.lowerWidth).toBeGreaterThan(vShape.lowerWidth + 0.004);

    // Explicit stated hip circumference stays within 1.5 cm tolerance even with pronounced butt sculpting.
    const explicitBubble = build(
      specOf({
        age: "28",
        height: "170cm",
        weight: "65kg",
        build: "athletic, 90-70-95",
        breasts: "EU 75D, round",
        ass: "bubble butt",
      }),
    );
    expect(Math.abs(explicitBubble.hips - 95)).toBeLessThan(1.5);

    // Extreme breast/gluteal sculpting preserves >= 4 mm actual final wall clearance (matching traits),
    // keeps EVERY pre-sculpt valid rest tissue cell strictly positive on the same build, and stays
    // continuously smooth on small breast-volume edits across the refined production mesh.
    const explicitBubblePreValid = engine.preSculptValid.slice();
    const leanV = build(
      specOf({ age: "28", height: "170cm", weight: "48kg", ass: "V-shaped butt" }),
    );
    const leanVPreValid = engine.preSculptValid.slice();
    const heavySpec = specOf({
      age: "28",
      height: "168cm",
      weight: "60kg",
      breasts: "EU 75K, relaxed",
      ass: "bubble butt",
    });
    const heavyRelaxed = build(heavySpec);
    const heavyPreValid = engine.preSculptValid.slice();
    expect(leanV.residual).toBeLessThan(3e-3);
    expect(heavyRelaxed.residual).toBeLessThan(3e-3);
    const cc = coloredCageOf(engine.model);
    const cageNodes = engine.model.cage.nodes;
    // Locate the original lower-fold cell by its skin vertices and layers.
    // Repacking can renumber both the columns and the tetrahedra.
    const foldColumns = [2663, 2766, 3107].map((v) => cageNodes.indexOf(v));
    expect(foldColumns).not.toContain(-1);
    const foldCell = cc.tetOrder.findIndex((_, t) => {
      const corners = cc.tetNodes.subarray(4 * t, 4 * t + 4);
      return (
        corners.includes(foldColumns[0]!) &&
        foldColumns.every((i) => corners.includes(cc.baseNodes + i))
      );
    });
    expect(foldCell).toBeGreaterThanOrEqual(0);
    // Every single cell that was valid before sculpting in the exact same build stays strictly positive.
    for (const [sh, preValid] of [
      [explicitBubble, explicitBubblePreValid],
      [leanV, leanVPreValid],
      [heavyRelaxed, heavyPreValid],
    ] as const) {
      expect(sh.rig.tetMat[4 * foldCell]).toBeGreaterThan(0);
      for (let t = 0; t < cc.tetCount; t++) {
        const orig = cc.tetOrder[t]!;
        if (preValid[orig] === 1) {
          expect(sh.rig.tetMat[4 * t]).toBeGreaterThan(0);
        }
      }
    }

    // Adjacent breast-volume edits stay strictly continuous on the refined production L5 surface.
    const topo = atOnce(
      buildMeshTopology(engine.model.skinQuads, engine.model.skinCount, engine.model.template),
    );
    const refineSkin = (skin4: Float32Array) => {
      const p0 = new Float32Array(3 * engine.model.skinCount);
      for (let v = 0; v < engine.model.skinCount; v++) {
        p0[3 * v] = skin4[4 * v]!;
        p0[3 * v + 1] = skin4[4 * v + 1]!;
        p0[3 * v + 2] = skin4[4 * v + 2]!;
      }
      let p = applyLevel3(topo.one, p0);
      for (const lvl of topo.extra) p = applyLevel3(lvl, p);
      return p;
    };
    const maxRefinedMm = (a: Float32Array, b: Float32Array) => {
      let best = 0;
      for (let v = 0; v < topo.finalCount; v++) {
        const d =
          1000 *
          Math.hypot(
            a[3 * v]! - b[3 * v]!,
            a[3 * v + 1]! - b[3 * v + 1]!,
            a[3 * v + 2]! - b[3 * v + 2]!,
          );
        if (!Number.isFinite(d)) throw new Error(`Non-finite refined displacement at vertex ${v}`);
        if (d > best) best = d;
      }
      return best;
    };
    const r1281 = refineSkin(build({ ...heavySpec, breast: 1281 }).skin);
    const r1282 = refineSkin(build({ ...heavySpec, breast: 1282 }).skin);
    const r1275 = refineSkin(build({ ...heavySpec, breast: 1275 }).skin);
    const r1300 = refineSkin(build({ ...heavySpec, breast: 1300 }).skin);
    expect(maxRefinedMm(r1281, r1282)).toBeLessThan(1.0);
    expect(maxRefinedMm(r1275, r1300)).toBeLessThan(5.0);

    // Smooth participation blend across the breast rim keeps heavy short builds continuous too.
    const heavyShortSpec = specOf({
      height: "155cm",
      weight: "95kg",
      breasts: "EU 75K, relaxed",
      ass: "bubble butt",
    });
    const s1371 = build({ ...heavyShortSpec, breast: 1371 });
    const preValid1371 = engine.preSculptValid.slice();
    const s1372 = build({ ...heavyShortSpec, breast: 1372 });
    const preValid1372 = engine.preSculptValid.slice();
    for (const [sh, pv] of [
      [s1371, preValid1371],
      [s1372, preValid1372],
    ] as const) {
      for (let t = 0; t < cc.tetCount; t++) {
        if (pv[cc.tetOrder[t]!] === 1) expect(sh.rig.tetMat[4 * t]).toBeGreaterThan(0);
      }
    }
    expect(maxRefinedMm(refineSkin(s1371.skin), refineSkin(s1372.skin))).toBeLessThan(1.0);

    // Final wall-to-skin clearance measured directly from rest/wall cage coordinates matches traits[4 * v].
    for (const sh of [explicitBubble, leanV, heavyRelaxed]) {
      let minPostCoordDepth = Infinity;
      let maxDepthMismatch = 0;
      for (let cn = 0; cn < cageNodes.length; cn++) {
        const v = cageNodes[cn]!;
        if (sh.traits[4 * v + 2]! > 0) continue;
        const coordMm =
          1000 *
          Math.hypot(
            sh.rig.unposedRestSkin[3 * v]! - sh.rig.unposedWallCage[3 * cn]!,
            sh.rig.unposedRestSkin[3 * v + 1]! - sh.rig.unposedWallCage[3 * cn + 1]!,
            sh.rig.unposedRestSkin[3 * v + 2]! - sh.rig.unposedWallCage[3 * cn + 2]!,
          );
        maxDepthMismatch = Math.max(maxDepthMismatch, Math.abs(coordMm - sh.traits[4 * v]!));
        if (T[3 * v + 1]! > 0.72 && T[3 * v + 1]! < 0.94 && T[3 * v + 2]! < -0.02) {
          if (coordMm < minPostCoordDepth) minPostCoordDepth = coordMm;
        }
      }
      expect(minPostCoordDepth).toBeGreaterThanOrEqual(4.0);
      expect(maxDepthMismatch).toBeLessThan(0.05);
    }

    // Rim vertices with small positive mound height (< 4 mm) must exclude breast projection from fat depth and fascial slip.
    const rimBase = specOf({ height: "168cm", weight: "48kg", breasts: "EU 75D, round" });
    const rim400 = build({ ...rimBase, breast: 400 });
    const rim460 = build({ ...rimBase, breast: 460 });
    const rim550 = build({ ...rimBase, breast: 550 });
    const rimVertex = 3081;
    const rimNode = cageNodes.indexOf(rimVertex);
    expect(rimNode).toBeGreaterThanOrEqual(0);
    expect(rim460.traits[4 * rimVertex + 2]).toBeGreaterThan(0);
    expect(rim460.traits[4 * rimVertex + 2]).toBeLessThan(0.004);
    for (const rim of [rim460, rim550]) {
      expect(Math.abs(rim.traits[4 * rimVertex]! - rim400.traits[4 * rimVertex]!)).toBeLessThan(
        0.01,
      );
      expect(Math.abs(rim.rig.nodeSlip[rimNode]! - rim400.rig.nodeSlip[rimNode]!)).toBeLessThan(
        1e-3,
      );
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
