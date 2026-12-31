import type { FigureSpec } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import { ENSEMBLE_SECONDS } from "../body/ensemble.ts";
import { forwardLoad, IDLE_SECONDS, idleStyle, sampleMotion } from "../body/motion.ts";
import { type PoseFrame, Poser } from "../body/pose.ts";
import { CURVY, MAN, shippedModel, specOf, wardrobe } from "../testing.ts";
import { type ColorBatch, coloredCageOf, DynamicTissueCpu } from "./dynamic.ts";
import { Engine, type Shape } from "./engine.ts";
import { PelvicTissue } from "./pelvic.ts";
import { LAYERS } from "./tissue.ts";

/*
 * The page moves a body on the graphics chip (render/dynamics.ts). Here the
 * same equations run on the processor, on as few frames as show each effect.
 */

const neutral: PoseFrame = {
  rotations: new Map(),
  rootOffset: [0, 0, 0],
  blink: 0.13,
  breath: 0,
  gazeYaw: 0,
  gazePitch: 0,
};
const dancer = { ...CURVY, statedAdult: true };

let engine: Engine;
let body: (spec: FigureSpec) => Shape;
beforeAll(() => {
  engine = new Engine(shippedModel());
  body = wardrobe(engine);
});

const alive = (shape: Shape) => new DynamicTissueCpu(engine.model, shape.rig);
const poseOf = ({ rig }: Shape, frame: PoseFrame | null) =>
  new Poser(engine.model).evaluate(
    rig.joints,
    rig.standingQuats,
    frame,
    rig.floorY,
    undefined,
    rig.ground,
  );
const joint = (name: string) => engine.model.jointNames.indexOf(name);
/** A cage node's place on the template. */
const placeOf = (i: number) => {
  const v = 3 * engine.model.cage.nodes[i]!;
  return Array.from(engine.model.template.subarray(v, v + 3)) as [number, number, number];
};

/** The volume of the cage's cells beside their own at rest; zero or below is turned inside out. */
function cellVolumes({ colored, rig, x }: DynamicTissueCpu, include?: Uint8Array) {
  const edges = new THREE.Matrix3();
  const rest = new THREE.Matrix3();
  const at = (e: number, corner: number, axis: number) =>
    x[3 * colored.tetNodes[4 * e + corner]! + axis]! - x[3 * colored.tetNodes[4 * e]! + axis]!;
  let least = Infinity,
    sum = 0,
    count = 0,
    inverted = 0;
  for (let e = 0; e < colored.tetCount; e++) {
    if (!(rig.tetMat[4 * e]! > 0) || (include && !include[e])) continue;
    edges.set(
      at(e, 1, 0),
      at(e, 2, 0),
      at(e, 3, 0),
      at(e, 1, 1),
      at(e, 2, 1),
      at(e, 3, 1),
      at(e, 1, 2),
      at(e, 2, 2),
      at(e, 3, 2),
    );
    const ratio = edges.determinant() * rest.fromArray(rig.tetInvRest, 9 * e).determinant();
    least = Math.min(least, ratio);
    sum += ratio;
    count++;
    if (ratio <= 0) inverted++;
  }
  return { least, mean: sum / count, inverted: inverted / count };
}

