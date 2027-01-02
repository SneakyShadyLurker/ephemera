import { canShowFigure, type FigureMotion, type FigureSpec } from "@ephemera/core";
import type { DynamicRigData } from "../sim/dynamic.ts";
import { type EnsemblePart, ensembleIdle, exchange } from "./ensemble.ts";
import { hipContact } from "./hand.ts";
import { danceIdle, easeQuintic, gesture, IDLE_SECONDS } from "./idle.ts";
import { type BodyModel, clamp, mix, smooth } from "./model.ts";
import type { PoseFrame, Vec } from "./pose.ts";

/*
 * Biomechanically grounded human motion & pose synthesizer directly in GNM's
 * 64-joint bone-aligned space. Covers breathing, contrapposto weight shifts,
 * natural blinks & gaze micro-saccades, graceful 360° turns, full gait walk
 * cycles, and deep anatomical flexion/extension (squat & reach) to showcase
 * volume-preserving bends, soft-tissue inertia, fascial sliding, and skin folds.
 */

/** Separate playback identity so a change of preference rebases even a hidden figure. */
export type PlaybackMotion = FigureMotion | "relaxedIdle";

const TAU = Math.PI * 2;
const SHIFT_SECONDS = 30;

export { IDLE_SECONDS };
export const BEND_SECONDS = 4.8;
const STRIDES_PER_SECOND = 0.96;
const strideLength = (legLength: number) => 1.3 * legLength;
export const walkSpeed = (legLength: number) => strideLength(legLength) * STRIDES_PER_SECOND;
export type IdleStyle =
  "relaxed" | { readonly hip: Vec; readonly rightHip: Vec | undefined; readonly fullness: number };

/** Fitted and extracted ages can be clamped to 18 even for younger subjects. */
export function idleStyle(
  spec: FigureSpec,
  model: BodyModel,
  rig: DynamicRigData,
  load = forwardLoad(model, rig, spec.weight),
): IdleStyle {
  if (!canShowFigure(spec) || spec.male >= 0.5) return "relaxed";
  const hip = hipContact(model, rig, load.clearance);
  if (!hip) return "relaxed";
  // How much room the thigh and abdomen need in a forward fold,
  // independent of the chest's forward load.
  const { radii, legLength } = rig;
  const fullness = smooth(0.227, 0.3, (radii.thigh + radii.trunkHalfZ) / legLength);
  return { hip, rightHip: hipContact(model, rig, load.clearance, "right"), fullness };
}

/** Forward moment carried by the torso relative to the body's own weight
 * at a quarter-leg lever. Use the settled mass in both mobile layers. */
export function forwardLoad(model: BodyModel, rig: DynamicRigData, weight: number) {
  const { overhang, settledCage, nodeInvMass, legLength, joints, radii } = rig;
  let moment = 0,
    width = 0;
  for (let i = 0; i < overhang.length; i++) {
    if (!overhang[i]) continue;
    for (let j = i + overhang.length; j < nodeInvMass.length; j += overhang.length) {
      width = Math.max(width, Math.abs(settledCage[3 * j]!));
      if (nodeInvMass[j]) moment += settledCage[3 * j + 2]! / nodeInvMass[j]!;
    }
  }
  const ratio = moment / (0.25 * legLength * weight);
  // A wide, light overhang can obstruct the hands as much as a heavy
  // one. Compare its outer edge with the fitted elbows in the scan pose.
  const span =
    (joints[3 * model.jointNames.indexOf("left_elbow")]! -
      joints[3 * model.jointNames.indexOf("right_elbow")]!) *
    0.5;
  return {
    balance: (ratio * ratio) / (1 + ratio * ratio),
    clearance: smooth(0.7 * span, 1.18 * span, width + radii.arm),
  };
}

// Wrap the individual rhythms, never the running physics clock.
const idleTime = (time: number, phase: number) =>
  (((time + 1.15 * Math.sin(phase)) % IDLE_SECONDS) + IDLE_SECONDS) % IDLE_SECONDS;

