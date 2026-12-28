import * as THREE from "three/webgpu";
import type { Work } from "../body/work.ts";
import { CASTERS } from "./figure.ts";
import { Footprints, finishes, SWATCH } from "./finishes.ts";
import { library, listening, walnut, writing } from "./furniture.ts";
import { Joinery } from "./joinery.ts";
import { StudioLighting } from "./light.ts";
import { MOTION, motionOutput, type N, tsl } from "./nodes.ts";
import { ROOM_YAW, SUN, sunlight } from "./sunlight.ts";
import { marks } from "./visible.ts";

const { attribute, float, mix, output, positionWorld, smoothstep, texture, uniform, vec3, vec4 } =
  tsl;
const WALL = 3.35;
const HEIGHT = 4.82;
const WINDOW = 5.94;
const PARQUET = -0.006;
const halfPi = Math.PI / 2;
const plaster = 0x84978d;
const trim = 0x364b48;
const brass = { colour: 0xe7b466, roughness: -0.36 };

/** A low stage at the original contact plane. The parquet sits below the pile. */
function floor(b: Joinery) {
  const pitch = 0.145;
  const length = 5 * pitch;
  const shades = [0xa57452, 0xbc8c68, 0xa5795a, 0xd6ac8a, 0xc49972];
  const plank = new THREE.PlaneGeometry(length - 0.0007, pitch - 0.0007).rotateX(-halfPi);
  const wood = () => ({ ...walnut, colour: shades[Math.floor(b.next() * shades.length)]! });
  b.add(new THREE.PlaneGeometry(100, 100), walnut, [0, -0.021, 0], [-halfPi, 0, 0]);
  b.at([0, PARQUET, 0], Math.PI / 4, () => {
    for (let i = -5; i <= 5; i++) {
      for (let j = -19; j <= 19; j++) {
        const x = length * i + pitch * j;
        const z = length * i - pitch * j;
        b.add(plank.clone(), wood(), [x + length / 2, 0, z + pitch / 2]);
        b.add(plank.clone(), wood(), [x + length + pitch / 2, 0, z + length / 2], [0, halfPi, 0]);
      }
    }
  });
  plank.dispose();
  b.box(
    { colour: 0xe4d6ca, finish: "wool", roughness: 0.97 },
    [0, PARQUET / 2, 0],
    [3.76, -PARQUET, 3.66],
  );
}

function panelling(b: Joinery) {
  for (const [y, h, z] of [
    [0.08, 0.173, 0.048],
    [0.193, 0.051, 0.027],
    [3.75, 0.081, 0.046],
    [3.87, 0.19, 0.092],
    [HEIGHT - 0.072, 0.15, 0.115],
  ] as const) {
    b.box(trim, [0, y, z / 2], [WALL * 2, h, z]);
  }
  for (let i = -3; i <= 3; i++) b.box(trim, [i * 1.04, 1.97, 0.007], [0.026, 3.5, 0.024]);
}

/** A recessed arched panel behind the settee. */
function* arch(b: Joinery): Work<void> {
  b.box(0x2d4845, [0, 1.775, 0.049], [3.35, 3.55, 0.064]);
  const spring = 1.58;
  const r = 1.463;
  const profile = new THREE.Shape();
  profile.moveTo(-r, 0);
  profile.lineTo(r, 0);
  profile.absarc(0, spring, r, 0, Math.PI, false);
  profile.closePath();
  const panel = new THREE.ShapeGeometry(profile, 40);
  const uv = panel.getAttribute("uv");
  for (let i = 0; i < uv.count; i++)
    uv.setXY(i, 0.5 + uv.getX(i) / (2 * r), uv.getY(i) / (spring + r));
  b.add(panel, 0x53736b, [0, 0, 0.085]);
  for (const [radius, width, paint] of [
    [1.483, 0.048, trim],
    [1.415, 0.008, brass],
    [1.55, 0.013, trim],
  ] as const) {
    b.add(new THREE.TorusGeometry(radius, width, 8, 64, Math.PI), paint, [0, spring, 0.103]);
    for (const side of [-1, 1])
      b.post(paint, [side * radius, 0, 0.103], [side * radius, spring, 0.103], width);
  }
  yield;
  yield* library(b);
}