describe("moving soft tissue", () => {
  it("solves no two neighbours in one batch, and every cell and fibre once", () => {
    const colored = coloredCageOf(engine.model);
    const conflicts = (
      batches: readonly ColorBatch[],
      order: Uint32Array,
      touched: (at: number) => ArrayLike<number>,
    ) => {
      const last = new Int32Array(colored.nodeCount).fill(-1);
      const once = new Uint8Array(order.length);
      let bad = 0,
        next = 0;
      batches.forEach(({ offset, count }, batch) => {
        if (offset !== next) bad++;
        next += count;
        for (let i = offset; i < next; i++) {
          const own = order[i]!;
          bad += once[own]!;
          once[own] = 1;
          for (const node of Array.from(touched(i))) {
            if (last[node] === batch) bad++;
            last[node] = batch;
          }
        }
      });
      return bad + Math.abs(next - order.length);
    };
    const { tetNodes, fibreNodes, nodeColorOrder, baseNodes } = colored;
    expect(
      conflicts(colored.tetBatches, colored.tetOrder, (i) => tetNodes.subarray(4 * i, 4 * i + 4)),
    ).toBe(0);
    expect(
      conflicts(colored.fibreBatches, colored.fibreOrder, (i) =>
        fibreNodes.subarray(2 * i, 2 * i + 2),
      ),
    ).toBe(0);
    // A node's own batch may hold nobody else of its column.
    expect(
      conflicts(colored.nodeColorBatches, nodeColorOrder, (i) => [nodeColorOrder[i]! % baseNodes]),
    ).toBe(0);
  });

  it("starts in the settled shape and stays in it", () => {
    const shape = body(CURVY);
    const live = alive(shape);
    live.rebase(null);
    const skin = live.x.subarray(3 * LAYERS * live.colored.baseNodes);
    const settled = shape.rig.settledCage.subarray(3 * LAYERS * live.colored.baseNodes);
    const offsets = (other: Float32Array) => skin.map((v, i) => Math.abs(v - other[i]!));
    let before = skin.slice();
    for (let frame = 0; frame < 24; frame++) {
      before = skin.slice();
      live.step(null, 1 / 60);
    }
    const drift = offsets(settled);
    expect(Math.sqrt(drift.reduce((sum, v) => sum + v * v, 0) / drift.length)).toBeLessThan(0.001);
    expect(Math.max(...offsets(before))).toBeLessThan(0.0001);
    expect(cellVolumes(live).inverted).toBe(0);
  });

  it("takes a new clip up as if it had just begun", () => {
    const shape = body(MAN);
    const idle = sampleMotion("idle", 0, 0, shape.rig.legLength);
    const turned = alive(shape);
    for (let f = 1; f <= 10; f++)
      turned.step(sampleMotion("turn", f / 30, 0, shape.rig.legLength), 1 / 30);
    const fresh = alive(shape);
    for (const live of [turned, fresh]) {
      live.rebase(idle);
      live.step(idle, 1 / 60);
    }
    expect(Math.max(...turned.x.map((v, i) => Math.abs(v - fresh.x[i]!)))).toBeLessThan(0.002);
  });

  it("keeps its volume through a deep squat, without popping between frames", () => {
    const { rig } = body(CURVY);
    const live = alive(body(CURVY));
    const bend = (time: number) => sampleMotion("bend", time, 0, rig.legLength);
    live.rebase(bend(1.8));
    let jump = 0;
    for (let f = 1; f <= 36; f++) {
      const before = live.borderTarget.map((v, i) => v - live.kinRaw[i]!);
      live.step(bend(1.8 + f / 60), 1 / 60);
      for (let i = 0; i < before.length; i++)
        jump = Math.max(jump, Math.abs(live.borderTarget[i]! - live.kinRaw[i]! - before[i]!));
    }
    expect(jump).toBeLessThan(0.0045);
    const { mean, inverted } = cellVolumes(live);
    expect(Math.abs(mean - 1)).toBeLessThan(0.06);
    expect(inverted).toBeLessThan(0.004);
  });

  // The three that strain the cells most differently: a deep heavy attachment, thin old
  // tissue pinched by the arm, and a chest wider than the body.
  it.each([
    [31, 149, 121, 1587, "conical", "round", [["bend", 0, 45, 30]]],
    [
      90,
      145,
      32,
      1600,
      "side-set",
      "athletic",
      [
        ["bend", 2.3, 30, 30],
        ["walk", 0, 18, 30],
      ],
    ],
    [28, 168, 60, 100_000, "round", "round", [["turn", 0.5, 12, 30]]],
  ] as const)(
    "turns no breast or gluteal cell inside out at age %i, %i cm, %i kg, %i ml",
    (age, height, weight, breast, breasts, ass, clips) => {
      const spec = specOf({ breasts: `${breasts} breasts`, ass: `${ass} butt` });
      spec.intimate.breasts.asymmetry = 0.018;
      const shape = body({ ...spec, age, height, weight, breast });
      const live = alive(shape);
      const { baseNodes, tetCount, tetNodes } = live.colored;
      const soft = engine.model.cage.nodes.map((v, i) => {
        const [x, y, z] = placeOf(i);
        const seat = y > 0.72 && y < 0.975 && Math.abs(x) < 0.18 && z < -0.035;
        return Number(seat || shape.traits[4 * v + 2]! > 0);
      });
      const cells = Uint8Array.from({ length: tetCount }, (_, e) =>
        Math.max(...[0, 1, 2, 3].map((k) => soft[tetNodes[4 * e + k]! % baseNodes]!)),
      );
      const load = forwardLoad(engine.model, shape.rig, weight);
      for (const [motion, start, steps, hz] of clips) {
        const at = (step: number) =>
          sampleMotion(motion, start + step / hz, 0, shape.rig.legLength, "relaxed", load);
        live.rebase(at(0));
        for (let step = 0; step <= steps; step++) {
          if (step) live.step(at(step), 1 / hz);
          expect(cellVolumes(live, cells).least, `${motion} ${step}`).toBeGreaterThan(0);
        }
      }
    },
  );

  it.each([
    ["on the back", -90, 0],
    ["on the side", 0, 90],
  ])("rests on the floor lying %s, without passing through it", (_, hip, roll) => {
    const live = alive(body(CURVY));
    const turn = [(hip * Math.PI) / 180, 0, (roll * Math.PI) / 180] as const;
    const lying = { ...neutral, rotations: new Map([["hips", turn]]) };
    live.rebase(lying);
    for (let step = 0; step < 10; step++) live.step(lying, 1 / 60);
    let lowest = Infinity;
    for (let i = 3 * LAYERS * live.colored.baseNodes + 1; i < live.x.length; i += 3)
      lowest = Math.min(lowest, live.x[i]!);
    expect(Math.abs(lowest)).toBeLessThan(0.001);
    expect(cellVolumes(live).inverted).toBeLessThan(0.002);
  });

  it("carries a blow to one cheek into the depth, swings back and settles", () => {
    const live = alive(body(CURVY));
    const control = alive(body(CURVY));
    const n = live.colored.baseNodes;
    const mass = live.rig.nodeInvMass;
    const patch: { i: number; share: number }[] = [];
    for (let i = 0; i < n; i++) {
      const [x, y, z] = placeOf(i);
      const r2 = ((x - 0.091) / 0.064) ** 2 + ((y - 0.835) / 0.067) ** 2;
      if (r2 < 1 && z < -0.07 && mass[2 * n + i]) patch.push({ i, share: (1 - r2) ** 2 });
    }
    const area = patch.reduce((sum, { share }) => sum + share, 0);
    // 0.026 N·s, all of it on the outer layer.
    for (const { i, share } of patch)
      live.v[3 * (2 * n + i) + 2]! += ((0.026 * share) / area) * mass[2 * n + i]!;
    const shift = (layer: number) =>
      patch.reduce((sum, { i, share }) => {
        const k = 3 * (layer * n + i) + 2;
        return sum + (share / area) * (live.x[k]! - control.x[k]!);
      }, 0);
    const traces: [number[], number[]] = [[], []];
    for (let f = 0; f < 25; f++) {
      live.step(null, 1 / 60);
      control.step(null, 1 / 60);
      traces[0].push(shift(2));
      traces[1].push(shift(1));
    }
    const [surface, deep] = traces;
    expect(deep[0]).toBeGreaterThan(0.0001);
    expect(surface[0]).toBeGreaterThan(deep[0]!);
    for (const trace of traces) {
      expect(Math.min(...trace.slice(1, 8))).toBeLessThan(-0.00002);
      expect(Math.max(...trace.slice(-5).map(Math.abs))).toBeLessThan(0.00001);
    }
  });

  it("gives way under the palm in Idle, on the struck side alone", () => {
    const { rig } = body(CURVY);
    const load = forwardLoad(engine.model, rig, CURVY.weight);
    const style = idleStyle(dancer, engine.model, rig, load);
    const live = alive(body(CURVY));
    const n = live.colored.baseNodes;
    // The same turn and the same other contacts, with no pressure from the hand.
    const control = new DynamicTissueCpu(engine.model, { ...rig, palmRate: new Float32Array(n) });
    const pose = (t: number) => sampleMotion("idle", t, 0, rig.legLength, style, load);
    let struck = 0,
      other = 0;
    for (const one of [live, control]) one.rebase(pose(12.8));
    for (let f = 1; f <= 12; f++) {
      for (const one of [live, control]) one.step(pose(12.8 + f / 30), 1 / 30);
      for (let i = 0; i < n; i++) {
        const [x, y, z] = placeOf(i);
        if (Math.abs(x) < 0.06 || y < 0.73 || y > 0.93 || z > 0) continue;
        const k = 3 * (2 * n + i);
        const moved = Math.hypot(...[0, 1, 2].map((j) => live.x[k + j]! - control.x[k + j]!));
        if (x > 0) struck = Math.max(struck, moved);
        else other = Math.max(other, moved);
      }
    }
    expect(struck).toBeGreaterThan(0.003);
    expect(struck).toBeLessThan(0.02);
    expect(other).toBeLessThan(0.0002);
  });

  it("keeps each side of the chest and the seat off the midline", () => {
    const { rig } = body(CURVY);
    const medial = rig.medial.slice();
    const live = new DynamicTissueCpu(engine.model, { ...rig, medial });
    const n = live.colored.baseNodes;
    for (const chest of [false, true]) {
      // The left column closest to the middle. Move its limit a millimetre into it.
      let node = -1;
      const across = (i: number) => rig.settledCage[3 * (LAYERS * n + i)]!;
      for (let i = 0; i < n; i++) {
        if (engine.model.cage.border[i] || !!rig.overhang[i] !== chest || rig.medial[i]! <= 0)
          continue;
        if (node < 0 || across(i) < across(node)) node = i;
      }
      const stepped = (limit: number) => {
        medial.set(rig.medial);
        medial[node] = limit;
        live.rebase(null);
        live.step(null, 1 / 240);
        return live.x[3 * (LAYERS * n + node)]!;
      };
      const free = stepped(rig.medial[node]!);
      expect(stepped(across(node) + 0.001) - free).toBeGreaterThan(0.0005);
    }
  });

  it("keeps the pelvic tissue's volume under gravity and pressure, and forgets on a seek", () => {
    const origin = new THREE.Vector3(0, 0.78, 0.06);
    const tissue = new PelvicTissue(origin, [0.02, 0.02], 1, 1, 1);
    const rest = new THREE.Matrix4();
    const bent = new THREE.Matrix4().makeRotationX(Math.PI / 2);
    const squeezed = [-0.012, 0.012].map((x) => new THREE.Matrix4().makeTranslation(x, 0, 0));
    for (const [hips, left, right] of [
      [bent, bent, bent],
      [rest, squeezed[0]!, squeezed[1]!],
    ] as const) {
      for (let i = 0; i < 30; i++) tissue.step(hips, left, right, 1 / 60, i === 0, 0);
      expect(tissue.local.equals(rest)).toBe(false);
      expect(tissue.local.determinant()).toBeCloseTo(1, 10);
      expect(origin.clone().applyMatrix4(tissue.local).distanceTo(origin)).toBeLessThan(0.003);
    }
    tissue.step(rest, rest, rest, 1 / 60, true, 0);
    expect(tissue.local.equals(rest)).toBe(true);
  });
});

