import { CAST_LIMITS } from "@ephemera/core";
import * as THREE from "three/webgpu";
import type { BodyModel } from "../body/model.ts";
import type { DynamicRigData } from "../sim/dynamic.ts";
import { type N, tsl } from "./nodes.ts";
import type { Look } from "./skin.ts";

const { float, If, Loop, uniform, uniformArray, vec3 } = tsl;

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

/** Two vec4s per volume. For local p the shell is p.p - (p.axis)^2 = radius^2. */
export class RayScene {
  private readonly data = Array.from(
    { length: 2 * VOLUMES * CAST_LIMITS.sheetEntries },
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
  ): void {
    const { a, b, data, count } = this;
    const tone = look.tone.value;
    const clothed = look.clothed.value;
    const ellipsoid = (from: string, to: string, r: number, material: number) => {
      a.fromArray(joints, 3 * names.indexOf(from));
      b.fromArray(joints, 3 * names.indexOf(to));
      const i = 2 * count.value++;
      data[i]!.set(x + (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, r);
      b.sub(a);
      const half = Math.max(r, b.length() / 2 + r * 0.68);
      b.normalize().multiplyScalar(Math.sqrt(1 - (r / half) ** 2));
      data[i + 1]!.set(b.x, b.y, b.z, material);
    };
    for (const [from, to, part] of LIMBS) {
      ellipsoid(from, to, radii[part], clothed && part === "thigh" ? -1 : tone);
    }
    ellipsoid(
      "hips",
      "spine_3",
      Math.sqrt(radii.trunkHalfX * radii.trunkHalfZ),
      clothed && look.topped.value ? -1 : tone,
    );
    ellipsoid("head", "head", 0.086, tone);
  }

  /** Analytic nearest positive entry, with a plane for the studio floor. */
  intersect(origin: N, ray: N, limit: number): { distance: N; normal: N; material: N } {
    const distance = float(limit).toVar();
    const normal = vec3(0, 1, 0).toVar();
    const material = float(-2).toVar();
    const floor = origin.y.div(ray.y.negate().max(1e-5));
    If(ray.y.lessThan(0).and(floor.greaterThan(0.002)).and(floor.lessThan(distance)), () => {
      distance.assign(floor);
    });
    Loop({ start: 0, end: this.count, type: "int", condition: "<" }, ({ i }: { i: N }) => {
      const centre = this.shapes.element(i.mul(2)).toVar();
      const axis = this.shapes.element(i.mul(2).add(1)).toVar();
      const p = origin.sub(centre.xyz).toVar();
      const s = p.dot(axis.xyz).toVar();
      const t = ray.dot(axis.xyz).toVar();
      const a = t.mul(t).oneMinus().max(1e-5);
      const b = p.dot(ray).sub(s.mul(t)).toVar();
      const c = p.dot(p).sub(s.mul(s)).sub(centre.w.mul(centre.w));
      const disc = b.mul(b).sub(a.mul(c)).toVar();
      If(disc.greaterThan(0).and(b.lessThan(0)), () => {
        const d = b.negate().sub(disc.sqrt()).div(a).toVar();
        If(d.greaterThan(0.004).and(d.lessThan(distance)), () => {
          distance.assign(d);
          const hit = p.add(ray.mul(d)).toVar();
          normal.assign(hit.sub(axis.xyz.mul(hit.dot(axis.xyz))).normalize());
          material.assign(axis.w);
        });
      });
    });
    return { distance, normal, material };
  }
}
