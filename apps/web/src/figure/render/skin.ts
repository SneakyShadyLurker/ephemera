import * as THREE from "three/webgpu";
import { apiFetch } from "../../api.ts";
import areolaUrl from "../assets/areola.avif";
import bodyUrl from "../assets/body.avif";
import clothUrl from "../assets/cloth.avif";
import detailUrl from "../assets/detail.avif";
import faceUrl from "../assets/face.avif";
import faceAgeUrl from "../assets/face-age.avif";
import intimateUrl from "../assets/intimate.avif";
import irisUrl from "../assets/iris.avif";
import poresUrl from "../assets/pores.avif";
import socksUrl from "../assets/socks.avif";
import tintUrl from "../assets/tint.avif";
import { HAIRLINE } from "../body/groom.ts";
import { garment } from "./garment.ts";
import { StudioLighting } from "./light.ts";
import { patches } from "./mottle.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { personal, type Relief } from "./surface.ts";
import type { Site } from "./visible.ts";

const {
  abs,
  atan,
  attribute,
  cos,
  cross,
  dFdx,
  dFdy,
  dot,
  exp,
  float,
  Fn,
  If,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  mx_worley_noise_vec2,
  normalize,
  property,
  sin,
  smoothstep,
  sqrt,
  texture,
  transformNormalToView,
  uv: uvNode,
  varying,
  vec2,
  vec3,
  vec4,
} = tsl;

