import * as THREE from "three/webgpu";
import type { BodyModel } from "../body/model.ts";
import type { DynamicRigData } from "../sim/dynamic.ts";
import { type PadAxes, pressurePatch } from "../sim/pressure.ts";
import { type N, tsl } from "./nodes.ts";
import type { Hit } from "./pick.ts";

const {
  Fn,
  If,
  Loop,
  instanceIndex,
  storage,
  uniform,
  vec3,
  vec4,
  mix,
  max,
  min,
  dot,
  cross,
  smoothstep,
  uint,
} = tsl;

export interface Load {
  inward: THREE.Vector3;
  pressure: number;
  drag: THREE.Vector3;
  grip: number;
  hit: Hit | undefined;
  axes: PadAxes | undefined;
  across: THREE.Vector3;
  squeeze: number;
  twist: number;
}

/** Two short extra dispatches only while a hand is in contact or the small
 * impression is recovering. Both are compiled alongside the existing solve. */
export class Pressure {
  readonly volume: THREE.ComputeNode;
  readonly skin: THREE.ComputeNode;
  readonly patch: THREE.StorageBufferAttribute;
  private readonly weights: Float32Array<ArrayBuffer>;
  readonly preload: (i: N, offset: N) => void;
  private readonly tip = uniform(new THREE.Vector4());
  private readonly previousTip = uniform(new THREE.Vector4());
  private readonly drag = uniform(new THREE.Vector4());
  private readonly previousDrag = uniform(new THREE.Vector4());
  private readonly pads = uniform(new THREE.Vector4());
  private readonly twist = uniform(0);
  private patchHit: Hit | undefined;
  private distance?: Float32Array;
  private readonly reset = uniform(0);
  private readonly state: THREE.StorageBufferAttribute;
  private active = false;
  private readonly model: BodyModel;
  private readonly rig: DynamicRigData;

