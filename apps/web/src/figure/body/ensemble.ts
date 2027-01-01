import { easeQuintic, gesture, IDLE_SECONDS } from "./idle.ts";
import { clamp, mix } from "./model.ts";
import type { IdleStyle } from "./motion.ts";
import type { PoseFrame, Vec } from "./pose.ts";

const TAU = 2 * Math.PI;
export const ENSEMBLE_SECONDS = 2 * IDLE_SECONDS;
// Time into each dancer's second phrase, in seconds.
const LEAD_STRIKE = 12.87;
const REPLY_STRIKE = 13.54;

/** Place in the visible row, turn in the dance and sight lines to neighbours. */
export interface EnsemblePart {
  readonly index: number;
  readonly dancer: number;
  readonly previous: number | undefined;
  readonly next: number | undefined;
  /** Angle back from the row to either neighbour, negative in the rear line. */
  readonly depthAngle?: number;
}

const wrap = (time: number) => ((time % ENSEMBLE_SECONDS) + ENSEMBLE_SECONDS) % ENSEMBLE_SECONDS;

/** A look, a beat to notice it, then a nod in reply. Switch neighbours
 * on the shorter exchange so the middle of a row plays both ways. */
export function exchange(time: number, part: EnsemblePart, heading: number) {
  const clock = wrap(time);
  const half = clock % IDLE_SECONDS;
  const late = half > 12;
  const prefersNext = part.index % 2 === Number(late);
  const paired = (prefersNext ? part.next : part.previous) !== undefined;
  const right = paired ? prefersNext : !prefersNext;
  // The player turns each person in place. Project the fixed row into
  // their frame so the invitation changes hands smoothly through profile.
  const bearing = heading + (right ? -1 : 1) * (part.depthAngle ?? 0);
  const across = Math.cos(bearing);
  const direction = right ? across : -across;
  // A partner already in front needs less head turn than one behind
  // the shoulder. Keep the nod and smile even when looking straight on.
  const ahead = (right ? 1 : -1) * Math.sin(bearing);
  const behind = Math.min(0, ahead) ** 2;
  const look = direction * (1 - 0.39 * ahead + behind * (1.5 - behind));
  const watchNext =
    part.previous === undefined || (part.next !== undefined && part.dancer % 2 === 0);
  // Neighbours share a cue. The next pair across the stage picks it
  // up a little later, from the opposite end of the pair.
  const pair = Math.floor((part.index + Number(right)) / 2);
  const leads = pair % 2 === 0 ? right : !right;
  const answer = clock < IDLE_SECONDS ? !leads : leads;
  const delay = 0.24 * (pair % 3) + (answer ? 0.49 : 0);
  const t = (late ? (half - 19.47) * 1.23 : half - 0.16) - delay;
  const glance = (late || !paired ? 0.84 : 1) * gesture(t, 0.17, 1, 1.65, 2.64);
  const eyes = gesture(t, 0, 0.19, 1.52, 1.86);
  const nod = answer ? gesture(t, 0.9, 1.22, 1.3, 1.76) : 0;
  return {
    dancer: part.dancer,
    towards: watchNext ? across : -across,
    turn: look * glance,
    pitch: (right ? part.next! : part.previous!) * glance * (1 - behind ** 2),
    eyes: look * 0.36 * eyes,
    nod: 0.14 * nod,
    behind,
    across: direction * Math.abs(across) * (1 + behind),
    offer: answer || late || !paired ? 0 : gesture(t, 0.34, 1.28, 1.53, 2.83),
    shrug: late ? direction * gesture(t, 0.4, 1.26, 1.46, 2.48) : 0,
    smile: gesture(t, 0.58, 1.24, 2.18, 3.18),
  };
}

/** A rock onto the supporting leg, six alternating steps around, a
 * suspension at the back, then a quicker return. The loaded sole stays
 * put. Its partner peels up from the heel and lands on the ball. */
