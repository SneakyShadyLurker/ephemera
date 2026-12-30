import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import { Anatomy } from "../body/anatomy.ts";
import { balanceLoad } from "../body/ground.ts";
import { smooth } from "../body/model.ts";
import { forwardLoad, idleStyle, sampleMotion } from "../body/motion.ts";
import { type PoseFrame, Poser } from "../body/pose.ts";
import { atOnce } from "../body/work.ts";
import { Orbit } from "../render/orbit.ts";
import { Studio } from "../render/studio.ts";
import { shippedModel, specOf } from "../testing.ts";
import { resolvePatches } from "./contact.ts";
import { coloredCageOf, DynamicTissueCpu, invertRigidMat4, motionSubsteps } from "./dynamic.ts";
import { Engine, type Shape } from "./engine.ts";
import { PelvicTissue, pelvicAnchors } from "./pelvic.ts";
import { curvyAndMale, curvySpec, tetJOf } from "./testing.ts";
import { LAYERS } from "./tissue.ts";

const neutral: PoseFrame = {
  rotations: new Map(),
  rootOffset: [0, 0, 0],
  blink: 0.13,
  breath: 0,
  gazeYaw: 0,
  gazePitch: 0,
};

function expectPositiveVolume(live: DynamicTissueCpu, frame: string) {
  const { minJ } = live.volumeStats();
  const inverted: number[] = [];
  if (minJ <= 0) {
    for (let e = 0; e < live.colored.tetCount; e++) {
      if (live.rig.tetMat[4 * e]! > 0 && tetJOf(live, e) <= 0) inverted.push(e);
    }
  }
  expect(minJ, `${frame}, inverted cells [${inverted.join(", ")}]`).toBeGreaterThan(0);
}

let engine: Engine;
let sharedCurvyShape: Shape;
let sharedMaleShape: Shape;
beforeAll(() => {
  engine = new Engine(shippedModel());
  ({ curvy: sharedCurvyShape, male: sharedMaleShape } = curvyAndMale(engine));
}, 30_000);

function standingArmAxes(rig: Shape["rig"]) {
  const { model } = engine;
  const pose = new Poser(model).evaluate(rig.joints, rig.standingQuats, null, rig.floorY);
  const axes = new Float32Array(12);
  for (const [i, name] of ["left_arm", "left_elbow", "right_arm", "right_elbow"].entries()) {
    const k = 3 * model.jointNames.indexOf(name);
    axes.set(pose.worldJoints.subarray(k, k + 3), 3 * i);
  }
  return axes;
}

