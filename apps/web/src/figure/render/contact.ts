import { Matrix4, type Ray, Vector3 } from "three/webgpu";
import { type BodyModel, clamp, smooth } from "../body/model.ts";
import type { ArmGuide, EvaluatedPose } from "../body/pose.ts";
import type { handSupports } from "../sim/hand-clearance.ts";
import { type Hit, skinRay } from "./pick.ts";
import type { Gesture } from "./response.ts";

type Supports = ReturnType<typeof handSupports>;

/** The pointer ray starts in figure space. Every new sample is expressed
 * on the original, fitted surface, even as the character moves. */
export class SurfacePath {
  private readonly ray: Ray;
  private readonly offset: Vector3;
  private readonly origin = new Vector3();
  private readonly step = new Vector3();
  private readonly delta: Matrix4[];
  private readonly model: BodyModel;
  private readonly supports: Supports;
  private readonly shear = new Vector3();
  private sliding = false;
  hit: Hit;

  constructor(model: BodyModel, supports: Supports, hit: Hit, ray: Ray) {
    this.model = model;
    this.supports = supports;
    this.hit = hit;
    this.delta = supports.segments.map(() => new Matrix4());
    // Only the figure's place in the row is fixed. Camera translation
    // and direction both belong to the current pointer sample.
    this.offset = hit.point.clone().sub(ray.at(hit.distance, this.step));
    this.ray = ray.clone();
    this.ray.origin.add(this.offset);
  }

  private fit(pose: EvaluatedPose) {
    for (const { joint, inverse } of this.supports.segments)
      this.delta[joint]!.fromArray(pose.boneMatrices, 16 * joint).multiply(inverse);
  }

  private cast(skipArm?: string): Hit | undefined {
    const { vertices, segments } = this.supports;
    const { face, ...hit } = skinRay(this.model, vertices, this.ray, {
      delta: this.delta,
      segments,
      ...(skipArm && { skipArm }),
    });
    if (face) return { ...hit, surface: { vertices, face }, pose: this.hit.pose, lock: null };
  }

  /** Trace fast moves in pad-sized steps. Lifting at a silhouette or a
   * fold ends the stroke instead of planting a second one on the far side. */
  stroke(pose: EvaluatedPose, hand: Gesture, pressure: number, dt: number) {
    this.fit(pose);
    this.origin.copy(hand.ray.origin).add(this.offset);
    const span = this.step
      .subVectors(this.origin, this.ray.origin)
      .addScaledVector(hand.ray.direction, this.hit.distance)
      .projectOnPlane(this.ray.direction)
      .length();
    // A stationary pointer can still slide over a moving body.
    const steps = Math.max(1, Math.ceil(span / 0.018));
    if (steps > 12) {
      hand.cancelled = true;
      return;
    }
    for (let i = steps; i > 0; i--) {
      this.ray.origin.lerp(this.origin, 1 / i);
      this.ray.direction.lerp(hand.ray.direction, 1 / i).normalize();
      const next = this.cast();
      if (
        !next ||
        next.point.distanceTo(this.hit.point) > 0.052 ||
        next.normal.dot(this.hit.normal) < 0.12
      ) {
        hand.cancelled = true;
        return;
      }
      // Static friction carries the skin a little way. Once it slips,
      // use the lower sliding limit until the load relaxes or reverses.
      const limit = 0.004 + 0.012 * pressure;
      this.step.subVectors(next.point, this.hit.point);
      this.shear.add(this.step).projectOnPlane(next.normal);
      if (this.step.length() < (0.001 * dt) / steps)
        this.shear.multiplyScalar(Math.exp(-dt / (steps * 0.075)));
      const stretch = this.shear.length();
      if (stretch > limit) this.sliding = true;
      else if (stretch < 0.5 * limit) this.sliding = false;
      if (this.sliding) this.shear.clampLength(0, 0.72 * limit);
      this.hit = next;
    }
  }

  traction(out: Vector3, bone: Matrix4) {
    const inverse = this.supports.segments[this.hit.joint]!.inverse;
    const amount = this.shear.length() / 0.034;
    return out
      .copy(this.shear)
      .transformDirection(inverse)
      .transformDirection(bone)
      .multiplyScalar(amount);
  }

  /** Look through the moving arm when placing its own palm. */
  underHand(pose: EvaluatedPose, ray: Ray, side: string) {
    this.fit(pose);
    this.ray.copy(ray).origin.add(this.offset);
    return this.cast(side);
  }
}

const at = (pose: EvaluatedPose, joint: number) =>
  new Vector3().fromArray(pose.worldJoints, 3 * joint);

/** The free hand stays relative to the shoulder. Once laid on the body it
 * follows the bone under the palm, including during a turn or an inhale. */
export class Placement {
  readonly side: "left" | "right";
  readonly part: "hand" | "elbow" | "knee";
  private hand: Gesture;
  private readonly pivot: number;
  private readonly origin: Vector3;
  private readonly travel = new Vector3();
  private readonly tangent = new Vector3();
  private readonly local = new Vector3();
  private readonly normal = new Vector3();
  private readonly matrix = new Matrix4();
  private readonly change = new Matrix4();
  private readonly target: Vector3;
  private readonly surfaceNormal = new Vector3();
  private support: number;
  private startAngle = 0;
  weight = 0;
  angle = 0;

