import { Matrix3, Matrix4, Ray, Vector3 } from "three/webgpu";
import { type BodyModel, clamp, smooth } from "../body/model.ts";
import type { ArmGuide, EvaluatedPose, PoseFrame, Vec } from "../body/pose.ts";
import { type DynamicRigData, MOTION_HZ } from "../sim/dynamic.ts";
import { handSupports, slideArm } from "../sim/hand-clearance.ts";
import { Placement, SurfacePath } from "./contact.ts";
import type { Hit } from "./pick.ts";
import type { Load } from "./pressure.ts";

export type ContactMode = "grab" | "stroke" | "pose";

/** Motion at the depth of the contact, in metres. Use pointer timestamps,
 * including motion delivered before the GPU answered the initial ray. */
export class Gesture {
  readonly mode: ContactMode;
  readonly ray = new Ray();
  /** Where the skin actually follows, for the mark on the glass. */
  readonly anchor = new Vector3();
  readonly travel = new Vector3();
  readonly speed = new Vector3();
  private readonly sampled = new Vector3();
  released = false;
  placing = false;
  cancelled = false;
  afterPress = 0;
  grip = 0;
  twist = 0;
  private moved = false;
  private last: number;
  private readonly start: number;

  constructor(time: number, mode: ContactMode = "grab") {
    this.mode = mode;
    this.start = this.last = time;
  }

  move(delta: Vector3, time: number) {
    const dt = Math.max(0.001, (time - this.last) * 0.001);
    const keep = Math.exp(-dt / 0.041);
    this.last = time;
    if (this.mode === "grab") {
      // Signed arc about the initial contact. A straight pull (including
      // returning through the centre) contributes no torque.
      const arc = this.travel.clone().cross(delta).dot(this.ray.direction);
      this.twist = clamp(this.twist + arc / (0.0016 + this.travel.lengthSq()), -1, 1);
    }
    this.travel.add(delta);
    // Keep hold when the hand crosses its starting point on the way back.
    this.grip = Math.max(this.grip, smooth(0.0015, 0.021, this.travel.length()));
    if (!this.moved) {
      this.afterPress = smooth(60, 390, time - this.start);
      this.moved = true;
    }
    // A flick immediately after contact transfers more momentum than
    // repositioning the hand slowly after the tissue has accommodated.
    const gain = 1 + 0.48 * Math.exp((this.start - time) / 155);
    // Filter on the input clock. Only the copy handed to the physics
    // clock decays between samples, irrespective of how many frames ran.
    this.sampled
      .multiplyScalar(keep)
      .addScaledVector(delta, (gain * (1 - keep)) / dt)
      .clampLength(0, 3.8);
    this.speed.copy(this.sampled);
  }
}

interface Spring {
  offset: Vector3;
  velocity: Vector3;
}

function spring(): Spring {
  return { offset: new Vector3(), velocity: new Vector3() };
}

// Semi-implicit integration of a damped joint with a bounded equilibrium.
// The solver and the muscles resisting the hand share the same 240 Hz clock.
function follow(
  { offset, velocity }: Spring,
  goal: Vector3,
  rate: number,
  damping: number,
  dt: number,
) {
  const n = Math.max(1, Math.round(dt * MOTION_HZ));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    velocity
      .addScaledVector(goal, rate * rate * h)
      .addScaledVector(offset, -rate * rate * h)
      .multiplyScalar(1 / (1 + 2 * rate * damping * h));
    offset.addScaledVector(velocity, h);
  }
}

/** Additional rotation in the parent frame per unit moment, elastic limit
 * in radians, natural angular frequency. Trunk segments brace successively. */
const joints: Record<string, readonly [number, number, number]> = {
  spine_1: [0.13, 0.052, 13],
  spine_2: [0.19, 0.058, 15],
  spine_3: [0.21, 0.059, 16],
  neck: [0.78, 0.13, 17],
  head: [1.32, 0.15, 20],
  shoulder: [0.24, 0.115, 18],
  arm: [1.65, 0.83, 15],
  elbow: [3.1, 1.08, 19],
  hand: [3.8, 0.34, 22],
};

const kindOf = (name: string) => name.replace(/^(left|right)_/, "");
const up = new Vector3(0, 1, 0);
const RECOVERY = 1.3;

function elbowRange(flex: number) {
  return {
    min: Math.max(-joints.elbow![1], -2.27 - flex),
    max: Math.min(joints.elbow![1], Math.max(0, -flex)),
  };
}

