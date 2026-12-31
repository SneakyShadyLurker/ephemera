import * as THREE from "three/webgpu";
import { CLAY } from "./clay.ts";
import { SUN, SUNLIGHT } from "./daylight.ts";
import { MOTION, type N, tangentBasis, tsl } from "./nodes.ts";
import { RAY_MATERIAL, RayScene } from "./rays.ts";
import { baseMelanin, hash33, kitBase, skinColour } from "./skin.ts";

const {
  abs,
  Break,
  cos,
  float,
  Fn,
  fract,
  If,
  int,
  interleavedGradientNoise,
  ivec2,
  Loop,
  mix,
  screenCoordinate,
  screenSize,
  sin,
  smoothstep,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} = tsl;

const diffuse = (role: N) =>
  role.equal(MOTION.skin).or(role.equal(MOTION.floor)).or(role.equal(MOTION.room));
/** What may stand in the way of light from the room. Hair does, though it gathers none here itself. */
const solid = (role: N) => diffuse(role).or(role.equal(MOTION.hair));
const inside = (p: N) =>
  abs(p.x.sub(0.5))
    .max(abs(p.y.sub(0.5)))
    .lessThan(0.5);
const project = (clip: N) => clip.xy.div(clip.w.max(1e-6)).mul(vec2(0.5, -0.5)).add(0.5);

function hemisphere(n: N, pair: N): N {
  const { tU, tV } = tangentBasis(n);
  const a = pair.x.mul(2 * Math.PI);
  return tU
    .mul(cos(a))
    .add(tV.mul(sin(a)))
    .mul(pair.y.sqrt())
    .add(n.mul(pair.y.oneMinus().sqrt()))
    .toVar();
}

interface Film {
  colour: N;
  depth: N;
  pigment: N;
  motion: N;
  light: N;
  before: N;
}

const at = (map: N, p: N) => map.sample(p).level(0);

/** Camera and pose history belong to one studio, including its projection jitter and control inset. */
export class Transport {
  readonly tracing = uniform(1);
  readonly clay = uniform(0);
  readonly scene = new RayScene();
  readonly clip = uniform(new THREE.Matrix4());
  readonly inverse = uniform(new THREE.Matrix4());
  readonly previous = uniform(new THREE.Matrix4());
  readonly sample = uniform(new THREE.Vector2());
  readonly history = uniform(0);
  readonly advanced = uniform(0);
  readonly jitterDelta = uniform(new THREE.Vector2());

  // The secondary rays see the mean reflectance of the carpet.
  private readonly floor = vec3(0.127, 0.06, 0.039);
  private readonly fill: number;

  constructor(floorLight: number) {
    this.fill = floorLight / Math.PI;
  }

  private worldRaw(rawDepth: N, p: N): N {
    const h = this.inverse.mul(vec4(p.mul(vec2(2, -2)).add(vec2(-1, 1)), rawDepth, 1)).toVar();
    return h.xyz.div(h.w).toVar();
  }

  private world(depth: N, p: N): N {
    return this.worldRaw(at(depth, p).x, p);
  }

  /** Take the shorter difference at silhouettes, where a centred derivative crosses empty space. */
  private normal(depth: N, point: N, p: N, pixel: N): N {
    const delta = (offset: N) => {
      const a = this.world(depth, p.add(offset)).sub(point).toVar();
      const b = point.sub(this.world(depth, p.sub(offset))).toVar();
      return a.dot(a).lessThan(b.dot(b)).select(a, b);
    };
    return delta(vec2(0, pixel.y))
      .cross(delta(vec2(pixel.x, 0)))
      .add(vec3(0, 1e-15, 0))
      .normalize()
      .toVar();
  }

