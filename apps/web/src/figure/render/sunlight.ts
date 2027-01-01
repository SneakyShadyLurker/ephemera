import * as THREE from "three/webgpu";
import { ROOM_YAW, roomFill, SUN, SUNLIGHT, windowRadiance } from "./daylight.ts";
import { type N, tsl } from "./nodes.ts";

const {
  cameraWorldMatrix,
  cos,
  floor,
  Fn,
  float,
  If,
  interleavedGradientNoise,
  ivec2,
  lightShadowMatrix,
  normalWorld,
  property,
  reference,
  renderGroup,
  screenCoordinate,
  shadowPositionWorld,
  sin,
  smoothstep,
  texture,
  textureLoad,
  uint,
  uniform,
  vec2,
  vec3,
  vec4,
} = tsl;

const GOLDEN_ANGLE = 2.399963229728653;
const vogelTable = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const r = Math.sqrt((i + 0.5) / n);
    const theta = i * GOLDEN_ANGLE;
    return { x: Math.cos(theta) * r, y: Math.sin(theta) * r, r };
  });
const BLOCKER_TAPS = vogelTable(4);
const FILTER_TAPS = vogelTable(6);
const ROOM_FILTER_TAPS = vogelTable(4);
const SINK_TAPS = vogelTable(8);

/** The axes of the picture the sun sees: to its right and up. */
const RIGHT = new THREE.Vector3(0, 1, 0).cross(SUN).normalize();
const UP = SUN.clone().cross(RIGHT);
const PENUMBRA = 0.024;
/** Metres around a point that are searched for what blocks its light. */
const SEARCH = 0.018;
/** The least blur in metres on hair and furniture. A few thick strands stand in for all in the
 * sun's view, and would show one by one on their neighbours. */
const LOOSEST = 0.0028;
/** Metres of hair that let the sun through whole, and how fast it fades beyond them. */
const FRINGE = 0.0012;
const DENSE = 95;
/** What the map of the people may hold at most, shared out over however many stand there. */
const TEXELS = 7_000_000;
const LONGEST = 4096;

/** What casts shadows stands on layers of its own: the people, who move, and the room, which never does. */
export const CASTERS = 1;
export const SET = 3;

export interface Transmission {
  thickness: N;
  transmissionOnly: N;
}

/**
 * Compile-time shadow specialization attached via `material.userData.shadowMode`.
 * Eliminates dead shadow branches from every shader (e.g. skin never compiles hair transmittance
 * or veil shortcuts; hair/veil/brow/room never compile skin PCSS or subsurface thickness).
 */
export type ShadowMode = "skin" | "hair" | "hairVeil" | "browVeil" | "clay" | "default";

/** Where a person may cast a shadow from, through every clip and turn. */
export interface Stage {
  x: number;
  radius: number;
  top: number;
}

/**
 * The stage of someone `height` metres tall at `x`, who needs `half` in the row.
 * In a squat the fingertips reach up to 0.465 of the height from the feet; the
 * margin holds the skin around them, soft tissue in motion and the filter.
 * Raised hands and full hair fit below the top.
 */
export const stageOf = (x: number, half: number, height: number): Stage => ({
  x,
  radius: Math.max(half, 0.465 * height) + 0.05,
  top: 1.28 * height,
});

/** The way a smooth surface faces, in the camera's space. Left at zero where a material names none. */
export const facet = property("vec3", "sunFacet");
/** Minimum filter radius in texels where a material asks for a softer shadow.
 * Like the facet, this is local to the fragment and otherwise starts at zero. */
export const shadowRadius = property("float", "sunShadowRadius");

/** The rectangle of the sun's view that holds these people, in metres from the room's origin. */
export function framed(people: readonly Stage[]) {
  const box = { left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity };
  // How far a flat disc of radius one reaches up the sun's view.
  const tilt = Math.hypot(UP.x, UP.z);
  for (const { x, radius, top } of people) {
    box.left = Math.min(box.left, x * RIGHT.x - radius);
    box.right = Math.max(box.right, x * RIGHT.x + radius);
    box.bottom = Math.min(box.bottom, x * UP.x - radius * tilt);
    box.top = Math.max(box.top, x * UP.x + top * UP.y + radius * tilt);
  }
  const width = box.right - box.left;
  const height = box.top - box.bottom;
  const texel = Math.max(Math.sqrt((width * height) / TEXELS), Math.max(width, height) / LONGEST);
  return { ...box, texel, columns: Math.ceil(width / texel), rows: Math.ceil(height / texel) };
}