  static start(model: BodyModel, hit: Hit, hand: Gesture, previous?: Placement) {
    const name = model.jointNames[hit.joint]!;
    if (hand.mode !== "pose" || !hit.surface || !/_(arm|elbow|hand|leg|knee)/.test(name)) return;
    const side = name.startsWith("left") ? "left" : "right";
    const joint = (part: string) => model.jointNames.indexOf(`${side}_${part}`);
    const leg = /_(leg|knee)/.test(name);
    const near = (part: string) => at(hit.pose, joint(part)).distanceTo(hit.point);
    const part = leg ? "knee" : near("elbow") < near("hand") ? "elbow" : "hand";
    const pivot = joint(leg ? "leg" : "shoulder");
    const origin = at(hit.pose, joint(part));
    let placement: Placement;
    if (previous?.side === side && previous.part === part) {
      // Re-gripping an already posed limb starts where the player left it.
      placement = previous;
      placement.hand = hand;
      hand.grip = placement.weight;
      placement.origin.copy(origin);
      placement.travel.setScalar(0);
      placement.startAngle = placement.angle;
    } else {
      placement = new Placement(side, part, hand, pivot, origin);
    }
    if (leg) {
      // Positive swivel moves the knee along axis × radius, in the same
      // frame as pointer travel. Keep this direction for the whole drag.
      const hip = at(hit.pose, pivot);
      placement.tangent
        .copy(at(hit.pose, joint("foot")))
        .sub(hip)
        .cross(placement.origin.clone().sub(hip))
        .normalize();
    }
    return placement;
  }

  private constructor(
    side: Placement["side"],
    part: Placement["part"],
    hand: Gesture,
    pivot: number,
    origin: Vector3,
  ) {
    this.side = side;
    this.part = part;
    this.hand = hand;
    this.pivot = this.support = pivot;
    this.origin = origin;
    this.target = origin.clone();
  }

  get active() {
    return !this.hand.cancelled && (!this.hand.released || this.hand.grip > 0);
  }

  step(pose: EvaluatedPose, path: SurfacePath | undefined, dt: number) {
    const { hand, part, matrix } = this;
    const mix = 1 - Math.exp(-dt * 18);
    // reach() eases this ramp at both ends, including the first frame
    // after letting go of a hand at full extension.
    this.weight = this.active
      ? this.weight + (hand.grip - this.weight) * mix
      : Math.max(0, this.weight - dt / 0.42);
    if (part === "knee") {
      // The poser twists about the hip-to-ankle axis, keeping the sole fixed.
      this.angle =
        clamp(this.startAngle + hand.travel.dot(this.tangent) * 5, -0.46, 0.46) * this.weight;
      return;
    }
    if (this.active && !hand.travel.equals(this.travel)) {
      this.travel.copy(hand.travel);
      const skin = part === "hand" && path?.underHand(pose, hand.ray, this.side);
      this.support = skin ? skin.joint : this.pivot;
      matrix.fromArray((skin ? skin.pose : pose).boneMatrices, 16 * this.support).invert();
      if (skin) {
        this.local.copy(skin.point);
        this.normal.copy(skin.normal).transformDirection(matrix);
      } else {
        this.local.copy(this.origin).add(hand.travel);
        this.normal.setScalar(0);
      }
      this.local.applyMatrix4(matrix);
    } else if (hand.grip) {
      // Dampen the player's move, never the support's own motion. Carry
      // the last accepted target through a turn before closing the gap.
      const length = this.surfaceNormal.length();
      matrix.invert().premultiply(this.change.fromArray(pose.boneMatrices, 16 * this.support));
      this.target.applyMatrix4(matrix);
      this.surfaceNormal.transformDirection(matrix).multiplyScalar(length);
    }
    if (!hand.grip) return;
    matrix.fromArray(pose.boneMatrices, 16 * this.support);
    const next = this.local.clone().applyMatrix4(matrix);
    const step = next
      .sub(this.target)
      .multiplyScalar(mix)
      .clampLength(0, 1.35 * dt);
    this.target.add(step);
    this.surfaceNormal.lerp(this.normal.clone().transformDirection(matrix), 1 - Math.exp(-dt * 10));
  }

  reach(pose: EvaluatedPose, model: BodyModel): ArmGuide | undefined {
    if (this.part === "knee" || !this.weight) return;
    const normal = this.surfaceNormal.clone().normalize();
    const wrist = at(pose, model.jointNames.indexOf(`${this.side}_hand`));
    // The reach is solved before the floor correction. The shoulder
    // frame removes that correction and carries the target into this tick.
    const local = this.change.fromArray(pose.boneMatrices, 16 * this.pivot).invert();
    return {
      part: this.part,
      side: this.side,
      point: this.target.clone().applyMatrix4(local).toArray(),
      weight: smooth(0, 1, this.weight),
      clearance: wrist.sub(this.target).dot(normal),
      contact: smooth(0, 1, this.surfaceNormal.length()),
      ...(this.surfaceNormal.lengthSq() > 0.0001 && {
        normal: normal.transformDirection(local).toArray(),
      }),
    };
  }
}
