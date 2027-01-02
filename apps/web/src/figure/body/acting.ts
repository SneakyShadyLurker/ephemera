import type { Bearing, FigureGesture, FigureMotion } from "@ephemera/core";
import type { Shape } from "../sim/engine.ts";
import { easeQuintic, gesture, IDLE_SECONDS } from "./idle.ts";
import { type BodyModel, clamp, long, mix, nearestSkin } from "./model.ts";
import { expressionAt } from "./motion.ts";
import type { PoseFrame, Poser, Vec } from "./pose.ts";

const arms = ["left", "right"] as const;
type Side = (typeof arms)[number];
type Reach = ReturnType<Poser["armPose"]>;
type Targets = Partial<Record<Side, Reach>>;
const zero: Vec = [0, 0, 0];

/** Solve reusable targets once for this body. Across-body reaches stay out
 * in front of the fitted torso, allowing for the forearm on the lower side. */
export function fitGestures(model: BodyModel, poser: Poser, shape: Shape) {
  const { rig, skin } = shape;
  const { joints, standingQuats, radii } = rig;
  const target: Partial<Record<FigureGesture, Targets>> = {};
  let depth = 0;
  for (let i = 0; i < model.skinCount; i++) {
    const y = model.template[3 * i + 1]!;
    if (y > 1.1 && y < 1.42 && Math.abs(model.template[3 * i]!) < 0.205)
      depth = Math.max(depth, skin[4 * i + 2]!);
  }
  for (const side of arms) {
    const s = side === "left" ? 1 : -1;
    const a = 3 * model.jointNames.indexOf(`${side}_arm`),
      b = 3 * model.jointNames.indexOf(`${side}_elbow`);
    const x = joints[a]!,
      y = joints[a + 1]!,
      z = joints[a + 2]!;
    const l = long(x - joints[b]!, y - joints[b + 1]!, z - joints[b + 2]!);
    const aimAt = (
      cue: FigureGesture,
      span: Vec,
      pole: Vec,
      fingers: Vec,
      face: Vec,
      raise = 0,
    ) => {
      target[cue] ??= {};
      target[cue][side] = poser.armPose(
        joints,
        standingQuats,
        side,
        span,
        pole,
        fingers,
        face,
        raise,
      );
    };
    if (side === "right") {
      aimAt(
        "Greet",
        [s * 0.56 * l, 0.25 * l, 0.88 * l],
        [s * 0.54, -1, 0.35],
        [0, 1, 0],
        [0, 0, 1],
      );
      const cheek = 4 * nearestSkin(model, s * 0.059, 1.56, 0.107);
      const h = 4 * nearestSkin(model, 0, 1.6, 0.13);
      const eye = 3 * model.jointNames.indexOf("left_eye");
      const faceHeight = joints[eye + 1]! + skin[cheek + 1]! - skin[h + 1]!;
      aimAt(
        "Blush",
        [skin[cheek]! + s * 0.035 - x, faceHeight - 0.119 - y, skin[cheek + 2]! + 0.034 - z],
        [s * 0.65, -0.83, 0.82],
        [-s * 0.19, 1, -0.18],
        [-s, 0, -0.42],
      );
    }
    const front = depth - z + radii.arm * (s > 0 ? 1.04 : 1.34);
    aimAt(
      "Fold arms",
      [-x - s * 0.1 * l, -(s > 0 ? 0.56 : 0.91) * l, front],
      [s, -0.75, 0.81],
      [-s, 0.08, -0.28],
      [0, 0, -1],
    );
    // Press the palm down and away as the neck and flank lengthen.
    // A soft elbow leaves the shoulder and the armpit free to open.
    aimAt(
      "Stretch",
      [s * 1.15 * l, -1.44 * l, 0.25 * l],
      [s * 0.78, -1, -0.68],
      [s * 0.94, 0.18, 0.4],
      [s * 0.2, -0.89, 0.3],
      s * 0.18,
    );
  }
  return target;
}

const releaseSeconds = 0.36;
// Durations include the preparation and the return to the moving idle.
const duration: Record<FigureGesture, number> = {
  Greet: 2.55,
  Laugh: 2.1,
  Blush: 2.75,
  Startle: 1.55,
  "Fold arms": 3.35,
  Stretch: 3.85,
  "Lean in": 2.3,
};
type Cue = { kind: FigureGesture; start: number; release?: number; stretchArm?: Side };
type Contact = {
  readonly touching: boolean;
  readonly freedom: number;
  holdsArm(side: Side): boolean;
};