/** Shared per-fragment rotation & geometric-slope data hoisted once across both shadow maps. */
interface ShadowFrame {
  mode: ShadowMode;
  ca: N;
  sa: N;
  named: N | null;
  grazing: N | null;
  tilt: N | null;
  steep: N | null;
}

const activeShadowFrame = new WeakMap<THREE.NodeBuilder, ShadowFrame>();

interface ShadowNodeInternals {
  shadowMap: THREE.RenderTarget | null;
  setupRenderTarget(
    shadow: THREE.LightShadow,
    builder: THREE.NodeBuilder,
  ): { depthTexture: THREE.DepthTexture; shadowMap: THREE.RenderTarget };
  setupShadowCoord(builder: THREE.NodeBuilder, shadowPosition: N): N;
}

/**
 * Mode-specialized `THREE.ShadowNode` that owns one shared depth render target and emits only
 * the shadow filter required by `builder.material.userData.shadowMode`.
 */
class ModeShadowNode extends THREE.ShadowNode {
  private depthTex: THREE.DepthTexture | null = null;
  private readonly filter: (frame: ShadowFrame, depthTexture: THREE.DepthTexture, at: N) => N;

  constructor(
    light: THREE.DirectionalLight,
    filter: (frame: ShadowFrame, depthTexture: THREE.DepthTexture, at: N) => N,
  ) {
    super(light);
    this.filter = filter;
  }

  override setup(builder: THREE.NodeBuilder): never {
    if (builder.renderer.shadowMap.enabled === false) return float(1) as never;
    const self = this as unknown as ShadowNodeInternals;
    return Fn(() => {
      if (self.shadowMap === null) {
        const { renderer, camera } = builder;
        const { depthTexture, shadowMap } = self.setupRenderTarget(this.shadow, builder);
        const linear = renderer.shadowMap.type === THREE.PCFShadowMap;
        depthTexture.minFilter = linear ? THREE.LinearFilter : THREE.NearestFilter;
        depthTexture.magFilter = linear ? THREE.LinearFilter : THREE.NearestFilter;
        const ortho = this.shadow.camera as THREE.OrthographicCamera & { _reversedDepth: boolean };
        if (camera) ortho.coordinateSystem = camera.coordinateSystem;
        ortho._reversedDepth = renderer.reversedDepthBuffer;
        ortho.updateProjectionMatrix();
        self.shadowMap = shadowMap;
        this.shadow.map = shadowMap;
        this.shadow.needsUpdate = true;
        this.depthTex = depthTexture;
      }
      const shadowMatrix = lightShadowMatrix(this.light);
      const normalBias = reference("normalBias", "float", this.shadow).setGroup(renderGroup);
      const shadowPosition = shadowMatrix.mul(shadowPositionWorld.add(normalWorld.mul(normalBias)));
      const shadowCoord = self.setupShadowCoord(builder, shadowPosition);
      const frame = activeShadowFrame.get(builder)!;
      const frustumTest = shadowCoord.x
        .greaterThanEqual(0)
        .and(shadowCoord.x.lessThanEqual(1))
        .and(shadowCoord.y.greaterThanEqual(0))
        .and(shadowCoord.y.lessThanEqual(1))
        .and(shadowCoord.z.lessThanEqual(1));
      const filtered = this.filter(frame, this.depthTex!, shadowCoord);
      return frustumTest.select(filtered, float(1));
    })() as never;
  }
}

/** One of the sun's two pictures of the scene, and what a shader needs to measure in it. */
class View {
  readonly light = new THREE.DirectionalLight();
  /** Metres across, up and deep. */
  private readonly extent = uniform(new THREE.Vector3(1, 1, 1));
  private readonly size = uniform(new THREE.Vector2(1, 1));

