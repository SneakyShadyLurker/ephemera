import * as THREE from "three/webgpu";
import { pigment, scattered } from "./light.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";

const {
  agxToneMapping,
  clamp,
  dot,
  exp,
  float,
  Fn,
  fract,
  max,
  mix,
  mrt,
  output,
  perspectiveDepthToViewZ,
  screenUV,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} = tsl;

const INPUTS = [
  "colour",
  "scattered",
  "pigment",
  "depth",
  "half",
  "soft",
  "before",
  "sum",
] as const;
type Input = (typeof INPUTS)[number];

/**
 * Develops the picture: light scatters through the skin in screen space, a
 * still view gathers many differently lit frames, and the sum is toned.
 */
export class Darkroom {
  private readonly renderer: THREE.WebGPURenderer;
  private target: THREE.RenderTarget | null = null;
  private across: THREE.RenderTarget | null = null;
  private down: THREE.RenderTarget | null = null;
  private sums: [THREE.RenderTarget, THREE.RenderTarget] | null = null;
  private readonly inputs: Record<Input, N & { value: unknown }>;
  private readonly steps: Record<"across" | "down" | "sum" | "show", THREE.QuadMesh>;
  private readonly share = uniform(1);
  private readonly projection = uniform(1);
  private readonly near = uniform(0.1);
  private readonly far = uniform(40);
  private readonly texel: Uniform<THREE.Vector2> = uniform(new THREE.Vector2());
  width = 0;
  height = 0;

  constructor(renderer: THREE.WebGPURenderer) {
    this.renderer = renderer;
    const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    this.inputs = Object.fromEntries(
      INPUTS.map((name) => [name, texture(blank, uv())]),
    ) as unknown as Record<Input, N & { value: unknown }>;
    const at = (name: Input, p: N = uv()) => this.inputs[name].sample(p);
    const step = (fragment: N) => {
      const material = new THREE.NodeMaterial();
      (material as unknown as Record<string, N>).fragmentNode = fragment;
      material.depthTest = false;
      material.depthWrite = false;
      return new THREE.QuadMesh(material);
    };
    const viewDepth = (p: N) =>
      perspectiveDepthToViewZ(at("depth", p).x, this.near, this.far).negate();

    // Diffusion through skin as two Gaussians per colour (d'Eon 2007), one axis at a time.
    const reach = 0.0085;
    const taps = Array.from({ length: 19 }, (_, i) => Math.sign(i - 9) * ((i - 9) / 9) ** 2);
    const widths = [
      [0.0009, 0.0028],
      [0.00055, 0.0014],
      [0.0004, 0.0008],
    ] as const;
    const shares = [0.42, 0.62, 0.72] as const;
    const weights = taps.map((t, i) => {
      const span = Math.abs((taps[i + 1] ?? t) - (taps[i - 1] ?? t)) * 0.5 + 1e-9;
      return widths.map(([a, b], c) => {
        const bell = (s: number) => Math.exp(-0.5 * ((t * reach) / s) ** 2) / s;
        return span * (shares[c]! * bell(a) + (1 - shares[c]!) * bell(b));
      });
    });
    const total = [0, 1, 2].map((c) => weights.reduce((sum, w) => sum + w[c]!, 0));
    const scatter = (from: Input, axis: N) =>
      Fn(() => {
        const here = at(from).toVar();
        const z = viewDepth(uv()).toVar();
        const pixels = this.projection.mul(reach).div(z).mul(at("pigment").a).toVar();
        const sum = vec3(0).toVar();
        const seen = vec3(0).toVar();
        taps.forEach((t, i) => {
          const k = vec3(...weights[i]!.map((w, c) => w / total[c]!));
          const p = uv().add(axis.mul(pixels).mul(t).mul(this.texel));
          const there = at(from, p);
          const step = viewDepth(p).sub(z).div(reach);
          const keep = exp(step.mul(step).mul(-1.2)).mul(there.a);
          sum.addAssign(there.rgb.mul(k).mul(keep));
          seen.addAssign(k.mul(keep));
        });
        const wide = smoothstep(0.35, 1.1, pixels);
        return vec4(mix(here.rgb, sum.div(seen.max(1e-5)), here.a.mul(wide)), here.a);
      })();

    // The scattered light goes back under the highlights, then into the running average.
    const now = Fn(() => {
      const tint = at("pigment").rgb;
      const sharp = at("colour").rgb.sub(at("scattered").rgb.mul(tint)).max(0);
      return sharp.add(at("soft").rgb.mul(tint));
    })();
    const show = Fn(() => {
      const c = at("sum").rgb.mul(1.12).toVar();
      const glow = vec3(0).toVar();
      for (const [x, y] of [
        [3, 1],
        [-1, 3],
        [-3, -1],
        [1, -3],
      ] as const) {
        glow.addAssign(at("sum", uv().add(vec2(x, y).mul(this.texel).mul(2.2))).rgb.mul(0.25));
      }
      c.addAssign(glow.sub(1.1).max(0).mul(0.05));
      const toned = agxToneMapping(c, float(1)).toVar();
      const grey = toned.dot(vec3(0.2126, 0.7152, 0.0722));
      toned.assign(mix(vec3(grey), toned, 1.2).max(0).pow(vec3(1.09)));
      const seed = dot(uv().mul(vec2(1271.7, 3411.1)), vec2(12.9898, 78.233));
      const grain = fract(sin(seed).mul(43758.5453)).sub(0.5).div(255);
      const curve = toned
        .max(1e-5)
        .pow(vec3(1 / 2.4))
        .mul(1.055)
        .sub(0.055);
      const screen = mix(toned.mul(12.92), curve, smoothstep(0.00313, 0.00314, toned));
      return vec4(clamp(screen.add(grain), 0, 1), 1);
    })();
    this.steps = {
      across: step(scatter("scattered", vec2(1, 0))),
      down: step(scatter("half", vec2(0, 1))),
      sum: step(vec4(mix(at("before").rgb, now.min(vec3(24)), this.share), 1)),
      show: step(show),
    };
  }

