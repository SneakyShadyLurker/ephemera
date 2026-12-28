import * as THREE from "three/webgpu";
import { apiFetch } from "../../api.ts";
import areolaUrl from "../assets/areola.avif";
import bodyUrl from "../assets/body.avif";
import clothUrl from "../assets/cloth.avif";
import detailUrl from "../assets/detail.avif";
import faceUrl from "../assets/face.avif";
import faceAgeUrl from "../assets/face-age.avif";
import faceHdUrl from "../assets/face-hd.avif";
import intimateUrl from "../assets/intimate.avif";
import irisUrl from "../assets/iris.avif";
import poresUrl from "../assets/pores.avif";
import socksUrl from "../assets/socks.avif";
import tintUrl from "../assets/tint.avif";
import { HAIRLINE } from "../body/groom.ts";
import { foreheadY } from "./facial.ts";
import { garment } from "./garment.ts";
import { StudioLighting } from "./light.ts";
import { motionOutput, type N, tangentBasis, tsl, type Uniform } from "./nodes.ts";
import { areolaPlane, cleftSupport, lowerBreastFold, personal, type Relief } from "./surface.ts";
import type { AttachedKind, AttachedSite, Site } from "./visible.ts";

const {
  abs,
  atan,
  cos,
  cross,
  dot,
  exp,
  float,
  floor,
  Fn,
  fract,
  If,
  max,
  min,
  mix,
  mx_noise_float,
  normalize,
  property,
  sin,
  smoothstep,
  sqrt,
  texture,
  transformNormalToView,
  vec2,
  vec3,
  vec4,
} = tsl;

/** How one person's skin looks. */
export interface Look extends Relief {
  atlas: FaceAtlas;
  /** 0 very fair to 1 very deep. */
  tone: Uniform<number>;
  /** -1 cool/rosy, 0 neutral, +1 warm/olive/golden skin undertone. */
  undertone: Uniform<number>;
  freckles: Uniform<number>;
  /** A colour no human skin has, and how much of it. */
  tint: Uniform<THREE.Vector3>;
  tinted: Uniform<number>;
  /** The hair's colour at the root: it shows on the scalp, brows, stubble and pubic base. */
  hair: Uniform<THREE.Vector3>;
  /** 0 for no hair, otherwise the density at the sides and nape. */
  scalp: Uniform<number>;
  hairline: Uniform<THREE.Vector3>;
  /** 0 clean-shaven, 1 dense stubble. */
  stubble: Uniform<number>;
  /** 0 shaved, 0.55 trimmed, 1 natural pubic hair density. */
  pubicDensity: Uniform<number>;
  /** Melanin shift for nipples/areolae relative to phenotype baseline (-1 pale pink to +1 deep brown). */
  nipplePigment: Uniform<number>;
  /** Vascular rose warmth shift for nipples/areolae (-0.5 brown/earthy to +1 rosy/pink). */
  nippleRose: Uniform<number>;
  /** Intimate pelvic skin hyperpigmentation shift relative to phenotype baseline (-0.6 to +0.9). */
  pelvisPigment: Uniform<number>;
  /** Per-person rotation angle (radians) for areola macro textures. */
  nippleAngle: Uniform<number>;
}

export interface Scans {
  detail: THREE.Texture;
  pores: THREE.Texture;
  tint: THREE.Texture;
  cloth: THREE.Texture;
  socks: THREE.Texture;
  /** 2-panel side-by-side atlas: left [0..0.5] facial physiology, right [0.5..1] facial detail normal+cavity. */
  face: THREE.Texture;
  faceAge: THREE.Texture;
  body: THREE.Texture;
  /** 2-panel side-by-side atlas: left [0..0.5] areola normal+cavity, right [0.5..1] melanin/vascular/Montgomery. */
  areola: THREE.Texture;
  intimate: THREE.Texture;
  iris: THREE.Texture;
}

/** The scans' files stay in tab memory, still packed, so that another figure needs no network. */
const packed = new Map<string, Promise<Blob>>();

function scanFile(url: string): Promise<Blob> {
  const known = packed.get(url);
  if (known !== undefined) return known;
  const loading = apiFetch(url).then((response) => {
    if (!response.ok) throw new Error(`Failed to load skin scan ${url}`);
    return response.blob();
  });
  packed.set(url, loading);
  loading.catch(() => packed.delete(url));
  return loading;
}

/** One texture slot and one high-resolution upload per studio, shared by every person. */
export class FaceAtlas {
  readonly active = tsl.uniform(0);
  readonly map: Uniform<THREE.Texture>;
  private readonly base: THREE.Texture;
  private fine?: THREE.Texture;
  private requested = false;

  constructor(pores: THREE.Texture) {
    this.base = pores;
    this.map = texture(pores) as Uniform<THREE.Texture>;
  }

  select(close: boolean): boolean {
    const selected = close && this.fine ? this.fine : this.base;
    if (selected !== this.map.value) this.map.value = selected;
    this.active.value = selected === this.base ? 0 : 1;
    return close && !this.requested;
  }

  async load(renderer: THREE.WebGPURenderer, signal: AbortSignal): Promise<boolean> {
    this.requested = true;
    let image: ImageBitmap | undefined;
    let map: THREE.Texture | undefined;
    try {
      const file = await wanted(scanFile(faceHdUrl), signal);
      image = await createImageBitmap(file, {
        colorSpaceConversion: "none",
        premultiplyAlpha: "none",
      });
      signal.throwIfAborted();
      map = new THREE.Texture(image);
      // The baker writes row zero at the bottom of the GNM chart.
      map.flipY = false;
      map.anisotropy = 4;
      map.colorSpace = THREE.NoColorSpace;
      map.needsUpdate = true;
      renderer.initTexture(map);
      this.fine = map;
      return true;
    } catch {
      map?.dispose();
      // The base map remains usable even with a failed optional download.
      if (!signal.aborted) packed.delete(faceHdUrl);
      return false;
    } finally {
      image?.close();
    }
  }

  dispose(): void {
    this.fine?.dispose();
  }
}

/** Waits no longer than somebody wants the answer; what is under way goes on for others. */
export function wanted<T>(answer: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const leave = () => reject(signal.reason);
    if (signal.aborted) leave();
    signal.addEventListener("abort", leave, { once: true });
    answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", leave));
  });
}

interface Wrap {
  s: THREE.Wrapping;
  t?: THREE.Wrapping;
  /** Off where a smaller copy would mix across a seam or the border of two panels. */
  mipmaps?: boolean;
  /** Anisotropy override (defaults to 8 when mipmapped; low-frequency skin maps opt lower). */
  anisotropy?: number;
}
const tiled: Wrap = { s: THREE.RepeatWrapping };
const single: Wrap = { s: THREE.ClampToEdgeWrapping };
const SCANS: Record<keyof Scans, readonly [url: string, wrap: Wrap]> = {
  detail: [detailUrl, { s: THREE.RepeatWrapping, anisotropy: 4 }],
  pores: [poresUrl, { s: THREE.RepeatWrapping, anisotropy: 4 }],
  tint: [tintUrl, { s: THREE.RepeatWrapping, anisotropy: 2 }],
  cloth: [clothUrl, tiled],
  socks: [socksUrl, tiled],
  face: [faceUrl, single],
  faceAge: [faceAgeUrl, single],
  // The back midline, where the angle around the body starts over.
  body: [bodyUrl, { s: THREE.RepeatWrapping, t: THREE.ClampToEdgeWrapping, mipmaps: false }],
  areola: [areolaUrl, { ...single, mipmaps: false }],
  intimate: [intimateUrl, tiled],
  iris: [irisUrl, single],
};

/**
 * Loads and unpacks the scans beside the page's own work; `uploadScans` hands
 * them to the graphics chip. If one fails or nobody waits any more, the
 * unpacked pictures go at once, those still being unpacked included.
 */
export async function loadScans(signal: AbortSignal): Promise<Scans> {
  const given = new AbortController();
  const until = AbortSignal.any([signal, given.signal]);
  const unpack = async (url: string): Promise<ImageBitmap> => {
    const file = await wanted(scanFile(url), until);
    // The numbers in them are no colours, and stay as they are.
    const image = await createImageBitmap(file, {
      colorSpaceConversion: "none",
      premultiplyAlpha: "none",
    }).catch((error: unknown) => {
      // Another try fetches the file anew.
      packed.delete(url);
      throw error;
    });
    if (until.aborted) image.close();
    else until.addEventListener("abort", () => image.close(), { once: true });
    until.throwIfAborted();
    return image;
  };
  try {
    const maps = await Promise.all(
      Object.entries(SCANS).map(async ([name, [url, { s, t = s, mipmaps = true, anisotropy }]]) => {
        const map = new THREE.Texture(await unpack(url));
        map.wrapS = s;
        map.wrapT = t;
        map.anisotropy = mipmaps ? (anisotropy ?? 8) : 1;
        if (!mipmaps) {
          map.generateMipmaps = false;
          map.minFilter = THREE.LinearFilter;
        }
        map.colorSpace = THREE.NoColorSpace;
        map.needsUpdate = true;
        return [name, map] as const;
      }),
    );
    return Object.fromEntries(maps) as unknown as Scans;
  } catch (error) {
    given.abort(error);
    throw error;
  }
}

/** Copies the scans to the graphics chip and drops the unpacked pictures, fifty megabytes, at once. */
export function uploadScans(renderer: THREE.WebGPURenderer, scans: Scans): void {
  for (const map of Object.values(scans) as THREE.Texture<ImageBitmap>[]) {
    renderer.initTexture(map);
    map.image.close();
  }
}

/** WGSL-safe square (avoids pow on negative bases per WGSL §17.5.46). */
const sq = (v: N): N => v.mul(v);

