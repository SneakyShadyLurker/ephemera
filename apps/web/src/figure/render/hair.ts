import type { FigureHair, Rgb } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { fibreOf, MECHANICS } from "../body/fibre.ts";
import { type GroomedHair, GUIDE_POINTS, isGathered, MOBILE } from "../body/groom.ts";
import { colourLocks } from "../body/recipes.ts";
import { GRAVITY } from "../sim/tissue.ts";
import { blank } from "./blank.ts";
import { motionOutput, type N, tsl } from "./nodes.ts";
import type { Surface } from "./surface.ts";

const {
  Fn,
  If,
  Loop,
  atomicAdd,
  atomicMax,
  cos,
  exp,
  float,
  floor,
  fract,
  instanceIndex,
  int,
  ivec3,
  localId,
  max,
  min,
  mix,
  sin,
  smoothstep,
  storage,
  texture3D,
  textureStore,
  uint,
  uniform,
  vec3,
  vec4,
  workgroupArray,
  workgroupBarrier,
} = tsl;

const SIDE = 48;
const CELLS = SIDE ** 3;
const FIXED = 2048;
const LAST = GUIDE_POINTS - 1;
const asPass = (node: N) => node as unknown as THREE.ComputeNode;
const transform = (m: N, p: N) => m.mul(vec4(p, 1)).xyz;
const turn = (m: N, p: N) => m.mul(vec4(p, 0)).xyz;
const cellId = (p: N) => uint(p.x.add(p.y.mul(SIDE)).add(p.z.mul(SIDE * SIDE)));
const neighbour = (i: N, n: number) =>
  vec3(i.mod(n), i.div(n).mod(n), i.div(n * n)).sub((n - 1) / 2);
const limit = (v: N, length: N) => v.mul(min(1, length.div(max(v.length(), 1e-7))));

/** One shared volume for contact and the drag and pressure between locks.
 * Coordinates are local to the moving head. Velocities are in the body frame. */
class HairVolume {
  readonly texture = new THREE.Storage3DTexture(SIDE, SIDE, SIDE);
  private readonly origin;
  private readonly scale;

  constructor(bounds: THREE.Box3) {
    this.texture.type = THREE.HalfFloatType;
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    const size = bounds.getSize(new THREE.Vector3()).addScalar(0.23);
    this.origin = uniform(bounds.getCenter(new THREE.Vector3()).addScaledVector(size, -0.5));
    this.scale = uniform(new THREE.Vector3(1, 1, 1).divide(size));
  }

  uv(p: N): N {
    return p.sub(this.origin).mul(this.scale);
  }

  cell(p: N): N {
    return this.uv(p).mul(SIDE);
  }

  sample(uv: N): N {
    return texture3D(this.texture, uv).level(0);
  }
}

/** A workgroup owns an entire guide. Only its centreline is simulated. The rest
 * curl, crossovers, loose ends and root bindings are shared by all draw passes. */
export class HairDynamics {
  readonly guides: import("./pick.ts").Guides;
  private readonly brush = uniform(new THREE.Vector4());
  private readonly stroke = uniform(new THREE.Vector3());

  comb(lock: THREE.Vector3 | null, delta?: THREE.Vector3) {
    if (lock && delta) {
      this.brush.value.set(lock.x, lock.y, lock.z, 1);
      this.stroke.value.copy(delta);
    } else this.brush.value.w = 0;
  }
  readonly passes: THREE.ComputeNode[];
  readonly volume: HairVolume;
  private readonly locks: N;
  private readonly each;
  private readonly links: N;
  private readonly pigment: THREE.StorageBufferAttribute;
  private readonly stops: N;
  private readonly regrowth = uniform(new THREE.Vector4());
  private readonly offsetBase;
  readonly wet;
  readonly roughness;
  readonly taperAt;
  readonly rootFade;
  readonly cropped: boolean;
  readonly gathered: boolean;
  private readonly pinned: boolean;
  readonly previous = uniform(new THREE.Matrix4());
  readonly inverse = uniform(new THREE.Matrix4());
  readonly valid = uniform(0);
  private readonly head = uniform(new THREE.Matrix4());
  private readonly shoulder = uniform(new THREE.Matrix4());
  private readonly oldShoulder = uniform(new THREE.Matrix4());
  private readonly headHeight = uniform(0);
  private readonly gustPhase = uniform(new THREE.Vector2());
  private readonly step = uniform(1 / 120);
  private readonly steps = uniform(1, "uint");
  private readonly changedBandMask = uniform(0, "uint");
  private readonly buffers: THREE.StorageBufferAttribute[] = [];
  private elapsed = 0;
  private rebase = true;

