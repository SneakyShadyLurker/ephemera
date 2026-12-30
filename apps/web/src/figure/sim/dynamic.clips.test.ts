import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import { Anatomy } from "../body/anatomy.ts";
import { ENSEMBLE_SECONDS } from "../body/ensemble.ts";
import { smooth, volume } from "../body/model.ts";
import {
  expressionAt,
  faceAt,
  IDLE_SECONDS,
  idleStyle,
  sampleMotion,
  windAt,
} from "../body/motion.ts";
import { correctiveOffset, type PoseFrame, Poser } from "../body/pose.ts";
import { atOnce } from "../body/work.ts";
import { bareFootMesh } from "../render/feet.ts";
import { createSpring, stepSpring3 } from "../render/figure.ts";
import { retractBareFeet } from "../render/surface.ts";
import { shippedModel, specOf } from "../testing.ts";
import {
  coloredCageOf,
  DynamicTissueCpu,
  invertRigidMat4,
  unskinStandingPoints,
} from "./dynamic.ts";
import { Engine, type Shape } from "./engine.ts";
import { curvyAndMale, curvySpec, tetJOf } from "./testing.ts";
import { LAYERS } from "./tissue.ts";

let engine: Engine;
let sharedCurvyShape: Shape;
let sharedMaleShape: Shape;
beforeAll(() => {
  engine = new Engine(shippedModel());
  ({ curvy: sharedCurvyShape, male: sharedMaleShape } = curvyAndMale(engine));
}, 30_000);

