import { clamp } from "./model.ts";
import type { PoseFrame, Vec } from "./pose.ts";

/*
 * Biomechanically grounded human motion & pose synthesizer directly in GNM's
 * 64-joint bone-aligned space. Covers breathing, contrapposto weight shifts,
 * natural blinks & gaze micro-saccades, graceful 360° turns, full gait walk
 * cycles, and deep anatomical flexion/extension (squat & reach) to showcase
 * volume-preserving bends, soft-tissue inertia, fascial sliding, and skin folds.
 */

export const FIGURE_MOTIONS = ["still", "idle", "turn", "walk", "bend"] as const;
export type FigureMotion = (typeof FIGURE_MOTIONS)[number];

const TAU = Math.PI * 2;
const smooth01 = (t: number): number => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

/** Involuntary natural blink curve: crisp ~140 ms close, ~210 ms open, occasional double blink, C1-continuous across cycles. */
function blinkCurve(t: number, seedPhase: number): number {
  const cycleLen = 4.6;
  const shifted = Math.max(0, t) + ((((seedPhase * 2.1) % cycleLen) + cycleLen) % cycleLen);
  const cycle = Math.floor(shifted / cycleLen);
  const local = shifted - cycle * cycleLen;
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
function gazeAngles(t: number, seedPhase: number): readonly [yaw: number, pitch: number] {
  const step = Math.floor((t + seedPhase) / 2.6);
  const frac = (t + seedPhase) / 2.6 - step;
  const hash = (k: number, salt: number) => {
    const s = Math.sin(k * 127.1 + salt * 311.7 + seedPhase * 53.3) * 43758.5453;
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

/** GNM actions in smile, brow, jaw order. No independent clock or frames at rest. */
export function expressionAt(
  motion: FigureMotion,
  time: number,
  phase: number,
  breath: number,
  blink: number,
): Vec {
  if (motion === "still") return [0, 0, 0];
  const pulse = (period: number, shift: number) =>
    smooth01((Math.cos((time * TAU) / period + phase + shift) - 0.38) / 0.62);
  const smile = pulse(12.7, 0.7) * (motion === "idle" || motion === "turn" ? 0.68 : 0.18);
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
): PoseFrame {
  const rot = new Map<string, Vec>();
  const add = (joint: string, x: number, y: number, z: number) => {
    const prev = rot.get(joint);
    if (prev === undefined) rot.set(joint, [x, y, z]);
    else rot.set(joint, [prev[0] + x, prev[1] + y, prev[2] + z]);
  };

  if (motion === "still") {
    return {
      rotations: rot,
      rootOffset: [0, 0, 0],
      blink: 0.13,
      breath: 0,
      gazeYaw: 0,
      gazePitch: 0,
    };
  }

  const blink = blinkCurve(time, seedPhase);
  const [gazeYaw, gazePitch] = gazeAngles(time, seedPhase);

  if (motion === "idle") {
    const breath = breathCycle(time, 0.24, seedPhase * 0.37);
    // Slow natural contrapposto weight shift (~8.4 s full left-right cycle) + gentle respiratory sway.
    const wShift = Math.sin(time * (TAU / 8.4) + seedPhase);
    const wShift2 = Math.sin(time * (TAU / 13.7) + seedPhase * 1.9);
    const hipLat = 0.024 * wShift;
    const pelvisRoll = 0.048 * wShift;
    const pelvisYaw = 0.055 * wShift + 0.025 * wShift2;
    const kneeDrop = 0.008 * Math.abs(wShift);

    // Weight-bearing leg straightens slightly; unloaded leg relaxes its knee and drops hip.
    const lUnload = Math.max(0, -wShift);
    const rUnload = Math.max(0, wShift);
    add("hips", -0.015 * breath, pelvisYaw, pelvisRoll);
    add("left_leg", -0.14 * lUnload, -0.05 * lUnload, -0.035 * wShift);
    add("left_knee", 0.24 * lUnload + 0.02, 0, 0);
    add("left_foot", -0.1 * lUnload, 0, 0.03 * wShift);
    add("right_leg", -0.14 * rUnload, 0.05 * rUnload, -0.035 * wShift);
    add("right_knee", 0.24 * rUnload + 0.02, 0, 0);
    add("right_foot", -0.1 * rUnload, 0, 0.03 * wShift);

    // Lumbar & thoracic counter-curve keeps head level over center of mass + subtle rib lift on inhale.
    add("spine_1", -0.018 * breath, -0.02 * pelvisYaw, -0.45 * pelvisRoll);
    add("spine_2", -0.028 * breath, -0.35 * pelvisYaw, -0.35 * pelvisRoll);
    add("spine_3", -0.02 * breath + 0.01 * wShift2, -0.3 * pelvisYaw, -0.2 * pelvisRoll);
    add(
      "neck",
      0.018 * breath + 0.022 * wShift2,
      -0.2 * pelvisYaw + 0.05 * wShift2,
      -0.015 * wShift,
    );
    add("head", 0.012 * Math.sin(time * 0.9 + seedPhase), 0.08 * wShift2, 0.02 * wShift);

    // Clavicles lift gently with breath; relaxed arms hang gravitationally with slight counter-sway.
    add("left_shoulder", 0, 0, 0.038 * breath - 0.018 * wShift);
    add("right_shoulder", 0, 0, -0.038 * breath - 0.018 * wShift);
    add("left_arm", 0.03 * wShift, 0, -0.025 * breath + 0.035 * wShift);
    add("right_arm", -0.03 * wShift, 0, 0.025 * breath + 0.035 * wShift);
    add("left_elbow", -0.05 - 0.04 * lUnload, 0, 0);
    add("right_elbow", -0.05 - 0.04 * rUnload, 0, 0);

    return {
      rotations: rot,
      rootOffset: [hipLat, -kneeDrop, 0.006 * breath],
      blink,
      breath,
      gazeYaw,
      gazePitch,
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
    // Full biomechanical human gait cycle (~1.02 Hz stride, ~2.04 steps/sec) with
    // double-frequency vertical COM bounce, pelvic drop & counter-rotation, heel-strike/toe-off,
    // and opposite arm-leg swing driving authentic breast/belly/glute/thigh soft-tissue momentum.
    const freq = 0.96;
    const pL = (((time * freq) % 1) + 1) % 1;
    const pR = (pL + 0.5) % 1;
    const w = pL * TAU;
    const breath = breathCycle(time, 0.34, seedPhase);

    // Biomechanical leg angle profiles over normalized gait cycle [0..1]:
    // 0.00 = heel strike, 0.30 = midstance, 0.58 = toe-off, 0.78 = peak swing knee flexion (~62°).
    const legAngles = (u: number) => {
      const th = u * TAU;
      // Hip: +flexion (~0.46 rad at heel strike) -> -extension (~-0.28 rad at push-off).
      const hipFlex = 0.34 * Math.cos(th - 0.2) + 0.08 * Math.cos(2 * th - 0.5) + 0.06;
      // Knee: small stance absorption wave (~0.16 rad at u=0.14), big swing flexion (~1.05 rad at u=0.76).
      const stanceFlex = 0.16 * Math.exp(-(((u - 0.14) / 0.11) ** 2));
      const swingFlex = 1.06 * Math.exp(-(((u - 0.75) / 0.15) ** 2));
      const kneeFlex = stanceFlex + swingFlex + 0.04;
      // Ankle: slight dorsiflexion at heel strike, plantarflexion push-off at u=0.58, clearance at swing.
      const anklePlantar =
        0.28 * Math.exp(-(((u - 0.58) / 0.1) ** 2)) -
        0.14 * Math.exp(-(((u - 0.85) / 0.14) ** 2)) -
        0.08 * Math.exp(-(((u - 0.05) / 0.08) ** 2));
      // Toe extension during terminal stance roll-off (u ~ 0.52).
      const toeExt = 0.32 * Math.exp(-(((u - 0.52) / 0.09) ** 2));
      return { hipFlex, kneeFlex, anklePlantar, toeExt };
    };

    const L = legAngles(pL);
    const R = legAngles(pR);

    // Pelvic kinematics: Trendelenburg list (drops on swing side), axial yaw, lateral weight shift, vertical bounce.
    const pelvisYaw = 0.13 * Math.cos(w);
    const pelvisRoll = 0.065 * Math.sin(w);
    const pelvisPitch = 0.045 + 0.022 * Math.cos(2 * w);
    const comLat = 0.022 * Math.sin(w);
    // Double-frequency COM bounce: lowest at double-support (u=0, 0.5), highest at midstance (u=0.25, 0.75).
    const comVert = -0.028 * (legLength / 0.84) + 0.024 * Math.sin(2 * w - 0.35);

    add("hips", pelvisPitch, pelvisYaw, pelvisRoll);
    add("left_leg", -L.hipFlex, -0.04 * Math.cos(w), -0.03 - 0.04 * Math.sin(w));
    add("left_knee", L.kneeFlex, 0, 0);
    add("left_foot", L.anklePlantar, 0, 0.03 * Math.sin(w));
    add("left_toe_base", -L.toeExt, 0, 0);

    add("right_leg", -R.hipFlex, 0.04 * Math.cos(w), 0.03 - 0.04 * Math.sin(w));
    add("right_knee", R.kneeFlex, 0, 0);
    add("right_foot", R.anklePlantar, 0, 0.03 * Math.sin(w));
    add("right_toe_base", -R.toeExt, 0, 0);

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
    add("left_arm", -0.34 * lSwing, 0.04 * lSwing, 0.05);
    add("right_arm", -0.34 * rSwing, -0.04 * rSwing, -0.05);
    add("left_elbow", -0.22 - 0.34 * Math.max(0, lSwing), 0, 0);
    add("right_elbow", -0.22 - 0.34 * Math.max(0, rSwing), 0, 0);

    return {
      rotations: rot,
      rootOffset: [comLat, comVert, 0],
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
  const cycle = (time / 4.8) * TAU;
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

  add("spine_1", 0.12 * ease, 0.06 * Math.sin(cycle * 0.5), 0);
  add("spine_2", 0.1 * ease - 0.02 * breath, 0.08 * Math.sin(cycle * 0.5), 0);
  add("spine_3", 0.06 * ease - 0.02 * breath, 0, 0);
  add("neck", -0.2 * ease, 0, 0);
  add("head", -0.18 * ease, 0, 0);

  // Arms counterbalance forward & bend elbows deeply (biceps/deltoid/pec & cubital folds without extreme shoulder over-twist).
  add("left_shoulder", 0, 0, 0.12 * ease + 0.04 * breath);
  add("right_shoulder", 0, 0, -0.12 * ease - 0.04 * breath);
  add("left_arm", -0.82 * ease - 0.18 * reach, -0.08 * ease, 0.24 * ease + 0.12 * reach);
  add("right_arm", -0.82 * ease - 0.18 * reach, 0.08 * ease, -0.24 * ease - 0.12 * reach);
  add("left_elbow", -1.25 * ease - 0.28 * (1 - reach), 0, 0);
  add("right_elbow", -1.25 * ease - 0.28 * (1 - reach), 0, 0);

  return {
    rotations: rot,
    rootOffset: [0, hipDrop, hipBack * 0.65],
    blink,
    breath,
    gazeYaw: gazeYaw * 0.4,
    gazePitch: clamp(gazePitch + 0.08 * ease, -0.15, 0.15),
  };
}
