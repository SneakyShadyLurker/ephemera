import * as THREE from "three/webgpu";
import type { Figure } from "./figure.ts";
import { pigment, scattered } from "./light.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { viewSpan } from "./orbit.ts";
import { spread } from "./samples.ts";
import { Depths, LATE, type Sieve } from "./sieve.ts";
import type { Counting, HairMeshes } from "./strands.ts";
import { Transport } from "./transport.ts";

const {
  agxToneMapping,
  attribute,
  clamp,
  dot,
  exp,
  float,
  Fn,
  fract,
  If,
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
  "motion",
  "light",
  "half",
  "before",
  "sum",
  "numbers",
] as const;
type Input = (typeof INPUTS)[number];

/** Scattering, indirect lighting, temporal reconstruction and tone mapping in linear light. */
export class Darkroom {
  private readonly renderer: THREE.WebGPURenderer;
  /** What is drawn for its numbers alone, which the picture's own pass shades it from. */
  readonly counted: THREE.Scene | null;
  /** What materials read of that; null where there is none. */
  readonly counting: Counting | null;
  private count: THREE.RenderTarget | null = null;
  private target: THREE.RenderTarget | null = null;
  private across: THREE.RenderTarget | null = null;
  private light: THREE.RenderTarget | null = null;
  readonly transport: Transport;
  readonly tracing: Uniform<number>;
  /** Linear radiance and signed view depth, alternating read and write targets. */
  private sums: THREE.RenderTarget[] = [];
  private readonly inputs: Record<Input, N & { value: unknown }>;
  private readonly steps: Record<"across" | "gather" | "sum" | "show", THREE.QuadMesh>;
  private readonly outputs = mrt({ output, scattered, pigment, motion: vec4(0) });
  readonly focus = uniform(1);
  private readonly projection = uniform(1);
  private readonly near = uniform(0.1);
  private readonly far = uniform(40);
  private readonly lastOffset = new THREE.Vector2();
  private readonly texel: Uniform<THREE.Vector2> = uniform(new THREE.Vector2());
  width = 0;
  height = 0;

