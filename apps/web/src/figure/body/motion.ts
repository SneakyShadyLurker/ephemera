import { canShowFigure, type FigureSpec } from "@ephemera/core";
import type { DynamicRigData } from "../sim/dynamic.ts";
import { hipContact } from "./hand.ts";
import { type BodyModel, clamp, mix, smooth } from "./model.ts";
import type { PoseFrame, Vec } from "./pose.ts";

/*
 * Biomechanically grounded human motion & pose synthesizer directly in GNM's
 * 64-joint bone-aligned space. Covers breathing, contrapposto weight shifts,
 * natural blinks & gaze micro-saccades, graceful 360° turns, full gait walk
 * cycles, and deep anatomical flexion/extension (squat & reach) to showcase
 * volume-preserving bends, soft-tissue inertia, fascial sliding, and skin folds.
 */

export const FIGURE_MOTIONS = ["idle", "turn", "walk", "bend"] as const;
export type FigureMotion = (typeof FIGURE_MOTIONS)[number];
/** Separate playback identity so a change of preference rebases even a hidden figure. */
export type PlaybackMotion = FigureMotion | "relaxedIdle";

const TAU = Math.PI * 2;
export const IDLE_SECONDS = 20;
export const BEND_SECONDS = 4.8;
export type IdleStyle = "relaxed" | { readonly hip: Vec };

