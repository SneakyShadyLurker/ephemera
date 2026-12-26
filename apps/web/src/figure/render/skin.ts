import * as THREE from "three/webgpu";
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
import { type N, tsl, type Uniform } from "./nodes.ts";
import type { Relief, Surface, Weave } from "./surface.ts";

const {
  abs,
  atan,
  attribute,
  cos,
  cross,
  dot,
  exp,
  float,
  Fn,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  mx_worley_noise_vec2,
  normalize,
  sin,
  smoothstep,
  sqrt,
  storage,
  texture,
  transformNormalToView,
  uv: uvNode,
  varying,
  vec2,
  vec3,
  vec4,
  vertexIndex,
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
  /** Stable per-person offset so freckles, moles, veins and mottling are unique to each person. */
  seed: Uniform<THREE.Vector3>;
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

/** Static AVIF scan images stay decoded in tab memory so revisiting a figure skips network + decode. */
const decodedImages = new Map<string, Promise<HTMLImageElement>>();

function loadDecodedImage(url: string): Promise<HTMLImageElement> {
  const existing = decodedImages.get(url);
  if (existing !== undefined) return existing;
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      if (typeof img.decode === "function") {
        void img.decode().then(
          () => resolve(img),
          () => resolve(img),
        );
      } else {
        resolve(img);
      }
    };
    img.onerror = () => {
      decodedImages.delete(url);
      reject(new Error(`Failed to load skin scan ${url}`));
    };
    img.src = url;
  });
  decodedImages.set(url, promise);
  return promise;
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export async function loadScans(signal: AbortSignal): Promise<Scans> {
  const load = async (
    url: string,
    wrapS: THREE.Wrapping,
    wrapT: THREE.Wrapping = wrapS,
    mipmaps = true,
  ) => {
    const img = await withAbort(loadDecodedImage(url), signal);
    const map = new THREE.Texture(img);
    map.wrapS = wrapS;
    map.wrapT = wrapT;
    map.anisotropy = mipmaps ? 8 : 1;
    if (!mipmaps) {
      map.generateMipmaps = false;
      map.minFilter = THREE.LinearFilter;
    }
    map.colorSpace = THREE.NoColorSpace;
    map.needsUpdate = true;
    return map;
  };
  const [detail, pores, tint, cloth, socks, face, faceAge, body, areola, intimate, iris] =
    await Promise.all([
      load(detailUrl, THREE.RepeatWrapping),
      load(poresUrl, THREE.RepeatWrapping),
      load(tintUrl, THREE.RepeatWrapping),
      load(clothUrl, THREE.RepeatWrapping),
      load(socksUrl, THREE.RepeatWrapping),
      load(faceUrl, THREE.ClampToEdgeWrapping),
      load(faceAgeUrl, THREE.ClampToEdgeWrapping),
      // Disable mipmaps on cylindrical body.avif so the +/-PI atan2 wrap on the back midline has zero mip seam.
      load(bodyUrl, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping, false),
      // Disable mipmaps on the 2-panel areola atlas so neutral (0.5) and zero (0) panel borders never cross-bleed.
      load(areolaUrl, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping, false),
      load(intimateUrl, THREE.RepeatWrapping),
      load(irisUrl, THREE.ClampToEdgeWrapping),
    ]);
  signal.throwIfAborted();
  if (
    !detail ||
    !pores ||
    !tint ||
    !cloth ||
    !socks ||
    !face ||
    !faceAge ||
    !body ||
    !areola ||
    !intimate ||
    !iris
  ) {
    throw new Error("A skin scan is missing");
  }
  return {
    detail,
    pores,
    tint,
    cloth,
    socks,
    face,
    faceAge,
    body,
    areola,
    intimate,
    iris,
  };
}

/** WGSL-safe square (avoids pow on negative bases per WGSL §17.5.46). */
const sq = (v: N): N => v.mul(v);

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

