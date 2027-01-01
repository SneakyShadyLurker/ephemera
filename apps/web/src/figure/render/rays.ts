import { CAST_LIMITS } from "@ephemera/core";
import * as THREE from "three/webgpu";
import type { BodyModel } from "../body/model.ts";
import type { DynamicRigData } from "../sim/dynamic.ts";
import { type N, tsl } from "./nodes.ts";
import type { Look } from "./skin.ts";

const {
  abs,
  bool,
  Break,
  cos,
  float,
  If,
  inverseSqrt,
  Loop,
  sin,
  smoothstep,
  sqrt,
  uniform,
  uniformArray,
  vec3,
} = tsl;

/** Fast monotonic Abramowitz-Stegun acos(x) for x in [-1, 1] (max error < 7e-5 rad). */
function fastAcos(x: N): N {
  const ax = abs(x).toVar();
  const poly = float(-0.0187293)
    .mul(ax)
    .add(0.074261)
    .mul(ax)
    .sub(0.2121144)
    .mul(ax)
    .add(1.5707288)
    .mul(sqrt(float(1).sub(ax).max(0)));
  return x.lessThan(0).select(float(Math.PI).sub(poly), poly);
}

/** Fast monotonic asin(x) for x in [0, 1] (max error < 7e-5 rad). */
function fastAsinPos(x: N): N {
  const poly = float(-0.0187293)
    .mul(x)
    .add(0.074261)
    .mul(x)
    .sub(0.2121144)
    .mul(x)
    .add(1.5707288)
    .mul(sqrt(float(1).sub(x).max(0)));
  return float(Math.PI * 0.5).sub(poly);
}

/** Fast monotonic signed asin(x) for x in [-1, 1] (max error < 7e-5 rad). */
export function fastAsin(x: N): N {
  const ax = abs(x).toVar();
  const mag = fastAsinPos(ax);
  return x.lessThan(0).select(mag.negate(), mag);
}

/** A nonnegative material is a skin tone. The other surfaces have fixed reflectance. */
export const RAY_MATERIAL = { clay: -3, floor: -2, kit: -1 } as const;

/** Only secondary rays use these ellipsoids. The primary hit always comes from the full mesh. */
const LIMBS = [
  ["left_arm", "left_elbow", "arm"],
  ["right_arm", "right_elbow", "arm"],
  ["left_elbow", "left_hand", "arm"],
  ["right_elbow", "right_hand", "arm"],
  ["left_leg", "left_knee", "thigh"],
  ["right_leg", "right_knee", "thigh"],
  ["left_knee", "left_foot", "shin"],
  ["right_knee", "right_foot", "shin"],
] as const;
const VOLUMES = LIMBS.length + 2;

/** Three vec4s per volume. For local p the shell is p.p - (p.axis)^2 = radius^2.
 * The third holds the way the volume lies and how far its core reaches. */
export class RayScene {
  private readonly data = Array.from(
    { length: 3 * VOLUMES * CAST_LIMITS.sheetEntries },
    () => new THREE.Vector4(),
  );
  private readonly shapes = uniformArray(this.data);
  private readonly personBoundsData = Array.from(
    { length: CAST_LIMITS.sheetEntries },
    () => new THREE.Vector4(),
  );
  private readonly personBounds = uniformArray(this.personBoundsData);
  private readonly count = uniform(0, "int");
  private readonly peopleCount = uniform(0, "int");
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();

  reset(): void {
    this.count.value = 0;
    this.peopleCount.value = 0;
  }

