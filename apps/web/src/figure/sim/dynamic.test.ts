import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import { Anatomy } from "../body/anatomy.ts";
import { smooth, volume } from "../body/model.ts";
import { sampleMotion } from "../body/motion.ts";
import { correctiveOffset, type PoseFrame, Poser } from "../body/pose.ts";
import { atOnce } from "../body/work.ts";
import { bareFootMesh } from "../render/feet.ts";
import { createSpring, stepSpring3 } from "../render/figure.ts";
import { Studio } from "../render/studio.ts";
import { retractBareFeet } from "../render/surface.ts";
import { shippedModel, specOf } from "../testing.ts";
import {
  coloredCageOf,
  DynamicTissueCpu,
  invertRigidMat4,
  unskinStandingPoints,
} from "./dynamic.ts";
import { Engine, type Shape } from "./engine.ts";
import { PelvicTissue, pelvicAnchors } from "./pelvic.ts";
import { LAYERS } from "./tissue.ts";

let engine: Engine;
let sharedCurvyShape: Shape;
let sharedMaleShape: Shape;
beforeAll(() => {
  engine = new Engine(shippedModel());
  sharedCurvyShape = atOnce(
    engine.build(
      specOf({
        age: "30",
        height: "168cm",
        weight: "74kg",
        build: "curvy",
        breasts: "EU 75E, relaxed",
      }),
    ),
  );
  sharedMaleShape = atOnce(
    engine.build(specOf({ gender: "male", age: "30", height: "176cm", weight: "76kg" })),
  );
}, 30_000);