/** One fitted body. Arm reaches keep a collision surface for the duration
 * of the response. Other gestures need only the anchor and sprung state. */
export class Response {
  private readonly angles = new Map<number, Spring>();
  private readonly root = spring();
  private readonly knees = spring();
  private readonly axis = new Vector3();
  private readonly matrix = new Matrix4();
  private readonly point = new Vector3();
  private readonly normal = new Vector3();
  private readonly at = new Vector3();
  private readonly force = new Vector3();
  private readonly chain = new Set<number>();
  private readonly arms = new Set<string>();
  private supports: ReturnType<typeof handSupports> | undefined;
  private path: SurfacePath | undefined;
  private placement: Placement | undefined;
  private returning: Placement | undefined;
  private readonly across = new Vector3();
  private intensity = 0;
  private warmth = 0;
  private readonly jointAt = new Vector3();
  private readonly work = new Vector3();
  private readonly goal = new Vector3();
  private readonly glance = new Vector3();
  private readonly head: number;
  private readonly neck: number;
  private readonly carried = new Vector3();
  private readonly compliance: number;
  private readonly model: BodyModel;
  private readonly reduced: boolean;
  private readonly basis = new Matrix3();
  private age = 0;
  private free = 0;
  private skinTime = 0;
  private previous!: EvaluatedPose;
  private attachment: Hit["attachment"];
  private joint = 0;
  private hand: Gesture | null = null;
  private attention = 0;
  private bound = 0;
  lock: Vector3 | null = null;
  readonly brush = new Vector3();
  readonly load: Load = {
    inward: new Vector3(),
    pressure: 0,
    drag: new Vector3(),
    grip: 0,
    hit: undefined,
    axes: undefined,
    across: new Vector3(),
    squeeze: 0,
    twist: 0,
  };

  constructor(model: BodyModel, weight: number, reduced: boolean) {
    this.model = model;
    this.reduced = reduced;
    this.head = model.jointNames.indexOf("head");
    this.neck = model.parents[this.head]!;
    this.compliance = clamp(Math.sqrt(70 / weight), 0.71, 1.22) * (reduced ? 0.65 : 1);
  }

  take(hit: Hit, hand: Gesture) {
    this.cancel();
    this.age = this.free = 0;
    this.hand = hand;
    this.lock = hit.lock;
    this.attachment = hit.attachment;
    const prior = this.placement;
    this.placement = Placement.start(this.model, hit, hand, prior);
    // An arm still needs to ease back when the next contact replaces
    // its target. The knees already have their own return spring.
    if (prior && prior !== this.placement && prior.part !== "knee" && prior.weight)
      this.returning = prior;
    hand.placing = !!this.placement;
    if (hand.mode === "pose" && !hand.placing) hand.cancelled = true;
    this.path = undefined;
    this.locate(hit);
    const trace = hand.mode === "stroke" || this.placement?.part === "hand";
    this.supports =
      hit.surface && (this.arms.size || trace || this.returning)
        ? handSupports(this.model, hit.pose, hit.surface.vertices)
        : undefined;
    if (trace && this.supports)
      this.path = new SurfacePath(this.model, this.supports, hit, hand.ray);
    this.across.setScalar(0);
    this.load.axes = undefined;
    if (hand.mode === "grab" && hit.surface) {
      const axis = Math.abs(hit.normal.x) < 0.9 ? 0 : 1;
      this.across.setComponent(axis, 1).projectOnPlane(hit.normal).normalize();
      this.load.axes = {
        across: this.across.toArray(),
        along: this.work.crossVectors(this.across, hit.normal).toArray(),
      };
      this.across.transformDirection(this.matrix);
    }
  }

  private locate(hit: Hit) {
    this.load.hit = hit;
    this.joint = hit.joint;
    this.at.copy(hit.point);
    const inverse = this.matrix.fromArray(hit.pose.boneMatrices, 16 * hit.joint).invert();
    this.point.copy(hit.point).applyMatrix4(inverse);
    this.normal.copy(hit.normal).negate().transformDirection(inverse);
    this.chain.clear();
    this.arms.clear();
    const { parents, jointNames } = this.model;
    if (!this.lock) {
      // The hips are supported. A load below the waist can still bend
      // the lowest spine joint about that support, even in a keyed squat.
      const lower = ["hips", "leg", "knee"].includes(kindOf(jointNames[this.joint]!));
      for (let j = lower ? jointNames.indexOf("spine_1") : this.joint; j >= 0; j = parents[j]!) {
        if (!joints[kindOf(jointNames[j]!)]) continue;
        this.chain.add(j);
        if (jointNames[j]!.endsWith("_shoulder")) this.arms.add(jointNames[j]!.split("_")[0]!);
        if (!this.angles.has(j)) this.angles.set(j, spring());
      }
      if (!this.angles.has(this.neck)) this.angles.set(this.neck, spring());
    }
  }

