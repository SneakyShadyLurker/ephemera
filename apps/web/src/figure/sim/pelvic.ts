import * as THREE from "three/webgpu";
import { type BodyModel, clamp, smooth } from "../body/model.ts";
import { correctiveOffset, DRIVER, type EvaluatedPose, Poser } from "../body/pose.ts";

/**
 * Pack the attachment bed in standing hip coordinates. Leg skinning can
 * otherwise draw the cleft away from the secondary tissue before subdivision.
 * Only the central controls follow the attachment completely. The surrounding
 * transition retains progressively more of the leg and cage movement.
 */
export function pelvicAnchors(
  template: Float32Array,
  skin: Float32Array,
  inverseHips: THREE.Matrix4,
): Float32Array<ArrayBuffer> {
  const anchors = new Float32Array(skin.length);
  const point = new THREE.Vector3();
  for (let i = 0; i < skin.length / 4; i++) {
    const x = Math.abs(template[3 * i]!);
    if (x >= 0.036) continue;
    const y = template[3 * i + 1]!;
    const z = template[3 * i + 2]!;
    const weight =
      smooth(0.036, 0.012, x) *
      smooth(0.735, 0.763, y) *
      smooth(0.798, 0.788, y) *
      smooth(0.012, 0.034, z) *
      smooth(0.13, 0.11, z);
    if (weight === 0) continue;
    point
      .fromArray(skin, 4 * i)
      .applyMatrix4(inverseHips)
      .toArray(anchors, 4 * i);
    anchors[4 * i + 3] = weight;
  }
  return anchors;
}

/**
 * A common moving frame for the skin controls, lining and opening. In a
 * squat the cleft follows both legs. Fit its translation and pitch to the
 * skinned core rather than pulling the skin back to the rigid hip bone.
 * The core is outside the simulated cage, so no GPU readback is needed.
 */
export class PelvicFrame {
  readonly delta = new THREE.Matrix4();
  readonly live = new THREE.Matrix4();
  private readonly poser: Poser;
  private readonly hip: number;
  private readonly standing: THREE.Matrix4;
  private readonly bind: THREE.Matrix4;
  private readonly inverse = new THREE.Matrix4();
  private readonly indices: Uint32Array;
  private readonly rest: THREE.Vector3[];
  private readonly centre = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly samples: Float32Array;
  private readonly normals: Float32Array;
  private readonly unposed: Float32Array;

  constructor(
    model: BodyModel,
    stand: EvaluatedPose,
    anchors: Float32Array,
    unposed: Float32Array,
    normals: Float32Array,
  ) {
    this.poser = new Poser(model);
    this.hip = model.jointNames.indexOf("hips");
    this.standing = new THREE.Matrix4().fromArray(stand.boneMatrices, 16 * this.hip);
    this.bind = this.standing.clone().invert();
    this.live.copy(this.standing);
    this.unposed = unposed;
    this.normals = normals;
    const ids: number[] = [];
    for (let i = 0; i < model.skinCount; i++) if (anchors[4 * i + 3] === 1) ids.push(i);
    this.indices = Uint32Array.from(ids);
    this.samples = new Float32Array(3 * ids.length);
    this.rest = ids.map((i) =>
      new THREE.Vector3().fromArray(anchors, 4 * i).applyMatrix4(this.standing),
    );
    for (const p of this.rest) this.centre.add(p);
    this.centre.multiplyScalar(1 / Math.max(1, ids.length));
    for (const p of this.rest) p.sub(this.centre);
  }