  /** `counting` where the chip can number triangles (`canCount`). */
  constructor(
    renderer: THREE.WebGPURenderer,
    counting: boolean,
    floorLight: number,
    subgroupMinSize = 0,
  ) {
    this.transport = new Transport(floorLight);
    this.tracing = this.transport.tracing;
    this.renderer = renderer;
    this.counted = counting ? new THREE.Scene() : null;
    const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    this.inputs = Object.fromEntries(
      INPUTS.map((name) => [name, texture(blank, uv())]),
    ) as unknown as Record<Input, N & { value: unknown }>;
    this.counting = counting
      ? {
          numbers: this.inputs.numbers,
          depths: new Depths(renderer, this.inputs.depth, subgroupMinSize),
        }
      : null;
    // Opaque fragments replace the surface. Transparent fibres write zero
    // alpha to the auxiliary layers, preserving skin diffusion and motion.
    const blend = new THREE.BlendMode(THREE.MaterialBlending);
    for (const layer of ["scattered", "pigment", "motion"]) this.outputs.setBlendMode(layer, blend);
    const at = (name: Input, p: N = uv()) => this.inputs[name].sample(p);
    const step = (fragment: N) => {
      const material = new THREE.NodeMaterial();
      const set = material as unknown as Record<string, N>;
      set.fragmentNode = fragment;
      // three's own for a quad is there only while that draws itself, and not while it is compiled.
      set.vertexNode = vec4(attribute("position", "vec3"), 1);
      material.depthTest = false;
      material.depthWrite = false;
      return new THREE.QuadMesh(material);
    };
    const depthToViewZ = (d: N) => perspectiveDepthToViewZ(d, this.near, this.far).negate();
    const viewDepth = (p: N) => depthToViewZ(at("depth", p).level(0).x);

    // Diffusion through skin as two Gaussians per colour (d'Eon 2007), one axis at a time.
    // Uses power-spaced quadrature (6 side taps for <=4 px, 8 for close-ups >4 px; <0.7/255 RMS vs exact integral).
    const reach = 0.0085;
    const widths = [
      [0.0009, 0.0028],
      [0.00055, 0.0014],
      [0.0004, 0.0008],
    ] as const;
    const shares = [0.42, 0.62, 0.72] as const;
    const makeSsssKernel = (halfCount: number, power: number) => {
      const n = 2 * halfCount + 1;
      const allTaps = Array.from(
        { length: n },
        (_, i) => Math.sign(i - halfCount) * (Math.abs(i - halfCount) / halfCount) ** power,
      );
      const rawWeights = allTaps.map((t, i) => {
        const span = Math.abs((allTaps[i + 1] ?? t) - (allTaps[i - 1] ?? t)) * 0.5 + 1e-9;
        return widths.map(([a, b], c) => {
          const bell = (s: number) => Math.exp(-0.5 * ((t * reach) / s) ** 2) / s;
          return span * (shares[c]! * bell(a) + (1 - shares[c]!) * bell(b));
        });
      });
      const active = allTaps.map((t, i) => ({ t, w: rawWeights[i]! })).slice(1, -1);
      const total = [0, 1, 2].map((c) => active.reduce((sum, { w }) => sum + w[c]!, 0));
      const normW = (w: readonly number[]) => vec3(...w.map((v, c) => v / total[c]!));
      const centerIdx = Math.floor(active.length / 2);
      return {
        centerW: normW(active[centerIdx]!.w),
        sideTaps: active.filter((_, i) => i !== centerIdx).map(({ t, w }) => ({ t, k: normW(w) })),
      };
    };
    const kernelSmall = makeSsssKernel(4, 1.6); // 6 side taps (<= 4 px)
    const kernelClose = makeSsssKernel(5, 1.5); // 8 side taps (> 4 px)
    const invReach = 1 / reach;
    const scatter = (from: Input, axis: N, pigment: N, knownZ?: N) =>
      Fn(() => {
        const here = at(from).level(0).toVar();
        // Negative coverage marks the set. Reuse the two diffusion passes
        // for focus falloff behind the subject, without sampling across its silhouette.
        If(here.a.lessThan(0), () => {
          const zRoom = knownZ ?? viewDepth(uv());
          const radius = this.projection
            .mul(0.016)
            .mul(float(1).div(this.focus).sub(float(1).div(zRoom)))
            .clamp(0, 9)
            .toVar();
          If(radius.greaterThan(0.05), () => {
            const step = axis.mul(this.texel).mul(radius.mul(0.38));
            const sum = here.rgb.mul(2).toVar();
            const seen = float(2).toVar();
            for (const i of [-3, -1, 1, 3]) {
              const tap = at(from, uv().add(step.mul(i)))
                .level(0)
                .toVar();
              const w = tap.a.lessThan(-0.998).select(Math.abs(i) === 1 ? 1.7 : 0.62, 0);
              sum.addAssign(tap.rgb.mul(w));
              seen.addAssign(w);
            }
            here.assign(vec4(sum.div(seen), -1));
          });
        });
        // Only skin scatters light, and skip the gather where radius is sub-pixel (e.g. cloth/far views).
        If(here.a.greaterThan(0), () => {
          const z = (knownZ ?? viewDepth(uv())).toVar();
          const pixels = this.projection.mul(reach).div(z).mul(pigment.a).toVar();
          If(pixels.greaterThan(0.35), () => {
            const stepUv = axis.mul(pixels).mul(this.texel).toVar();
            const sum = vec3(0).toVar();
            const seen = vec3(0).toVar();
            const runKernel = (kernel: ReturnType<typeof makeSsssKernel>) => {
              sum.assign(here.rgb.mul(kernel.centerW).mul(here.a));
              seen.assign(kernel.centerW.mul(here.a));
              for (const { t, k } of kernel.sideTaps) {
                const p = uv().add(stepUv.mul(t)).toVar();
                const there = at(from, p).level(0).toVar();
                If(there.a.greaterThan(0), () => {
                  const step = viewDepth(p).sub(z).mul(invReach);
                  const keep = exp(step.mul(step).mul(-1.2)).mul(there.a).toVar();
                  sum.addAssign(there.rgb.mul(k).mul(keep));
                  seen.addAssign(k.mul(keep));
                });
              }
            };
            If(pixels.lessThanEqual(4.0), () => {
              runKernel(kernelSmall);
            }).Else(() => {
              runKernel(kernelClose);
            });
            const wide = smoothstep(0.35, 1.1, pixels);
            here.assign(vec4(mix(here.rgb, sum.div(seen.max(1e-5)), here.a.mul(wide)), here.a));
          });
        });
        return here;
      })();

    // Put the scattered light back under the highlights before reprojection.
    const now = Fn(() => {
      const pigment = at("pigment").level(0).toVar();
      const tint = pigment.rgb;
      const colour = at("colour").level(0).rgb.toVar();
      const original = at("scattered").level(0).rgb.toVar();
      const diffuse = original.mul(tint).toVar();
      // Transparent hairs can darken the colour below the underlying skin diffuse.
      // Replace only the share still visible through them, keeping highlights sharp.
      const visible = colour.div(diffuse.max(1e-5)).min(1);
      const rawD = at("depth").level(0).x.toVar();
      const z = depthToViewZ(rawD).toVar();
      const soft = scatter("half", vec2(0, 1), pigment, z).toVar();
      const skin = colour.sub(diffuse).max(0).add(soft.rgb.mul(tint).mul(visible));
      // Hair is composited only into colour. Keep its change to the set in focus.
      const room = soft.rgb.add(colour.sub(original)).max(0);
      const current = soft.a.lessThan(0).select(room, skin);
      return this.transport.resolve(this.inputs, this.texel, current, z, rawD);
    })();
    const show = Fn(() => {
      // A new silhouette has no usable history. Filter only along strong edges.
      const c = at("sum").level(0).rgb.toVar();
      const luma = (v: N) => v.dot(vec3(0.2126, 0.7152, 0.0722));
      const corner = (x: number, y: number) =>
        luma(at("sum", uv().add(this.texel.mul(vec2(x, y)).mul(0.5))).level(0).rgb).toVar();
      const a = corner(-1, -1),
        b = corner(1, -1),
        d = corner(-1, 1),
        e = corner(1, 1);
      const gradient = vec2(a.add(b).sub(d).sub(e), b.add(e).sub(a).sub(d)).toVar();
      const contrast2 = dot(gradient, gradient).toVar();
      const thresh = luma(c).mul(0.18).max(0.03).toVar();
      If(contrast2.greaterThan(thresh.mul(thresh)), () => {
        const along = gradient.div(contrast2.sqrt()).mul(this.texel).mul(0.65);
        const sides = at("sum", uv().add(along))
          .level(0)
          .rgb.add(at("sum", uv().sub(along)).level(0).rgb);
        c.assign(mix(c, sides.mul(0.5), 0.68));
      });
      c.mulAssign(1.12);
      const glow = vec3(0).toVar();
      for (const [x, y] of [
        [3, 1],
        [-1, 3],
        [-3, -1],
        [1, -3],
      ] as const) {
        glow.addAssign(
          at("sum", uv().add(vec2(x, y).mul(this.texel).mul(2.2)))
            .level(0)
            .rgb.mul(0.25),
        );
      }
      c.addAssign(glow.sub(1.1).max(0).mul(0.05));
      const toned = agxToneMapping(c, float(1)).toVar();
      const grey = luma(toned);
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
      across: step(scatter("scattered", vec2(1, 0), at("pigment").level(0))),
      gather: step(this.transport.gather(this.inputs, this.texel, viewDepth, depthToViewZ)),
      sum: step(now),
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
    const depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedInt248Type);
    depthTexture.format = THREE.DepthStencilFormat;
    const deep = { depthBuffer: true, stencilBuffer: true, depthTexture };
    const target = new THREE.RenderTarget(w, h, { ...soft, ...deep, count: 4 });
    if (this.counted !== null) {
      // Both passes share one depth, so what is counted hides the rest and is hidden by it.
      this.count = new THREE.RenderTarget(w, h, {
        ...deep,
        magFilter: THREE.NearestFilter,
        minFilter: THREE.NearestFilter,
      });
    }
    const [colour, light, tint, motion] = target.textures as [
      THREE.Texture,
      THREE.Texture,
      THREE.Texture,
      THREE.Texture,
    ];
    colour.name = "output";
    light.name = "scattered";
    tint.name = "pigment";
    tint.type = THREE.UnsignedByteType;
    motion.name = "motion";
    motion.magFilter = motion.minFilter = THREE.NearestFilter;
    this.target = target;
    this.across = new THREE.RenderTarget(w, h, soft);
    this.light = new THREE.RenderTarget(Math.ceil(w / 2), Math.ceil(h / 2), {
      ...soft,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
    });
    this.sums = [new THREE.RenderTarget(w, h, soft), new THREE.RenderTarget(w, h, soft)];
    const { inputs } = this;
    inputs.colour.value = colour;
    inputs.motion.value = motion;
    inputs.light.value = this.light.texture;
    inputs.scattered.value = light;
    inputs.pigment.value = tint;
    inputs.depth.value = depthTexture;
    if (this.count !== null) inputs.numbers.value = this.count.texture;
    inputs.half.value = this.across.texture;
    // The kinds of picture a step reads are part of what is compiled for it (`prepare`).
    const [before, after] = this.sums as [THREE.RenderTarget, THREE.RenderTarget];
    inputs.before.value = before.texture;
    inputs.sum.value = after.texture;
    // three clears a target's depth when it first draws to it, whatever the numbers' pass has left there.
    this.renderer.setRenderTarget(target);
    this.renderer.clear();
    this.renderer.setRenderTarget(null);
    this.texel.value.set(1 / w, 1 / h);
    this.counting?.depths.resize(w, h);
    return true;
  }

  /**
   * Has the driver compile what a frame of this scene needs, and `more` passes,
   * all at once and beside the page's own work. Whatever a frame meets first is
   * compiled there and then, one thing after another, which on a chip that has
   * never seen it takes seconds.
   */
  async prepare(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    more: readonly THREE.ComputeNode[],
    scalp?: HairMeshes,
  ): Promise<void> {
    const { renderer, target, across, count, counted, counting, steps } = this;
    if (target === null || across === null) return;
    const compiled: Promise<void>[] = [];
    const { depth, stencil } = renderer;
    const into = (
      to: THREE.RenderTarget | null,
      what: THREE.Object3D,
      by: THREE.Camera,
      room?: THREE.Scene,
    ) => {
      renderer.setRenderTarget(to);
      // Drawing asks the target for these, compiling only the renderer.
      renderer.depth = to?.depthBuffer ?? depth;
      renderer.stencil = to?.stencilBuffer ?? stencil;
      compiled.push(renderer.compileAsync(what, by, room));
    };
    // The fitted scalp adds style-specific materials after the initial rehearsal.
    // Compile just those meshes against the same targets, lights and environment.
    if (!scalp) {
      into(this.light, steps.gather, steps.gather.camera);
      into(across, steps.across, steps.across.camera);
      into(this.sums.at(-1)!, steps.sum, steps.sum.camera);
      into(null, steps.show, steps.show.camera);
    }
    if (counted !== null)
      for (const mesh of scalp?.counted ?? [counted]) into(count, mesh, camera, counted);
    renderer.setMRT(this.outputs);
    into(target, scalp?.shown ?? scene, camera, scene);
    renderer.setMRT(null);
    renderer.setRenderTarget(null);
    Object.assign(renderer, { depth, stencil });
    const passes = [...(scalp ? [] : (counting?.depths.passes ?? [])), ...more];
    if (passes.length > 0) compiled.push(renderer.compileComputeAsync(passes));
    // A failed refit releases its meshes as soon as prepare rejects. Let
    // the other pipelines finish using those meshes before handing them back.
    const failed = (await Promise.allSettled(compiled)).find((p) => p.status === "rejected");
    if (failed) throw failed.reason;
  }

  /** Advance the jittered camera only on displayed frames. Sample zero discards previous history. */
  expose(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    sample: number,
    advanced: boolean,
    figures: readonly Figure[],
    sieves: readonly (readonly [sieve: Sieve, body: THREE.Matrix4])[],
  ): void {
    const { renderer, target, across, inputs, transport, light } = this;
    if (target === null || across === null || light === null) return;
    transport.previous.value.copy(transport.clip.value);
    transport.clip.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    transport.inverse.value.copy(transport.clip.value).invert();
    const { offsetX, offsetY } = camera.view!;
    transport.jitterDelta.value.set(offsetX, offsetY).sub(this.lastOffset);
    this.lastOffset.set(offsetX, offsetY);
    transport.sample.value.set(...spread(sample, 2));
    transport.clay.value = Number(figures.some((figure) => figure.clay));
    transport.advanced.value = Number(advanced);
    transport.history.value = Math.min(sample / (sample + 1), this.tracing.value ? 0.97 : 0.88);
    transport.scene.reset();
    for (const figure of figures) figure.addTo(transport.scene);
    this.projection.value = this.height / viewSpan(camera);
    this.near.value = camera.near;
    this.far.value = camera.far;
    if (this.count !== null && this.counted !== null) {
      renderer.setRenderTarget(this.count);
      renderer.render(this.counted, camera);
      if (sieves.length > 0) this.sift(this.counted, camera, sieves);
      renderer.autoClearDepth = renderer.autoClearStencil = false;
    }
    renderer.setMRT(this.outputs);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setMRT(null);
    renderer.autoClearDepth = renderer.autoClearStencil = true;
    const draw = (step: keyof Darkroom["steps"], to: THREE.RenderTarget | null) => {
      renderer.setRenderTarget(to);
      renderer.render(this.steps[step], this.steps[step].camera);
    };
    draw("gather", light);
    draw("across", across);
    const [before, after] = this.sums as [THREE.RenderTarget, THREE.RenderTarget];
    this.sums.reverse();
    inputs.before.value = before.texture;
    draw("sum", after);
    inputs.sum.value = after.texture;
    draw("show", null);
  }

  /** Adds the strands that show now and did not in the last frame. */
  private sift(
    counted: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    sieves: readonly (readonly [sieve: Sieve, body: THREE.Matrix4])[],
  ): void {
    const { renderer, counting } = this;
    if (counting === null) return;
    for (const [sieve, body] of sieves) sieve.aim(camera, body);
    void renderer.compute([
      ...counting.depths.passes,
      ...sieves.flatMap(([sieve]) => sieve.passes),
    ]);
    renderer.autoClear = false;
    camera.layers.set(LATE);
    renderer.render(counted, camera);
    camera.layers.set(0);
    renderer.autoClear = true;
  }

  private free(): void {
    this.target?.depthTexture?.dispose();
    const { target, count, across, sums } = this;
    for (const one of [target, count, across, this.light, ...sums]) one?.dispose();
  }

  dispose(): void {
    this.free();
    for (const step of Object.values(this.steps)) (step.material as THREE.Material).dispose();
  }
}

/** Fallback beyond the cutaway at extreme angles, tinted by the page. */
export function backdrop(centre: N, edge: N): N {
  const d = screenUV.sub(vec2(0.5, 0.46)).mul(vec2(1.1, 1));
  return mix(centre, edge, smoothstep(0.05, 0.85, max(d.length(), 0)));
}