  constructor(layer: number, normalBias: number) {
    this.light.castShadow = true;
    const { shadow } = this.light;
    shadow.autoUpdate = false;
    shadow.camera.layers.set(layer);
    shadow.normalBias = normalBias;
  }

  /** Looks along the sunlight at `centre`, from `before` metres in front of it to `behind` past it. */
  aim(
    centre: THREE.Vector3,
    [width, height]: readonly [number, number],
    [columns, rows]: readonly [number, number],
    [before, behind]: readonly [number, number],
  ): void {
    const { light, extent, size } = this;
    light.target.position.copy(centre);
    light.position.copy(centre).addScaledVector(SUN, before);
    for (const object of [light, light.target]) object.updateMatrixWorld();
    const { camera, mapSize } = light.shadow;
    camera.left = -width / 2;
    camera.right = width / 2;
    camera.bottom = -height / 2;
    camera.top = height / 2;
    camera.near = 0;
    camera.far = before + behind;
    camera.updateProjectionMatrix();
    mapSize.set(columns, rows);
    size.value.copy(mapSize);
    extent.value.set(width, height, camera.far);
    light.shadow.needsUpdate = true;
  }

  /**
   * Builds a `ModeShadowNode` for this map. Each material compiles only its own shadow path
   * while sharing the single underlying depth render target.
   */
  shadowNode(
    sample: N,
    measure?: (depth: N, seen: N, sampleDepth: (offset: N) => N) => N,
    isRoom = false,
  ): ModeShadowNode {
    const { extent, size } = this;
    return new ModeShadowNode(this.light, (frame, depthTexture, at) => {
      const { mode, ca, sa } = frame;
      const gap = (p: N) =>
        at.z
          .sub(textureLoad(depthTexture, ivec2(p.mul(size).clamp(vec2(0), size.sub(1)))))
          .mul(extent.z)
          .toVar();
      const seen = float(1).toVar();
      const inside = at.xy.sub(0.5).abs();
      If(inside.x.max(inside.y).lessThan(0.5).and(at.z.lessThan(1)), () => {
        if (mode === "hairVeil" || mode === "browVeil") {
          if (isRoom) {
            seen.assign(texture(depthTexture, at.xy).compare(at.z));
          } else {
            const invExt = vec2(1).div(extent.xy).toVar();
            // Cycle all 4 opposite Vogel pairs across frames via the independent temporal dimension
            // so every radius in SINK_TAPS receives equal weight over time at 2 taps/frame.
            const pair = uint(floor(sample.y.mul(4)))
              .bitAnd(uint(3))
              .toVar();
            const is1 = pair.equal(uint(1));
            const is2 = pair.equal(uint(2));
            const is3 = pair.equal(uint(3));
            const pickTap = (a: number, b: number, c: number, d: number) =>
              is3.select(
                vec2(SINK_TAPS[d]!.x, SINK_TAPS[d]!.y),
                is2.select(
                  vec2(SINK_TAPS[c]!.x, SINK_TAPS[c]!.y),
                  is1.select(
                    vec2(SINK_TAPS[b]!.x, SINK_TAPS[b]!.y),
                    vec2(SINK_TAPS[a]!.x, SINK_TAPS[a]!.y),
                  ),
                ),
              );
            const t0 = pickTap(0, 1, 2, 3).toVar();
            const t1 = pickTap(4, 5, 6, 7).toVar();
            const fibrous = mode === "hairVeil";
            const radius = fibrous ? 0.0032 : LOOSEST;
            const d0 = vec2(ca.mul(t0.x).sub(sa.mul(t0.y)), sa.mul(t0.x).add(ca.mul(t0.y)))
              .mul(radius)
              .mul(invExt);
            const d1 = vec2(ca.mul(t1.x).sub(sa.mul(t1.y)), sa.mul(t1.x).add(ca.mul(t1.y)))
              .mul(radius)
              .mul(invExt);
            if (fibrous) {
              const s0 = tsl.exp(gap(at.xy.add(d0)).sub(FRINGE).max(0).mul(-DENSE));
              const s1 = tsl.exp(gap(at.xy.add(d1)).sub(FRINGE).max(0).mul(-DENSE));
              seen.assign(s0.add(s1).mul(0.5));
            } else {
              seen.assign(
                texture(depthTexture, at.xy.add(d0))
                  .compare(at.z)
                  .add(texture(depthTexture, at.xy.add(d1)).compare(at.z))
                  .mul(0.5),
              );
            }
          }
          return;
        }
        // Opaque hair: first strand in the sun's view sets optical depth through hair.
        if (mode === "hair" && !isRoom) {
          const invExt = vec2(1).div(extent.xy).toVar();
          const sum = float(0).toVar();
          for (const tap of SINK_TAPS) {
            const delta = vec2(ca.mul(tap.x).sub(sa.mul(tap.y)), sa.mul(tap.x).add(ca.mul(tap.y)))
              .mul(0.0032)
              .mul(invExt);
            const depth = gap(at.xy.add(delta));
            sum.addAssign(tsl.exp(depth.sub(FRINGE).max(0).mul(-DENSE)));
          }
          seen.assign(sum.div(8));
          return;
        }
        const rotated = (x: number, y: number) =>
          vec2(ca.mul(x).sub(sa.mul(y)), sa.mul(x).add(ca.mul(y)));
        const sampleDepth = (delta: N) => gap(at.xy.add(delta.div(extent.xy)));
        const rawCentre = gap(at.xy);
        const enough =
          mode === "skin" && measure
            ? measure(rawCentre, seen, (delta) =>
                sampleDepth(
                  vec2(ca.mul(delta.x).sub(sa.mul(delta.y)), sa.mul(delta.x).add(ca.mul(delta.y))),
                ),
              )
            : undefined;
        const look = () => {
          const hasFacet = frame.named !== null;
          const grazing = frame.grazing;
          const tilt = frame.tilt;
          const zRef = grazing ? at.z.sub(grazing.div(extent.z)).toVar() : at.z;
          const centre = grazing ? rawCentre.sub(grazing).toVar() : rawCentre;
          const distance = centre.max(0).toVar();
          const count = centre.greaterThan(0).select(1, 0).toVar();
          for (const tap of BLOCKER_TAPS) {
            const delta = rotated(tap.x * SEARCH, tap.y * SEARCH).toVar();
            let d = sampleDepth(delta);
            if (grazing) d = d.sub(grazing);
            if (tilt) d = d.add(delta.dot(tilt));
            const dv = d.toVar();
            const blocker = frame.steep
              ? dv.greaterThan(frame.steep.mul(tap.r * SEARCH))
              : dv.greaterThan(0.6 * tap.r * SEARCH);
            distance.addAssign(blocker.select(dv, 0));
            count.addAssign(blocker.select(1, 0));
          }
          const minWidth = hasFacet
            ? frame.named!.select(extent.x.div(size.x).mul(shadowRadius.max(0.55)), LOOSEST)
            : float(LOOSEST);
          if (isRoom) {
            // Static room geometry has large meter-scale silhouettes: when no blocker lies
            // within the 18 mm search disk, skip PCF; otherwise 4 rotated Vogel taps converge
            // cleanly through TAA.
            If(count.greaterThan(0), () => {
              const width = distance.div(count).mul(PENUMBRA).min(0.095).max(minWidth).toVar();
              const sum = float(0).toVar();
              for (const tap of ROOM_FILTER_TAPS) {
                const delta = rotated(tap.x, tap.y).mul(width).toVar();
                const depth = tilt ? zRef.add(delta.dot(tilt).div(extent.z)) : zRef;
                sum.addAssign(
                  texture(depthTexture, at.xy.add(delta.div(extent.xy))).compare(depth),
                );
              }
              seen.assign(sum.div(ROOM_FILTER_TAPS.length));
            });
          } else if (hasFacet) {
            // On smooth sunlit skin with zero blockers and default filter width (0.55 texels),
            // a single hardware 2x2 PCF compare covers the exact same sub-texel neighborhood
            // as 6 taps clustered inside 0.55 texels.
            const tightClear = count
              .equal(0)
              .and(frame.named!)
              .and(shadowRadius.lessThanEqual(0.55));
            If(tightClear, () => {
              seen.assign(texture(depthTexture, at.xy).compare(zRef));
            }).Else(() => {
              const width = distance
                .div(count.max(1))
                .mul(PENUMBRA)
                .min(0.095)
                .max(minWidth)
                .toVar();
              const sum = float(0).toVar();
              for (const tap of FILTER_TAPS) {
                const delta = rotated(tap.x, tap.y).mul(width).toVar();
                const depth = zRef.add(delta.dot(tilt!).div(extent.z));
                sum.addAssign(
                  texture(depthTexture, at.xy.add(delta.div(extent.xy))).compare(depth),
                );
              }
              seen.assign(sum.div(FILTER_TAPS.length));
            });
          } else {
            const width = distance.div(count.max(1)).mul(PENUMBRA).min(0.095).max(LOOSEST).toVar();
            const sum = float(0).toVar();
            for (const tap of FILTER_TAPS) {
              const delta = rotated(tap.x, tap.y).mul(width).toVar();
              sum.addAssign(texture(depthTexture, at.xy.add(delta.div(extent.xy))).compare(zRef));
            }
            seen.assign(sum.div(FILTER_TAPS.length));
          }
        };
        if (enough) If(enough.equal(false), look);
        else look();
      });
      return seen;
    });
  }