/** Pleated drapes flank the clear central bay. The transoms and jambs cast real shadows. */
function windows(b: Joinery) {
  const width = WINDOW;
  const height = HEIGHT - 0.43;
  for (const side of [-1, 1]) {
    const w = WALL - width / 2;
    b.box(plaster, [side * (WALL - w / 2), HEIGHT / 2, -0.045], [w, HEIGHT, 0.09]);
    const curtain = new THREE.PlaneGeometry(0.78, HEIGHT - 0.19, 96, 14);
    const p = curtain.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      const t = p.getX(i);
      const y = p.getY(i);
      const a = t * 43 + 0.2 * Math.sin(y * 2 + t);
      p.setXYZ(
        i,
        t * (1 - 0.06 * y),
        y + Math.cos(a * 2) * 0.009,
        0.094 * Math.sin(a) + 0.02 * Math.sin(2 * a),
      );
    }
    curtain.computeVertexNormals();
    b.add(curtain, 0xc7ad89, [side * 2.974, (HEIGHT - 0.16) / 2, 0.246]);
  }
  b.box(trim, [0, 0.116, 0], [width, 0.245, 0.18]);
  b.box(trim, [0, HEIGHT - 0.125, 0], [width, 0.25, 0.18]);
  b.box(walnut, [0, 0.251, 0.044], [width, 0.046, 0.309], 0.012);
  for (const x of [-2.8, -0.482, 0.236, 0.954, 1.672, 2.39])
    b.box(trim, [x, HEIGHT / 2, 0], [0.049, height, 0.131]);
  for (const y of [0.683, 1.094, HEIGHT - 0.28]) b.box(trim, [0, y, 0.006], [width, 0.051, 0.141]);
}

/** Negative diffusion coverage keeps the lens filter away from hair and skin. */
const roomOutput = () =>
  tsl.mrt({ motion: vec4(0, 0, 0, MOTION.room), scattered: vec4(output.rgb, -1) });

function swatch(map: THREE.Texture, name: "linen" | "garden", uv: N): N {
  const [x, y] = SWATCH[name];
  const st = uv
    .mul(0.98)
    .add(0.01)
    .add(tsl.vec2(x, 1 - y))
    .div(tsl.vec2(4, 2));
  return texture(map, st).rgb;
}

/** Project the distant view onto the back of the sash. A sideways step
 * shifts the nearer frame faster than the tree line, even at grazing angles. */
function glazing(map: THREE.Texture) {
  const outside = new THREE.MeshBasicNodeMaterial();
  const ray = positionWorld.sub(tsl.cameraPosition).normalize();
  const across = vec3(-Math.sin(ROOM_YAW), 0, -Math.cos(ROOM_YAW));
  const uv = tsl
    .uv()
    .sub(0.5)
    .mul(0.46)
    .add(0.5)
    .add(tsl.vec2(ray.dot(across), ray.y).mul(0.26));
  (outside as unknown as Record<string, N>).colorNode = swatch(map, "garden", uv).mul(1.65);
  outside.mrtNode = roomOutput();
  marks(outside);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(WINDOW + 0.1, HEIGHT), outside);
  glass.position.set(-WALL - 0.07, HEIGHT / 2, 0);
  glass.rotation.y = halfPi;
  glass.frustumCulled = false;
  return glass;
}

interface Surface {
  floor?: Footprints;
  extensions?: N;
}