describe("dynamic volumetric soft tissue and volume-preserving articulation", () => {
  it("colors all 31,200 cage tetrahedra and skin fibres as complete conflict-free permutations", () => {
    const colored = coloredCageOf(engine.model);
    expect(colored.tetBatches.length).toBeGreaterThan(4);
    expect(colored.tetBatches.length).toBeLessThanOrEqual(64);
    expect(colored.fibreBatches.length).toBeGreaterThan(2);
    expect(colored.fibreBatches.length).toBeLessThanOrEqual(64);

    // Verify complete permutation + zero duplicates + zero shared vertices inside every tet batch.
    const seenNode = new Int32Array(colored.nodeCount).fill(-1);
    const seenTet = new Uint8Array(colored.tetCount);
    let tetSum = 0;
    colored.tetBatches.forEach((batch, bIdx) => {
      expect(batch.offset).toBe(tetSum);
      tetSum += batch.count;
      for (let e = batch.offset; e < batch.offset + batch.count; e++) {
        const orig = colored.tetOrder[e]!;
        expect(orig).toBeGreaterThanOrEqual(0);
        expect(orig).toBeLessThan(colored.tetCount);
        expect(seenTet[orig]).toBe(0);
        seenTet[orig] = 1;
        for (let k = 0; k < 4; k++) {
          const v = colored.tetNodes[4 * e + k]!;
          expect(seenNode[v]).not.toBe(bIdx);
          seenNode[v] = bIdx;
        }
      }
    });
    expect(tetSum).toBe(colored.tetCount);
    expect(tetSum).toBe(31_200);

    // Verify complete permutation + zero duplicates + zero shared vertices inside every fibre batch.
    seenNode.fill(-1);
    const seenFibre = new Uint8Array(colored.fibreCount);
    let fibreSum = 0;
    colored.fibreBatches.forEach((batch, bIdx) => {
      expect(batch.offset).toBe(fibreSum);
      fibreSum += batch.count;
      for (let f = batch.offset; f < batch.offset + batch.count; f++) {
        const orig = colored.fibreOrder[f]!;
        expect(orig).toBeGreaterThanOrEqual(0);
        expect(orig).toBeLessThan(colored.fibreCount);
        expect(seenFibre[orig]).toBe(0);
        seenFibre[orig] = 1;
        for (let k = 0; k < 2; k++) {
          const v = colored.fibreNodes[2 * f + k]!;
          expect(seenNode[v]).not.toBe(bIdx);
          seenNode[v] = bIdx;
        }
      }
    });
    expect(fibreSum).toBe(colored.fibreCount);

    // Verify conflict-free vertex coloring (complete permutation; no shared tet AND no shared cage column per color)
    // and exact per-node incident-tet CSR coverage.
    expect(colored.nodeColorBatches.length).toBeGreaterThan(2);
    expect(colored.nodeColorBatches.length).toBeLessThanOrEqual(64);
    const nodeColorOf = new Int32Array(colored.nodeCount).fill(-1);
    let nodeSum = 0;
    colored.nodeColorBatches.forEach((batch, bIdx) => {
      expect(batch.offset).toBe(nodeSum);
      nodeSum += batch.count;
      const seenCol = new Uint8Array(colored.baseNodes);
      for (let i = batch.offset; i < batch.offset + batch.count; i++) {
        const v = colored.nodeColorOrder[i]!;
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(colored.nodeCount);
        expect(nodeColorOf[v]).toBe(-1);
        nodeColorOf[v] = bIdx;
        const col = v % colored.baseNodes;
        expect(seenCol[col]).toBe(0);
        seenCol[col] = 1;
      }
    });
    expect(nodeSum).toBe(colored.nodeCount);
    for (let e = 0; e < colored.tetCount; e++) {
      const o4 = 4 * e;
      const c0 = nodeColorOf[colored.tetNodes[o4]!]!;
      const c1 = nodeColorOf[colored.tetNodes[o4 + 1]!]!;
      const c2 = nodeColorOf[colored.tetNodes[o4 + 2]!]!;
      const c3 = nodeColorOf[colored.tetNodes[o4 + 3]!]!;
      expect(c0).not.toBe(c1);
      expect(c0).not.toBe(c2);
      expect(c0).not.toBe(c3);
      expect(c1).not.toBe(c2);
      expect(c1).not.toBe(c3);
      expect(c2).not.toBe(c3);
    }
    expect(colored.vTetOffset[colored.nodeCount]).toBe(4 * colored.tetCount);

    // Midline lock check: posterior spine midline has lower mobility than lateral glutes.
    const { cage, template: T } = engine.model;
    let spineSum = 0;
    let spineN = 0;
    let gluteSum = 0;
    let gluteN = 0;
    for (let i = 0; i < colored.baseNodes; i++) {
      if (cage.border[i]) continue;
      const v3 = 3 * cage.nodes[i]!;
      const ax = Math.abs(T[v3]!);
      const ty = T[v3 + 1]!;
      const tz = T[v3 + 2]!;
      if (tz < -0.07 && ty >= 0.8 && ty <= 0.93) {
        if (ax < 0.015) {
          spineSum += colored.fascialSlip[i]!;
          spineN++;
        } else if (ax >= 0.06 && ax <= 0.14) {
          gluteSum += colored.fascialSlip[i]!;
          gluteN++;
        }
      }
    }
    expect(spineN).toBeGreaterThan(0);
    expect(gluteN).toBeGreaterThan(0);
    expect(spineSum / spineN).toBeLessThan(gluteSum / gluteN);
  });

  it("binds the cleft to the standing hip without moving its rest shape", () => {
    const { rig, skin } = sharedCurvyShape;
    const { model } = engine;
    const pose = new Poser(model).evaluate(
      rig.joints,
      rig.standingQuats,
      null,
      rig.floorY,
      undefined,
      rig.soleLandmarks,
    );
    const hip = model.jointNames.indexOf("hips");
    const matrix = new THREE.Matrix4().fromArray(pose.boneMatrices, 16 * hip);
    const bind = new THREE.Matrix4().fromArray(invertRigidMat4(pose.boneMatrices, hip));
    const anchors = pelvicAnchors(model.template, skin.subarray(0, 4 * model.skinCount), bind);
    let pinned = 0;
    let taper = 0;
    for (let i = 0; i < model.skinCount; i++) {
      const w = anchors[4 * i + 3]!;
      if (!w) continue;
      const p = new THREE.Vector3().fromArray(anchors, 4 * i).applyMatrix4(matrix);
      expect(p.distanceTo(new THREE.Vector3().fromArray(skin, 4 * i))).toBeLessThan(1e-6);
      const [x, y, z] = new THREE.Vector3().fromArray(model.template, 3 * i).toArray();
      expect(Math.abs(x)).toBeLessThan(0.036);
      expect(y).toBeGreaterThan(0.735);
      expect(y).toBeLessThan(0.798);
      expect(z).toBeGreaterThan(0.012);
      expect(z).toBeLessThan(0.13);
      if (w === 1) pinned++;
      else if (w > 0 && w < 1) taper++;
    }
    expect(pinned).toBeGreaterThan(0);
    expect(taper).toBeGreaterThan(0);
  });

  it("filters grounded walk impulses while keeping pelvic motion inside the root depth", () => {
    const { rig } = sharedCurvyShape;
    const poser = new Poser(engine.model);
    const pose = (frame: PoseFrame | null) =>
      poser.evaluate(rig.joints, rig.standingQuats, frame, rig.floorY, undefined, rig.soleLandmarks)
        .boneMatrices;
    const standing = pose(null);
    const delta = (name: string) => {
      const index = engine.model.jointNames.indexOf(name);
      const inverse = new THREE.Matrix4().fromArray(invertRigidMat4(standing, index));
      return (bones: Float32Array) =>
        new THREE.Matrix4().fromArray(bones, 16 * index).multiply(inverse);
    };
    const hips = delta("hips");
    const left = delta("left_leg");
    const right = delta("right_leg");
    const origin = new THREE.Vector3(0, 0.78, 0.06);
    const tissue = new PelvicTissue(origin, [0.02, 0.02], 1, 1, 1);
    for (const fps of [30, 60, 120]) {
      let peak = 0;
      let speed = 0;
      let previous = 0;
      for (let f = 0; f < fps * 3; f++) {
        const bones = pose(sampleMotion("walk", f / fps, 0, rig.legLength));
        tissue.step(hips(bones), left(bones), right(bones), 1 / fps, f === 0, 0);
        const y = origin.clone().applyMatrix4(tissue.local).y - origin.y;
        peak = Math.max(peak, Math.abs(y));
        speed = Math.max(speed, Math.abs(y - previous) * fps);
        previous = y;
      }
      expect(peak).toBeGreaterThan(0.0005);
      expect(peak).toBeLessThanOrEqual(0.002000001);
      expect(speed).toBeLessThan(0.1);
    }
  });

  it("preserves pelvic tissue volume under gravity and thigh pressure and clears inertia on seeks", () => {
    const origin = new THREE.Vector3(0, 0.78, 0.06);
    const tissue = new PelvicTissue(origin, [0.02, 0.02], 1, 1, 1);
    const rest = new THREE.Matrix4();
    const bent = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(Math.PI / 2, 0, 0));
    const settle = (pose: THREE.Matrix4, tone: number, fps: number) => {
      for (let f = 0; f < fps; f++) {
        tissue.step(pose, pose, pose, 1 / fps, f === 0, tone);
        expect(tissue.local.determinant()).toBeCloseTo(1, 10);
      }
      const local = origin.clone().applyMatrix4(tissue.local).applyMatrix4(pose);
      const world = origin.clone().applyMatrix4(pose).applyMatrix4(tissue.world);
      expect(world.distanceTo(local)).toBeLessThan(1e-10);
      return origin.clone().applyMatrix4(tissue.local).z - origin.z;
    };
    expect(settle(rest, 0, 60)).toBe(0);
    const soft = settle(bent, 0, 30);
    expect(soft).toBeGreaterThan(0.001);
    expect(settle(bent, 0, 120)).toBeCloseTo(soft, 6);
    expect(settle(bent, 1, 60)).toBeLessThan(soft);
    const press = new THREE.Matrix4().makeTranslation(-0.004, 0, 0);
    for (let i = 0; i < 30; i++) tissue.step(rest, press, rest, 1 / 60, i === 0, 0);
    expect(origin.clone().applyMatrix4(tissue.local).x).toBeLessThan(-0.0005);
    expect(tissue.local.elements[0]).toBeLessThan(0.99);
    expect(tissue.local.elements[5]).toBeGreaterThan(1);
    expect(tissue.local.elements[10]).toBeCloseTo(tissue.local.elements[5], 8);
    expect(tissue.local.determinant()).toBeCloseTo(1, 10);
    // Maximal bilateral compression must not lever the exposed surface
    // through the 3 mm attachment depth. Also check the combined load limit.
    const left = new THREE.Matrix4().makeTranslation(-0.012, 0, 0);
    const right = new THREE.Matrix4().makeTranslation(0.012, 0, 0);
    for (let i = 0; i < 30; i++) tissue.step(rest, left, right, 1 / 60, i === 0, 0);
    expect(tissue.local.elements[0]).toBeCloseTo(0.86, 6);
    expect(origin.y - origin.clone().applyMatrix4(tissue.local).y).toBeLessThan(0.002);
    for (let i = 0; i < 60; i++) {
      const accelerating = new THREE.Matrix4().makeTranslation(0, 12 * (i / 60) ** 2, 0);
      tissue.step(
        accelerating,
        accelerating.clone().multiply(left),
        accelerating.clone().multiply(right),
        1 / 60,
        i === 0,
        0,
      );
      expect(Math.abs(origin.clone().applyMatrix4(tissue.local).y - origin.y)).toBeLessThanOrEqual(
        0.002000001,
      );
      expect(tissue.local.determinant()).toBeCloseTo(1, 10);
    }
    for (let i = 0; i < 60; i++) tissue.step(rest, rest, rest, 1 / 60, false, 0);
    expect(origin.clone().applyMatrix4(tissue.local).distanceTo(origin)).toBeLessThan(1e-7);
    tissue.step(rest, press, rest, 1 / 60, false, 0);
    tissue.step(rest, rest, rest, 1 / 60, true, 0);
    expect(tissue.local.elements.every((v, i) => v === rest.elements[i])).toBe(true);
  });

  it("opposes forced medial penetration on both gluteal and breast surfaces", () => {
    const { rig } = sharedCurvyShape;
    const medial = rig.medial.slice();
    const dyn = new DynamicTissueCpu(engine.model, { ...rig, medial });
    const n = dyn.colored.baseNodes;
    const base = LAYERS * n;
    for (const breast of [false, true]) {
      for (const side of [-1, 1]) {
        let node = -1;
        let nearest = Infinity;
        for (let i = 0; i < n; i++) {
          if (
            engine.model.cage.border[i] ||
            !!rig.overhang[i] !== breast ||
            rig.medial[i]! * side <= 0
          )
            continue;
          const distance = rig.settledCage[3 * (base + i)]! * side;
          if (distance < nearest) {
            nearest = distance;
            node = i;
          }
        }
        expect(node).toBeGreaterThanOrEqual(0);
        const at = 3 * (base + node);
        // Move the obstacle 1 mm into a settled column. Teleporting a single
        // vertex through the midline instead inverts its incident cells and
        // tests the recovery solver before the contact pass can run.
        medial.set(rig.medial);
        medial[node] = side * (nearest + 0.001);
        const probe = (allowContact: boolean) => {
          dyn.reset();
          dyn.step(null, 1 / 240, { allowContact, substeps: 1, allowSlide: false });
          return side * dyn.x[at]!;
        };
        const free = probe(false);
        const pressed = probe(true);
        expect(pressed - free).toBeGreaterThan(0.0005);
        expect(pressed).toBeCloseTo(nearest + 0.001, 5);
      }
    }
  });

  it("settles the XPBD Stable Neo-Hookean solver to the exact Newton-FEM resting shape", () => {
    const spec = specOf({
      age: "28",
      height: "168cm",
      weight: "64kg",
      breasts: "EU 75E, teardrop",
    });
    const shape = atOnce(engine.build(spec));
    const dyn = new DynamicTissueCpu(engine.model, shape.rig);
    // Start from the unloaded weightless shape (before gravity sag) and let XPBD settle under gravity.
    dyn.x.set(shape.rig.standingCageX);
    dyn.xPrev.set(shape.rig.standingCageX);
    dyn.v.fill(0);

    // Settle for 1.5 s (90 frames at 60 fps) with fixed wall to cross-check against Newton-FEM.
    for (let f = 0; f < 90; f++) {
      dyn.step(null, 1 / 60, { substeps: 4, damping: 14, allowSlide: false, allowContact: true });
    }
    const skinStart = 3 * LAYERS * dyn.colored.baseNodes;
    let sumSq = 0;
    let count = 0;
    for (let i = skinStart; i < dyn.x.length; i += 3) {
      const dx = dyn.x[i]! - shape.rig.settledCage[i]!;
      const dy = dyn.x[i + 1]! - shape.rig.settledCage[i + 1]!;
      const dz = dyn.x[i + 2]! - shape.rig.settledCage[i + 2]!;
      sumSq += dx * dx + dy * dy + dz * dz;
      count++;
    }
    const rmsMm = Math.sqrt(sumSq / count) * 1000;
    expect(dyn.x.every(Number.isFinite)).toBe(true);
    // Matches the exact Newton-FEM reference solver within ~2 mm RMS across the entire body + E-cup breasts.
    expect(rmsMm).toBeLessThan(2.5);
  }, 30_000);

  it("preserves limb volume under deep 105° knee/hip/elbow bends across curvy, male, and lean builds and exhibits momentum + fascial sliding", () => {
    const shape = sharedCurvyShape;
    const poser = new Poser(engine.model);

    // 1. Verify DQS + anatomical correctives + incompressible tissue preserves body volume in a deep 105° squat
    // across curvy, ordinary male, and lean builds (strict < 3.5% AND strictly better than uncorrected hybrid skinning).
    const anat = new Anatomy(engine.model);
    const restN = anat.normals(engine.model.template);
    const maleSquatShape = sharedMaleShape;
    const leanSquatShape = atOnce(
      engine.build(specOf({ age: "28", height: "168cm", weight: "45kg", build: "slim" })),
    );
    const measureSquatVolume = (targetShape: typeof shape, steps: number) => {
      const standingEval = poser.evaluate(
        targetShape.rig.joints,
        targetShape.rig.standingQuats,
        null,
        targetShape.rig.floorY,
        undefined,
        targetShape.rig.soleLandmarks,
      );
      const standP = poser.skinPoints(targetShape.rig.unposedRestSkin, standingEval.dualQuats);
      const dynSquat = new DynamicTissueCpu(engine.model, targetShape.rig);
      dynSquat.rebase(sampleMotion("bend", 0, 0, targetShape.rig.legLength));
      let squatEval = standingEval;
      const dt = 2.4 / steps;
      for (let f = 1; f <= steps; f++) {
        const frame = sampleMotion("bend", f * dt, 0, targetShape.rig.legLength);
        squatEval = dynSquat.step(frame, dt, {
          substeps: 4,
          damping: 10,
          allowSlide: true,
          allowContact: true,
        });
      }
      const corrRest = targetShape.rig.unposedRestSkin.slice();
      const tmp = new Float32Array(3);
      for (let v = 0; v < engine.model.skinCount; v++) {
        const i = 3 * v;
        correctiveOffset(
          engine.model.template[i]!,
          engine.model.template[i + 1]!,
          engine.model.template[i + 2]!,
          restN[i]!,
          restN[i + 1]!,
          restN[i + 2]!,
          squatEval.drivers,
          tmp,
          0,
        );
        corrRest[i]! += tmp[0]!;
        corrRest[i + 1]! += tmp[1]!;
        corrRest[i + 2]! += tmp[2]!;
      }
      const squatKin = poser.skinPoints(corrRest, squatEval.dualQuats);
      const skinStart = 3 * LAYERS * dynSquat.colored.baseNodes;
      const disp = new Float64Array(3 * dynSquat.colored.baseNodes);
      for (let i = 0; i < dynSquat.colored.baseNodes; i++) {
        const v = engine.model.cage.nodes[i]!;
        disp[3 * i] = dynSquat.x[skinStart + 3 * i]! - squatKin[3 * v]!;
        disp[3 * i + 1] = dynSquat.x[skinStart + 3 * i + 1]! - squatKin[3 * v + 1]!;
        disp[3 * i + 2] = dynSquat.x[skinStart + 3 * i + 2]! - squatKin[3 * v + 2]!;
      }
      const spread = anat.spread(disp);
      const squatP = squatKin.slice();
      for (let i = 0; i < 3 * engine.model.skinCount; i++) squatP[i]! += spread[i]!;
      return {
        volStand: volume(standP, engine.model.skinQuads),
        volNoCorr: volume(
          poser.skinPoints(targetShape.rig.unposedRestSkin, squatEval.dualQuats),
          engine.model.skinQuads,
        ),
        volSquat: volume(squatP, engine.model.skinQuads),
        stats: dynSquat.volumeStats(),
      };
    };

    for (const [targetShape, steps] of [
      [shape, 36],
      [maleSquatShape, 36],
      [maleSquatShape, 144],
      [leanSquatShape, 144],
    ] as const) {
      const { volStand, volNoCorr, volSquat, stats } = measureSquatVolume(targetShape, steps);
      expect(Math.abs(volSquat - volStand) / volStand).toBeLessThan(0.035);
      expect(Math.abs(volSquat - volStand)).toBeLessThan(Math.abs(volNoCorr - volStand));
      expect(stats.meanJ).toBeGreaterThan(0.94);
      expect(stats.meanJ).toBeLessThan(1.06);
      expect(stats.invertedCount / stats.activeTets).toBeLessThan(0.004);
      expect(stats.minLayerGapMm).toBeGreaterThan(1.5);
      if (targetShape === shape) expect(stats.maxSlideMm).toBeGreaterThan(1.0);
    }

    // 2. Run live walk on DynamicTissueCpu (rebased onto frame 0 as in Figure.stepMotion) and check momentum, volume, low inversion, and fascial slide.
    const dyn = new DynamicTissueCpu(engine.model, shape.rig);
    dyn.rebase(sampleMotion("walk", 0, 0, shape.rig.legLength));
    let maxBreastSpeed = 0;
    let maxSlideMm = 0;
    let maxWalkInvRatio = 0;
    const skinOff = LAYERS * dyn.colored.baseNodes;
    for (let f = 0; f < 45; f++) {
      const t = f / 60;
      const frame = sampleMotion("walk", t, 0, shape.rig.legLength);
      dyn.step(frame, 1 / 60, {
        substeps: 4,
        damping: 9.5,
        allowSlide: true,
        allowContact: true,
      });
      for (let i = 0; i < dyn.colored.baseNodes; i++) {
        if (!shape.rig.overhang[i]) continue;
        const o = 3 * (skinOff + i);
        const spd = Math.hypot(dyn.v[o]!, dyn.v[o + 1]!, dyn.v[o + 2]!);
        if (spd > maxBreastSpeed) maxBreastSpeed = spd;
      }
      const stats = dyn.volumeStats();
      if (stats.maxSlideMm > maxSlideMm) maxSlideMm = stats.maxSlideMm;
      const invRatio = stats.invertedCount / stats.activeTets;
      if (invRatio > maxWalkInvRatio) maxWalkInvRatio = invRatio;
      expect(stats.meanJ).toBeGreaterThan(0.95);
      expect(stats.meanJ).toBeLessThan(1.05);
      expect(stats.minLayerGapMm).toBeGreaterThan(1.4);
    }
    expect(dyn.x.every(Number.isFinite)).toBe(true);
    expect(maxWalkInvRatio).toBeLessThan(0.002);
    // Real dynamic breast velocity during walking bounce + measurable tangential fascial slide over muscle.
    expect(maxBreastSpeed).toBeGreaterThan(0.08);
    expect(maxSlideMm).toBeGreaterThan(0.4);
  }, 60_000);

  it("keeps peak-Bend rebase and 60 Hz playback valid without locked-node drift, fascial limit violations, or newly flipped neighbors", () => {
    const curvyShape = sharedCurvyShape;
    const plumpShape = atOnce(
      engine.build(
        specOf({
          age: "30",
          height: "160cm",
          weight: "95kg",
          build: "plump",
          breasts: "EU 85F, relaxed",
        }),
      ),
    );

    const tetJOf = (d: DynamicTissueCpu, e: number): number => {
      const { tetNodes } = d.colored;
      const { tetInvRest } = d.rig;
      const o4 = 4 * e;
      const a = 3 * tetNodes[o4]!;
      const b = 3 * tetNodes[o4 + 1]!;
      const c = 3 * tetNodes[o4 + 2]!;
      const dd = 3 * tetNodes[o4 + 3]!;
      const o9 = 9 * e;
      const b0 = tetInvRest[o9]!;
      const b1 = tetInvRest[o9 + 1]!;
      const b2 = tetInvRest[o9 + 2]!;
      const b3m = tetInvRest[o9 + 3]!;
      const b4 = tetInvRest[o9 + 4]!;
      const b5 = tetInvRest[o9 + 5]!;
      const b6 = tetInvRest[o9 + 6]!;
      const b7 = tetInvRest[o9 + 7]!;
      const b8 = tetInvRest[o9 + 8]!;
      const ux = d.x[b]! - d.x[a]!;
      const uy = d.x[b + 1]! - d.x[a + 1]!;
      const uz = d.x[b + 2]! - d.x[a + 2]!;
      const vx = d.x[c]! - d.x[a]!;
      const vy = d.x[c + 1]! - d.x[a + 1]!;
      const vz = d.x[c + 2]! - d.x[a + 2]!;
      const wx = d.x[dd]! - d.x[a]!;
      const wy = d.x[dd + 1]! - d.x[a + 1]!;
      const wz = d.x[dd + 2]! - d.x[a + 2]!;
      const f0 = ux * b0 + vx * b3m + wx * b6;
      const f1 = ux * b1 + vx * b4 + wx * b7;
      const f2 = ux * b2 + vx * b5 + wx * b8;
      const f3 = uy * b0 + vy * b3m + wy * b6;
      const f4 = uy * b1 + vy * b4 + wy * b7;
      const f5 = uy * b2 + vy * b5 + wy * b8;
      const f6 = uz * b0 + vz * b3m + wz * b6;
      const f7 = uz * b1 + vz * b4 + wz * b7;
      const f8 = uz * b2 + vz * b5 + wz * b8;
      return f0 * (f4 * f8 - f5 * f7) + f1 * (f5 * f6 - f3 * f8) + f2 * (f3 * f7 - f4 * f6);
    };

    const countAllPinnedInv = (d: DynamicTissueCpu): number => {
      const { tetCount, tetNodes, baseNodes } = d.colored;
      const { tetMat, nodeInvMass } = d.rig;
      let inv = 0;
      for (let e = 0; e < tetCount; e++) {
        if (tetMat[4 * e]! <= 0) continue;
        const o4 = 4 * e;
        const na = tetNodes[o4]!;
        const nb = tetNodes[o4 + 1]!;
        const nc = tetNodes[o4 + 2]!;
        const nd = tetNodes[o4 + 3]!;
        const w =
          (na >= baseNodes ? nodeInvMass[na]! : 0) +
          (nb >= baseNodes ? nodeInvMass[nb]! : 0) +
          (nc >= baseNodes ? nodeInvMass[nc]! : 0) +
          (nd >= baseNodes ? nodeInvMass[nd]! : 0);
        if (w === 0 && tetJOf(d, e) <= 0) inv++;
      }
      return inv;
    };

    for (const targetShape of [curvyShape, plumpShape]) {
      const dynRebaseBend = new DynamicTissueCpu(engine.model, targetShape.rig);
      dynRebaseBend.rebase(sampleMotion("bend", 2.4, 0, targetShape.rig.legLength));
      const rebStats = dynRebaseBend.volumeStats();
      expect(rebStats.minLayerGapMm).toBeGreaterThan(1.5);
      expect(rebStats.invertedCount / rebStats.activeTets).toBeLessThan(0.002);
      if (targetShape === curvyShape)
        expect(countAllPinnedInv(dynRebaseBend)).toBeLessThanOrEqual(2);

      const dynBend60 = new DynamicTissueCpu(engine.model, targetShape.rig);
      dynBend60.rebase(sampleMotion("bend", 0, 0, targetShape.rig.legLength));
      const prevCorr = dynBend60.borderTarget.slice();
      const prevRaw = dynBend60.kinRaw.slice();
      let maxOffDeltaMm = 0;
      for (let f = 1; f <= 144; f++) {
        dynBend60.step(sampleMotion("bend", f / 60, 0, targetShape.rig.legLength), 1 / 60);
        const { nodeCount } = dynBend60.colored;
        for (let v = 0; v < nodeCount; v++) {
          const v3 = 3 * v;
          const dOff = Math.hypot(
            dynBend60.borderTarget[v3]! - dynBend60.kinRaw[v3]! - (prevCorr[v3]! - prevRaw[v3]!),
            dynBend60.borderTarget[v3 + 1]! -
              dynBend60.kinRaw[v3 + 1]! -
              (prevCorr[v3 + 1]! - prevRaw[v3 + 1]!),
            dynBend60.borderTarget[v3 + 2]! -
              dynBend60.kinRaw[v3 + 2]! -
              (prevCorr[v3 + 2]! - prevRaw[v3 + 2]!),
          );
          if (dOff * 1000 > maxOffDeltaMm) maxOffDeltaMm = dOff * 1000;
        }
        prevCorr.set(dynBend60.borderTarget);
        prevRaw.set(dynBend60.kinRaw);
      }
      const bend60Stats = dynBend60.volumeStats();
      expect(bend60Stats.minLayerGapMm).toBeGreaterThan(1.5);
      expect(bend60Stats.invertedCount / bend60Stats.activeTets).toBeLessThan(0.003);
      expect(bend60Stats.meanJ).toBeGreaterThan(0.94);
      expect(bend60Stats.meanJ).toBeLessThan(1.06);
      // Bounded per-frame unfolding offset delta prevents pinned-target popping during continuous playback.
      expect(maxOffDeltaMm).toBeLessThan(4.5);
      if (targetShape === curvyShape) expect(countAllPinnedInv(dynBend60)).toBeLessThanOrEqual(12);

      // Verify micro-step target continuity (no abrupt jump across sub-millisecond pose increments).
      const tMicro = 1.7613543192545573;
      dynBend60.step(sampleMotion("bend", tMicro, 0, targetShape.rig.legLength), 1 / 60);
      const beforeMicro = dynBend60.borderTarget.slice();
      dynBend60.step(sampleMotion("bend", 1.7613544464111328, 0, targetShape.rig.legLength), 1e-4);
      let maxMicroJumpMm = 0;
      for (let v = 0; v < dynBend60.colored.nodeCount; v++) {
        const v3 = 3 * v;
        const d = Math.hypot(
          dynBend60.borderTarget[v3]! - beforeMicro[v3]!,
          dynBend60.borderTarget[v3 + 1]! - beforeMicro[v3 + 1]!,
          dynBend60.borderTarget[v3 + 2]! - beforeMicro[v3 + 2]!,
        );
        if (d * 1000 > maxMicroJumpMm) maxMicroJumpMm = d * 1000;
      }
      expect(maxMicroJumpMm).toBeLessThan(0.5);

      // Verify ZERO locked-node drift, ZERO mobile Layer-0 wall penetration, and ZERO fascial glide overshoot.
      const { baseNodes, tetCount } = dynBend60.colored;
      const { border } = engine.model.cage;
      let maxLockedDrift = 0;
      let maxWallPen = 0;
      let maxGlideOver = 0;
      for (let i = 0; i < baseNodes; i++) {
        const i3 = 3 * i;
        const slip = targetShape.rig.nodeSlip[i]!;
        if (border[i] || slip <= 0.02) {
          const d0 = Math.hypot(
            dynBend60.x[i3]! - dynBend60.wallTarget[i3]!,
            dynBend60.x[i3 + 1]! - dynBend60.wallTarget[i3 + 1]!,
            dynBend60.x[i3 + 2]! - dynBend60.wallTarget[i3 + 2]!,
          );
          if (d0 > maxLockedDrift) maxLockedDrift = d0;
          if (border[i]) {
            for (let l = 1; l <= LAYERS; l++) {
              const n3 = 3 * (l * baseNodes + i);
              const db = Math.hypot(
                dynBend60.x[n3]! - dynBend60.borderTarget[n3]!,
                dynBend60.x[n3 + 1]! - dynBend60.borderTarget[n3 + 1]!,
                dynBend60.x[n3 + 2]! - dynBend60.borderTarget[n3 + 2]!,
              );
              if (db > maxLockedDrift) maxLockedDrift = db;
            }
          }
        } else {
          const rx = dynBend60.x[i3]! - dynBend60.wallTarget[i3]!;
          const ry = dynBend60.x[i3 + 1]! - dynBend60.wallTarget[i3 + 1]!;
          const rz = dynBend60.x[i3 + 2]! - dynBend60.wallTarget[i3 + 2]!;
          const dn = Math.abs(
            rx * dynBend60.wallNormal[i3]! +
              ry * dynBend60.wallNormal[i3 + 1]! +
              rz * dynBend60.wallNormal[i3 + 2]!,
          );
          if (dn > maxWallPen) maxWallPen = dn;
          const over = Math.hypot(rx, ry, rz) - 0.018 * slip;
          if (over > maxGlideOver) maxGlideOver = over;
        }
      }
      expect(maxLockedDrift).toBeLessThan(1e-6);
      expect(maxWallPen).toBeLessThan(1e-5);
      expect(maxGlideOver).toBeLessThan(1e-5);

      // Verify live star-guarded recovery sweep flips ZERO previously positive cells.
      const wasPositive = new Uint8Array(tetCount);
      for (let e = 0; e < tetCount; e++) {
        if (targetShape.rig.tetMat[4 * e]! > 0 && tetJOf(dynBend60, e) > 0) wasPositive[e] = 1;
      }
      dynBend60.solveStarRecovery(dynBend60.x, 1, true, true, 0.02);
      let newlyFlipped = 0;
      for (let e = 0; e < tetCount; e++) {
        if (wasPositive[e] && tetJOf(dynBend60, e) <= 0) newlyFlipped++;
      }
      expect(newlyFlipped).toBe(0);
    }
  }, 60_000);

  it("rebases cleanly across clip switches, keeps feet grounded, avoids rigid-motion slip, and keeps Turn/blink continuous", () => {
    const femaleShape = sharedCurvyShape;
    const maleShape = sharedMaleShape;
    const poser = new Poser(engine.model);

    // 1. Rebase across a sharp discontinuity (Turn at 2.0 s -> Idle at 0.0 s) matches fresh Idle.
    const dynTurn = new DynamicTissueCpu(engine.model, maleShape.rig);
    for (let f = 1; f <= 30; f++) {
      dynTurn.step(sampleMotion("turn", (f / 30) * 2.0, 0, maleShape.rig.legLength), 1 / 30);
    }
    const idleFrame0 = sampleMotion("idle", 0, 0, maleShape.rig.legLength);
    dynTurn.rebase(idleFrame0);
    dynTurn.step(idleFrame0, 1 / 60);
    const dynFresh = new DynamicTissueCpu(engine.model, maleShape.rig);
    dynFresh.rebase(idleFrame0);
    dynFresh.step(idleFrame0, 1 / 60);
    const skinStart = 3 * LAYERS * dynTurn.colored.baseNodes;
    let maxRebaseDiff = 0;
    for (let i = skinStart; i < dynTurn.x.length; i += 3) {
      const d = Math.hypot(
        dynTurn.x[i]! - dynFresh.x[i]!,
        dynTurn.x[i + 1]! - dynFresh.x[i + 1]!,
        dynTurn.x[i + 2]! - dynFresh.x[i + 2]!,
      );
      if (d > maxRebaseDiff) maxRebaseDiff = d;
    }
    expect(maxRebaseDiff).toBeLessThan(0.002);
    expect(dynTurn.volumeStats().meanJ).toBeGreaterThan(0.95);
    expect(dynTurn.volumeStats().meanJ).toBeLessThan(1.05);

    // 2. Independently transformed visible foot (bareFootMesh with toe blend + retracted foot skin)
    // stays flush on the floor (no subterranean sink AND no airborne hover) across Walk and Bend.
    const placeholderMat = new THREE.MeshBasicMaterial();
    const jLF = engine.model.jointNames.indexOf("left_foot");
    const jLT = engine.model.jointNames.indexOf("left_toe_base");
    const jRF = engine.model.jointNames.indexOf("right_foot");
    const jRT = engine.model.jointNames.indexOf("right_toe_base");
    const footSkinVerts: number[] = [];
    for (let v = 0; v < engine.model.skinCount; v++) {
      if (engine.model.template[3 * v + 1]! < 0.12) footSkinVerts.push(v);
    }
    const evalBareFootMinY = (
      geo: Float32Array,
      pose: ReturnType<Poser["evaluate"]>,
      jF: number,
      jT: number,
      invF: Float32Array,
      invT: Float32Array,
      pivotZ: number,
    ) => {
      const m = pose.boneMatrices;
      const mulY = (off: number, I: Float32Array, x: number, y: number, z: number) => {
        const rx = I[0]! * x + I[4]! * y + I[8]! * z + I[12]!;
        const ry = I[1]! * x + I[5]! * y + I[9]! * z + I[13]!;
        const rz = I[2]! * x + I[6]! * y + I[10]! * z + I[14]!;
        return m[off + 1]! * rx + m[off + 5]! * ry + m[off + 9]! * rz + m[off + 13]!;
      };
      let minY = Infinity;
      for (let i = 0; i < geo.length; i += 3) {
        const x = geo[i]!;
        const y = geo[i + 1]!;
        const z = geo[i + 2]!;
        const w = smooth(pivotZ - 0.012, pivotZ + 0.014, z);
        const py = mulY(16 * jF, invF, x, y, z) * (1 - w) + mulY(16 * jT, invT, x, y, z) * w;
        if (py < minY) minY = py;
      }
      return minY;
    };
    const tallFemaleShape = atOnce(
      engine.build(specOf({ gender: "female", age: "30", height: "190cm", weight: "72kg" })),
    );
    const tallMaleShape = atOnce(
      engine.build(specOf({ gender: "male", age: "30", height: "195cm", weight: "105kg" })),
    );
    for (const shape of [femaleShape, maleShape, tallFemaleShape, tallMaleShape]) {
      const stand = poser.evaluate(
        shape.rig.joints,
        shape.rig.standingQuats,
        null,
        shape.rig.floorY,
        undefined,
        shape.rig.soleLandmarks,
      );
      const standBare4 = shape.skin.slice(0, 4 * engine.model.skinCount);
      retractBareFeet(engine.model, standBare4);
      const standBare3 = new Float32Array(3 * engine.model.skinCount);
      for (let v = 0; v < engine.model.skinCount; v++) {
        standBare3[3 * v] = standBare4[4 * v]!;
        standBare3[3 * v + 1] = standBare4[4 * v + 1]!;
        standBare3[3 * v + 2] = standBare4[4 * v + 2]!;
      }
      const unposedBare3 = unskinStandingPoints(poser, standBare3, stand.dualQuats);
      // Verify neutral retracted feet register strictly zero strain when reskinned in standing pose.
      const reskinned = poser.skinPoints(unposedBare3, stand.dualQuats);
      const { adjOffset, adjIndex } = coloredCageOf(engine.model).softMap;
      let badNeutralFootVerts = 0;
      for (const v of footSkinVerts) {
        const s = adjOffset[v]!;
        const e = adjOffset[v + 1]!;
        for (let k = s; k < e; k++) {
          const nb = adjIndex[k]!;
          const restL = Math.hypot(
            standBare3[3 * nb]! - standBare3[3 * v]!,
            standBare3[3 * nb + 1]! - standBare3[3 * v + 1]!,
            standBare3[3 * nb + 2]! - standBare3[3 * v + 2]!,
          );
          const liveL = Math.hypot(
            reskinned[3 * nb]! - reskinned[3 * v]!,
            reskinned[3 * nb + 1]! - reskinned[3 * v + 1]!,
            reskinned[3 * nb + 2]! - reskinned[3 * v + 2]!,
          );
          if (restL > 1e-4 && Math.abs(liveL / restL - 1) > 0.001) {
            badNeutralFootVerts++;
            break;
          }
        }
      }
      expect(badNeutralFootVerts).toBe(0);

      const lFootGeo = bareFootMesh(
        engine.model,
        shape.skin,
        1,
        placeholderMat,
      ).shown.geometry.getAttribute("position").array as Float32Array;
      const rFootGeo = bareFootMesh(
        engine.model,
        shape.skin,
        -1,
        placeholderMat,
      ).shown.geometry.getAttribute("position").array as Float32Array;
      const lPivot = stand.worldJoints[3 * jLT + 2]!;
      const rPivot = stand.worldJoints[3 * jRT + 2]!;
      const invLF = invertRigidMat4(stand.boneMatrices, jLF);
      const invLT = invertRigidMat4(stand.boneMatrices, jLT);
      const invRF = invertRigidMat4(stand.boneMatrices, jRF);
      const invRT = invertRigidMat4(stand.boneMatrices, jRT);

      for (const motion of ["walk", "bend"] as const) {
        const dur = motion === "walk" ? 1.1 : 4.8;
        const times =
          motion === "walk"
            ? [...Array.from({ length: 41 }, (_, s) => (s / 40) * dur), 37 / 60]
            : Array.from({ length: 41 }, (_, s) => (s / 40) * dur);
        let worstSink = Infinity;
        let worstHover = -Infinity;
        for (const tSample of times) {
          const frame = sampleMotion(motion, tSample, 0, shape.rig.legLength);
          const pose = poser.evaluate(
            shape.rig.joints,
            shape.rig.standingQuats,
            frame,
            shape.rig.floorY,
            undefined,
            shape.rig.soleLandmarks,
          );
          const skinned = poser.skinPoints(unposedBare3, pose.dualQuats);
          let skinMinY = Infinity;
          for (const v of footSkinVerts) {
            const py = skinned[3 * v + 1]!;
            if (py < skinMinY) skinMinY = py;
          }
          const bareMinY = Math.min(
            evalBareFootMinY(lFootGeo, pose, jLF, jLT, invLF, invLT, lPivot),
            evalBareFootMinY(rFootGeo, pose, jRF, jRT, invRF, invRT, rPivot),
          );
          const minY = Math.min(skinMinY, bareMinY);
          if (minY < worstSink) worstSink = minY;
          if (minY > worstHover) worstHover = minY;
        }
        expect(worstSink).toBeGreaterThanOrEqual(-0.0045);
        expect(worstHover).toBeLessThanOrEqual(0.004);
      }
    }
    placeholderMat.dispose();

    // 2b. Secondary inertia spring remains finite and preserves exact anchor history across 300 Walk frames.
    const spring = createSpring();
    const headIdx = engine.model.jointNames.indexOf("head");
    const scratchAnchor = new THREE.Vector3();
    for (let f = 0; f < 300; f++) {
      const pose = poser.evaluate(
        femaleShape.rig.joints,
        femaleShape.rig.standingQuats,
        sampleMotion("walk", f / 60, 0, femaleShape.rig.legLength),
        femaleShape.rig.floorY,
        undefined,
        femaleShape.rig.soleLandmarks,
      );
      const hx = pose.worldJoints[3 * headIdx]!;
      const hy = pose.worldJoints[3 * headIdx + 1]!;
      const hz = pose.worldJoints[3 * headIdx + 2]!;
      scratchAnchor.set(hx, hy, hz);
      const disp = stepSpring3(spring, scratchAnchor, 1 / 60, 13.5, 0.38, 0.2, 0.05);
      expect(Number.isFinite(disp.x) && Number.isFinite(disp.y) && Number.isFinite(disp.z)).toBe(
        true,
      );
      expect(spring.prevAnchor.x).toBeCloseTo(hx, 6);
      expect(spring.prevAnchor.y).toBeCloseTo(hy, 6);
      expect(spring.prevAnchor.z).toBeCloseTo(hz, 6);
      expect(scratchAnchor.x).toBeCloseTo(hx, 6);
    }

    // 2c. 3D symmetric nematic tensor interpolation stays seamless across BOTH the 0/π wrap AND the
    // `|n.y| = 0.92` tangent reference switch (e.g., shoulder vertices straddling `n.y = 0.919` vs `0.921`).
    const basisOf = (n: readonly [number, number, number]) => {
      const ref: readonly [number, number, number] = Math.abs(n[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
      const ux = ref[1] * n[2] - ref[2] * n[1];
      const uy = ref[2] * n[0] - ref[0] * n[2];
      const uz = ref[0] * n[1] - ref[1] * n[0];
      const ul = Math.hypot(ux, uy, uz) || 1;
      const tU = [ux / ul, uy / ul, uz / ul] as const;
      const tV = [
        n[1] * tU[2] - n[2] * tU[1],
        n[2] * tU[0] - n[0] * tU[2],
        n[0] * tU[1] - n[1] * tU[0],
      ] as const;
      return { tU, tV };
    };
    const dot3 = (a: readonly [number, number, number], b: readonly [number, number, number]) =>
      a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const norm3 = (v: readonly [number, number, number]): readonly [number, number, number] => {
      const l = Math.hypot(v[0], v[1], v[2]) || 1;
      return [v[0] / l, v[1] / l, v[2] / l];
    };
    // Same physical 3D stretch direction across a triangle whose corners straddle `|n.y| = 0.92` with ~84° basis jump:
    const nA = norm3([0.04, 0.915, 0.401]);
    const nB = norm3([0.04, 0.925, 0.378]);
    const bA = basisOf(nA);
    const bB = basisOf(nB);
    // Confirm the two corners' raw reference bases ARE nearly orthogonal (~84°) before transport:
    expect(Math.abs(dot3(bA.tU, bB.tU))).toBeLessThan(0.2);
    // Project a shared physical direction `D` into each corner's basis, quantize into 16 bins, reconstruct 3D tensor:
    const rawD = norm3([0.2, 0.0, 0.98]);
    const encodeQuant = (n: readonly [number, number, number]) => {
      const b = basisOf(n);
      const dProj = norm3([
        rawD[0] - n[0] * dot3(rawD, n),
        rawD[1] - n[1] * dot3(rawD, n),
        rawD[2] - n[2] * dot3(rawD, n),
      ]);
      let ang = Math.atan2(dot3(dProj, b.tV), dot3(dProj, b.tU));
      if (ang < 0) ang += Math.PI;
      if (ang >= Math.PI) ang -= Math.PI;
      const q = Math.floor((ang / Math.PI) * 16 + 0.5) % 16;
      const dec = (q * Math.PI) / 16;
      const d = [
        b.tU[0] * Math.cos(dec) + b.tV[0] * Math.sin(dec),
        b.tU[1] * Math.cos(dec) + b.tV[1] * Math.sin(dec),
        b.tU[2] * Math.cos(dec) + b.tV[2] * Math.sin(dec),
      ] as const;
      return {
        diag: [d[0] * d[0], d[1] * d[1], d[2] * d[2]] as const,
        off: [d[0] * d[1], d[1] * d[2], d[2] * d[0]] as const,
      };
    };
    const tenA = encodeQuant(nA);
    const tenB = encodeQuant(nB);
    // Decode at midpoint on BOTH sides of the 0.92 cutoff and verify the fragment normals truly straddle 0.92:
    const fracs: readonly [number, boolean][] = [
      [0.47, false],
      [0.51, true],
    ];
    for (const [frac, expectAboveCutoff] of fracs) {
      const nFrag = norm3([
        nA[0] * (1 - frac) + nB[0] * frac,
        nA[1] * (1 - frac) + nB[1] * frac,
        nA[2] * (1 - frac) + nB[2] * frac,
      ]);
      if (expectAboveCutoff) expect(Math.abs(nFrag[1])).toBeGreaterThan(0.92);
      else expect(Math.abs(nFrag[1])).toBeLessThan(0.92);
      const diag = [
        tenA.diag[0] * (1 - frac) + tenB.diag[0] * frac,
        tenA.diag[1] * (1 - frac) + tenB.diag[1] * frac,
        tenA.diag[2] * (1 - frac) + tenB.diag[2] * frac,
      ] as const;
      const off = [
        tenA.off[0] * (1 - frac) + tenB.off[0] * frac,
        tenA.off[1] * (1 - frac) + tenB.off[1] * frac,
        tenA.off[2] * (1 - frac) + tenB.off[2] * frac,
      ] as const;
      const bF = basisOf(nFrag);
      const mulM = (v: readonly [number, number, number]): readonly [number, number, number] => [
        diag[0] * v[0] + off[0] * v[1] + off[2] * v[2],
        off[0] * v[0] + diag[1] * v[1] + off[1] * v[2],
        off[2] * v[0] + off[1] * v[1] + diag[2] * v[2],
      ];
      const a = dot3(bF.tU, mulM(bF.tU));
      const c = dot3(bF.tV, mulM(bF.tV));
      const b = dot3(bF.tU, mulM(bF.tV));
      let ang = 0.5 * Math.atan2(2 * b, a - c);
      if (ang < 0) ang += Math.PI;
      const rec = [
        bF.tU[0] * Math.cos(ang) + bF.tV[0] * Math.sin(ang),
        bF.tU[1] * Math.cos(ang) + bF.tV[1] * Math.sin(ang),
        bF.tU[2] * Math.cos(ang) + bF.tV[2] * Math.sin(ang),
      ] as const;
      const expected = norm3([
        rawD[0] - nFrag[0] * dot3(rawD, nFrag),
        rawD[1] - nFrag[1] * dot3(rawD, nFrag),
        rawD[2] - nFrag[2] * dot3(rawD, nFrag),
      ]);
      const angleDeg = (Math.acos(Math.min(1, Math.abs(dot3(rec, expected)))) * 180) / Math.PI;
      expect(angleDeg).toBeLessThan(8);
    }
    // Also verify seamless 0/π half-turn wrap within one tangent frame (0.05° vs 176.99° -> ~178.5°).
    const a1 = (0.05 * Math.PI) / 180;
    const a2 = (176.99 * Math.PI) / 180;
    const midCos2 = 0.5 * (Math.cos(2 * a1) + Math.cos(2 * a2));
    const midSin2 = 0.5 * (Math.sin(2 * a1) + Math.sin(2 * a2));
    let decodedWrap = 0.5 * Math.atan2(midSin2, midCos2);
    if (decodedWrap < 0) decodedWrap += Math.PI;
    const distFromHorizontal = Math.min(decodedWrap, Math.PI - decodedWrap) * (180 / Math.PI);
    expect(distFromHorizontal).toBeLessThan(2);

    // 3. Uniform horizontal translation produces no double-counted tangential slip on mobile fascia.
    const dynSlide = new DynamicTissueCpu(engine.model, maleShape.rig);
    const vx = 0.6;
    const dt = 1 / 60;
    for (let i = 0; i < dynSlide.colored.nodeCount; i++) {
      dynSlide.v[3 * i] = vx;
    }
    const zeroRot = new Map<string, readonly [number, number, number]>();
    for (let f = 1; f <= 8; f++) {
      const translateFrame: PoseFrame = {
        rotations: zeroRot,
        rootOffset: [vx * f * dt, 0, 0],
        blink: 0.13,
        breath: 0,
        gazeYaw: 0,
        gazePitch: 0,
      };
      dynSlide.step(translateFrame, dt, {
        substeps: 4,
        damping: 10,
        allowSlide: true,
        allowContact: false,
      });
    }
    let sumSlipX = 0;
    let mobileN = 0;
    for (let i = 0; i < dynSlide.colored.baseNodes; i++) {
      if (engine.model.cage.border[i] || maleShape.rig.nodeSlip[i]! < 0.2) continue;
      sumSlipX += dynSlide.x[3 * i]! - dynSlide.wallTarget[3 * i]!;
      mobileN++;
    }
    expect(mobileN).toBeGreaterThan(100);
    expect(Math.abs(sumSlipX / mobileN)).toBeLessThan(0.0005);

    // 4. Turn preserves identical hips tilt across successive 360° revolutions.
    const hipsIdx = engine.model.jointNames.indexOf("hips");
    const evalTurn = (t: number) =>
      poser.evaluate(
        maleShape.rig.joints,
        maleShape.rig.standingQuats,
        sampleMotion("turn", t, 0, maleShape.rig.legLength),
        maleShape.rig.floorY,
        undefined,
        maleShape.rig.soleLandmarks,
      );
    const pRev1 = evalTurn(0.4);
    const pRev4 = evalTurn(0.4 + 3 * 6.4);
    const upY1 = pRev1.boneMatrices[16 * hipsIdx + 5]!;
    const upY4 = pRev4.boneMatrices[16 * hipsIdx + 5]!;
    expect(Math.abs(upY1 - upY4)).toBeLessThan(1e-4);
    expect(upY1).toBeLessThan(0.9999);

    // 5. Rotated 180° chest contact stays physically bounded on breasted fixture.
    const dynRot = new DynamicTissueCpu(engine.model, femaleShape.rig);
    const halfTurn = sampleMotion("turn", 3.2, 0, femaleShape.rig.legLength);
    dynRot.rebase(halfTurn);
    for (let f = 0; f < 10; f++) {
      dynRot.step(sampleMotion("turn", 3.2 + f / 60, 0, femaleShape.rig.legLength), 1 / 60, {
        substeps: 4,
        damping: 10,
        allowSlide: true,
        allowContact: true,
      });
    }
    const rotStats = dynRot.volumeStats();
    expect(rotStats.meanJ).toBeGreaterThan(0.95);
    expect(rotStats.meanJ).toBeLessThan(1.05);

    // 6. Blink curve stays smooth across 0..20 s (including phase 6.229102889 around 12.9 s).
    let prevBlink = sampleMotion("idle", 0, 6.229102889).blink;
    for (let ms = 1; ms <= 20_000; ms += 2) {
      const b = sampleMotion("idle", ms / 1000, 6.229102889).blink;
      expect(Math.abs(b - prevBlink)).toBeLessThan(0.05);
      prevBlink = b;
    }

    // 7. Rejoining hidden figure triggers immediate motion sync before tracking/drawing on short (< 1/240 s) frames.
    const stepCalls: string[] = [];
    const readOrder: string[] = [];
    const makeMockFig = (id: string, needsSync: boolean) => ({
      needsMotionSync: () => needsSync,
      stepMotion: (_r: unknown, _m: unknown, t: number) => {
        stepCalls.push(`${id}@${t.toFixed(2)}`);
        readOrder.push(`step:${id}`);
      },
      liveHeadPoint: () => {
        readOrder.push(`head:${id}`);
        return { x: 0, y: 1.5, z: 0 };
      },
      sievesFor: () => [],
      away: () => 2,
    });
    const fakeStudio = Object.create(Studio.prototype) as Record<string, unknown>;
    const shadow = { needsUpdate: false };
    Object.assign(fakeStudio, {
      compiling: new Set(),
      blocked: false,
      life: new AbortController(),
      canvas: { clientWidth: 800, clientHeight: 600 },
      last: 100,
      motion: "bend",
      clothed: false,
      shown: ["stay", "rejoin"],
      motionAccum: 0,
      motionPrimed: true,
      motionTime: 2.4,
      pose: "face",
      orbit: {
        framed: true,
        goal: { distance: 2 },
        trackTarget: () => undefined,
        update: () => false,
      },
      figures: new Map([
        ["stay", makeMockFig("stay", false)],
        ["rejoin", makeMockFig("rejoin", true)],
      ]),
      renderer: { updateFrame: () => undefined },
      darkroom: {
        width: 800,
        height: 600,
        resize: () => false,
        expose: () => readOrder.push("expose"),
      },
      camera: {
        aspect: 1,
        far: 50,
        near: 0.05,
        fov: 30,
        position: { y: 1.5, length: () => 2 },
        projectionMatrix: new THREE.Matrix4(),
        matrixWorldInverse: new THREE.Matrix4(),
        coordinateSystem: THREE.WebGPUCoordinateSystem,
        setViewOffset: () => undefined,
        updateProjectionMatrix: () => undefined,
        updateMatrixWorld: () => undefined,
      },
      pixel: { value: 0 },
      viewProj: new THREE.Matrix4(),
      frustum: { setFromProjectionMatrix: () => undefined },
      bar: 0,
      lamps: [{ shadow }],
      samples: 0,
      nearest: () => 0.05,
      wake: () => undefined,
    });
    const prevDoc = globalThis.document;
    const prevDpr = (globalThis as Record<string, unknown>).devicePixelRatio;
    const prevRaf = globalThis.requestAnimationFrame;
    Object.defineProperty(globalThis, "document", {
      value: { hidden: false },
      configurable: true,
    });
    Object.defineProperty(globalThis, "devicePixelRatio", { value: 1, configurable: true });
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: () => 1,
      configurable: true,
    });
    try {
      // 2 ms elapsed (< MIN_STEP = 1/240 s): only "rejoin" steps, BEFORE liveHeadPoint and expose.
      (fakeStudio as { tick(t: number): void }).tick(102);
    } finally {
      Object.defineProperty(globalThis, "document", { value: prevDoc, configurable: true });
      Object.defineProperty(globalThis, "devicePixelRatio", { value: prevDpr, configurable: true });
      Object.defineProperty(globalThis, "requestAnimationFrame", {
        value: prevRaf,
        configurable: true,
      });
    }
    expect(stepCalls).toEqual(["rejoin@2.40"]);
    expect(shadow.needsUpdate).toBe(true);
    expect(readOrder.filter((step) => step === "expose")).toHaveLength(1);
    expect(readOrder.indexOf("step:rejoin")).toBeLessThan(readOrder.indexOf("head:rejoin"));
    expect(readOrder.indexOf("step:rejoin")).toBeLessThan(readOrder.indexOf("expose"));

    // Verify Studio.look("face") uses the exact same `free` inset as `setViewOffset` so wrapped touch bars never clip the crown.
    const cam = new THREE.PerspectiveCamera(32, 375 / 384, 0.05, 50);
    let capturedView: { turn: number; rise: number; distance: number; y: number } | null = null;
    const faceStudio = Object.create(Studio.prototype);
    Object.assign(faceStudio, {
      pose: "turned",
      posed: () => undefined,
      shown: ["m"],
      figures: new Map([["m", { shape: maleShape, half: 0.28 }]]),
      canvas: { clientWidth: 375, clientHeight: 384 },
      camera: cam,
      bar: 182,
      orbit: {
        go: (v: { turn: number; rise: number; distance: number; y: number }) => {
          capturedView = v;
        },
      },
    });
    (faceStudio as { look(pose: "face", glide: boolean): void }).look("face", false);
    expect(capturedView).not.toBeNull();
    const view = capturedView!;
    cam.position.set(
      view.distance * Math.cos(view.rise) * Math.sin(view.turn),
      view.y + view.distance * Math.sin(view.rise),
      view.distance * Math.cos(view.rise) * Math.cos(view.turn),
    );
    cam.lookAt(0, view.y, 0);
    cam.setViewOffset(375, 384, 0, 182 / 2, 375, 384);
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();
    let minYpx = Infinity;
    const p3 = new THREE.Vector3();
    for (let i = 0; i < engine.model.skinCount; i++) {
      p3.set(
        maleShape.skin[4 * i]!,
        maleShape.skin[4 * i + 1]!,
        maleShape.skin[4 * i + 2]!,
      ).project(cam);
      const py = (1 - p3.y) * 0.5 * 384;
      if (py < minYpx) minYpx = py;
    }
    expect(minYpx).toBeGreaterThan(15);
  }, 30_000);
});
