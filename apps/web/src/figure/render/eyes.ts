import * as THREE from "three/webgpu";
import { type EyeExpression, type EyeFit, type EyeSide, TearFlow } from "../body/eyes.ts";
import { clamp, LIDS, smooth } from "../body/model.ts";
import type { FacialDrive } from "./facial.ts";
import { type N, tsl } from "./nodes.ts";

const { float, vec3, vec4, uniform, smoothstep, mix, abs } = tsl;

function channel(side: number) {
  return {
    /** Closure, upper and lower lift in metres, squeeze. */
    pose: uniform(new THREE.Vector4(LIDS, 0, 0, 0)),
    /** Outward normal to the canthal chord and calibrated lash turn. */
    axis: uniform(new THREE.Vector3(0, 1, 0.65)),
    pool: uniform(new THREE.Vector2()),
    trail: uniform(new THREE.Vector4()),
    drift: uniform(new THREE.Vector4()),
    drop: uniform(0),
    flow: new TearFlow(side),
    wink: 1,
  };
}

/** Both eyes share the pose clock. Expressions last only in this studio. */
export class Eyes {
  readonly left = channel(1);
  readonly right = channel(-1);
  expression: EyeExpression = "natural";
  private squeeze = 0;
  private sadness = 0;
  private sockets?: EyeFit["sockets"];

  fit({ sockets }: EyeFit) {
    this.sockets = sockets;
    for (const [i, eye] of [this.left, this.right].entries()) {
      const { nx, nz, angle } = sockets[i]!;
      eye.axis.value.set(nx, nz, angle);
    }
  }

  wink(side: EyeSide) {
    this[side].wink = 0;
  }

  /** Keep brows and cheeks in time with a deliberate change of aperture. */
  emote({ expression, sides, accents }: FacialDrive) {
    const l = this.left.pose.value.w,
      r = this.right.pose.value.w;
    const cheek = (l + r) * 0.5;
    expression.value.x = expression.value.x * (1 - 0.91 * this.sadness) - 0.07 * this.sadness;
    expression.value.y += 0.44 * Math.max(0, -this.squeeze) - 0.26 * cheek + 0.28 * this.sadness;
    sides.value.y += 0.18 * (r - l);
    sides.value.x += 0.085 * (l - r);
    accents.value.w += 0.34 * cheek;
  }

  advance(blink: number, pitch: number, up: THREE.Matrix4, dt: number) {
    const target =
      this.expression === "squint"
        ? 1
        : this.expression === "wide"
          ? -1
          : this.expression === "cry"
            ? 0.24
            : 0;
    const response = 1 - Math.exp(-dt * 12);
    this.squeeze += (target - this.squeeze) * response;
    this.sadness += ((this.expression === "cry" ? 1 : 0) - this.sadness) * response;
    const gaze = -Math.sin(clamp(pitch, -0.27, 0.27)) * 0.012;
    for (let i = 0; i < 2; i++) {
      const ch = i === 0 ? this.left : this.right;
      const orbit = this.sockets![i]!;
      ch.wink = Math.min(1, ch.wink + dt);
      const wink = smooth(0, 0.115, ch.wink) * smooth(0.52, 0.25, ch.wink);
      const closed = blink + (1 - blink) * wink;
      const ease = 1 - closed;
      const narrow = this.squeeze * orbit.height;
      ch.pose.value.set(
        closed,
        ease * (gaze * 0.78 - narrow * (narrow > 0 ? 0.31 : 0.16)),
        ease * (gaze * 0.32 + narrow * (narrow > 0 ? 0.23 : 0.066)),
        Math.max(0, this.squeeze, 0.74 * wink),
      );
      const water = ch.flow;
      water.advance(orbit.lower, this.expression, closed, up.elements, dt);
      ch.pool.value.set(water.pool, water.along);
      ch.trail.value.set(water.originX, water.originY, water.distance, water.wet);
      ch.drift.value.fromArray(water.drift);
      ch.drop.value = water.drop;
    }
  }
}

