import { clamp, mix } from "./model.ts";
import type { PoseFrame, Vec } from "./pose.ts";

const TAU = 2 * Math.PI;
export const IDLE_SECONDS = 24;

/** Start and finish an accent at zero speed and acceleration. */
export function easeQuintic(start: number, end: number, t: number): number {
  const u = clamp((t - start) / (end - start), 0, 1);
  return u ** 3 * (10 + u * (6 * u - 15));
}

export const gesture = (t: number, start: number, inAt: number, outAt: number, end: number) =>
  easeQuintic(start, inAt, t) - easeQuintic(outAt, end, t);

function idleExpression(t: number, breath: number, blink: number): Vec {
  const smile =
    0.75 * gesture(t, 0.45, 1.8, 2.4, 3.5) +
    0.91 * gesture(t, 3.6, 4.65, 5.85, 7.7) +
    0.83 * gesture(t, 10.1, 11.6, 13.85, 15.6) +
    0.63 * gesture(t, 16.4, 17.65, 18.5, 21.3);
  const brow =
    0.52 * gesture(t, 0.7, 1.16, 1.36, 1.94) +
    0.65 * gesture(t, 3.55, 4.14, 4.6, 5.35) +
    0.6 * gesture(t, 12.7, 13.07, 13.32, 13.94) +
    0.44 * gesture(t, 16.6, 17.12, 17.35, 18.2);
  return [smile, brow * (1 - blink), 0.21 * breath + 0.3 * smile];
}

/** Three pairs of steps out and back. The pelvis moves through double
 * support while each planted foot keeps a constant position and heading. */
function turnSteps(t: number, scale: number) {
  const count = 6;
  const out = (t - 9.35) / 0.5;
  const back = (17.82 - t) / 0.46;
  const travel = Math.min(out, back);
  const pivot = -2.72;
  const height = 0.032 * scale;
  const foot = (first: number) => {
    let steps = 0;
    let lift = 0;
    let pitch = 0;
    for (let i = first; i < count; i += 2) {
      const stride = clamp((travel - i - 0.04) / 0.92, 0, 1);
      steps += easeQuintic(0, 1, stride);
      if (stride > 0 && stride < 1) {
        // Lead with the heel, then level the sole before landing.
        const swing = out < back ? stride : 1 - stride;
        lift = Math.sin(Math.PI * swing) ** 2.5;
        pitch = lift * (0.12 + 0.095 * Math.cos(Math.PI * swing));
      }
    }
    const sign = first === 0 ? -1 : 1;
    return {
      yaw: (pivot * steps * 2) / count,
      lift: height * lift,
      stance: { width: 0.7, advance: -sign * 0.042 * scale, turnout: sign * 0.13 },
      ...(lift > 0 ? { step: { pitch, toe: -0.92 * pitch } } : {}),
    };
  };
  const left = foot(1);
  const right = foot(0);
  const stepping = gesture(travel, -1.35, 0.48, 5.52, 7.4);
  const transfer = stepping * Math.sin(Math.PI * clamp(travel, 0.5, 5.5));
  // Match a linear turn at the end of the first step, easing into and
  // out of the rotation without stopping the torso over each footprint.
  const ramp = (u: number) => u ** 3 * (6 - 8 * u + 3 * u ** 2);
  const u = clamp(travel, 0, count);
  const progress = u < 1 ? ramp(u) : u > count - 1 ? count - ramp(count - u) : u;
  const step = (left.lift - right.lift) / height;
  return { left, right, stepping, transfer, step, yaw: (pivot * progress) / count };
}

/** A weight change leads each phrase. The neck, wrists and fingertips
 * finish it in succession. Only the rig drives the moving tissue. */
