import { mix } from "./model.ts";
import type { SoleLandmark, Vec } from "./pose.ts";

/** Limit the reach of a secondary attachment as adjoining segments move apart. */
export const FOLD_TRAVEL = 0.12;

/** Cap travel between the two frames. A fourth-power roll-off
 * preserves small motions. */
export function ribWeight(follow: number, x: number, y: number, z: number) {
  const r2 = (x * x + y * y + z * z) / FOLD_TRAVEL ** 2;
  return follow / Math.sqrt(Math.sqrt(1 + r2 * r2));
}

interface Site {
  readonly wall: Vec;
  readonly skin: Vec;
  readonly normal: Vec;
}

/** Unloaded surface and deep support in the owning bone's rest frame.
 * The force scale is constrained modulus (Pa) times tributary area (m²). */
export interface GroundPatch extends Site {
  readonly attachment?: Site & { joint: number; follow: number };
  /** Rigid stop along wall → skin. Negative inside a yielding muscle. */
  readonly margin: number;
  readonly depth: number;
  readonly force: number;
}

export interface GroundSupport {
  readonly soles: readonly SoleLandmark[];
  /** Share of indentation below the cage and minimum remaining layer fraction, per column. */
  readonly fascia: Float32Array<ArrayBuffer>;
  /** Fitted center of volume in pelvic coordinates. */
  readonly center: Vec;
  readonly weightN: number;
  readonly segments: readonly {
    readonly joint: number;
    readonly center: Vec;
    readonly radius: number;
    readonly rigid: readonly Vec[];
    readonly patches: readonly GroundPatch[];
  }[];
}

interface Contact {
  y: number;
  arm: number;
  inverseDepth: number;
  force: number;
}

type Transform = (joint: number, p: Vec, vector?: boolean) => Vec;

const between = (a: Vec, b: Vec, t: number): Vec => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];

function solePoint(lm: SoleLandmark, point: Transform): Vec {
  const p = point(lm.joint, lm.p);
  return lm.toeJoint !== undefined && lm.pToe && lm.toeWeight
    ? between(p, point(lm.toeJoint, lm.pToe), lm.toeWeight)
    : p;
}

/** Lower a suspended, unkeyed chain to first contact. The two legs
 * share an angle so the upper leg cannot fall through the lower one.
 * The neck extends in the opposite direction along the spine. */
export function floorSwing(
  ground: GroundSupport,
  point: Transform,
  pivots: ReadonlyMap<number, Vec>,
  axis: Vec,
  height: number,
  range: number,
) {
  const direction = Math.sign(range);
  let limit = Math.tan(Math.abs(range) / 2);
  const bound = (origin: Vec, p: Vec) => {
    const d = direction * ((origin[0] - p[0]) * axis[0] + (origin[2] - p[2]) * axis[2]);
    if (d <= 0) return;
    // At first contact, h + y cos(a) - d sin(a) = 0. Solve for
    // tan(a/2) using the near root, without subtracting close lengths.
    const h = origin[1] - height;
    const y = p[1] - origin[1];
    const det = d * d + y * y - h * h;
    if (det >= 0) limit = Math.min(limit, Math.max(0, (p[1] - height) / (d + Math.sqrt(det))));
  };
  if (range > 0) {
    for (const lm of ground.soles) {
      const pivot = pivots.get(lm.joint);
      if (pivot) bound(pivot, solePoint(lm, point));
    }
  }
  for (const { joint, rigid, patches } of ground.segments) {
    const pivot = pivots.get(joint);
    if (!pivot) continue;
    for (const p of rigid) bound(pivot, point(joint, p));
    for (const p of patches) bound(pivot, point(joint, p.skin));
  }
  return direction * 2 * Math.atan(limit);
}

/** An upper arm can move several centimetres relative to the chest.
 * The support and the moving cage must follow the same part of that
 * motion or a suspended shoulder can take the entire upper-body load. */
function place(p: GroundPatch, joint: number, point: Transform) {
  let wall = point(joint, p.wall);
  let skin = point(joint, p.skin);
  let normal = point(joint, p.normal, true);
  const r = p.attachment;
  if (r) {
    const b = point(r.joint, r.wall);
    const w = ribWeight(r.follow, b[0] - wall[0], b[1] - wall[1], b[2] - wall[2]);
    wall = between(wall, b, w);
    skin = between(skin, point(r.joint, r.skin), w);
    normal = between(normal, point(r.joint, r.normal, true), w);
  }
  return { skin, normal, core: between(wall, skin, p.margin), depth: p.depth, force: p.force };
}