  cancel() {
    if (this.hand) this.hand.cancelled = true;
  }

  get done() {
    return this.free > RECOVERY && !this.placement && !this.returning;
  }
  get touching() {
    return this.free === 0;
  }
  /** Yield the habitual stance on the same ramp as the gaze turns to the hand. */
  get freedom() {
    return 1 - smooth(0, 0.96, this.attention);
  }
  holdsArm(side: Placement["side"]) {
    return (
      (this.placement?.side === side && this.placement.part !== "knee") ||
      this.returning?.side === side
    );
  }
  get skinLoad() {
    return this.skinTime > 0 ? this.load : undefined;
  }
  get mountForce() {
    return this.attachment ? this.force : undefined;
  }
  get slowing() {
    return this.bound;
  }
  get combing() {
    return this.lock && this.touching ? this.lock : null;
  }

  track(pose: EvaluatedPose, position: Vector3) {
    const hand = this.hand!;
    if (hand.cancelled || hand.released) return;
    if (this.attachment)
      hand.anchor.copy(this.attachment.local).applyMatrix4(this.attachment.matrix);
    else {
      hand.anchor
        .copy(this.point)
        .applyMatrix4(this.matrix.fromArray(pose.boneMatrices, 16 * this.joint));
      if (this.lock) hand.anchor.add(this.brush);
      else
        hand.anchor
          .addScaledVector(this.load.drag, 0.016)
          .addScaledVector(this.load.inward, 0.008 * this.load.pressure);
    }
    hand.anchor.add(position);
  }

