import * as THREE from "three/webgpu";
import clothUrl from "../assets/cloth.avif";
import detailUrl from "../assets/detail.avif";
import tintUrl from "../assets/tint.avif";
import { HAIRLINE } from "../body/groom.ts";
import { garment } from "./garment.ts";
import { StudioLighting } from "./light.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import type { Relief, Surface, Weave } from "./surface.ts";

const {
  abs,
  atan,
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
  /** The hair's colour at the root: it shows on the scalp, the brows and as stubble. */
  hair: Uniform<THREE.Vector3>;
  /** 0 a bare scalp, 1 one under dense hair. */
  scalp: Uniform<number>;
  /** 0 clean-shaven, 1 dense stubble. */
  stubble: Uniform<number>;
}

export interface Scans {
  detail: THREE.Texture;
  tint: THREE.Texture;
  cloth: THREE.Texture;
}

export async function loadScans(signal: AbortSignal): Promise<Scans> {
  const loader = new THREE.TextureLoader();
  const load = async (url: string) => {
    const map = await loader.loadAsync(url);
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.anisotropy = 8;
    map.colorSpace = THREE.NoColorSpace;
    return map;
  };
  const [detail, tint, cloth] = await Promise.all([detailUrl, tintUrl, clothUrl].map(load));
  signal.throwIfAborted();
  if (!detail || !tint || !cloth) throw new Error("A skin scan is missing");
  return { detail, tint, cloth };
}