function footwork(
  turn: number,
  dip: number,
  tuck: number,
  side: number,
  scale: number,
  balance: number,
) {
  const out = (turn + 3.95) / 0.505;
  const back = (3.72 - turn) / 0.47;
  // Linger on the first step, then pick up the middle pair.
  const beat = Math.min(out, back);
  const travel = beat - 0.13 * Math.sin((Math.PI / 3) * beat);
  const pivot = -side * 2.69;
  // Open the stance for the forward hinge. Draw the toes back along
  // the same arc as the ribs come up, before changing weight.
  const across = gesture(dip, -3.49, -2.72, 2.35, 3.14);
  const point = Math.sin(Math.PI * (across + tuck));
  const height = 0.034 * scale;
  const foot = (s: number) => {
    const first = s === side ? 1 : 0;
    const stride = clamp((travel - first) / 2, 0, 3);
    const planted = Math.floor(stride);
    const u = clamp((2 * (stride - planted) - 0.024) / 0.952, 0, 1);
    const arc = out < back ? u : 1 - u;
    const lift = Math.sin(Math.PI * arc) ** 2.5;
    const open = s === side ? across : 0;
    const tap = s === side ? point : 0;
    // Keep a broader base under a large forward load.
    const toe = s === side ? tuck * (1 - balance) ** 2 : 0;
    const pitch = (0.125 + 0.08 * Math.cos(Math.PI * arc)) * lift + 0.22 * tap + 0.34 * toe;
    return {
      yaw: (pivot / 3) * (planted + easeQuintic(0, 1, u)),
      lift: height * (lift + tap),
      stance: {
        width: 0.76 + 0.3 * balance + 0.48 * open - 0.24 * toe,
        advance: scale * (-s * side * 0.037 + 0.058 * open + 0.026 * tap + 0.11 * toe),
        turnout: s * (0.16 + 0.115 * open + 0.13 * toe),
      },
      step: { pitch, toe: -0.88 * pitch },
    };
  };
  const left = foot(1);
  const right = foot(-1);
  const moving = gesture(travel, -1.32, 0.47, 5.53, 7.18);
  const transfer = side * Math.sin(Math.PI * clamp(travel, 0.5, 5.5));
  const ramp = (x: number) => x * x * (2 - x);
  const u = clamp(travel, 0, 6);
  const progress = u < 1 ? ramp(u) : u > 5 ? 6 - ramp(6 - u) : u;
  return {
    feet: [left, right] as const,
    yaw: (pivot * progress) / 6,
    moving,
    transfer,
    stride: (left.lift - right.lift) / height,
    point,
  };
}

/** Two passes with the focus changing hands. While one dancer folds
 * forward the other frames the face. The second takes the turn while
 * the first settles. Only the exchanges use the shared stage clock. */
