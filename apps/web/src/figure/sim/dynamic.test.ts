import { applyUserOverrides, figureSpecDataSchema } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import { Anatomy } from "../body/anatomy.ts";
import { smooth, volume } from "../body/model.ts";
import {
  expressionAt,
  forwardLoad,
  IDLE_SECONDS,
  idleStyle,
  sampleMotion,
  windAt,
} from "../body/motion.ts";
import { correctiveOffset, type PoseFrame, Poser } from "../body/pose.ts";
import { atOnce } from "../body/work.ts";
import { bareFootMesh } from "../render/feet.ts";
import { createSpring, stepSpring3 } from "../render/figure.ts";
import { Orbit } from "../render/orbit.ts";
import { Studio } from "../render/studio.ts";
import { retractBareFeet } from "../render/surface.ts";
import { shippedModel, specOf } from "../testing.ts";
import { resolvePatches } from "./contact.ts";
import {
  coloredCageOf,
  DynamicTissueCpu,
  invertRigidMat4,
  motionSubsteps,
  unskinStandingPoints,
} from "./dynamic.ts";
import { Engine, type Shape } from "./engine.ts";
import { PelvicTissue, pelvicAnchors } from "./pelvic.ts";
import { LAYERS } from "./tissue.ts";

const neutral: PoseFrame = {
  rotations: new Map(),
  rootOffset: [0, 0, 0],
  blink: 0.13,
  breath: 0,
  gazeYaw: 0,
  gazePitch: 0,
};