export function lidPose(eyes: Eyes, x: N) {
  // The fitted blink also moves the forehead and bridge. Share that
  // displacement across the midline, reaching full independence by
  // the inner corners so a wink still seals the entire lid.
  const left = smoothstep(-0.014, 0.014, x).toVar();
  return {
    pose: mix(eyes.right.pose, eyes.left.pose, left).toVar(),
    axis: mix(eyes.right.axis, eyes.left.axis, left).toVar(),
  };
}

/** Circular travel about the fitted axis with a linear residual to hit
 * both measured endpoints exactly, including the slight closed overlap.
 * arc.zw is the relaxed radius vector in the local vertical section. */
export function lidOffset(delta: N, arc: N, pose: N, axis: N) {
  const b = pose.x.sub(LIDS).toVar();
  const lift = arc.xy.dot(pose.yz).toVar();
  const y = delta.y.mul(b).add(lift).toVar();
  const radius2 = arc.zw.dot(arc.zw).toVar();
  const bow = (d: N) => {
    const h = arc.z.add(d);
    return radius2.sub(h.mul(h)).max(1e-8).sqrt().sub(arc.w);
  };
  // The tighter corneal cap contributes most at the centre of the opening.
  const cap = (d: N) => smoothstep(0.006, 0.001, abs(arc.z.add(d)));
  const zone = smoothstep(0.55, 0.98, arc.x.add(arc.y)).mul(0.00032);
  const rest = cap(float(0)).toVar();
  const surface = (d: N) => bow(d).add(cap(d).sub(rest).mul(zone));
  const bend = surface(y)
    .sub(
      surface(delta.y.mul(1 - LIDS))
        .mul(b)
        .div(1 - LIDS),
    )
    .clamp(-0.002, 0.002)
    .mul(arc.x.add(arc.y).mul(2.4).clamp())
    .toVar();
  return delta.mul(b).add(vec3(axis.x.mul(bend), lift, axis.y.mul(bend)));
}

/** A recessed line of wet skin with a convex moving bead. Read in the
 * undistorted face chart, so the mark follows the cheeks through a smile. */
export function tearFilm(eyes: Eyes, r: N) {
  const left = r.x.greaterThan(0);
  const trail = left.select(eyes.left.trail, eyes.right.trail).toVar();
  const film = vec4(0).toVar();
  tsl.If(
    trail.w
      .greaterThan(0)
      .and(r.z.greaterThan(0.093))
      .and(r.y.lessThan(1.608))
      .and(r.y.greaterThan(1.51)),
    () => {
      const drift = left.select(eyes.left.drift, eyes.right.drift).toVar();
      const down = trail.y.sub(r.y.mul(1000)).toVar();
      const along = (start: number) =>
        down.sub(start).div(trail.z.sub(start).clamp(0.5, 18)).clamp();
      const centre = trail.x
        .add(
          mix(
            mix(mix(mix(0, drift.x, along(0)), drift.y, along(18)), drift.z, along(36)),
            drift.w,
            along(54),
          ),
        )
        .add(tsl.sin(down.mul(0.37)).mul(0.32))
        .toVar();
      const x = abs(r.x).mul(1000).sub(centre).toVar();
      const y = down.sub(trail.z).toVar();
      const track = smoothstep(-0.9, 0.6, down)
        .mul(smoothstep(1.1, -0.5, y))
        .mul(smoothstep(1.29, 0.41, abs(x)))
        .mul(trail.w)
        .toVar();
      const v = tsl.vec2(x.div(1.52), y.div(2.16)).toVar();
      const bead = smoothstep(1.05, 0.52, v.dot(v))
        .mul(left.select(eyes.left.drop, eyes.right.drop))
        .toVar();
      const wet = track.mul(0.75).max(bead).toVar();
      film.assign(
        vec4(
          wet,
          x.mul(track).mul(0.46).add(v.x.mul(bead).mul(1.36)).mul(r.x.sign()).negate(),
          v.y.mul(bead).mul(1.25),
          bead,
        ),
      );
    },
  );
  return film;
}