/** How one person's skin looks. */
export interface Look extends Relief {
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
  /** 0 a bare scalp, 1 one under dense hair. */
  scalp: Uniform<number>;
  /** 0 clean-shaven, 1 dense stubble. */
  stubble: Uniform<number>;
  /** 0 shaved, 0.55 trimmed, 1 natural pubic hair density. */
  pubicDensity: Uniform<number>;
  /** Melanin shift for nipples/areolae relative to phenotype baseline (-1 pale pink to +1 deep brown). */
  nipplePigment: Uniform<number>;
  /** Vascular rose warmth shift for nipples/areolae (-0.5 brown/earthy to +1 rosy/pink). */
  nippleRose: Uniform<number>;
  /** Prominence of Montgomery's tubercles (0.15 to 1.0). */
  montgomery: Uniform<number>;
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
}
const tiled: Wrap = { s: THREE.RepeatWrapping };
const single: Wrap = { s: THREE.ClampToEdgeWrapping };
const SCANS: Record<keyof Scans, readonly [url: string, wrap: Wrap]> = {
  detail: [detailUrl, tiled],
  pores: [poresUrl, tiled],
  tint: [tintUrl, tiled],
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
      Object.entries(SCANS).map(async ([name, [url, { s, t = s, mipmaps = true }]]) => {
        const map = new THREE.Texture(await unpack(url));
        map.wrapS = s;
        map.wrapT = t;
        map.anisotropy = mipmaps ? 8 : 1;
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

/** Skin colour from melanin, blood, and undertone (carotenoid warmth vs vascular rose). */
const skinColour = (melanin: N, blood: N, undertone: N): N => {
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

/** What a side adds below this share is lost in the last bit of the picture. */
const FAINT = 0.004;

/**
 * Lays scans on the template from its three sides. Each is read with the
 * distance to the next pixel spelled out, so that the reading may be skipped
 * where a side, or the whole scan, does not show.
 */
function laying(facing: N, { rest, across, down }: Pick<Site, "rest" | "across" | "down">) {
  const weight = Fn(() => {
    const w = abs(normalize(facing)).pow(vec3(5)).toVar();
    w.divAssign(w.x.add(w.y).add(w.z));
    w.assign(vec3(...[w.x, w.y, w.z].map((v) => v.lessThan(FAINT).select(0, v))));
    return w.div(w.x.add(w.y).add(w.z));
  })().toVar();
  const sides = [(p: N) => p.zy, (p: N) => p.xz, (p: N) => p.xy] as const;
  /** The slope a scan's leaning gives, back on the axes of its side. */
  const axes = [
    (q: N) => vec3(0, q.y, q.x),
    (q: N) => vec3(q.x, 0, q.y),
    (q: N) => vec3(q.x, q.y, 0),
  ] as const;
  return (map: THREE.Texture, scale: number, turn = 0, at: N = rest.xyz): Laid => {
    const c = Math.cos(turn);
    const k = Math.sin(turn);
    const spread = (p: N) =>
      vec2(p.x.mul(c).sub(p.y.mul(k)), p.x.mul(k).add(p.y.mul(c))).mul(scale);
    const tone = vec3(0).toVar();
    const slope = vec3(0).toVar();
    sides.forEach((side, i) => {
      const share = [weight.x, weight.y, weight.z][i]!;
      If(share.greaterThan(0), () => {
        const v = texture(map, spread(side(at)))
          .grad(spread(side(across)), spread(side(down)))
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
function settle(material: THREE.MeshPhysicalNodeMaterial, paint: () => N): void {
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
  settle(material, () => {
    const { rest, paint, finger, flat, traits, normal: n0, mottle, across, down } = site;
    const r = rest.xyz;

    // Per-person spatial offset for organic non-anatomical variation (moles, freckles, mottling, veins).
    const rs = personal(r, look).toVar();
    const lay = laying(flat, { rest, across, down });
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

    const worn = garment(rest, look.topped);
    const cover = worn.cover.mul(look.clothed).toVar();
    const clothShadow = worn.shadow.mul(look.clothed);
    const lips = smoothstep(0.28, 0.72, paint.x).toVar();

    // What cloth and skin leave behind, each worked out only where it shows.
    const colour = vec3(0).toVar();
    const skinBump = vec3(0).toVar();
    const skinRough = float(0).toVar();
    const skinCoat = float(0).toVar();
    const nail = float(0).toVar();
    const rooted = float(0).toVar();
    const openness = float(1).toVar();

    // Canonical cylindrical head projection matching 2-panel face.avif (left: physiology, right: detail) + face-age.avif.
    const headTheta = atan(r.x, r.z.sub(0.03)).toVar();
    const faceMask = smoothstep(1.375, 1.41, r.y)
      .mul(smoothstep(1.98, 1.72, abs(headTheta)))
      .mul(smoothstep(0.5, 0.2, rest.w))
      .toVar();

    // Bare anatomical occlusion deepening in intergluteal fold, perianal cleft and inframammary crease.
    const trunk = smoothstep(0.55, 0.45, rest.w).toVar();
    const cleftOcc = exp(sq(r.x.div(0.015)).negate())
      .mul(smoothstep(0.735, 0.77, r.y))
      .mul(smoothstep(0.935, 0.89, r.y))
      .mul(smoothstep(-0.015, -0.055, r.z))
      .mul(trunk)
      .mul(bareMask);
    // Subtle anatomical perianal rosette tucked inside the recessed lower intergluteal cleft (both sexes).
    // Reuses the already-bound radial areola normal/cavity panel to bind no texture of its own.
    const paDx = r.x;
    const paDy = r.y.sub(0.784);
    const paDz = r.z.add(0.044);
    const paRad = sqrt(
      sq(paDx)
        .add(sq(paDy))
        .add(sq(paDz.mul(0.55))),
    );
    const paZone = smoothstep(0.013, 0.003, paRad)
      .mul(smoothstep(-0.015, -0.032, r.z))
      .mul(trunk)
      .mul(bareMask)
      .toVar();
    const paCore = exp(sq(paRad.div(0.0045)).negate()).mul(paZone);

    const spread01 = look.vulvaOuter.y.sub(0.55).div(0.9).clamp(0, 1);
    const cleftLen = look.vulvaOuter.w;
    const vZLo = float(0.01).sub(cleftLen.sub(1).mul(0.008));
    const vZHi = float(0.118).add(cleftLen.sub(1).mul(0.012));
    const upperPart = smoothstep(0.062, 0.108, r.z).mul(max(float(0), look.vulvaOuter.y.sub(0.98)));
    const vulvaMask = smoothstep(vZLo, vZLo.add(0.018), r.z)
      .mul(smoothstep(vZHi, vZHi.sub(0.019), r.z))
      .mul(smoothstep(0.814, 0.79, r.y))
      .mul(trunk)
      .mul(look.femalePelvis)
      .mul(bareMask)
      .toVar();
    const cleftShadeW = float(0.0046).add(spread01.mul(0.0062)).add(upperPart.mul(0.0028));
    const pudendalCleft = exp(sq(r.x.div(cleftShadeW)).negate())
      .mul(vulvaMask)
      .toVar();
    const isLeftBreast = r.x.greaterThanEqual(0);
    const nipX = isLeftBreast.select(look.nipples.x, look.nipples.z);
    const nipY = isLeftBreast.select(look.nipples.y, look.nipples.w).toVar();
    const inframammary = smoothstep(0.001, 0.012, traits.z)
      .mul(smoothstep(0.026, 0.006, traits.z))
      .mul(smoothstep(nipY.sub(0.024), nipY.sub(0.068), r.y))
      .mul(smoothstep(0.05, 0.1, r.z))
      .mul(trunk)
      .mul(look.bust)
      .mul(bareMask)
      .toVar();
    openness.assign(
      traits.w
        .mul(cleftOcc.mul(0.52).oneMinus())
        .mul(paCore.mul(0.62).oneMinus())
        .mul(pudendalCleft.mul(0.62).oneMinus())
        .mul(inframammary.mul(look.breastFold.mul(0.28).clamp(0.18, 0.44)).oneMinus())
        .clamp(0.02, 1),
    );
    rooted.assign(
      smoothstep(-0.001, 0.009, insideHair(r))
        .mul(look.scalp)
        .mul(smoothstep(1.5, 1.52, r.y)),
    );

    If(cover.lessThan(1), () => {
      const face = charted((at) =>
        vec2(atan(at.x, at.z.sub(0.03)).div(4.0).add(0.5), at.y.sub(1.37).div(0.34)).clamp(0, 1),
      );
      const facePhys = where3(faceMask, () => face(scans.face, 0.002).xyz.sub(0.5).mul(faceMask));
      const faceMel = facePhys.x;
      const faceBlood = facePhys.y;
      const faceSebum = facePhys.z;
      const faceFeat = where3(faceMask, () => face(scans.face, 0.502).xyz);

      // Canonical cylindrical torso & pelvis physiology map (body.avif, seamless wrap across back midline).
      const bodyMask = smoothstep(0.64, 0.7, r.y)
        .mul(smoothstep(1.44, 1.38, r.y))
        .mul(smoothstep(0.55, 0.45, rest.w))
        .toVar();
      const bodyPhys = where3(bodyMask, () => {
        const theta = atan(r.x, r.z.sub(0.01));
        const uv = vec2(theta.div(Math.PI * 2).add(0.5), r.y.sub(0.64).div(0.8).clamp(0, 1));
        return texture(scans.body, uv).level(0).xyz.sub(0.5).mul(bodyMask);
      });
      const bodyMel = bodyPhys.x;
      const bodyBlood = bodyPhys.y;
      const bodySebum = bodyPhys.z;

      // Tangent frame on the canonical head cylinder for aligned facial normal maps.
      const headTanU = normalize(vec3(r.z.sub(0.03), float(0), r.x.negate()).add(vec3(1e-6, 0, 0)));
      const headTanV = vec3(0, -1, 0);
      const faceSlope = (sample: N) =>
        headTanU.mul(sample.x.sub(0.5).mul(2)).add(headTanV.mul(sample.y.sub(0.5).mul(2)));

      // Multi-scale real photographic skin micro-detail & facial pores.
      const fineBody = lay(scans.detail, 23);
      const broadBody = lay(scans.detail, 12.5, 0.85);
      const macro = lay(scans.tint, 9.5, 0, rs);
      const wide = lay(scans.tint, 3.6, 1.9, rs);

      // Blend photographic facial pores onto T-zone/face, body skin micro-relief elsewhere.
      const frontFace = faceMask
        .mul(smoothstep(1.05, 0.45, abs(headTheta)))
        .mul(smoothstep(1.48, 1.53, r.y))
        .toVar();
      const poreZone = frontFace
        .mul(faceSebum.mul(1.9).add(0.6).clamp(0.2, 1))
        .mul(lips.oneMinus())
        .toVar();
      const poreSlope = vec3(0).toVar();
      const poreCavity = float(0).toVar();
      If(poreZone.greaterThan(0), () => {
        const pores = lay(scans.pores, 20);
        poreSlope.assign(pores.slope);
        poreCavity.assign(pores.tone.z);
      });
      const bodyMicro = fineBody.slope.mul(0.62).add(broadBody.slope.mul(0.38)).toVar();
      const ageWeight = smoothstep(0.06, 1.0, look.age).pow(1.12).toVar();
      const faceAge = where3(faceMask.mul(ageWeight), () => face(scans.faceAge).xyz);
      const faceAnatSlope = faceSlope(faceFeat).mul(faceMask).mul(0.76);
      const faceWrinkleSlope = faceSlope(faceAge).mul(faceMask).mul(ageWeight).mul(0.95);
      const micro = mix(bodyMicro, poreSlope.mul(0.82).add(bodyMicro.mul(0.22)), poreZone)
        .add(faceAnatSlope)
        .add(faceWrinkleSlope)
        .toVar();

      const bodyCavity = fineBody.tone.z.mul(0.6).add(broadBody.tone.z.mul(0.4));
      const featCavity = faceFeat.z.sub(0.5).mul(faceMask).mul(0.82);
      const ageCavity = faceAge.z.sub(0.5).mul(faceMask).mul(ageWeight).mul(0.76);
      const cavity = mix(bodyCavity, poreCavity, poreZone.mul(0.85))
        .add(featCavity)
        .add(ageCavity)
        .clamp(0.08, 0.94)
        .toVar();

      const paTex = where3(paZone, () => {
        const uv = vec2(paDx.div(0.028).add(0.5), paDy.div(0.028).add(0.5)).clamp(0.01, 0.99);
        return texture(scans.areola, vec2(uv.x.mul(0.492).add(0.004), uv.y)).level(0).xyz;
      });
      const cleftMucosa = pudendalCleft.mul(float(0.35).add(spread01.mul(0.65))).toVar();
      const labiaShade = exp(sq(r.x.div(float(0.021).add(spread01.mul(0.006)))).negate()).mul(
        vulvaMask,
      );

      // Slow per-person biological variation: capillary pooling, dermal mottling, subtle veins, freckles, moles.
      const { slow } = mottle;
      const patch = patches(rs, mottle.broad).toVar();
      const flake = mx_fractal_noise_float(rs.mul(145).add(11), 2, 2, 0.5).toVar();
      const spots = (scale: number, size: number, offset: number) =>
        smoothstep(size, size * 0.3, mx_worley_noise_vec2(rs.mul(scale).add(offset)).x);
      const sunny = smoothstep(0.1, 0.5, slow.add(paint.w.mul(0.4)));
      const fewZone = sunny.mul(look.tone.mul(1.6).oneMinus().max(0)).toVar();
      const few = where(fewZone, () => spots(140, 0.032, 0).mul(fewZone));
      // Named freckles gather organically over the nose bridge, upper cheeks and shoulders.
      const freckleCluster = smoothstep(-0.18, 0.35, patch.add(slow.mul(0.45)));
      const freckleZone = max(
        paint.w.mul(smoothstep(1.52, 1.57, r.y).mul(0.7).add(0.3)),
        smoothstep(1.32, 1.41, r.y)
          .mul(smoothstep(1.5, 1.42, r.y))
          .mul(0.65),
      );
      const freckled = freckleZone
        .mul(freckleCluster)
        .mul(look.freckles)
        .mul(lips.oneMinus())
        .toVar();
      const freckly = where(freckled, () =>
        max(spots(220, 0.064, 5), spots(350, 0.052, 9).mul(0.68)).mul(freckled),
      );
      const moles = smoothstep(0.28, 0.33, mottle.mole).toVar();
      const mole = where(moles, () =>
        smoothstep(0.002, 0.0008, mx_worley_noise_vec2(rs.mul(27)).x).mul(moles),
      );
      // Subtle sun-aged lentigines on sun-exposed shoulders, forearms and hands for older people.
      const aged = smoothstep(0.35, 0.8, slow.add(paint.w.mul(0.45)))
        .mul(smoothstep(0.4, 1.0, look.age))
        .mul(paint.w)
        .mul(0.16)
        .toVar();
      const sunSpots = where(aged, () => spots(105, 0.044, 19).mul(aged));

      // Photorealistic macro areola & peri-areolar maps (areola.avif + areola-tint.avif)
      // sampled in per-person rotated bilateral breast-apex coordinates with exact tangent-space lighting.
      const bareChest = look.clothed.mul(look.topped).oneMinus();
      const nipDx = abs(r.x).sub(nipX);
      const nipDy = r.y.sub(nipY);
      const arRx = look.areolaRadius.mul(look.areolaContract).max(0.0085);
      const arRy = arRx.mul(0.94);
      const arSpan = arRx.mul(3.1); // full UV [0..1] spans 3.1 * areolaRadius (radius 1.55 * R)
      const arSpanY = arRy.mul(3.1);
      const nxNorm = nipDx.div(arSpan);
      const nyNorm = nipDy.div(arSpanY);
      const arCos = cos(look.nippleAngle).toVar();
      const arSin = sin(look.nippleAngle).toVar();
      const rotU = nxNorm.mul(arCos).sub(nyNorm.mul(arSin)).toVar();
      const rotV = nxNorm.mul(arSin).add(nyNorm.mul(arCos)).toVar();
      const nipFront = smoothstep(0.075, 0.12, r.z).mul(trunk);
      const insideArBox = smoothstep(0.49, 0.44, max(abs(rotU), abs(rotV)))
        .mul(nipFront)
        .mul(bareChest)
        .toVar();
      const areolaUv = vec2(rotU.add(0.5), rotV.add(0.5)).clamp(0.01, 0.99);
      const areolaPanel = (at: number) =>
        where3(
          insideArBox,
          () => texture(scans.areola, vec2(areolaUv.x.mul(0.492).add(at), areolaUv.y)).level(0).xyz,
        );
      const arNormTex = areolaPanel(0.004);
      const arTintTex = areolaPanel(0.504);

      const areola = arTintTex.x.mul(insideArBox).toVar();
      const areolaVasc = arTintTex.y.mul(insideArBox).toVar();
      const montMask = arTintTex.z.mul(insideArBox).mul(look.montgomery).toVar();
      const arCav = arNormTex.z.sub(0.5).mul(insideArBox);
      // Subtle physiological chest/neck vasocongestion flush during semi/aroused states.
      const arousalFlush = look.arousal
        .mul(
          max(
            smoothstep(1.16, 1.38, r.y)
              .mul(smoothstep(1.5, 1.38, r.y))
              .mul(smoothstep(0.04, 0.11, r.z))
              .mul(trunk),
            faceMask.mul(0.55),
          ),
        )
        .mul(0.14);

      // Anatomical joint & crease pigmentation (knees, elbows).
      const kneeJoint = exp(sq(r.y.sub(0.475).div(0.036)).negate())
        .mul(smoothstep(0.0, 0.05, r.z))
        .mul(smoothstep(0.06, 0.11, abs(r.x)));
      const elbowJoint = exp(
        sq(abs(r.x).sub(0.356))
          .add(sq(r.y.sub(1.187)))
          .div(0.0014)
          .negate(),
      ).mul(smoothstep(0.02, -0.02, r.z));
      const jointPigment = max(kneeJoint, elbowJoint).toVar();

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

      const melanin = look.tone
        .pow(1.35)
        .mul(2.75)
        .add(0.11)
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
        .add(faceBlood.mul(mix(1.35, 0.85, look.tone)))
        .add(bodyBlood.mul(mix(1.1, 0.65, look.tone)))
        .add(lips.mul(mix(0.3, 0.08, look.tone)))
        .add(areolaVasc.mul(areolaBloodGain))
        .add(arousalFlush)
        .add(cleftMucosa.mul(mix(0.48, 0.18, look.tone)))
        .add(labiaShade.mul(mix(0.16, 0.07, look.tone)))
        .add(paZone.mul(mix(0.16, 0.07, look.tone)))
        .add(paint.z.mul(0.14))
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
      const photo = macro.tone.mul(2).mul(mix(vec3(1), wide.tone.mul(2), 0.55));

      // Skin under brows, scalp, stubble and pubic hair: discrete follicles instead of flat paint.
      const side = abs(r.x);
      const along = side.sub(0.0118).div(0.0405).clamp(0, 1);
      const browLine = float(1.6215)
        .add(sin(along.mul(0.78).add(0.06).min(1).mul(Math.PI)).mul(0.0062))
        .sub(along.sub(0.68).max(0).mul(0.0131));
      const brow = exp(sq(r.y.sub(browLine).div(mix(0.0036, 0.0013, along))).negate())
        .mul(smoothstep(0.0095, 0.014, side))
        .mul(smoothstep(0.0545, 0.047, side))
        .mul(smoothstep(0.09, 0.1, r.z));
      const beard = beardArea(r).mul(lips.oneMinus());
      const shaved = beard.mul(look.female.oneMinus()).toVar();

      // Subtle feathered pubic skin root grounding directly beneath Marschner pubic strands (only when bare & unshaven).
      const pubTop = mix(float(0.862), float(0.848), look.femalePelvis).sub(
        sq(side.div(0.065)).mul(0.01),
      );
      const pubBot = mix(float(0.786), float(0.77), look.femalePelvis);
      const pubHalf = mix(float(0.022), float(0.056), smoothstep(pubBot, pubTop.sub(0.01), r.y));
      const pubClear = mix(
        smoothstep(0.017, 0.026, sqrt(sq(side).add(sq(r.y.sub(0.802))))),
        pudendalCleft.mul(0.95).oneMinus(),
        look.femalePelvis,
      );
      const pubArea = smoothstep(pubHalf.add(0.02), pubHalf.sub(0.022), side)
        .mul(smoothstep(pubBot.sub(0.008), pubBot.add(0.016), r.y))
        .mul(smoothstep(pubTop.add(0.022), pubTop.sub(0.024), r.y))
        .mul(smoothstep(0.045, 0.095, r.z))
        .mul(trunk)
        .mul(pubClear)
        .mul(look.pubicDensity)
        .mul(bareMask)
        .toVar();
      const follicle = where(max(shaved, pubArea), () =>
        max(
          smoothstep(0.26, 0.11, mx_worley_noise_vec2(r.mul(1450)).x),
          smoothstep(0.24, 0.1, mx_worley_noise_vec2(r.mul(2250).add(4.7)).x).mul(0.78),
        ),
      );
      const stubbleDots = shaved.mul(follicle).mul(look.stubble.mul(0.68).add(0.05)).toVar();
      const hairLuma = look.hair.dot(vec3(0.2126, 0.7152, 0.0722));
      const hairDarkness = smoothstep(0.32, 0.03, hairLuma);
      const subDermalShadow = shaved.mul(look.stubble.mul(0.15).add(0.02)).mul(hairDarkness);
      const pubRoot = pubArea.mul(follicle.mul(0.55).add(0.2)).mul(0.22);
      const covered = max(max(brow.mul(0.38), pubRoot), max(stubbleDots, rooted.mul(0.92)));

      const human = skinColour(melanin, blood, look.undertone);
      const grey = human.dot(vec3(0.3, 0.55, 0.15));
      const nonHuman = look.tint
        .mul(grey.mul(1.9))
        .mul(lips.mul(0.25).oneMinus())
        .mul(areola.mul(0.24).oneMinus())
        .mul(faceMel.mul(0.55).oneMinus().clamp(0.5, 1.2));
      const bare = mix(human, nonHuman, look.tinted)
        .mul(mix(vec3(0.025, 0.007, 0.006), vec3(1), smoothstep(0.02, 0.36, openness)))
        .mul(mix(vec3(1), photo, mix(0.76, 0.52, frontFace)))
        .mul(mix(vec3(1), vec3(0.84, 0.93, 1.0), veins.mul(thin).mul(mix(0.28, 0.42, look.age))))
        .mul(
          cavity
            .sub(0.5)
            .mul(0.46)
            .add(arCav.mul(0.62))
            .add(paTex.z.sub(0.5).mul(paZone).mul(0.55))
            .add(1),
        )
        .mul(mix(vec3(1), vec3(0.78, 0.8, 0.84), subDermalShadow))
        .mul(clothShadow.mul(-0.18).add(1))
        .toVar();
      const haired = mix(bare, look.hair.mul(0.82).add(bare.mul(0.08)), covered.clamp());

      // Nails, dorsal finger creases, and subtle palm flexion lines.
      const isHand = rest.w.greaterThan(0.5).select(1, 0);
      const curve = sq(finger.x);
      const nailEdge = max(
        abs(finger.x),
        abs(finger.y.add(curve.mul(finger.y.sign()).mul(0.28))),
      ).toVar();
      nail.assign(smoothstep(1.03, 0.96, nailEdge).mul(isHand));
      const fold = exp(sq(nailEdge.sub(1.06).div(0.09)).negate()).mul(isHand);
      const moon = smoothstep(-0.55, -0.78, finger.y.sub(curve.mul(0.25)));
      const freeEdge = smoothstep(0.8, 0.88, finger.y.add(curve.mul(0.12)));
      const nailTone = mix(
        mix(vec3(0.68, 0.38, 0.33), vec3(0.76, 0.58, 0.51), moon),
        vec3(0.83, 0.76, 0.67),
        freeEdge,
      ).mul(mix(1, 0.68, look.tone));
      const joint = (at: number, width: number) => exp(sq(finger.z.sub(at).div(width)).negate());
      const knuckleWrinkles = smoothstep(0.15, 0.7, abs(sin(finger.z.mul(44).add(patch.mul(2.4)))));
      const dorsalCrease = joint(1, 0.13)
        .add(joint(2, 0.12))
        .mul(knuckleWrinkles)
        .mul(finger.w.mul(0.5).add(0.5));
      const palmCrease = joint(1, 0.028).add(joint(2, 0.028)).mul(finger.w.mul(-0.5).add(0.5));
      const palm = paint.z.mul(isHand).toVar();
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

      // Normal perturbation: real photographic pores + facial anatomy + age wrinkles + high-res
      // tangent-space areola/Montgomery relief + cold goosebumps + radial perianal pleats.
      const stubbled = (offset: number) =>
        where(stubbleDots, () => stubbleDots.mul(mx_noise_float(r.mul(1600).add(offset))));
      const stubbleBump = vec3(stubbled(0), stubbled(9.1), float(0)).mul(0.45);

      // Exact tangent-space reconstruction for areola.avif (R=+dH/du, G=-dH/dv after flipY=true upload).
      const sideSign = r.x.greaterThanEqual(0).select(float(1), float(-1));
      const rawTanU = vec3(sideSign, float(0), float(0));
      const arTanU = normalize(rawTanU.sub(n0.mul(dot(rawTanU, n0))).add(vec3(1e-6, 0, 0)));
      const rawTanV = vec3(0, 1, 0);
      const arTanV = normalize(rawTanV.sub(n0.mul(dot(rawTanV, n0))).add(vec3(0, 1e-6, 0)));
      const arGu = arNormTex.x.sub(0.5).mul(2);
      const arGv = float(0.5).sub(arNormTex.y).mul(2);
      // Inverse-rotate map gradient from rotated UV space back to chest (nipDx, nipDy) axes.
      const arDx = arGu.mul(arCos).add(arGv.mul(arSin));
      const arDy = arGv.mul(arCos).sub(arGu.mul(arSin));
      const areolaIntensity = insideArBox.mul(
        float(0.62)
          .add(look.montgomery.mul(0.55))
          .add(look.cold.mul(0.58))
          .add(look.arousal.mul(0.25)),
      );
      const areolaBump = arTanU.mul(arDx).add(arTanV.mul(arDy)).mul(areolaIntensity).mul(1.18);

      // Radial perianal micro-pleating normal perturbation inside posterior cleft.
      // paUv maps (+x -> +u, +y -> +v = -iy after flipY upload), so negate G along +y.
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
      const paBump = paTanX
        .mul(paTex.x.sub(0.5).mul(2))
        .add(paTanY.mul(float(0.5).sub(paTex.y).mul(2)))
        .mul(paZone)
        .mul(0.78);

      // Subtle cold thermoregulatory goosebumps (cutis anserina) on exposed arms, chest & thighs.
      const gooseZone = bareMask
        .mul(faceMask.oneMinus())
        .mul(lips.oneMinus())
        .mul(look.cold)
        .mul(0.28)
        .toVar();
      const goose = where(gooseZone, () =>
        smoothstep(0.32, 0.08, mx_worley_noise_vec2(r.mul(360)).x).mul(gooseZone),
      );
      const raised = (offset: number) =>
        where(goose, () => mx_noise_float(r.mul(420).add(offset)).mul(goose));
      const gooseBump = vec3(raised(0), raised(7.3), float(0));

      skinBump.assign(
        micro
          .mul(mix(1, 0.76, lips))
          .mul(insideArBox.mul(0.45).oneMinus())
          .mul(look.age.mul(0.22).add(0.95))
          .add(areolaBump)
          .add(paBump)
          .add(gooseBump)
          .add(stubbleBump)
          .mul(0.55),
      );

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
          .sub(lips.mul(mix(0.055, 0.095, look.female)))
          .add(areola.mul(0.048))
          .sub(montMask.mul(0.095))
          .sub(cleftMucosa.mul(0.09))
          .add(jointPigment.mul(0.06)),
      );
      const lipCoat = lips.mul(mix(0.06, 0.13, look.female));
      skinCoat.assign(
        float(0.065)
          .add(faceSebum.max(0).mul(0.16))
          .add(bodySebum.max(0).mul(0.06))
          .add(montMask.mul(0.08))
          .add(lipCoat)
          .add(cleftMucosa.mul(0.1))
          .mul(look.tone.mul(0.35).oneMinus()),
      );
    });

    // Photorealistic knit athletic shorts/top and 2x2 ribbed cotton crew socks (shown when clothed = 1).
    const fabricSlope = vec3(0).toVar();
    If(cover.greaterThan(0), () => {
      const knitCav = float(0).toVar();
      const knitSlope = vec3(0).toVar();
      If(worn.socks.lessThan(1), () => {
        const weaving = lay(scans.cloth, 15.5);
        const heather = lay(scans.cloth, 5.2, 0.45);
        const ribbed = worn.ribbed.toVar();
        const ribCav = float(0).toVar();
        const ribSlope = vec3(0).toVar();
        If(ribbed.greaterThan(0), () => {
          const band = lay(scans.socks, 36);
          ribCav.assign(band.tone.z);
          ribSlope.assign(band.slope);
        });
        const jerseyCav = weaving.tone.z.mul(0.72).add(heather.tone.z.mul(0.28));
        knitCav.assign(mix(jerseyCav, ribCav, ribbed.mul(worn.socks.oneMinus())));
        knitSlope.assign(
          mix(weaving.slope.mul(0.85).add(heather.slope.mul(0.25)), ribSlope.mul(1.15), ribbed),
        );
      });

      const sockCavity = float(0).toVar();
      const sockSlope = vec3(0).toVar();
      If(worn.socks.greaterThan(0), () => {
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

      const clothCav = mix(knitCav, sockCavity, worn.socks);
      const kitBase = vec3(0.04, 0.044, 0.052).mul(mix(float(1), float(0.9), worn.ribbed));
      const sockBase = vec3(0.51, 0.505, 0.495);
      const cloth = mix(kitBase, sockBase, worn.socks)
        .mul(
          clothCav
            .sub(0.5)
            .mul(mix(1.05, 0.78, worn.socks))
            .add(1),
        )
        .mul(worn.edge.mul(-0.18).add(1))
        .mul(worn.seam.mul(-0.2).add(1));
      colour.assign(mix(colour, cloth, cover));
      fabricSlope.assign(mix(knitSlope.mul(0.75), sockSlope.mul(0.85), worn.socks));
    });

    const bump = mix(skinBump, fabricSlope, cover).mul(nail.mul(0.92).oneMinus()).toVar();
    settled.normal.assign(
      transformNormalToView(normalize(n0.sub(bump.sub(n0.mul(dot(n0, bump)))))),
    );
    const clothRough = mix(float(0.86), float(0.92), worn.socks).sub(worn.seam.mul(0.08));
    settled.roughness.assign(
      mix(skinRough, clothRough, cover)
        .mul(mix(1, 0.36, nail))
        .add(rooted.mul(0.32))
        .clamp(0.18, 0.98),
    );
    settled.specular.assign(
      smoothstep(0.05, 0.5, openness)
        .mul(mix(float(0.5).sub(look.tone.mul(0.15)), mix(0.24, 0.14, worn.socks), cover))
        .mul(rooted.mul(0.8).oneMinus()),
    );
    settled.coat.assign(
      smoothstep(0.1, 0.5, openness)
        .mul(mix(mix(skinCoat, float(0.55), nail), 0, cover))
        .mul(rooted.oneMinus()),
    );
    settled.coatRoughness.assign(mix(float(0.3), float(0.14), nail));
    const skinSheen = vec3(0.045).mul(look.tone.mul(0.35).oneMinus()).mul(nail.oneMinus());
    const clothSheen = mix(vec3(0.08, 0.085, 0.095), vec3(0.18, 0.18, 0.175), worn.socks);
    settled.sheen.assign(mix(skinSheen, clothSheen, cover).mul(smoothstep(0.08, 0.45, openness)));
    settled.sheenRoughness.assign(mix(float(0.64), mix(0.7, 0.82, worn.socks), cover));
    settled.spread.assign(
      mix(float(1).mul(nail.mul(0.75).oneMinus()).mul(rooted.mul(0.7).oneMinus()), 0.08, cover),
    );
    settled.cavity.assign(openness.pow(1.5));
    return colour;
  });
  return material;
}

/**
 * Shared physical skin & SSSSS material for sculpted attached meshes (bare 5-toe feet,
 * bilateral high-poly 3D nipples, and male/female external pelvic anatomy), using identical
 * optical melanin/blood/micro-detail response so junctions blend invisibly with the body.
 */
export function attachedSkinMaterial(
  look: Look,
  scans: Scans,
  kind: "foot" | "pelvis" | "nipple",
): THREE.Material {
  const material = new THREE.MeshPhysicalNodeMaterial();
  settle(material, () => {
    const rest = varying(attribute("rest", "vec4"), "vAttachRest");
    const anat = varying(attribute("anat", "vec4"), "vAttachAnat");
    const r = rest.xyz;
    const n0 = normalize(varying(attribute("normal", "vec3"), "vAttachNormal"));
    const rs = personal(r, look);
    const across = dFdx(r).toVar();
    const down = dFdy(r).toVar();
    const lay = laying(n0, { rest, across, down });
    const fineBody = lay(scans.detail, 23);
    const broadBody = lay(scans.detail, 12.5, 0.85);
    const macro = lay(scans.tint, 9.5, 0, rs);
    const wide = lay(scans.tint, 3.6, 1.9, rs);

    const micro = fineBody.slope.mul(0.62).add(broadBody.slope.mul(0.38)).toVar();
    const cavity = fineBody.tone.z
      .mul(0.6)
      .add(broadBody.tone.z.mul(0.4))
      .clamp(0.12, 0.92)
      .toVar();
    const openness = anat.w.clamp(0.05, 1).toVar();

    const slow = mx_fractal_noise_float(rs.mul(7), 3, 2.1, 0.55).toVar();
    const patch = mx_fractal_noise_float(rs.mul(31).add(3), 3, 2, 0.6).toVar();
    const flake = mx_fractal_noise_float(rs.mul(145).add(11), 2, 2, 0.5).toVar();
    const photo = macro.tone.mul(2).mul(mix(vec3(1), wide.tone.mul(2), 0.55));

    const isPelvis = kind === "pelvis";
    const isNipple = kind === "nipple";
    const anat2 =
      isPelvis || isNipple ? varying(attribute("anat2", "vec4"), "vAttachAnat2") : vec4(0, 0, 0, 0);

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
      // High-poly 3D nipple papilla sampling 2-panel areola.avif directly in local apex UV.
      const arUv = anat.xy.clamp(0.01, 0.99);
      const papF = anat.z;
      const arNorm = texture(scans.areola, vec2(arUv.x.mul(0.492).add(0.004), arUv.y));
      const arTint = texture(scans.areola, vec2(arUv.x.mul(0.492).add(0.504), arUv.y));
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
      const tang = varying(attribute("tangent", "vec4"), "vAttachTangent");
      const tanU = normalize(tang.xyz.sub(n0.mul(dot(tang.xyz, n0))).add(vec3(1e-6, 0, 0)));
      const hand = tang.w.greaterThanEqual(0).select(float(1), float(-1));
      const tanV = normalize(
        cross(n0, tanU)
          .mul(hand)
          .add(vec3(0, 1e-6, 0)),
      );
      const papRipple = mx_noise_float(r.mul(620)).mul(crinkle).mul(0.32);
      extraBump = tanU
        .mul(arNorm.x.sub(0.5).mul(2).add(papRipple))
        .add(tanV.mul(float(0.5).sub(arNorm.y).mul(2).sub(papRipple)))
        .mul(float(0.95).add(crinkle.mul(0.55)))
        .mul(1.25);
      mucosa = papF.mul(float(0.14).add(look.arousal.mul(0.18)));
      glansLike = papF.mul(float(0.18).add(erect.mul(0.12)));
    } else if (isPelvis) {
      // High-poly sculpted male & female external pelvic anatomy sampling seamless intimate.avif.
      glansLike = anat.x;
      const pig = anat.y;
      rugaeAmt = anat.z;
      veinTint = anat2.x;
      mucosa = anat2.y;
      arousalFlush = anat2.z;
      const scarLine = anat2.w;

      const intTex = texture(scans.intimate, uvNode());
      extraCavity = intTex.z
        .sub(0.5)
        .mul(mix(float(0.55), float(0.14), mucosa).add(rugaeAmt.mul(0.45)));

      // Exact UV-derived tangent frame preserving tube orientation, handedness, and flipY green sign (+dH/dv = 1 - 2G).
      const tang = varying(attribute("tangent", "vec4"), "vAttachTangent");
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
      const curve = sq(anat.x);
      const nailEdge = max(
        abs(anat.x),
        abs(anat.y.add(curve.mul(anat.y.sign()).mul(0.24))),
      ).toVar();
      const nailMask = smoothstep(0.5, 0.85, anat.z);
      nail = smoothstep(1.03, 0.96, nailEdge).mul(nailMask).toVar();
      const fold = exp(sq(nailEdge.sub(1.06).div(0.09)).negate()).mul(nailMask);
      const moon = smoothstep(-0.55, -0.78, anat.y.sub(curve.mul(0.22)));
      const freeEdge = smoothstep(0.78, 0.88, anat.y.add(curve.mul(0.12)));
      const nailTone = mix(
        mix(vec3(0.68, 0.39, 0.34), vec3(0.76, 0.59, 0.52), moon),
        vec3(0.8, 0.73, 0.65),
        freeEdge.mul(0.72),
      ).mul(mix(1, 0.52, look.tone));
      const folded = mix(vec3(1), vec3(0.7, 0.53, 0.48), fold.mul(0.75).clamp());
      colour = mix(bare.mul(folded), nailTone, nail).toVar();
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

/** Where a beard grows, from 0 to 1. */
function beardArea(r: N): N {
  const side = abs(r.x);
  const jaw = r.y.sub(r.z.sub(0.1).negate().max(0).mul(0.6)).sub(1.466);
  return smoothstep(-0.006, 0.026, jaw)
    .mul(smoothstep(1.552, 1.528, r.y.sub(side.mul(0.12))))
    .mul(smoothstep(0.015, 0.055, r.z));
}