describe("dynamic volumetric soft tissue and volume-preserving articulation", () => {
  it("preserves limb volume under deep 105° knee/hip/elbow bends across curvy, male, and lean builds and exhibits momentum + fascial sliding", () => {
    const shape = sharedCurvyShape;
    const poser = new Poser(engine.model);

    // 1. Verify DQS + anatomical correctives + incompressible tissue preserves body volume in a deep 105° squat
    // across curvy, ordinary male, and lean builds (strict < 3.5% AND strictly better than uncorrected hybrid skinning).
    const anat = new Anatomy(engine.model);
    const restN = anat.normals(engine.model.template);
    // Through the middle of the upper arm the flesh should follow the
    // swinging bone, even when the fold at the shoulder follows the ribs.
    const { template: T, cage, jointNames, boneIndex } = engine.model;
    const armRing = Array.from(cage.nodes, (v, i) => ({ v, i })).filter(({ v }) => {
      if (!jointNames[boneIndex[4 * v]!]!.endsWith("_arm")) return false;
      const x = Math.abs(T[3 * v]!);
      return Math.abs((x - 0.266) * 0.7 - (T[3 * v + 1]! - 1.279) * 0.714) < 0.02;
    });
    expect(armRing.length).toBeGreaterThan(20);
    const armLag = (live: DynamicTissueCpu, skinned: Float32Array) => {
      let sum = 0;
      for (const { v, i } of armRing) {
        const k = 3 * (LAYERS * cage.nodes.length + i);
        sum += Math.hypot(
          live.x[k]! - skinned[3 * v]!,
          live.x[k + 1]! - skinned[3 * v + 1]!,
          live.x[k + 2]! - skinned[3 * v + 2]!,
        );
      }
      return sum / armRing.length;
    };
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
        targetShape.rig.ground,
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
      expect(armLag(dynSquat, squatKin)).toBeLessThan(0.015);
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
    const start = dyn.rebase(sampleMotion("walk", 0, 0, shape.rig.legLength));
    expect(armLag(dyn, poser.skinPoints(shape.rig.unposedRestSkin, start.dualQuats))).toBeLessThan(
      0.01,
    );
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

  it("closes Idle through the gaze, breath and hands and plants each step of the turn", () => {
    const { model } = engine;
    const { rig } = sharedCurvyShape;
    const poser = new Poser(model);
    const style = idleStyle(curvySpec, model, rig);
    // An age fact alone is insufficient without the current sheet.
    expect(idleStyle(specOf({ age: "30" }), model, rig)).toBe("relaxed");
    expect(idleStyle({ ...curvySpec, male: 1 }, model, sharedMaleShape.rig)).toBe("relaxed");
    const evaluate = (frame: PoseFrame) =>
      poser.evaluate(rig.joints, rig.standingQuats, frame, rig.floorY, undefined, rig.ground);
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
    const idle = (t: number) => sampleMotion("idle", t, 0, rig.legLength, style);
    const hips = 16 * model.jointNames.indexOf("hips");
    const head = 16 * model.jointNames.indexOf("head");
    // The ribs tip past 50 degrees, but the chin comes back up to face front.
    const lean = evaluate(idle(4.4)).boneMatrices;
    expect(lean[16 * model.jointNames.indexOf("spine_3") + 9]).toBeLessThan(-0.77);
    expect(lean[head + 10]).toBeGreaterThan(0.9);
    const side = evaluate(idle(11.25)).boneMatrices;
    expect(side[hips + 8]).toBeLessThan(-0.94);
    expect(side[head + 10]).toBeGreaterThan(0.9);
    const strike = idle(13.06);
    // Measure heading on the floor plane independently of pelvic tilt.
    const rear = evaluate(strike).boneMatrices;
    const x = rear[hips + 8]!,
      z = rear[hips + 10]!;
    expect(z / Math.hypot(x, z)).toBeLessThan(-0.9);
    // The player's quarter turn carries the whole gesture, including the
    // hand on the hip, and the forward stride of Walk into the new heading.
    for (const frame of [strike, sampleMotion("walk", 0.21, 0, rig.legLength)]) {
      const original = evaluate(frame).worldJoints;
      const turned = evaluate({ ...frame, heading: Math.PI / 2 }).worldJoints;
      for (let j = 0; j < original.length; j += 3) {
        expect(turned[j]).toBeCloseTo(original[j + 2]!, 6);
        expect(turned[j + 1]).toBeCloseTo(original[j + 1]!, 6);
        expect(turned[j + 2]).toBeCloseTo(-original[j]!, 6);
      }
    }
    checkSteps(idle, IDLE_SECONDS);
  });

  it("stands facing front and changes support smoothly every 30 seconds without stepping", () => {
    const { model } = engine;
    const poser = new Poser(model);
    const hip = 3 * model.jointNames.indexOf("hips");
    const feet = ["left_foot", "right_foot"].map((name) => 3 * model.jointNames.indexOf(name));
    const head = 16 * model.jointNames.indexOf("head");
    const ribs = 16 * model.jointNames.indexOf("spine_3");
    const hz = 30;
    for (const [rig, phase, style] of [
      [sharedCurvyShape.rig, 0, idleStyle(curvySpec, model, sharedCurvyShape.rig)],
      [sharedMaleShape.rig, 2.4, "relaxed"],
    ] as const) {
      const x: number[] = [];
      let first: Float32Array | undefined;
      let slip = 0;
      let facing = 1;
      let acceleration = 0;
      for (let i = 0; i <= 93 * hz; i++) {
        const frame = sampleMotion("standing", i / hz, phase, rig.legLength, style);
        const { worldJoints, boneMatrices } = poser.evaluate(
          rig.joints,
          rig.standingQuats,
          frame,
          rig.floorY,
          undefined,
          rig.ground,
        );
        first ??= worldJoints;
        for (const foot of feet) {
          for (let k = foot; k < foot + 3; k++)
            slip = Math.max(slip, Math.abs(worldJoints[k]! - first[k]!));
        }
        facing = Math.min(facing, boneMatrices[head + 10]!, boneMatrices[ribs + 10]!);
        x.push(worldJoints[hip]! * Math.sign(first[hip]!));
        if (i >= 2)
          acceleration = Math.max(
            acceleration,
            Math.abs(x[i]! - 2 * x[i - 1]! + x[i - 2]!) * hz ** 2,
          );
      }
      expect(slip).toBeLessThan(0.00005);
      expect(facing).toBeGreaterThan(Math.cos(Math.PI / 36));
      expect(acceleration).toBeLessThan(0.5);
      // Quiet sway stays on the loaded side until the next transfer.
      for (const [start, end, sign] of [
        [0, 30, 1],
        [33, 60, -1],
        [63, 90, 1],
      ] as const) {
        const hold = x.slice(start * hz, end * hz + 1).map((v) => sign * v);
        expect(Math.min(...hold)).toBeGreaterThan(0.035);
        const sway = Math.max(...hold) - Math.min(...hold);
        expect(sway).toBeGreaterThan(0.003);
        expect(sway).toBeLessThan(0.015);
        expect(Math.abs(x[(end + 1) * hz]!)).toBeLessThan(0.03);
        expect(sign * x[(end + 3) * hz]!).toBeLessThan(-0.035);
      }
    }
  });

  it("trades glances and takes turns in a group even with identical bodies and seeds", () => {
    const { model } = engine;
    const { rig } = sharedCurvyShape;
    const style = idleStyle(curvySpec, model, rig);
    const poser = new Poser(model);
    const head = 16 * model.jointNames.indexOf("head");
    const ribs = 16 * model.jointNames.indexOf("spine_3");
    const hips = 16 * model.jointNames.indexOf("hips");
    // The third dancer should enter as the first rises, even though
    // they both lead a pair. Times are seconds into the shared loop.
    for (const [index, dip, upright, strike] of [
      [0, 6, 30, 36.87],
      [1, 30, 6, 13.54],
      [2, 10, 6, 40.66],
    ] as const) {
      const part = {
        index,
        dancer: index,
        previous: index ? 0 : undefined,
        next: index === 2 ? undefined : 0,
      };
      const idle = (t: number, heading = 0) =>
        sampleMotion("idle", t, 0, rig.legLength, style, undefined, part, heading);
      const at = (t: number, heading = 0) =>
        poser.evaluate(
          rig.joints,
          rig.standingQuats,
          { ...idle(t, heading), heading },
          rig.floorY,
          undefined,
          rig.ground,
        );
      if (index < 2) {
        const toward = index ? -1 : 1;
        // Turning the figures in place never swaps their places in the row.
        for (const heading of [0, Math.PI]) {
          const glance = at(1.67, heading);
          expect(glance.boneMatrices[head + 8]! * toward).toBeGreaterThan(0.8);
        }
        // Each dancer leads once. With the neighbour behind the shoulder
        // the fingertips used to point back into the inviting dancer's hip.
        for (const angle of [0, 0.83, Math.PI - 0.83, Math.PI]) {
          const offer = at(1.67 + index * IDLE_SECONDS, -toward * angle);
          const hand = toward * Math.cos(angle) > 0 ? "left_hand" : "right_hand";
          const along = (joint: string) =>
            toward * offer.worldJoints[3 * model.jointNames.indexOf(joint)]!;
          expect(offer.boneMatrices[head + 8]! * toward).toBeGreaterThan(0.35);
          expect(along(hand)).toBeGreaterThan(0.35);
          expect(along(`${hand}_index_3`)).toBeGreaterThan(along(hand) + 0.05);
        }
        expect(Math.abs(at(1.67, -Math.PI / 2).boneMatrices[head + 10]!)).toBeLessThan(0.25);
      }
      expect(at(dip).boneMatrices[ribs + 9]).toBeLessThan(-0.74);
      expect(Math.abs(at(upright).boneMatrices[ribs + 9]!)).toBeLessThan(0.25);
      expect(at(strike).boneMatrices[hips + 10]).toBeLessThan(-0.9);
      const channels = (t: number) => [
        ...at(t).boneMatrices,
        ...faceAt("idle", t, 0, idle(t), style).expression,
      ];
      const a = channels(ENSEMBLE_SECONDS - 1 / 240),
        b = channels(0),
        c = channels(1 / 240);
      expect(Math.max(...b.map((v, i) => Math.abs(a[i]! + c[i]! - 2 * v)))).toBeLessThan(0.001);
      checkSteps(idle, ENSEMBLE_SECONDS);
    }
  });

  function checkSteps(idle: (t: number) => PoseFrame, seconds: number) {
    const { model } = engine;
    const { rig } = sharedCurvyShape;
    const poser = new Poser(model);
    const feet = ["left_foot", "right_foot"].map((name) => 3 * model.jointNames.indexOf(name));
    const head = 16 * model.jointNames.indexOf("head");
    const evaluate = (frame: PoseFrame) =>
      poser.evaluate(rig.joints, rig.standingQuats, frame, rig.floorY, undefined, rig.ground);
    let prior = idle(0),
      last = evaluate(prior).worldJoints;
    let slip = 0,
      frontal = 0;
    for (let i = 1; i <= seconds * 30; i++) {
      const frame = idle(i / 30);
      const { worldJoints: now, boneMatrices } = evaluate(frame);
      if (boneMatrices[head + 10]! > Math.cos(Math.PI / 6)) frontal++;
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
    expect(frontal / (seconds * 30)).toBeGreaterThan(2 / 3);
  }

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
        shape.rig.ground,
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

      const toes = (pose: ReturnType<Poser["evaluate"]>) =>
        Math.min(
          evalBareFootMinY(lFootGeo, pose, jLF, jLT, invLF, invLT, lPivot),
          evalBareFootMinY(rFootGeo, pose, jRF, jRT, invRF, invRT, rPivot),
        );
      // When the ankles relax face down, the top of a toe can land first.
      const prone = poser.evaluate(
        shape.rig.joints,
        shape.rig.standingQuats,
        {
          rotations: new Map([["hips", [Math.PI / 2, 0, 0]]]),
          rootOffset: [0, 0, 0],
          breath: 0,
          blink: 0,
          gazeYaw: 0,
          gazePitch: 0,
        },
        shape.rig.floorY,
        undefined,
        shape.rig.ground,
      );
      expect(toes(prone)).toBeGreaterThan(-0.001);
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
            shape.rig.ground,
          );
          const skinned = poser.skinPoints(unposedBare3, pose.dualQuats);
          let skinMinY = Infinity;
          for (const v of footSkinVerts) {
            const py = skinned[3 * v + 1]!;
            if (py < skinMinY) skinMinY = py;
          }
          const minY = Math.min(skinMinY, toes(pose));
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
        femaleShape.rig.ground,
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
        maleShape.rig.ground,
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
});