type Planes = readonly [N, N, N];

/** Shared triplanar sampler & flipY-aligned normal slope decoder used across body and attached anatomy. */
function triplanarHelpers(flat: N, defaultPos: N) {
  const weight = Fn(() => {
    const w = abs(normalize(flat)).pow(vec3(5));
    return w.div(w.x.add(w.y).add(w.z));
  })().toVar();
  const planes = (map: THREE.Texture, scale: number, turn = 0, pos: N = defaultPos): Planes => {
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const at = (p: N) =>
      texture(map, vec2(p.x.mul(c).sub(p.y.mul(s)), p.x.mul(s).add(p.y.mul(c))).mul(scale));
    return [at(pos.zy), at(pos.xz), at(pos.xy)];
  };
  const blend = (p: Planes, pick: (v: N) => N) =>
    pick(p[0]).mul(weight.x).add(pick(p[1]).mul(weight.y)).add(pick(p[2]).mul(weight.z));
  const slope = (p: Planes, turn = 0) => {
    const c = Math.cos(turn);
    const k = Math.sin(turn);
    const lean = (v: N) => {
      // TextureLoader uploads with flipY=true (increasing V goes up the source image),
      // while the skin/pore/cloth/socks maps encode downward dH/dy in green; negate G to match +V.
      const q = vec2(v.x.sub(0.5).mul(2), float(0.5).sub(v.y).mul(2));
      return vec2(q.x.mul(c).add(q.y.mul(k)), q.y.mul(c).sub(q.x.mul(k)));
    };
    const [a, b, e] = [lean(p[0]), lean(p[1]), lean(p[2])];
    return vec3(0, a.y, a.x)
      .mul(weight.x)
      .add(vec3(b.x, 0, b.y).mul(weight.y))
      .add(vec3(e.x, e.y, 0).mul(weight.z));
  };
  return { planes, blend, slope };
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

export function skinMaterial(
  weave: Weave,
  surface: Surface,
  look: Look,
  scans: Scans,
): THREE.Material {
  const read = (attributeBuf: THREE.StorageBufferAttribute, name: string) =>
    varying(storage(attributeBuf, "vec4").toReadOnly().element(vertexIndex), name);
  const material = new THREE.MeshPhysicalNodeMaterial();
  const rest = read(weave.rest, "vRest");
  const r = rest.xyz;
  const paint = read(weave.paint, "vPaint");
  const finger = read(weave.finger, "vFinger");
  const flat = read(weave.restNormal, "vRestNormal").xyz;
  const traits = read(surface.traits, "vTraits");
  const n0 = normalize(read(surface.normal, "vNormalObject").xyz);

  // Per-person spatial offset for organic non-anatomical variation (moles, freckles, mottling, veins).
  const rs = r.add(look.seed.mul(0.11));
  const { planes, blend, slope } = triplanarHelpers(flat, r);
  const bareMask = look.clothed.oneMinus().toVar();

  // Canonical cylindrical head projection matching 2-panel face.avif (left: physiology, right: detail) + face-age.avif.
  const headTheta = atan(r.x, r.z.sub(0.03));
  const faceUv = vec2(headTheta.div(4.0).add(0.5), r.y.sub(1.37).div(0.34)).clamp(0, 1);
  const faceMask = smoothstep(1.375, 1.41, r.y)
    .mul(smoothstep(1.98, 1.72, abs(headTheta)))
    .mul(smoothstep(0.5, 0.2, rest.w))
    .toVar();
  const facePhys = texture(scans.face, vec2(faceUv.x.mul(0.496).add(0.002), faceUv.y));
  const faceMel = facePhys.x.sub(0.5).mul(faceMask).toVar();
  const faceBlood = facePhys.y.sub(0.5).mul(faceMask).toVar();
  const faceSebum = facePhys.z.sub(0.5).mul(faceMask).toVar();
  const faceFeat = texture(scans.face, vec2(faceUv.x.mul(0.496).add(0.502), faceUv.y));
  const faceAge = texture(scans.faceAge, faceUv);

  // Canonical cylindrical torso & pelvis physiology map (body.avif, seamless wrap across back midline).
  const bodyTheta = atan(r.x, r.z.sub(0.01));
  const bodyUv = vec2(bodyTheta.div(Math.PI * 2).add(0.5), r.y.sub(0.64).div(0.8).clamp(0, 1));
  const bodyMask = smoothstep(0.64, 0.7, r.y)
    .mul(smoothstep(1.44, 1.38, r.y))
    .mul(smoothstep(0.55, 0.45, rest.w))
    .toVar();
  const bodyPhys = texture(scans.body, bodyUv);
  const bodyMel = bodyPhys.x.sub(0.5).mul(bodyMask).toVar();
  const bodyBlood = bodyPhys.y.sub(0.5).mul(bodyMask).toVar();
  const bodySebum = bodyPhys.z.sub(0.5).mul(bodyMask).toVar();

  // Tangent frame on the canonical head cylinder for aligned facial normal maps.
  const headTanU = normalize(vec3(r.z.sub(0.03), float(0), r.x.negate()).add(vec3(1e-6, 0, 0)));
  const headTanV = vec3(0, -1, 0);
  const faceSlope = (sample: N) =>
    headTanU.mul(sample.x.sub(0.5).mul(2)).add(headTanV.mul(sample.y.sub(0.5).mul(2)));

  const worn = garment(rest, look.topped);
  const cover = worn.cover.mul(look.clothed).toVar();
  const clothShadow = worn.shadow.mul(look.clothed);
  const lips = smoothstep(0.28, 0.72, paint.x).toVar();

  // Multi-scale real photographic skin micro-detail & facial pores.
  const fineBody = planes(scans.detail, 23);
  const broadBody = planes(scans.detail, 12.5, 0.85);
  const facialPores = planes(scans.pores, 20);
  const macro = planes(scans.tint, 9.5, 0, rs);
  const wide = planes(scans.tint, 3.6, 1.9, rs);
  const weaving = planes(scans.cloth, 15.5);
  const heatherMacro = planes(scans.cloth, 5.2, 0.45);
  const ribBand = planes(scans.socks, 36);

  // Cylindrical sock UV centered on each canonical ankle axis so 2x2 vertical ribs wrap evenly 360°.
  const legCenterX = r.x.sign().mul(0.168);
  const legCenterZ = float(-0.05);
  const legAngle = atan(r.x.sub(legCenterX), r.z.sub(legCenterZ));
  const sockUv = vec2(legAngle.div(Math.PI * 2).mul(3.0), r.y.mul(8.5));
  const sockRibTex = texture(scans.socks, sockUv);
  const sockFootTex = planes(scans.cloth, 34);
  const sockTanU = normalize(
    vec3(r.z.sub(legCenterZ), float(0), legCenterX.sub(r.x)).add(vec3(1e-6, 0, 0)),
  );
  const sockRibSlope = sockTanU
    .mul(sockRibTex.x.sub(0.5).mul(2))
    .add(vec3(0, -1, 0).mul(sockRibTex.y.sub(0.5).mul(2)));
  const sockFootBlend = smoothstep(0.055, 0.09, r.y);
  const sockSlope = mix(slope(sockFootTex), sockRibSlope, sockFootBlend);
  const sockCavity = mix(
    blend(sockFootTex, (v) => v.z),
    sockRibTex.z,
    sockFootBlend,
  );

  // Blend photographic facial pores onto T-zone/face, body skin micro-relief elsewhere.
  const frontFace = faceMask
    .mul(smoothstep(1.05, 0.45, abs(headTheta)))
    .mul(smoothstep(1.48, 1.53, r.y));
  const poreZone = frontFace.mul(faceSebum.mul(1.9).add(0.6).clamp(0.2, 1)).mul(lips.oneMinus());
  const bodyMicro = slope(fineBody).mul(0.62).add(slope(broadBody, 0.85).mul(0.38));
  const facePoreSlope = slope(facialPores);
  const ageWeight = smoothstep(0.06, 1.0, look.age).pow(1.12).toVar();
  const faceAnatSlope = faceSlope(faceFeat).mul(faceMask).mul(0.76);
  const faceWrinkleSlope = faceSlope(faceAge).mul(faceMask).mul(ageWeight).mul(0.95);
  const micro = mix(bodyMicro, facePoreSlope.mul(0.82).add(bodyMicro.mul(0.22)), poreZone)
    .add(faceAnatSlope)
    .add(faceWrinkleSlope)
    .toVar();

  const bodyCavity = blend(fineBody, (v) => v.z)
    .mul(0.6)
    .add(blend(broadBody, (v) => v.z).mul(0.4));
  const poreCavity = blend(facialPores, (v) => v.z);
  const featCavity = faceFeat.z.sub(0.5).mul(faceMask).mul(0.82);
  const ageCavity = faceAge.z.sub(0.5).mul(faceMask).mul(ageWeight).mul(0.76);
  const cavity = mix(bodyCavity, poreCavity, poreZone.mul(0.85))
    .add(featCavity)
    .add(ageCavity)
    .clamp(0.08, 0.94)
    .toVar();

  // Bare anatomical occlusion deepening in intergluteal fold, perianal cleft and inframammary crease.
  const trunk = smoothstep(0.55, 0.45, rest.w);
  const cleftOcc = exp(sq(r.x.div(0.015)).negate())
    .mul(smoothstep(0.735, 0.77, r.y))
    .mul(smoothstep(0.935, 0.89, r.y))
    .mul(smoothstep(-0.015, -0.055, r.z))
    .mul(trunk)
    .mul(bareMask);
  // Subtle anatomical perianal rosette tucked inside the recessed lower intergluteal cleft (both sexes).
  // Reuses the already-bound radial areola normal/cavity panel so skinMaterial stays within the 16-texture WebGPU limit.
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
  const paUv = vec2(paDx.div(0.028).add(0.5), paDy.div(0.028).add(0.5)).clamp(0.01, 0.99);
  const paTex = texture(scans.areola, vec2(paUv.x.mul(0.492).add(0.004), paUv.y));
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
  const cleftMucosa = pudendalCleft.mul(float(0.35).add(spread01.mul(0.65)));
  const labiaShade = exp(sq(r.x.div(float(0.021).add(spread01.mul(0.006)))).negate()).mul(
    vulvaMask,
  );
  const isLeftBreast = r.x.greaterThanEqual(0);
  const nipX = isLeftBreast.select(look.nipples.x, look.nipples.z);
  const nipY = isLeftBreast.select(look.nipples.y, look.nipples.w);
  const inframammary = smoothstep(0.001, 0.012, traits.z)
    .mul(smoothstep(0.026, 0.006, traits.z))
    .mul(smoothstep(nipY.sub(0.024), nipY.sub(0.068), r.y))
    .mul(smoothstep(0.05, 0.1, r.z))
    .mul(trunk)
    .mul(look.bust)
    .mul(bareMask);

  const openness = traits.w
    .mul(cleftOcc.mul(0.52).oneMinus())
    .mul(paCore.mul(0.62).oneMinus())
    .mul(pudendalCleft.mul(0.62).oneMinus())
    .mul(inframammary.mul(look.breastFold.mul(0.28).clamp(0.18, 0.44)).oneMinus())
    .clamp(0.02, 1)
    .toVar();

  // Slow per-person biological variation: capillary pooling, dermal mottling, subtle veins, freckles, moles.
  const slow = mx_fractal_noise_float(rs.mul(7), 3, 2.1, 0.55).toVar();
  const patch = mx_fractal_noise_float(rs.mul(31).add(3), 3, 2, 0.6).toVar();
  const flake = mx_fractal_noise_float(rs.mul(145).add(11), 2, 2, 0.5).toVar();
  const veins = Fn(() => {
    const drift = vec3(
      mx_noise_float(rs.mul(9)),
      mx_noise_float(rs.mul(9).add(20)),
      mx_noise_float(rs.mul(9).add(40)),
    );
    const p = rs.add(drift.mul(0.03));
    return smoothstep(0.042, 0, abs(mx_noise_float(p.mul(vec3(15, 7, 15))))).mul(
      smoothstep(-0.1, 0.35, mx_noise_float(rs.mul(5).add(9))),
    );
  })().toVar();
  const cell = mx_worley_noise_vec2(rs.mul(27)).toVar();
  const spots = (scale: number, size: number, offset: number) =>
    smoothstep(size, size * 0.3, mx_worley_noise_vec2(rs.mul(scale).add(offset)).x);
  const sunny = smoothstep(0.1, 0.5, slow.add(paint.w.mul(0.4)));
  const few = spots(140, 0.032, 0).mul(sunny).mul(look.tone.mul(1.6).oneMinus().max(0));
  // Named freckles gather organically over the nose bridge, upper cheeks and shoulders.
  const freckleCluster = smoothstep(-0.18, 0.35, patch.add(slow.mul(0.45)));
  const freckleZone = max(
    paint.w.mul(smoothstep(1.52, 1.57, r.y).mul(0.7).add(0.3)),
    smoothstep(1.32, 1.41, r.y)
      .mul(smoothstep(1.5, 1.42, r.y))
      .mul(0.65),
  );
  const freckly = freckleZone
    .mul(freckleCluster)
    .mul(max(spots(220, 0.064, 5), spots(350, 0.052, 9).mul(0.68)))
    .mul(look.freckles)
    .mul(lips.oneMinus());
  const mole = smoothstep(0.002, 0.0008, cell.x).mul(
    smoothstep(0.28, 0.33, mx_noise_float(rs.mul(8.5).add(31))),
  );
  // Subtle sun-aged lentigines on sun-exposed shoulders, forearms and hands for older people.
  const sunSpots = spots(105, 0.044, 19)
    .mul(smoothstep(0.35, 0.8, slow.add(paint.w.mul(0.45))))
    .mul(smoothstep(0.4, 1.0, look.age))
    .mul(paint.w)
    .mul(0.16);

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
  const arCos = cos(look.nippleAngle);
  const arSin = sin(look.nippleAngle);
  const rotU = nxNorm.mul(arCos).sub(nyNorm.mul(arSin));
  const rotV = nxNorm.mul(arSin).add(nyNorm.mul(arCos));
  const areolaUv = vec2(rotU.add(0.5), rotV.add(0.5)).clamp(0.01, 0.99);
  const nipFront = smoothstep(0.075, 0.12, r.z).mul(trunk);
  const insideArBox = smoothstep(0.49, 0.44, max(abs(rotU), abs(rotV)))
    .mul(nipFront)
    .mul(bareChest)
    .toVar();
  const arNormTex = texture(scans.areola, vec2(areolaUv.x.mul(0.492).add(0.004), areolaUv.y));
  const arTintTex = texture(scans.areola, vec2(areolaUv.x.mul(0.492).add(0.504), areolaUv.y));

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
  const jointPigment = max(kneeJoint, elbowJoint);

  // Two-pigment physical melanin & haemoglobin model calibrated per skin tone & phenotype.
  const lipMelShift = lips.mul(mix(float(-0.22), float(0.18), smoothstep(0.15, 0.85, look.tone)));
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
  const breastSkin = smoothstep(0.008, 0.032, traits.z).mul(look.tone.mul(1.4).oneMinus().max(0));
  const thin = max(smoothstep(16, 4, traits.x), breastSkin.mul(0.65));
  const photo = blend(macro, (v) => v.xyz)
    .mul(2)
    .mul(mix(vec3(1), blend(wide, (v) => v.xyz).mul(2), 0.55));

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
  const beard = beardArea(r).mul(lips.oneMinus()).toVar();
  const f1 = smoothstep(0.26, 0.11, mx_worley_noise_vec2(r.mul(1450)).x);
  const f2 = smoothstep(0.24, 0.1, mx_worley_noise_vec2(r.mul(2250).add(4.7)).x);
  const follicle = max(f1, f2.mul(0.78));
  const shaved = beard.mul(look.female.oneMinus()).toVar();
  const stubbleDots = shaved.mul(follicle).mul(look.stubble.mul(0.68).add(0.05));
  const hairLuma = look.hair.dot(vec3(0.2126, 0.7152, 0.0722));
  const hairDarkness = smoothstep(0.32, 0.03, hairLuma);
  const subDermalShadow = shaved.mul(look.stubble.mul(0.15).add(0.02)).mul(hairDarkness);
  const rooted = smoothstep(-0.001, 0.009, insideHair(r))
    .mul(look.scalp)
    .mul(smoothstep(1.5, 1.52, r.y));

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
    .mul(bareMask);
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
    .mul(clothShadow.mul(-0.18).add(1));
  const haired = mix(bare, look.hair.mul(0.82).add(bare.mul(0.08)), covered.clamp()).toVar();

  // Nails, dorsal finger creases, and subtle palm flexion lines.
  const isHand = rest.w.greaterThan(0.5).select(1, 0);
  const curve = sq(finger.x);
  const nailEdge = max(
    abs(finger.x),
    abs(finger.y.add(curve.mul(finger.y.sign()).mul(0.28))),
  ).toVar();
  const nail = smoothstep(1.03, 0.96, nailEdge).mul(isHand).toVar();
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
  const palmNoise = smoothstep(
    0.06,
    0,
    abs(mx_noise_float(r.mul(vec3(28, 42, 28)).add(vec3(1.2, 0.5, 2.1)))),
  )
    .mul(paint.z)
    .mul(isHand);
  const crease = dorsalCrease.add(palmCrease).add(palmNoise.mul(0.45));
  const folded = mix(vec3(1), vec3(0.7, 0.53, 0.48), fold.mul(0.78).add(crease.mul(0.28)).clamp());
  const skin = mix(haired.mul(folded), nailTone, nail);

  // Photorealistic knit athletic shorts/top and 2x2 ribbed cotton crew socks (shown when clothed = 1).
  const jerseyCav = blend(weaving, (v) => v.z)
    .mul(0.72)
    .add(blend(heatherMacro, (v) => v.z).mul(0.28));
  const bandCav = blend(ribBand, (v) => v.z);
  const knitCav = mix(jerseyCav, bandCav, worn.ribbed.mul(worn.socks.oneMinus()));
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
  const colour = mix(skin, cloth, cover).toVar();

  // Normal perturbation: real photographic pores + facial anatomy + age wrinkles + high-res
  // tangent-space areola/Montgomery relief + cold goosebumps + radial perianal pleats + knit fabric.
  const stubbleBump = vec3(
    stubbleDots.mul(mx_noise_float(r.mul(1600))),
    stubbleDots.mul(mx_noise_float(r.mul(1600).add(9.1))),
    float(0),
  ).mul(0.45);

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
    float(0.62).add(look.montgomery.mul(0.55)).add(look.cold.mul(0.58)).add(look.arousal.mul(0.25)),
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
  const gooseZone = bareMask.mul(faceMask.oneMinus()).mul(lips.oneMinus()).mul(look.cold);
  const gooseW = mx_worley_noise_vec2(r.mul(360)).x;
  const gooseBump = vec3(
    mx_noise_float(r.mul(420)).mul(smoothstep(0.32, 0.08, gooseW)),
    mx_noise_float(r.mul(420).add(7.3)).mul(smoothstep(0.32, 0.08, gooseW)),
    float(0),
  ).mul(gooseZone.mul(0.28));

  const skinBump = micro
    .mul(mix(1, 0.76, lips))
    .mul(insideArBox.mul(0.45).oneMinus())
    .mul(look.age.mul(0.22).add(0.95))
    .add(areolaBump)
    .add(paBump)
    .add(gooseBump)
    .add(stubbleBump)
    .mul(0.55);
  const jerseySlope = mix(
    slope(weaving).mul(0.85).add(slope(heatherMacro, 0.45).mul(0.25)),
    slope(ribBand).mul(1.15),
    worn.ribbed,
  );
  const fabricSlope = mix(jerseySlope.mul(0.75), sockSlope.mul(0.85), worn.socks);
  const bump = mix(skinBump, fabricSlope, cover).mul(nail.mul(0.92).oneMinus());
  const normal = transformNormalToView(normalize(n0.sub(bump.sub(n0.mul(dot(n0, bump))))));

  // Calibrated roughness across all skin tones (eliminates plastic sheen on deep skin).
  const poreRough = cavity.sub(0.5).mul(-0.28);
  const oily = paint.w
    .mul(0.028)
    .add(slow.mul(0.032))
    .add(faceSebum.mul(0.2))
    .add(bodySebum.mul(0.11))
    .sub(poreRough);
  const skinRough = float(0.53)
    .add(look.tone.mul(0.065))
    .sub(oily)
    .sub(lips.mul(mix(0.055, 0.095, look.female)))
    .add(areola.mul(0.048))
    .sub(montMask.mul(0.095))
    .sub(cleftMucosa.mul(0.09))
    .add(jointPigment.mul(0.06));
  const clothRough = mix(float(0.86), float(0.92), worn.socks).sub(worn.seam.mul(0.08));
  const roughness = mix(skinRough, clothRough, cover)
    .mul(mix(1, 0.36, nail))
    .add(rooted.mul(0.32))
    .clamp(0.18, 0.98);

  const set = material as unknown as Record<string, N | number>;
  set.positionNode = storage(surface.position, "vec4").toReadOnly().element(vertexIndex).xyz;
  set.colorNode = vec4(colour, 1);
  set.normalNode = normal;
  set.roughnessNode = roughness;
  set.specularIntensityNode = smoothstep(0.05, 0.5, openness)
    .mul(mix(float(0.5).sub(look.tone.mul(0.15)), mix(0.24, 0.14, worn.socks), cover))
    .mul(rooted.mul(0.8).oneMinus());
  set.metalnessNode = float(0);
  const lipCoat = lips.mul(mix(0.06, 0.13, look.female));
  const skinCoat = float(0.065)
    .add(faceSebum.max(0).mul(0.16))
    .add(bodySebum.max(0).mul(0.06))
    .add(montMask.mul(0.08))
    .add(lipCoat)
    .add(cleftMucosa.mul(0.1))
    .mul(look.tone.mul(0.35).oneMinus());
  set.clearcoatNode = smoothstep(0.1, 0.5, openness)
    .mul(mix(mix(skinCoat, float(0.55), nail), 0, cover))
    .mul(rooted.oneMinus());
  set.clearcoatRoughnessNode = mix(float(0.3), float(0.14), nail);
  set.clearcoatNormalNode = normal;
  const skinSheen = vec3(0.045).mul(look.tone.mul(0.35).oneMinus()).mul(nail.oneMinus());
  const clothSheen = mix(vec3(0.08, 0.085, 0.095), vec3(0.18, 0.18, 0.175), worn.socks);
  set.sheenNode = mix(skinSheen, clothSheen, cover).mul(smoothstep(0.08, 0.45, openness));
  set.sheenRoughnessNode = mix(float(0.64), mix(0.7, 0.82, worn.socks), cover);

  const spread = mix(
    float(1).mul(nail.mul(0.75).oneMinus()).mul(rooted.mul(0.7).oneMinus()),
    0.08,
    cover,
  );
  const root = sqrt(colour.max(0.0004));
  material.setupLightingModel = () =>
    new StudioLighting(root, true, spread, openness.pow(1.5), true) as never;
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
  const rest = varying(attribute("rest", "vec4"), "vAttachRest");
  const anat = varying(attribute("anat", "vec4"), "vAttachAnat");
  const r = rest.xyz;
  const n0 = normalize(varying(attribute("normal", "vec3"), "vAttachNormal"));
  const rs = r.add(look.seed.mul(0.11));
  const { planes, blend, slope } = triplanarHelpers(n0, r);

  const fineBody = planes(scans.detail, 23);
  const broadBody = planes(scans.detail, 12.5, 0.85);
  const macro = planes(scans.tint, 9.5, 0, rs);
  const wide = planes(scans.tint, 3.6, 1.9, rs);

  const micro = slope(fineBody).mul(0.62).add(slope(broadBody, 0.85).mul(0.38)).toVar();
  const cavity = blend(fineBody, (v) => v.z)
    .mul(0.6)
    .add(blend(broadBody, (v) => v.z).mul(0.4))
    .clamp(0.12, 0.92)
    .toVar();
  const openness = anat.w.clamp(0.05, 1).toVar();

  const slow = mx_fractal_noise_float(rs.mul(7), 3, 2.1, 0.55).toVar();
  const patch = mx_fractal_noise_float(rs.mul(31).add(3), 3, 2, 0.6).toVar();
  const flake = mx_fractal_noise_float(rs.mul(145).add(11), 2, 2, 0.5).toVar();
  const photo = blend(macro, (v) => v.xyz)
    .mul(2)
    .mul(mix(vec3(1), blend(wide, (v) => v.xyz).mul(2), 0.55));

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
    const nailEdge = max(abs(anat.x), abs(anat.y.add(curve.mul(anat.y.sign()).mul(0.24)))).toVar();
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

  const set = material as unknown as Record<string, N | number>;
  set.colorNode = vec4(colour, 1);
  set.normalNode = normal;
  set.roughnessNode = roughness;
  set.specularIntensityNode = smoothstep(0.05, 0.5, openness).mul(
    float(0.48).sub(look.tone.mul(0.14)).add(mucosa.mul(arousalFlush).mul(0.14)),
  );
  set.metalnessNode = float(0);
  // Natural satin gloss on glans (mucosa ~0.25-0.6) vs glistening moisture inside aroused vulvar vestibule (mucosa > 0.75).
  const wetness = mucosa.mul(
    float(0.1).add(arousalFlush.mul(smoothstep(0.35, 0.95, mucosa)).mul(0.34)),
  );
  const skinCoat = float(0.06)
    .add(wetness)
    .mul(mix(look.tone.mul(0.35).oneMinus(), float(0.85), mucosa.mul(0.7)));
  set.clearcoatNode = smoothstep(0.08, 0.48, openness).mul(mix(skinCoat, float(0.55), nail));
  set.clearcoatRoughnessNode = mix(
    mix(float(0.32), float(0.18), mucosa.mul(float(0.4).add(arousalFlush.mul(0.5)))),
    float(0.14),
    nail,
  );
  set.clearcoatNormalNode = normal;
  set.sheenNode = vec3(0.045)
    .mul(look.tone.mul(0.35).oneMinus())
    .mul(nail.oneMinus())
    .mul(mucosa.mul(0.75).oneMinus())
    .mul(smoothstep(0.08, 0.45, openness));
  set.sheenRoughnessNode = float(0.64);

  const spread = float(1).mul(nail.mul(0.75).oneMinus());
  const root = sqrt(colour.max(0.0004));
  material.setupLightingModel = () =>
    new StudioLighting(root, true, spread, openness.pow(1.5), true) as never;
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