export function ensembleIdle(
  time: number,
  cue: ReturnType<typeof exchange>,
  phase: number,
  legLength: number,
  style: Exclude<IdleStyle, "relaxed">,
  chest: number,
  balance: number,
  face: Pick<PoseFrame, "breath" | "blink" | "gazeYaw" | "gazePitch">,
): PoseFrame {
  const reply = cue.dancer % 2 === 1;
  const rightHip = reply ? style.rightHip : undefined;
  const side = rightHip ? -1 : 1;
  const pair = Math.floor(cue.dancer / 2);
  // Let the next pair enter as the first rises. Even identical figures
  // keep separate accents while all four can still meet each other's eyes.
  const lag = 0.25 * Math.sin(phase) + 3.36 * (pair % 2) + 0.64 * Math.sin(pair * 2.4);
  const t = wrap(time + (reply ? IDLE_SECONDS : 0) - lag);
  const p = (t * TAU) / ENSEMBLE_SECONDS;
  const { breath } = face;
  const scale = legLength / 0.84;
  const clearance = Math.max(chest, 0.63 * style.fullness);
  const room = clearance * (0.32 + 0.68 * balance);
  const free = (1 - Math.max(0.6 * chest, 0.27 * style.fullness)) * (1 - 0.49 * balance);
  const drift = Math.sin(5 * p + phase);
  const rot = new Map<string, Vec>();

  // Sit back diagonally, offer one shoulder, then unwind vertebra by
  // vertebra. A little suspension separates the two groups of pulses.
  const dip = (t - (reply ? 5.89 : 6.42)) * (reply ? 1.09 : 1);
  const soften = gesture(dip, -3.09, -1.36, 1.22, 2.92);
  const hinge = free * gesture(dip, -2.86, -1.01, 1.21, 2.77);
  const fold = free * gesture(dip, -2.45, -0.93, 1.44, 2.98);
  const rise = free * gesture(dip, 1.51, 2.6, 2.83, 3.98);
  const arch = free * gesture(dip, -1.03, -0.3, 0.25, 1.24);
  const rhythm = TAU * (dip * (reply ? 2.31 : 2.06) + 0.105 * dip ** 2);
  const shimmy =
    free *
    (gesture(dip, -1.34, -0.87, -0.32, 0.31) +
      (reply ? 0.65 : 0.87) * gesture(dip, -0.07, 0.43, 0.89, 1.49));
  const shake = side * shimmy * Math.sin(rhythm);
  const pulse = shimmy * Math.cos(rhythm);

  // The head stays with the audience through the first steps. A hip
  // accent meets the palm, followed by a softer counter-movement.
  const turn = t - IDLE_SECONDS - (reply ? REPLY_STRIKE : LEAD_STRIKE);
  // Settle on the ball of one foot for the second exchange. The heel
  // lowers only after that foot has left the floor for the return step.
  const tuck = gesture(t, 17.81, 18.72, 21.29, 22.27);
  const { feet, yaw, moving, transfer, stride, point } = footwork(
    turn,
    dip,
    tuck,
    side,
    scale,
    balance,
  );
  const back = gesture(turn, -1.56, -0.77, 0.88, 1.66);
  const spot = gesture(turn, -3.74, -1.85, 1.6, 3.52);
  const reach = gesture(turn, -1.56, -0.61, 0.47, 1.46);
  const draw = gesture(turn, -1.02, -0.27, -0.23, -0.017);
  const press = gesture(turn, -0.165, -0.016, 0.018, 0.21);
  const recoil = gesture(turn, 0.021, 0.27, 0.33, 1.08);
  const hit = gesture(turn, -0.54, -0.04, 0.01, 0.38) - 0.53 * recoil;

  // Shift between long and short lines, with an occasional dragging
  // figure eight and two off-beat hip bumps on the way into the turn.
  const pose =
    0.77 -
    1.55 * gesture(t, 1.18, 3.28, 9.54, 11.85) -
    1.43 * gesture(t, 15.42, 17.82, 21.28, 23.73) -
    1.57 * gesture(t, 26.26, 28.88, 34.39, 39.46) -
    1.52 * gesture(t, 41.79, 43.51, 45.37, 47.91);
  const sway = gesture(t, 9.18, 10.77, 13.66, 15.68) + gesture(turn, -9.05, -7.21, -5.13, -3.89);
  const circle = TAU * (t / (reply ? 2.31 : 2.65) + 0.039 * drift);
  const bump =
    gesture(turn, -6.19, -5.8, -5.75, -5.28) - 0.86 * gesture(turn, -5.36, -4.98, -4.92, -4.48);
  const poised = side * (pose + 0.14 * drift) * (1 - 0.82 * soften) + 0.15 * cue.turn;
  const circleShift = side * (0.91 * Math.sin(circle) + 0.37 * bump);
  const lean = mix(mix(poised, circleShift, sway), side * (0.18 + 0.52 * hit), back);
  const shift = mix(mix(lean, transfer, moving), -0.91 * side, point + (1 - point) * 0.6 * tuck);
  const lateral = scale * (0.092 * shift + 0.014 * side * hinge + 0.004 * shake);
  const retreat =
    scale * (0.151 * hinge + 0.031 * back + 0.027 * sway * Math.sin(2 * circle) - 0.006 * breath);
  const drop =
    scale *
    (0.012 +
      0.024 * balance +
      0.026 * soften * free +
      0.007 * pulse +
      0.012 * recoil +
      0.018 * sway * (1 + Math.cos(2 * circle)) +
      0.008 * moving);
  const roll = (0.157 - 0.092 * moving - 0.078 * back) * shift + 0.047 * side * bump;
  const twist =
    (0.174 - 0.142 * moving) * shift +
    side * (0.153 * sway * Math.cos(circle) - 0.097 * back - 0.078 * hit);
  const pitch =
    0.041 + 0.524 * hinge + 0.077 * back - 0.031 * breath + 0.063 * sway * Math.sin(2 * circle);
  rot.set("hips", [pitch, twist, roll]);

  // Keep most of the counter-turn in everyday poses. During the reach
  // and release let the neck take over as the load pulls the ribs forward.
  const maxRelief = 0.25 + 0.75 * balance * spot;
  const counter =
    (1 - Math.min(maxRelief, (1 + 1.8 * spot) * Math.sqrt(balance) + 0.23 * clearance)) *
    (-1.19 * twist + 0.53 * side * spot + 0.123 * shake - 0.08 * side * bump + 0.27 * cue.turn);
  const flex =
    0.459 * fold - 0.04 * arch - 0.098 * rise - 0.065 * breath - 0.058 * back + 0.024 * pulse;
  const curve = 0.105 * sway * shift - 0.071 * side * fold - 0.061 * cue.turn;
  rot.set("spine_1", [0.48 * flex, 0.2 * counter, -0.62 * roll + 0.45 * curve]);
  rot.set("spine_2", [0.31 * flex, 0.35 * counter, -0.46 * roll + 0.33 * curve + 0.016 * shake]);
  rot.set("spine_3", [
    0.21 * flex + 0.019 * drift,
    0.45 * counter,
    -0.37 * roll + 0.22 * curve + 0.032 * shake,
  ]);

  // A brief look down before the dive, chin up on the shimmy. Let the
  // leading elbow draw a fan beside the face on the partner's downbeat.
  const peek = gesture(dip, -3.18, -2.51, -2.26, -1.45);
  const fan = gesture(t, 27.1, 28.83, 29.72, 31.52);
  const frame = gesture(t, 15.14, 16.51, 16.92, 18.46);
  const trace = gesture(t, 41.92, 43.38, 44.16, 46.25);
  // Catch the other's turn out of the corner of the eye. The eyes go
  // first, then the chin follows and the smile lingers after the accent.
  const watch = t - (reply ? LEAD_STRIKE : REPLY_STRIKE);
  const follow = cue.towards * gesture(watch, -0.75, -0.07, 0.19, 1.08);
  const look =
    1.12 * side * spot +
    0.91 * cue.turn +
    0.095 * drift -
    0.097 * shake -
    0.153 * side * fan +
    0.55 * follow;
  const lift =
    -0.457 * hinge -
    0.35 * fold +
    0.16 * fan +
    0.042 * breath +
    0.19 * peek +
    cue.nod +
    0.79 * cue.pitch -
    0.048 * back +
    0.19 * Math.abs(follow);
  const tilt =
    0.194 * shift +
    side * (0.149 * fold - 0.18 * spot + 0.27 * fan - 0.21 * frame - 0.14 * trace) -
    0.11 * cue.turn;
  rot.set("neck", [0.45 * lift, 0.47 * look, 0.39 * tilt]);
  rot.set("head", [0.55 * lift + 0.018 * drift, 0.53 * look, 0.61 * tilt - 0.038 * shake]);

  const flick = gesture(t, 29.52, 30.12, 30.31, 31.69);
  const trail = gesture(t, 43.74, 44.72, 44.89, 46.51);
  const uncurl = gesture(t, 16.35, 17.24, 17.4, 18.83);
  const flourish = gesture(dip, 1.27, 2.83, 3.09, 4.65);
  const release = gesture(turn, 2.76, 3.95, 4.36, 5.69);
  const offer = cue.offer * (1 - 0.55 * clearance);
  const open: [number, number] = [0, 0];
  for (const [name, s] of [
    ["left", 1],
    ["right", -1],
  ] as const) {
    const palm = s === side ? reach : 0;
    const high = (s !== side ? fan : 0.77 * trace) * (1 - clearance);
    const wave = (s !== side ? flick : 0.73 * trail) * (1 - clearance);
    const fanOut = s === side ? frame * (1 - 0.74 * clearance) : 0;
    const unfurl = s === side ? uncurl : 0;
    const invite = Math.max(0, s * cue.across) * offer;
    // Both arms trail when the neighbour is directly behind. The
    // offering elbow leads the wrist around as that shoulder turns.
    const reachBack = cue.behind * (0.55 * offer + 0.72 * invite);
    // Open to the outside of the pair on the return. The other
    // dancer's hand is already travelling through the space between.
    const sweep =
      (s === side ? flourish + 0.42 * release : 0.23 * flourish + 0.83 * release) *
      (1 - 0.54 * clearance);
    const rest =
      (1 - soften) *
      (1 - moving) *
      (1 - high) *
      (1 - palm) *
      (1 - fanOut) *
      (1 - invite) *
      (1 - sweep) *
      (1 - clearance) *
      easeQuintic(-0.15, 0.79, s * lean);
    // Let the free hand float out to clear the thigh as that knee lifts.
    const float = (0.045 + 0.022 * moving) * easeQuintic(0, 0.85, -s * shift) * (1 - clearance);
    const shrug =
      0.038 * breath + 0.026 * pulse + s * (0.039 * shake - 0.05 * shift + 0.082 * cue.shrug);
    rot.set(`${name}_shoulder`, [
      -0.03 * hinge + 0.03 * invite,
      0.056 * shake + s * (0.24 * high - 0.055 * invite - 0.11 * fanOut),
      s *
        (shrug +
          0.114 * high +
          0.058 * rest -
          0.049 * fold +
          0.235 * palm * (1 - 0.9 * chest) +
          0.061 * sweep +
          0.145 * fanOut),
    ]);
    rot.set(`${name}_arm`, [
      0.106 * s * stride * (1 - 0.42 * clearance) -
        0.43 * hinge -
        0.029 * arch +
        0.075 * room * (1 - palm) -
        0.89 * high +
        0.127 * rest +
        1.12 * reachBack -
        0.18 * invite -
        0.065 * sweep -
        0.52 * fanOut,
      s *
        (-0.51 * high +
          0.039 * rest -
          0.083 * fold +
          0.19 * invite +
          0.58 * reachBack +
          0.285 * fanOut) +
        0.057 * shake,
      s *
        (0.22 * hinge +
          0.35 * high +
          0.29 * room * (1 - palm) +
          0.091 * rest +
          0.193 * invite +
          0.42 * reachBack +
          0.257 * sweep +
          0.36 * fanOut +
          float -
          0.72 * shrug) +
        0.07 * shift -
        0.174 * shake,
    ]);
    const bend =
      0.089 +
      0.47 * fold +
      0.415 * rest +
      1.09 * high +
      0.25 * sweep +
      0.83 * invite +
      0.98 * fanOut;
    rot.set(`${name}_elbow`, [
      -0.86 * bend,
      s * (-0.52 * bend + 0.89 * invite + 0.92 * fanOut),
      -s *
        (0.419 * fold +
          0.428 * rest +
          0.05 * high -
          0.12 * sweep -
          0.16 * fanOut -
          0.34 * reachBack),
    ]);
    rot.set(`${name}_hand`, [
      0.105 * drift +
        0.23 * sweep -
        0.62 * high +
        0.38 * wave -
        0.29 * invite -
        0.5 * fanOut +
        0.46 * unfurl,
      s * (-0.14 * hinge - 0.24 * high - 0.18 * rest + 0.41 * wave + 0.46 * invite + 0.34 * unfurl),
      -s *
        (0.196 * fold +
          0.26 * sweep +
          0.21 * rest +
          0.39 * high -
          0.32 * wave -
          0.26 * invite +
          0.32 * fanOut -
          0.26 * reachBack -
          0.39 * unfurl) -
        0.062 * shift,
    ]);
    open[s === 1 ? 0 : 1] =
      0.145 +
      0.27 * soften +
      0.36 * wave +
      0.33 * invite +
      0.25 * sweep +
      0.17 * rest +
      0.46 * unfurl;
  }

  // Soften the eyelids into the held poses without interrupting a blink.
  const blink = face.blink + (1 - face.blink) * (0.16 * tuck + 0.13 * frame + 0.1 * trace);
  const smile =
    0.12 +
    0.59 * cue.smile +
    0.69 * soften +
    0.65 * spot +
    0.48 * fan +
    0.26 * tuck +
    0.32 * frame +
    0.23 * trace +
    0.22 * sway +
    0.55 * gesture(watch, -0.12, 0.36, 0.83, 1.71);
  const brow =
    0.49 * Math.abs(cue.turn) + 0.41 * peek + 0.48 * gesture(turn, -0.54, -0.09, 0.11, 0.67);
  return {
    rotations: rot,
    rootYaw: yaw,
    rootOffset: [
      lateral * Math.cos(yaw) - retreat * Math.sin(yaw),
      -drop,
      -lateral * Math.sin(yaw) - retreat * Math.cos(yaw),
    ],
    feet,
    ...(reach > 0
      ? {
          hipHold: {
            side: side === 1 ? "left" : "right",
            point: rightHip ?? style.hip,
            weight: reach,
            press,
            lift: (draw + 0.74 * recoil) * (1 - 0.1 * clearance),
          },
        }
      : {}),
    openHands: open,
    gazeYaw:
      0.48 * face.gazeYaw +
      cue.eyes +
      0.27 * side * spot -
      0.079 * drift +
      0.11 * side * fan +
      0.28 * cue.towards * gesture(watch, -0.92, -0.74, 0.15, 0.43),
    gazePitch: face.gazePitch + 0.21 * cue.pitch + 0.1 * peek - 0.15 * hinge - 0.09 * fan,
    expression: [
      Math.min(1, smile),
      brow * (1 - blink),
      0.17 * breath + 0.22 * smile + 0.117 * shimmy,
    ],
    breath,
    blink,
  };
}