  resize(width: number, height: number): boolean {
    const w = Math.max(2, Math.round(width));
    const h = Math.max(2, Math.round(height));
    if (w === this.width && h === this.height) return false;
    this.width = w;
    this.height = h;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.free();
    const flat = {
      depthBuffer: false,
      magFilter: THREE.LinearFilter,
      minFilter: THREE.LinearFilter,
    };
    const soft = { ...flat, type: THREE.HalfFloatType };
    const target = new THREE.RenderTarget(w, h, {
      ...soft,
      depthBuffer: true,
      count: 3,
      depthTexture: new THREE.DepthTexture(w, h, THREE.FloatType),
    });
    const [colour, light, tint] = target.textures as [THREE.Texture, THREE.Texture, THREE.Texture];
    colour.name = "output";
    light.name = "scattered";
    tint.name = "pigment";
    tint.type = THREE.UnsignedByteType;
    this.target = target;
    this.across = new THREE.RenderTarget(w, h, soft);
    this.down = new THREE.RenderTarget(w, h, soft);
    const exact = {
      ...flat,
      type: THREE.FloatType,
      magFilter: THREE.NearestFilter,
      minFilter: THREE.NearestFilter,
    };
    this.sums = [new THREE.RenderTarget(w, h, exact), new THREE.RenderTarget(w, h, exact)];
    const { inputs } = this;
    inputs.colour.value = colour;
    inputs.scattered.value = light;
    inputs.pigment.value = tint;
    inputs.depth.value = target.depthTexture;
    inputs.half.value = this.across.texture;
    inputs.soft.value = this.down.texture;
    this.texel.value.set(1 / w, 1 / h);
    return true;
  }

  /** Renders one frame into the running average, `share` of the new one, and shows it. */
  expose(scene: THREE.Scene, camera: THREE.PerspectiveCamera, share: number): void {
    const { renderer, target, across, down, sums, inputs } = this;
    if (target === null || across === null || down === null || sums === null) return;
    this.projection.value = this.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    this.near.value = camera.near;
    this.far.value = camera.far;
    renderer.setMRT(mrt({ output, scattered, pigment }) as never);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setMRT(null);
    const draw = (step: keyof Darkroom["steps"], to: THREE.RenderTarget | null) => {
      renderer.setRenderTarget(to);
      this.steps[step].render(renderer);
    };
    draw("across", across);
    draw("down", down);
    const [before, after] = sums;
    inputs.before.value = before.texture;
    this.share.value = share;
    draw("sum", after);
    inputs.sum.value = after.texture;
    this.sums = [after, before];
    draw("show", null);
  }

  private free(): void {
    this.target?.depthTexture?.dispose();
    for (const target of [this.target, this.across, this.down, ...(this.sums ?? [])])
      target?.dispose();
  }

  dispose(): void {
    this.free();
    for (const step of Object.values(this.steps)) (step.material as THREE.Material).dispose();
  }
}

/** The studio's backdrop, the same for wall and floor so they meet unseen. */
export function backdrop(centre: N, edge: N): N {
  const d = screenUV.sub(vec2(0.5, 0.46)).mul(vec2(1.1, 1));
  return mix(centre, edge, smoothstep(0.05, 0.85, max(d.length(), 0)));
}