  dispose(): void {
    this.light.dispose();
  }
}

/** Both pictures at once. The room's is asked only about what the people leave lit. */
class SunShadow extends THREE.ShadowBaseNode {
  private readonly people: ModeShadowNode;
  private readonly room: ModeShadowNode;
  private readonly jitter: N;

  constructor(
    peopleLight: THREE.DirectionalLight,
    people: ModeShadowNode,
    room: ModeShadowNode,
    jitter: N,
  ) {
    super(peopleLight);
    this.people = people;
    this.room = room;
    this.jitter = jitter;
  }

  override setup(builder: THREE.NodeBuilder): never {
    return Fn(() => {
      this.setupShadowPosition(builder);
      const mode =
        (builder.material?.userData as { shadowMode?: ShadowMode } | undefined)?.shadowMode ??
        "default";
      // Hoist rotated Vogel angle and geometric receiver slope once across both shadow maps.
      const angle = interleavedGradientNoise(screenCoordinate.xy)
        .add(this.jitter.x)
        .mul(2 * Math.PI)
        .toVar();
      const ca = cos(angle).toVar();
      const sa = sin(angle).toVar();
      let named: N | null = null;
      let grazing: N | null = null;
      let tilt: N | null = null;
      let steep: N | null = null;
      if (mode === "skin" || mode === "clay") {
        named = facet.dot(facet).greaterThan(0.25).toVar();
        const world = cameraWorldMatrix.mul(vec4(facet, 0)).xyz.toVar();
        const cosL = world.dot(vec3(SUN)).toVar();
        grazing = named.select(smoothstep(0.32, 0.03, cosL).mul(0.002), float(0)).toVar();
        tilt = named
          .select(
            vec2(world.dot(vec3(RIGHT)), world.dot(vec3(UP)).negate()).div(cosL.max(0.18)),
            vec2(0),
          )
          .toVar();
        steep = named.select(float(0.22), 0.6).toVar();
      }
      activeShadowFrame.set(builder, { mode, ca, sa, named, grazing, tilt, steep });
      const seen = float(this.people).toVar();
      If(seen.greaterThan(0), () => {
        seen.mulAssign(float(this.room));
      });
      return seen;
    })() as never;
  }

