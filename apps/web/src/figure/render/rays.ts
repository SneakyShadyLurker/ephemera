import { CAST_LIMITS } from "@ephemera/core";
import * as THREE from "three/webgpu";
import type { BodyModel } from "../body/model.ts";
import type { DynamicRigData } from "../sim/dynamic.ts";
import { type N, tsl } from "./nodes.ts";
import type { Look } from "./skin.ts";

const { bool, Break, cos, float, If, Loop, sin, smoothstep, sqrt, uniform, uniformArray, vec3 } =
  tsl;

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
  private readonly count = uniform(0, "int");
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();

  reset(): void {
    this.count.value = 0;
  }

  add(
    names: BodyModel["jointNames"],
    joints: Float32Array,
    radii: DynamicRigData["radii"],
    x: number,
    look: Pick<Look, "tone" | "clothed" | "topped">,
    clay: boolean,
  ): void {
    const { a, b, data, count } = this;
    const tone = clay ? RAY_MATERIAL.clay : look.tone.value;
    const clothed = !clay && look.clothed.value;
    const ellipsoid = (from: string, to: string, r: number, material: number) => {
      a.fromArray(joints, 3 * names.indexOf(from));
      b.fromArray(joints, 3 * names.indexOf(to));
      const i = 3 * count.value++;
      data[i]!.set(x + (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, r);
      b.sub(a);
      const half = Math.max(r, b.length() / 2 + r * 0.68);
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
  }

  /**
   * How much of a cone around `towards`, `half` radians wide each way, the
   * people leave open: smooth, and without a sample's noise. A point's own
   * limb lies behind the way `n` its skin faces, which already tells its share.
   */
  open(point: N, n: N, towards: N, half: N): N {
    const seen = float(1).toVar();
    const wide = half.toVar();
    const cosWide = cos(wide).toVar();
    const sinWide = sin(wide).toVar();
    Loop({ start: 0, end: this.count, type: "int", condition: "<" }, ({ i }: { i: N }) => {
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
        const away = to.length().max(1e-4).toVar();
        const toN = to.dot(n).toVar();
        If(toN.greaterThan(away.mul(-0.25)), () => {
          const invAway = float(1).div(away).toVar();
          const hem = toN.mul(invAway);
          const cosOff = to.dot(towards).mul(invAway).clamp(-1, 1).toVar();
          const sinSize = centre.w.mul(invAway).min(0.98).toVar();
          const cosSize = sqrt(float(1).sub(sinSize.mul(sinSize)));
          const cosBound = cosWide.mul(cosSize).sub(sinWide.mul(sinSize));
          If(wide.greaterThan(1.77).or(cosOff.greaterThan(cosBound)), () => {
            const off = tsl.acos(cosOff);
            const size = tsl.asin(sinSize).toVar();
            const cover = smoothstep(wide.add(size), wide.sub(size).abs(), off)
              .mul(size.div(wide).min(1))
              .mul(smoothstep(-0.25, 0.25, hem));
            seen.mulAssign(cover.oneMinus());
          });
        });
      });
    });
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
    Loop({ start: 0, end: this.count, type: "int", condition: "<" }, ({ i }: { i: N }) => {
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
    return { distance, normal, material };
  }

  /** Fast any-hit shadow occlusion test (skips normal/material and breaks on first hit). */
  occluded(origin: N, ray: N, limit: number): N {
    const blocked = bool(false).toVar();
    Loop({ start: 0, end: this.count, type: "int", condition: "<" }, ({ i }: { i: N }) => {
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
    return blocked;
  }
}