  constructor(
    model: BodyModel,
    rig: DynamicRigData,
    position: N,
    previous: N,
    target: N,
    oldTarget: N,
    displacement: N,
    fraction: () => N,
    time: () => N,
    steps: () => N,
  ) {
    this.model = model;
    this.rig = rig;
    const n = model.cage.nodes.length;
    const count = n + model.skinCount;
    this.weights = new Float32Array(8 * count);
    this.patch = new THREE.StorageBufferAttribute(this.weights, 4);
    this.state = new THREE.StorageBufferAttribute(model.skinCount * 2 + n, 4);
    const state = storage(this.state, "vec4");
    const baseline = (i: N) => state.element(i.add(2 * model.skinCount));
    this.preload = (i, offset) => baseline(i).assign(vec4(offset, 0));
    const patch = storage(this.patch, "vec4");
    const shear = (site: N, pull: N, inward: N) => {
      const shape = patch.element(site.add(count)).toVar();
      const axis = this.pads.xyz;
      const close = axis.mul(shape.x).add(inward.mul(shape.y)).mul(this.pads.w);
      const turn = axis.mul(shape.z).add(cross(inward, axis).mul(shape.w)).mul(this.twist);
      return pull.add(close).add(turn);
    };
    this.volume = Fn(() => {
      const i = instanceIndex;
      const j = i.add(2 * n);
      const weights = patch.element(i).toVar();
      If(weights.z.greaterThan(0), () => {
        const t = fraction();
        const dt = time();
        const before = oldTarget.element(j).xyz.toVar();
        const after = target.element(j).xyz.toVar();
        const last = previous.element(j).xyz.toVar();
        const tip = mix(this.previousTip, this.tip, t).toVar();
        const pull = mix(this.previousDrag, this.drag, t).toVar();
        const p = position.element(j).xyz.toVar();
        const delta = mix(before, after, t).add(baseline(i).xyz).sub(p).toVar();
        const motion = p.sub(last).sub(after.sub(before).mul(dt.x).mul(dt.w)).toVar();
        const compression = weights.x.mul(tip.w);
        const contact = smoothstep(0.00002, 0.0015, weights.x).mul(min(1, tip.w.mul(6)));
        const grip = pull.w.mul(weights.w);
        // Backward Euler spring and dashpot. A fingertip can push but
        // never pull. Only an intentional drag supplies a bilateral grip.
        const h = dt.x.mul(weights.z).mul(max(contact, grip)).toVar();
        const damping = h.mul(1.05).toVar();
        const k = h.mul(h).toVar();
        const depth = dot(delta, tip.xyz).add(compression).toVar();
        const push = min(
          max(0, depth),
          max(
            0,
            k
              .mul(depth)
              .sub(damping.mul(dot(motion, tip.xyz)))
              .div(k.add(damping).add(1)),
          ),
        );
        const held = delta
          .add(tip.xyz.mul(compression))
          .add(shear(i, pull.xyz, tip.xyz).mul(weights.y));
        const stretch = held.mul(k).sub(motion.mul(damping)).div(k.add(damping).add(1));
        const shift = mix(tip.xyz.mul(push), stretch, grip).toVar();
        const bound = min(1, dt.x.mul(0.82).div(max(1e-8, shift.length())));
        position.element(j).assign(vec4(p.add(shift.mul(bound)), 0));
      });
      return undefined;
    })().compute(n, [128]) as unknown as THREE.ComputeNode;
    this.skin = Fn(() => {
      const i = instanceIndex;
      const weights = patch.element(i.add(n)).toVar();
      const old = state.element(i).toVar();
      // Resolve the shorter wavelengths than the column spacing. Keep
      // displacement and velocity per material point, including on a second
      // tap while another part of the skin is still recovering.
      If(weights.z.greaterThan(0).or(old.w.greaterThan(0)), () => {
        const j = i.add(model.skinCount);
        const prior = state.element(j).toVar();
        const clear = this.reset.greaterThan(0);
        const u = clear.select(vec3(0), old.xyz).toVar();
        const v = clear.select(vec3(0), prior.xyz).toVar();
        const loaded = weights.z.greaterThan(0);
        const rate = loaded.select(weights.z, clear.select(0, old.w)).toVar();
        const ratio = loaded.select(weights.w, prior.w).toVar();
        const held = loaded.select(min(1, max(this.drag.w, this.tip.w).mul(4)), 0);
        const h = time().x;
        const omega = mix(rate, max(rate, 56), held).toVar();
        const stiffness = omega.mul(omega).mul(h).toVar();
        const damping = omega
          .mul(2)
          .mul(mix(ratio, 0.64, held))
          .mul(h)
          .add(1)
          .toVar();
        const delta = this.tip.xyz
          .mul(this.tip.w.mul(weights.x))
          .add(shear(i.add(n), this.drag.xyz, this.tip.xyz).mul(weights.y))
          .toVar();
        Loop(
          { name: "tick", start: uint(0), end: uint(steps()), type: "uint", condition: "<" },
          () => {
            v.assign(v.add(delta.sub(u).mul(stiffness)).div(damping));
            u.addAssign(v.mul(h));
          },
        );
        state.element(i).assign(vec4(u, rate));
        state.element(j).assign(vec4(v, ratio));
        const p = displacement.element(i).toVar();
        displacement.element(i).assign(vec4(p.xyz.add(u), p.w));
      });
      return undefined;
    })().compute(model.skinCount, [128]) as unknown as THREE.ComputeNode;
  }

  apply(load?: Load) {
    if (!load) {
      this.active = false;
      this.patchHit = undefined;
      return;
    }
    this.reset.value = this.active ? 0 : 1;
    this.active = true;
    const { inward, pressure, drag, grip, hit, across, squeeze, twist } = load;
    const fresh = hit?.surface && hit.surface.vertices !== this.patchHit?.surface?.vertices;
    if (hit?.surface && hit !== this.patchHit) {
      const { vertices, face } = hit.surface;
      this.distance ??= new Float32Array(this.model.skinCount);
      pressurePatch(
        this.model,
        this.rig,
        vertices,
        face,
        hit.point.toArray(),
        this.weights,
        this.distance,
        load.axes,
      );
      if (!load.axes) this.patch.addUpdateRange(0, this.weights.length / 2);
      this.patch.needsUpdate = true;
      this.patchHit = hit;
    }
    this.previousTip.value.copy(this.tip.value);
    this.previousDrag.value.copy(this.drag.value);
    // Transfer the central poke to the two closing pads. Keeping all
    // three loads at full strength would dent the ridge between them.
    this.tip.value.set(inward.x, inward.y, inward.z, pressure * (1 - squeeze));
    this.drag.value.set(drag.x, drag.y, drag.z, grip);
    this.pads.value.set(across.x, across.y, across.z, squeeze);
    this.twist.value = twist;
    if (fresh) {
      this.previousTip.value.set(inward.x, inward.y, inward.z, 0);
      this.previousDrag.value.set(0, 0, 0, 0);
    }
  }

  dispose() {
    this.patch.dispose();
    this.state.dispose();
  }
}