let engine: Engine;
let sharedCurvyShape: Shape;
let sharedMaleShape: Shape;
const curvySpec = {
  ...specOf({
    age: "30",
    height: "168cm",
    weight: "74kg",
    build: "curvy",
    breasts: "EU 75E, relaxed",
  }),
  statedAdult: true,
};
beforeAll(() => {
  engine = new Engine(shippedModel());
  sharedCurvyShape = atOnce(engine.build(curvySpec));
  sharedMaleShape = atOnce(
    engine.build(specOf({ gender: "male", age: "30", height: "176cm", weight: "76kg" })),
  );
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

  it("pairs opposing skin and lower folds symmetrically without repelling adjacent or resting tissue", () => {
    const { rig } = sharedCurvyShape;
    const { patches, settledCage, overhang } = rig;
    const { model } = engine;
    const { baseNodes: n, fibreNodes } = coloredCageOf(model);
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
  });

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

  it("keeps the shoulder fold open in the lean and releases both hip layers after the hand lifts", () => {
    const { model } = engine;
    const { rig } = sharedCurvyShape;
    const style = idleStyle(curvySpec, model, rig);
    const idle = (t: number) => sampleMotion("idle", t, 0, rig.legLength, style);
    const live = new DynamicTissueCpu(model, rig);
    const n = live.colored.baseNodes;
    // The thin fold at the front of the shoulder used to turn inside
    // out as the arms followed the hip through the first shoulder roll.
    live.rebase(idle(3.95));
    for (let f = 1; f <= 51; f++) {
      live.step(idle(3.95 + f / 60), 1 / 60);
      expect(live.volumeStats().minJ).toBeGreaterThan(0);
    }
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
    live.rebase(idle(12));
    control.rebase(idle(12));
    let surface = 0,
      deep = 0,
      opposite = 0,
      released = 0;
    for (let f = 1; f <= 75; f++) {
      const frame = idle(12 + f / 30);
      const pose = live.step(frame, 1 / 30);
      control.step(frame, 1 / 30);
      const m = invertRigidMat4(pose.boneMatrices, hips);
      for (const i of sites) {
        const left = model.template[3 * model.cage.nodes[i]!]! > 0;
        for (const layer of [1, 2]) {
          const j = 3 * (layer * n + i);
          const x = live.x[j]! - control.x[j]!,
            y = live.x[j + 1]! - control.x[j + 1]!,
            z = live.x[j + 2]! - control.x[j + 2]!;
          // Project inwards from the rear flank in the rotating pelvis frame.
          const inward =
            -0.8 * (m[0]! * x + m[4]! * y + m[8]! * z) + 0.6 * (m[2]! * x + m[6]! * y + m[10]! * z);
          if (!left) opposite = Math.max(opposite, Math.hypot(x, y, z));
          else if (f >= 72) released = Math.max(released, Math.hypot(x, y, z));
          else if (layer === 2) surface = Math.max(surface, inward);
          else deep = Math.max(deep, inward);
        }
      }
    }
    expect(surface).toBeGreaterThan(0.003);
    expect(surface).toBeLessThan(0.016);
    expect(deep).toBeGreaterThan(0.001);
    expect(deep).toBeLessThan(surface);
    expect(opposite).toBeLessThan(0.0002);
    expect(released).toBeLessThan(0.00025);
  }, 30_000);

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

  it("limits the integration interval on long display frames", () => {
    expect([240, 120, 90, 60, 45, 30].map((hz) => motionSubsteps(1 / hz))).toEqual([
      1, 2, 3, 4, 5, 8,
    ]);
    for (let hz = 30; hz <= 240; hz++)
      expect(1 / (hz * motionSubsteps(1 / hz))).toBeLessThanOrEqual(0.0045);
  });

  it.each([
    [31, 149, 121, 1587, "conical", "round"],
    [90, 145, 32, 1600, "relaxed", "square"],
    [18, 145, 32, 80, "teardrop", "flat"],
    [18, 205, 225, 80, "round", "bubble"],
    [30, 145, 115, 1500, "athletic", "saggy"],
    [30, 145, 115, 1500, "closeSet", "bubble"],
    [90, 145, 32, 1600, "sideSet", "athletic"],
    [28, 168, 60, 5000, "teardrop", "round"],
    [28, 168, 60, 100_000, "round", "round"],
    [28, 168, 60, 1_000_000, "teardrop", "round"],
    [90, 155, 95, 1600, "athletic", "saggy"],
    [90, 155, 95, 1600, "round", "bubble"],
    [90, 155, 95, 1600, "conical", "round"],
    [90, 155, 95, 1600, "sideSet", "athletic"],
  ] as const)(
    "keeps breast and gluteal cells oriented through seeks, bending and walking at age %i, %i cm, %i kg, %i ml (%s, %s)",
    (age, height, weight, breast, breastShape, buttShape) => {
      const { model } = engine;
      const {
        seed,
        facts: _facts,
        ...initial
      } = specOf({
        height: "168cm",
        weight: "74kg",
        breasts: "EU 75E, teardrop",
        ass: "pear-shaped butt",
      });
      const base = figureSpecDataSchema.parse(initial);
      const { tetNodes, tetCount, baseNodes } = coloredCageOf(model);
      const { spec } = applyUserOverrides(base, [], { intimate: { breastShape, buttShape } });
      spec.intimate.breasts.asymmetry = 0.018;
      const shape = atOnce(engine.build({ ...spec, seed, age, height, weight, breast }));
      const dyn = new DynamicTissueCpu(model, shape.rig);
      const region = model.cage.nodes.map((v) => {
        const i = 3 * v;
        const x = Math.abs(model.template[i]!),
          y = model.template[i + 1]!,
          z = model.template[i + 2]!;
        if (shape.traits[4 * v + 2]! > 0) return 1;
        return y > 0.72 && y < 0.975 && x < 0.18 && z < -0.035 ? 2 : 0;
      });
      const cells: number[] = [];
      let covered = 0;
      for (let e = 0; e < tetCount; e++) {
        if (dyn.rig.tetMat[e * 4]! <= 0) continue;
        let mask = 0;
        for (let k = 0; k < 4; k++) mask |= region[tetNodes[4 * e + k]! % baseNodes]!;
        if (mask) cells.push(e);
        covered |= mask;
      }
      expect(covered).toBe(3);
      const check = () => {
        let min = Infinity;
        for (const e of cells) min = Math.min(min, tetJOf(dyn, e));
        expect(min).toBeGreaterThan(0);
      };
      const load = forwardLoad(model, shape.rig, weight);
      for (const [motion, start, count, hz] of [
        ["bend", 1.33, 6, 60],
        // The arm can pinch the lateral fold as it returns from a deep bend,
        // well after the first few frames of a seek.
        ["bend", 2.3, breastShape === "sideSet" ? 60 : 6, 60],
        ["bend", 2.3, 6, 45],
        ["bend", 2.3, 6, 30],
        ["walk", 0, 72, 60],
        // A rotating contact patch must not drag the attachment along
        // with the much larger sideways travel at the free pole.
        ...(breast >= 100_000 ? [["turn", 0.5, 6, 30] as const] : []),
        // The deep attachment can buckle as the arm swings forward.
        // Seeking directly to the bent pose skips that loading history.
        ...(breastShape === "conical" ? [["bend", 0, 120, 60] as const] : []),
      ] as const) {
        const pose = (step: number) =>
          sampleMotion(motion, start + step / hz, 0, shape.rig.legLength, "relaxed", load);
        const startPose = dyn.rebase(pose(0));
        check();
        if (motion === "bend" && breast === 100_000) {
          // A forward reach can put the elbow inside a wide overhang
          // while all the cells remain positively oriented.
          const point = new THREE.Vector3();
          for (const name of ["left_elbow", "right_elbow"]) {
            const elbow = new THREE.Vector3().fromArray(
              startPose.worldJoints,
              3 * model.jointNames.indexOf(name),
            );
            let clearance = Infinity;
            for (let i = 0; i < baseNodes; i++) {
              if (!shape.rig.overhang[i]) continue;
              point.fromArray(dyn.x, 3 * (2 * baseNodes + i));
              clearance = Math.min(clearance, elbow.distanceTo(point));
            }
            expect(clearance).toBeGreaterThan(shape.rig.radii.arm);
          }
        }
        for (let step = 1; step <= count; step++) {
          dyn.step(pose(step), 1 / hz);
          check();
        }
      }
    },
    30_000,
  );

  it("keeps the loaded lower fold open as Idle twists the ribs away from the hips", () => {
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
    const style = idleStyle(spec, model, rig);
    const load = forwardLoad(model, rig, spec.weight);
    const pose = (i: number) => sampleMotion("idle", 14.55 + i / 48, 0, rig.legLength, style, load);
    dyn.rebase(pose(0));
    for (let i = 1; i <= 8; i++) {
      dyn.step(pose(i), 1 / 48);
      expect(dyn.volumeStats().minJ).toBeGreaterThan(0);
    }
  });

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

  it("closes Idle through the eyes, breath and fingers and keeps the supporting foot planted", () => {
    const { model } = engine;
    const { rig } = sharedCurvyShape;
    const poser = new Poser(model);
    const style = idleStyle(curvySpec, model, rig);
    // An age fact alone is insufficient without the current sheet.
    expect(idleStyle(specOf({ age: "30" }), model, rig)).toBe("relaxed");
    expect(idleStyle({ ...curvySpec, male: 1 }, model, sharedMaleShape.rig)).toBe("relaxed");
    const evaluate = (frame: PoseFrame) =>
      poser.evaluate(
        rig.joints,
        rig.standingQuats,
        frame,
        rig.floorY,
        undefined,
        rig.soleLandmarks,
      );
    const channels = (t: number, phase: number) => {
      const frame = sampleMotion("idle", t, phase, rig.legLength, style);
      const pose = evaluate(frame);
      return [
        ...pose.boneMatrices,
        ...pose.drivers,
        ...expressionAt("idle", t, phase, frame.breath, frame.blink, style),
        ...windAt("idle", t).map(Math.sin),
      ];
    };
    for (const phase of [0, 1.7, 4.9]) {
      for (const t of [0, 0.8, 4.55, 11.6, 13, 16.25, 19.8]) {
        const a = channels(t, phase),
          b = channels(t + IDLE_SECONDS, phase);
        expect(Math.max(...a.map((v, i) => Math.abs(v - b[i]!)))).toBeLessThan(1e-6);
      }
      const a = channels(IDLE_SECONDS - 1 / 240, phase),
        b = channels(0, phase),
        c = channels(1 / 240, phase);
      // The incoming and outgoing velocities agree at the loop point.
      expect(Math.max(...b.map((v, i) => Math.abs(a[i]! + c[i]! - 2 * v)))).toBeLessThan(0.001);
    }
    const feet = ["left_foot", "right_foot"].map((name) => 3 * model.jointNames.indexOf(name));
    const idle = (t: number) => sampleMotion("idle", t, 0, rig.legLength, style);
    const side = evaluate(idle(13)).boneMatrices;
    expect(side[16 * model.jointNames.indexOf("hips") + 8]).toBeLessThan(-0.94);
    expect(side[16 * model.jointNames.indexOf("head") + 10]).toBeGreaterThan(0.9);
    // The player's quarter turn carries the whole gesture, including the
    // hand on the hip, and the forward stride of Walk into the new heading.
    for (const frame of [idle(13), sampleMotion("walk", 0.21, 0, rig.legLength)]) {
      const original = evaluate(frame).worldJoints;
      const turned = evaluate({ ...frame, heading: Math.PI / 2 }).worldJoints;
      for (let j = 0; j < original.length; j += 3) {
        expect(turned[j]).toBeCloseTo(original[j + 2]!, 6);
        expect(turned[j + 1]).toBeCloseTo(original[j + 1]!, 6);
        expect(turned[j + 2]).toBeCloseTo(-original[j]!, 6);
      }
    }
    let prior = idle(0),
      last = evaluate(prior).worldJoints;
    let slip = 0;
    for (let i = 1; i <= IDLE_SECONDS * 30; i++) {
      const frame = idle(i / 30);
      const now = evaluate(frame).worldJoints;
      for (const [k, j] of feet.entries()) {
        if (frame.feet![k]!.lift > 1e-8 || prior.feet![k]!.lift > 1e-8) continue;
        slip = Math.max(
          slip,
          Math.hypot(now[j]! - last[j]!, now[j + 1]! - last[j + 1]!, now[j + 2]! - last[j + 2]!),
        );
      }
      prior = frame;
      last = now;
    }
    expect(slip).toBeLessThan(0.00005);
  });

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
    const hipsIdx = engine.model.jointNames.indexOf("hips");
    let lastHeight = 0;
    let lastStep = 0;
    let peakImpulse = 0;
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
      // Changing support used to reverse a 14 mm drop in a single frame,
      // striking the entire tissue cage at every foot exchange.
      const height = pose.worldJoints[3 * hipsIdx + 1]!;
      const step = height - lastHeight;
      if (f >= 2) peakImpulse = Math.max(peakImpulse, Math.abs(step - lastStep));
      lastStep = step;
      lastHeight = height;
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
    expect(peakImpulse).toBeLessThan(0.004);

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
  }, 30_000);

  it("keeps a manually framed group member centred when an edit replaces both rigs", () => {
    const rig = (rowHalf: number) => ({
      group: { position: { x: 0 } },
      half: 0.2,
      rowHalf,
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
    (fakeStudio as { look: Studio["look"] }).look("face", false);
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

    // On a phone, Face should fill the width with both heads, not two whole strides.
    Object.assign(canvas, { clientWidth: 390, clientHeight: 800 });
    Object.assign(fakeStudio, {
      shown: ["left", "right"],
      figures: new Map([
        ["left", subject(-0.5)],
        ["right", subject(0.5)],
      ]),
    });
    (fakeStudio as { look: Studio["look"] }).look("face", false);
    orbit.update(0);
    camera.setViewOffset(390, 800, 0, 182 / 2, 390, 800);
    camera.updateMatrixWorld();
    for (const x of [-0.5, 0.5]) {
      const projectX = (dx: number) =>
        p3.set(x + dx, orbit.goal.y, 0).project(camera).x * (390 / 2);
      expect(projectX(0.08) - projectX(-0.08)).toBeGreaterThan(42);
      expect(Math.abs(projectX(Math.sign(x) * 0.1))).toBeLessThan(390 / 2);
    }
  });
});