  constructor(
    renderer: THREE.WebGPURenderer,
    plan: GroomedHair,
    hair: FigureHair,
    bounds: THREE.Box3,
    surface: Surface,
    output: THREE.StorageBufferAttribute,
    own: THREE.StorageBufferAttribute,
  ) {
    const { points, spines, locks, bindings } = plan;
    const fibre = fibreOf(hair);
    const nodes = spines.length / 4;
    this.offsetBase = uniform(locks.length / 4, "uint");
    this.wet = uniform(fibre.moisture);
    this.roughness = uniform(
      (hair.locks ? 1.65 : 1 + 0.75 * hair.curl) * (1 - 0.31 * fibre.moisture - 0.14 * fibre.oil),
    );
    this.taperAt = uniform(0.9);
    this.rootFade = uniform(Math.min(0.39, 0.006 / hair.length));
    this.cropped = hair.length < 0.03;
    this.gathered = isGathered(hair);
    this.pinned = spines.every((v, i) => i % 4 !== 3 || v % 1 === 0);
    const volume = new HairVolume(bounds);
    this.volume = volume;
    const hold = (attr: THREE.StorageBufferAttribute) => {
      this.buffers.push(attr);
      return attr;
    };
    const data = (a: Float32Array<ArrayBuffer>) =>
      storage(hold(new THREE.StorageBufferAttribute(a, 4)), "vec4").toReadOnly();
    // Append material properties, keeping the solve within its existing
    // storage budget. All lanes in the workgroup share one fibre.
    const packed = new Float32Array(spines.length + plan.mechanics.length);
    packed.set(spines);
    packed.set(plan.mechanics, spines.length);
    const rest = data(packed);
    const materialBase = uniform(nodes, "uint");
    const curl = data(locks);
    this.links = data(bindings);
    this.pigment = hold(
      new THREE.StorageBufferAttribute(new Float32Array((plan.sites.length / 3) * 8), 4),
    );
    this.stops = storage(this.pigment, "vec4").toReadOnly();
    const liveGuides = hold(blank(renderer, nodes));
    this.guides = {
      rest: spines,
      current: liveGuides,
      bounds,
      sites: plan.sites,
      pinned: this.pinned,
    };
    const current = storage(liveGuides, "vec4");
    const velocity = storage(hold(blank(renderer, nodes)), "vec4");
    const delta = hold(blank(renderer, nodes));
    const offsets = storage(delta, "vec4").toReadOnly();
    const movement = storage(delta, "vec4");
    const live = hold(blank(renderer, locks.length / 2));
    this.locks = storage(live, "vec4").toReadOnly();
    const grid = hold(blank(renderer, 5 * CELLS, 1, Uint32Array));
    const cells = storage(grid, "uint");
    const add = storage(grid, "uint").toAtomic();
    const read = storage(grid, "uint").toReadOnly();
    const skin = storage(surface.position, "vec4").toReadOnly();
    const normals = storage(surface.normal, "vec4").toReadOnly();
    const wind = hair.condition === "Breezy" || hair.condition === "Wind and rain";
    const origin = (p: N) => transform(this.head, p);
    const local = (p: N) => transform(this.inverse, p);
    const reset = this.valid.lessThan(0.5);

    // L0 indices survive subdivision. Scatter the actual dressed, posed surface
    // and select the nearest sample to each cell centre, with a stable tie break.
    const contacts = Fn(() => {
      const index = instanceIndex;
      const p = volume.cell(local(skin.element(index.add(surface.currOffset)).xyz)).toVar();
      const center = p.floor().toVar();
      const dist = center
        .sub(SIDE * 0.5 - 0.5)
        .abs()
        .toVar();
      If(max(max(dist.x, dist.y), dist.z).lessThan(SIDE * 0.5 - 1), () => {
        Loop({ start: 0, end: 27, type: "int", condition: "<" }, ({ i }: { i: N }) => {
          const cell = center.add(neighbour(i, 3)).toVar();
          const d = cell.add(0.5).sub(p).toVar();
          const score = uint(float(65535).sub(d.dot(d).mul(9000)).max(1));
          atomicMax(add.element(cellId(cell)), score.shiftLeft(16).bitOr(index));
        });
      });
      return undefined;
    })().compute(surface.strainControl.count, [128]);

    // Integer accumulation is order independent. Positions and velocities are
    // read before any guide moves, including across workgroup boundaries.
    const scatter = Fn(() => {
      const id = instanceIndex;
      const p = local(current.element(id).xyz);
      const cell = cellId(
        volume
          .cell(p)
          .floor()
          .clamp(0, SIDE - 1),
      )
        .add(CELLS)
        .toVar();
      // Single fibres feel the neighbouring bundles but contribute
      // negligible volume of their own.
      const speed = velocity.element(id).toVar();
      If(speed.w.lessThan(0.5), () => {
        const v = speed.xyz.mul(FIXED).toVar();
        atomicAdd(add.element(cell), uint(1));
        atomicAdd(add.element(cell.add(CELLS)), uint(int(v.x)));
        atomicAdd(add.element(cell.add(CELLS * 2)), uint(int(v.y)));
        atomicAdd(add.element(cell.add(CELLS * 3)), uint(int(v.z)));
      });
      return undefined;
    })().compute(nodes, [128]);
    // Resolve writes the 3D hair density/velocity volume and immediately zeroes all 5 grid
    // planes on the hot cache lines so the next frame needs no separate `clear` dispatch.
    const resolve = Fn(() => {
      const id = instanceIndex;
      const n = float(cells.element(id.add(CELLS))).toVar();
      const value = (k: number) => float(int(cells.element(id.add(k * CELLS))));
      const v = vec3(value(2), value(3), value(4)).div(max(1, n).mul(FIXED));
      const xyz = ivec3(id.mod(SIDE), id.div(SIDE).mod(SIDE), id.div(SIDE * SIDE));
      textureStore(volume.texture, xyz, vec4(v, n.mul((0.022 * 34_560) / nodes)));
      cells.element(id).assign(uint(0));
      cells.element(id.add(CELLS)).assign(uint(0));
      cells.element(id.add(CELLS * 2)).assign(uint(0));
      cells.element(id.add(CELLS * 3)).assign(uint(0));
      cells.element(id.add(CELLS * 4)).assign(uint(0));
      return undefined;
    })().compute(CELLS, [128]);

    const chain = workgroupArray("vec4", GUIDE_POINTS);
    const solve = Fn(() => {
      const id = instanceIndex;
      const j = localId.x;
      const i0 = id.sub(min(j, uint(1))).toVar();
      const i2 = id.add(min(uint(LAST).sub(j), uint(1))).toVar();
      const base = materialBase.add(id.div(GUIDE_POINTS).mul(MECHANICS / 4)).toVar();
      const elastic = rest.element(base).toVar();
      const losses = rest.element(base.add(1)).toVar();
      const surfaceForces = rest.element(base.add(2)).toVar();
      const target = rest.element(id).toVar();
      const mobility = fract(target.w).div(MOBILE).toVar();
      const gap = floor(target.w).mul(1e-4).toVar();
      const tail = float(j).div(LAST).toVar();
      const last = rest.element(i0).toVar();
      const length = max(target.xyz.sub(last.xyz).length(), 0.00001).toVar();
      // A lock can rest across the shoulder, and a braid down the back. If
      // its whole target follows the head, looking back can pull it through
      // the body. Blend the preferred drape, leaving inertia and contacts
      // to move the guides. Roots and ties have zero mobility.
      const drape = smoothstep(0.05, 0.21, this.headHeight.sub(target.y)).mul(mobility).toVar();
      const carry = drape.mul(0.85).toVar();
      const carried = (p: N) => mix(turn(this.head, p), turn(this.shoulder, p), carry);
      const bend = carried(last.xyz.add(rest.element(i2).xyz).sub(target.xyz.mul(2))).toVar();
      const start = mix(
        transform(this.previous, target.xyz),
        transform(this.oldShoulder, target.xyz),
        carry,
      ).toVar();
      const goal = mix(origin(target.xyz), transform(this.shoulder, target.xyz), carry).toVar();
      const pos = reset.select(goal, current.element(id).xyz).toVar();
      const speed = reset.select(vec3(0), velocity.element(id).xyz).toVar();
      // The volume from the last display is already the drag field
      // for this one. Query it in that frame's head space.
      const old = target.xyz.add(movement.element(id).xyz.mul(this.valid)).toVar();
      const uv = volume.uv(old).toVar();
      const crowd = volume.sample(uv).toVar();
      const gradient = (x: number, y: number, z: number) => {
        const d = vec3(x, y, z).div(SIDE);
        return volume.sample(uv.add(d)).w.sub(volume.sample(uv.sub(d)).w);
      };
      const pressure = vec3(gradient(1, 0, 0), gradient(0, 1, 0), gradient(0, 0, 1)).clamp(-1, 1);
      const h = this.step;
      const dt2 = h.mul(h).toVar();
      const compliance = elastic.x.div(dt2).toVar();
      // The standing groom already hangs under its own weight. Subtract
      // that preload in the carried frame, leaving wet lengths less lifted.
      const gravity = vec3(0, -GRAVITY, 0).add(carried(vec3(0, losses.w.mul(GRAVITY), 0)));
      // At the edge of a damp lock surface tension attracts its neighbours.
      // In a dense cell pressure wins. Static charge separates dry ends.
      const packed = smoothstep(0.028, 0.22, crowd.w);
      const attraction = surfaceForces.y.mul(packed.oneMinus());
      const repulsion = surfaceForces.x.mul(packed).add(surfaceForces.z.mul(tail));
      const force = gravity
        .add(turn(this.head, pressure).mul(attraction.sub(repulsion)).mul(this.valid))
        .toVar();
      const stiffness = elastic.z
        // Shoulder support adds a 6 rad/s spring to loose lengths. A tail hangs from its tie.
        .add(drape.mul(this.gathered ? 6 : 36))
        .add(mobility.oneMinus().mul(470))
        .add(tail.oneMinus().pow(3).mul(150))
        .toVar();
      const alpha = smoothstep(0, 0.17, mobility);
      const brushed = smoothstep(0.012, 0.081, target.xyz.sub(this.brush.xyz).length())
        .oneMinus()
        .mul(alpha)
        .mul(this.brush.w)
        .toVar();
      // Even hair too short to swing gives way to a neck that bends into it.
      const yields = smoothstep(0, 0.02, mobility);
      if (wind) {
        const gust = sin(this.gustPhase.x.add(old.y.mul(7)))
          .mul(0.65)
          .add(sin(this.gustPhase.y.add(old.x.mul(13))).mul(0.21))
          .add(1);
        const air = vec3(3.2, 0.42, -1.65).mul(gust).mul(elastic.w).mul(tail).toVar();
        force.addAssign(air);
        // Start near the wind-deflected equilibrium, even for a still portrait.
        If(reset, () => {
          pos.addAssign(limit(air.div(stiffness).mul(0.52), float(0.08)).mul(alpha));
        });
      }
      const damping = exp(h.mul(losses.x).negate()).toVar();
      const frameTime = max(h.mul(float(this.steps)), 1e-6).toVar();
      const maxSpeed = float(3.4);
      const bendWeight = alpha.mul(elastic.y);
      const drag = crowd.w.mul(6).clamp(0, 1).mul(h).mul(this.valid).mul(losses.y);
      const left = chain.element(j.sub(min(j, uint(1))));
      const right = chain.element(j.add(min(uint(LAST).sub(j), uint(1))));
      const here = chain.element(j);
      Loop(
        { name: "substep", start: uint(0), end: this.steps, type: "uint", condition: "<" },
        ({ substep }: { substep: N }) => {
          const fraction = float(substep.add(1)).div(float(this.steps)).toVar();
          const anchor = mix(start, goal, fraction).toVar();
          // Pull the same material points along the moving anchor. Evaluate
          // the dashpot on the velocity of each substep, including at low FPS.
          const free = speed
            .mul(damping)
            .add(force.add(anchor.sub(pos).mul(stiffness)).mul(h))
            .toVar();
          If(brushed.greaterThan(0), () => {
            const toHand = anchor.add(this.stroke).sub(pos);
            free.addAssign(
              limit(toHand.mul(860).sub(speed.mul(31)), float(90))
                .mul(brushed)
                .mul(h),
            );
          });
          const forecast = pos.add(mix(free, crowd.xyz, drag).mul(h));
          const predicted = anchor
            .add(limit(forecast.sub(anchor), tail.mul(0.32).add(0.018)))
            .toVar();
          here.assign(vec4(mix(anchor, predicted, alpha), mobility));
          const lambda = float(0).toVar();
          workgroupBarrier();
          Loop({ name: "sweep", start: 0, end: 5, type: "int", condition: "<" }, () => {
            // Odd/even distance projections. Each edge has its own accumulated
            // XPBD multiplier, reset for each integration substep.
            for (const parity of [1, 0]) {
              If(j.greaterThan(0).and(j.mod(2).equal(parity)), () => {
                const a = left.toVar();
                const b = here.toVar();
                const axis = b.xyz.sub(a.xyz).toVar();
                const distance = max(axis.length(), 1e-7).toVar();
                const change = length
                  .sub(distance)
                  .sub(compliance.mul(lambda))
                  .div(a.w.add(b.w).add(compliance))
                  .toVar();
                const correction = axis.mul(change.div(distance)).toVar();
                lambda.addAssign(change);
                left.assign(vec4(a.xyz.sub(correction.mul(a.w)), a.w));
                here.assign(vec4(b.xyz.add(correction.mul(b.w)), b.w));
              });
              workgroupBarrier();
            }
            const error = left.xyz.add(right.xyz).sub(here.xyz.mul(2)).sub(bend);
            const relaxed = here.xyz.add(error.mul(bendWeight)).toVar();
            workgroupBarrier();
            here.assign(vec4(relaxed, mobility));
            workgroupBarrier();
          });
          const corrected = here.xyz.toVar();
          const cell = volume
            .cell(local(corrected))
            .floor()
            .clamp(0, SIDE - 1)
            .toVar();
          const hit = read.element(cellId(cell)).toVar();
          // A pose jump can place locks on the far side of the narrow contact
          // band. Seed the closest plane over a wider neighbourhood just once.
          const first = reset.and(substep.equal(0));
          If(first.and(hit.equal(0)).and(mobility.greaterThan(0)), () => {
            const best = float(0.0064).toVar();
            Loop({ start: 0, end: 125, type: "int", condition: "<" }, ({ i }: { i: N }) => {
              const candidate = read
                .element(cellId(cell.add(neighbour(i, 5).mul(3)).clamp(0, SIDE - 1)))
                .toVar();
              If(candidate.notEqual(0), () => {
                const diff = corrected
                  .sub(skin.element(candidate.bitAnd(65535).add(surface.currOffset)).xyz)
                  .toVar();
                const distance = diff.dot(diff).toVar();
                If(distance.lessThan(best), () => {
                  best.assign(distance);
                  hit.assign(candidate);
                });
              });
            });
          });
          const slip = float(1).toVar();
          const contactVelocity = vec3(0).toVar();
          If(hit.notEqual(0).and(mobility.greaterThan(0)), () => {
            const vertex = hit.bitAnd(65535).toVar();
            const away = normals.element(vertex).xyz.toVar();
            // Surface keeps both displayed poses in one buffer. Bring the
            // contact plane to the same substep as the guide. Using the end
            // pose on every step can kick a lock off a turning shoulder.
            const sample = skin.element(vertex.add(surface.currOffset)).xyz.toVar();
            const prior = skin.element(vertex.add(surface.prevOffset)).xyz.toVar();
            const band = surface.ringOffset.element(vertex).shiftRight(uint(28));
            const shifted = this.changedBandMask.bitAnd(uint(1).shiftLeft(band)).notEqual(uint(0));
            const travel = reset
              .or(shifted)
              .select(vec3(0), limit(sample.sub(prior), frameTime.mul(maxSpeed)))
              .toVar();
            const separation = corrected.sub(sample).add(travel.mul(fraction.oneMinus())).toVar();
            const penetration = gap
              .sub(separation.dot(away))
              .clamp(0, first.select(float(0.075), float(0.018)));
            If(
              separation
                .dot(separation)
                .lessThan(first.select(float(0.0064), float(0.0016)))
                .and(penetration.greaterThan(0)),
              () => {
                corrected.addAssign(away.mul(penetration).mul(yields));
                slip.assign(losses.z);
                contactVelocity.assign(travel.div(frameTime));
              },
            );
          });
          // Slow slip relative to the moving surface. On a seek the first
          // contact sweeps only place the hair, so leave it at rest.
          const freeSpeed = limit(corrected.sub(pos).div(h), maxSpeed);
          speed.assign(
            reset.select(vec3(0), freeSpeed.mul(slip).add(contactVelocity.mul(slip.oneMinus()))),
          );
          pos.assign(corrected);
          workgroupBarrier();
        },
      );
      current.element(id).assign(vec4(pos, 1));
      velocity.element(id).assign(vec4(speed, surfaceForces.w));
      const delta = local(pos).sub(target.xyz).toVar();
      movement.element(id).assign(vec4(delta, 0));
      return undefined;
    })().compute([nodes / GUIDE_POINTS, 1, 1], [GUIDE_POINTS, 1, 1]);

    this.each = uniform(points, "uint");
    const each = this.each;
    const write = storage(live, "vec4");
    const deform = Fn(() => {
      const id = instanceIndex;
      const at = float(id.mod(each))
        .div(float(each.sub(1)))
        .mul(LAST)
        .toVar();
      const j = min(uint(at), uint(LAST - 1)).toVar();
      const a = id.div(each).mul(GUIDE_POINTS).add(j).toVar();
      const b = a.add(1).toVar();
      const f = at.sub(float(j)).toVar();
      const centre = (field: N) => mix(field.element(a).xyz, field.element(b).xyz, f);
      const left = a.sub(min(j, uint(1))).toVar();
      const right = b.add(min(uint(LAST - 1).sub(j), uint(1))).toVar();
      const tangent = (field: N) =>
        mix(
          field.element(b).xyz.sub(field.element(left).xyz),
          field.element(right).xyz.sub(field.element(a).xyz),
          f,
        );
      // Shortest rotation between the rest and live tangents. Carry the fine
      // curl around the bent centreline without flattening it into a zigzag.
      const source = tangent(rest).toVar();
      const unit = (v: N) => v.div(max(v.length(), 1e-7));
      const from = unit(source).toVar();
      const to = unit(source.add(tangent(offsets))).toVar();
      const axis = tsl.cross(from, to).toVar();
      const p = curl.element(id).toVar();
      const spin = tsl.cross(axis, p.xyz.sub(centre(rest))).toVar();
      const bend = spin.add(tsl.cross(axis, spin).div(max(from.dot(to).add(1), 0.03)));
      const here = p.xyz.add(centre(offsets)).add(bend).toVar();
      const prior = write.element(id).xyz.toVar();
      write.element(id).assign(vec4(here, p.w));
      write
        .element(id.add(this.offsetBase))
        .assign(vec4(reset.select(vec3(0), prior.sub(here)), 0));
      return undefined;
    })().compute(locks.length / 4, [128]);
    const expand = followers(this.links, this.locks, own, output, each, plan);
    this.passes = [...(this.pinned ? [] : [contacts]), solve, scatter, resolve, deform, expand].map(
      asPass,
    );
  }