/** Skin colour from two pigments. Melanin and blood absorb blue and green far more than red. */
const skinColour = (melanin: N, blood: N): N =>
  exp(
    vec3(0.6, 0.84, 1.07)
      .mul(melanin)
      .add(vec3(0.06, 0.62, 0.5).mul(blood))
      .add(vec3(0.1, 0.24, 0.36))
      .negate(),
  );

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
  const read = (attribute: THREE.StorageBufferAttribute, name: string) =>
    varying(storage(attribute, "vec4").toReadOnly().element(vertexIndex), name);
  const material = new THREE.MeshPhysicalNodeMaterial();
  const rest = read(weave.rest, "vRest");
  const r = rest.xyz;
  const paint = read(weave.paint, "vPaint");
  const finger = read(weave.finger, "vFinger");
  const flat = read(weave.restNormal, "vRestNormal").xyz;
  const traits = read(surface.traits, "vTraits");
  const n0 = normalize(read(surface.normal, "vNormalObject").xyz);

  // Scans are laid on from three sides and blended by which way the skin faces.
  const weight = Fn(() => {
    const w = abs(normalize(flat)).pow(vec3(5));
    return w.div(w.x.add(w.y).add(w.z));
  })().toVar();
  type Planes = readonly [N, N, N];
  const planes = (map: THREE.Texture, scale: number, turn = 0): Planes => {
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const at = (p: N) =>
      texture(map, vec2(p.x.mul(c).sub(p.y.mul(s)), p.x.mul(s).add(p.y.mul(c))).mul(scale));
    return [at(r.zy), at(r.xz), at(r.xy)];
  };
  const blend = (p: Planes, pick: (v: N) => N) =>
    pick(p[0]).mul(weight.x).add(pick(p[1]).mul(weight.y)).add(pick(p[2]).mul(weight.z));
  const slope = (p: Planes, turn = 0) => {
    const c = Math.cos(turn);
    const k = Math.sin(turn);
    const lean = (v: N) => {
      const q = v.xy.sub(0.5).mul(2);
      return vec2(q.x.mul(c).add(q.y.mul(k)), q.y.mul(c).sub(q.x.mul(k)));
    };
    const [a, b, e] = [lean(p[0]), lean(p[1]), lean(p[2])];
    return vec3(0, a.y, a.x)
      .mul(weight.x)
      .add(vec3(b.x, 0, b.y).mul(weight.y))
      .add(vec3(e.x, e.y, 0).mul(weight.z));
  };

  const worn = garment(rest, look.topped);
  const lips = smoothstep(0.35, 0.65, paint.x);
  const fine = planes(scans.detail, 47);
  const broad = planes(scans.detail, 25.3, 0.9);
  const macro = planes(scans.tint, 11.5);
  const wide = planes(scans.tint, 4.1, 2.1);
  const weaving = planes(scans.cloth, 24);
  const micro = slope(fine).mul(0.62).add(slope(broad, 0.9).mul(0.5)).toVar();
  const cavity = blend(fine, (v) => v.z)
    .mul(0.55)
    .add(blend(broad, (v) => v.z).mul(0.45))
    .toVar();
  const openness = traits.w.clamp(0, 1).toVar();

  // Slow variation: blood pools and drains, sun and age leave melanin behind.
  const slow = mx_fractal_noise_float(r.mul(7), 3, 2.1, 0.55).toVar();
  const patch = mx_fractal_noise_float(r.mul(31).add(3), 3, 2, 0.6).toVar();
  const flake = mx_fractal_noise_float(r.mul(150).add(11), 2, 2, 0.5).toVar();
  const veins = Fn(() => {
    const drift = vec3(
      mx_noise_float(r.mul(9)),
      mx_noise_float(r.mul(9).add(20)),
      mx_noise_float(r.mul(9).add(40)),
    );
    const p = r.add(drift.mul(0.03));
    return smoothstep(0.045, 0, abs(mx_noise_float(p.mul(vec3(15, 7, 15))))).mul(
      smoothstep(-0.1, 0.35, mx_noise_float(r.mul(5).add(9))),
    );
  })().toVar();
  const cell = mx_worley_noise_vec2(r.mul(27)).toVar();
  const spots = (scale: number, size: number, seed: number) =>
    smoothstep(size, size * 0.3, mx_worley_noise_vec2(r.mul(scale).add(seed)).x);
  const sunny = smoothstep(0.1, 0.5, slow.add(paint.w.mul(0.4)));
  const few = spots(140, 0.035, 0).mul(sunny).mul(look.tone.mul(1.6).oneMinus().max(0));
  // Named freckles gather over the nose, the cheeks and the shoulders.
  const freckly = paint.w
    .mul(smoothstep(-0.35, 0.25, patch))
    .mul(max(spots(210, 0.075, 5), spots(330, 0.06, 9).mul(0.7)))
    .mul(look.freckles)
    .mul(lips.oneMinus());
  const mole = smoothstep(0.0022, 0.0009, cell.x).mul(
    smoothstep(0.25, 0.3, mx_noise_float(r.mul(8.5).add(31))),
  );
  const melanin = look.tone
    .pow(1.35)
    .mul(2.75)
    .add(0.1)
    .mul(slow.mul(0.07).add(patch.mul(0.04)).add(paint.w.mul(0.12)).add(1))
    .add(few.mul(0.3))
    .add(freckly.mul(look.tone.mul(0.7).add(0.5)))
    .add(mole.mul(1.1))
    .add(look.age.mul(smoothstep(0.4, 0.75, patch)).mul(0.16))
    .mul(paint.z.mul(0.62).oneMinus())
    .mul(lips.mul(mix(0.35, 0.1, look.tone)).oneMinus())
    .toVar();
  const blood = float(0.38)
    .add(slow.mul(0.1))
    .add(patch.mul(0.09))
    .add(flake.mul(0.06))
    .add(paint.y.mul(0.5))
    .add(lips.mul(look.tone.mul(-0.45).add(0.8)))
    .max(0.04)
    .toVar();
  const thin = smoothstep(16, 4, traits.x);
  const photo = blend(macro, (v) => v.xyz)
    .mul(2)
    .mul(mix(vec3(1), blend(wide, (v) => v.xyz).mul(2), 0.6));

  // Skin under the brows and the hair takes on their colour.
  const side = abs(r.x);
  const along = side.sub(0.0118).div(0.0405).clamp(0, 1);
  const browLine = float(1.6215)
    .add(sin(along.mul(0.78).add(0.06).min(1).mul(Math.PI)).mul(0.0062))
    .sub(along.sub(0.68).max(0).mul(0.0131));
  const brow = exp(
    r.y
      .sub(browLine)
      .div(mix(0.0036, 0.0013, along))
      .pow(2)
      .negate(),
  )
    .mul(smoothstep(0.0095, 0.014, side))
    .mul(smoothstep(0.0545, 0.047, side))
    .mul(smoothstep(0.09, 0.1, r.z));
  const beard = beardArea(r).mul(lips.oneMinus());
  const dots = smoothstep(0.36, 0.2, mx_worley_noise_vec2(r.mul(1500)).x);
  const shaved = beard.mul(look.female.oneMinus());
  const rooted = smoothstep(-0.001, 0.009, insideHair(r))
    .mul(look.scalp)
    .mul(smoothstep(1.5, 1.52, r.y));
  const covered = max(
    brow.mul(0.45),
    max(shaved.mul(dots.mul(0.6).add(0.4)).mul(look.stubble.mul(0.85).add(0.1)), rooted.mul(0.94)),
  );

  const human = skinColour(melanin, blood);
  const grey = human.dot(vec3(0.3, 0.55, 0.15));
  const bare = mix(human, look.tint.mul(grey.mul(1.9)).mul(lips.mul(0.3).oneMinus()), look.tinted)
    .mul(mix(vec3(0.03, 0.008, 0.006), vec3(1), smoothstep(0.02, 0.36, openness)))
    .mul(mix(vec3(1), photo, 0.8))
    .mul(mix(vec3(1), vec3(0.86, 0.95, 1), veins.mul(thin).mul(0.32)))
    .mul(cavity.sub(0.5).mul(0.5).add(1));
  const haired = mix(bare, look.hair.mul(0.8).add(bare.mul(0.06)), covered.clamp()).toVar();

  // Nails: a pale moon, a pink bed and a white free edge, set into a darker fold.
  const isHand = rest.w.greaterThan(0.5).select(1, 0);
  const curve = finger.x.mul(finger.x);
  const nailEdge = max(
    abs(finger.x),
    abs(finger.y.add(curve.mul(finger.y.sign()).mul(0.28))),
  ).toVar();
  const nail = smoothstep(1.03, 0.96, nailEdge).mul(isHand).toVar();
  const fold = exp(nailEdge.sub(1.06).div(0.09).pow(2).negate()).mul(isHand);
  const moon = smoothstep(-0.55, -0.78, finger.y.sub(curve.mul(0.25)));
  const freeEdge = smoothstep(0.8, 0.88, finger.y.add(curve.mul(0.12)));
  const nailTone = mix(
    mix(vec3(0.66, 0.36, 0.31), vec3(0.74, 0.55, 0.48), moon),
    vec3(0.8, 0.72, 0.62),
    freeEdge,
  ).mul(mix(1, 0.62, look.tone));
  const joint = (at: number, width: number) => exp(finger.z.sub(at).div(width).pow(2).negate());
  const wrinkles = smoothstep(0.1, 0.6, abs(sin(finger.z.mul(46).add(patch.mul(3)))));
  const crease = joint(1, 0.13)
    .add(joint(2, 0.12))
    .mul(wrinkles)
    .mul(finger.w.mul(0.5).add(0.5))
    .add(joint(1, 0.025).add(joint(2, 0.025)).mul(finger.w.mul(-0.5).add(0.5)));
  const folded = mix(vec3(1), vec3(0.72, 0.55, 0.5), fold.mul(0.8).add(crease.mul(0.3)).clamp());
  const skin = mix(haired.mul(folded), nailTone, nail);

  const cloth = mix(vec3(0.045, 0.05, 0.058), vec3(0.5, 0.51, 0.52), worn.socks)
    .mul(
      blend(weaving, (v) => v.z)
        .sub(0.5)
        .mul(1.1)
        .add(1),
    )
    .mul(worn.edge.mul(-0.2).add(1));
  const { cover } = worn;
  const colour = mix(skin, cloth, cover).toVar();

  const bump = mix(
    micro
      .mul(mix(1, 0.55, lips))
      .mul(look.age.mul(0.35).add(0.85))
      .mul(0.4),
    slope(weaving).mul(0.55),
    cover,
  ).mul(nail.mul(0.9).oneMinus());
  const normal = transformNormalToView(normalize(n0.sub(bump.sub(n0.mul(dot(n0, bump))))));
  const oily = paint.w.mul(0.04).add(slow.mul(0.05)).add(cavity.sub(0.5).mul(-0.3));
  const roughness = mix(float(0.53).sub(oily).sub(lips.mul(0.13)), 0.86, cover)
    .mul(mix(1, 0.55, nail))
    .add(rooted.mul(0.3))
    .clamp(0.16, 1);

  const set = material as unknown as Record<string, N | number>;
  set.positionNode = storage(surface.position, "vec4").toReadOnly().element(vertexIndex).xyz;
  set.colorNode = vec4(colour, 1);
  set.normalNode = normal;
  set.roughnessNode = roughness;
  set.specularIntensityNode = smoothstep(0.05, 0.5, openness)
    .mul(mix(float(0.62).sub(look.tone.mul(0.2)), 0.3, cover))
    .mul(rooted.mul(0.8).oneMinus());
  set.metalnessNode = float(0);
  // A second, tighter lobe for the thin film of oil on skin.
  set.clearcoatNode = smoothstep(0.1, 0.5, openness)
    .mul(mix(float(0.11).add(paint.w.mul(0.05)).add(lips.mul(0.25)), 0, cover))
    .mul(rooted.oneMinus());
  set.clearcoatRoughnessNode = float(0.3);
  set.clearcoatNormalNode = normal;
  const spread = mix(1, 0.12, cover);
  const root = sqrt(colour.max(0.0004));
  material.setupLightingModel = () =>
    new StudioLighting(root, true, spread, openness.pow(1.5)) as never;
  return material;
}

/** Where a beard grows, from 0 to 1. */
function beardArea(r: N): N {
  const side = abs(r.x);
  const jaw = r.y.sub(r.z.sub(0.1).negate().max(0).mul(0.6)).sub(1.466);
  return smoothstep(-0.004, 0.022, jaw)
    .mul(smoothstep(1.553, 1.533, r.y.sub(side.mul(0.12))))
    .mul(smoothstep(0.015, 0.05, r.z));
}