/** Viewer-local performance clock. A later cue eases out the first one.
 * No text or message identity is held here or copied to the figure spec. */
export class Acting {
  private cue: Cue | undefined;
  private next: FigureGesture | undefined;
  private stretching = false;
  readonly targets: ReturnType<typeof fitGestures>;
  constructor(targets: ReturnType<typeof fitGestures>) {
    this.targets = targets;
  }
  play(kind: FigureGesture) {
    this.next = kind;
  }

  layer(
    base: PoseFrame,
    motion: FigureMotion,
    time: number,
    dt: number,
    phase: number,
    bearing: Bearing = "Neutral",
    reduced = false,
    contact?: Contact,
  ): PoseFrame {
    if (reduced || (motion !== "idle" && motion !== "standing")) {
      this.cue = undefined;
      this.next = undefined;
      this.stretching = false;
      return base;
    }
    // Let an interrupted gesture settle even while a grab stops the pose
    // clock. A missed cue (including an automatic stretch) never replays.
    const touching = contact?.touching;
    if (touching) this.next = undefined;
    const prior = this.cue;
    if (prior && (touching || this.next || prior.release !== undefined))
      prior.release = (prior.release ?? 0) + dt;
    if (
      prior &&
      (time < prior.start ||
        time - prior.start >= duration[prior.kind] ||
        (prior.release !== undefined && prior.release >= releaseSeconds))
    )
      this.cue = undefined;
    if (this.next && !this.cue) {
      this.cue = { kind: this.next, start: time };
      this.next = undefined;
    }
    if (!this.cue && bearing === "Neutral") return base;
    const freedom = contact?.freedom ?? 1;
    const rhythm = Math.sin(time * 1.14 + phase);
    const shy = bearing === "Shy",
      tired = bearing === "Tired",
      proud = bearing === "Confident" ? freedom : 0;
    const cycle = (time + phase * 2) % (2 * IDLE_SECONDS);
    const auto = tired && cycle > 29 && cycle < 29 + duration.Stretch;
    if (auto && !this.stretching && !this.cue && !touching)
      this.cue = { kind: "Stretch", start: time - cycle + 29 };
    this.stretching = auto;
    // Choose a free arm once. Releasing a placed hand mid-stretch must
    // not transfer the reach to the other side.
    if (this.cue?.kind === "Stretch")
      this.cue.stretchArm ??= contact?.holdsArm("left") ? "right" : "left";
    const stretchArm = this.cue?.stretchArm;
    const cue = this.cue?.kind;
    const t = time - (this.cue?.start ?? time);
    const length = cue ? duration[cue] : 1;
    const fade = 1 - easeQuintic(0, releaseSeconds, this.cue?.release ?? 0);
    const beat = cue ? gesture(t, 0, 0.24 * length, 0.65 * length, length) * fade : 0;
    const expression =
      base.expression ?? expressionAt(motion, time, phase, base.breath, base.blink);
    const rot = new Map(base.rotations);
    const add = (joint: string, x: number, y: number, z: number) => {
      const p = rot.get(joint) ?? zero;
      rot.set(joint, [p[0] + x, p[1] + y, p[2] + z]);
    };
    const away = shy ? (0.62 + 0.38 * rhythm) * (1 - beat) * freedom : 0;
    const droop = tired ? (0.72 + 0.28 * rhythm) * freedom : 0;
    let tilt = 0.105 * away + 0.15 * droop - 0.065 * proud;
    let lean = 0.052 * droop + 0.03 * away - 0.04 * proud;
    let turn = -0.16 * away,
      roll = 0.04 * away;
    let lift = shy ? 0.032 * freedom : -0.035 * proud;
    let gazeYaw = base.gazeYaw - 0.13 * away,
      gazePitch = base.gazePitch + 0.09 * away + 0.062 * droop;
    let blink = base.blink,
      breath = base.breath;
    let face: Vec = expression;
    let squint = 0.22 * droop;
    const ax = shy ? 0.76 : proud ? 1.08 : 1;
    if (cue === "Greet") {
      turn += 0.08 * beat;
      roll -= 0.058 * beat;
      face = [0.89, 0.46, 0.21];
    } else if (cue === "Laugh") {
      const pulse = beat * (0.5 - 0.5 * Math.cos(t * 18));
      lift += 0.085 * pulse;
      lean += 0.066 * pulse;
      tilt -= 0.16 * beat - 0.086 * pulse;
      breath += 0.36 * pulse;
      squint += beat * 0.46;
      face = [1, 0.27, 0.46 + 0.47 * pulse];
    } else if (cue === "Blush") {
      turn -= 0.2 * beat;
      tilt += 0.116 * beat;
      roll -= 0.05 * beat;
      gazeYaw -= 0.21 * beat;
      gazePitch += 0.11 * beat;
      face = [0.57, 0.18, 0.08];
    } else if (cue === "Startle") {
      const onset = gesture(t, 0, 0.2, 0.24, length) * fade;
      lean -= 0.125 * onset;
      tilt -= 0.047 * beat;
      lift += 0.11 * onset;
      breath += 0.4 * onset;
      blink *= 1 - 0.92 * beat;
      face = [0, 0.94, 0.64];
    } else if (cue === "Fold arms") {
      tilt -= 0.07 * beat;
      turn += 0.095 * beat;
      squint += 0.2 * beat;
      face = [0, -0.46, 0.02];
    } else if (cue === "Stretch") {
      tilt -= 0.23 * beat;
      lean -= 0.082 * beat;
      breath += 0.64 * beat;
      squint += 0.86 * beat;
      face = [0.06, 0.08, 0.86];
    } else if (cue === "Lean in") {
      tilt -= 0.06 * beat;
      roll += 0.21 * beat;
      lean += 0.126 * beat;
      turn += 0.084 * beat;
      face = [0.28, 0.53, 0.17];
    }
    const bend = stretchArm ? (stretchArm === "left" ? 1 : -1) * 0.215 * beat : 0;
    roll += 0.52 * bend;
    add("spine_2", lean * 0.42, 0, bend * 0.42);
    add("spine_3", lean * 0.58, 0, bend * 0.58);
    add("neck", tilt * 0.38, turn * 0.43, roll * 0.39);
    add("head", tilt * 0.62, turn * 0.57, roll * 0.61);
    const hands: [number, number] = [base.openHands?.[0] ?? 0, base.openHands?.[1] ?? 0];
    const targets = cue ? this.targets[cue] : undefined;
    const reach = targets ? gesture(t, 0, 0.31 * length, 0.67 * length, length) * fade : 0;
    let hold = base.hipHold;
    for (const [i, side] of arms.entries()) {
      if (contact?.holdsArm(side)) continue;
      const s = i === 0 ? 1 : -1;
      add(`${side}_shoulder`, 0, s * (0.04 * droop - 0.07 * proud), s * lift * ax);
      const target = targets?.[side];
      if (!target || !reach || (stretchArm && stretchArm !== side)) continue;
      if (hold && (hold.side ?? "left") === side)
        hold = { ...hold, weight: hold.weight * (1 - reach) };
      for (const key of ["arm", "elbow", "hand"] as const) {
        const joint = `${side}_${key}`,
          p = rot.get(joint) ?? zero,
          q = target[key];
        rot.set(joint, [mix(p[0], q[0], reach), mix(p[1], q[1], reach), mix(p[2], q[2], reach)]);
      }
      if (target.raise) add(`${side}_shoulder`, 0, 0, target.raise * reach);
      // Clear the flank on the way out and back.
      const arc = Math.sin(reach * Math.PI);
      add(`${side}_arm`, -0.165 * arc, 0, s * 0.19 * arc);
      if (cue === "Greet") add(`${side}_hand`, 0, 0, ax * 0.29 * Math.sin(t * 12) * reach);
      hands[i] = mix(
        hands[i]!,
        cue === "Greet" || stretchArm ? 0.95 : cue === "Blush" ? 0.68 : 0.32,
        reach,
      );
    }
    const shift = (cue === "Fold arms" ? 0.018 * beat : 0) + (shy ? 0.009 * rhythm * freedom : 0);
    const [x, y, z] = base.rootOffset;
    const yaw = base.rootYaw ?? 0;
    const smile = mix(
      expression[0] * (1 - freedom * (shy ? 0.37 : tired ? 0.58 : 0)),
      face[0],
      beat,
    );
    return {
      ...base,
      rotations: rot,
      rootOffset: [x + shift * Math.cos(yaw), y, z - shift * Math.sin(yaw)],
      openHands: hands,
      ...(hold && { hipHold: hold }),
      blink: clamp(blink + (1 - blink) * squint, 0, 1),
      breath: clamp(breath, -0.25, 1),
      gazeYaw,
      gazePitch,
      expression: [smile, mix(expression[1], face[1], beat), mix(expression[2], face[2], beat)],
    };
  }
}