/**
 * Quasi-static elastic foundation contact (ArtiSynth LinearElasticContact).
 * A plane at height h indents a patch by max(0, h - y). Integrate the
 * logarithmic compression stress over the downward projected area. Continue
 * along the tangent beyond 90% to keep the law finite at grazing angles.
 * The first rigid contact carries any load left at the hard support limit.
 */
export function balanceLoad(
  weightN: number,
  contacts: readonly Contact[],
  limit: number,
  lever: number,
) {
  let low = limit;
  for (const p of contacts) low = Math.min(low, p.y);
  let high = limit;
  let height = limit;
  for (let step = 0; ; step++) {
    let force = 0,
      moment = 0;
    for (const p of contacts) {
      const strain = (height - p.y) * p.inverseDepth;
      if (strain <= 0) continue;
      const f = p.force * (strain < 0.9 ? -Math.log1p(-strain) : Math.LN10 + 10 * (strain - 0.9));
      force += f;
      moment += f * p.arm;
    }
    if (height === limit && force <= weightN)
      return { height, moment: moment + (weightN - force) * lever };
    if (high - low <= 1e-6 || step === 24) return { height, moment };
    if (force < weightN) low = height;
    else high = height;
    height = (low + high) * 0.5;
  }
}

/** Project the fitted supports onto the vertical plane along the spine.
 * Near horizontal, allow a small rotation about the pelvis until the
 * support moment vanishes. Otherwise one palm or heel can bear every
 * newton while the rest of the body hangs in space. */
export function supportPlane(
  ground: GroundSupport,
  point: Transform,
  origin: Vec,
  axis: Vec,
  release: number,
) {
  const arm = (p: Vec) => (p[0] - origin[0]) * axis[0] + (p[2] - origin[2]) * axis[2];
  const rigid: Vec[] = [];
  const patches: { skin: Vec; normal: Vec; depth: number; force: number }[] = [];
  let sole = Infinity;
  for (const lm of ground.soles) {
    const p = solePoint(lm, point);
    sole = Math.min(sole, p[1]);
    rigid.push(p);
  }
  for (const segment of ground.segments) {
    const { joint, center, radius } = segment;
    // A conservative bound keeps the usual standing path to the feet.
    if (!release && point(joint, center)[1] - radius >= sole) continue;
    for (const p of segment.rigid) rigid.push(point(joint, p));
    for (const patch of segment.patches) {
      const placed = place(patch, joint, point);
      rigid.push(placed.core);
      if (placed.force) patches.push(placed);
    }
  }
  const at = (angle: number) => {
    const c = Math.cos(angle),
      s = Math.sin(angle);
    const y = (p: Vec) => c * (p[1] - origin[1]) + s * arm(p);
    const lever = (p: Vec) => c * arm(p) - s * (p[1] - origin[1]);
    let limit = Infinity,
      pivot = 0;
    for (const p of rigid) {
      const h = y(p);
      if (h < limit) {
        limit = h;
        pivot = lever(p);
      }
    }
    const contacts: Contact[] = [];
    for (const { skin, normal, depth, force } of patches) {
      const start = y(skin);
      if (start >= limit) continue;
      const proj = -c * normal[1] - s * (normal[0] * axis[0] + normal[2] * axis[2]);
      if (proj > 0)
        contacts.push({ y: start, arm: lever(skin), inverseDepth: 1 / depth, force: force * proj });
    }
    const { height, moment } = balanceLoad(ground.weightN, contacts, limit, pivot);
    return { angle, height: height + origin[1], moment };
  };
  if (!release) return at(0);
  // Solve the free support first, then blend the angle and recompute
  // its height. Ramping an angular stop instead accelerates the last
  // part of a roll before an abrupt switch from heel to shoulder.
  let lo = -0.6,
    hi = 0.6;
  // Only release into a stable balance. A single support below the
  // pelvis can give the opposite torque slope, like an inverted pendulum.
  if (at(lo).moment <= 0 || at(hi).moment >= 0) return at(0);
  while (hi - lo > 1e-5) {
    const test = at((lo + hi) * 0.5);
    if (test.moment > 0) lo = test.angle;
    else hi = test.angle;
  }
  return at(release * 0.5 * (lo + hi));
}