  step(pose: EvaluatedPose, dt: number) {
    this.previous = pose;
    const hand = this.hand!;
    const { travel, speed, grip } = hand;
    const { load, goal, work } = this;
    this.age += dt;
    // Even a down/up pair in one presentation frame has a finite impulse.
    const stroke = hand.mode === "stroke" ? this.path : undefined;
    const pressing = !hand.released || this.age <= 0.067;
    if (stroke && pressing && !hand.cancelled) {
      stroke.stroke(pose, hand, load.pressure, dt);
      // Friction follows every sample. Rebuild the wider pressure patch
      // once the contact has travelled a fraction of a millimetre.
      if (this.joint !== stroke.hit.joint || this.at.distanceTo(stroke.hit.point) >= 0.0006)
        this.locate(stroke.hit);
    }
    if (this.returning) {
      this.returning.step(pose, undefined, dt);
      if (this.returning.weight < 0.001) this.returning = undefined;
    }
    if (this.placement) {
      this.placement.step(pose, this.path, dt);
      if (!this.placement.active && this.placement.weight < 0.001) this.placement = undefined;
    }
    const held = !hand.cancelled && pressing;
    if (!held) this.free += dt;
    const contact = held ? 0.31 + 0.69 * (1 - Math.exp(-this.age / 0.34)) : 0;
    const stop =
      held && hand.mode === "grab" ? Math.min(1, smooth(0.028, 0.16, this.age) + grip) : 0;
    this.bound += (stop - this.bound) * (1 - Math.exp(-dt * (held ? 22 : 7)));
    const matrix = this.matrix.fromArray(pose.boneMatrices, 16 * this.joint);
    const anchor = this.attachment
      ? this.jointAt.copy(this.attachment.local).applyMatrix4(this.attachment.matrix)
      : this.jointAt.copy(this.point).applyMatrix4(matrix);
    load.inward.copy(this.normal).transformDirection(matrix);
    load.across.copy(this.across).transformDirection(matrix);
    load.pressure = contact * (1 - (0.69 - 0.54 * hand.afterPress) * grip);
    // Only the part the skeleton hasn't followed tensions the grip. Map
    // unbounded pointer travel to a finite stretch, including through edges.
    goal
      .copy(this.at)
      .add(travel)
      .sub(anchor)
      .multiplyScalar(1 / 0.132);
    goal.addScaledVector(speed, 0.39).multiplyScalar(grip);
    goal.multiplyScalar(1 / Math.hypot(1, goal.length()));
    const flick = clamp(speed.length() * 0.34, 0, 1);
    const traction = held ? 1 : hand.cancelled ? 0 : Math.exp(-this.free / 0.042) * flick;
    if (stroke) {
      stroke.traction(goal, matrix);
      load.pressure = contact * (0.62 - 0.32 * flick);
    } else if (this.placement) {
      goal.setScalar(0);
      load.pressure = 0;
    }
    this.force
      .copy(goal)
      .multiplyScalar(traction * (1 + 0.65 * flick))
      .addScaledVector(load.inward, load.pressure * (stroke ? 0.67 - this.warmth : 0.67));
    this.force.clampLength(0, 1.45).multiplyScalar(this.lock ? 0 : this.compliance);
    this.brush
      .copy(goal)
      .multiplyScalar(0.16)
      .addScaledVector(load.inward, 0.023 * load.pressure);
    // The last motion and pointerup may arrive in the same frame. Give
    // the tissue the same short transfer of momentum as the joints.
    load.squeeze =
      this.across.lengthSq() && held ? smooth(0.17, 0.67, this.age) * (1 - 0.36 * grip) : 0;
    load.twist = hand.twist * traction;
    load.grip = Math.max(
      load.squeeze,
      (stroke ? Math.min(0.7, goal.length() * 3) : grip) * traction,
    );
    load.drag.copy(goal).multiplyScalar(traction * (0.84 + 0.43 * flick));
    // Let a recovering dent finish without transferring the next contact
    // on a separate mount or hair guide to the skin behind it.
    const onSkin = !this.lock && !this.attachment && !this.placement;
    this.skinTime = held && onSkin ? RECOVERY : this.skinTime - dt;
    if (!onSkin) {
      load.pressure = load.grip = 0;
      load.drag.setScalar(0);
    }
    speed.multiplyScalar(Math.exp(-dt / 0.071));
    const brisk = Math.max(flick, load.squeeze * 0.66);
    const react = held && !this.reduced;
    this.intensity += ((react ? brisk : 0) - this.intensity) * (1 - Math.exp(-dt * 9));
    this.warmth += ((react && stroke ? 1 - brisk : 0) - this.warmth) * (1 - Math.exp(-dt * 3.6));
    this.attention +=
      ((held && !this.reduced ? smooth(0.035, 0.14, this.age) : 0) - this.attention) *
      (1 - Math.exp(-dt * (held ? 17 : 4)));
    work.fromArray(pose.worldJoints, 3 * this.head);
    this.glance
      .copy(anchor)
      .sub(work)
      .applyMatrix3(
        this.basis.setFromMatrix4(matrix.fromArray(pose.boneMatrices, 16 * this.head)).transpose(),
      );
  }

