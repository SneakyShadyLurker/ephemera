import { applyUserOverrides, type FigureUserOverrides, figureSpecDataSchema } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { expect } from "vitest";
import { forwardLoad, sampleMotion } from "../body/motion.ts";
import { atOnce } from "../body/work.ts";
import { specOf } from "../testing.ts";
import { coloredCageOf, DynamicTissueCpu } from "./dynamic.ts";
import type { Engine } from "./engine.ts";

export const curvySpec = {
  ...specOf({
    age: "30",
    height: "168cm",
    weight: "74kg",
    build: "curvy",
    breasts: "EU 75E, relaxed",
  }),
  statedAdult: true,
};

/** The two ordinary bodies most motion tests move. */
export const curvyAndMale = (engine: Engine) => ({
  curvy: atOnce(engine.build(curvySpec)),
  male: atOnce(
    engine.build(specOf({ gender: "male", age: "30", height: "176cm", weight: "76kg" })),
  ),
});

/** The volume ratio of one cage cell; at zero or below, the cell is turned inside out. */
export const tetJOf = (d: DynamicTissueCpu, e: number): number => {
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

type Chosen = Required<NonNullable<FigureUserOverrides["intimate"]>>;

export const ORIENTED =
  "keeps breast and gluteal cells oriented through seeks, bending and walking at age %i, %i cm, %i kg, %i ml (%s, %s)";

/**
 * Seeks, bends and walks one extreme body. Its rows are shared out between two
 * test files, since each row takes seconds and a file runs on one worker.
 */
export function keepsCellsOriented(
  engine: Engine,
  { age, height, weight, breast }: { age: number; height: number; weight: number; breast: number },
  breastShape: Chosen["breastShape"],
  buttShape: Chosen["buttShape"],
) {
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
}