  /** Each picture renders itself when it is asked to. */
  override updateBefore(): undefined {
    return undefined;
  }

  override dispose(): void {
    this.people.dispose();
    this.room.dispose();
    super.dispose();
  }
}

/**
 * The sunlight and its shadows. The people's map is fitted to them and drawn
 * again whenever they move; the room stands still, so its own is drawn once.
 * Nobody appears in the coarse one, which would shade them with stripes.
 */
export class Sunlight {
  private readonly people: View;
  private readonly room: View;
  private readonly shadow: SunShadow;

  constructor(sample: N) {
    this.people = new View(CASTERS, 0.0013);
    this.room = new View(SET, 0.0016);
    const { light } = this.people;
    light.color.setRGB(...SUNLIGHT);
    light.shadow.bias = -0.00004;
    this.room.light.shadow.bias = -0.00009;
    const thickness = property("float");
    // Only the skin shader sets this flag.
    const transmissionOnly = property("bool");
    light.userData.transmission = { thickness, transmissionOnly } satisfies Transmission;
    const peopleNode = this.people.shadowNode(sample, (depth, seen, sampleDepth) => {
      thickness.assign(depth);
      // Back-facing transmission: filter across a 3.6 mm rotated Vogel disk so grazing silhouette
      // texels on thick limbs/flanks never produce false glowing dots, while thin backlit
      // structures (ears, nostrils, fingers) yield smooth warm attenuation.
      If(transmissionOnly, () => {
        const sumD = float(0).toVar();
        const valid = float(0).toVar();
        for (const tap of BLOCKER_TAPS) {
          const d = sampleDepth(vec2(tap.x * 0.0036, tap.y * 0.0036)).toVar();
          const ok = d.greaterThan(0.0018).and(d.lessThan(0.036));
          sumD.addAssign(ok.select(d, 0));
          valid.addAssign(ok.select(1, 0));
        }
        const avgD = sumD.div(valid.max(1)).toVar();
        const clean = valid.greaterThanEqual(3.5).and(avgD.lessThan(0.035));
        thickness.assign(clean.select(avgD, float(1)));
        If(clean.equal(false), () => {
          seen.assign(0);
        });
      });
      return transmissionOnly;
    });
    const roomNode = this.room.shadowNode(sample, undefined, true);
    this.shadow = new SunShadow(light, peopleNode, roomNode, sample);
    light.shadow.shadowNode = this.shadow;
  }