  apply(frame: PoseFrame, pose: EvaluatedPose, heading: number, dt: number): PoseFrame {
    const { jointNames, parents } = this.model;
    const { goal, force, work, jointAt: anchor, matrix } = this;
    const name = kindOf(jointNames[this.joint]!);
    const plant = name === "foot" || name === "toe_base" ? 0 : name === "knee" ? 0.22 : 1;
    const reaction = new Map<number, Vec>();
    for (const [j, state] of this.angles) {
      const joint = jointNames[j]!;
      const kind = kindOf(joint);
      const [gain, limit, rate] = joints[kind]!;
      goal.setScalar(0);
      if (this.chain.has(j)) {
        const lever = work
          .fromArray(pose.worldJoints, 3 * j)
          .sub(anchor)
          .negate();
        if (kind.startsWith("spine")) {
          if (name === "leg" || name === "knee") lever.multiplyScalar(0.42 * plant);
          // An articulated arm transfers most of its force through the
          // shoulder. Preserve just part of the torque of the longer lever.
          for (const k of this.chain)
            if (jointNames[k]!.endsWith("_arm")) {
              lever.addScaledVector(goal.fromArray(pose.worldJoints, 3 * k).sub(anchor), 0.76);
            }
        }
        const inverse = matrix.fromArray(pose.boneMatrices, 16 * parents[j]!).invert();
        goal
          .crossVectors(lever, force)
          .multiplyScalar(gain)
          .applyMatrix4(inverse.setPosition(0, 0, 0));
        const sign = joint.startsWith("left") ? 1 : -1;
        if (kind === "arm") {
          // Limit adduction into the trunk. Allow more room on a reach
          // when the elbow is already clear of the front of the ribs.
          const clearance = clamp(lever.applyMatrix4(inverse).z, 0.045, 0.36);
          goal.z = sign * Math.max(-clearance, sign * goal.z);
          goal.x = Math.min(
            0.18,
            goal.x - 0.28 * Math.max(0, force.y) * smooth(0.09, 0.35, -lever.y),
          );
        }
        if (kind === "elbow") {
          // Flexion is predominantly a hinge. Never straighten beyond
          // the pose's own extension, even for an upward pull on the wrist.
          const range = elbowRange(frame.rotations.get(joint)?.[0] ?? 0);
          goal.x = clamp(
            goal.x - 0.72 * Math.max(0, force.y) * smooth(0.045, 0.23, -lever.y),
            range.min,
            range.max,
          );
          goal.y = goal.z = 0;
        }
        goal.clampLength(0, limit);
      }
      follow(state, goal, rate, this.free ? 0.69 : 0.88, dt);
      reaction.set(j, state.offset.toArray());
    }
    // Only a pose with explicit footprints can translate the pelvis. Its
    // two-bone support solve keeps both ankles exactly on the authored path.
    goal
      .copy(force)
      .applyAxisAngle(up, -heading)
      .multiplyScalar(0.013 * plant);
    goal.y = clamp(goal.y, -0.014, 0);
    if (this.placement?.part === "knee") goal.y -= 0.014 * this.placement.weight;
    follow(this.root, goal, 13, 0.83, dt);
    const rootOffset = frame.feet
      ? work.fromArray(frame.rootOffset).add(this.root.offset).toArray()
      : frame.rootOffset;
    goal.setScalar(0);
    if (this.placement?.part === "knee") {
      goal.setComponent(this.placement.side === "left" ? 0 : 1, this.placement.angle);
    } else if (name === "leg" || name === "knee") {
      const left = jointNames[this.joint]!.startsWith("left");
      const side = left ? "left" : "right";
      const hip = work.fromArray(pose.worldJoints, 3 * jointNames.indexOf(`${side}_leg`));
      const axis = this.axis
        .fromArray(pose.worldJoints, 3 * jointNames.indexOf(`${side}_foot`))
        .sub(hip)
        .normalize();
      const torque = hip.sub(anchor).negate().cross(force).dot(axis);
      goal.setComponent(left ? 0 : 1, clamp(1.3 * torque, -0.11, 0.11));
    }
    follow(this.knees, goal, 17, 0.8, dt);
    this.carryHead(pose, heading, !!frame.feet);
    const swivel = [this.knees.offset.x, this.knees.offset.y] as const;
    // A held stride can settle at its current footprint without inventing
    // another step or freezing an unsupported foot in the air.
    const support = smooth(0.12, 1, this.bound);
    const plantFoot = (foot: NonNullable<PoseFrame["feet"]>[number]) =>
      foot.lift > 0 ? { ...foot, lift: foot.lift * (1 - support) } : foot;
    const feet = frame.feet
      ? ([plantFoot(frame.feet[0]), plantFoot(frame.feet[1])] as const)
      : null;
    const watch = this.attention * smooth(-0.32, 0.04, this.glance.z);
    const gazeYaw = frame.gazeYaw + watch * clamp(this.glance.x * 0.67, -0.16, 0.16);
    const gazePitch = frame.gazePitch + watch * clamp(-this.glance.y * 0.46, -0.085, 0.14);
    const surprise = this.reduced
      ? 0
      : smooth(0.014, 0.079, this.age) * smooth(0.21, 0.092, this.age);
    const blink = Math.max(frame.blink, surprise * (this.chain.has(this.head) ? 0.64 : 0.16));
    const guides: ArmGuide[] = [];
    for (const arm of [this.returning, this.placement]) {
      const guide = arm?.reach(pose, this.model);
      if (guide) guides.push(guide);
    }
    const { warmth, intensity } = this;
    return {
      ...frame,
      ...(guides.length && { guides }),
      breath: clamp(frame.breath + 0.14 * intensity - 0.045 * warmth, -0.25, 1),
      touchExpression: [0.19 * warmth, 0.24 * intensity + 0.06 * surprise, 0.12 * intensity],
      rootOffset,
      reaction,
      swivel,
      gazeYaw,
      gazePitch,
      blink,
      plant: support,
      ...(feet ? { feet } : {}),
    };
  }