/** Wind is shared across the row. Its two gusts also close on the Idle seam. */
export function windAt(motion: FigureMotion, time: number): readonly [number, number] {
  if (motion !== "idle") return [2.1 * time, 4.3 * time];
  const phase = ((time % IDLE_SECONDS) * TAU) / IDLE_SECONDS;
  return [8 * phase, 17 * phase];
}

const smooth01 = (t: number): number => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

/** Involuntary natural blink curve: crisp ~140 ms close, ~210 ms open, occasional double blink, C1-continuous across cycles. */
function blinkCurve(t: number, seedPhase: number, loop = false): number {
  const cycleLen = loop ? IDLE_SECONDS / 6 : 4.6;
  const shifted = Math.max(0, t) + ((((seedPhase * 2.1) % cycleLen) + cycleLen) % cycleLen);
  const index = Math.floor(shifted / cycleLen);
  const cycle = loop ? index % 6 : index;
  const local = shifted - index * cycleLen;
  // Per-cycle deterministic onset jitter strictly inside [0.45..2.35] so blinks never wrap or snap across cycle boundaries.
  const h = Math.sin(cycle * 127.1 + seedPhase * 53.3) * 43758.5453;
  const onset = 0.45 + 1.9 * (h - Math.floor(h));
  let lid = 0.13;
  const u1 = local - onset;
  if (u1 > 0 && u1 < 0.13) {
    lid = Math.max(lid, 0.13 + 0.87 * smooth01(u1 / 0.13));
  } else if (u1 >= 0.13 && u1 < 0.34) {
    lid = Math.max(lid, 0.13 + 0.87 * (1 - smooth01((u1 - 0.13) / 0.21)));
  }
  // Occasional soft second blink every ~4th cycle (well within cycleLen).
  const u2 = local - (onset + 0.48);
  if (cycle % 4 === 2 && u2 > 0 && u2 < 0.3) {
    const b = u2 < 0.11 ? smooth01(u2 / 0.11) : 1 - smooth01((u2 - 0.11) / 0.19);
    lid = Math.max(lid, 0.13 + 0.8 * b);
  }
  return clamp(lid, 0.08, 1);
}

/** Subtle realistic ocular micro-saccades: quick ~90 ms shifts followed by steady fixations. */
function gazeAngles(
  t: number,
  seedPhase: number,
  loop = false,
): readonly [yaw: number, pitch: number] {
  const fixation = (t + seedPhase) / (loop ? IDLE_SECONDS / 10 : 2.6);
  const step = Math.floor(fixation);
  const frac = fixation - step;
  const hash = (k: number, salt: number) => {
    const index = loop ? ((k % 10) + 10) % 10 : k;
    const s = Math.sin(index * 127.1 + salt * 311.7 + seedPhase * 53.3) * 43758.5453;
    return (s - Math.floor(s)) * 2 - 1;
  };
  const yaw0 = hash(step, 1) * 0.095;
  const yaw1 = hash(step + 1, 1) * 0.095;
  const pitch0 = hash(step, 2) * 0.045;
  const pitch1 = hash(step + 1, 2) * 0.045;
  // Fast saccade right at the end of fixation window (last 5%).
  const blend = smooth01((frac - 0.94) / 0.06);
  return [yaw0 + (yaw1 - yaw0) * blend, pitch0 + (pitch1 - pitch0) * blend];
}

/** Natural breathing wave: 40% inhale, 50% passive exhale, 10% end-expiratory pause (~14 breaths/min). */
function breathCycle(t: number, rateHz = 0.235, phase = 0): number {
  const u = (((t * rateHz + phase) % 1) + 1) % 1;
  if (u < 0.4) return smooth01(u / 0.4);
  if (u < 0.88) return 1 - smooth01((u - 0.4) / 0.48);
  return 0;
}