  update(pose: EvaluatedPose): void {
    this.live.fromArray(pose.boneMatrices, 16 * this.hip);
    this.delta.multiplyMatrices(this.live, this.bind);
    const flex = Math.min(pose.drivers[DRIVER.leftHipFlex]!, pose.drivers[DRIVER.rightHipFlex]!);
    const follow = smooth(0.05, 0.23, flex);
    if (!follow || !this.indices.length) return;
    const { indices, samples, unposed, normals, point, target, centre } = this;
    const tpl = this.poser.model.template;
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i]!,
        j = 3 * v,
        k = 4 * v;
      correctiveOffset(
        tpl[j]!,
        tpl[j + 1]!,
        tpl[j + 2]!,
        normals[k]!,
        normals[k + 1]!,
        normals[k + 2]!,
        pose.drivers,
        samples,
        3 * i,
      );
      for (let d = 0; d < 3; d++) samples[3 * i + d]! += unposed[j + d]!;
    }
    this.poser.skinPoints(samples, pose.dualQuats, samples, indices);
    this.inverse.copy(this.delta).invert();
    target.set(0, 0, 0);
    // Least-squares rotation about the transverse axis. Centred rest
    // coordinates sum to zero, so the live translation cancels in both sums.
    let dot = 0,
      cross = 0;
    for (let i = 0; i < indices.length; i++) {
      const p = this.rest[i]!;
      point.fromArray(samples, 3 * i).applyMatrix4(this.inverse);
      target.add(point);
      dot += p.y * point.y + p.z * point.z;
      cross += p.y * point.z - p.z * point.y;
    }
    target.multiplyScalar(1 / indices.length).lerp(centre, 1 - follow);
    const fit = this.inverse.makeRotationX(Math.atan2(cross, dot) * follow);
    fit.setPosition(target.sub(point.copy(centre).applyMatrix4(fit)));
    this.delta.multiply(fit);
    this.live.multiplyMatrices(this.delta, this.standing);
  }
}

/**
 * Reduced-order elastic layer between the pinned pelvic floor and the thighs.
 * Coordinates are metres in standing hip space. Three shear/extension modes
 * are anchored at depth. Compression acts on the superficial layer. The standing
 * mesh already carries gravity, so only the change in loading drives the modes.
 */
export class PelvicTissue {
  private readonly origin: THREE.Vector3;
  private readonly depth: number;
  private readonly cushion: number;
  private readonly half: readonly [number, number];
  private readonly verticalLimit: number;
  private readonly radius: number;
  private readonly stiffness: number;
  private readonly last = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly inverse = new THREE.Matrix4();
  private readonly displacement = new Float64Array(4);
  private readonly rate = new Float64Array(4);
  private readonly acceleration = new THREE.Vector3();
  private readonly inertia = new THREE.Vector3();
  private previousDt = 0;
  private samples = 0;
  readonly local = new THREE.Matrix4();
  readonly world = new THREE.Matrix4();

  constructor(
    origin: THREE.Vector3,
    half: readonly [number, number],
    scale: number,
    fullness: number,
    thickness: number,
  ) {
    this.origin = origin;
    this.half = half;
    this.depth = 0.072 * scale;
    this.cushion = 0.02 * scale;
    // Keep a third of the 3 mm scaled root depth in reserve.
    this.verticalLimit = 0.002 * scale;
    this.radius = Math.min(Math.min(...half) * 0.95, (0.012 + 0.008 * fullness) * scale);
    // Effective spring k/m = E/(rho L²) of a supported tissue column.
    // Approximate material parameters, not measured individual properties.
    const span = (0.019 + 0.006 * fullness) * scale;
    this.stiffness = (2100 + 850 * thickness) / (1000 * span * span);
  }

  reset(): void {
    this.samples = 0;
    this.previousDt = 0;
    this.acceleration.set(0, 0, 0);
    this.inertia.set(0, 0, 0);
    this.displacement.fill(0);
    this.rate.fill(0);
    this.local.identity();
    this.world.identity();
  }

  private clearance(leg: THREE.Matrix4, side: number): number {
    const p = this.point.copy(this.origin);
    p.x += side * this.half[side > 0 ? 0 : 1];
    p.applyMatrix4(leg).applyMatrix4(this.inverse);
    return Math.max(0, side * (p.x - this.origin.x));
  }