/** Fitted and extracted ages can be clamped to 18 even for younger subjects. */
export function idleStyle(spec: FigureSpec, model: BodyModel, rig: DynamicRigData): IdleStyle {
  if (!canShowFigure(spec) || spec.male >= 0.5) return "relaxed";
  const hip = hipContact(model, rig);
  return hip ? { hip } : "relaxed";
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

// Wrap the performance, never the running physics clock. A small lead or
// delay keeps a group from hitting the same mark at exactly the same time.
const idleTime = (time: number, phase: number) =>
  (((time + 1.15 * Math.sin(phase)) % IDLE_SECONDS) + IDLE_SECONDS) % IDLE_SECONDS;

/** Wind is shared across the row. Its two gusts also close on the Idle seam. */
export function windAt(motion: FigureMotion, time: number): readonly [number, number] {
  if (motion !== "idle") return [2.1 * time, 4.3 * time];
  const phase = ((time % IDLE_SECONDS) * TAU) / IDLE_SECONDS;
  return [7 * phase, 13 * phase];
}

/** Quintic easing starts and finishes each impulse at zero speed and acceleration. */
function easeQuintic(start: number, end: number, t: number): number {
  const u = clamp((t - start) / (end - start), 0, 1);
  return u ** 3 * (10 + u * (6 * u - 15));
}

const gesture = (t: number, start: number, inAt: number, outAt: number, end: number) =>
  easeQuintic(start, inAt, t) - easeQuintic(outAt, end, t);

const smooth01 = (t: number): number => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

/** Involuntary natural blink curve: crisp ~140 ms close, ~210 ms open, occasional double blink, C1-continuous across cycles. */
function blinkCurve(t: number, seedPhase: number, loop = false): number {
  const cycleLen = loop ? IDLE_SECONDS / 5 : 4.6;
  const shifted = Math.max(0, t) + ((((seedPhase * 2.1) % cycleLen) + cycleLen) % cycleLen);
  const index = Math.floor(shifted / cycleLen);
  const cycle = loop ? index % 5 : index;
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
  const fixation = (t + seedPhase) / (loop ? IDLE_SECONDS / 8 : 2.6);
  const step = Math.floor(fixation);
  const frac = fixation - step;
  const hash = (k: number, salt: number) => {
    const index = loop ? ((k % 8) + 8) % 8 : k;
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
  style: IdleStyle = "relaxed",
): Vec {
  if (motion === "idle") {
    const t = idleTime(time, phase);
    const p = (t * TAU) / IDLE_SECONDS;
    const playful = style !== "relaxed";
    const smile = playful
      ? 0.76 * gesture(t, 2.2, 4.7, 5.55, 7.6) + 0.92 * gesture(t, 11.25, 12.9, 14.15, 16.7)
      : 0.65 * smooth01((Math.cos(2 * p + phase + 0.7) - 0.38) / 0.62);
    const brow = playful
      ? 0.58 * gesture(t, 3.9, 4.45, 4.75, 5.6) + 0.52 * gesture(t, 11.3, 11.9, 12.3, 13.2)
      : 0.63 * smooth01((Math.cos(3 * p + phase + 1.8) - 0.38) / 0.62);
    return [smile, brow * (1 - blink), 0.2 * breath + 0.32 * smile];
  }
  const pulse = (period: number, shift: number) =>
    smooth01((Math.cos((time * TAU) / period + phase + shift) - 0.38) / 0.62);
  const smile = pulse(12.7, 0.7) * (motion === "turn" ? 0.68 : 0.18);
  const brow = pulse(6.7, 1.8) * (1 - blink) * 0.63;
  const jaw = Math.max(0, breath) * (motion === "walk" || motion === "bend" ? 0.54 : 0.2);
  return [smile, brow, jaw + 0.32 * smile];
}

/** Evaluates a biomechanical `PoseFrame` for `motion` at elapsed `time` (seconds) and per-person `seedPhase`. */
export function sampleMotion(
  motion: FigureMotion,
  time: number,
  seedPhase = 0,
  legLength = 0.84,
  style: IdleStyle = "relaxed",
  load?: ReturnType<typeof forwardLoad>,
): PoseFrame {
  const rot = new Map<string, Vec>();
  const add = (joint: string, x: number, y: number, z: number) => {
    const prev = rot.get(joint);
    if (prev === undefined) rot.set(joint, [x, y, z]);
    else rot.set(joint, [prev[0] + x, prev[1] + y, prev[2] + z]);
  };

  const idle = motion === "idle";
  const t = idle ? idleTime(time, seedPhase) : time;
  const blink = blinkCurve(t, seedPhase, idle);
  const room = load?.clearance ?? 0;
  const balance = load?.balance ?? 0;
  // A low arm swing passes behind the free pole. Shift the arc back
  // as the load comes forward, leaving the planted hand target intact.
  const carryBack = room * (0.25 + 0.75 * balance);
  const [gazeYaw, gazePitch] = gazeAngles(t, seedPhase, idle);

  if (idle) {
    const p = (t * TAU) / IDLE_SECONDS;
    const breath = breathCycle(t, 5 / IDLE_SECONDS, seedPhase * 0.37);
    const playful = style === "relaxed" ? 0 : 1;
    const scale = legLength / 0.84;
    const drift = Math.sin(2 * p + 1.9 * seedPhase);
    const sway = Math.sin(3 * p + seedPhase) * 0.78 + 0.22 * Math.sin(5 * p + seedPhase);

    // Shift onto the supporting foot before lifting the other. The trailing
    // foot closes the turn, then leads on the way back. Yaw lives in world
    // space so the centre of the turn stays put under a tilted pelvis.
    const travel = Math.min(t, 26.38 - t);
    const stride = (mid: number) => playful * easeQuintic(mid - 0.32, mid + 0.32, travel);
    const right = 0.5 * (stride(9.34) + stride(10.74));
    const left = 0.5 * (stride(10.04) + stride(11.44));
    const turn = (right + left) * 0.5;
    const pivot = -1.72;
    const yaw = pivot * turn;
    const stepping = playful * gesture(travel, 8.36, 9.34, 11.44, 12.27);
    const transfer = stepping * Math.cos((TAU * (clamp(travel, 9.34, 11.44) - 9.34)) / 1.4);
    const profile = playful * gesture(t, 11.38, 12.45, 13.95, 14.88);
    const liftL = Math.sin(TAU * left) ** 2;
    const liftR = Math.sin(TAU * right) ** 2;
    const shift = (1 - stepping) * mix(sway, 0.95 * profile, turn) + 0.85 * transfer;
    const lateral = scale * (0.024 + 0.029 * playful) * shift;

    // Fold from the hips, glance up, then roll the shoulders in two
    // diminishing beats. Only the skeleton moves here. The tissue follows
    // the acceleration of its attachments and can keep moving after a stop.
    const lean = playful * gesture(t, 2.85, 4.38, 5.57, 6.95);
    const beat = playful * gesture(t, 4.05, 4.47, 4.94, 5.63);
    const rhythm = TAU * (t - 4.4) * 1.73;
    const roll = beat * Math.sin(rhythm);
    const bounce = beat * Math.cos(rhythm);
    const back = scale * (0.066 * lean + 0.047 * profile - 0.005 * breath);
    const drop = scale * (0.004 + 0.01 * lean + 0.006 * bounce + 0.007 * (liftL + liftR));
    const hipRoll = (0.043 + 0.042 * playful) * shift;
    const hipYaw = (0.055 + 0.094 * playful - 0.11 * stepping) * shift + 0.03 * drift;
    const pitch = 0.154 * lean + 0.135 * profile - 0.013 * breath;
    add("hips", pitch, hipYaw, hipRoll);

    // Eyes lead, then the chin follows the near shoulder back towards the viewer.
    const glance = playful * gesture(t, 10.68, 11.98, 14.42, 16.91);
    const glanceDown = playful * gesture(t, 2.18, 2.92, 3.34, 3.95);
    const twist = 0.48 * glance - 0.81 * hipYaw + 0.073 * roll;
    const flex = 0.172 * lean - 0.064 * breath + 0.03 * bounce - 0.073 * profile;
    add("spine_1", 0.42 * flex, 0.29 * twist, -0.5 * hipRoll);
    add("spine_2", 0.34 * flex, 0.37 * twist, -0.38 * hipRoll + 0.021 * roll);
    add("spine_3", 0.24 * flex + 0.01 * drift, 0.34 * twist, -0.26 * hipRoll + 0.035 * roll);
    const look = 1.03 * glance - 0.12 * transfer + 0.095 * drift;
    const nod = 0.03 * breath - 0.264 * lean + 0.107 * glanceDown + 0.036 * profile;
    const tilt = 0.118 * lean - 0.13 * glance + 0.04 * sway;
    add("neck", 0.47 * nod + 0.012 * drift, 0.42 * look, 0.44 * tilt);
    add("head", 0.53 * nod + 0.012 * Math.sin(3 * p + seedPhase), 0.58 * look, 0.56 * tilt);

    // Let the arms hang through the lean. Carrying the whole hip sway
    // into the upper arm pinches the front of the armpit on the downbeat.
    const carry = 1 - 0.75 * lean;
    const swing = 0.043 * sway * carry + 0.13 * (liftL - liftR);
    const reach = playful * gesture(t, 10.77, 12.02, 14.3, 15.36);
    for (const [side, sign] of [
      ["left", 1],
      ["right", -1],
    ] as const) {
      // Blend the free swing out as the palm takes the hip target.
      // Driving both at once shears the top of the planted shoulder.
      const backSwing = side === "left" ? carryBack * (1 - reach) : carryBack;
      const shrug =
        (0.036 * breath + 0.052 * bounce + sign * (0.052 * roll - 0.022 * shift)) *
        (1 - 0.25 * lean);
      add(`${side}_shoulder`, -0.015 * lean, 0.035 * roll, sign * (shrug + 0.03 * lean));
      add(
        `${side}_arm`,
        sign * swing - 0.15 * lean + 0.12 * backSwing,
        0.04 * roll,
        sign * (0.05 * lean - 0.7 * shrug + 0.09 * backSwing) + 0.048 * shift * carry,
      );
      add(`${side}_elbow`, -0.08 + 0.045 * sign * sway - 0.07 * lean, 0, 0);
      add(`${side}_hand`, 0.055 * drift, sign * (0.12 * lean + 0.1 * profile), -0.06 * shift);
    }

    // Let the collarbone share the lift as the elbow opens out.
    add("left_shoulder", 0, 0, 0.14 * reach);
    return {
      rotations: rot,
      rootYaw: yaw,
      ...(style !== "relaxed" && reach > 0
        ? {
            hipHold: {
              point: style.hip,
              weight: reach,
              press: gesture(t, 11.92, 12.5, 13.78, 14.42),
            },
          }
        : {}),
      rootOffset: [
        lateral * Math.cos(yaw) - back * Math.sin(yaw),
        -drop,
        -lateral * Math.sin(yaw) - back * Math.cos(yaw),
      ],
      feet: [
        { yaw: pivot * left, lift: scale * 0.028 * liftL },
        { yaw: pivot * right, lift: scale * 0.028 * liftR },
      ],
      blink,
      breath,
      gazeYaw: 0.74 * gazeYaw + 0.19 * glance - 0.052 * drift,
      gazePitch: gazePitch + 0.095 * glanceDown - 0.084 * lean - 0.04 * glance,
    };
  }

  if (motion === "turn") {
    // Graceful continuous 360° turn-in-place with natural head lead, shoulder-hip torsion & stepping bounce.
    const period = 6.4;
    const phase = (time / period) * TAU;
    const breath = breathCycle(time, 0.28, seedPhase);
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
    const freq = 0.96;
    const pL = (((time * freq) % 1) + 1) % 1;
    const pR = (pL + 0.5) % 1;
    const w = pL * TAU;
    const breath = breathCycle(time, 0.34, seedPhase);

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
          forward: 1.3 * legLength * (0.235 - u + swing),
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
  const breath = 0.2 + 0.8 * smooth01(1 - depth);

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