/** GNM actions in smile, brow, jaw order. Driven by the same clock as the body. */
export function expressionAt(
  motion: FigureMotion,
  time: number,
  phase: number,
  breath: number,
  blink: number,
): Vec {
  if (motion === "idle") {
    const t = idleTime(time, phase);
    const p = (t * TAU) / IDLE_SECONDS;
    const smile = 0.65 * smooth01((Math.cos(2 * p + phase + 0.7) - 0.38) / 0.62);
    const brow = 0.63 * smooth01((Math.cos(3 * p + phase + 1.8) - 0.38) / 0.62);
    return [smile, brow * (1 - blink), 0.2 * breath + 0.32 * smile];
  }
  const pulse = (period: number, shift: number) =>
    smooth01((Math.cos((time * TAU) / period + phase + shift) - 0.38) / 0.62);
  const smile = pulse(12.7, 0.7) * (motion === "turn" ? 0.68 : 0.18);
  const brow = pulse(6.7, 1.8) * (1 - blink) * (motion === "standing" ? 0.16 : 0.63);
  const jaw = Math.max(0, breath) * (motion === "walk" || motion === "bend" ? 0.54 : 0.2);
  return [smile, brow, jaw + 0.32 * smile];
}

/** Innate resting tone and uneven recruitment, with short, non-overlapping
 * lip and cheek gestures. These share the body clock and close on the
 * same idle loop. The eyelids and their attachments still meet at blink=1. */
export function faceAt(
  motion: FigureMotion,
  time: number,
  phase: number,
  frame: Pick<PoseFrame, "breath" | "blink" | "expression" | "touchExpression">,
) {
  const { breath, blink } = frame;
  const expression = frame.expression ?? expressionAt(motion, time, phase, breath, blink);
  const touch = frame.touchExpression;
  const smile = Math.min(1, expression[0] + (touch?.[0] ?? 0));
  const brow = Math.min(1, expression[1] + (touch?.[1] ?? 0));
  const jaw = Math.min(1, expression[2] + (touch?.[2] ?? 0));
  const p = ((motion === "idle" ? idleTime(time, phase) : time) * TAU) / IDLE_SECONDS;
  const pulse = (rate: number, offset: number) =>
    smooth01((Math.cos(rate * p + phase + offset) - 0.67) / 0.33);
  const ease = 1 - blink;
  const resting = 0.045 + 0.052 * Math.sin(phase * 7);
  const lift = resting + smile * (0.84 + 0.13 * Math.cos(phase * 3));
  const browLift = 0.044 * Math.sin(phase * 6) * ease + brow;
  const leftSmile = lift * (0.24 * Math.sin(phase * 5) + 0.12 * Math.sin(p * 3));
  const leftBrow =
    ease * (0.15 * pulse(2, 2.4) * Math.sin(phase * 4)) + 0.28 * brow * Math.cos(phase * 7);
  const press = (0.12 + 0.08 * Math.sin(phase * 9)) * pulse(3, 3.8) * (1 - smile) * (1 - jaw);
  const purse = (0.13 + 0.075 * Math.cos(phase * 5)) * pulse(2, 3.2) * (1 - smile) * (1 - press);
  const flare = (0.1 + 0.05 * Math.sin(phase * 3)) * breath + 0.085 * smile;
  const cheek = Math.max(0, 0.64 * lift + 0.14 * pulse(3, 0.63) * ease);
  return {
    expression: [lift, browLift, jaw * (1 - press)] as Vec,
    accents: [purse, press, flare, cheek] as const,
    sides: [leftSmile, leftBrow] as const,
    // The fitted neutral already contains the sitter's lid aperture.
    // Recover it near rest while retaining the shared fully closed pose.
    blink: Math.max(
      0,
      blink + ease * (-0.105 + 0.085 * cheek + 0.024 * Math.sin(phase * 3) - 0.045 * brow),
    ),
    pupil: 1 + 0.038 * Math.sin(p * 3 + phase) + 0.021 * Math.sin(p * 7) - 0.034 * cheek,
  };
}