  step(
    hips: THREE.Matrix4,
    left: THREE.Matrix4,
    right: THREE.Matrix4,
    dt: number,
    rebase: boolean,
    tone: number,
    contact?: THREE.Vector3,
  ): void {
    if (rebase) this.reset();
    this.inverse.copy(hips).invert();
    const l = this.clearance(left, 1);
    const r = this.clearance(right, -1);
    const p = this.point.copy(this.origin).applyMatrix4(hips);
    const v = this.velocity;
    const vx = (p.x - this.last.x) / dt;
    const vy = (p.y - this.last.y) / dt;
    const vz = (p.z - this.last.z) / dt;
    // Velocity samples are centred on adjacent frame intervals. Support
    // switches introduce kinks in grounded hip motion. Filter only the
    // inertial load with two 35 ms poles, leaving gravity and contact direct.
    if (this.samples >= 2) {
      const inv = 2 / (this.previousDt + dt);
      const alpha = -Math.expm1(-dt / 0.035);
      const a = this.acceleration;
      a.x += alpha * ((v.x - vx) * inv - a.x);
      a.y += alpha * ((v.y - vy) * inv - a.y);
      a.z += alpha * ((v.z - vz) * inv - a.z);
      this.inertia.lerp(a, alpha);
    }
    // Let the same constrained tissue field absorb the applied force.
    // A unit press seeks 2.5 mm of travel before tone and side contact.
    const drive = 0.0025 * this.stiffness;
    const ax = this.inertia.x + drive * (contact?.x ?? 0);
    const ay = this.inertia.y - 9.81 + drive * (contact?.y ?? 0);
    const az = this.inertia.z + drive * (contact?.z ?? 0);
    this.previousDt = dt;
    this.last.copy(p);
    v.set(vx, vy, vz);
    this.samples++;
    const m = hips.elements;
    const load = (i: number) =>
      clamp(m[i]! * ax + m[i + 1]! * ay + m[i + 2]! * az + (i === 4 ? 9.81 : 0), -32, 32);
    const fx = load(0);
    const fy = load(4);
    const fz = load(8);
    const x = this.displacement;
    const u = this.rate;
    const k = this.stiffness * (1 + 0.42 * tone);
    const damping = 1.3 * Math.sqrt(k);
    const steps = Math.ceil(dt * 360);
    const h = dt / steps;
    const integrate = (i: number, force: number, limit: number, drag = damping) => {
      const trial = (u[i]! + h * (force - k * x[i]!)) / (1 + h * (drag + h * k));
      // A seek can begin at full contact. Bound strain rate independently
      // of the fitted clearance so small cushions do not snap shut.
      const speed = i === 3 ? clamp(trial, -6 * this.radius, 6 * this.radius) : trial;
      const next = x[i]! + speed * h;
      x[i] = clamp(next, i === 3 ? 0 : -limit, limit);
      u[i] = next === x[i] ? speed : 0;
    };
    for (let j = 0; j < steps; j++) {
      // Unilateral compressive reactions. Equal pressure squeezes the layer,
      // unequal pressure also moves its centre away from the loaded side.
      const width = this.radius - x[3]!;
      const fl = 3 * this.stiffness * Math.max(0, width + x[0]! - l);
      const fr = 3 * this.stiffness * Math.max(0, width - x[0]! - r);
      integrate(0, fx + fr - fl, 0.004);
      integrate(1, fy, this.verticalLimit);
      integrate(2, fz, 0.004);
      // Each contacting side adds an independent spring. Dampen the
      // resulting compression mode at critical damping even on first load.
      const contacts = Number(fl > 0) + Number(fr > 0);
      const squeezeDrag = 2 * Math.sqrt(k + contacts * 3 * this.stiffness);
      integrate(3, fl + fr, 0.14 * this.radius, squeezeDrag);
    }
    // A single continuous affine field keeps all seams coincident. The
    // reciprocal third stretch enforces det(F) = 1 even under compression.
    const sx = 1 - x[3]! / this.radius;
    // Split transverse expansion around a superficial pivot. Levering
    // compression through the full canal depth pulls the roots out of the
    // cleft. Bound the total excursion, including gravity and acceleration.
    const expansion = 1 / Math.sqrt(sx);
    const bulge = (expansion - 1) * this.cushion;
    // Keep the pressure-only equilibrium unchanged. Ease into the
    // remaining travel in each direction instead of clipping the waveform.
    const travel = this.verticalLimit + (x[1]! < 0 ? -bulge : bulge);
    const dy = travel * Math.tanh(x[1]! / travel) - bulge;
    const sy = expansion - (dy + bulge) / this.depth;
    const sz = 1 / (sx * sy);
    const dx = -x[0]! / this.depth;
    const dz = -x[2]! / this.depth;
    const anchorY = this.origin.y + this.depth;
    this.local.set(
      sx,
      dx,
      0,
      (1 - sx) * this.origin.x - dx * anchorY,
      0,
      sy,
      0,
      (1 - sy) * this.origin.y + dy,
      0,
      dz,
      sz,
      (1 - sz) * this.origin.z - dz * anchorY,
      0,
      0,
      0,
      1,
    );
    this.world.multiplyMatrices(hips, this.local).multiply(this.inverse);
  }
}