/** Negative roughness encodes a metal in the shared vertex stream. */
function finish(map: THREE.Texture, centre: N, { floor: ground, extensions: shell }: Surface = {}) {
  const material = new THREE.MeshStandardNodeMaterial({
    side: shell || ground ? THREE.FrontSide : THREE.DoubleSide,
  });
  const nodes = material as unknown as Record<string, N>;
  const stain = attribute("stain", "vec4");
  const p = tsl.positionLocal;
  // Mirror the plaster tile every few metres, including on the long cutaway extensions.
  const uv = tsl
    .fract(tsl.vec2(p.x.add(p.z), p.y.add(p.z)).div(6.7))
    .sub(0.5)
    .abs()
    .mul(2);
  const surface = (shell ? swatch(map, "linen", uv) : texture(map).rgb).mul(stain.rgb);
  const roomTint = mix(vec3(0.94), centre.clamp(0, 1), 0.11);
  nodes.colorNode = surface.mul(roomTint);
  nodes.roughnessNode = stain.w.abs();
  nodes.metalnessNode = stain.w.lessThan(0).select(0.74, 0);
  if (shell) {
    // The extensions close the picture, but only the physical ceiling and
    // walls may block the sun. Keep the shadow projection inside the jambs.
    const vertex = attribute("position", "vec3");
    const physical = vec3(vertex.x.clamp(-WALL, WALL), vertex.y, vertex.z.clamp(-WALL, WALL));
    nodes.castShadowPositionNode = physical;
    nodes.positionNode = mix(physical, vertex, shell);
  }
  if (ground) {
    const floorUV = p.xz.mul(tsl.vec2(1, -1)).div(ground.width).add(0.5);
    nodes.colorNode = nodes.colorNode.mul(texture(ground.map, floorUV).r.max(0.06));
    nodes.receivedShadowPositionNode = positionWorld.sub(vec3(0, 0.0036, 0));
  }
  // Fade the open edge on a long pullback. Nothing outside the actual
  // room should catch a second patch of direct light or reveal a plank end.
  const edge = p.x.abs().max(p.z.abs());
  const fade = ground
    ? smoothstep(2.28, WALL + 0.21, edge)
    : shell
      ? smoothstep(WALL, WALL + 1.15, edge)
      : float(0);
  const falloff = ground
    ? mix(float(0.93), 0.74, smoothstep(0.35, WALL, p.xz.length()))
    : float(0.69);
  // The cutaway beyond a corner sees only reflected light.
  const lit = shell
    ? edge.greaterThan(WALL + 0.001).select(surface.mul(0.12), output.rgb)
    : output.rgb;
  nodes.outputNode = vec4(mix(lit.mul(falloff), vec3(0.009, 0.007, 0.006), fade), 1);
  material.setupLightingModel = () => new StudioLighting(null, false) as never;
  material.mrtNode = ground ? motionOutput(vec3(0), "floor") : roomOutput();
  marks(material);
  return material;
}

/** Which sides to open for the camera, in assembly order from the library. */
export function cutaway({ x, y, z }: THREE.Vector3Like): boolean[] {
  // Project the sight line onto the square plan so a pullback keeps the
  // side furniture in view. A high camera can see over the bookcases.
  const edge = Math.max(WALL, Math.abs(x), Math.abs(z));
  // At the wall plane the plaster turns edge-on. Its trim must disappear too.
  const cut = Math.min(WALL, Math.max(edge / 2, (y - 1.8) * 0.51));
  return [-z >= cut, -x >= cut, z >= cut, x >= cut];
}

export class Room {
  private readonly set = new THREE.Group();
  private map?: THREE.CanvasTexture<OffscreenCanvas>;
  private readonly footprints = new Footprints(2 * WALL + 2);
  private readonly sides: { wall: THREE.Mesh; furniture?: THREE.Mesh }[] = [];
  private readonly span = uniform(9);
  private readonly extensions = uniform(1);
  readonly light: THREE.DirectionalLight;
  private readonly local = new THREE.Vector3();

  constructor(scene: THREE.Scene, sample: N) {
    this.set.rotation.y = ROOM_YAW;
    this.light = sunlight(sample, this.span, CASTERS);
    scene.add(this.set, this.light, this.light.target);
  }