  /** The light to put in the scene. Its `shadow` is the people's, to be drawn again when they move. */
  get light(): THREE.DirectionalLight {
    return this.people.light;
  }

  /** A room `scale` times its own size and `height` metres high, with these people in it. */
  arrange(scale: number, height: number, people: readonly Stage[]): void {
    const span = 9.25 * scale;
    const size = 2560;
    const middle = new THREE.Vector3(0, (height * scale) / 2, 0);
    this.room.aim(middle, [span, span], [size, size], [span - 0.1, span]);
    const box = framed(people);
    const { texel, columns, rows } = box;
    const centre = new THREE.Vector3()
      .addScaledVector(RIGHT, (box.left + box.right) / 2)
      .addScaledVector(UP, (box.bottom + box.top) / 2);
    const depth = Math.max(...people.map(({ x, radius, top }) => Math.abs(x) + radius + top));
    this.people.aim(centre, [columns * texel, rows * texel], [columns, rows], [depth, span]);
  }

  dispose(): void {
    this.shadow.dispose();
    this.people.dispose();
    this.room.dispose();
  }
}

/** Corneal reflections in room space. The window frame and the broad, cool
 * sky stay visible when the smaller highlight moves behind the upper lid. */
export function reflection(ray: N, fresnel: N): N {
  const glint = smoothstep(0.982, 0.9996, ray.dot(vec3(SUN)));
  const toward = ray.dot(vec3(-Math.cos(ROOM_YAW), 0, Math.sin(ROOM_YAW)));
  const along = ray.dot(vec3(Math.sin(ROOM_YAW), 0, Math.cos(ROOM_YAW)));
  const frame = smoothstep(0.006, 0.037, along.sub(toward.mul(0.07)).abs())
    .mul(0.66)
    .add(0.34);
  const sky = windowRadiance(ray, float(0.06)).mul(frame).mul(4.3);
  // Grazing rays meet the lids and socket. Limit the broad return there
  // so a turning eye does not acquire a bright ring around the iris.
  const fill = roomFill(ray.y).mul(fresnel.min(0.043)).mul(1.95);
  return vec3(...SUNLIGHT)
    .mul(glint.mul(29))
    .add(sky)
    .mul(fresnel)
    .add(fill);
}