  recolour(hair: FigureHair, natural: Rgb, clay?: Rgb) {
    colourLocks(this.guides.sites, this.pigment.array as Float32Array, hair, clay);
    this.pigment.needsUpdate = true;
    this.regrowth.value.set(...natural, clay ? 0 : (hair.dye?.regrowth ?? 0));
  }

  pigmentAt(strand: N, along: N) {
    const index = uint(this.links.element(uint(strand).mul(4)).x)
      .mul(2)
      .toVar();
    const root = this.stops.element(index).toVar(),
      tip = this.stops.element(index.add(1)).toVar();
    const colour = mix(root.xyz, tip.xyz, smoothstep(root.w, tip.w, along));
    const grown = smoothstep(along, along.add(0.035), this.regrowth.w);
    return mix(colour, this.regrowth.xyz, grown);
  }

  /** Previous world position from a small history of guide offsets. Motion
   * includes the head mount even on a pinned root. The studio rejects class 0. */
  motion(strand: N, along: N, point: N) {
    const link = uint(strand).mul(4).toVar();
    const ids = this.links.element(link).toVar();
    const weights = this.links.element(link.add(2)).toVar();
    const w = mix(weights.xy, weights.zw, gathered(along));
    const delta = lockAt(this.locks, this.each, ids, w, along, this.offsetBase).xyz;
    const prior = transform(this.inverse, transform(this.previous, point.add(delta)));
    const difference = turn(tsl.modelWorldMatrix, prior.sub(point)).toVar();
    const valid = this.valid.greaterThan(0).and(difference.dot(difference).lessThan(0.0225));
    return motionOutput(difference, "hair", valid);
  }