  /** Diffuse path beyond the visible layer. Each hit tests visibility along the same parallel rays as the shadow map. */
  private path(origin: N, direction: N, surfaceNormal: N, isSkin: N, random: N): N {
    const light = vec3(0).toVar();
    const weight = vec3(1).toVar();
    const point = origin.toVar();
    const ray = direction.toVar();
    const xi = random.toVar();
    const to = vec3(SUN);
    Loop(2, ({ i }: { i: N }) => {
      const { distance, normal, material } = this.scene.intersect(point, ray, 1.5);
      // A branch that hands a node back would write it a second time.
      If(distance.greaterThanEqual(1.5), () => {
        Break();
      });
      // On the first bounce from skin, reject only nearby same-orientation self-intersections
      // against the subject's coarse ellipsoid approximation (preserving floor rays, distant
      // hits, and close opposing limbs whose outward normals face back toward the origin).
      If(
        i
          .equal(0)
          .and(isSkin)
          .and(material.greaterThanEqual(0))
          .and(
            distance
              .lessThan(0.032)
              .and(normal.dot(surfaceNormal).greaterThan(0.1))
              .or(distance.lessThan(0.12).and(normal.dot(surfaceNormal).greaterThan(0.45))),
          ),
        () => {
          Break();
        },
      );
      point.addAssign(ray.mul(distance).add(normal.mul(0.002)));
      const skin = skinColour(baseMelanin(material.max(0)), float(0.39), float(0));
      const body = material.equal(RAY_MATERIAL.clay).select(vec3(...CLAY), skin);
      weight.mulAssign(
        material
          .equal(RAY_MATERIAL.floor)
          .select(this.floor, material.equal(RAY_MATERIAL.kit).select(kitBase, body)),
      );
      const cosine = normal.dot(to).toVar();
      If(cosine.greaterThan(0), () => {
        If(this.scene.occluded(point, to, 8).equal(false), () => {
          light.addAssign(
            weight
              .mul(vec3(...SUNLIGHT))
              .mul(cosine)
              .div(Math.PI),
          );
        });
      });
      // Low-frequency room fill at this bounce. Cosine sampling cancels Lambert's cosine / pi.
      light.addAssign(weight.mul(normal.y.sub(1).mul(0.05).add(this.fill)));
      xi.assign(fract(xi.mul(vec2(13.71, 19.37)).add(0.317)));
      ray.assign(hemisphere(normal, xi));
    });
    return light;
  }