  add(
    names: BodyModel["jointNames"],
    joints: Float32Array,
    radii: DynamicRigData["radii"],
    position: THREE.Vector3,
    look: Pick<Look, "tone" | "clothed" | "topped">,
    clay: boolean,
  ): void {
    const { a, b, data, count } = this;
    const tone = clay ? RAY_MATERIAL.clay : look.tone.value;
    const clothed = !clay && look.clothed.value;
    const startIdx = count.value;
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;
    const ellipsoid = (from: string, to: string, r: number, material: number) => {
      a.fromArray(joints, 3 * names.indexOf(from));
      b.fromArray(joints, 3 * names.indexOf(to));
      const cx = position.x + (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const cz = position.z + (a.z + b.z) / 2;
      const i = 3 * count.value++;
      data[i]!.set(cx, cy, cz, r);
      b.sub(a);
      const half = Math.max(r, b.length() / 2 + r * 0.68);
      minX = Math.min(minX, cx - half);
      minY = Math.min(minY, cy - half);
      minZ = Math.min(minZ, cz - half);
      maxX = Math.max(maxX, cx + half);
      maxY = Math.max(maxY, cy + half);
      maxZ = Math.max(maxZ, cz + half);
      b.normalize();
      data[i + 2]!.set(b.x, b.y, b.z, half - r);
      b.multiplyScalar(Math.sqrt(1 - (r / half) ** 2));
      data[i + 1]!.set(b.x, b.y, b.z, material);
    };
    for (const [from, to, part] of LIMBS) {
      ellipsoid(from, to, radii[part], clothed && part === "thigh" ? RAY_MATERIAL.kit : tone);
    }
    ellipsoid(
      "hips",
      "spine_3",
      Math.sqrt(radii.trunkHalfX * radii.trunkHalfZ),
      clothed && look.topped.value ? RAY_MATERIAL.kit : tone,
    );
    ellipsoid("head", "head", 0.086, tone);

    // Tight bounding sphere enclosing all VOLUMES ellipsoids of this person for fast rejection.
    const bx = 0.5 * (minX + maxX);
    const by = 0.5 * (minY + maxY);
    const bz = 0.5 * (minZ + maxZ);
    let maxR = 0;
    for (let k = startIdx; k < count.value; k++) {
      const c4 = data[3 * k]!;
      const core4 = data[3 * k + 2]!;
      const d = Math.hypot(c4.x - bx, c4.y - by, c4.z - bz) + core4.w + c4.w;
      if (d > maxR) maxR = d;
    }
    this.personBoundsData[this.peopleCount.value++]!.set(bx, by, bz, maxR);
  }

  /**
   * How much of a cone around `towards`, `half` radians wide each way, the
   * people leave open: smooth, and without a sample's noise. A point's own
   * limb lies behind the way `n` its skin faces, which already tells its share.
   */
  open(point: N, n: N, towards: N, half: N, cosHalf?: N, sinHalf?: N): N {
    const seen = float(1).toVar();
    const wide = half.toVar();
    const cosWide = (cosHalf ?? cos(wide)).toVar();
    const sinWide = (sinHalf ?? sin(wide)).toVar();
    Loop(
      { start: 0, end: this.peopleCount, type: "int", condition: "<", name: "person" },
      ({ person }: { person: N }) => {
        const bound = this.personBounds.element(person).toVar();
        const bp = bound.xyz.sub(point).toVar();
        const bAhead = bp.dot(towards).toVar();
        If(bAhead.add(bound.w).greaterThan(0), () => {
          const bDist2 = bp.dot(bp).toVar();
          const hitsBound = bDist2
            .lessThanEqual(bound.w.mul(bound.w))
            .or(wide.greaterThan(1.77))
            .toVar();
          If(hitsBound.equal(false), () => {
            const bInv = inverseSqrt(bDist2.max(1e-8)).toVar();
            const bSin = bound.w.mul(bInv).min(1).toVar();
            const bCos = sqrt(float(1).sub(bSin.mul(bSin)).max(0));
            const bBound = cosWide.mul(bCos).sub(sinWide.mul(bSin));
            hitsBound.assign(bAhead.mul(bInv).greaterThan(bBound));
          });
          If(hitsBound, () => {
            const first = person.mul(VOLUMES);
            const last = first.add(VOLUMES);
            Loop({ start: first, end: last, type: "int", condition: "<" }, ({ i }: { i: N }) => {
              const centre = this.shapes.element(i.mul(3)).toVar();
              const core = this.shapes.element(i.mul(3).add(2)).toVar();
              const p = centre.xyz.sub(point).toVar();
              const ahead = p.dot(towards).toVar();
              // Nothing behind the point stands before the source.
              If(ahead.add(core.w).add(centre.w).greaterThan(0), () => {
                // The place on the limb's axis nearest to the line of sight.
                const a = core.xyz.dot(towards).toVar();
                const s = a
                  .mul(ahead)
                  .sub(p.dot(core.xyz))
                  .div(a.mul(a).oneMinus().max(0.02))
                  .clamp(core.w.negate(), core.w);
                const to = p.add(core.xyz.mul(s)).toVar();
                const away2 = to.dot(to).max(1e-8).toVar();
                const toN = to.dot(n).toVar();
                If(toN.greaterThan(0).or(toN.mul(toN).lessThan(away2.mul(0.0625))), () => {
                  const invAway = inverseSqrt(away2).toVar();
                  const hem = toN.mul(invAway);
                  const cosOff = to.dot(towards).mul(invAway).clamp(-1, 1).toVar();
                  const sinSize = centre.w.mul(invAway).min(0.98).toVar();
                  const cosSize = sqrt(float(1).sub(sinSize.mul(sinSize)));
                  const cosBound = cosWide.mul(cosSize).sub(sinWide.mul(sinSize));
                  If(wide.greaterThan(1.77).or(cosOff.greaterThan(cosBound)), () => {
                    const off = fastAcos(cosOff);
                    const size = fastAsinPos(sinSize).toVar();
                    const cover = smoothstep(wide.add(size), wide.sub(size).abs(), off)
                      .mul(size.div(wide).min(1))
                      .mul(smoothstep(-0.25, 0.25, hem));
                    seen.mulAssign(cover.oneMinus());
                  });
                });
              });
              If(seen.lessThan(0.005), () => {
                Break();
              });
            });
          });
        });
      },
    );
    return seen;
  }

  /** Analytic nearest positive entry, with a plane for the studio floor. */
  intersect(origin: N, ray: N, limit: number): { distance: N; normal: N; material: N } {
    const distance = float(limit).toVar();
    const normal = vec3(0, 1, 0).toVar();
    const material = float(RAY_MATERIAL.floor).toVar();
    const floor = origin.y.div(ray.y.negate().max(1e-5));
    If(ray.y.lessThan(0).and(floor.greaterThan(0.002)).and(floor.lessThan(distance)), () => {
      distance.assign(floor);
    });
    Loop(
      { start: 0, end: this.peopleCount, type: "int", condition: "<", name: "person" },
      ({ person }: { person: N }) => {
        const bound = this.personBounds.element(person).toVar();
        const bp = origin.sub(bound.xyz).toVar();
        const bb = bp.dot(ray).toVar();
        const bc = bp.dot(bp).sub(bound.w.mul(bound.w)).toVar();
        const bDisc = bb.mul(bb).sub(bc).toVar();
        // Enter sphere test: inside (bc <= 0) OR approaching (bb < 0) with near hit < distance.
        const hitsSphere = bc.lessThanEqual(0).or(
          bb
            .lessThan(0)
            .and(bDisc.greaterThan(0))
            .and(bb.negate().sub(bDisc.max(0).sqrt()).lessThan(distance)),
        );
        If(hitsSphere, () => {
          const first = person.mul(VOLUMES);
          const last = first.add(VOLUMES);
          Loop({ start: first, end: last, type: "int", condition: "<" }, ({ i }: { i: N }) => {
            const centre = this.shapes.element(i.mul(3)).toVar();
            const axis = this.shapes.element(i.mul(3).add(1)).toVar();
            const p = origin.sub(centre.xyz).toVar();
            const s = p.dot(axis.xyz).toVar();
            const t = ray.dot(axis.xyz).toVar();
            const b = p.dot(ray).sub(s.mul(t)).toVar();
            If(b.lessThan(0), () => {
              const a = t.mul(t).oneMinus().max(1e-5).toVar();
              const c = p.dot(p).sub(s.mul(s)).sub(centre.w.mul(centre.w));
              const disc = b.mul(b).sub(a.mul(c)).toVar();
              If(disc.greaterThan(0), () => {
                const d = b.negate().sub(disc.sqrt()).div(a).toVar();
                If(d.greaterThan(0.004).and(d.lessThan(distance)), () => {
                  distance.assign(d);
                  const hit = p.add(ray.mul(d)).toVar();
                  normal.assign(hit.sub(axis.xyz.mul(hit.dot(axis.xyz))).normalize());
                  material.assign(axis.w);
                });
              });
            });
          });
        });
      },
    );
    return { distance, normal, material };
  }

  /** Fast any-hit shadow occlusion test (skips normal/material and breaks on first hit). */
  occluded(origin: N, ray: N, limit: number): N {
    const blocked = bool(false).toVar();
    Loop(
      { start: 0, end: this.peopleCount, type: "int", condition: "<", name: "person" },
      ({ person }: { person: N }) => {
        const bound = this.personBounds.element(person).toVar();
        const bp = origin.sub(bound.xyz).toVar();
        const bb = bp.dot(ray).toVar();
        const bc = bp.dot(bp).sub(bound.w.mul(bound.w)).toVar();
        const bDisc = bb.mul(bb).sub(bc).toVar();
        const hitsSphere = bc.lessThanEqual(0).or(
          bb
            .lessThan(0)
            .and(bDisc.greaterThan(0))
            .and(bb.negate().sub(bDisc.max(0).sqrt()).lessThan(limit)),
        );
        If(hitsSphere, () => {
          const first = person.mul(VOLUMES);
          const last = first.add(VOLUMES);
          Loop({ start: first, end: last, type: "int", condition: "<" }, ({ i }: { i: N }) => {
            const centre = this.shapes.element(i.mul(3)).toVar();
            const axis = this.shapes.element(i.mul(3).add(1)).toVar();
            const p = origin.sub(centre.xyz).toVar();
            const s = p.dot(axis.xyz).toVar();
            const t = ray.dot(axis.xyz).toVar();
            const b = p.dot(ray).sub(s.mul(t)).toVar();
            If(b.lessThan(0), () => {
              const a = t.mul(t).oneMinus().max(1e-5).toVar();
              const c = p.dot(p).sub(s.mul(s)).sub(centre.w.mul(centre.w));
              const disc = b.mul(b).sub(a.mul(c)).toVar();
              If(disc.greaterThan(0), () => {
                const d = b.negate().sub(disc.sqrt()).div(a);
                If(d.greaterThan(0.004).and(d.lessThan(limit)), () => {
                  blocked.assign(bool(true));
                  Break();
                });
              });
            });
          });
        });
        If(blocked, () => {
          Break();
        });
      },
    );
    return blocked;
  }
}