  update(
    renderer: THREE.WebGPURenderer,
    head: THREE.Matrix4,
    shoulder: THREE.Matrix4,
    headHeight: number,
    gustPhase: readonly [number, number],
    dt: number,
    reset: boolean,
    display = true,
    changedBandMask = 0,
    batch?: THREE.ComputeNode[],
  ) {
    this.rebase ||= reset;
    this.elapsed += dt;
    if (!display) return;
    this.previous.value.copy(this.rebase ? head : this.head.value);
    this.head.value.copy(head);
    this.oldShoulder.value.copy(this.rebase ? shoulder : this.shoulder.value);
    this.shoulder.value.copy(shoulder);
    this.headHeight.value = headHeight;
    this.inverse.value.copy(head).invert();
    this.valid.value = this.rebase ? 0 : 1;
    this.changedBandMask.value = changedBandMask >>> 0;
    this.gustPhase.value.set(...gustPhase);
    const duration = Math.min(this.elapsed, 1 / 15);
    this.steps.value = this.rebase
      ? this.pinned
        ? 0
        : 12
      : Math.max(1, Math.ceil(duration * 120 - 1e-6));
    this.step.value = this.rebase ? 1 / 120 : duration / this.steps.value;
    if (this.rebase || !this.pinned) {
      if (batch !== undefined) batch.push(...this.passes);
      else void renderer.compute(this.passes);
    }
    this.elapsed = 0;
    this.rebase = false;
  }