  /** Half-resolution light only. Never filter the pigment or sharp highlights along with it. */
  gather(film: Film, pixel: N, viewDepth: (p: N) => N, depthToViewZ: (d: N) => N): N {
    return Fn(() => {
      // Anchor every sample to the first full pixel in its 2x2 block,
      // including a partial block at the right or bottom edge.
      const p = screenCoordinate.xy.mul(2).sub(0.5).mul(pixel).toVar();
      const kind = at(film.motion, p).w.toVar();
      const delta = vec4(0).toVar();
      If(diffuse(kind), () => {
        const room = kind.equal(MOTION.room);
        const rawD = at(film.depth, p).x.toVar();
        const point = this.worldRaw(rawD, p);
        const n = vec3(0, 1, 0).toVar();
        If(kind.notEqual(MOTION.floor), () => {
          n.assign(this.normal(film.depth, point, p, pixel));
        });
        const z = depthToViewZ(rawD).toVar();
        const noise = interleavedGradientNoise(screenCoordinate.xy);
        // Decouple azimuth and elevation across all surfaces (skin included) so half-resolution
        // indirect bounce never forms correlated diagonal herringbone bands along shadow terminators.
        const offset = vec2(noise, hash33(vec3(screenCoordinate.xy, 0.5)).y).toVar();
        const xi = fract(this.sample.add(offset)).toVar();
        const origin = point.add(n.mul(z.mul(0.00055).max(0.0008))).toVar();
        const clipOrigin = this.clip.mul(vec4(origin, 1)).toVar();
        // Nonuniform steps resolve tight contacts first. A depth jump alone is not a hit.
        // Clip space is affine along each ray: clip(origin + d*ray) = clipOrigin + d*clipRay.
        const march = (ray: N, steps: number, length: number) => {
          const result = vec3(0).toVar();
          const clipRay = this.clip.mul(vec4(ray, 0)).toVar();
          Loop(steps, ({ i }: { i: N }) => {
            const s = float(i)
              .add(xi.x)
              .add(0.6)
              .div(steps + 0.6);
            const distance = s.mul(s).mul(length).toVar();
            const clip = clipOrigin.add(clipRay.mul(distance)).toVar();
            const q = project(clip).toVar();
            If(inside(q).equal(false).or(clip.w.lessThanEqual(0)), () => {
              Break();
            });
            const dz = clip.w.sub(viewDepth(q)).toVar();
            If(dz.greaterThan(0.0006).and(dz.lessThan(distance.mul(0.32).add(0.003))), () => {
              const role = at(film.motion, q).w;
              If(solid(role), () => {
                result.assign(vec3(q, distance));
                Break();
              });
            });
          });
          return result;
        };
        const key = vec3(SUN);
        const contact = float(0).toVar();
        If(n.dot(key).greaterThan(0), () => {
          const hit = march(key, 6, 0.048);
          contact.assign(
            hit.z
              .greaterThan(0)
              .select(smoothstep(0.048, 0.004, hit.z).mul(n.dot(key)).mul(0.24), 0),
          );
        });
        // Two opposing pairs, one grazing and one nearer the normal.
        // The flat floor needs just one direction.
        const rays = kind.equal(MOTION.floor).select(int(1), int(4)).toVar();
        const bounce = vec3(0).toVar();
        const blocked = float(0).toVar();
        Loop({ start: 0, end: rays, type: "int", name: "ray" }, ({ ray }: { ray: N }) => {
          const pair = fract(xi.add(vec2(0.25, 0.61803399).mul(float(ray)))).toVar();
          const direction = hemisphere(n, pair);
          const reach = 0.24;
          const hit = march(direction, 8, reach);
          const falloff = float(0).toVar();
          const incoming = vec3(0).toVar();
          If(hit.z.greaterThan(0), () => {
            falloff.assign(smoothstep(reach, 0.018, hit.z));
            incoming.assign(at(film.colour, hit.xy).rgb.min(1.4).mul(falloff));
          });
          If(this.tracing.greaterThan(0).and(room.equal(false)), () => {
            const traced = this.path(
              origin,
              direction,
              n,
              kind.equal(MOTION.skin),
              fract(pair.mul(17.37)),
            ).min(0.85);
            // Prefer the actual detailed visible surface over its volume approximation.
            incoming.assign(mix(traced, incoming, falloff.mul(0.8)));
          });
          bounce.addAssign(incoming);
          blocked.addAssign(falloff);
        });
        const pigment = at(film.pigment, p).rgb;
        const here = at(film.colour, p).rgb.min(1).toVar();
        const albedo = kind.equal(MOTION.skin).select(pigment.mul(pigment), here.min(this.floor));
        const loss = here.mul(contact.add(blocked.div(float(rays)).mul(room.select(0.72, 0.32))));
        delta.assign(vec4(albedo.mul(bounce).mul(0.54).div(float(rays)).sub(loss), z));
      });
      return delta;
    })();
  }

  /** A depth-aware 13-tap diamond bilateral filter (radius 2 on the half-resolution lattice).
   * Preserves sub-pixel lattice offsets across odd rows/columns, smooths Monte Carlo bounce across
   * grazing curved limbs, and returns zero when no depth-compatible tap exists across a silhouette. */
  denoise(light: N, depth: N): N {
    const grid = screenCoordinate.xy.sub(0.5).mul(0.5).toVar();
    const base = grid.floor().toVar();
    const f = grid.sub(base).toVar();
    const last = screenSize.mul(0.5).ceil().sub(1).toVar();
    const invTol = float(1).div(depth.mul(0.022).add(0.015)).toVar();
    const sum = vec4(0).toVar();
    const taps = [
      [0, 0],
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
      [-2, 0],
      [2, 0],
      [0, -2],
      [0, 2],
    ] as const;
    for (const [dx, dy] of taps) {
      const p = base.add(vec2(dx, dy)).clamp(vec2(0), last);
      const tap = light.load(ivec2(p)).toVar();
      const gap = abs(tap.w.sub(depth)).mul(invTol).toVar();
      const ox = float(dx).sub(f.x);
      const oy = float(dy).sub(f.y);
      const spatial = float(1).div(ox.mul(ox).add(oy.mul(oy)).mul(0.55).add(1));
      const g2 = gap.mul(gap).add(1);
      // Hard depth cutoff (gap < 3.5) with quartic falloff prevents unmatched background taps
      // from transferring lighting onto narrow foreground silhouettes.
      const w = gap.lessThan(3.5).select(spatial.div(g2.mul(g2)), float(0));
      sum.addAssign(vec4(tap.rgb, 1).mul(w));
    }
    return sum.w.greaterThan(0.005).select(sum.rgb.div(sum.w.max(0.005)), vec3(0));
  }