describe("the clips", () => {
  /** The largest change of speed over a frame around `time`, over all bones. */
  const kink = (shape: Shape, idle: (t: number) => PoseFrame, seconds: number) => {
    const [a, b, c] = [seconds - 1 / 240, 0, 1 / 240].map(
      (t) => poseOf(shape, idle(t)).boneMatrices,
    ) as [Float32Array, Float32Array, Float32Array];
    return Math.max(...b.map((v, i) => Math.abs(a[i]! + c[i]! - 2 * v)));
  };
  /** How far a planted foot slides, in metres. */
  const slip = (shape: Shape, idle: (t: number) => PoseFrame, seconds: number) => {
    const feet = [joint("left_foot"), joint("right_foot")];
    let most = 0;
    let prior = idle(0);
    let last = poseOf(shape, prior).worldJoints;
    for (let i = 1; i <= seconds * 15; i++) {
      const frame = idle(i / 15);
      const now = poseOf(shape, frame).worldJoints;
      feet.forEach((foot, k) => {
        if ((frame.feet?.[k]?.lift ?? 0) > 1e-8 || (prior.feet?.[k]?.lift ?? 0) > 1e-8) return;
        for (let j = 3 * foot; j < 3 * foot + 3; j++)
          most = Math.max(most, Math.abs(now[j]! - last[j]!));
      });
      prior = frame;
      last = now;
    }
    return most;
  };

  it.each(["alone", "beside another"])(
    "Idle loops without a jump and plants its steps, %s",
    (where) => {
      const shape = body(CURVY);
      const { rig } = shape;
      const style = idleStyle(dancer, engine.model, rig);
      const part =
        where === "alone" ? undefined : { index: 1, dancer: 1, previous: 0, next: undefined };
      const idle = (t: number) => sampleMotion("idle", t, 0, rig.legLength, style, undefined, part);
      const seconds = part ? ENSEMBLE_SECONDS : IDLE_SECONDS;
      expect(kink(shape, idle, seconds)).toBeLessThan(0.001);
      expect(slip(shape, idle, seconds)).toBeLessThan(0.00005);
      // Without a stated adult age, and for a man, it stays with the quiet style.
      expect(idleStyle(CURVY, engine.model, rig)).toBe("relaxed");
      expect(idleStyle({ ...dancer, male: 1 }, engine.model, rig)).toBe("relaxed");
    },
  );

  it("Standing changes its weight from leg to leg without a step", () => {
    const shape = body(CURVY);
    const standing = (t: number) => sampleMotion("standing", t, 0, shape.rig.legLength, "relaxed");
    expect(slip(shape, standing, 60)).toBeLessThan(0.00005);
    const hips = 3 * joint("hips");
    const side = (t: number) => Math.sign(poseOf(shape, standing(t)).worldJoints[hips]!);
    expect(side(15)).toBe(-side(45));
  });

  it("Walk and Bend keep the feet on the floor, and turn as a whole", () => {
    for (const spec of [CURVY, specOf({ height: "195cm", weight: "105kg" }, "male")]) {
      const shape = body(spec);
      const { rig } = shape;
      const poser = new Poser(engine.model);
      const soles = Array.from({ length: engine.model.skinCount }, (_, v) => v).filter(
        (v) => engine.model.template[3 * v + 1]! < 0.12,
      );
      for (const [motion, seconds] of [
        ["walk", 1.1],
        ["bend", 4.8],
      ] as const)
        for (let k = 0; k <= 16; k++) {
          const frame = sampleMotion(motion, (k / 16) * seconds, 0, rig.legLength);
          const pose = poseOf(shape, frame);
          const skin = poser.skinPoints(rig.unposedRestSkin, pose.dualQuats);
          const lowest = Math.min(...soles.map((v) => skin[3 * v + 1]!));
          expect(Math.abs(lowest), `${motion} ${k}`).toBeLessThan(0.0045);
          const turned = poseOf(shape, { ...frame, heading: Math.PI / 2 }).worldJoints;
          expect(turned[0]).toBeCloseTo(pose.worldJoints[2]!, 6);
        }
    }
  });

  it("Walk hands the weight over without a knock", () => {
    const shape = body(CURVY);
    const hips = 3 * joint("hips") + 1;
    const heights = Array.from(
      { length: 90 },
      (_, f) =>
        poseOf(shape, sampleMotion("walk", f / 60, 0, shape.rig.legLength)).worldJoints[hips]!,
    );
    const knocks = heights.slice(2).map((y, i) => Math.abs(y - 2 * heights[i + 1]! + heights[i]!));
    expect(Math.max(...knocks)).toBeLessThan(0.004);
  });
});