describe("dynamic volumetric soft tissue and volume-preserving articulation", () => {
  it("colors all 38,400 cage tetrahedra and skin fibres as complete conflict-free permutations", () => {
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
    expect(tetSum).toBe(38_400);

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
    expect(fibreSum).toBe(9_838);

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
      rig.ground,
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
      poser.evaluate(rig.joints, rig.standingQuats, frame, rig.floorY, undefined, rig.ground)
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

  it("pairs opposing skin and lower folds symmetrically without repelling adjacent or resting tissue", () => {
    const { rig } = sharedCurvyShape;
    const { patches, settledCage, overhang } = rig;
    const { model } = engine;
    const { baseNodes: n, fibreNodes } = coloredCageOf(model);
    // Equal outward displacements must not shear the centre line to the
    // side favoured by submillimetre offsets in the scanned template.
    const T = model.template;
    const outward = new Float64Array(3 * n);
    for (let i = 0; i < n; i++) {
      const x = T[3 * model.cage.nodes[i]!]!;
      if (Math.abs(x) > 0.0015) outward[3 * i] = 0.01 * Math.sign(x);
    }
    const moved = new Anatomy(model).spread(outward);
    const seam = [0, 0];
    for (const v of model.cage.soft) {
      const k = 3 * v;
      if (Math.abs(T[k]!) > 0.0015) continue;
      const y = T[k + 1]!,
        z = T[k + 2]!;
      const front = y > 1.17 && y < 1.29 && z > 0.03;
      if (!front && !(y > 0.82 && y < 0.95 && z < -0.07)) continue;
      seam[front ? 0 : 1]!++;
      expect(Math.abs(moved[k]!)).toBeLessThan(0.001);
    }
    expect(Math.min(...seam)).toBeGreaterThan(4);
    const skin = LAYERS * n;
    const edges = new Set<number>();
    for (let i = 0; i < fibreNodes.length; i += 2) {
      edges.add((fibreNodes[i]! - skin) * n + fibreNodes[i + 1]! - skin);
    }
    let chest = 0,
      arm = 0,
      cleft = 0,
      fold = 0,
      bad = 0;
    for (let i = 0; i < n; i++) {
      for (let k = 4 * patches[4 * i]!; k < 4 * patches[4 * i + 1]!; k += 4) {
        const j = patches[k]!;
        const oriented = k >= 4 * patches[4 * i + 2]!;
        if (oriented && (!patches[4 * i + 3] || patches[4 * i + 3] !== -patches[4 * j + 3]!)) bad++;
        if (i === j || edges.has(Math.min(i, j) * n + Math.max(i, j))) bad++;
        const a = 3 * (skin + i),
          b = 3 * (skin + j);
        const d = Math.hypot(
          settledCage[a]! - settledCage[b]!,
          settledCage[a + 1]! - settledCage[b + 1]!,
          settledCage[a + 2]! - settledCage[b + 2]!,
        );
        if (!(patches[k + 1]! > 0 && patches[k + 1]! < d)) bad++;
        let match = 0;
        for (let l = 4 * patches[4 * j]!; l < 4 * patches[4 * j + 1]!; l += 4) {
          if (patches[l] !== i) continue;
          const weight = patches[k + 2]! + patches[l + 2]!;
          const wi = rig.nodeInvMass[skin + i]!,
            wj = rig.nodeInvMass[skin + j]!;
          if (
            oriented === l >= 4 * patches[4 * j + 2]! &&
            patches[k + 1] === patches[l + 1] &&
            patches[k + 3] === patches[l + 3] &&
            Math.abs(patches[k + 2]! / weight - wi / (wi + wj)) < 1e-6 &&
            (oriented ? weight > 0 && weight <= 1 + 1e-6 : Math.abs(weight - 1) < 1e-6)
          )
            match++;
        }
        if (match !== 1) bad++;
        if (oriented) arm++;
        else if (overhang[i] && overhang[j]) chest++;
        else if (
          model.template[3 * model.cage.nodes[i]!]! * model.template[3 * model.cage.nodes[j]!]! <
          0
        )
          cleft++;
        else fold++;
      }
    }
    expect(bad).toBe(0);
    expect(chest).toBeGreaterThan(0);
    expect(arm).toBeGreaterThan(0);
    expect(cleft).toBeGreaterThan(0);
    expect(fold).toBeGreaterThan(0);
    const current = settledCage.slice();
    const axes = standingArmAxes(rig);
    resolvePatches(patches, current, settledCage, new Float32Array(3 * n), 240 ** 2, axes);
    expect(current).toEqual(settledCage);
  });

  it("carries standing arm pressure into motion without pinning the two contact surfaces", () => {
    const { model } = engine;
    const { rig, residual } = atOnce(
      engine.build({
        ...specOf({ breasts: "EU 75K, round breasts" }),
        age: 90,
        height: 155,
        weight: 95,
        breast: 1600,
      }),
    );
    expect(residual).toBeLessThan(0.0015);
    const { patches, settledCage, axillaryTether } = rig;
    const n = model.cage.nodes.length;
    const current = settledCage.slice();
    resolvePatches(
      patches,
      current,
      settledCage,
      new Float32Array(3 * n),
      240 ** 2,
      standingArmAxes(rig),
    );
    const live = new DynamicTissueCpu(model, rig);
    live.step(null, 1 / 240);
    let chest = 0,
      arm = 0,
      step = 0,
      fixed = 0,
      supported = 0;
    for (let i = 0; i < n; i++) {
      const limb = patches[4 * i + 3]!;
      if (axillaryTether[i]) {
        supported++;
        if (limb < 0 || rig.overhang[i]) fixed++;
      }
      if (!limb) continue;
      const a = 3 * (LAYERS * n + i);
      const shift = (x: Float32Array) =>
        Math.hypot(
          x[a]! - settledCage[a]!,
          x[a + 1]! - settledCage[a + 1]!,
          x[a + 2]! - settledCage[a + 2]!,
        );
      const reaction = shift(current);
      if (limb > 0) chest = Math.max(chest, reaction);
      else arm = Math.max(arm, reaction);
      if (reaction > 1e-6) step = Math.max(step, shift(live.x));
    }
    // A real, compliant contact still opposes gravity on both sides.
    // Enabling motion must not undo the static indentation in one tick.
    expect(arm).toBeGreaterThan(1e-6);
    expect(chest).toBeGreaterThan(1e-6);
    expect(Math.max(arm, chest)).toBeLessThan(0.0001);
    expect(step).toBeLessThan(0.0003);
    expect(supported).toBeGreaterThan(0);
    expect(fixed).toBe(0);
  });

  it("carries standing load into a new clip without injecting velocity or rotating gravity", () => {
    const { model } = engine;
    const { rig } = sharedCurvyShape;
    const live = new DynamicTissueCpu(model, rig);
    const n = live.colored.baseNodes;
    const { nodes } = model.cage;
    const T = model.template;
    // A turn around the vertical axis should carry the full loaded shape
    // through the same rotation, including the inward component of pressure.
    const turned = { ...neutral, rootYaw: Math.PI };
    live.step(sampleMotion("walk", 0.1), 1 / 60);
    for (const pose of [turned, null]) {
      live.rebase(pose);
      expect(live.v.every((v) => v === 0)).toBe(true);
      expect(live.x.every((v, k) => v === live.xPrev[k])).toBe(true);
      for (const layer of [1, 2]) {
        const mass = [0, 0];
        const squared = [0, 0];
        for (let i = 0; i < n; i++) {
          const k = 3 * nodes[i]!;
          const glute =
            Math.abs(T[k]!) < 0.18 && T[k + 1]! > 0.72 && T[k + 1]! < 0.975 && T[k + 2]! < -0.035;
          const j = layer * n + i;
          if (!(rig.overhang[i] || glute) || !rig.nodeInvMass[j]) continue;
          const region = glute ? 1 : 0;
          const m = 1 / rig.nodeInvMass[j]!;
          mass[region]! += m;
          for (let axis = 0; axis < 3; axis++) {
            const a = 3 * j + axis;
            const sign = pose && axis !== 1 ? -1 : 1;
            const expected = sign * (rig.settledCage[a]! - rig.standingCageX[a]!);
            const error = live.x[a]! - live.borderTarget[a]! - expected;
            squared[region]! += m * error * error;
          }
        }
        for (const region of [0, 1]) {
          expect(mass[region]).toBeGreaterThan(0);
          expect(Math.sqrt(squared[region]! / mass[region]!)).toBeLessThan(0.0001);
        }
      }
    }
    // The pinned edge of the pelvic opening must not pull the adjacent
    // cheek back to the unloaded shape on the first frame of motion.
    const start = live.x.slice();
    live.step(null, 1 / 60);
    let peak = 0;
    for (let i = 0; i < n; i++) {
      const k = 3 * nodes[i]!;
      if (Math.abs(T[k]!) > 0.06 || T[k + 1]! < 0.79 || T[k + 1]! > 0.88 || T[k + 2]! > -0.1)
        continue;
      const a = 3 * (LAYERS * n + i);
      peak = Math.max(
        peak,
        Math.hypot(
          live.x[a]! - start[a]!,
          live.x[a + 1]! - start[a + 1]!,
          live.x[a + 2]! - start[a + 2]!,
        ),
      );
    }
    expect(peak).toBeLessThan(0.001);
  });

  it("balances a supported layer against weight, area and stiffness until the core takes the load", () => {
    // Closed form for a horizontal uniform pad. Two unequal patches
    // must share pressure by area and give the same total indentation.
    const depth = 0.06,
      area = 0.04,
      modulus = 15000;
    for (const [load, scale] of [
      [150, 1],
      [300, 1],
      [300, 2],
      [1200, 1],
    ] as const) {
      const pads = [-0.09, 0.03].map((arm, i) => ({
        y: 0,
        arm,
        inverseDepth: 1 / depth,
        force: area * modulus * scale * (i ? 0.75 : 0.25),
      }));
      const { height, moment } = balanceLoad(load, pads, 0.04, 0);
      expect(height).toBeCloseTo(
        Math.min(0.04, depth * (1 - Math.exp(-load / (area * modulus * scale)))),
        5,
      );
      expect(moment).toBeCloseTo(0, 6);
    }
  });

  it("loads the free surface in world gravity through flexion, extension and floor contact", () => {
    const { model } = engine;
    const body = specOf({
      height: "168cm",
      weight: "60kg",
      age: "28",
      breasts: "teardrop breasts",
      ass: "round butt",
    });
    body.intimate.breasts.firmness = 0.1;
    const { rig, traits } = atOnce(engine.build({ ...body, breast: 1200 }));
    const live = new DynamicTissueCpu(model, rig);
    const { nodes } = model.cage;
    const { template: T } = model;
    const rad = Math.PI / 180;
    // A horizontal torso can still stand on vertical legs. The floor
    // may translate that pose without rotating the pelvis or the feet.
    const bend = {
      ...neutral,
      rotations: new Map<string, [number, number, number]>([
        ["hips", [80 * rad, 0, 0]],
        ["left_leg", [-80 * rad, 0, 0]],
        ["right_leg", [-80 * rad, 0, 0]],
      ]),
    };
    const authored = new Poser(model).evaluate(rig.joints, rig.standingQuats, bend, rig.floorY);
    const grounded = live.rebase(bend);
    for (const name of ["hips", "left_foot", "right_foot"]) {
      const a = 16 * model.jointNames.indexOf(name);
      expect(grounded.boneMatrices.slice(a, a + 12)).toEqual(
        authored.boneMatrices.slice(a, a + 12),
      );
    }
    for (const [hip, spine, roll] of [
      [46, 28, 0],
      [-14, -24, 0],
      [-90, 0, 0],
      [90, 0, 0],
      [0, 0, -90],
      [0, 0, 90],
    ] as const) {
      const pitch = (hip + spine) * rad;
      const rotations = new Map<string, [number, number, number]>([
        ["hips", [hip * rad, 0, roll * rad]],
        ["spine_1", [0.42 * spine * rad, 0, 0]],
        ["spine_2", [0.34 * spine * rad, 0, 0]],
        ["spine_3", [0.24 * spine * rad, 0, 0]],
      ]);
      if (spine) {
        // Stand on the legs and let the arms hang through the bend.
        for (const side of ["left", "right"]) {
          rotations.set(`${side}_leg`, [-hip * rad, 0, 0]);
          rotations.set(`${side}_arm`, [-pitch, 0, side === "left" ? 0.16 : -0.16]);
        }
      }
      const frame = { ...neutral, rotations };
      const pose = live.rebase(frame);
      const b = 16 * model.jointNames.indexOf("spine_3");
      const m = pose.boneMatrices;
      const measure = () => {
        let towardFront = 0,
          alongSpine = 0,
          down = 0,
          count = 0,
          shoulder = Infinity,
          bottom = Infinity;
        for (let i = 0; i < nodes.length; i++) {
          const v = nodes[i]!,
            j = 3 * (2 * nodes.length + i);
          const h = traits[4 * v + 2]!;
          const x0 = T[3 * v]!,
            y0 = T[3 * v + 1]!,
            z0 = T[3 * v + 2]!;
          const seat = z0 < -0.06 && y0 > 0.71 && y0 < 0.96;
          const sideHip = Math.abs(x0) > 0.14 && y0 > 0.73 && y0 < 0.9;
          if (Math.abs(x0) > 0.21 && y0 > 1.28) shoulder = Math.min(shoulder, live.x[j + 1]!);
          if (roll ? sideHip : hip < 0 ? seat : h > 0.005)
            bottom = Math.min(bottom, live.x[j + 1]!);
          // Measure the loaded side alone. The free side can fall even
          // when an arm capsule incorrectly holds the lower side up.
          if (h < 0.06 || roll * x0 > 0) continue;
          const x = live.x[j]! - live.borderTarget[j]!;
          const y = live.x[j + 1]! - live.borderTarget[j + 1]!;
          const z = live.x[j + 2]! - live.borderTarget[j + 2]!;
          towardFront += m[b + 8]! * x + m[b + 9]! * y + m[b + 10]! * z;
          alongSpine += m[b + 4]! * x + m[b + 5]! * y + m[b + 6]! * z;
          down -= y;
          count++;
        }
        return {
          towardFront: towardFront / count,
          alongSpine: alongSpine / count,
          down: down / count,
          bottom,
          shoulder,
        };
      };
      // Lying down cannot inherit the standing sag as a pull towards the feet.
      if (!spine) expect(Math.abs(measure().alongSpine)).toBeLessThan(0.004);
      for (let step = 0; step < 20; step++) {
        live.step(frame, 1 / 60);
        expectPositiveVolume(live, `hip ${hip}, spine ${spine}, roll ${roll}, step ${step}`);
      }
      const { towardFront, bottom, shoulder, down } = measure();
      if (spine) expect(Math.sign(pitch) * towardFront).toBeGreaterThan(0.003);
      else {
        expect(Math.abs(bottom)).toBeLessThan(0.001);
        expect(towardFront).toBeLessThan(-0.02);
        if (roll) {
          expect(Math.abs(shoulder)).toBeLessThan(0.001);
          expect(down).toBeGreaterThan(0.025);
        }
      }
    }

    // On a thin chest, arching the back and breathing in can move the
    // ribs past the support samples even with no muscle cushion to yield.
    const chest = new DynamicTissueCpu(model, sharedMaleShape.rig);
    const prone: PoseFrame = {
      ...neutral,
      breath: 1,
      rotations: new Map([
        ["hips", [Math.PI / 2, 0, 0]],
        ["spine_1", [-8.4 * rad, 0, 0]],
        ["spine_2", [-6.8 * rad, 0, 0]],
        ["spine_3", [-4.8 * rad, 0, 0]],
      ]),
    };
    chest.rebase(prone);
    for (let i = 0; i < 8; i++) chest.step(prone, 1 / 60);
    expect(chest.volumeStats().minLayerGapMm).toBeGreaterThan(1.5);
    expectPositiveVolume(chest, "prone inhale");
  }, 20_000);

  it("transfers support through a roll without levering the feet off the floor", () => {
    const { model } = engine;
    const { rig } = atOnce(
      engine.build({
        ...specOf({
          height: "155cm",
          weight: "95kg",
          age: "85",
          breasts: "relaxed breasts",
          ass: "bubble butt",
        }),
        breast: 1600,
      }),
    );
    const live = new DynamicTissueCpu(model, rig);
    const ankle = 3 * model.jointNames.indexOf("left_foot") + 1;
    // Supine rotation about X followed by a half turn about the local
    // spine. Convert their quaternion product to the pose's rotation vector.
    const roll = (t: number): PoseFrame => {
      const a = (Math.PI / 2) * smooth(0, 1, t);
      const c = Math.cos(a) * Math.SQRT1_2,
        s = Math.sin(a) * Math.SQRT1_2;
      const k = (2 * Math.acos(c)) / Math.sqrt(1 - c * c);
      return { ...neutral, rotations: new Map([["hips", [-c * k, s * k, -s * k] as const]]) };
    };
    let height = live.rebase(roll(0)).worldJoints[ankle]!;
    let jump = 0;
    for (let i = 1; i <= 144; i++) {
      const pose = live.step(roll(i / 144), 1 / 60);
      const y = pose.worldJoints[ankle]!;
      jump = Math.max(jump, Math.abs(y - height));
      height = y;
      expectPositiveVolume(live, `roll step ${i}`);
    }
    expect(jump).toBeLessThan(0.02);
  }, 20_000);

  it("transmits a one-sided arm press into the breast, then rebounds and damps on release", () => {
    const { model } = engine;
    const { rig } = sharedCurvyShape;
    const live = new DynamicTissueCpu(model, rig);
    const n = live.colored.baseNodes;
    // Same skeleton, gravity, capsules, tissue and motion. Remove only
    // the paired upper-arm reaction from the comparison run.
    const patches = rig.patches.slice();
    for (let i = 0; i < n; i++) patches[4 * i + 1] = patches[4 * i + 2]!;
    const control = new DynamicTissueCpu(model, { ...rig, patches });
    const trace: number[] = [];
    let indentation = 0,
      arm = 0;
    for (let f = 0; f <= 94; f++) {
      const t = f / 60;
      const press = smooth(0.08, 0.38, t) * smooth(0.81, 0.55, t);
      const frame: PoseFrame = {
        ...neutral,
        rotations: new Map([["left_arm", [-0.52 * press, -0.08 * press, -0.105 * press] as const]]),
      };
      live.step(frame, 1 / 60);
      control.step(frame, 1 / 60);
      let moment = 0,
        mass = 0;
      for (let i = 0; i < n; i++) {
        const j = 2 * n + i;
        if (model.template[3 * model.cage.nodes[i]!]! <= 0 || !rig.nodeInvMass[j]) continue;
        const inward = control.x[3 * j]! - live.x[3 * j]!;
        if (rig.patches[4 * i + 3]! < 0 && f === 30) arm = Math.max(arm, -inward);
        if (!rig.overhang[i]) continue;
        const m = 1 / rig.nodeInvMass[j]!;
        moment += inward * m;
        mass += m;
        if (f === 30) indentation = Math.max(indentation, inward);
      }
      trace.push(moment / mass);
    }
    expect(trace[0]).toBeCloseTo(0, 6);
    expect(trace[30]).toBeGreaterThan(0.001);
    // The local contact is deeper than the bulk motion, with the
    // opposed skin yielding in the other direction.
    expect(indentation).toBeGreaterThan(1.2 * trace[30]!);
    expect(arm).toBeGreaterThan(0.0002);
    const rebound = Math.min(...trace.slice(49, 55));
    expect(rebound).toBeLessThan(-0.00015);
    expect(Math.max(...trace.slice(55, 66))).toBeGreaterThan(0.00005);
    expect(Math.max(...trace.slice(-6).map(Math.abs))).toBeLessThan(-0.2 * rebound);
  }, 60_000);

  function measureChest(
    shape: Shape,
    live: DynamicTissueCpu,
    sample: (t: number) => PoseFrame,
    start = 3.5,
    frames = 78,
  ) {
    const { model } = engine;
    const { rig, traits } = shape;
    const n = live.colored.baseNodes;
    // Measure in the rib frame against each point's unloaded pose.
    // A rigid lean or a side-to-side swing alone cannot open the fold.
    const chest = model.jointNames.indexOf("spine_3");
    const sway: number[] = [];
    const leftDepth: number[] = [];
    const rightDepth: number[] = [];
    const opening: number[] = [];
    live.rebase(sample(start));
    for (let f = 1; f <= frames; f++) {
      const time = start + f / 60;
      const pose = live.step(sample(time), 1 / 60);
      expect(live.volumeStats().minJ).toBeGreaterThan(0);
      if (time <= start + 0.45) continue;
      const m = invertRigidMat4(pose.boneMatrices, chest);
      let sum = 0,
        mass = 0,
        leftForward = 0,
        leftMass = 0,
        rightForward = 0,
        rightMass = 0,
        lower = 0,
        lowerMass = 0,
        rim = 0,
        rimMass = 0;
      for (let i = 0; i < n; i++) {
        const v = model.cage.nodes[i]!;
        const h = traits[4 * v + 2]!;
        const j = 2 * n + i;
        if (h <= 0 || !rig.nodeInvMass[j]) continue;
        const w = 1 / rig.nodeInvMass[j]!;
        const k = 3 * j;
        const x = live.x[k]! - live.borderTarget[k]!;
        const y = live.x[k + 1]! - live.borderTarget[k + 1]!;
        const z = live.x[k + 2]! - live.borderTarget[k + 2]!;
        const forward = m[2]! * x + m[6]! * y + m[10]! * z;
        if (rig.overhang[i]) {
          sum += w * (m[0]! * x + m[4]! * y + m[8]! * z);
          mass += w;
          if (model.template[3 * v]! > 0) {
            leftForward += w * forward;
            leftMass += w;
          } else {
            rightForward += w * forward;
            rightMass += w;
          }
        }
        if (h < 0.005) {
          rim += w * forward;
          rimMass += w;
        } else if (h > 0.025 && model.template[3 * v + 1]! < 1.18) {
          lower += w * forward;
          lowerMass += w;
        }
      }
      sway.push(sum / mass);
      leftDepth.push(leftForward / leftMass);
      rightDepth.push(rightForward / rightMass);
      opening.push(lower / lowerMass - rim / rimMass);
    }
    return { sway, opening, leftDepth, rightDepth };
  }

  it("lets tissue lag the Standing weight shift and settle as the sway continues", () => {
    const { model } = engine;
    const { rig } = sharedCurvyShape;
    const load = forwardLoad(model, rig, curvySpec.weight);
    const style = idleStyle(curvySpec, model, rig, load);
    const { sway } = measureChest(
      sharedCurvyShape,
      new DynamicTissueCpu(model, rig),
      (t) => sampleMotion("standing", t, 0, rig.legLength, style, load),
      29.5,
      180,
    );
    // Measure relative to the moving ribs, from rest through the transfer
    // and into the last half-second of quiet standing.
    const travel = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
    expect(travel(sway)).toBeGreaterThan(0.0004);
    expect(travel(sway.slice(-30))).toBeLessThan(0.2 * travel(sway));
  }, 30_000);

  it("allows relative motion of both supported poles during the fast Idle turn", () => {
    const spec = {
      ...specOf({ height: "168cm", weight: "60kg", breasts: "EU 75D, silicone augmented breasts" }),
      statedAdult: true,
    };
    const shape = atOnce(engine.build(spec));
    const { rig } = shape;
    const load = forwardLoad(engine.model, rig, spec.weight);
    const style = idleStyle(spec, engine.model, rig, load);
    const live = new DynamicTissueCpu(engine.model, rig);
    const { sway, leftDepth, rightDepth } = measureChest(shape, live, (t) =>
      sampleMotion("idle", t, 0, rig.legLength, style, load),
    );
    for (const travel of [sway, leftDepth, rightDepth]) {
      expect(Math.max(...travel) - Math.min(...travel)).toBeGreaterThan(0.003);
    }
    // Both follow the lateral acceleration. Yaw alternately loads each
    // side in depth, which a single shared translation cannot reproduce.
    const difference = leftDepth.map((z, i) => z - rightDepth[i]!);
    expect(Math.min(...difference)).toBeLessThan(-0.0015);
    expect(Math.max(...difference)).toBeGreaterThan(0.0015);
  }, 30_000);

  it("lets the lower breast swing away from the ribs in Idle and releases both hip layers after the palm strike", () => {
    const { model } = engine;
    const { rig } = sharedCurvyShape;
    const load = forwardLoad(model, rig, curvySpec.weight);
    const style = idleStyle(curvySpec, model, rig, load);
    const idle = (t: number) => sampleMotion("idle", t, 0, rig.legLength, style, load);
    const live = new DynamicTissueCpu(model, rig);
    const { sway, opening } = measureChest(sharedCurvyShape, live, idle);
    expect(Math.max(...sway)).toBeGreaterThan(0.002);
    expect(Math.min(...sway)).toBeLessThan(-0.002);
    expect(Math.min(...opening)).toBeGreaterThan(0.005);
    expect(Math.max(...opening) - Math.min(...opening)).toBeGreaterThan(0.002);
    // The answering dancer strikes with the other palm. Check actual
    // compression and release against the same turn with no hand pressure.
    const reply = { index: 1, dancer: 1, previous: 0, next: undefined };
    const duet = (t: number) => sampleMotion("idle", t, 0, rig.legLength, style, load, reply);
    for (const { surface, deep, opposite, released, contactFrames } of [
      measureIdleStrike(live, idle, 12, 30, 75),
      measureIdleStrike(live, duet, 13, 30, 60, "right", 14.88),
    ]) {
      // Release within a quarter second of contact.
      expect(contactFrames).toBeLessThanOrEqual(7);
      expect(surface).toBeGreaterThan(0.003);
      expect(surface).toBeLessThan(0.016);
      expect(deep).toBeGreaterThan(0.001);
      expect(deep).toBeLessThan(surface);
      expect(opposite).toBeLessThan(0.0002);
      expect(released).toBeLessThan(0.00025);
    }
  }, 30_000);

  function measureIdleStrike(
    live: DynamicTissueCpu,
    idle: (t: number) => PoseFrame,
    start: number,
    hz: number,
    frames: number,
    hand: "left" | "right" = "left",
    releaseAt = 14.4,
  ) {
    const { model, rig } = live;
    const side = hand === "left" ? 1 : -1;
    const n = live.colored.baseNodes;
    // Keep the entire turn and all other contacts identical. With no
    // pressure from the hand, the difference should vanish on release.
    const control = new DynamicTissueCpu(model, { ...rig, palmRate: new Float32Array(n) });
    const hips = model.jointNames.indexOf("hips");
    const sites = Array.from({ length: n }, (_, i) => i).filter((i) => {
      const v = 3 * model.cage.nodes[i]!;
      const y = model.template[v + 1]!;
      return (
        Math.abs(model.template[v]!) > 0.06 && y > 0.73 && y < 0.93 && model.template[v + 2]! < 0
      );
    });
    live.rebase(idle(start));
    control.rebase(idle(start));
    let surface = 0,
      deep = 0,
      opposite = 0,
      released = 0,
      contactFrames = 0;
    for (let f = 1; f <= frames; f++) {
      const t = start + f / hz;
      const frame = idle(t);
      const pose = live.step(frame, 1 / hz);
      control.step(frame, 1 / hz);
      expect(live.volumeStats().minJ).toBeGreaterThan(0);
      const m = invertRigidMat4(pose.boneMatrices, hips);
      let pressure = 0;
      for (const i of sites) {
        const sameSide = side * model.template[3 * model.cage.nodes[i]!]! > 0;
        for (const layer of [1, 2]) {
          const j = 3 * (layer * n + i);
          const x = live.x[j]! - control.x[j]!,
            y = live.x[j + 1]! - control.x[j + 1]!,
            z = live.x[j + 2]! - control.x[j + 2]!;
          // Project inwards from the rear flank in the rotating pelvis frame.
          const inward =
            -0.8 * side * (m[0]! * x + m[4]! * y + m[8]! * z) +
            0.6 * (m[2]! * x + m[6]! * y + m[10]! * z);
          if (!sameSide) opposite = Math.max(opposite, Math.hypot(x, y, z));
          else if (t >= releaseAt) released = Math.max(released, Math.hypot(x, y, z));
          else if (layer === 2) pressure = Math.max(pressure, inward);
          else deep = Math.max(deep, inward);
        }
      }
      surface = Math.max(surface, pressure);
      if (pressure > 0.001) contactFrames++;
    }
    return { surface, deep, opposite, released, contactFrames };
  }

  it("carries a local gluteal impulse into the deeper layer and dissipates the rebound", () => {
    const { rig } = sharedCurvyShape;
    const { model } = engine;
    const live = new DynamicTissueCpu(model, rig);
    const control = new DynamicTissueCpu(model, rig);
    const n = live.colored.baseNodes;
    const patch: { i: number; weight: number }[] = [];
    let area = 0;
    for (let i = 0; i < n; i++) {
      const k = 3 * model.cage.nodes[i]!;
      const u = (model.template[k]! - 0.091) / 0.064;
      const v = (model.template[k + 1]! - 0.835) / 0.067;
      const radius2 = u * u + v * v;
      if (radius2 >= 1 || model.template[k + 2]! >= -0.07 || !rig.nodeInvMass[2 * n + i]) continue;
      const weight = (1 - radius2) ** 2;
      patch.push({ i, weight });
      area += weight;
    }
    expect(patch.length).toBeGreaterThan(10);
    // Distribute 0.026 N·s across the outer layer. The deeper layer
    // receives no impulse. Its response must come through the elements.
    for (const { i, weight } of patch) {
      const j = 2 * n + i;
      live.v[3 * j + 2]! += 0.026 * (weight / area) * rig.nodeInvMass[j]!;
    }
    const offset = (layer: number) => {
      let sum = 0;
      for (const { i, weight } of patch) {
        const k = 3 * (layer * n + i) + 2;
        sum += weight * (live.x[k]! - control.x[k]!);
      }
      return sum / area;
    };
    const surface = [],
      inner = [];
    for (let f = 0; f < 25; f++) {
      live.step(null, 1 / 60);
      control.step(null, 1 / 60);
      surface.push(offset(2));
      inner.push(offset(1));
    }
    expect(surface[0]).toBeGreaterThan(0.0004);
    expect(inner[0]).toBeGreaterThan(0.0001);
    expect(inner[0]).toBeLessThan(surface[0]!);
    for (const displacement of [surface, inner]) {
      expect(Math.min(...displacement.slice(1, 8))).toBeLessThan(-0.00002);
      expect(Math.max(...displacement.slice(-5).map(Math.abs))).toBeLessThan(0.00001);
    }
  }, 30_000);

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

    // Whole-body RMS can hide a second drop when animation starts. Track
    // the free pole relative to its own attachment in both solvers.
    const stretch = (cage: Float32Array) => {
      let pole = 0,
        rim = 0,
        poles = 0,
        rims = 0;
      for (const [i, v] of engine.model.cage.nodes.entries()) {
        const h = shape.traits[4 * v + 2]!;
        const y = skinStart + 3 * i + 1;
        const drop = shape.rig.standingCageX[y]! - cage[y]!;
        if (h > 0.035) {
          pole += drop;
          poles++;
        } else if (h > 0 && h < 0.005) {
          rim += drop;
          rims++;
        }
      }
      return pole / poles - rim / rims;
    };
    const standing = stretch(shape.rig.settledCage);
    expect(standing).toBeGreaterThan(0.012);
    expect(Math.abs(stretch(dyn.x) - standing)).toBeLessThan(0.002);

    // Playback starts at equilibrium with wall sliding and regional
    // damping enabled. Check the transition as well as the final frame.
    const live = new DynamicTissueCpu(engine.model, shape.rig);
    let drift = 0;
    for (let frame = 0; frame < 60; frame++) {
      live.step(null, 1 / 60);
      drift = Math.max(drift, Math.abs(stretch(live.x) - standing));
    }
    expect(drift).toBeLessThan(0.002);
  }, 30_000);

  it.each([
    ["lean", specOf({ age: "25", height: "163cm", weight: "49kg", build: "lean" }, "male")],
    ["heavy", specOf({ age: "75", height: "189cm", weight: "126kg" }, "male")],
  ])(
    "holds a %s build still with sliding and contact enabled",
    (_, spec) => {
      const dyn = new DynamicTissueCpu(engine.model, atOnce(engine.build(spec)).rig);
      dyn.rebase(null);
      const skin = dyn.x.subarray(3 * LAYERS * dyn.colored.baseNodes);
      const previous = skin.slice();
      let peak = 0;
      for (let frame = 0; frame < 72; frame++) {
        if (frame >= 66) previous.set(skin);
        dyn.step(null, 1 / 60);
        expect(dyn.volumeStats().invertedCount).toBe(0);
        if (frame < 66) continue;
        // An average over the whole body hid millimetres of local oscillation.
        for (let i = 0; i < skin.length; i += 3) {
          const dx = skin[i]! - previous[i]!;
          const dy = skin[i + 1]! - previous[i + 1]!;
          const dz = skin[i + 2]! - previous[i + 2]!;
          peak = Math.max(peak, Math.hypot(dx, dy, dz));
        }
      }
      expect(peak * 1000).toBeLessThan(0.1);
    },
    30_000,
  );

  it("limits the integration interval on long display frames", () => {
    expect([240, 120, 90, 60, 45, 30].map((hz) => motionSubsteps(1 / hz))).toEqual([
      1, 2, 3, 4, 5, 8,
    ]);
    for (let hz = 30; hz <= 240; hz++)
      expect(1 / (hz * motionSubsteps(1 / hz))).toBeLessThanOrEqual(0.0045);
  });

  it("keeps the hip, chest and arm folds open through the Idle dip, strike and release", () => {
    const spec = {
      ...specOf({
        age: "30",
        height: "145cm",
        weight: "115kg",
        breasts: "25 L each, teardrop breasts",
        ass: "round butt",
      }),
      statedAdult: true,
    };
    const { model } = engine;
    const { rig } = atOnce(engine.build(spec));
    const dyn = new DynamicTissueCpu(model, rig);
    const load = forwardLoad(model, rig, spec.weight);
    const style = idleStyle(spec, model, rig, load);
    const checkFolds = (pose: (t: number) => PoseFrame, starts: readonly number[]) => {
      for (const start of starts) {
        dyn.rebase(pose(start));
        for (let i = 1; i <= 12; i++) {
          dyn.step(pose(start + i / 48), 1 / 48);
          expect(dyn.volumeStats().minJ).toBeGreaterThan(0);
        }
      }
    };
    const solo = (t: number) => sampleMotion("idle", t, 0, rig.legLength, style, load);
    // The wider arm path must still make contact with the rear hip.
    expect(measureIdleStrike(dyn, solo, 12.875, 48, 12).surface).toBeGreaterThan(0.001);
    checkFolds(solo, [4.25, 12.125, 14.25, 14.55, 19]);
    // On the return step a full counter-turn used to pinch the lower
    // ribs as the right hand came free. Exercise both sides under load.
    for (const [index, hand, dip, strike] of [
      [0, "left", 6.42, 36.87],
      [1, "right", 29.89, 13.54],
    ] as const) {
      const part = {
        index,
        dancer: index,
        previous: index ? 0 : undefined,
        next: index ? undefined : 0,
      };
      const duet = (t: number) => sampleMotion("idle", t, 0, rig.legLength, style, load, part);
      const release = strike + 1.22;
      const contact = measureIdleStrike(dyn, duet, strike - 0.125, 48, 12, hand, release);
      expect(contact.surface).toBeGreaterThan(0.001);
      checkFolds(duet, [dip - 0.125, release]);
    }
  });

  it("keeps a manually framed group member centred when an edit replaces both rigs", () => {
    const rig = (rowHalf: number) => ({
      group: { position: { x: 0 } },
      half: 0.2,
      rowHalf,
      shape: { height: 170 },
      sync() {},
      stand(x: number, mark: number) {
        this.group.position.x = x;
        return mark + 1;
      },
    });
    const figures = new Map([
      ["left", rig(0.2)],
      ["right", rig(0.2)],
    ]);
    const goal = { x: 0 };
    const studio: Studio = Object.assign(Object.create(Studio.prototype), {
      orbit: {
        goal,
        framed: false,
        follow: (dx: number) => {
          goal.x += dx;
        },
        clampDistance() {},
      },
      figures,
      shown: [],
      room: { arrange() {} },
      clothed: true,
      wake() {},
    });
    studio.show(["left", "right"], false);
    const original = figures.get("right")!.group.position.x;
    goal.x = original;
    studio.hold();
    figures.set("left", rig(0.3));
    figures.set("right", rig(0.2));
    studio.show(["left", "right"], false);
    expect(goal.x).toBeGreaterThan(original);
    expect(goal.x).toBeCloseTo(figures.get("right")!.group.position.x);
  });

  it("keeps clothed motion in sync across rejoining, refresh rates and wrapped controls", async () => {
    const submitted = Promise.resolve();
    const camera = new THREE.PerspectiveCamera(24, 800 / 600, 0.05, 50);
    const canvas = {
      clientWidth: 800,
      clientHeight: 600,
      addEventListener: () => undefined,
    } as unknown as HTMLCanvasElement;
    const orbit = new Orbit(camera, canvas, () => undefined, new AbortController().signal);
    const stepCalls: string[] = [];
    const readOrder: string[] = [];
    const makeMockFig = (id: string, needsSync: boolean) => ({
      needsMotionSync: () => needsSync,
      stepMotion: (
        _r: unknown,
        _m: unknown,
        t: number,
        dt: number,
        _yaw: number,
        phase = "display",
      ) => {
        stepCalls.push(`${id}@${t.toFixed(2)}:${motionSubsteps(dt)}:${phase}`);
        readOrder.push(`step:${id}`);
      },
      liveHeadPoint: () => {
        readOrder.push(`head:${id}`);
        return { x: 0, y: 1.5, z: 0 };
      },
      publishDisplay: () => false,
      sievesFor: () => [],
      away: () => 2,
    });
    const fakeStudio = Object.create(Studio.prototype) as Record<string, unknown>;
    const shadow = { needsUpdate: false };
    Object.assign(fakeStudio, {
      compiling: new Set(),
      blocked: false,
      life: new AbortController(),
      canvas,
      last: 100,
      motion: "idle",
      clothed: true,
      shown: ["stay", "rejoin"],
      motionAccum: 0,
      motionPrimed: true,
      motionTime: 2.4,
      pose: "face",
      orbit,
      figures: new Map([
        ["stay", makeMockFig("stay", false)],
        ["rejoin", makeMockFig("rejoin", true)],
      ]),
      renderer: { updateFrame: () => undefined },
      darkroom: {
        width: 800,
        height: 600,
        focus: { value: 0 },
        resize: () => false,
        expose: () => readOrder.push("expose"),
      },
      camera,
      pixel: { value: 0 },
      lightSample: { value: new THREE.Vector2() },
      viewProj: new THREE.Matrix4(),
      frustum: { setFromProjectionMatrix: () => undefined },
      bar: 56,
      room: { light: { shadow }, frame() {} },
      samples: 0,
      pending: 0,
      device: { queue: { onSubmittedWorkDone: () => submitted } },
      presented: () => readOrder.push("presented"),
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
      // 2 ms elapsed (< 1/240 s): only "rejoin" steps, BEFORE liveHeadPoint and expose.
      const studio = fakeStudio as { tick(t: number): void; setMotion: Studio["setMotion"] };
      studio.tick(102);
      expect(stepCalls).toEqual(["rejoin@2.40:1:rebase", "rejoin@2.40:1:display"]);
      expect(fakeStudio.motionTime).toBe(2.4);
      expect(shadow.needsUpdate).toBe(true);
      expect(readOrder.filter((step) => step === "expose")).toHaveLength(1);
      expect(readOrder.indexOf("step:rejoin")).toBeLessThan(readOrder.indexOf("head:rejoin"));
      expect(readOrder.indexOf("step:rejoin")).toBeLessThan(readOrder.indexOf("expose"));
      expect(readOrder).not.toContain("presented");
      await submitted;
      expect(readOrder.at(-1)).toBe("presented");

      // Even with a normal frame due, a new arrival must not spend that
      // displayed frame only rebasing. The existing member advances once.
      stepCalls.length = 0;
      studio.tick(116);
      expect(stepCalls).toEqual([
        "rejoin@2.40:1:rebase",
        "stay@2.41:3:display",
        "rejoin@2.41:3:display",
      ]);
      await submitted;
      expect(readOrder.filter((step) => step === "presented")).toHaveLength(1);

      // Every display cadence gets the same 240 solver ticks per second,
      // including refresh rates with non-integral or sub-tick intervals.
      const durations: number[] = [];
      let heading = 0;
      const clockFigure = {
        ...makeMockFig("clock", false),
        shape: sharedMaleShape,
        group: new THREE.Group(),
        stepMotion: (_r: unknown, _m: unknown, _t: number, dt: number, yaw: number) => {
          durations.push(dt);
          heading = yaw;
        },
      };
      Object.assign(fakeStudio, {
        shown: ["clock"],
        figures: new Map([["clock", clockFigure]]),
        pose: "front",
      });
      for (const hz of [15, 30, 45, 59.94, 60, 90, 120, 144, 165, 240, 360]) {
        Object.assign(fakeStudio, { last: 0, motionTime: 0, motionAccum: 0 });
        durations.length = 0;
        orbit.turnTo(0, false);
        orbit.rotate(Math.PI / 2, 0);
        const frames = Math.ceil(hz);
        for (let frame = 1; frame <= frames; frame++) {
          studio.tick(Math.min(1000, (1000 * frame) / hz));
          await submitted;
        }
        expect(durations.reduce((n, dt) => n + motionSubsteps(dt), 0)).toBe(240);
        expect(durations.every((dt) => dt === motionSubsteps(dt) / 240 && dt <= 1 / 45)).toBe(true);
        expect(fakeStudio.motionTime).toBeCloseTo(1, 9);
        expect(fakeStudio.motionAccum).toBeCloseTo(0, 9);
        expect(heading).toBeCloseTo(Math.PI / 2, 5);
      }
      // Automatic travel stops on preference changes. An explicit clip
      // still advances without restarting when the preference changes.
      studio.setMotion("idle", true);
      expect(fakeStudio).toMatchObject({ motion: "relaxedIdle", motionPrimed: false });
      studio.setMotion("walk", true);
      studio.tick(1016);
      await submitted;
      studio.setMotion("walk", false);
      expect(fakeStudio.motion).toBe("walk");
      expect(fakeStudio.motionTime).toBeGreaterThan(0);
      studio.setMotion("idle", false);
      expect(fakeStudio).toMatchObject({ motion: "idle", motionTime: 0 });
    } finally {
      Object.defineProperty(globalThis, "document", { value: prevDoc, configurable: true });
      Object.defineProperty(globalThis, "devicePixelRatio", { value: prevDpr, configurable: true });
      Object.defineProperty(globalThis, "requestAnimationFrame", {
        value: prevRaf,
        configurable: true,
      });
    }
    // Verify Studio.look("face") uses the exact same `free` inset as `setViewOffset` so wrapped touch bars never clip the crown.
    const maleShape = sharedMaleShape;
    const subject = (x: number) => ({ shape: maleShape, group: { position: { x } }, half: 0.45 });
    Object.assign(canvas, { clientWidth: 375, clientHeight: 384 });
    Object.assign(fakeStudio, {
      pose: "turned",
      posed: () => undefined,
      shown: ["m"],
      figures: new Map([["m", subject(0)]]),
      bar: 182,
      motionPrimed: true,
    });
    const viewer = fakeStudio as Pick<Studio, "look" | "setMotion">;
    viewer.look("face", false);
    orbit.update(0);
    expect(orbit.yaw).toBeCloseTo(-0.3);
    expect(fakeStudio.motionPrimed).toBe(false);
    camera.setViewOffset(375, 384, 0, 182 / 2, 375, 384);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    let minYpx = Infinity;
    const p3 = new THREE.Vector3();
    for (let i = 0; i < engine.model.skinCount; i++) {
      p3.set(maleShape.skin[4 * i]!, maleShape.skin[4 * i + 1]!, maleShape.skin[4 * i + 2]!)
        .applyAxisAngle(THREE.Object3D.DEFAULT_UP, orbit.yaw)
        .project(camera);
      const py = (1 - p3.y) * 0.5 * 384;
      if (py < minYpx) minYpx = py;
    }
    expect(minYpx).toBeGreaterThan(15);

    // Wrapped controls leave only 202 px for the full upright figure, including tall hair.
    viewer.setMotion("standing", true);
    orbit.update(0);
    camera.updateMatrixWorld();
    const height = maleShape.height / 100;
    const projectY = (y: number) => (1 - p3.set(0, y, 0).project(camera).y) * (384 / 2);
    expect(projectY(1.05 * height)).toBeGreaterThan(3);
    expect(projectY(0)).toBeLessThan(384 - 182);
    viewer.setMotion("walk", true);

    // On a phone, Face should fill the width with both heads, not two whole strides.
    Object.assign(canvas, { clientWidth: 390, clientHeight: 800 });
    Object.assign(fakeStudio, {
      shown: ["left", "right"],
      figures: new Map([
        ["left", subject(-0.5)],
        ["right", subject(0.5)],
      ]),
    });
    viewer.look("face", false);
    orbit.update(0);
    camera.setViewOffset(390, 800, 0, 182 / 2, 390, 800);
    camera.updateMatrixWorld();
    const projectX = (x: number) => p3.set(x, orbit.goal.y, 0).project(camera).x * (390 / 2);
    const distance = orbit.goal.distance;
    for (const x of [-0.5, 0.5]) {
      expect(projectX(x + 0.08) - projectX(x - 0.08)).toBeGreaterThan(42);
      expect(Math.abs(projectX(x + Math.sign(x) * 0.1))).toBeLessThan(390 / 2);
    }

    // Both heads can move 6 cm outwards at once. Keep the hair inside
    // the frame and give the space back when the motion changes.
    viewer.setMotion("standing", true);
    viewer.look("face", false);
    orbit.update(0);
    camera.updateMatrixWorld();
    for (const x of [-0.56, 0.56]) {
      expect(Math.abs(projectX(x + Math.sign(x) * 0.11))).toBeLessThan(390 / 2);
      expect(projectX(x + 0.08) - projectX(x - 0.08)).toBeGreaterThan(40);
    }
    viewer.setMotion("walk", true);
    expect(orbit.goal.distance).toBeCloseTo(distance, 5);
  });
});