export function danceIdle(
  t: number,
  phase: number,
  legLength: number,
  hip: Vec,
  clearance: number,
  balance: number,
  face: Pick<PoseFrame, "breath" | "blink" | "gazeYaw" | "gazePitch">,
): PoseFrame {
  const rot = new Map<string, Vec>();
  const { breath, blink } = face;
  const scale = legLength / 0.84;
  const p = (t * TAU) / IDLE_SECONDS;
  const drift = Math.sin(3 * p + phase);
  const { left, right, stepping, transfer, step, yaw } = turnSteps(t, scale);
  const rear = gesture(t, 11.58, 12.68, 14.4, 15.68);
  const lookBack = gesture(t, 9.84, 11.87, 14.96, 17.46);
  const reach = gesture(t, 11.51, 12.52, 13.41, 14.46);
  const windup = gesture(t, 12.29, 12.82, 12.86, 13.055);
  const press = gesture(t, 12.9, 13.055, 13.078, 13.3);
  const recoil = gesture(t, 13.075, 13.31, 13.34, 13.93);

  // The knees soften first. Send the seat back, tip the pelvis, then
  // ripple up through the ribs. Leave room for a heavy overhang.
  const free = (1 - 0.56 * clearance) * (1 - 0.5 * balance);
  const dip = gesture(t, 2.35, 3.96, 5.84, 6.96);
  const hinge = free * gesture(t, 2.56, 4.23, 5.79, 7.04);
  const fold = free * gesture(t, 2.85, 4.38, 5.89, 6.73);
  const arch = free * gesture(t, 4.25, 4.96, 5.46, 6.52);
  const rise = gesture(t, 5.92, 6.82, 6.95, 7.74);
  const glance = gesture(t, 2.07, 2.86, 3.09, 3.9);
  // Opposite shoulders come forward in turn. Tighten the rhythm as
  // the amplitude falls away and leave the last beat free to settle.
  const beat = t - 4.22;
  const rhythm = TAU * beat * (1.96 + 0.16 * beat);
  const shimmy = free * gesture(t, 3.87, 4.34, 5.12, 5.84);
  const shake = shimmy * Math.sin(rhythm);
  const bounce = shimmy * Math.cos(rhythm);

  // A slow figure eight, punctuated by two hip accents and a delayed
  // answer to the palm. The shoulders oppose the loaded side.
  const sway = gesture(t, 6.43, 7.12, 8.86, 9.87);
  const circle = TAU * ((t - 6.7) / 1.88);
  const bump = gesture(t, 6.86, 7.17, 7.23, 7.68) - gesture(t, 7.8, 8.11, 8.16, 8.58);
  const answer =
    gesture(t, 12.6, 13.01, 13.05, 13.32) - 0.62 * gesture(t, 13.05, 13.29, 13.37, 13.98);
  const pose =
    0.8 -
    1.62 * gesture(t, 0.8, 2.38, 4, 6.4) -
    1.75 * gesture(t, 17.13, 18.53, 18.7, 22.97) +
    0.43 * gesture(t, 18.62, 19.55, 19.62, 20.98);
  const rest = (pose + 0.11 * drift) * (1 - 0.91 * dip);
  const sweep = mix(rest, 0.74 * Math.sin(circle) + 0.47 * bump, sway);
  const shift = mix(mix(sweep, 0.24 + 0.39 * answer, rear), transfer, stepping);
  const lateral = scale * ((0.087 + 0.014 * stepping) * shift + 0.004 * shake);
  const back =
    scale * (0.15 * hinge + 0.027 * rear + 0.019 * sway * Math.cos(2 * circle) - 0.006 * breath);
  const drop =
    scale *
    (0.013 +
      0.024 * dip * free +
      0.007 * bounce +
      0.019 * sway * (1 - Math.cos(2 * circle)) +
      0.009 * recoil);
  const roll = (0.139 - 0.077 * stepping - 0.067 * rear) * shift + 0.035 * bump;
  const twist = (0.155 - 0.125 * stepping) * shift + 0.131 * sway * Math.cos(circle) - 0.105 * rear;
  const pitch =
    0.045 + 0.53 * hinge + 0.055 * rear + 0.055 * sway * Math.sin(2 * circle) - 0.026 * breath;
  rot.set("hips", [pitch, twist, roll]);

  // A heavier chest needs room below the turning rib cage even before
  // the arms start to meet its sides. Keep the look over the shoulder.
  const limit = Math.min(0.24, Math.sqrt(balance) + 0.24 * clearance);
  const counter = (1 - limit) * (-1.24 * twist + 0.515 * lookBack + 0.117 * shake - 0.083 * bump);
  const flex =
    0.41 * fold - 0.124 * arch - 0.076 * breath - 0.084 * rise - 0.047 * rear + 0.02 * bounce;
  // Keep the rib cage poised above the supporting leg as the hip passes it.
  const sideBend = sway * (0.088 * shift + 0.03 * bump);
  rot.set("spine_1", [0.46 * flex, 0.24 * counter, -0.58 * roll + 0.62 * sideBend]);
  rot.set("spine_2", [0.34 * flex, 0.37 * counter, -0.48 * roll + 0.38 * sideBend + 0.019 * shake]);
  rot.set("spine_3", [0.2 * flex + 0.012 * drift, 0.39 * counter, -0.36 * roll + 0.026 * shake]);

  const coy = gesture(t, 17.52, 18.93, 19.09, 20.84);
  const look = 1.14 * lookBack + 0.104 * drift - 0.21 * coy - 0.08 * shake;
  const nod =
    0.23 * glance -
    0.39 * hinge -
    0.35 * fold +
    0.097 * arch +
    0.049 * breath +
    0.23 * coy -
    0.052 * rear;
  const tilt = 0.18 * shift + 0.116 * hinge - 0.21 * lookBack + 0.091 * rise + 0.28 * coy;
  rot.set("neck", [0.51 * nod, 0.46 * look, 0.46 * tilt]);
  rot.set("head", [0.49 * nod + 0.022 * drift, 0.54 * look, 0.54 * tilt - 0.04 * shake]);

  // The elbows frame the thighs through the dip. On the way back,
  // trace a curve past the chin, letting the fingers unfurl last.
  const frame = gesture(t, 17.23, 18.97, 19.18, 21.06);
  const curl = gesture(t, 17.06, 18.84, 19.21, 21.46);
  const wrist = gesture(t, 17.5, 18.92, 19.28, 21.59);
  const flick = gesture(t, 19.12, 19.97, 20.05, 21.32);
  const fingers = gesture(t, 19.28, 20.11, 20.23, 21.52);
  const open = gesture(t, 2.2, 4.12, 5.85, 7.68);
  for (const [side, s] of [
    ["left", 1],
    ["right", -1],
  ] as const) {
    const fan =
      s < 0 ? gesture(t, 5.83, 6.98, 7.28, 8.44) : 0.64 * gesture(t, 6.18, 7.63, 7.99, 9.04);
    const high = side === "right" ? 1 - 0.9 * clearance : 0;
    const lift = high * frame;
    const flourish = high * wrist;
    const palm = side === "left" ? reach : 0;
    const restHand = side === "left" ? 1 - gesture(t, 0.87, 2.87, 20.54, 22.89) : rear;
    const shrug = 0.034 * breath + 0.024 * bounce + s * (0.035 * shake - 0.043 * shift);
    const out = 0.09 * fan + 0.11 * lift + 0.09 * restHand - 0.06 * fold;
    const room = clearance * (0.29 + 0.71 * balance) * (1 - palm);
    // Keep the collarbone lower for a wide reach so the elbow can bend
    // through contact without pinching the back of the shoulder.
    rot.set(`${side}_shoulder`, [
      -0.025 * hinge - 0.02 * lift,
      0.044 * shake - 0.31 * lift + s * 0.02 * fold,
      s * (shrug + out + 0.25 * palm * (1 - clearance)),
    ]);
    rot.set(`${side}_arm`, [
      0.115 * s * step -
        0.31 * hinge +
        0.062 * arch +
        (0.14 - 0.4 * palm) * room -
        0.91 * lift +
        0.17 * restHand,
      s * (-0.65 * lift + 0.03 * restHand - 0.075 * fold) + 0.055 * shake,
      s * (0.19 * hinge + 0.23 * fan + 0.32 * lift - 0.73 * shrug + 0.14 * room + 0.09 * restHand) +
        0.068 * shift -
        0.184 * shake,
    ]);
    const bend = 0.078 + 0.46 * fold + 0.48 * restHand + 1.04 * high * curl + 0.28 * fan;
    rot.set(`${side}_elbow`, [
      -0.84 * bend,
      -s * 0.54 * bend,
      -s * (0.39 * fold + 0.54 * restHand + 0.02 * lift),
    ]);
    rot.set(`${side}_hand`, [
      0.12 * drift + 0.27 * fan - 0.69 * flourish + 0.41 * high * flick,
      s * (-0.1 * hinge - 0.22 * flourish - 0.17 * restHand + 0.42 * high * flick),
      -s * (0.18 * fold + 0.23 * fan + 0.16 * restHand + 0.39 * flourish - 0.34 * high * flick) -
        0.064 * shift,
    ]);
  }
  return {
    rotations: rot,
    rootYaw: yaw,
    ...(reach > 0
      ? { hipHold: { point: hip, weight: reach, press, lift: windup + 0.73 * recoil } }
      : {}),
    openHands: [0.14 + 0.24 * open, 0.19 + 0.24 * open - 0.13 * curl + 0.31 * fingers],
    rootOffset: [
      lateral * Math.cos(yaw) - back * Math.sin(yaw),
      -drop,
      -lateral * Math.sin(yaw) - back * Math.cos(yaw),
    ],
    feet: [left, right],
    blink,
    breath,
    // Keep timed smiles and brow accents in the same phrase as the limbs.
    expression: idleExpression(t, breath, blink),
    gazeYaw: 0.56 * face.gazeYaw + 0.24 * lookBack + 0.15 * coy - 0.081 * drift,
    gazePitch: face.gazePitch + 0.09 * glance - 0.135 * hinge - 0.063 * coy,
  };
}