/** Fast deterministic 3D lattice hash in `[0, 1)^3` (6 FMAs + 2 fract, zero trig). */
const hash33 = (cell: N): N => {
  const p = fract(cell.mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  p.addAssign(dot(p, vec3(p.y, p.x, p.z).add(33.33)));
  return fract(
    vec3(p.x, p.x, p.y)
      .add(vec3(p.y, p.x, p.x))
      .mul(vec3(p.z, p.y, p.x)),
  );
};

/** Seeded pigment ellipsoids in rest space. The widest semi-axis fits
 * inside one lattice cell, including the smooth falloff. */
const cellSpot = (p: N, radius: number, pixel: N): N => {
  const cell = floor(p).toVar();
  const seed = hash33(cell).toVar();
  const center = seed.mul(1 - 2 * radius).add(radius);
  const d = p.sub(cell).sub(center).toVar();
  const axis = fract(seed.mul(vec3(13.71, 17.13, 23.41))).sub(0.5);
  const size = fract(dot(seed, vec3(7, 11, 19)))
    .mul(0.32)
    .add(0.68)
    .mul(radius);
  const strength = fract(dot(seed, vec3(17, 5, 13)))
    .mul(0.36)
    .add(0.76);
  const d2 = dot(d, d).add(sq(dot(d, axis)).mul(1.35));
  const mark = smoothstep(0.28, 1, d2.div(sq(size)))
    .oneMinus()
    .mul(strength);
  // Fade subpixel contrast to the mean pigment coverage. Integrated
  // falloff × mean cubed size × ellipsoid volume ratio × mean strength.
  const mean = 2.196 * 0.614 * 0.87 * 0.94 * radius ** 3;
  return mix(mark, mean, smoothstep(0.42 * radius, 2.2 * radius, pixel));
};

/**
 * Exact 2x2x2 nearest-corner Worley squared distance (`jitter = 0.95`).
 * With `origin = floor(p - 0.5)`, `p - origin` lies in `[0.5, 1.5)^3` and any cell outside
 * `{0, 1}^3` is at squared distance `>= 0.525^2 = 0.275625 > 0.26`, so it is C1-exact for
 * all radii `outerSq <= 0.26` while visiting 8 cells instead of 27.
 */
const worley2x2x2 = (p: N): N =>
  Fn(() => {
    const origin = floor(p.sub(0.5)).toVar();
    const f = p.sub(origin).toVar();
    const best = float(1).toVar();
    for (let dx = 0; dx <= 1; dx++) {
      for (let dy = 0; dy <= 1; dy++) {
        for (let dz = 0; dz <= 1; dz++) {
          const off = vec3(dx, dy, dz);
          const center = off.add(0.025).add(hash33(origin.add(off)).mul(0.95));
          const d = center.sub(f);
          best.assign(min(best, dot(d, d)));
        }
      }
    }
    return best;
  })();

/** A costly value worked out only where `mask` lets any of it show, and 0 elsewhere. */
const where = (mask: N, value: () => N, zero: N = float(0)): N =>
  Fn(() => {
    const out = zero.toVar();
    If(mask.greaterThan(0), () => {
      out.assign(value());
    });
    return out;
  })().toVar();
const where3 = (mask: N, value: () => N): N => where(mask, value, vec3(0));

export const kitBase = vec3(0.04, 0.044, 0.052);
export const baseMelanin = (tone: N): N => tone.pow(1.35).mul(2.75).add(0.11);

/** Skin colour from melanin, blood, and undertone (carotenoid warmth vs vascular rose). */
export const skinColour = (melanin: N, blood: N, undertone: N): N => {
  const warm = undertone.max(0).mul(0.28);
  const cool = undertone.negate().max(0).mul(0.22);
  return exp(
    vec3(0.6, 0.84, 1.07)
      .mul(melanin)
      .add(vec3(0.06, 0.62, 0.5).mul(blood))
      .add(vec3(0.02, 0.14, 0.42).mul(warm))
      .add(vec3(0.01, 0.28, 0.14).mul(cool))
      .add(vec3(0.1, 0.24, 0.36))
      .negate(),
  );
};

/** A scan laid on from three sides: its mean colour, and the slope its normals give the skin. */
interface Laid {
  tone: N;
  slope: N;
}

/** Below this share a projection contributes negligibly (garments/pores keep original 0.004; bare skin uses 0.03). */
const FAINT = 0.004;
const SKIN_FAINT = 0.03;

const triplanarWeights = (facing: N, power: number, cutoff: number): N =>
  Fn(() => {
    const w = abs(normalize(facing)).pow(vec3(power)).toVar();
    w.divAssign(w.x.add(w.y).add(w.z));
    w.assign(vec3(...[w.x, w.y, w.z].map((v) => v.lessThan(cutoff).select(0, v))));
    return w.div(w.x.add(w.y).add(w.z));
  })().toVar();

/**
 * Lays scans on the template from its three sides. Each is read with the
 * distance to the next pixel spelled out, so that the reading may be skipped
 * where a side, or the whole scan, does not show.
 */
function laying(
  facing: N,
  { rest, across, down }: Pick<Site, "rest" | "across" | "down">,
  withLay = true,
) {
  const weight = withLay ? triplanarWeights(facing, 5, FAINT) : null;
  const sides = [(p: N) => p.zy, (p: N) => p.xz, (p: N) => p.xy] as const;
  /** The slope a scan's leaning gives, back on the axes of its side. */
  const axes = [
    (q: N) => vec3(0, q.y, q.x),
    (q: N) => vec3(q.x, 0, q.y),
    (q: N) => vec3(q.x, q.y, 0),
  ] as const;
  const lay = (
    map: THREE.Texture | N,
    scale: number,
    turn = 0,
    at: N = rest.xyz,
    ac: N = across,
    dn: N = down,
  ): Laid => {
    const w = weight!;
    const c = Math.cos(turn);
    const k = Math.sin(turn);
    const spread = (p: N) =>
      vec2(p.x.mul(c).sub(p.y.mul(k)), p.x.mul(k).add(p.y.mul(c))).mul(scale);
    const tone = vec3(0).toVar();
    const slope = vec3(0).toVar();
    sides.forEach((side, i) => {
      const share = [w.x, w.y, w.z][i]!;
      If(share.greaterThan(0), () => {
        const v = texture(map, spread(side(at)))
          .grad(spread(side(ac)), spread(side(dn)))
          .toVar();
        tone.addAssign(v.xyz.mul(share));
        // TextureLoader uploads with flipY=true (increasing V goes up the source image),
        // while the skin/pore/cloth/socks maps encode downward dH/dy in green; negate G to match +V.
        const q = vec2(v.x.sub(0.5).mul(2), float(0.5).sub(v.y).mul(2));
        const lean = vec2(q.x.mul(c).add(q.y.mul(k)), q.y.mul(c).sub(q.x.mul(k)));
        slope.addAssign(axes[i]!(lean).mul(share));
      });
    });
    return { tone, slope };
  };

  /**
   * Fused triplanar fetch of the four core bare-skin maps (`detail@23`, `detail@12.5`, `tint@9.5`,
   * `tint@3.6`) inside a single 3-axis branch loop (3 branches instead of 12, skipping slope math on tint).
   * Accepts optional tension-warped detail coords & analytic gradients for directional pore elongation.
   */
  const skinBase = (
    scans: Scans,
    rs: N,
    detailPos: N = rest.xyz,
    detailAc: N = across,
    detailDn: N = down,
  ) => {
    const skinWeight = triplanarWeights(facing, 8, SKIN_FAINT);
    const cB = Math.cos(0.85);
    const kB = Math.sin(0.85);
    const cW = Math.cos(1.9);
    const kW = Math.sin(1.9);
    const rot = (p: N, c: number, k: number, scale: number) =>
      vec2(p.x.mul(c).sub(p.y.mul(k)), p.x.mul(k).add(p.y.mul(c))).mul(scale);
    const micro = vec3(0).toVar();
    const bodyCav = float(0).toVar();
    const macroTone = vec3(0).toVar();
    const wideTone = vec3(0).toVar();
    const shares = [skinWeight.x, skinWeight.y, skinWeight.z] as const;
    sides.forEach((side, i) => {
      const share = shares[i]!;
      If(share.greaterThan(0), () => {
        const pDet = side(detailPos);
        const pDetAc = side(detailAc);
        const pDetDn = side(detailDn);
        const pRs = side(rs);
        const pAc = side(across);
        const pDn = side(down);
        const f = texture(scans.detail, pDet.mul(23)).grad(pDetAc.mul(23), pDetDn.mul(23)).toVar();
        const b = texture(scans.detail, rot(pDet, cB, kB, 12.5))
          .grad(rot(pDetAc, cB, kB, 12.5), rot(pDetDn, cB, kB, 12.5))
          .toVar();
        const m = texture(scans.tint, pRs.mul(9.5)).grad(pAc.mul(9.5), pDn.mul(9.5)).xyz;
        const w = texture(scans.tint, rot(pRs, cW, kW, 3.6)).grad(
          rot(pAc, cW, kW, 3.6),
          rot(pDn, cW, kW, 3.6),
        ).xyz;

        const qf = vec2(f.x.sub(0.5).mul(2), float(0.5).sub(f.y).mul(2));
        const qb = vec2(b.x.sub(0.5).mul(2), float(0.5).sub(b.y).mul(2));
        const lb = vec2(qb.x.mul(cB).add(qb.y.mul(kB)), qb.y.mul(cB).sub(qb.x.mul(kB)));
        micro.addAssign(axes[i]!(qf.mul(0.62).add(lb.mul(0.38))).mul(share));
        bodyCav.addAssign(f.z.mul(0.6).add(b.z.mul(0.4)).mul(share));
        macroTone.addAssign(m.mul(share));
        wideTone.addAssign(w.mul(share));
      });
    });
    return { bodyMicro: micro, bodyCavity: bodyCav, macroTone, wideTone };
  };

  return { lay, skinBase };
}

/** The hairline the roots are planted by, as a shader reads it. */
function insideHair(r: N): N {
  const angle = atan(abs(r.x), r.z.sub(0.03)).mul(180 / Math.PI);
  let line = float(HAIRLINE[0]![1]);
  for (const [i, [from, low]] of HAIRLINE.slice(0, -1).entries()) {
    const [to, high] = HAIRLINE[i + 1]!;
    line = mix(
      line,
      mix(
        low,
        high,
        angle
          .sub(from)
          .div(to - from)
          .clamp(),
      ),
      smoothstep(from - 0.01, from, angle),
    );
  }
  return r.y.sub(line);
}

/** What the skin's colour pass settles on its way for the rest of the material. */
const settled = {
  normal: property("vec3", "skinNormal"),
  roughness: property("float", "skinRoughness"),
  specular: property("float", "skinSpecular"),
  coat: property("float", "skinCoat"),
  coatRoughness: property("float", "skinCoatRoughness"),
  sheen: property("vec3", "skinSheen"),
  sheenRoughness: property("float", "skinSheenRoughness"),
  spread: property("float", "skinSpread"),
  root: property("vec3", "skinRoot"),
  cavity: property("float", "skinCavity"),
};

/** Has a material take its colour from `paint` and all else from what that settles on the way. */
function settle(material: THREE.MeshPhysicalNodeMaterial, motion: N, paint: () => N): void {
  material.mrtNode = motionOutput(motion, "skin");
  const set = material as unknown as Record<string, N>;
  set.colorNode = Fn(() => {
    const colour = paint().toVar();
    settled.root.assign(sqrt(colour.max(0.0004)));
    return vec4(colour, 1);
  })();
  set.normalNode = settled.normal;
  set.roughnessNode = settled.roughness;
  set.specularIntensityNode = settled.specular;
  set.metalnessNode = float(0);
  set.clearcoatNode = settled.coat;
  set.clearcoatRoughnessNode = settled.coatRoughness;
  set.clearcoatNormalNode = settled.normal;
  set.sheenNode = settled.sheen;
  set.sheenRoughnessNode = settled.sheenRoughness;
  material.setupLightingModel = () =>
    new StudioLighting(settled.root, true, settled.spread, settled.cavity, true) as never;
}

/** One person's skin and training clothes, wherever `site` says a pixel lies on them. */
export function skinMaterial(look: Look, scans: Scans, site: Site): THREE.MeshPhysicalNodeMaterial {
  const material = new THREE.MeshPhysicalNodeMaterial();
  // Scans are read and noises worked out only where they show, so all of it is one run of code.
  settle(material, site.motion, () => {
    const {
      rest,
      paint,
      finger: readFinger,
      flat,
      traits,
      strain,
      normal: n0,
      mottle,
      across,
      down,
    } = site;
    const r = rest.xyz;
    const skinStretch = strain.x.mul(look.clothed.oneMinus()).toVar();
    const skinCompress = strain.y.mul(look.clothed.oneMinus()).toVar();
    const stretchAngle = strain.z;

    // Per-person spatial offset for organic non-anatomical variation (moles, freckles, mottling, veins).
    const rs = personal(r, look).toVar();
    const { lay, skinBase } = laying(flat, { rest, across, down });
    /** Reads a scan by a chart of the template that bends, as no scale and turn could tell. */
    const charted = (chart: (r: N) => N) => {
      const uv = chart(r).toVar();
      const right = chart(r.add(across)).sub(uv).toVar();
      const below = chart(r.add(down)).sub(uv).toVar();
      return (map: THREE.Texture, panel?: number) =>
        panel === undefined
          ? texture(map, uv).grad(right, below)
          : // The left or right half of a 2-panel atlas.
            texture(map, vec2(uv.x.mul(0.496).add(panel), uv.y)).grad(
              right.mul(vec2(0.496, 1)),
              below.mul(vec2(0.496, 1)),
            );
    };
    const bareMask = look.clothed.oneMinus().toVar();

    // Garment SDF is evaluated only in Clothed mode (100% uniform-coherent skip when Bare).
    const cover = float(0).toVar();
    const clothShadow = float(0).toVar();
    const wornSocks = float(0).toVar();
    const wornRibbed = float(0).toVar();
    const wornEdge = float(0).toVar();
    const wornSeam = float(0).toVar();
    If(look.clothed.greaterThan(0), () => {
      const worn = garment(rest, look.topped);
      cover.assign(worn.cover.mul(look.clothed));
      clothShadow.assign(worn.shadow.mul(look.clothed));
      wornSocks.assign(worn.socks);
      wornRibbed.assign(worn.ribbed);
      wornEdge.assign(worn.edge);
      wornSeam.assign(worn.seam);
    });
    const lips = smoothstep(0.28, 0.72, paint.x).toVar();

    // What cloth and skin leave behind, each worked out only where it shows.
    const colour = vec3(0).toVar();
    const skinBump = vec3(0).toVar();
    const skinRough = float(0).toVar();
    const skinCoat = float(0).toVar();
    const nail = float(0).toVar();
    const rooted = float(0).toVar();
    const openness = float(1).toVar();

    // Canonical cylindrical head projection matching 2-panel face.avif + face-age.avif (head band only).
    const headTheta = float(0).toVar();
    const faceMask = float(0).toVar();
    const vellus = float(0).toVar();
    If(r.y.greaterThan(1.375).and(rest.w.lessThan(0.5)), () => {
      headTheta.assign(atan(r.x, r.z.sub(0.03)));
      faceMask.assign(
        smoothstep(1.375, 1.41, r.y)
          .mul(smoothstep(1.98, 1.72, abs(headTheta)))
          .mul(smoothstep(0.5, 0.2, rest.w)),
      );
    });

    // Bare anatomical occlusion deepening in intergluteal fold, infragluteal crease, perianal cleft,
    // sternal breast cleavage, inframammary crease, and labiocrural/pudendal folds.
    const trunk = smoothstep(0.55, 0.45, rest.w).toVar();
    const cleftOcc = float(0).toVar();
    const infraglutealOcc = float(0).toVar();
    const paZone = float(0).toVar();
    const paCore = float(0).toVar();
    const paDx = r.x;
    const paDy = r.y.sub(0.782);
    If(
      bareMask
        .greaterThan(0)
        .and(trunk.greaterThan(0))
        .and(r.z.lessThan(-0.01))
        .and(r.y.greaterThan(0.68))
        .and(r.y.lessThan(0.945)),
      () => {
        const backOcc = smoothstep(-0.01, -0.052, r.z).mul(trunk).mul(bareMask);
        const cleftScale = look.buttA.w.clamp(0.6, 1.5);
        cleftOcc.assign(
          exp(sq(r.x.div(0.0075)).negate())
            .mul(0.42)
            .add(exp(sq(r.x.div(0.0038)).negate()).mul(0.72))
            .clamp(0, 1)
            .mul(smoothstep(0.692, 0.728, r.y))
            .mul(smoothstep(0.935, 0.884, r.y))
            .mul(cleftScale.mul(0.55).add(0.45))
            .mul(cleftSupport(r, look.female))
            .mul(backOcc),
        );
        const foldCurve = sq(abs(r.x).sub(0.052).div(0.072)).mul(0.012);
        const foldY = look.buttB.z.add(foldCurve);
        infraglutealOcc.assign(
          exp(sq(r.y.sub(foldY).div(0.0095)).negate())
            .mul(smoothstep(0.014, 0.038, abs(r.x)))
            .mul(smoothstep(0.136, 0.092, abs(r.x)))
            .mul(look.buttA.y.mul(0.65).add(look.buttA.z.mul(0.35)).clamp(0.4, 1.4))
            .mul(backOcc),
        );
        const paDz = r.z.add(0.026);
        const paRad = sqrt(
          sq(paDx)
            .add(sq(paDy))
            .add(sq(paDz.mul(0.8))),
        );
        paZone.assign(
          smoothstep(0.0115, 0.003, paRad)
            .mul(smoothstep(-0.041, -0.031, r.z))
            .mul(smoothstep(-0.012, -0.02, r.z))
            .mul(trunk)
            .mul(bareMask),
        );
        paCore.assign(exp(sq(paRad.div(0.0046)).negate()).mul(paZone));
      },
    );

    const spread01 = look.vulvaOuter.y.sub(0.55).div(0.9).clamp(0, 1);
    const vulvaMask = float(0).toVar();
    const pudendalCleft = float(0).toVar();
    const labioSulcusOcc = float(0).toVar();
    If(
      bareMask
        .greaterThan(0)
        .and(look.femalePelvis.greaterThan(0))
        .and(trunk.greaterThan(0))
        .and(r.y.lessThan(0.816))
        .and(r.z.greaterThan(0.001)),
      () => {
        const majFull = look.vulvaOuter.x;
        const cleftLen = look.vulvaOuter.w;
        const vZLo = float(0.01).sub(cleftLen.sub(1).mul(0.008));
        const vZHi = float(0.118).add(cleftLen.sub(1).mul(0.012));
        const upperPart = smoothstep(0.062, 0.108, r.z).mul(
          max(float(0), look.vulvaOuter.y.sub(0.98)),
        );
        vulvaMask.assign(
          smoothstep(vZLo, vZLo.add(0.017), r.z)
            .mul(smoothstep(vZHi, vZHi.sub(0.018), r.z))
            .mul(smoothstep(0.816, 0.788, r.y))
            .mul(trunk)
            .mul(look.femalePelvis)
            .mul(bareMask),
        );
        const cleftShadeW = float(0.0048).add(spread01.mul(0.0062)).add(upperPart.mul(0.0028));
        pudendalCleft.assign(exp(sq(r.x.div(cleftShadeW)).negate()).mul(vulvaMask));
        const majCenterX = float(0.0114).add(spread01.mul(0.0086)).add(upperPart.mul(0.0044));
        const majWidth = float(0.0106).add(majFull.sub(0.75).clamp(0, 0.8).mul(0.0038));
        const sulcusX = majCenterX.add(majWidth.mul(1.48));
        labioSulcusOcc.assign(exp(sq(abs(r.x).sub(sulcusX).div(0.0072)).negate()).mul(vulvaMask));
      },
    );

    const isLeftBreast = r.x.greaterThanEqual(0);
    const nipX = isLeftBreast.select(look.nipples.x, look.nipples.z).toVar();
    const nipY = isLeftBreast.select(look.nipples.y, look.nipples.w).toVar();
    const inframammary = float(0).toVar();
    const cleavageOcc = float(0).toVar();
    If(
      bareMask
        .greaterThan(0)
        .and(look.bust.greaterThan(0))
        .and(trunk.greaterThan(0))
        .and(r.z.greaterThan(0.045))
        .and(r.y.greaterThan(1.06))
        .and(r.y.lessThan(1.36)),
      () => {
        const chestFront = smoothstep(0.045, 0.1, r.z).mul(trunk).mul(look.bust).mul(bareMask);
        const cleavW = float(0.013).add(look.breastSculpt.x.add(0.45).clamp(0, 1.2).mul(0.005));
        const closeGain = look.breastSculpt.x
          .negate()
          .max(0)
          .mul(0.16)
          .add(look.breastSculpt.z.mul(0.09));
        cleavageOcc.assign(
          exp(sq(r.x.div(cleavW)).negate())
            .mul(smoothstep(1.12, 1.175, r.y))
            .mul(smoothstep(1.335, 1.275, r.y))
            .mul(float(0.16).add(closeGain))
            .mul(chestFront),
        );
        If(traits.z.greaterThan(0.0025), () => {
          inframammary.assign(lowerBreastFold(look, r, nipY, traits.z).mul(chestFront));
        });
      },
    );
    openness.assign(
      traits.w
        .mul(cleftOcc.mul(0.64).clamp(0, 0.8).oneMinus())
        .mul(infraglutealOcc.mul(0.28).clamp(0, 0.36).oneMinus())
        .mul(paCore.mul(0.66).oneMinus())
        .mul(pudendalCleft.mul(0.66).oneMinus())
        .mul(labioSulcusOcc.mul(0.24).oneMinus())
        .mul(cleavageOcc.clamp(0, 0.32).oneMinus())
        .mul(inframammary.mul(look.breastFold.mul(0.2).clamp(0.12, 0.28)).oneMinus())
        .clamp(0.02, 1),
    );
    If(look.scalp.greaterThan(0).and(r.y.greaterThan(1.5)), () => {
      const { x: part, y: recession, z: thinning } = look.hairline;
      const temples = smoothstep(0, 0.048, abs(r.x)).mul(smoothstep(0.087, 0.055, abs(r.x)));
      const peak = smoothstep(0.023, 0, abs(r.x)).mul(0.0025);
      const boundary = insideHair(r)
        .add(sin(r.x.mul(243).add(r.z.mul(155))).mul(0.0014))
        .add(peak.sub(recession.mul(temples.add(0.38))).mul(smoothstep(0.05, 0.11, r.z)));
      const divide = part.add(sin(r.z.mul(52)).mul(0.0026)).add(sin(r.z.mul(198)).mul(0.0007));
      const gap = smoothstep(sin(r.z.mul(537)).mul(0.00045).add(0.0019), 0, abs(r.x.sub(divide)))
        .mul(smoothstep(-0.025, 0.025, r.z))
        .mul(smoothstep(1.63, 1.67, r.y))
        .mul(0.78);
      rooted.assign(
        smoothstep(-0.0025, 0.012, boundary)
          .mul(gap.oneMinus())
          .mul(thinning.mul(smoothstep(1.65, 1.7, r.y)).oneMinus())
          .mul(mix(look.scalp, 1, smoothstep(1.608, 1.675, r.y)))
          .mul(smoothstep(1.5, 1.52, r.y)),
      );
    });

    If(cover.lessThan(1), () => {
      const faceMel = float(0).toVar();
      const faceBlood = float(0).toVar();
      const faceSebum = float(0).toVar();
      const frontFace = float(0).toVar();
      const poreZone = float(0).toVar();
      const poreSlope = vec3(0).toVar();
      const poreCavity = float(0).toVar();
      const faceAnatSlope = vec3(0).toVar();
      const faceWrinkleSlope = vec3(0).toVar();
      const featCavity = float(0).toVar();
      const ageCavity = float(0).toVar();
      const lining = float(0).toVar();
      const fineTone = float(0).toVar();

      If(faceMask.greaterThan(0), () => {
        const chart = (at: N, y: N) =>
          vec2(atan(at.x, at.z.sub(0.03)).div(4.0).add(0.5), y.sub(1.37).div(0.34)).clamp(0, 1);
        const face = charted((at) => chart(at, at.y));
        const facePhys = face(scans.face, 0.002).xyz.sub(0.5).mul(faceMask).toVar();
        faceMel.assign(facePhys.x);
        faceBlood.assign(facePhys.y);
        faceSebum.assign(facePhys.z);
        const faceFeat = face(scans.face, 0.502).xyz.toVar();

        const headTanU = normalize(
          vec3(r.z.sub(0.03), float(0), r.x.negate()).add(vec3(1e-6, 0, 0)),
        );
        const headTanV = vec3(0, -1, 0);
        const faceSlope = (sample: N) =>
          headTanU.mul(sample.x.sub(0.5).mul(2)).add(headTanV.mul(sample.y.sub(0.5).mul(2)));

        frontFace.assign(
          faceMask.mul(smoothstep(1.05, 0.45, abs(headTheta))).mul(smoothstep(1.48, 1.53, r.y)),
        );
        // The aligned atlas supplies its own pores. Share the base pore
        // binding to stay within the same sampler budget on mobile GPUs.
        poreZone.assign(
          frontFace
            .mul(faceSebum.mul(1.9).add(0.6).clamp(0.2, 1))
            .mul(lips.oneMinus())
            .mul(look.atlas.active.oneMinus()),
        );
        If(poreZone.greaterThan(0), () => {
          const pores = lay(look.atlas.map, 20);
          poreSlope.assign(pores.slope);
          poreCavity.assign(pores.tone.z);
        });
        const ageWeight = smoothstep(0.06, 1.0, look.age)
          .pow(1.12)
          .mul(mottle.patch.mul(0.46).add(0.79).clamp(0.36, 1.12))
          .toVar();
        const faceAge = where3(ageWeight, () => {
          const aged = charted((at) => chart(at, foreheadY(at, look.seed)));
          return aged(scans.faceAge).xyz;
        });
        faceAnatSlope.assign(faceSlope(faceFeat).mul(faceMask).mul(0.76));
        faceWrinkleSlope.assign(faceSlope(faceAge).mul(faceMask).mul(ageWeight).mul(0.95));
        featCavity.assign(faceFeat.z.sub(0.5).mul(faceMask).mul(0.82));
        ageCavity.assign(faceAge.z.sub(0.5).mul(faceMask).mul(ageWeight).mul(0.76));

        const { at, right, below } = site.headChart();
        lining.assign(at.w);
        If(look.atlas.active.greaterThan(0), () => {
          // Use the rest-space Jacobian, including at the sides of the nose.
          // The atlas encodes slopes along increasing U and decreasing V.
          const shift = sin(look.seed.xy.mul(43)).mul(0.003);
          const signed = look.atlas.map
            .sample(at.xy.add(shift))
            .grad(right, below)
            .xyz.sub(0.5)
            .toVar();
          const orientation = right.x.mul(below.y).sub(right.y.mul(below.x)).sign();
          const axis = (dx: N, dy: N, fallback: N) =>
            normalize(across.mul(dy).sub(down.mul(dx)).mul(orientation).add(fallback.mul(1e-14)));
          const du = axis(right.y, below.y, headTanU);
          const dv = axis(right.x, below.x, headTanV);
          const brow = smoothstep(1.619, 1.64, r.y);
          const canthus = smoothstep(0.035, 0.048, abs(r.x)).mul(
            smoothstep(0.021, 0.005, abs(r.y.sub(1.603))),
          );
          const crease = brow.mul(look.expression.y).add(canthus.mul(look.expression.x));
          const weight = at.z
            .mul(faceMask)
            .mul(
              mix(1, ageWeight.mul(0.94).add(0.19), max(brow, canthus))
                .add(lips.mul(0.65))
                .add(crease.mul(0.58)),
            )
            .toVar();
          faceAnatSlope.addAssign(du.mul(signed.x).add(dv.mul(signed.y)).mul(weight).mul(5.1));
          fineTone.assign(signed.z.mul(weight).clamp(-0.25, 0.2));
          featCavity.addAssign(fineTone.mul(1.6));
          vellus.assign(
            at.z
              .mul(frontFace)
              .mul(smoothstep(0.026, 0.053, abs(r.x)))
              .mul(smoothstep(1.61, 1.58, r.y))
              .mul(smoothstep(1.49, 1.51, r.y)),
          );
        });
      });

      // Canonical cylindrical torso & pelvis physiology map (body.avif, seamless wrap across back midline).
      const bodyMask = smoothstep(0.64, 0.7, r.y)
        .mul(smoothstep(1.44, 1.38, r.y))
        .mul(trunk)
        .toVar();
      const bodyPhys = where3(bodyMask, () => {
        const theta = atan(r.x, r.z.sub(0.01));
        const uv = vec2(theta.div(Math.PI * 2).add(0.5), r.y.sub(0.64).div(0.8).clamp(0, 1));
        return texture(scans.body, uv).level(0).xyz.sub(0.5).mul(bodyMask);
      });
      const bodyMel = bodyPhys.x;
      const bodyBlood = bodyPhys.y;
      const bodySebum = bodyPhys.z;

      // Multi-scale real photographic skin micro-detail in a single 3-axis triplanar pass.
      const { bodyMicro, bodyCavity, macroTone, wideTone } = skinBase(scans, rs);
      const micro = mix(bodyMicro, poreSlope.mul(0.82).add(bodyMicro.mul(0.22)), poreZone)
        .add(faceAnatSlope)
        .add(faceWrinkleSlope)
        .toVar();

      const cavity = mix(bodyCavity, poreCavity, poreZone.mul(0.85))
        .add(featCavity)
        .add(ageCavity)
        .clamp(0.08, 0.94)
        .toVar();

      // Local, origin-independent, frame-transported anisotropic pore elongation along the 3D tension axis.
      const stretchDir = vec3(0, 1, 0).toVar();
      If(skinStretch.greaterThan(0.0005), () => {
        const { tU, tV } = tangentBasis(normalize(flat).toVar());
        stretchDir.assign(tU.mul(cos(stretchAngle)).add(tV.mul(sin(stretchAngle))));
        const wElong = smoothstep(0, 0.06, skinStretch).mul(0.55).toVar();
        const dTap = stretchDir.mul(skinStretch.mul(0.0014)).toVar();
        const tapP = lay(scans.detail, 23, 0, r.add(dTap), across, down);
        const tapM = lay(scans.detail, 23, 0, r.sub(dTap), across, down);
        const elongSlope = tapP.slope.add(tapM.slope).mul(0.5);
        const elongCav = tapP.tone.z.add(tapM.tone.z).mul(0.5);
        micro.assign(mix(micro, elongSlope, wElong));
        cavity.assign(mix(cavity, elongCav, wElong));
      });

      const paTex = vec3(0.5).toVar();
      const paBump = vec3(0).toVar();
      If(paZone.greaterThan(0), () => {
        const uv = vec2(paDx.div(0.028).add(0.5), paDy.div(0.028).add(0.5)).clamp(0.01, 0.99);
        paTex.assign(texture(scans.areola, vec2(uv.x.mul(0.492).add(0.004), uv.y)).level(0).xyz);
        const paTanX = normalize(
          vec3(1, 0, 0)
            .sub(n0.mul(n0.x))
            .add(vec3(1e-6, 0, 0)),
        );
        const paTanY = normalize(
          vec3(0, 1, 0)
            .sub(n0.mul(n0.y))
            .add(vec3(0, 1e-6, 0)),
        );
        paBump.assign(
          paTanX
            .mul(paTex.x.sub(0.5).mul(2))
            .add(paTanY.mul(float(0.5).sub(paTex.y).mul(2)))
            .mul(paZone)
            .mul(0.78),
        );
      });
      const cleftMucosa = pudendalCleft.mul(float(0.35).add(spread01.mul(0.65))).toVar();
      const labiaShade = where(vulvaMask, () =>
        exp(sq(r.x.div(float(0.021).add(spread01.mul(0.006)))).negate()).mul(vulvaMask),
      );

      // Per-vertex biological variation: capillary pooling, dermal mottling, subtle veins, freckles, moles.
      const { slow, patch, flake } = mottle;
      // The same analytic footprint is available in both raster paths.
      const pixel = sqrt(max(dot(across, across), dot(down, down))).toVar();
      const spots = (scale: number, radius: number, offset: number) =>
        cellSpot(rs.mul(scale).add(offset), radius, pixel.mul(scale));
      const exposed = lips
        .oneMinus()
        .mul(lining.oneMinus())
        .mul(paint.z.oneMinus())
        .mul(rooted.oneMinus())
        .toVar();
      const sunny = smoothstep(0.1, 0.5, slow.add(paint.w.mul(0.4)));
      const fewZone = sunny.mul(look.tone.mul(1.6).oneMinus().max(0)).mul(exposed).toVar();
      const few = where(fewZone, () => spots(140, 0.21, 0).mul(fewZone));
      // Named freckles gather organically over the nose bridge, upper cheeks and shoulders.
      const freckled = float(0).toVar();
      If(look.freckles.greaterThan(0), () => {
        const freckleCluster = smoothstep(-0.18, 0.35, patch.add(slow.mul(0.45)));
        const freckleZone = max(
          paint.w.mul(smoothstep(1.52, 1.57, r.y).mul(0.7).add(0.3)),
          smoothstep(1.32, 1.41, r.y)
            .mul(smoothstep(1.5, 1.42, r.y))
            .mul(0.65),
        );
        freckled.assign(freckleZone.mul(freckleCluster).mul(look.freckles).mul(exposed));
      });
      const freckly = where(freckled, () =>
        max(spots(220, 0.29, 5), spots(350, 0.265, 9).mul(0.68)).mul(freckled),
      );
      const moles = smoothstep(0.28, 0.33, mottle.mole).mul(exposed).toVar();
      const mole = where(moles, () => spots(27, 0.054, 0).mul(moles));
      // Subtle sun-aged lentigines on sun-exposed shoulders, forearms and hands for older people.
      const aged = smoothstep(0.35, 0.8, slow.add(paint.w.mul(0.45)))
        .mul(smoothstep(0.4, 1.0, look.age))
        .mul(paint.w)
        .mul(exposed)
        .mul(0.16)
        .toVar();
      const sunSpots = where(aged, () => spots(105, 0.245, 19).mul(aged));
      // Fine vascular colour and drier patches share the character's
      // mottle field, without darkening every visible pore or wrinkle.
      const dry = patch
        .mul(0.42)
        .add(flake.mul(0.18))
        .add(0.36)
        .clamp(0, 1)
        .mul(paint.w)
        .mul(exposed)
        .mul(mix(0.36, 1, look.age))
        .toVar();

      // Photorealistic macro areola & peri-areolar maps sampled in a single tightly bounded chest box.
      const bareChest = look.clothed.mul(look.topped).oneMinus();
      const insideArBox = float(0).toVar();
      const areola = float(0).toVar();
      const areolaVasc = float(0).toVar();
      const montMask = float(0).toVar();
      const arCav = float(0).toVar();
      const areolaBump = vec3(0).toVar();
      const nipDx = abs(r.x).sub(nipX).toVar();
      const nipDy = r.y.sub(nipY).toVar();
      If(
        bareChest
          .greaterThan(0)
          .and(trunk.greaterThan(0))
          .and(r.z.greaterThan(0.075))
          .and(abs(nipDx).lessThan(0.14))
          .and(abs(nipDy).lessThan(0.14)),
        () => {
          const arRx = look.areolaRadius.mul(look.areolaContract).max(0.008);
          const arRy = arRx.mul(mix(0.94, 1, look.female));
          const plane = areolaPlane(look, isLeftBreast, nipDx, nipDy);
          const nxNorm = plane.x.div(arRx.mul(3.1));
          const nyNorm = plane.y.div(arRy.mul(3.1));
          const arCos = cos(look.nippleAngle).toVar();
          const arSin = sin(look.nippleAngle).toVar();
          const rotU = nxNorm.mul(arCos).sub(nyNorm.mul(arSin)).toVar();
          const rotV = nxNorm.mul(arSin).add(nyNorm.mul(arCos)).toVar();
          const nipFront = smoothstep(0.075, 0.12, r.z).mul(trunk);
          insideArBox.assign(
            smoothstep(0.49, 0.44, max(abs(rotU), abs(rotV)))
              .mul(nipFront)
              .mul(bareChest),
          );
          If(insideArBox.greaterThan(0), () => {
            const areolaUv = vec2(rotU.add(0.5), rotV.add(0.5)).clamp(0.01, 0.99);
            const arNormTex = texture(
              scans.areola,
              vec2(areolaUv.x.mul(0.492).add(0.004), areolaUv.y),
            )
              .level(0)
              .xyz.toVar();
            const arTintTex = texture(
              scans.areola,
              vec2(areolaUv.x.mul(0.492).add(0.504), areolaUv.y),
            )
              .level(0)
              .xyz.toVar();
            areola.assign(arTintTex.x.mul(insideArBox));
            areolaVasc.assign(arTintTex.y.mul(insideArBox));
            montMask.assign(arTintTex.z.mul(insideArBox).mul(look.montgomery));
            arCav.assign(arNormTex.z.sub(0.5).mul(insideArBox));

            // Exact tangent-space reconstruction for areola.avif (R=+dH/du, G=-dH/dv after flipY=true upload).
            const sideSign = r.x.greaterThanEqual(0).select(float(1), float(-1));
            const rawTanU = vec3(sideSign, float(0), float(0));
            const arTanU = normalize(rawTanU.sub(n0.mul(dot(rawTanU, n0))).add(vec3(1e-6, 0, 0)));
            const rawTanV = vec3(0, 1, 0);
            const arTanV = normalize(rawTanV.sub(n0.mul(dot(rawTanV, n0))).add(vec3(0, 1e-6, 0)));
            const arGu = arNormTex.x.sub(0.5).mul(2);
            const arGv = float(0.5).sub(arNormTex.y).mul(2);
            const arDx = arGu.mul(arCos).add(arGv.mul(arSin));
            const arDy = arGv.mul(arCos).sub(arGu.mul(arSin));
            const areolaIntensity = insideArBox.mul(
              float(0.62)
                .add(look.montgomery.mul(0.55))
                .add(look.cold.mul(0.58))
                .add(look.arousal.mul(0.25)),
            );
            areolaBump.assign(
              arTanU.mul(arDx).add(arTanV.mul(arDy)).mul(areolaIntensity).mul(1.18),
            );
          });
        },
      );

      // Subtle physiological chest/neck vasocongestion flush during semi/aroused states.
      const arousalFlush = float(0).toVar();
      If(look.arousal.greaterThan(0).and(r.y.greaterThan(1.16)), () => {
        arousalFlush.assign(
          look.arousal
            .mul(
              max(
                smoothstep(1.16, 1.38, r.y)
                  .mul(smoothstep(1.5, 1.38, r.y))
                  .mul(smoothstep(0.04, 0.11, r.z))
                  .mul(trunk),
                faceMask.mul(0.55),
              ),
            )
            .mul(0.14),
        );
      });

      // Anatomical joint & crease pigmentation (knees, elbows), tightly guarded by Y/Z bands.
      const jointPigment = float(0).toVar();
      If(r.y.greaterThan(0.33).and(r.y.lessThan(0.62)).and(r.z.greaterThan(0)), () => {
        jointPigment.assign(
          exp(sq(r.y.sub(0.475).div(0.036)).negate())
            .mul(smoothstep(0.0, 0.05, r.z))
            .mul(smoothstep(0.06, 0.11, abs(r.x))),
        );
      }).Else(() => {
        If(r.y.greaterThan(1.05).and(r.y.lessThan(1.32)).and(r.z.lessThan(0.02)), () => {
          jointPigment.assign(
            exp(
              sq(abs(r.x).sub(0.356))
                .add(sq(r.y.sub(1.187)))
                .div(0.0014)
                .negate(),
            ).mul(smoothstep(0.02, -0.02, r.z)),
          );
        });
      });

      // Two-pigment physical melanin & haemoglobin model calibrated per skin tone & phenotype.
      const lipMelShift = lips.mul(
        mix(float(-0.22), float(0.18), smoothstep(0.15, 0.85, look.tone)),
      );
      const areolaMelBase = mix(float(0.28), float(0.95), look.tone)
        .add(look.nipplePigment.mul(mix(float(0.32), float(0.5), look.tone)))
        .max(0.14);
      const areolaMel = areola.mul(areolaMelBase);
      const pelvicMelBase = mix(float(0.16), float(0.56), look.tone)
        .add(look.pelvisPigment.mul(0.26))
        .max(0.05);
      const pelvicMel = max(labiaShade, paZone.mul(0.92)).mul(pelvicMelBase);

      const melanin = baseMelanin(look.tone)
        .mul(slow.mul(0.06).add(patch.mul(0.035)).add(paint.w.mul(0.1)).add(1))
        .add(faceMel.mul(mix(1.35, 2.2, look.tone)))
        .add(bodyMel.mul(mix(1.25, 1.9, look.tone)).mul(bareMask.mul(0.7).add(0.3)))
        .add(areolaMel)
        .add(pelvicMel)
        .add(inframammary.mul(mix(0.14, 0.28, look.tone)))
        .add(jointPigment.mul(mix(0.09, 0.22, look.tone)))
        .add(few.mul(0.26))
        .add(freckly.mul(look.tone.mul(0.65).add(0.44)))
        .add(sunSpots)
        .add(mole.mul(1.05))
        .add(look.age.mul(smoothstep(0.45, 0.78, patch)).mul(0.09))
        .add(lipMelShift)
        .mul(paint.z.mul(mix(0.42, 0.62, look.tone)).oneMinus())
        .max(0.03)
        .toVar();

      const areolaBloodGain = mix(float(0.44), float(0.14), look.tone)
        .add(look.nippleRose.mul(mix(float(0.28), float(0.1), look.tone)))
        .add(look.arousal.mul(mix(float(0.26), float(0.12), look.tone)))
        .max(0.04);

      const blood = float(0.39)
        .add(slow.mul(0.09))
        .add(patch.mul(0.07))
        .add(flake.mul(0.05))
        .add(paint.y.mul(mix(0.34, 0.14, faceMask)))
        .add(patch.mul(0.08).add(flake.mul(0.06)).mul(paint.y).mul(exposed))
        .add(faceBlood.mul(mix(1.35, 0.85, look.tone)))
        .add(bodyBlood.mul(mix(1.1, 0.65, look.tone)))
        .add(lips.mul(mix(0.42, 0.14, look.tone)))
        .add(areolaVasc.mul(areolaBloodGain))
        .add(arousalFlush)
        .add(cleftMucosa.mul(mix(0.48, 0.18, look.tone)))
        .add(labiaShade.mul(mix(0.16, 0.07, look.tone)))
        .add(paZone.mul(mix(0.16, 0.07, look.tone)))
        .add(paint.z.mul(0.14))
        // Physiological capillary blanching / slight paling when skin is pulled taut under tension.
        .mul(skinStretch.mul(0.24).oneMinus())
        .max(0.04)
        .toVar();

      // Subtle dermal veins show faintly on thin skin and fair breast tissue.
      const breastSkin = smoothstep(0.008, 0.032, traits.z).mul(
        look.tone.mul(1.4).oneMinus().max(0),
      );
      const thin = max(smoothstep(16, 4, traits.x), breastSkin.mul(0.65)).toVar();
      const veins = smoothstep(0.042, 0, abs(mottle.vein)).mul(
        smoothstep(-0.1, 0.35, mottle.shallow),
      );
      const photo = macroTone.mul(2).mul(mix(vec3(1), wideTone.mul(2), 0.55));

      // Skin under brows, scalp, stubble and pubic hair: discrete single-cell follicles, region-guarded.
      const side = abs(r.x);
      const brow = float(0).toVar();
      const shaved = float(0).toVar();
      If(r.y.greaterThan(1.4).and(r.z.greaterThan(0.015)), () => {
        const along = side.sub(0.0118).div(0.0405).clamp(0, 1);
        const browLine = float(1.6215)
          .add(sin(along.mul(0.78).add(0.06).min(1).mul(Math.PI)).mul(0.0062))
          .sub(along.sub(0.68).max(0).mul(0.0131));
        brow.assign(
          exp(sq(r.y.sub(browLine).div(mix(0.0036, 0.0013, along))).negate())
            .mul(smoothstep(0.0095, 0.014, side))
            .mul(smoothstep(0.0545, 0.047, side))
            .mul(smoothstep(0.09, 0.1, r.z)),
        );
        shaved.assign(beardArea(r).mul(lips.oneMinus()).mul(look.female.oneMinus()));
      });

      const pubArea = float(0).toVar();
      If(
        bareMask
          .greaterThan(0)
          .and(look.pubicDensity.greaterThan(0))
          .and(trunk.greaterThan(0))
          .and(r.y.greaterThan(0.75))
          .and(r.y.lessThan(0.9))
          .and(r.z.greaterThan(0.045))
          .and(side.lessThan(0.085)),
        () => {
          const pubTop = mix(float(0.862), float(0.848), look.femalePelvis).sub(
            sq(side.div(0.065)).mul(0.01),
          );
          const pubBot = mix(float(0.786), float(0.77), look.femalePelvis);
          const pubHalf = mix(
            float(0.022),
            float(0.056),
            smoothstep(pubBot, pubTop.sub(0.01), r.y),
          );
          const pubClear = mix(
            smoothstep(0.017, 0.026, sqrt(sq(side).add(sq(r.y.sub(0.802))))),
            pudendalCleft.mul(0.95).oneMinus(),
            look.femalePelvis,
          );
          pubArea.assign(
            smoothstep(pubHalf.add(0.02), pubHalf.sub(0.022), side)
              .mul(smoothstep(pubBot.sub(0.008), pubBot.add(0.016), r.y))
              .mul(smoothstep(pubTop.add(0.022), pubTop.sub(0.024), r.y))
              .mul(smoothstep(0.045, 0.095, r.z))
              .mul(trunk)
              .mul(pubClear)
              .mul(look.pubicDensity)
              .mul(bareMask),
          );
        },
      );
      // Two-layer exact 2x2x2 Worley follicles (16 cells total vs 54 in 2x 3x3x3 MaterialX Worley).
      const edge = rooted.mul(rooted.oneMinus());
      const follicle = where(max(max(shaved, pubArea), edge), () =>
        max(
          smoothstep(0.26, 0.11, worley2x2x2(r.mul(1450))),
          smoothstep(0.24, 0.1, worley2x2x2(r.mul(2250).add(4.7))).mul(0.78),
        ),
      );
      const stubbleDots = shaved.mul(follicle).mul(look.stubble.mul(0.68).add(0.05)).toVar();
      const hairLuma = look.hair.dot(vec3(0.2126, 0.7152, 0.0722));
      const hairDarkness = smoothstep(0.32, 0.03, hairLuma);
      const subDermalShadow = shaved.mul(look.stubble.mul(0.15).add(0.02)).mul(hairDarkness);
      const pubRoot = pubArea.mul(follicle.mul(0.55).add(0.18)).mul(0.11);
      const scalp = rooted.mul(0.92).add(edge.mul(follicle).mul(0.65));
      const covered = max(max(brow.mul(0.38), pubRoot), max(stubbleDots, scalp));

      const human = skinColour(melanin, blood, look.undertone);
      const grey = human.dot(vec3(0.3, 0.55, 0.15));
      const nonHuman = look.tint
        .mul(grey.mul(1.9))
        .mul(lips.mul(0.25).oneMinus())
        .mul(areola.mul(0.24).oneMinus())
        .mul(faceMel.mul(0.55).oneMinus().clamp(0.5, 1.2));
      // The template's exterior cut separates the nasal vestibules and mouth
      // interior from the wet margins of the eye sockets, even in profile.
      const wetRim = float(0).toVar();
      const lashTightline = float(0).toVar();
      const lidWetMargin = float(0).toVar();
      const lipSeam = float(0).toVar();
      If(frontFace.greaterThan(0), () => {
        const ex = abs(r.x);
        const orbital = smoothstep(1.582, 1.592, r.y);
        wetRim.assign(smoothstep(0.005, 0.41, lining).mul(orbital));
        openness.mulAssign(
          smoothstep(0.02, 0.7, lining).mul(orbital.oneMinus()).mul(0.895).oneMinus(),
        );
        const upperLidArc = float(1.6085).add(
          sin(ex.sub(0.016).div(0.032).clamp(0, 1).mul(Math.PI)).mul(0.0032),
        );
        const lowerLidArc = float(1.599).sub(
          sin(ex.sub(0.016).div(0.032).clamp(0, 1).mul(Math.PI)).mul(0.0018),
        );
        const eyeHoriz = smoothstep(0.014, 0.02, ex)
          .mul(smoothstep(0.05, 0.044, ex))
          .mul(smoothstep(0.105, 0.122, r.z));
        lashTightline.assign(
          exp(sq(r.y.sub(upperLidArc).div(0.0024)).negate())
            .mul(eyeHoriz)
            .mul(frontFace),
        );
        lidWetMargin.assign(
          exp(sq(r.y.sub(lowerLidArc).div(0.0018)).negate())
            .mul(eyeHoriz)
            .mul(frontFace),
        );
        // Subtle crisp mouth parting crease shadow & inner lip wetness.
        lipSeam.assign(
          exp(sq(r.y.sub(1.53355).add(sq(ex).mul(2.7)).div(0.0011)).negate())
            .mul(smoothstep(0.027, 0.021, ex))
            .mul(lips)
            .mul(frontFace),
        );
      });

      const bare = mix(human, nonHuman, look.tinted)
        .mul(mix(vec3(0.025, 0.007, 0.006), vec3(1), smoothstep(0.02, 0.36, openness)))
        .mul(mix(vec3(1), vec3(0.81, 0.39, 0.37), wetRim))
        .mul(mix(vec3(1), photo, mix(0.76, 0.52, frontFace)))
        .mul(mix(vec3(1), vec3(0.84, 0.93, 1.0), veins.mul(thin).mul(mix(0.28, 0.42, look.age))))
        .mul(
          cavity
            .sub(0.5)
            .mul(0.46)
            .add(arCav.mul(0.62))
            .add(fineTone.mul(0.44))
            .add(paTex.z.sub(0.5).mul(paZone).mul(0.55))
            .sub(lashTightline.mul(0.36))
            .sub(lipSeam.mul(0.58))
            .add(1)
            .max(0.05),
        )
        .mul(mix(vec3(1), vec3(0.78, 0.8, 0.84), subDermalShadow))
        .mul(clothShadow.mul(-0.18).add(1))
        .toVar();
      const haired = mix(bare, look.hair.mul(0.82).add(bare.mul(0.08)), covered.clamp()).toVar();

      // Nails, dorsal finger creases, and subtle palm flexion lines (evaluated only on hands).
      colour.assign(haired);
      If(rest.w.greaterThan(0.5), () => {
        const finger = readFinger();
        const curve = sq(finger.x);
        const nailEdge = max(
          abs(finger.x),
          abs(finger.y.add(curve.mul(finger.y.sign()).mul(0.28))),
        ).toVar();
        nail.assign(smoothstep(1.03, 0.96, nailEdge));
        const fold = exp(sq(nailEdge.sub(1.06).div(0.09)).negate());
        const moon = smoothstep(-0.55, -0.78, finger.y.sub(curve.mul(0.25)));
        const freeEdge = smoothstep(0.8, 0.88, finger.y.add(curve.mul(0.12)));
        const nailTone = mix(
          mix(vec3(0.68, 0.38, 0.33), vec3(0.76, 0.58, 0.51), moon),
          vec3(0.83, 0.76, 0.67),
          freeEdge,
        ).mul(mix(1, 0.68, look.tone));
        const joint = (at: number, width: number) => exp(sq(finger.z.sub(at).div(width)).negate());
        const knuckleWrinkles = smoothstep(
          0.15,
          0.7,
          abs(sin(finger.z.mul(44).add(patch.mul(2.4)))),
        );
        const dorsalCrease = joint(1, 0.13)
          .add(joint(2, 0.12))
          .mul(knuckleWrinkles)
          .mul(finger.w.mul(0.5).add(0.5));
        const palmCrease = joint(1, 0.028).add(joint(2, 0.028)).mul(finger.w.mul(-0.5).add(0.5));
        const palm = paint.z.toVar();
        const palmNoise = where(palm, () =>
          smoothstep(
            0.06,
            0,
            abs(mx_noise_float(r.mul(vec3(28, 42, 28)).add(vec3(1.2, 0.5, 2.1)))),
          ).mul(palm),
        );
        const crease = dorsalCrease.add(palmCrease).add(palmNoise.mul(0.45));
        const folded = mix(
          vec3(1),
          vec3(0.7, 0.53, 0.48),
          fold.mul(0.78).add(crease.mul(0.28)).clamp(),
        );
        colour.assign(mix(haired.mul(folded), nailTone, nail));
      });

      // Normal perturbation: photographic pores + facial anatomy + age wrinkles + tangent-space
      // areola/Montgomery relief + analytic 3D cold goosebumps + radial perianal pleats.
      const stubbleBump = vec3(0).toVar();
      If(stubbleDots.greaterThan(0), () => {
        stubbleBump.assign(
          vec3(mx_noise_float(r.mul(1600)), mx_noise_float(r.mul(1600).add(9.1)), float(0)).mul(
            stubbleDots.mul(0.45),
          ),
        );
      });

      // Analytic single-cell 3D spherical cutis anserina (goosebump) papules in Cold state:
      // 35x faster than 27-cell Worley + 2x Perlin and produces true omnidirectional 3D dome normals.
      const gooseBump = vec3(0).toVar();
      const gooseZone = bareMask
        .mul(faceMask.oneMinus())
        .mul(lips.oneMinus())
        .mul(look.cold)
        .mul(0.28)
        .toVar();
      If(gooseZone.greaterThan(0), () => {
        const gp = r.mul(255);
        const gCell = floor(gp).toVar();
        const gCenter = hash33(gCell).mul(0.32).add(0.34);
        const gDiff = gp.sub(gCell).sub(gCenter).toVar();
        const gProfile = float(1)
          .sub(dot(gDiff, gDiff).div(0.33 * 0.33))
          .max(0);
        gooseBump.assign(gDiff.mul(gProfile.mul(gooseZone).mul(-4.5)));
      });

      // Dynamic compression buckling micro-wrinkles & subtle fold cavity darkening.
      const strainWrinkleBump = vec3(0).toVar();
      const strainFoldCav = float(0).toVar();
      If(skinCompress.greaterThan(0.08), () => {
        const thinness = smoothstep(42, 6, traits.x).mul(0.55).add(0.45);
        const foldStrength = smoothstep(0.08, 0.42, skinCompress).mul(thinness).mul(bareMask);
        // Domain-warped organic skin micro-creases (avoids regular horizontal banding on glutes/thighs).
        const creaseCoord = vec3(
          rs.x.mul(135).add(patch.mul(3.2)),
          rs.y.mul(410).add(slow.mul(4.5)).add(flake.mul(2.1)),
          rs.z.mul(135).sub(patch.mul(2.8)),
        ).toVar();
        const c0 = mx_noise_float(creaseCoord);
        const c1 = mx_noise_float(creaseCoord.mul(1.85).add(vec3(2.3, 4.1, 1.7)));
        const cY = mx_noise_float(creaseCoord.add(vec3(0, 0.25, 0)));
        const ridge = abs(c0.mul(0.68).add(c1.mul(0.32)))
          .oneMinus()
          .max(0);
        const slopeH = cY.sub(c0).mul(3.2);
        const foldAxis = normalize(
          vec3(0, 1, 0)
            .sub(n0.mul(n0.y))
            .add(vec3(0, 1e-5, 1e-5)),
        );
        strainWrinkleBump.assign(foldAxis.mul(slopeH).mul(foldStrength).mul(0.22));
        strainFoldCav.assign(ridge.mul(foldStrength).mul(-0.075));
      });

      // Anisotropic micro-relief tautening: flatten ridges along tension axis faster than perpendicular (continuous from 0).
      const microPar = stretchDir.mul(dot(micro, stretchDir));
      const stretchedMicro = microPar
        .mul(float(1).sub(skinStretch.mul(0.34)))
        .add(micro.sub(microPar).mul(float(1).sub(skinStretch.mul(0.08))));

      skinBump.assign(
        stretchedMicro
          .mul(mix(1, 0.76, lips))
          .mul(insideArBox.mul(0.45).oneMinus())
          .mul(look.age.mul(0.22).add(0.95))
          .add(areolaBump)
          .add(paBump)
          .add(gooseBump)
          .add(stubbleBump)
          .add(strainWrinkleBump)
          .mul(0.55),
      );

      // Apply subtle fold cavity darkening from dynamic compression & tiny taut brightening from tension.
      colour.mulAssign(float(1).add(strainFoldCav).add(skinStretch.mul(0.03)));

      // Calibrated roughness across all skin tones (eliminates plastic sheen on deep skin).
      const poreRough = cavity.sub(0.5).mul(-0.28);
      const oily = paint.w
        .mul(0.028)
        .add(slow.mul(0.032))
        .add(faceSebum.mul(0.2))
        .add(bodySebum.mul(0.11))
        .sub(poreRough);
      skinRough.assign(
        float(0.53)
          .add(look.tone.mul(0.065))
          .sub(oily)
          .add(dry.mul(0.065))
          .sub(lips.mul(mix(0.055, 0.095, look.female)))
          .add(areola.mul(0.048))
          .sub(montMask.mul(0.095))
          .sub(cleftMucosa.mul(0.09))
          .add(jointPigment.mul(0.06))
          .sub(skinStretch.mul(0.048))
          .add(skinCompress.mul(0.055)),
      );
      const lipCoat = lips.mul(mix(0.09, 0.17, look.female)).add(lipSeam.mul(0.18));
      skinCoat.assign(
        float(0.065)
          .add(faceSebum.max(0).mul(0.16))
          .add(bodySebum.max(0).mul(0.06))
          .add(montMask.mul(0.08))
          .add(lipCoat)
          .add(lidWetMargin.mul(0.38))
          .add(wetRim.mul(0.56))
          .add(cleftMucosa.mul(0.1))
          .add(skinStretch.mul(0.032))
          .mul(dry.mul(0.32).oneMinus())
          .mul(look.tone.mul(0.35).oneMinus()),
      );
    });

    // Photorealistic knit athletic shorts/top and 2x2 ribbed cotton crew socks (shown when clothed = 1).
    const fabricSlope = vec3(0).toVar();
    If(cover.greaterThan(0), () => {
      const knitCav = float(0).toVar();
      const knitSlope = vec3(0).toVar();
      If(wornSocks.lessThan(1), () => {
        const weaving = lay(scans.cloth, 15.5);
        const heather = lay(scans.cloth, 5.2, 0.45);
        const ribbed = wornRibbed.toVar();
        const ribCav = float(0).toVar();
        const ribSlope = vec3(0).toVar();
        If(ribbed.greaterThan(0), () => {
          const band = lay(scans.socks, 36);
          ribCav.assign(band.tone.z);
          ribSlope.assign(band.slope);
        });
        const jerseyCav = weaving.tone.z.mul(0.72).add(heather.tone.z.mul(0.28));
        knitCav.assign(mix(jerseyCav, ribCav, ribbed.mul(wornSocks.oneMinus())));
        knitSlope.assign(
          mix(weaving.slope.mul(0.85).add(heather.slope.mul(0.25)), ribSlope.mul(1.15), ribbed),
        );
      });

      const sockCavity = float(0).toVar();
      const sockSlope = vec3(0).toVar();
      If(wornSocks.greaterThan(0), () => {
        // Cylindrical sock UV centered on each canonical ankle axis so 2x2 vertical ribs wrap evenly 360°.
        const legCenterX = r.x.sign().mul(0.168).toVar();
        const legCenterZ = float(-0.05);
        const sockRibTex = charted((at) =>
          vec2(
            atan(at.x.sub(legCenterX), at.z.sub(legCenterZ))
              .div(Math.PI * 2)
              .mul(3.0),
            at.y.mul(8.5),
          ),
        )(scans.socks).toVar();
        const sockFoot = lay(scans.cloth, 34);
        const sockTanU = normalize(
          vec3(r.z.sub(legCenterZ), float(0), legCenterX.sub(r.x)).add(vec3(1e-6, 0, 0)),
        );
        const sockRibSlope = sockTanU
          .mul(sockRibTex.x.sub(0.5).mul(2))
          .add(vec3(0, -1, 0).mul(sockRibTex.y.sub(0.5).mul(2)));
        const sockFootBlend = smoothstep(0.055, 0.09, r.y);
        sockSlope.assign(mix(sockFoot.slope, sockRibSlope, sockFootBlend));
        sockCavity.assign(mix(sockFoot.tone.z, sockRibTex.z, sockFootBlend));
      });

      const clothCav = mix(knitCav, sockCavity, wornSocks);
      const kit = kitBase.mul(mix(float(1), float(0.9), wornRibbed));
      const sockBase = vec3(0.51, 0.505, 0.495);
      const cloth = mix(kit, sockBase, wornSocks)
        .mul(
          clothCav
            .sub(0.5)
            .mul(mix(1.05, 0.78, wornSocks))
            .add(1),
        )
        .mul(wornEdge.mul(-0.18).add(1))
        .mul(wornSeam.mul(-0.2).add(1));
      colour.assign(mix(colour, cloth, cover));
      fabricSlope.assign(mix(knitSlope.mul(0.75), sockSlope.mul(0.85), wornSocks));
    });

    const bump = mix(skinBump, fabricSlope, cover).mul(nail.mul(0.92).oneMinus()).toVar();
    settled.normal.assign(
      transformNormalToView(normalize(n0.sub(bump.sub(n0.mul(dot(n0, bump)))))),
    );
    const clothRough = mix(float(0.86), float(0.92), wornSocks).sub(wornSeam.mul(0.08));
    settled.roughness.assign(
      mix(skinRough, clothRough, cover)
        .mul(mix(1, 0.36, nail))
        .add(rooted.mul(0.32))
        .clamp(0.18, 0.98),
    );
    settled.specular.assign(
      smoothstep(0.05, 0.5, openness)
        .mul(mix(float(0.5).sub(look.tone.mul(0.15)), mix(0.24, 0.14, wornSocks), cover))
        .mul(rooted.mul(0.8).oneMinus()),
    );
    settled.coat.assign(
      smoothstep(0.1, 0.5, openness)
        .mul(mix(mix(skinCoat, float(0.55), nail), 0, cover))
        .mul(rooted.oneMinus()),
    );
    settled.coatRoughness.assign(mix(float(0.3), float(0.14), nail));
    const skinSheen = vec3(0.045)
      .add(vec3(0.09, 0.076, 0.064).mul(vellus))
      .mul(look.tone.mul(0.35).oneMinus())
      .mul(nail.oneMinus());
    const clothSheen = mix(vec3(0.08, 0.085, 0.095), vec3(0.18, 0.18, 0.175), wornSocks);
    settled.sheen.assign(mix(skinSheen, clothSheen, cover).mul(smoothstep(0.08, 0.45, openness)));
    settled.sheenRoughness.assign(mix(float(0.64), mix(0.7, 0.82, wornSocks), cover));
    settled.spread.assign(
      mix(
        faceMask
          .mul(smoothstep(1.46, 1.51, r.y))
          .mul(0.45)
          .oneMinus()
          .mul(nail.mul(0.75).oneMinus())
          .mul(rooted.mul(0.7).oneMinus()),
        0.08,
        cover,
      ),
    );
    settled.cavity.assign(openness.pow(1.5));
    return colour;
  });
  return material;
}

/**
 * Shared physical skin & SSSSS material for sculpted attached meshes (bare 5-toe feet,
 * bilateral high-poly 3D nipples, and male/female external pelvic anatomy), consuming an
 * `AttachedSite` for both deferred visibility-buffer shading and vertex-mottled fallback.
 */
export function attachedSkinMaterial(
  look: Look,
  scans: Scans,
  kind: AttachedKind,
  site: AttachedSite,
): THREE.MeshPhysicalNodeMaterial {
  const material = new THREE.MeshPhysicalNodeMaterial();
  settle(material, site.motion, () => {
    const {
      rest,
      anat,
      anat2,
      uv,
      tangent: tang,
      normal: n0,
      mottle: attachMottle,
      across,
      down,
      uvAcross,
      uvDown,
    } = site;
    const r = rest.xyz;
    const rs = personal(r, look).toVar();
    const { skinBase } = laying(n0, { rest, across, down }, false);
    const { bodyMicro: micro, bodyCavity, macroTone, wideTone } = skinBase(scans, rs);
    const cavity = bodyCavity.clamp(0.12, 0.92).toVar();
    // Preserve the lining's depth attenuation below the albedo ramp.
    const floor = kind === "pelvis" ? mix(0.05, 0.005, look.femalePelvis) : 0.05;
    const openness = anat.w.clamp(floor, 1).toVar();

    // Matches `skinMaterial`: slow, patch and flake precomputed once per vertex (zero per-pixel 3D Perlin).
    const slow = attachMottle.x;
    const patch = attachMottle.y;
    const flake = attachMottle.z;
    const photo = macroTone.mul(2).mul(mix(vec3(1), wideTone.mul(2), 0.55));

    const isPelvis = kind === "pelvis";
    const isNipple = kind === "nipple";

    // Branch-specific anatomical signals (compiled statically per material kind).
    let melanin: N;
    let blood: N;
    let extraCavity: N = float(0);
    let extraBump: N = vec3(0);
    let veinTint: N = float(0);
    let mucosa: N = float(0);
    let arousalFlush: N = float(0);
    let glansLike: N = float(0);
    let rugaeAmt: N = float(0);
    let darkMul: N = float(0);
    let nail: N = float(0);
    let colour: N;

    if (isNipple) {
      // High-poly 3D nipple papilla sampling 2-panel areola.avif directly in local apex UV (no mipmaps).
      const arUv = anat.xy.clamp(0.01, 0.99);
      const papF = anat.z;
      const arNorm = texture(scans.areola, vec2(arUv.x.mul(0.492).add(0.004), arUv.y))
        .level(0)
        .toVar();
      const arTint = texture(scans.areola, vec2(arUv.x.mul(0.492).add(0.504), arUv.y))
        .level(0)
        .toVar();
      const crinkle = anat2.y;
      const erect = anat2.w;

      const areolaMelBase = mix(float(0.28), float(0.95), look.tone)
        .add(look.nipplePigment.mul(mix(float(0.32), float(0.5), look.tone)))
        .max(0.14);
      const papExtra = papF.mul(mix(float(0.14), float(0.32), look.tone));
      const melMask = max(arTint.x, papF.mul(0.96)).mul(1.06);
      melanin = look.tone
        .pow(1.35)
        .mul(2.75)
        .add(0.11)
        .mul(slow.mul(0.05).add(patch.mul(0.03)).add(1))
        .add(melMask.mul(areolaMelBase))
        .add(papExtra)
        .max(0.03)
        .toVar();

      const areolaBloodGain = mix(float(0.48), float(0.16), look.tone)
        .add(look.nippleRose.mul(mix(float(0.32), float(0.12), look.tone)))
        .add(look.arousal.mul(mix(float(0.32), float(0.14), look.tone)))
        .max(0.06);
      const vascMask = max(arTint.y, papF.mul(0.92));
      blood = float(0.39)
        .add(slow.mul(0.08))
        .add(patch.mul(0.06))
        .add(flake.mul(0.04))
        .add(vascMask.mul(areolaBloodGain))
        .max(0.04)
        .toVar();

      darkMul = melMask.mul(0.32);
      extraCavity = arNorm.z.sub(0.5).mul(0.82);

      // Exact UV-derived tangent frame preserving per-side mirror handedness, rotation, and flipY green sign.
      const tanU = normalize(tang.xyz.sub(n0.mul(dot(tang.xyz, n0))).add(vec3(1e-6, 0, 0)));
      const hand = tang.w.greaterThanEqual(0).select(float(1), float(-1));
      const tanV = normalize(
        cross(n0, tanU)
          .mul(hand)
          .add(vec3(0, 1e-6, 0)),
      );
      const papRipple = where(crinkle, () => mx_noise_float(r.mul(620)).mul(crinkle).mul(0.32));
      extraBump = tanU
        .mul(arNorm.x.sub(0.5).mul(2).add(papRipple))
        .add(tanV.mul(float(0.5).sub(arNorm.y).mul(2).sub(papRipple)))
        .mul(float(0.95).add(crinkle.mul(0.55)))
        .mul(1.25);
      mucosa = papF.mul(float(0.14).add(look.arousal.mul(0.18)));
      glansLike = papF.mul(float(0.18).add(erect.mul(0.12)));
    } else if (isPelvis) {
      // High-poly sculpted male & female external pelvic anatomy sampling seamless intimate.avif with analytic gradients.
      glansLike = anat.x;
      const pig = anat.y;
      rugaeAmt = anat.z;
      veinTint = anat2.x;
      mucosa = anat2.y;
      arousalFlush = anat2.z;
      const scarLine = anat2.w;

      const intTex = texture(scans.intimate, uv).grad(uvAcross, uvDown).toVar();
      extraCavity = intTex.z
        .sub(0.5)
        .mul(mix(float(0.55), float(0.14), mucosa).add(rugaeAmt.mul(0.45)));

      // Exact UV-derived tangent frame preserving tube orientation, handedness, and flipY green sign (+dH/dv = 1 - 2G).
      const tanU = normalize(tang.xyz.sub(n0.mul(dot(tang.xyz, n0))).add(vec3(1e-6, 0, 0)));
      const hand = tang.w.greaterThanEqual(0).select(float(1), float(-1));
      const tanV = normalize(
        cross(n0, tanU)
          .mul(hand)
          .add(vec3(0, 1e-6, 0)),
      );
      extraBump = tanU
        .mul(intTex.x.sub(0.5).mul(2))
        .add(tanV.mul(float(0.5).sub(intTex.y).mul(2)))
        .mul(float(0.52).add(rugaeAmt.mul(0.92)).mul(mucosa.mul(0.68).oneMinus()));

      // Phenotype-calibrated melanin & vascular mucosa model across all skin tones.
      const pigGain = mix(float(0.22), float(0.72), look.tone)
        .add(look.pelvisPigment.mul(mix(float(0.25), float(0.42), look.tone)))
        .max(0.06);
      melanin = look.tone
        .pow(1.35)
        .mul(2.75)
        .add(0.11)
        .mul(slow.mul(0.06).add(patch.mul(0.035)).add(1))
        .add(pig.mul(pigGain))
        .add(glansLike.mul(mix(float(-0.14), float(0.12), look.tone)))
        .add(scarLine.mul(mix(float(-0.08), float(0.14), look.tone)))
        .max(0.03)
        .toVar();

      blood = float(0.39)
        .add(slow.mul(0.09))
        .add(patch.mul(0.07))
        .add(flake.mul(0.05))
        .add(0.08)
        .add(glansLike.mul(mix(float(0.58), float(0.24), look.tone)))
        .add(
          arousalFlush
            .mul(glansLike.mul(0.65).add(0.35))
            .mul(mix(float(0.42), float(0.18), look.tone)),
        )
        .add(pig.mul(mix(float(0.16), float(0.06), look.tone)))
        .max(0.04)
        .toVar();

      darkMul = pig.mul(0.28).add(glansLike.mul(0.18));
    } else {
      // High-poly bare 5-toe feet & toenails.
      const sole = smoothstep(-0.2, -0.75, n0.y);
      melanin = look.tone
        .pow(1.35)
        .mul(2.75)
        .add(0.11)
        .mul(slow.mul(0.06).add(patch.mul(0.035)).add(1))
        .mul(sole.mul(mix(0.42, 0.62, look.tone)).oneMinus())
        .max(0.03)
        .toVar();
      blood = float(0.39)
        .add(slow.mul(0.09))
        .add(patch.mul(0.07))
        .add(flake.mul(0.05))
        .add(0.15)
        .add(sole.mul(0.14))
        .max(0.04)
        .toVar();
    }

    const human = skinColour(melanin, blood, look.undertone);
    const grey = human.dot(vec3(0.3, 0.55, 0.15));
    const nonHuman = look.tint.mul(grey.mul(1.9)).mul(darkMul.oneMinus().clamp(0.45, 1));
    const bare = mix(human, nonHuman, look.tinted)
      .mul(mix(vec3(0.025, 0.007, 0.006), vec3(1), smoothstep(0.02, 0.36, openness)))
      .mul(mix(vec3(1), photo, isNipple ? 0.45 : 0.7))
      .mul(
        mix(vec3(1), vec3(0.68, 0.78, 0.95), veinTint.mul(mix(float(0.48), float(0.2), look.tone))),
      )
      .mul(cavity.sub(0.5).mul(0.44).add(extraCavity).add(1));

    // Toenails & cuticle folds (kind === "foot").
    colour = bare;
    if (!isPelvis && !isNipple) {
      const nailVar = float(0).toVar();
      const footCol = bare.toVar();
      If(anat.z.greaterThan(0.5), () => {
        const curve = sq(anat.x);
        const nailEdge = max(
          abs(anat.x),
          abs(anat.y.add(curve.mul(anat.y.sign()).mul(0.24))),
        ).toVar();
        const nailMask = smoothstep(0.5, 0.85, anat.z);
        nailVar.assign(smoothstep(1.03, 0.96, nailEdge).mul(nailMask));
        const fold = exp(sq(nailEdge.sub(1.06).div(0.09)).negate()).mul(nailMask);
        const moon = smoothstep(-0.55, -0.78, anat.y.sub(curve.mul(0.22)));
        const freeEdge = smoothstep(0.78, 0.88, anat.y.add(curve.mul(0.12)));
        const nailTone = mix(
          mix(vec3(0.68, 0.39, 0.34), vec3(0.76, 0.59, 0.52), moon),
          vec3(0.8, 0.73, 0.65),
          freeEdge.mul(0.72),
        ).mul(mix(1, 0.52, look.tone));
        const folded = mix(vec3(1), vec3(0.7, 0.53, 0.48), fold.mul(0.75).clamp());
        footCol.assign(mix(bare.mul(folded), nailTone, nailVar));
      });
      nail = nailVar;
      colour = footCol;
    }

    const bump = micro
      .mul(mix(float(1), float(0.35), max(glansLike, mucosa)))
      .mul(isNipple ? float(0.45) : float(1))
      .mul(look.age.mul(0.22).add(0.95))
      .add(extraBump)
      .mul(0.55)
      .mul(nail.mul(0.92).oneMinus());
    const normal = transformNormalToView(normalize(n0.sub(bump.sub(n0.mul(dot(n0, bump))))));

    const poreRough = cavity.sub(0.5).mul(-0.26);
    const skinRough = float(0.53)
      .add(look.tone.mul(0.065))
      .sub(slow.mul(0.032))
      .add(poreRough)
      .sub(mucosa.mul(float(0.16).add(arousalFlush.mul(0.09))))
      .sub(glansLike.mul(0.06))
      .add(rugaeAmt.mul(0.055));
    const roughness = skinRough.mul(mix(1, 0.36, nail)).clamp(0.16, 0.96);

    settled.normal.assign(normal);
    settled.roughness.assign(roughness);
    settled.specular.assign(
      smoothstep(0.05, 0.5, openness).mul(
        float(0.48).sub(look.tone.mul(0.14)).add(mucosa.mul(arousalFlush).mul(0.14)),
      ),
    );
    // Natural satin gloss on glans (mucosa ~0.25-0.6) vs glistening moisture inside aroused vulvar vestibule (mucosa > 0.75).
    const wetness = mucosa.mul(
      float(0.1).add(arousalFlush.mul(smoothstep(0.35, 0.95, mucosa)).mul(0.34)),
    );
    const skinCoat = float(0.06)
      .add(wetness)
      .mul(mix(look.tone.mul(0.35).oneMinus(), float(0.85), mucosa.mul(0.7)));
    settled.coat.assign(smoothstep(0.08, 0.48, openness).mul(mix(skinCoat, float(0.55), nail)));
    settled.coatRoughness.assign(
      mix(
        mix(float(0.32), float(0.18), mucosa.mul(float(0.4).add(arousalFlush.mul(0.5)))),
        float(0.14),
        nail,
      ),
    );
    settled.sheen.assign(
      vec3(0.045)
        .mul(look.tone.mul(0.35).oneMinus())
        .mul(nail.oneMinus())
        .mul(mucosa.mul(0.75).oneMinus())
        .mul(smoothstep(0.08, 0.45, openness)),
    );
    settled.sheenRoughness.assign(float(0.64));
    settled.spread.assign(nail.mul(0.75).oneMinus());
    settled.cavity.assign(openness.pow(1.5));
    return colour;
  });
  return material;
}

/** Where a beard grows, from 0 to 1 (anatomically contoured cheek dip & soft fade matching groom.ts). */
function beardArea(r: N): N {
  const side = abs(r.x);
  const mouthDip = exp(sq(side.sub(0.045).div(0.024)).negate()).mul(0.022);
  const mustachePeak = exp(sq(side.div(0.022)).negate()).mul(0.009);
  const cheekLine = float(1.552)
    .add(mustachePeak)
    .sub(mouthDip)
    .add(side.sub(0.045).max(0).mul(0.24))
    .add(float(0.05).sub(r.z).max(0).mul(0.48));
  const jaw = r.y.sub(float(0.1).sub(r.z).max(0).mul(0.52)).sub(1.474);
  return smoothstep(-0.006, 0.024, jaw)
    .mul(smoothstep(cheekLine.add(0.008), cheekLine.sub(0.014), r.y))
    .mul(smoothstep(0.02, 0.055, r.z));
}
