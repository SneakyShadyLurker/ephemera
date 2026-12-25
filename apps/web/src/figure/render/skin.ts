import * as THREE from "three/webgpu";
import bodyUrl from "../assets/body.avif";
import clothUrl from "../assets/cloth.avif";
import detailUrl from "../assets/detail.avif";
import faceUrl from "../assets/face.avif";
import faceAgeUrl from "../assets/face-age.avif";
import faceDetailUrl from "../assets/face-detail.avif";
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
  /** Stable per-person offset so freckles, moles, veins and mottling are unique to each person. */
  seed: Uniform<THREE.Vector3>;
}

export interface Scans {
  detail: THREE.Texture;
  pores: THREE.Texture;
  tint: THREE.Texture;
  cloth: THREE.Texture;
  socks: THREE.Texture;
  face: THREE.Texture;
  faceDetail: THREE.Texture;
  faceAge: THREE.Texture;
  body: THREE.Texture;
  iris: THREE.Texture;
}

export async function loadScans(signal: AbortSignal): Promise<Scans> {
  const loader = new THREE.TextureLoader();
  const load = async (url: string, wrapS: THREE.Wrapping, wrapT: THREE.Wrapping = wrapS) => {
    const map = await loader.loadAsync(url);
    map.wrapS = wrapS;
    map.wrapT = wrapT;
    map.anisotropy = 8;
    map.colorSpace = THREE.NoColorSpace;
    return map;
  };
  const [detail, pores, tint, cloth, socks, face, faceDetail, faceAge, body, iris] =
    await Promise.all([
      load(detailUrl, THREE.RepeatWrapping),
      load(poresUrl, THREE.RepeatWrapping),
      load(tintUrl, THREE.RepeatWrapping),
      load(clothUrl, THREE.RepeatWrapping),
      load(socksUrl, THREE.RepeatWrapping),
      load(faceUrl, THREE.ClampToEdgeWrapping),
      load(faceDetailUrl, THREE.ClampToEdgeWrapping),
      load(faceAgeUrl, THREE.ClampToEdgeWrapping),
      load(bodyUrl, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping),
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
    !faceDetail ||
    !faceAge ||
    !body ||
    !iris
  ) {
    throw new Error("A skin scan is missing");
  }
  return { detail, pores, tint, cloth, socks, face, faceDetail, faceAge, body, iris };
}

/** WGSL-safe square (avoids pow on negative bases per WGSL §17.5.46). */
const sq = (v: N): N => v.mul(v);

/** Skin colour from two pigments. Melanin and blood absorb blue and green far more than red. */
const skinColour = (melanin: N, blood: N): N =>
  exp(
    vec3(0.6, 0.84, 1.07)
      .mul(melanin)
      .add(vec3(0.06, 0.62, 0.5).mul(blood))
      .add(vec3(0.1, 0.24, 0.36))
      .negate(),
  );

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

  // Canonical cylindrical head projection matching face.avif / face-detail.avif / face-age.avif.
  const headTheta = atan(r.x, r.z.sub(0.03));
  const faceUv = vec2(headTheta.div(4.0).add(0.5), r.y.sub(1.37).div(0.34)).clamp(0, 1);
  const faceMask = smoothstep(1.375, 1.41, r.y)
    .mul(smoothstep(1.98, 1.72, abs(headTheta)))
    .mul(smoothstep(0.5, 0.2, rest.w))
    .toVar();
  const facePhys = texture(scans.face, faceUv);
  const faceMel = facePhys.x.sub(0.5).mul(faceMask).toVar();
  const faceBlood = facePhys.y.sub(0.5).mul(faceMask).toVar();
  const faceSebum = facePhys.z.sub(0.5).mul(faceMask).toVar();
  const faceFeat = texture(scans.faceDetail, faceUv);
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

  // Bare anatomical occlusion deepening in intergluteal fold, inframammary crease and female pudendal cleft.
  const trunk = smoothstep(0.55, 0.45, rest.w);
  const cleftOcc = exp(sq(r.x.div(0.015)).negate())
    .mul(smoothstep(0.735, 0.77, r.y))
    .mul(smoothstep(0.935, 0.89, r.y))
    .mul(smoothstep(-0.015, -0.055, r.z))
    .mul(trunk)
    .mul(bareMask);
  const vulvaMask = smoothstep(0.008, 0.026, r.z)
    .mul(smoothstep(0.112, 0.09, r.z))
    .mul(smoothstep(0.81, 0.79, r.y))
    .mul(trunk)
    .mul(look.female)
    .mul(bareMask)
    .toVar();
  const pudendalCleft = exp(sq(r.x.div(0.0068)).negate())
    .mul(vulvaMask)
    .toVar();
  const labiaShade = exp(sq(r.x.div(0.022)).negate()).mul(vulvaMask);
  const inframammary = smoothstep(0.001, 0.012, traits.z)
    .mul(smoothstep(0.026, 0.006, traits.z))
    .mul(smoothstep(look.nipple.y.sub(0.025), look.nipple.y.sub(0.068), r.y))
    .mul(smoothstep(0.05, 0.1, r.z))
    .mul(trunk)
    .mul(look.bust)
    .mul(bareMask);

  const openness = traits.w
    .mul(cleftOcc.mul(0.52).oneMinus())
    .mul(pudendalCleft.mul(0.58).oneMinus())
    .mul(inframammary.mul(0.32).oneMinus())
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

  // Bare-chest areola & nipple pigmentation for BOTH female breasts and male pectorals.
  const bareChest = look.clothed.mul(look.topped).oneMinus();
  const nipDx = abs(r.x).sub(look.nipple.x);
  const nipDy = r.y.sub(look.nipple.y);
  const nipJit = mx_noise_float(r.mul(120)).mul(0.0016);
  const arRx = look.areolaRadius.max(0.009);
  const arRy = arRx.mul(0.92);
  const nipDist = sqrt(sq(nipDx.div(arRx)).add(sq(nipDy.div(arRy))))
    .add(nipJit.mul(52))
    .toVar();
  const nipFront = smoothstep(0.08, 0.12, r.z).mul(trunk);
  const areola = smoothstep(1.18, 0.52, nipDist).mul(nipFront).mul(bareChest).toVar();
  const papilla = smoothstep(mix(float(0.34), float(0.28), look.bust), float(0.11), nipDist)
    .mul(nipFront)
    .mul(bareChest)
    .toVar();
  const areolaPebble = mx_noise_float(r.mul(440)).mul(areola);
  const radialAngle = atan(nipDy, nipDx);
  const areolaRadial = sin(radialAngle.mul(18).add(mx_noise_float(r.mul(180)).mul(2.5)))
    .mul(0.5)
    .mul(areola)
    .mul(papilla.oneMinus());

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

  // Two-pigment physical melanin & haemoglobin model enhanced by canonical face + body physiology maps.
  const lipMelShift = lips.mul(mix(float(-0.22), float(0.18), smoothstep(0.15, 0.85, look.tone)));
  const areolaMel = areola
    .mul(mix(float(0.34), float(0.84), look.tone))
    .add(papilla.mul(mix(float(0.14), float(0.24), look.tone)));
  const pelvicMel = labiaShade
    .mul(mix(float(0.14), float(0.44), look.tone))
    .add(pudendalCleft.mul(mix(float(0.18), float(0.36), look.tone)));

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

  const blood = float(0.39)
    .add(slow.mul(0.09))
    .add(patch.mul(0.07))
    .add(flake.mul(0.05))
    .add(paint.y.mul(mix(0.34, 0.14, faceMask)))
    .add(faceBlood.mul(mix(1.35, 0.85, look.tone)))
    .add(bodyBlood.mul(mix(1.1, 0.65, look.tone)))
    .add(lips.mul(mix(0.3, 0.08, look.tone)))
    .add(areola.mul(mix(0.42, 0.14, look.tone)))
    .add(pudendalCleft.mul(mix(0.55, 0.2, look.tone)))
    .add(labiaShade.mul(mix(0.18, 0.08, look.tone)))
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
  const pubTop = mix(float(0.862), float(0.848), look.female).sub(sq(side.div(0.065)).mul(0.01));
  const pubBot = mix(float(0.786), float(0.77), look.female);
  const pubHalf = mix(float(0.022), float(0.056), smoothstep(pubBot, pubTop.sub(0.01), r.y));
  const pubClear = mix(
    smoothstep(0.017, 0.026, sqrt(sq(side).add(sq(r.y.sub(0.802))))),
    pudendalCleft.mul(0.95).oneMinus(),
    look.female,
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

  const human = skinColour(melanin, blood);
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
    .mul(cavity.sub(0.5).mul(0.46).add(1))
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

  // Normal perturbation: real photographic pores + facial anatomy + age wrinkles + areola detail + knit/rib fabric.
  const stubbleBump = vec3(
    stubbleDots.mul(mx_noise_float(r.mul(1600))),
    stubbleDots.mul(mx_noise_float(r.mul(1600).add(9.1))),
    float(0),
  ).mul(0.45);
  const areolaBump = vec3(
    areolaPebble.add(areolaRadial.mul(0.45)),
    areolaPebble.negate().add(areolaRadial.mul(0.35)),
    float(0),
  ).mul(0.35);
  const skinBump = micro
    .mul(mix(1, 0.76, lips))
    .mul(look.age.mul(0.22).add(0.95))
    .add(areolaBump)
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
    .add(areola.mul(0.065))
    .sub(pudendalCleft.mul(0.09))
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
    .add(lipCoat)
    .add(pudendalCleft.mul(0.1))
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
 * Shared physical skin & SSSSS material for sculpted attached meshes (bare 5-toe feet and
 * male external pelvic anatomy), using identical optical melanin/blood/micro-detail response
 * so junctions blend invisibly with the main subdivided body.
 */
export function attachedSkinMaterial(
  look: Look,
  scans: Scans,
  kind: "foot" | "pelvis",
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
  const glans = isPelvis ? anat.x : float(0);
  const pig = isPelvis ? anat.y : float(0);
  const rugae = isPelvis ? anat.z : float(0);
  const sole = isPelvis ? float(0) : smoothstep(-0.2, -0.75, n0.y);

  const melanin = look.tone
    .pow(1.35)
    .mul(2.75)
    .add(0.11)
    .mul(slow.mul(0.06).add(patch.mul(0.035)).add(1))
    .add(pig.mul(mix(float(0.24), float(0.62), look.tone)))
    .add(glans.mul(mix(float(-0.08), float(0.14), look.tone)))
    .mul(sole.mul(mix(0.42, 0.62, look.tone)).oneMinus())
    .max(0.03)
    .toVar();

  const blood = float(0.39)
    .add(slow.mul(0.09))
    .add(patch.mul(0.07))
    .add(flake.mul(0.05))
    .add(isPelvis ? float(0.08) : float(0.15))
    .add(glans.mul(mix(float(0.56), float(0.22), look.tone)))
    .add(pig.mul(mix(float(0.16), float(0.06), look.tone)))
    .add(sole.mul(0.14))
    .max(0.04)
    .toVar();

  const human = skinColour(melanin, blood);
  const grey = human.dot(vec3(0.3, 0.55, 0.15));
  const nonHuman = look.tint
    .mul(grey.mul(1.9))
    .mul(pig.mul(0.22).oneMinus())
    .mul(glans.mul(0.14).oneMinus());
  const bare = mix(human, nonHuman, look.tinted)
    .mul(mix(vec3(0.025, 0.007, 0.006), vec3(1), smoothstep(0.02, 0.36, openness)))
    .mul(mix(vec3(1), photo, 0.72))
    .mul(cavity.sub(0.5).mul(0.44).add(1));

  // Toenails & cuticle folds (kind === "foot").
  let nail: N = float(0);
  let colour: N = bare;
  if (!isPelvis) {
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

  // Fine rugae micro-fold perturbation on scrotal skin; smooth satin relief on glans & nails.
  const rugaeSlope = isPelvis
    ? vec3(
        mx_noise_float(r.mul(vec3(110, 320, 110))),
        sin(r.y.mul(520).add(mx_noise_float(r.mul(140)).mul(3.0))).mul(0.65),
        mx_noise_float(r.mul(vec3(110, 320, 110)).add(5.3)),
      ).mul(rugae.mul(0.42))
    : vec3(0);
  const bump = micro
    .mul(mix(float(1), float(0.45), glans))
    .mul(look.age.mul(0.22).add(0.95))
    .add(rugaeSlope)
    .mul(0.55)
    .mul(nail.mul(0.92).oneMinus());
  const normal = transformNormalToView(normalize(n0.sub(bump.sub(n0.mul(dot(n0, bump))))));

  const poreRough = cavity.sub(0.5).mul(-0.26);
  const skinRough = float(0.53)
    .add(look.tone.mul(0.065))
    .sub(slow.mul(0.032))
    .add(poreRough)
    .sub(glans.mul(0.13))
    .add(rugae.mul(0.06));
  const roughness = skinRough.mul(mix(1, 0.36, nail)).clamp(0.18, 0.96);

  const set = material as unknown as Record<string, N | number>;
  set.colorNode = vec4(colour, 1);
  set.normalNode = normal;
  set.roughnessNode = roughness;
  set.specularIntensityNode = smoothstep(0.05, 0.5, openness).mul(
    float(0.5).sub(look.tone.mul(0.15)),
  );
  set.metalnessNode = float(0);
  const skinCoat = float(0.065).add(glans.mul(0.14)).mul(look.tone.mul(0.35).oneMinus());
  set.clearcoatNode = smoothstep(0.1, 0.5, openness).mul(mix(skinCoat, float(0.55), nail));
  set.clearcoatRoughnessNode = mix(mix(float(0.3), float(0.2), glans), float(0.14), nail);
  set.clearcoatNormalNode = normal;
  set.sheenNode = vec3(0.045)
    .mul(look.tone.mul(0.35).oneMinus())
    .mul(nail.oneMinus())
    .mul(glans.mul(0.6).oneMinus())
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
