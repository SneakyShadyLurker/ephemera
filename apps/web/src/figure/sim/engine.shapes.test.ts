import type { FigureSpec } from "@ephemera/core";
import { beforeAll, describe, expect, it } from "vitest";
import { volume } from "../body/model.ts";
import { atOnce } from "../body/work.ts";
import { anchorOnSurface } from "../render/nipples.ts";
import { buildMeshTopology, refineTopology } from "../render/surface.ts";
import { shippedModel, specOf } from "../testing.ts";
import { coloredCageOf } from "./dynamic.ts";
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
      let sternum = -Infinity;
      for (let v = 0; v < engine.model.skinCount; v++) {
        if (
          Math.abs(T[3 * v]!) < 0.007 &&
          T[3 * v + 1]! > 1.15 &&
          T[3 * v + 1]! < 1.32 &&
          T[3 * v + 2]! > 0.05
        ) {
          maxMidMound = Math.max(maxMidMound, shape.traits[4 * v + 2]!);
          sternum = Math.max(sternum, shape.skin[4 * v + 2]!);
        }
      }
      expect(maxMidMound).toBeLessThan(0.001);
      // Volume alone can pass with a narrow, overprojected cone. Measure
      // the settled span of the material above half relief on each side.
      for (const side of [-1, 1]) {
        let peak = 0;
        let front = -Infinity;
        for (let v = 0; v < engine.model.skinCount; v++) {
          if (side * T[3 * v]! <= 0) continue;
          const height = shape.traits[4 * v + 2]!;
          peak = Math.max(peak, height);
          if (height > 0.005) front = Math.max(front, shape.skin[4 * v + 2]!);
        }
        if (expectedShape === "augmented") {
          // A stationary midline can still be a raised bridge left in
          // the scan. Measure both actual loaded poles against the wall.
          expect(front - sternum).toBeGreaterThan(0.024);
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

  it("keeps projection adjustable on a firm dome without turning its landmarks outward", () => {
    const base = specOf({
      height: "168cm",
      weight: "60kg",
      breasts: "EU 75D, silicone augmented breasts",
    });
    const fitted = (projection: number) =>
      build({
        ...base,
        breast: 590,
        intimate: {
          ...base.intimate,
          breasts: {
            ...base.intimate.breasts,
            upperFullness: 1.4,
            firmness: 1,
            splay: 0,
            projection,
          },
        },
      });
    const shallow = fitted(0.72);
    const deep = fitted(1.42);
    for (const side of [1, -1] as const) {
      // The forward shift at the same volume must survive gravity.
      // Compare the actual mounts, not the height of an unloaded column.
      const on = (shape: Shape) => {
        const [x, y] = side === 1 ? shape.nippleLeft : shape.nippleRight;
        return anchorOnSurface(engine.model, shape.skin, x, y, 0.08, shape.traits);
      };
      const a = on(shallow);
      const b = on(deep);
      expect(b.pos[2] - a.pos[2]).toBeGreaterThan(0.01);
      expect(side * b.N[0]).toBeGreaterThan(0);
      expect(side * b.N[0]).toBeLessThan(Math.sin(Math.PI / 9));
      expect(Math.abs(a.N[0] - b.N[0])).toBeLessThan(0.05);
    }
  });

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

    // Measure the refined surface. Pinning just the midline vertices
    // still permits a broad bridge between the two sides after smoothing.
    const topo = atOnce(
      buildMeshTopology(engine.model.skinQuads, engine.model.skinCount, engine.model.template),
    );
    const refineSkin = (skin4: Float32Array) => refineTopology(topo, positions(skin4), 3);
    const settled = refineSkin(
      build({
        ...specOf({
          height: "168cm",
          weight: "60kg",
          age: "28",
          breasts: "teardrop breasts",
          ass: "round butt",
        }),
        breast: 1200,
      }).skin,
    );
    // Cluster surface crossings through a 3 mm square, excluding the back.
    const depths = (x: number, y: number) => {
      const z: number[] = [];
      for (let i = 0; i < settled.length; i += 3) {
        if (
          Math.abs(settled[i]! - x) < 0.0015 &&
          Math.abs(settled[i + 1]! - y) < 0.0015 &&
          settled[i + 2]! > 0.065
        )
          z.push(settled[i + 2]!);
      }
      z.sort((a, b) => a - b);
      return z.filter((d, i) => !i || d - z[i - 1]! > 0.002);
    };
    const sternum = depths(0, 1.169)[0]!;
    for (const sign of [-1, 1]) {
      expect(depths(sign * 0.015, 1.169)[0]! - sternum).toBeGreaterThan(0.02);
      // 10 mm below the fold the ray must pass through the torso,
      // underside and front, with only a narrow space below the overhang.
      const crossings = depths(sign * 0.073, 1.114);
      expect(crossings).toHaveLength(3);
      expect(crossings[1]! - crossings[0]!).toBeLessThan(0.012);
    }

    // Adjacent breast-volume edits stay continuous on that same surface.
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
});