  dispose() {
    for (const pass of this.passes) pass.dispose();
    for (const attr of this.buffers) attr.dispose();
    this.volume.texture.dispose();
  }
}

/** How far a strand has come together with its wisp. */
const gathered = (t: N) => smoothstep(0.03, 0.85, t);

/** The same weights and strand trim drive deformation and temporal reprojection. */
function lockAt(locks: N, each: N, group: N, w: N, t: N, start: N | number = 0) {
  const at = t.mul(float(each.sub(1))).toVar();
  const j = min(uint(at), each.sub(2)).toVar();
  const f = at.sub(float(j)).toVar();
  const point = (guide: N) => {
    const base = uint(guide).mul(each).add(j).add(start).toVar();
    return mix(locks.element(base), locks.element(base.add(1)), f);
  };
  const a = point(group.x).toVar();
  return a.add(point(group.y).sub(a).mul(w.x)).add(point(group.z).sub(a).mul(w.y)).toVar();
}

/** One interpolation on display, then visibility, light, shadow and the forward
 * fallback all read the same positions. Resolve the trim before interpolation. */
function followers(
  links: N,
  locks: N,
  own: THREE.StorageBufferAttribute,
  output: THREE.StorageBufferAttribute,
  each: N,
  { count, points, release: rootLength, frizz: rate, twist, plait }: GroomedHair,
) {
  const tones = storage(own, "vec4").toReadOnly();
  const out = storage(output, "vec4");
  const release = uniform(rootLength);
  const frequency = uniform(rate);
  const turns = uniform(twist || plait);
  return Fn(() => {
    const id = instanceIndex;
    const strand = id.div(each).toVar();
    const r = strand.mul(4).toVar();
    const group = links.element(r).toVar();
    const root = links.element(r.add(1)).toVar();
    const weights = links.element(r.add(2)).toVar();
    const places = links.element(r.add(3)).toVar();
    const index = float(id.mod(each));
    const u = index.div(float(each.sub(1))).toVar();
    const t = u.mul(group.w).toVar();
    const wisp = gathered(t).toVar();
    const p = lockAt(locks, each, group, mix(weights.xy, weights.zw, wisp), t);
    const w = mix(places.xy, places.zw, wisp).toVar();
    const tone = tones.element(strand).toVar();
    const pull = smoothstep(0, release, t)
      .mul(smoothstep(0, 0.5, tone.y))
      .toVar();
    const phase = tone.x.mul(6.283185);
    const wild = t.mul(frequency).add(phase).toVar();
    const up = w.y.mul(0.36);
    let offset = vec3(w.x, up, w.y);
    if (twist) {
      // Wind individual fibres around the lock, retaining its full outline.
      const angle = t.mul(turns).toVar();
      const a = cos(angle).toVar();
      const b = sin(angle).toVar();
      offset = vec3(w.x.mul(a).sub(w.y.mul(b)), up, w.x.mul(b).add(w.y.mul(a)));
    } else if (plait) {
      // Three bundles pass alternately over and under. Vary pitch and roll
      // per braid so adjacent rows don't all catch the same highlight.
      const start = group.x.mul(1.717);
      const turn = t
        .mul(turns)
        .mul(sin(start).mul(0.09).add(1))
        .add(start)
        .add(float(strand.mod(3)).mul((2 * Math.PI) / 3))
        .toVar();
      const roll = start.add(t.mul(2.4));
      const a = cos(roll).toVar();
      const b = sin(roll).toVar();
      const x = sin(turn).toVar();
      const z = sin(turn.mul(2)).mul(0.64).toVar();
      offset = offset.add(vec3(x.mul(a).sub(z.mul(b)), 0, x.mul(b).add(z.mul(a))).mul(1.3));
    }
    const frizz = vec3(sin(wild), sin(wild.mul(1.63)), cos(wild.mul(1.24)))
      .mul(root.w)
      .mul(pull);
    const here = p.xyz.add(root.xyz.mul(pull.oneMinus())).add(offset.mul(p.w)).add(frizz);
    // Keep the cut fraction. Baby hairs never acquire a full-length tip colour
    // or an opaque shaft, and reprojection samples this same point on the guide.
    out.element(id).assign(vec4(here, t));
    return undefined;
  })().compute(count * points, [128]);
}