  *furnish(centre: N): Work<void> {
    const map = yield* finishes();
    this.map = map;
    const material = finish(map, centre);
    const ground = finish(map, centre, { floor: this.footprints });
    const batch = (b: Joinery, shared = material) => {
      const mesh = new THREE.Mesh(b.geometry(), shared);
      mesh.receiveShadow = true;
      mesh.castShadow = shared !== ground;
      if (mesh.castShadow) mesh.layers.enable(CASTERS);
      mesh.frustumCulled = false;
      this.set.add(mesh);
      return mesh;
    };
    const boards = new Joinery();
    floor(boards);
    batch(boards, ground);
    yield;
    for (const [i, dress] of [arch, null, listening, writing].entries()) {
      const turn = i * halfPi;
      const trim = new Joinery(turn);
      if (dress) panelling(trim);
      else windows(trim);
      const wall = batch(trim);
      wall.position.set(-WALL * Math.sin(turn), PARQUET, -WALL * Math.cos(turn));
      // Share one layer mask per side. The glass sits behind the frame and
      // would otherwise show a bright sliver as the eye crosses the jamb.
      if (!dress) {
        const glass = glazing(map);
        glass.layers = wall.layers;
        this.set.add(glass);
        this.sides.push({ wall });
      } else {
        const pieces = new Joinery(turn);
        pieces.footprint = (shape) => this.footprints.add(shape, wall.position);
        yield* dress(pieces);
        const furniture = batch(pieces);
        furniture.layers = wall.layers;
        furniture.position.copy(wall.position);
        this.sides.push({ wall, furniture });
      }
      yield;
    }
    // Inward faces stay open from the back. Extend the planes beyond the
    // corners for wide frames and long pullbacks through a cutaway wall.
    const shell = new Joinery();
    for (const i of [0, 2, 3])
      shell.at([0, 0, 0], i * halfPi, () =>
        shell.add(new THREE.PlaneGeometry(100, HEIGHT + 0.06), plaster, [0, HEIGHT / 2, -WALL]),
      );
    for (const side of [-1, 1])
      shell.add(
        new THREE.PlaneGeometry(50, HEIGHT + 0.06),
        plaster,
        [-WALL, HEIGHT / 2, side * (25 + WALL - 0.01)],
        [0, halfPi, 0],
      );
    shell.add(new THREE.PlaneGeometry(100, 100), 0xd8cdbc, [0, HEIGHT, 0], [halfPi, 0, 0]);
    batch(shell, finish(map, centre, { extensions: this.extensions }));
  }

  /** Room dimensions and the sun's frustum change only with the cast, never with zoom. */
  arrange(half: number): void {
    const scale = Math.max(1, (half + 0.52) / 1.82);
    this.set.scale.setScalar(scale);
    // Let the walls recede from a wider row without resizing a single chair.
    for (const { furniture } of this.sides) furniture?.scale.setScalar(1 / scale);
    this.footprints.arrange(scale);
    const { light } = this;
    const span = 9.25 * scale;
    this.span.value = span;
    light.target.position.set(0, (HEIGHT * scale) / 2, 0);
    light.position.copy(light.target.position).addScaledVector(SUN, span);
    const projection = light.shadow.camera;
    projection.left = projection.bottom = -span / 2;
    projection.right = projection.top = span / 2;
    projection.near = 0.1;
    projection.far = 2 * span + projection.near;
    projection.updateProjectionMatrix();
    light.shadow.needsUpdate = true;
  }

  frame(camera: THREE.PerspectiveCamera): void {
    // The camera is free to pass through the near side of the set. That side
    // remains in the sun's view, including the window frames and the drapes.
    const local = this.local
      .copy(camera.position)
      .applyAxisAngle(THREE.Object3D.DEFAULT_UP, -ROOM_YAW)
      .divideScalar(this.set.scale.x);
    const open = cutaway(local);
    this.extensions.value = THREE.MathUtils.clamp((HEIGHT + 2 - local.y) / 2, 0, 1);
    this.sides.forEach(({ wall }, i) => {
      if (open[i]) wall.layers.disable(0);
      else wall.layers.enable(0);
    });
  }

  dispose(): void {
    const materials = new Set<THREE.Material>();
    this.set.traverse((mesh) => {
      if (mesh instanceof THREE.Mesh) {
        mesh.geometry.dispose();
        materials.add(mesh.material);
      }
    });
    for (const material of materials) material.dispose();
    this.map?.dispose();
    this.footprints.map.dispose();
    this.light.dispose();
  }
}