  /** Reproject the same moving surface, reject disocclusions and bound old radiance by the current neighbourhood. */
  resolve(film: Film, pixel: N, current: N, depth: N, rawDepth?: N): N {
    const motion = at(film.motion, uv()).toVar();
    const colour = current.toVar();
    const lightDelta = vec3(0).toVar();
    If(diffuse(motion.w), () => {
      lightDelta.assign(this.denoise(film.light, depth));
      colour.addAssign(lightDelta);
    });
    const hair = motion.w.equal(MOTION.hair);
    const sign = motion.w.equal(MOTION.historyOnly).or(hair).select(-1, 1);
    If(this.history.greaterThan(0).and(motion.w.greaterThan(0)), () => {
      const point = (rawDepth ? this.worldRaw(rawDepth, uv()) : this.world(film.depth, uv())).add(
        motion.xyz.mul(this.advanced),
      );
      const clip = this.previous.mul(vec4(point, 1)).toVar();
      // History is already on the display grid. Reapplying sample jitter each frame diffuses pore detail.
      const q = project(clip).sub(this.jitterDelta.mul(pixel)).toVar();
      // Five bilinear taps approximate Catmull-Rom. A single bilinear
      // lookup on every small movement progressively blurs skin and eyes.
      const f = fract(q.div(pixel).sub(0.5)).toVar();
      const base = q.sub(f.mul(pixel)).toVar();
      const side = f.mul(f.oneMinus()).mul(-0.5).toVar();
      const left = side.mul(f.oneMinus()).toVar();
      const right = side.mul(f).toVar();
      const middle = side.oneMinus().toVar();
      const split = f.mul(f.mul(f.mul(-1.5).add(2)).add(0.5)).div(middle);
      const centre = base.add(split.mul(pixel)).toVar();
      const old = at(film.before, centre).toVar();
      const error = abs(old.w.mul(sign).sub(clip.w));
      // As a lock turns, adjacent fibres at different depths take turns
      // covering a pixel. Reuse light across a thin layer of the lock while
      // keeping the tighter surface test on the face and the rest of the set.
      If(
        inside(q)
          .and(clip.w.greaterThan(0))
          .and(error.lessThan(clip.w.mul(0.003).add(hair.select(0.018, 0.001)))),
        () => {
          const sum = old.rgb.mul(middle.x.mul(middle.y)).toVar();
          for (const [offset, weight] of [
            [-1, left],
            [2, right],
          ] as const) {
            const coord = base.add(pixel.mul(offset));
            const x = at(film.before, vec2(coord.x, centre.y));
            const y = at(film.before, vec2(centre.x, coord.y));
            sum.addAssign(x.rgb.mul(weight.x.mul(middle.y)));
            sum.addAssign(y.rgb.mul(weight.y.mul(middle.x)));
          }
          const filtered = sum.div(side.x.mul(side.y).oneMinus());
          // Thin moving hairs blend over the wall without writing their own
          // depth. Limit the history they can leave on dark, stationary paint.
          const allowance = colour
            .max(0)
            .mul(0.07)
            .add(abs(lightDelta).mul(0.45))
            .add(motion.w.equal(MOTION.room).select(0.0007, 0.012));
          const lo = colour.sub(allowance).toVar();
          const hi = colour.add(allowance).toVar();
          for (const [x, y] of [
            [-1, 0],
            [0, -1],
            [1, 0],
            [0, 1],
          ] as const) {
            const other = at(film.colour, uv().add(vec2(x, y).mul(pixel)))
              .rgb.add(lightDelta)
              .toVar();
            lo.assign(lo.min(other));
            hi.assign(hi.max(other));
          }
          const travel = q.sub(uv()).div(pixel).length();
          // Fine strands against the shoulder need a second coverage
          // cycle. Fade the extra history out over one pixel of travel.
          const cap = hair.select(mix(0.97, 0.94, smoothstep(0.25, 1, travel)), 0.94);
          const history = this.history.min(cap);
          const share = history.mul(mix(1, 0.45, smoothstep(1.5, 14, travel)));
          colour.assign(mix(colour, filtered.clamp(lo, hi), share));
        },
      );
    });
    return vec4(colour.clamp(0, 24), motion.w.greaterThan(0).select(depth.mul(sign), 0));
  }
}