  /** The skull keeps some of its velocity as the trunk accelerates. Sum
   * the translation and angular contributions of the *response* only,
   * so authored nods, turns and reaches never excite this spring. */
  private carryHead(pose: EvaluatedPose, heading: number, translate: boolean) {
    const neck = this.angles.get(this.neck);
    if (!neck) return;
    const { parents } = this.model;
    const { work: speed, axis: radius, goal, neck: pivot } = this;
    const local = (j: number) =>
      this.basis.setFromMatrix4(this.matrix.fromArray(pose.boneMatrices, 16 * parents[j]!));
    const head = this.jointAt.fromArray(pose.worldJoints, 3 * this.head);
    const span = (j: number) =>
      radius
        .fromArray(pose.worldJoints, 3 * j)
        .sub(head)
        .negate();
    if (translate) speed.copy(this.root.velocity).applyAxisAngle(up, heading);
    else speed.setScalar(0);
    for (let j = parents[pivot]!; parents[j]! >= 0; j = parents[j]!) {
      const state = this.angles.get(j);
      if (state) speed.add(goal.copy(state.velocity).applyMatrix3(local(j)).cross(span(j)));
    }
    if (!this.chain.has(pivot)) {
      const lever = span(pivot);
      const inertia = 0.36 / Math.max(0.01, lever.lengthSq());
      const impulse = lever
        .cross(this.carried.sub(speed))
        .applyMatrix3(local(pivot).transpose())
        .multiplyScalar(inertia);
      neck.velocity.add(impulse.clampLength(0, 0.65));
    }
    this.carried.copy(speed);
  }

  resolve(frame: PoseFrame, rig: DynamicRigData, poseOf: (frame: PoseFrame) => EvaluatedPose) {
    const attempted = poseOf(frame);
    if (!this.supports || (!this.arms.size && !frame.guides)) return attempted;
    const { jointNames, parents } = this.model;
    const base = new Map(frame.reaction);
    for (const j of base.keys()) if (/^(left|right)_/.test(jointNames[j]!)) base.delete(j);
    const { guides, ...authored } = frame;
    const rest = poseOf({ ...authored, reaction: base });
    let reaction: Map<number, Vec> | undefined;
    const sides = new Set(this.arms);
    for (const guide of guides ?? []) sides.add(guide.side);
    for (const side of sides) {
      const arm = jointNames.indexOf(`${side}_arm`);
      const j = this.angles.has(arm) ? arm : parents[arm]!;
      const state = this.angles.get(j)!;
      const name = `${side}_elbow`;
      const elbow = jointNames.indexOf(name);
      const forearm = this.angles.get(elbow);
      const guide = guides?.findLast((g) => g.side === side);
      let bend = frame.rotations.get(name)?.[0] ?? 0;
      if (guide && forearm) {
        // The reach replaces the clip's elbow rotation. Measure the
        // resulting links, including the accumulated collision correction.
        const positions = attempted.worldJoints;
        const at = this.jointAt.fromArray(positions, 3 * elbow);
        const upper = this.axis
          .fromArray(positions, 3 * arm)
          .sub(at)
          .negate();
        const lower = this.work
          .fromArray(positions, 3 * jointNames.indexOf(`${side}_hand`))
          .sub(at);
        bend = -upper.angleTo(lower) - forearm.offset.x;
      }
      const range = elbowRange(bend);
      const { correction, flex } = slideArm(
        this.model,
        rig,
        this.supports,
        side,
        this.previous,
        attempted,
        rest,
        j,
        state.velocity,
        forearm
          ? {
              velocity: forearm.velocity,
              min: Math.max(-0.13, range.min - forearm.offset.x),
              max: Math.min(0.13, range.max - forearm.offset.x),
            }
          : undefined,
        guide ? guide.contact * guide.weight : 0,
      );
      if (!correction.lengthSq() && !flex) continue;
      const limit = joints[kindOf(jointNames[j]!)]![1];
      state.offset.add(correction).clampLength(0, limit);
      reaction ??= new Map(frame.reaction);
      reaction.set(j, state.offset.toArray());
      if (forearm && flex) {
        forearm.offset.x += flex;
        reaction.set(elbow, forearm.offset.toArray());
      }
    }
    return reaction ? poseOf({ ...frame, reaction }) : attempted;
  }
}