/** Evaluates a biomechanical `PoseFrame` for `motion` at elapsed `time` (seconds) and per-person `seedPhase`. */
export function sampleMotion(
  motion: FigureMotion,
  time: number,
  seedPhase = 0,
  legLength = 0.84,
  style: IdleStyle = "relaxed",
  load?: ReturnType<typeof forwardLoad>,
  part?: EnsemblePart,
  heading = 0,
  liveTime = time,
): PoseFrame {
  const idle = motion === "idle";
  const t = idle ? idleTime(time, seedPhase) : time;
  // Breathing, blinking and small eye movements continue under a grip.
  // Each person's part in an exchange stays with their own choreography.
  const live = liveTime === time ? t : idle ? idleTime(liveTime, seedPhase) : liveTime;
  const blink = blinkCurve(live, seedPhase, idle);
  const room = load?.clearance ?? 0;
  const balance = load?.balance ?? 0;
  // A low arm swing passes behind the free pole. Shift the arc back
  // as the load comes forward, leaving the planted hand target intact.
  const carryBack = room * (0.25 + 0.75 * balance);
  const [gazeYaw, gazePitch] = gazeAngles(live, seedPhase, idle);

  const idleBreath = idle ? breathCycle(live, 6 / IDLE_SECONDS, seedPhase * 0.37) : 0;
  const cue = (idle || motion === "standing") && part ? exchange(time, part, heading) : undefined;
  if (idle && style !== "relaxed") {
    const face = { breath: idleBreath, blink, gazeYaw, gazePitch };
    if (cue) return ensembleIdle(time, cue, seedPhase, legLength, style, room, balance, face);
    return danceIdle(t, seedPhase, legLength, style.hip, room, balance, face);
  }

  const rot = new Map<string, Vec>();
  const add = (joint: string, x: number, y: number, z: number) => {
    const prev = rot.get(joint);
    if (prev === undefined) rot.set(joint, [x, y, z]);
    else rot.set(joint, [prev[0] + x, prev[1] + y, prev[2] + z]);
  };

  if (motion === "standing") {
    // Arrive at different points in the hold, even for two identical
    // builds. Only the transfer repeats. A solo keeps the full first hold.
    const offset = part ? 3 + ((11 * part.index) % 24) + 1.2 * Math.sin(seedPhase) : 0;
    const clock = Math.max(0, time + offset - SHIFT_SECONDS) % (2 * SHIFT_SECONDS);
    const first = Math.cos(seedPhase) < 0 ? -1 : 1;
    const duration = 1.8 + 0.12 * Math.sin(2 * seedPhase) + 0.22 * balance;
    const support = (delay: number) =>
      first *
      (1 - 2 * gesture(clock - delay, 0, duration, SHIFT_SECONDS, SHIFT_SECONDS + duration));
    const hips = support(0);
    const ribs = support(0.12);
    const hands = support(0.24);
    const crossing = 1 - hips * hips;

    // Small independent corrections over the planted feet, with more
    // travel fore and aft than across the stance. Vary the breath slightly.
    const p = (Math.PI * time) / SHIFT_SECONDS;
    const sway = 0.68 * Math.sin(8 * p + seedPhase) + 0.32 * Math.sin(17 * p + 3 * seedPhase);
    const drift = 0.72 * Math.sin(7 * p + 2 * seedPhase) + 0.28 * Math.sin(19 * p + seedPhase);
    const breath = 0.64 * breathCycle(live, 14 / 60, 0.37 * seedPhase + 0.05 * Math.sin(3 * p));
    const scale = legLength / 0.84;
    const lateral = 0.054 * hips + 0.0045 * sway;
    const forward = 0.008 * drift - 0.003 * crossing - 0.014 * balance;

    // Raise the loaded hip and let the opposite knee yield. Reverse the
    // tilt up the spine so the shoulders settle and the gaze stays level.
    const roll = 0.061 * hips + 0.006 * sway;
    const twist = 0.023 * hips + 0.005 * drift;
    const pitch = 0.008 * drift - 0.024 * breath - 0.022 * balance;
    add("hips", 0.2 * pitch, twist, roll);
    add("spine_1", 0.28 * pitch, -0.44 * twist, -0.7 * roll);
    add("spine_2", 0.32 * pitch, -0.4 * twist, -0.42 * roll);
    add("spine_3", 0.2 * pitch, -0.012 * ribs, -0.014 * ribs);
    add("neck", -0.53 * pitch, 0.004 * ribs, 0.012 * ribs);
    add("head", -0.47 * pitch + 0.004 * sway, 0.006 * drift, 0.008 * hips);

    for (const [side, sign] of [
      ["left", 1],
      ["right", -1],
    ] as const) {
      const shrug = sign * 0.016 * breath - 0.008 * ribs;
      add(`${side}_shoulder`, 0, 0, shrug);
      add(
        `${side}_arm`,
        0.035 + 0.13 * carryBack + 0.016 * sign * ribs - 0.008 * drift,
        0,
        sign * 0.09 * carryBack - shrug + 0.018 * ribs + 0.035 * (hands - hips),
      );
      add(`${side}_elbow`, -0.04 - 0.015 * sign * hands + 0.01 * breath, 0, 0);
      add(`${side}_hand`, 0.018 * drift, 0, -0.025 * hands);
    }
    // The ends of the group open inwards a little. Eyes lead the glance,
    // the upper spine follows, and the answering nod dissolves into a smile.
    const inward = part ? Number(part.previous === undefined) - Number(part.next === undefined) : 0;
    let expression: Vec | undefined;
    if (cue) {
      const turn = 0.1 * inward + 0.12 * cue.turn;
      add("spine_2", 0, 0.45 * turn, 0);
      add("spine_3", 0, 0.55 * turn, 0);
      add("neck", 0.23 * cue.pitch, 0.24 * cue.turn - 0.03 * inward, 0);
      add(
        "head",
        0.31 * cue.pitch + 0.58 * cue.nod,
        0.28 * cue.turn - 0.04 * inward,
        -0.035 * cue.turn,
      );
      const [smile, brow, jaw] = expressionAt(motion, live, seedPhase, breath, blink);
      expression = [smile + 0.34 * cue.smile, brow + 0.14 * Math.abs(cue.turn) * (1 - blink), jaw];
    }
    const advance = 0.035 * scale * inward;
    return {
      rotations: rot,
      rootOffset: [scale * lateral, -scale * (0.002 + 0.006 * crossing), scale * forward],
      feet: [
        { yaw: 0, lift: 0, stance: { width: 0.82, advance: -advance, turnout: 0.075 } },
        { yaw: 0, lift: 0, stance: { width: 0.82, advance, turnout: -0.075 } },
      ],
      openHands: [0.09 + 0.035 * hands, 0.09 - 0.035 * hands],
      blink,
      breath,
      gazeYaw: 0.22 * gazeYaw - 0.012 * ribs + 0.72 * (cue?.eyes ?? 0),
      gazePitch: 0.28 * gazePitch + 0.19 * (cue?.pitch ?? 0),
      ...(expression && { expression }),
    };
  }

  // A quiet, planted alternative for reduced motion and the rest of the cast.
  if (idle) {
    const breath = idleBreath;
    const p = (t * TAU) / IDLE_SECONDS;
    const drift = Math.sin(2 * p + 1.9 * seedPhase);
    const sway = Math.sin(3 * p + seedPhase) * 0.78 + 0.22 * Math.sin(5 * p + seedPhase);
    const roll = 0.043 * sway;
    const yaw = 0.055 * sway + 0.03 * drift;
    const turn = -0.81 * yaw;
    const flex = -0.064 * breath;
    add("hips", -0.013 * breath, yaw, roll);
    add("spine_1", 0.42 * flex, 0.29 * turn, -0.5 * roll);
    add("spine_2", 0.34 * flex, 0.37 * turn, -0.38 * roll);
    add("spine_3", 0.24 * flex + 0.01 * drift, 0.34 * turn, -0.26 * roll);
    add("neck", 0.0141 * breath + 0.012 * drift, 0.0399 * drift, 0.0176 * sway);
    add(
      "head",
      0.0159 * breath + 0.012 * Math.sin(3 * p + seedPhase),
      0.0551 * drift,
      0.0224 * sway,
    );
    for (const [side, sign] of [
      ["left", 1],
      ["right", -1],
    ] as const) {
      const shrug = 0.036 * breath - sign * 0.022 * sway;
      add(`${side}_shoulder`, 0, 0, sign * shrug);
      add(
        `${side}_arm`,
        sign * 0.043 * sway + 0.12 * carryBack,
        0,
        sign * (0.09 * carryBack - 0.7 * shrug) + 0.048 * sway,
      );
      add(`${side}_elbow`, -0.08 + 0.045 * sign * sway, 0, 0);
      add(`${side}_hand`, 0.055 * drift, 0, -0.06 * sway);
    }
    // A companion in a mixed row can return a glance without leaving the
    // planted stance. Reduced motion never receives a part.
    if (cue) {
      add("spine_3", 0, 0.22 * cue.turn, 0);
      add("neck", 0.36 * cue.pitch, 0.44 * cue.turn, 0);
      add("head", 0.44 * cue.pitch + cue.nod, 0.5 * cue.turn, -0.07 * cue.turn);
    }
    const scale = legLength / 0.84;
    return {
      rotations: rot,
      rootYaw: 0,
      rootOffset: [0.024 * scale * sway, -0.004 * scale, 0.005 * scale * breath],
      feet: [
        { yaw: 0, lift: 0 },
        { yaw: 0, lift: 0 },
      ],
      blink,
      breath,
      gazeYaw: 0.74 * gazeYaw - 0.052 * drift + (cue?.eyes ?? 0),
      gazePitch: gazePitch + 0.2 * (cue?.pitch ?? 0),
    };
  }

  if (motion === "turn") {
    // Graceful continuous 360° turn-in-place with natural head lead, shoulder-hip torsion & stepping bounce.
    const period = 6.4;
    const phase = (time / period) * TAU;
    const breath = breathCycle(live, 0.28, seedPhase);
    // 4 soft weight-transfer steps per full turn so hips bounce subtly and excite soft tissue inertia.
    const stepPhase = phase * 4;
    const stepBounce = Math.abs(Math.sin(stepPhase)) * 0.014;
    const stepAlt = Math.sin(stepPhase);
    const lStep = Math.max(0, stepAlt);
    const rStep = Math.max(0, -stepAlt);

    const lead = 0.16 * Math.sin(phase * 2);
    // Keep pitch/roll bounded in local hips rotation and compose world yaw via `rootYaw` so tilt never attenuates over revolutions.
    const wrappedYaw = ((phase % TAU) + TAU) % TAU;
    add("hips", 0.02, 0, 0.035 * stepAlt);
    add("spine_1", -0.015 * breath, 0.06 + 0.05 * lead, -0.02 * stepAlt);
    add("spine_2", -0.02 * breath, 0.09 + 0.08 * lead, -0.015 * stepAlt);
    add("spine_3", -0.01 * breath, 0.08 + 0.08 * lead, 0);
    add("neck", 0.01, 0.12 + 0.1 * lead, 0);
    add("head", 0.01, 0.16 + 0.12 * lead, -0.02 * stepAlt);

    // Gentle stepping legs & counterbalancing arms.
    add("left_leg", -0.22 * lStep, 0.08 * lStep, -0.03 * stepAlt);
    add("left_knee", 0.42 * lStep + 0.04, 0, 0);
    add("left_foot", -0.16 * lStep, 0, 0);
    add("right_leg", -0.22 * rStep, -0.08 * rStep, -0.03 * stepAlt);
    add("right_knee", 0.42 * rStep + 0.04, 0, 0);
    add("right_foot", -0.16 * rStep, 0, 0);

    add("left_shoulder", 0, 0, 0.04 * breath);
    add("right_shoulder", 0, 0, -0.04 * breath);
    add("left_arm", 0.16 * stepAlt, 0.08, 0.09 + 0.04 * Math.abs(stepAlt));
    add("right_arm", -0.16 * stepAlt, -0.08, -0.09 - 0.04 * Math.abs(stepAlt));
    add("left_elbow", -0.28 - 0.14 * rStep, 0, 0);
    add("right_elbow", -0.28 - 0.14 * lStep, 0, 0);

    return {
      rotations: rot,
      rootYaw: wrappedYaw,
      rootOffset: [0.018 * stepAlt, -0.012 + stepBounce, 0],
      blink,
      breath,
      gazeYaw: clamp(gazeYaw + 0.12, -0.22, 0.22),
      gazePitch,
    };
  }

  if (motion === "walk") {
    // Left and right strides are half a cycle apart (1.92 steps per second).
    const pL = (((time * STRIDES_PER_SECOND) % 1) + 1) % 1;
    const pR = (pL + 0.5) % 1;
    const w = pL * TAU;
    const breath = breathCycle(live, 0.34, seedPhase);

    // Keep the planted footprint travelling backwards at the same speed
    // through both periods of double support. Unroll the sole from heel
    // to forefoot, then clear the ground and swing the leg through.
    const stride = (u: number) => {
      const heel = 1 - easeQuintic(0, 0.14, u) + easeQuintic(0.82, 0.995, u);
      const push = 0.72 * gesture(u, 0.425, 0.65, 0.67, 0.89);
      const swing = easeQuintic(0.6, 1, u);
      const clear = Math.sin(Math.PI * clamp((u - 0.6) / 0.4, 0, 1));
      return {
        yaw: 0,
        // Keep the leading leg clear until it can reach the ground
        // without pulling the pelvis down just before heel strike.
        lift: 0.06 * legLength * clear ** 1.3,
        step: {
          forward: strideLength(legLength) * (0.235 - u + swing),
          pitch: push - 0.2 * heel,
          toe: -push * (1 - easeQuintic(0.575, 0.71, u)),
        },
      };
    };
    const pelvisYaw = -0.105 * Math.cos(w);
    const pelvisRoll = 0.052 * Math.sin(w);
    const pelvisPitch = 0.045 + 0.022 * Math.cos(2 * w);
    const comLat = 0.032 * legLength * Math.sin(w);
    const comVert = -legLength * (0.022 + 0.021 * Math.cos(2 * w));
    add("hips", pelvisPitch, pelvisYaw, pelvisRoll);

    // Thoracic counter-rotation opposite to pelvis + slight forward lean + stabilized head.
    add("spine_1", 0.015, -0.38 * pelvisYaw, -0.45 * pelvisRoll);
    add("spine_2", 0.01 - 0.02 * breath, -0.52 * pelvisYaw, -0.35 * pelvisRoll);
    add("spine_3", 0.01 - 0.015 * breath, -0.45 * pelvisYaw, -0.2 * pelvisRoll);
    add("neck", -0.025, 0.18 * pelvisYaw, -0.02 * Math.sin(w));
    add("head", -0.02, 0.15 * pelvisYaw, 0);

    // Opposite-phase arm swing with natural elbow flexion on forward swing.
    const lSwing = -Math.cos(w - 0.15); // forward when right leg is forward
    const rSwing = Math.cos(w - 0.15);
    add("left_shoulder", 0, 0.05 * lSwing, 0.03 * breath);
    add("right_shoulder", 0, -0.05 * rSwing, -0.03 * breath);
    const swing = 0.34 - 0.18 * carryBack;
    const spread = 0.05 + 0.13 * carryBack;
    const bend = 0.34 * (1 - carryBack);
    add("left_arm", 0.16 * carryBack - swing * lSwing, 0.04 * lSwing, spread);
    add("right_arm", 0.16 * carryBack - swing * rSwing, -0.04 * rSwing, -spread);
    add("left_elbow", -0.22 - bend * Math.max(0, lSwing), 0, 0);
    add("right_elbow", -0.22 - bend * Math.max(0, rSwing), 0, 0);

    return {
      rotations: rot,
      rootOffset: [comLat, comVert, 0],
      feet: [stride(pL), stride(pR)],
      blink,
      breath,
      gazeYaw: gazeYaw * 0.5,
      gazePitch: gazePitch * 0.5,
    };
  }

  // "bend": Deep anatomical squat + arm flexion/reach showcase (4.8 s smooth cycle)
  // Exercises 105° knee flexion, 95° hip flexion, 105° elbow flexion, shoulder abduction/reach,
  // torso forward pitch & breathing to showcase volume-preserving bends, fascial slide,
  // belly-thigh/calf-hamstring folds, and skin stretch paling/wrinkles!
  const cycle = (time / BEND_SECONDS) * TAU;
  const depth = 0.5 - 0.5 * Math.cos(cycle); // 0 standing -> 1 deep squat -> 0 standing
  const ease = depth * depth * (3 - 2 * depth);
  const reach = smooth01((Math.sin(cycle - 0.4) + 1) * 0.5);
  const breath = 0.2 + 0.8 * smooth01(0.5 + 0.5 * Math.cos((live / BEND_SECONDS) * TAU));

  const hipFlex = 1.48 * ease; // ~85° hip flexion
  const kneeFlex = 1.82 * ease; // ~104° knee flexion
  const pelvisPitch = 0.22 * ease;
  // Exact compensating ankle dorsiflexion keeps both soles level with the studio floor (exact grounding in Poser.evaluate).
  const ankleDorsi = pelvisPitch - hipFlex + kneeFlex;
  const thighLen = 0.5 * legLength;
  const shinLen = 0.46 * legLength;
  const standH = thighLen + shinLen;
  const shinAngle = ankleDorsi;
  const thighAngle = kneeFlex - shinAngle;
  const squatH = shinLen * Math.cos(shinAngle) + thighLen * Math.cos(thighAngle);
  const hipDrop = -(standH - squatH);
  const hipBack = shinLen * Math.sin(shinAngle) - thighLen * Math.sin(thighAngle);

  add("hips", pelvisPitch, 0.08 * Math.sin(cycle * 0.5), 0);
  add("left_leg", -hipFlex, 0.14 * ease, 0.12 * ease);
  add("left_knee", kneeFlex, 0, 0);
  add("left_foot", -ankleDorsi, 0, -0.1 * ease);
  add("right_leg", -hipFlex, -0.14 * ease, -0.12 * ease);
  add("right_knee", kneeFlex, 0, 0);
  add("right_foot", -ankleDorsi, 0, 0.1 * ease);

  // A large forward load calls for a more upright squat. Share the
  // counter-rotation across the spine and keep the gaze and feet level.
  const upright = balance * ease;
  add("spine_1", 0.12 * ease - 0.2 * upright, 0.06 * Math.sin(cycle * 0.5), 0);
  add("spine_2", 0.1 * ease - 0.18 * upright - 0.02 * breath, 0.08 * Math.sin(cycle * 0.5), 0);
  add("spine_3", 0.06 * ease - 0.12 * upright - 0.02 * breath, 0, 0);
  add("neck", -0.2 * ease + 0.25 * upright, 0, 0);
  add("head", -0.18 * ease + 0.25 * upright, 0, 0);

  // Arms counterbalance forward & bend elbows deeply (biceps/deltoid/pec & cubital folds without extreme shoulder over-twist).
  add("left_shoulder", 0, 0, 0.12 * ease + 0.04 * breath);
  add("right_shoulder", 0, 0, -0.12 * ease - 0.04 * breath);
  // Open the elbows before reaching forward and keep them wide until
  // the hands return. Shift the reach out to the sides as the path closes.
  const spread = 0.24 * ease + 0.12 * reach + 0.38 * upright + 0.35 * room * (1 - (1 - ease) ** 3);
  const reachAngle = (-0.82 * ease - 0.18 * reach) * (1 - 0.9 * room);
  const turnOut = mix(-0.08, 0.14, room) * ease;
  add("left_arm", reachAngle, turnOut, spread);
  add("right_arm", reachAngle, -turnOut, -spread);
  const flex = (-1.25 * ease - 0.28 * (1 - reach)) * (1 - 0.75 * room);
  add("left_elbow", flex, 0, 0);
  add("right_elbow", flex, 0, 0);

  return {
    rotations: rot,
    rootOffset: [0, hipDrop, hipBack * 0.65],
    blink,
    breath,
    gazeYaw: gazeYaw * 0.4,
    gazePitch: clamp(gazePitch + 0.08 * ease, -0.15, 0.15),
  };
}
