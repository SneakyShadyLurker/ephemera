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
import pubicUrl from "../assets/pubic.avif";
import socksUrl from "../assets/socks.avif";
import tintUrl from "../assets/tint.avif";
import vulvaUrl from "../assets/vulva.avif";
import { CHEEK } from "../body/beard.ts";
import { brow as browCurve } from "../body/brows.ts";
import { HAIRLINE, HAIRLINE_STEP, partAt, WHORL } from "../body/scalp.ts";
import { montgomeryField } from "./areola.ts";
import { FACE_PAINT_ORIGIN, FACE_PAINT_SCALE } from "./complexion.ts";
import { tearFilm } from "./eyes.ts";
import { foreheadY } from "./facial.ts";
import { garment } from "./garment.ts";
import { perinealChart, VERGE_Z } from "./glutes.ts";
import { StudioLighting } from "./light.ts";
import type { Cosmetics } from "./makeup.ts";
import { motionOutput, type N, tangentBasis, tsl, type Uniform } from "./nodes.ts";
import { OFF_NAIL } from "./paint.ts";
import { facet, reflection } from "./sunlight.ts";
import {
  areolaPatch,
  areolaPlane,
  lowerBreastFold,
  majoraMask,
  personal,
  type Relief,
} from "./surface.ts";
import type { AttachedKind, AttachedSite, Site } from "./visible.ts";
import { VULVA_UV_SCALE } from "./vulva.ts";

const {
  abs,
  atan,
  cameraWorldMatrix,
  cos,
  cross,
  dot,
  exp,
  float,
  floor,
  Fn,
  fract,
  If,
  int,
  max,
  min,
  mix,
  mx_noise_float,
  normalWorld,
  normalize,
  positionWorld,
  property,
  sin,
  smoothstep,
  sqrt,
  texture,
  transformNormalToView,
  uniformArray,
  vec2,
  vec3,
  vec4,
} = tsl;

/** How one person's skin looks. */
export interface Look extends Relief {
  makeup: Cosmetics;
  atlas: FaceAtlas;
  /** Relative lean mass from the fitted body, in [0, 1]. */
  muscle: Uniform<number>;
  /** 0 very fair to 1 very deep. */
  tone: Uniform<number>;
  /** -1 cool/rosy, 0 neutral, +1 warm/olive/golden skin undertone. */
  undertone: Uniform<number>;
  freckles: Uniform<number>;
  faceFreckles: Uniform<number>;
  lipContrast: Uniform<number>;
  facePaint: THREE.DataTexture;
  earMark: Uniform<THREE.Vector4> | undefined;
  earScar: Uniform<THREE.Vector4> | undefined;
  browArch: Uniform<THREE.Vector4>;
  browFullness: Uniform<THREE.Vector3>;
  /** A colour no human skin has, and how much of it. */
  tint: Uniform<THREE.Vector3>;
  tinted: Uniform<number>;
  /** The natural pigment remains visible off the scalp, including in stubble. */
  hair: Uniform<THREE.Vector3>;
  scalpColour: Uniform<THREE.Vector3>;
  /** 0 for no hair, otherwise the density at the sides and nape. */
  scalp: Uniform<number>;
  hairline: Uniform<THREE.Vector4>;
  /** 0 clean-shaven, 1 dense stubble. */
  stubble: Uniform<number>;
  /** Pubic grooming silhouette `(topY, topHalfW, botHalfW, edgeCrispness)`. */
  pubicGeom: Uniform<THREE.Vector4>;
  /** Pubic dermal shading `(bedShadow, stubbleDots, regrowthMicro, shaveIrritation)`. */
  pubicLook: Uniform<THREE.Vector4>;
  /** Pubic surface finish `(follicleRelief, waxedSatin, outerGroomed, trailAmount)`. */
  pubicExtra: Uniform<THREE.Vector4>;
  /** Pigment and warmth of the left and right areolar charts. */
  nippleTone: Uniform<THREE.Vector4>;
  /** Intimate pelvic skin hyperpigmentation shift relative to phenotype baseline (-0.6 to +0.9). */
  pelvisPigment: Uniform<number>;
  /** Left and right atlas rotations, also used by the attached meshes. */
  nippleAngle: Uniform<THREE.Vector2>;
}

export interface Scans {
  /** 4-layer 2048x2048 body micro-relief DataArrayTexture: supple, sebaceous back, follicular limb, pleated joint. */
  detail: THREE.DataArrayTexture;
  pores: THREE.Texture;
  /** 2-layer 2048x2048 DataArrayTexture: L0 (melanin, capillaries, body hair), L1 (striae, keratosis, roughness breakup). */
  tint: THREE.DataArrayTexture;
  cloth: THREE.Texture;
  socks: THREE.Texture;
  /** Relative melanin, vascular warmth and sebum on the GNM head chart (2K). */
  face: THREE.Texture;
  faceAge: THREE.Texture;
  /** 2-layer 2048x2048 DataArrayTexture: L0 (freckles, lentigines, vascular), L1 (moles, blemishes, micro-scars). */
  body: THREE.DataArrayTexture;
  /** 2-panel 4K atlas: left [0..0.5] areola normal+cavity, right [0.5..1] melanin/vascular/pucker. */
  areola: THREE.Texture;
  intimate: THREE.Texture;
  /** 2-panel 4K canonical vulva atlas: left [0..0.5] micro-relief+cavity, right [0.5..1] melanin/vascular/moisture. */
  vulva: THREE.Texture;
  /** 4-layer 2048x2048 pelvic/mons/pubic modular atlas (L0 follicle relief, L1 roots/regrowth/clump, L2 imperfections/sheen, L3 vellus/vasc/tension). */
  pubic: THREE.DataArrayTexture;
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
      map.flipY = this.base.flipY;
      map.anisotropy = this.base.anisotropy;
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
  flipY?: boolean;
  /** Off where a smaller copy would mix across a seam or the border of two panels. */
  mipmaps?: boolean;
  /** Anisotropy override (defaults to 8 when mipmapped; low-frequency skin maps opt lower). */
  anisotropy?: number;
  /** When set, unpack a cols x rows sheet of periodic tiles into a WebGPU DataArrayTexture. */
  grid?: readonly [cols: number, rows: number];
}
const tiled: Wrap = { s: THREE.RepeatWrapping };
const single: Wrap = { s: THREE.ClampToEdgeWrapping };
// In the GNM chart the first encoded row is V=0, including in the 4K replacement.
const head: Wrap = { ...single, flipY: false, anisotropy: 4 };
const SCANS: Record<keyof Scans, readonly [url: string, wrap: Wrap]> = {
  detail: [detailUrl, { s: THREE.RepeatWrapping, anisotropy: 4, grid: [2, 2] }],
  pores: [poresUrl, head],
  tint: [tintUrl, { s: THREE.RepeatWrapping, anisotropy: 2, grid: [2, 1] }],
  cloth: [clothUrl, tiled],
  socks: [socksUrl, tiled],
  face: [faceUrl, head],
  faceAge: [faceAgeUrl, head],
  body: [bodyUrl, { s: THREE.RepeatWrapping, anisotropy: 2, grid: [2, 1] }],
  areola: [areolaUrl, { ...single, anisotropy: 8 }],
  intimate: [intimateUrl, tiled],
  vulva: [vulvaUrl, { ...single, anisotropy: 8 }],
  pubic: [pubicUrl, { s: THREE.RepeatWrapping, anisotropy: 4, grid: [2, 2] }],
  iris: [irisUrl, single],
};

/** Slice a periodic cols x rows sheet into a DataArrayTexture with native repeat wrap and per-layer mips. */
function sliceArrayTexture(
  bitmap: ImageBitmap,
  cols: number,
  rows: number,
  anisotropy: number,
): THREE.DataArrayTexture {
  const w = Math.floor(bitmap.width / cols);
  const h = Math.floor(bitmap.height / rows);
  const depth = cols * rows;
  const layerBytes = w * h * 4;
  const data = new Uint8Array(layerBytes * depth);
  const canvas =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null;
  if (!ctx) throw new Error("2D canvas context unavailable for skin array texture unpacking");
  let layer = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(bitmap, col * w, row * h, w, h, 0, 0, w, h);
      data.set(ctx.getImageData(0, 0, w, h).data, layer * layerBytes);
      layer++;
    }
  }
  const map = new THREE.DataArrayTexture(data, w, h, depth);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = anisotropy;
  map.colorSpace = THREE.NoColorSpace;
  map.flipY = false;
  map.needsUpdate = true;
  return map;
}

/**
 * Loads and unpacks the scans beside the page's own work with bounded concurrency to cap
 * peak decode memory; `uploadScans` hands them to the graphics chip. If one fails or nobody
 * waits any more, unpacked bitmaps are closed at once.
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
    const entries = Object.entries(SCANS);
    const out: Record<string, THREE.Texture> = {};
    let cursor = 0;
    const worker = async () => {
      while (cursor < entries.length) {
        const entry = entries[cursor++]!;
        const [name, [url, { s, flipY = true, mipmaps = true, anisotropy, grid }]] = entry;
        const bitmap = await unpack(url);
        if (grid !== undefined) {
          try {
            out[name] = sliceArrayTexture(bitmap, grid[0], grid[1], anisotropy ?? 4);
          } finally {
            bitmap.close();
          }
          continue;
        }
        const map = new THREE.Texture(bitmap);
        map.wrapS = s;
        map.wrapT = s;
        map.flipY = flipY;
        map.anisotropy = mipmaps ? (anisotropy ?? 8) : 1;
        if (!mipmaps) {
          map.generateMipmaps = false;
          map.minFilter = THREE.LinearFilter;
        }
        map.colorSpace = THREE.NoColorSpace;
        map.needsUpdate = true;
        out[name] = map;
      }
    };
    // Cap concurrent AVIF decodes at 2 to limit simultaneous canvas/bitmap decode scratch;
    // unpacked DataArrayTexture staging (~128 MiB across 4+2+2 2048^2 layers) is freed immediately
    // by `uploadScans` right after `initTexture`.
    await Promise.all([worker(), worker()]);
    return out as unknown as Scans;
  } catch (error) {
    given.abort(error);
    throw error;
  }
}

/** Release decoded bitmaps and array staging bytes as soon as the device has its GPU copy. */
export function uploadScans(renderer: THREE.WebGPURenderer, scans: Scans): void {
  for (const map of Object.values(scans) as THREE.Texture[]) {
    renderer.initTexture(map);
    if (map instanceof THREE.DataArrayTexture) {
      (map.image as { data: Uint8Array | null }).data = null;
    } else if (typeof ImageBitmap !== "undefined" && map.image instanceof ImageBitmap) {
      map.image.close();
    }
  }
}

/** WGSL-safe square (avoids pow on negative bases per WGSL §17.5.46). */
const sq = (v: N): N => v.mul(v);

/** Fast deterministic 3D lattice hash in `[0, 1)^3` (6 FMAs + 2 fract, zero trig). */
export const hash33 = (cell: N): N => {
  const p = fract(cell.mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  p.addAssign(dot(p, vec3(p.y, p.x, p.z).add(33.33)));
  return fract(
    vec3(p.x, p.x, p.y)
      .add(vec3(p.y, p.x, p.x))
      .mul(vec3(p.z, p.y, p.x)),
  );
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
const where = (mask: N, value: () => N): N =>
  Fn(() => {
    const out = float(0).toVar();
    If(mask.greaterThan(0), () => {
      out.assign(value());
    });
    return out;
  })().toVar();

export const kitBase = vec3(0.04, 0.044, 0.052);
export const baseMelanin = (tone: N): N => tone.pow(1.35).mul(2.75).add(0.11);

const pelvicMelBase = (look: Look): N =>
  mix(float(0.16), float(0.56), look.tone).add(look.pelvisPigment.mul(0.26)).max(0.05);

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

/** Drop projections that contribute less than this share of a sample. */
const FAINT = 0.004;
const SKIN_FAINT = 0.14;
const GRAIN = 1 / 0.1024; // Primary 102.4 mm repeat of each 2K modular micro-relief layer.
const GRAIN_ALT = 1 / 0.2173; // Incommensurate oblique second octave (reads cleanly at torso & limb distances).
const TINT0_PITCH = 1 / 0.213; // Melanin, reticular capillaries and body hair.
const TINT1_PITCH = 1 / 0.257; // Perifollicular stipple and dry/sebum roughness breakup.
const BODY0_PITCH = 1 / 0.241; // Freckles, lentigines and pinpoint angiomas.
const BODY1_PITCH = 1 / 0.347; // Sparse moles, blemishes and healed micro-scars.
const PUBIC_PITCH = 1 / 0.082; // 82 mm modular 2K pelvic/mons tile (40 um/texel).

/**
 * Shared modular pelvic/mons/pubic shader evaluated identically on both the main body skin
 * and the outer keratinized labia majora of the attached female vulva mesh so shaved pores,
 * emerging curved regrowth, hair-bed grounding, waxed satin sheen, and subtle bikini-line
 * imperfections flow seamlessly across the body-to-vulva join.
 */
function evalPubicSkin(
  pubicMap: THREE.DataArrayTexture,
  look: Look,
  r: N,
  across: N,
  down: N,
  poseSlope: (gradient: N) => N,
  gate: N,
  hairExclusion: N,
) {
  const hairCov = float(0).toVar();
  const subShadow = float(0).toVar();
  const melDelta = float(0).toVar();
  const bloodDelta = float(0).toVar();
  const cavDelta = float(0).toVar();
  const roughDelta = float(0).toVar();
  const coatDelta = float(0).toVar();
  const vellusDelta = float(0).toVar();
  const bump = vec3(0).toVar();
  const pubicHairCol = vec3(0.05).toVar();

  const side = abs(r.x);
  If(
    gate
      .greaterThan(0.002)
      .and(r.y.greaterThan(0.722))
      .and(r.y.lessThan(0.962))
      .and(r.z.greaterThan(0.014))
      .and(side.lessThan(0.138)),
    () => {
      // Biologically calibrated pubic melanin (matches 3D pubic strands in figure.ts 1:1).
      const scalpLuma = look.hair.dot(vec3(0.2126, 0.7152, 0.0722));
      const darken = mix(float(0.92), float(0.76), smoothstep(0.18, 0.58, scalpLuma));
      pubicHairCol.assign(look.hair.mul(darken).clamp(0.014, 0.62));
      const pubicLuma = pubicHairCol.dot(vec3(0.2126, 0.7152, 0.0722));
      const hairDarkness = smoothstep(0.48, 0.03, pubicLuma).toVar();

      // Single isometric curved frontal-to-inferior projection along the mons & majora contour
      // (zero triplanar double-follicle ghosting, downward-pointing regrowth orientation).
      const seedOff = look.seed.xy.mul(vec2(0.37, 0.53));
      const proj = (v: N) => vec2(v.x, v.y.mul(-0.86).sub(v.z.mul(0.51))).mul(PUBIC_PITCH);
      const uv = proj(r).add(seedOff).toVar();
      const du = proj(across).toVar();
      const dv = proj(down).toVar();

      // Broad pelvic/mons/inguinal skin envelope (subtle mottling, micro-vascularity, tension, vellus).
      const pelvicRegion = smoothstep(0.136, 0.068, side)
        .mul(smoothstep(0.724, 0.758, r.y))
        .mul(smoothstep(0.952, 0.882, r.y))
        .mul(smoothstep(0.016, 0.065, r.z))
        .mul(gate)
        .toVar();

      // Hard inguinal V-crease guard (matches `body/pubic.ts` 1:1) so shaved shadow, regrowth
      // and follicles stay strictly inside the mons & outer labia majora (zero inner-thigh spill).
      const ingT = r.y.sub(0.752).div(0.165).clamp(0, 1);
      const ingX = mix(float(0.026), float(0.112), ingT);
      const ingKeep = smoothstep(ingX.add(0.002), ingX.sub(0.012).max(0.012), side).toVar();

      // Anatomical genital clearance (clears inner vulvar cleft or penile root smoothly).
      const pubClear = mix(
        smoothstep(0.019, 0.03, sqrt(sq(side).add(sq(r.y.sub(0.802))))),
        hairExclusion.mul(0.96).oneMinus(),
        look.femalePelvis,
      )
        .mul(ingKeep)
        .toVar();

      // Full natural anatomical follicle zone (used for waxed smooth satin & groomed bikini flanks).
      const natTop = mix(float(0.872), float(0.858), look.femalePelvis)
        .add(
          cos(
            side
              .div(0.058)
              .clamp(0, 1)
              .mul(Math.PI * 0.5),
          ).mul(0.009),
        )
        .sub(sq(side.div(0.062)).mul(0.005));
      const natBot = mix(float(0.784), float(0.744), look.femalePelvis);
      const natTy = smoothstep(natBot, natTop.sub(0.008), r.y);
      const natHalf = mix(
        float(0.03),
        mix(float(0.06), float(0.056), look.femalePelvis),
        natTy,
      ).mul(float(1).sub(smoothstep(natTop.sub(0.022), natTop.add(0.008), r.y).mul(0.22)));
      const baseArea = smoothstep(natHalf.add(0.022), natHalf.sub(0.018).max(0), side)
        .mul(smoothstep(natBot.sub(0.008), natBot.add(0.014), r.y))
        .mul(smoothstep(natTop.add(0.024), natTop.sub(0.022), r.y))
        .mul(smoothstep(0.02, 0.07, r.z))
        .mul(pubClear)
        .mul(gate)
        .toVar();

      // Current style silhouette matched 1:1 to `body/pubic.ts`.
      const topYBase = look.pubicGeom.x;
      const topHalfW = look.pubicGeom.y;
      const botHalfW = look.pubicGeom.z;
      const crisp = look.pubicGeom.w;
      const isStrip = smoothstep(0.02, 0.014, topHalfW);
      const majoraCover = smoothstep(0.011, 0.029, botHalfW);
      const styleBot = mix(
        float(0.784),
        mix(float(0.744), float(0.79), isStrip.max(majoraCover.oneMinus().mul(0.65))),
        look.femalePelvis,
      );
      const arch = cos(
        side
          .div(topHalfW.max(0.018))
          .clamp(0, 1)
          .mul(Math.PI * 0.5),
      )
        .mul(mix(float(0.01), float(0.0025), crisp))
        .sub(sq(side.div(topHalfW.max(0.025))).mul(mix(float(0.0055), float(0.001), crisp)));
      const styleTop = topYBase.add(arch).toVar();
      const sTy = smoothstep(styleBot, styleTop.sub(0.006), r.y);
      const sHalf = mix(botHalfW, topHalfW, sTy)
        .mul(
          float(1).sub(
            smoothstep(styleTop.sub(0.022), styleTop.add(0.006), r.y).mul(
              mix(float(0.22), float(0.04), crisp),
            ),
          ),
        )
        .toVar();
      const latF = mix(float(0.022), float(0.0038), crisp);
      const topF = mix(float(0.025), float(0.0055), crisp);
      const botF = mix(float(0.014), float(0.0065), isStrip);
      const mainStyle = smoothstep(sHalf.add(latF), sHalf.sub(latF.mul(0.85)).max(0), side)
        .mul(smoothstep(styleBot.sub(botF.mul(0.5)), styleBot.add(botF), r.y))
        .mul(smoothstep(styleTop.add(topF), styleTop.sub(topF), r.y))
        .mul(smoothstep(0.02, 0.07, r.z));
      const trailAmt = look.pubicExtra.w;
      const trail = trailAmt
        .mul(0.32)
        .mul(smoothstep(0.017, 0.002, side))
        .mul(smoothstep(0.955, topYBase.sub(0.005), r.y))
        .mul(smoothstep(topYBase.sub(0.02), topYBase.add(0.012), r.y))
        .mul(smoothstep(0.105, 0.132, r.z));
      const belowComm = smoothstep(0.794, 0.778, r.y).mul(look.femalePelvis);
      const lowerFade = mix(float(1), majoraCover, belowComm);
      const styleArea = mainStyle
        .add(trail)
        .clamp(0, 1)
        .mul(pubClear)
        .mul(lowerFade)
        .mul(gate)
        .toVar();

      // Groomed outer bikini flanks on sculpted styles (`triangle`, `landingStrip`).
      const outerGroomed = look.pubicExtra.z;
      const groomedFlanks = baseArea.sub(styleArea).max(0).mul(outerGroomed).toVar();
      const activeFollicleZone = max(styleArea, groomedFlanks).toVar();

      // Guard 4K pelvic atlas fetches strictly to pixels with non-zero pelvic or follicle weight.
      If(max(pelvicRegion, activeFollicleZone).greaterThan(0), () => {
        const p0 = texture(pubicMap, uv).depth(int(0)).grad(du, dv).xyz.toVar();
        const p1 = vec3(0, 0, 0.5).toVar();
        If(activeFollicleZone.greaterThan(0), () => {
          p1.assign(texture(pubicMap, uv).depth(int(1)).grad(du, dv).xyz);
        });
        const p2 = texture(pubicMap, uv).depth(int(2)).grad(du, dv).xyz.toVar();
        const p3 = texture(pubicMap, uv).depth(int(3)).grad(du, dv).xyz.toVar();

        const bedShadow = look.pubicLook.x;
        const stubbleDots = look.pubicLook.y;
        const regrowthMicro = look.pubicLook.z;
        const shaveIrrit = look.pubicLook.w;
        const follicleRelief = look.pubicExtra.x;
        const waxedSatin = look.pubicExtra.y;

        // Gentle organic density variation from Layer 1 B (no blotchy leopard clouds).
        const clump = mix(float(0.78), float(1.12), p1.z).toVar();

        // Mip-preserving contrast lift keeps crisp 0.24 mm shaved follicles & micro-regrowth legible
        // from macro close-up to mid-range views without washing out under trilinear mip filtering.
        const sharpDot = max(p1.x, smoothstep(0.03, 0.3, p1.x).mul(0.68)).toVar();
        const sharpReg = max(p1.y, smoothstep(0.025, 0.3, p1.y).mul(0.76)).toVar();

        // Crisp co-registered shaved root pips + curved emerging micro-regrowth + clean follicular
        // shading under dense hair (smooth subtle bed darkening without spotted orange smudges).
        const dotCov = sharpDot.mul(stubbleDots).mul(mix(float(0.42), float(0.84), hairDarkness));
        const regCov = sharpReg.mul(regrowthMicro).mul(0.9);
        const bedDots = sharpDot.mul(bedShadow).mul(mix(float(0.24), float(0.46), hairDarkness));
        const innerCov = max(max(dotCov, regCov), bedDots).mul(styleArea).mul(clump);
        // Shaved/groomed outer bikini flanks retain faint residual follicular pores.
        const flankCov = sharpDot
          .mul(0.32)
          .mul(groomedFlanks)
          .mul(clump)
          .mul(mix(float(0.32), float(0.78), hairDarkness));
        // Whisper-fine silky transitional vellus along bikini border, lower belly & upper inner thighs.
        const vellusBorder = p3.x
          .mul(pelvicRegion)
          .mul(styleArea.mul(0.8).oneMinus())
          .mul(mix(float(0.08), float(0.18), hairDarkness));
        hairCov.assign(max(max(innerCov, flankCov), vellusBorder).clamp(0, 0.92));

        // Smooth sub-dermal root shadow on freshly shaved skin, light regrowth, and soft ambient
        // hair-bed grounding beneath dense styles (zero blotches, calibrated across Fitzpatrick I-VI).
        subShadow.assign(
          stubbleDots
            .mul(0.34)
            .add(regrowthMicro.mul(0.1))
            .add(bedShadow.mul(0.22))
            .mul(hairDarkness.mul(0.72).add(0.28))
            .mul(styleArea)
            .mul(clump)
            .mul(mix(float(1), float(0.55), look.tone)),
        );

        // Subtle natural pelvic imperfections:
        // - Post-shave / regrowth perifollicular micro-erythema (fair/medium rose, deep warm umber).
        // - Delicate pelvic/inguinal melanin mottling (L2.G) & subtle capillary warmth (L3.G).
        const irritZone = max(styleArea.mul(outerGroomed.oneMinus()), groomedFlanks);
        const irrit = p2.x.mul(shaveIrrit).mul(irritZone).toVar();
        const pelvicMottle = p2.y
          .sub(0.5)
          .mul(pelvicRegion)
          .mul(mix(float(0.048), float(0.13), look.tone));
        const pelvicVasc = p3.y
          .sub(0.48)
          .mul(pelvicRegion)
          .mul(mix(float(0.11), float(0.04), look.tone));
        melDelta.assign(pelvicMottle.add(irrit.mul(mix(float(0.012), float(0.11), look.tone))));
        bloodDelta.assign(pelvicVasc.add(irrit.mul(mix(float(0.19), float(0.03), look.tone))));

        // Co-registered 40 um follicle ostia relief + subtle mons Langer's grain & tension lines.
        const reliefGain = activeFollicleZone
          .mul(follicleRelief)
          .mul(0.64)
          .add(baseArea.mul(waxedSatin).mul(0.14))
          .add(pelvicRegion.mul(0.18))
          .toVar();
        const dU = p0.x.sub(0.5).mul(2);
        const dV = p0.y.sub(0.5).mul(2);
        bump.assign(poseSlope(vec3(dU, dV.mul(-0.86), dV.mul(-0.51))).mul(reliefGain));
        cavDelta.assign(
          p0.z
            .sub(0.5)
            .mul(activeFollicleZone.mul(follicleRelief).mul(0.62).add(pelvicRegion.mul(0.2)))
            .add(p3.z.sub(0.5).mul(pelvicRegion).mul(0.22)),
        );

        // Surface satin luster breakup (velvety smooth waxed mons vs shaved follicular texture vs dense hair bed).
        const satinZone = max(baseArea.mul(waxedSatin), groomedFlanks.mul(waxedSatin.max(0.45)));
        const sheenVar = p2.z.sub(0.5);
        roughDelta.assign(
          satinZone
            .mul(float(-0.052).sub(p2.z.mul(0.034)))
            .add(styleArea.mul(bedShadow).mul(0.042))
            .add(pelvicRegion.mul(sheenVar).mul(0.048)),
        );
        coatDelta.assign(
          satinZone.mul(p2.z.mul(0.038).add(0.014)).sub(styleArea.mul(bedShadow).mul(0.03)),
        );
        vellusDelta.assign(p3.x.mul(pelvicRegion).mul(0.45));
      });
    },
  );

  return {
    hairCov,
    subShadow,
    melDelta,
    bloodDelta,
    cavDelta,
    roughDelta,
    coatDelta,
    vellusDelta,
    bump,
    pubicHairCol,
  };
}

/** Continuous rest-space anatomical region weights shared by body and attached meshes:
 * - `back`: sebaceous upper/mid back, shoulders and outer glutes (Detail Layer 1)
 * - `limb`: follicular thighs, shins, calves, forearms and outer upper arms (Detail Layer 2)
 * - `joint`: pleated knees, elbows, wrists, ankles, knuckles and neck crease band (Detail Layer 3)
 * - `ventral`: Voigt's/Futcher's lighter inner-limb skin (volar arms/wrists, inner thighs/calves)
 */
function bodyRegions(rest: N, flat: N) {
  const r = rest.xyz;
  const back = float(0).toVar();
  const limb = float(0).toVar();
  const joint = float(0).toVar();
  const ventral = float(0).toVar();
  // Entire head above the neck band (r.y > 1.54) has identically zero back/limb/joint/ventral weight.
  If(r.y.lessThan(1.54), () => {
    const ax = abs(r.x);
    const n = normalize(flat).toVar();
    const trunk = smoothstep(0.55, 0.45, rest.w);
    const arm = smoothstep(0.45, 0.55, rest.w);

    // Dorsal sebaceous skin: upper/mid back, shoulder caps, and outer glutes.
    const backTrunk = smoothstep(0.035, -0.055, r.z)
      .mul(smoothstep(0.68, 0.82, r.y))
      .mul(smoothstep(1.45, 1.38, r.y))
      .mul(trunk);
    const shoulderCap = smoothstep(1.27, 1.36, r.y)
      .mul(smoothstep(1.46, 1.4, r.y))
      .mul(smoothstep(0.11, 0.18, ax));
    back.assign(max(backTrunk, shoulderCap).clamp(0, 1));

    // Ventral-dorsal limb polarity (Voigt's/Futcher's line): inner thighs and volar inner arms.
    const legBand = smoothstep(0.82, 0.68, r.y).mul(smoothstep(0.06, 0.13, r.y));
    const innerThigh = legBand
      .mul(smoothstep(0.15, -0.45, n.x.mul(r.x.sign())))
      .mul(smoothstep(0.06, -0.03, r.z).mul(0.35).add(0.65));
    const innerArm = arm.mul(smoothstep(0.54, 0.46, ax)).mul(
      smoothstep(-0.15, 0.55, n.z)
        .mul(0.75)
        .add(smoothstep(0.25, -0.45, n.y).mul(0.25)),
    );
    ventral.assign(max(innerThigh, innerArm).clamp(0, 1));

    // Outer follicular limb skin (thighs, shins, calves, forearms, outer upper arms).
    limb.assign(
      max(legBand, arm.mul(smoothstep(0.56, 0.46, ax)))
        .mul(ventral.mul(0.85).oneMinus())
        .clamp(0, 1),
    );

    // Region-guarded pleated joint/flexor bands (skip 5x exp on non-joint trunk/limbs).
    const jVal = float(0).toVar();
    If(arm.greaterThan(0), () => {
      const elbowJ = exp(
        sq(ax.sub(0.356))
          .add(sq(r.y.sub(1.187)))
          .div(0.0028)
          .negate(),
      ).mul(arm);
      const wristJ = exp(sq(ax.sub(0.528).div(0.036)).negate()).mul(arm);
      const handJ = smoothstep(0.535, 0.585, ax).mul(arm).mul(0.65);
      jVal.assign(max(elbowJ, max(wristJ, handJ)));
    });
    If(r.y.lessThan(0.64), () => {
      const kneeJ = exp(sq(r.y.sub(0.47).div(0.044)).negate()).mul(smoothstep(0.055, 0.105, ax));
      const ankleJ = exp(sq(r.y.sub(0.088).div(0.036)).negate()).mul(smoothstep(0.06, 0.11, ax));
      jVal.assign(max(jVal, max(kneeJ, ankleJ)));
    }).Else(() => {
      If(r.y.greaterThan(1.33), () => {
        const neckJ = exp(sq(r.y.sub(1.438).div(0.032)).negate())
          .mul(smoothstep(0.095, 0.05, ax))
          .mul(0.42);
        jVal.assign(max(jVal, neckJ));
      });
    });
    joint.assign(jVal.clamp(0, 1));
  });

  return { back, limb, joint, ventral };
}

const triplanarWeights = (facing: N, power: 5 | 8, cutoff: number): N =>
  Fn(() => {
    const a = abs(normalize(facing)).toVar();
    const a2 = a.mul(a).toVar();
    const a4 = a2.mul(a2).toVar();
    const w = (power === 8 ? a4.mul(a4) : a4.mul(a)).toVar();
    w.divAssign(w.x.add(w.y).add(w.z));
    // Skin marks must fade continuously where a projection vanishes.
    if (cutoff === SKIN_FAINT) w.assign(w.sub(cutoff).max(0));
    else w.assign(vec3(...[w.x, w.y, w.z].map((v) => v.lessThan(cutoff).select(0, v))));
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
  bodyDecals: "none" | "layer0" | "all" = "all",
) {
  const sides = [(p: N) => p.zy, (p: N) => p.xz, (p: N) => p.xy] as const;
  /** The slope a scan's leaning gives, back on the axes of its side. */
  const axes = [
    (q: N) => vec3(0, q.y, q.x),
    (q: N) => vec3(q.x, 0, q.y),
    (q: N) => vec3(q.x, q.y, 0),
  ] as const;

  // Standard 2D flipY=true cloth/socks projection.
  const lay = (map: THREE.Texture, scale: number, turn = 0, at: N = rest.xyz): Laid => {
    const w = triplanarWeights(facing, 5, FAINT);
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
          .grad(spread(side(across)), spread(side(down)))
          .toVar();
        tone.addAssign(v.xyz.mul(share));
        const q = vec2(v.x.sub(0.5).mul(2), float(0.5).sub(v.y).mul(2));
        const lean = vec2(q.x.mul(c).add(q.y.mul(k)), q.y.mul(c).sub(q.x.mul(k)));
        slope.addAssign(axes[i]!(lean).mul(share));
      });
    });
    return { tone, slope };
  };

  type DetailWeights = { wTorso: N; wBack: N; wLimb: N; wJoint: N };

  // Continuous 4-layer DataArrayTexture detail tap (flipY=false: R-0.5=+dH/dU, G-0.5=+dH/dV),
  // using the same renormalized C^1 region weights as skinBase so strain taps never jump.
  const layDetail = (
    map: THREE.DataArrayTexture,
    weights: DetailWeights,
    scale: number,
    at: N,
    skinWeight?: N,
  ): Laid => {
    const w = skinWeight ?? triplanarWeights(facing, 8, SKIN_FAINT);
    const tone = vec3(0).toVar();
    const slope = vec3(0).toVar();
    const { wTorso, wBack, wLimb, wJoint } = weights;
    sides.forEach((side, i) => {
      const share = [w.x, w.y, w.z][i]!;
      If(share.greaterThan(0), () => {
        const uv = side(at);
        const dx = side(across);
        const dy = side(down);
        const v = vec3(0).toVar();
        const sample = (layer: N, s: number, wt: N) => {
          If(wt.greaterThan(0), () => {
            v.addAssign(
              texture(map, uv.mul(s)).depth(layer).grad(dx.mul(s), dy.mul(s)).xyz.mul(wt),
            );
          });
        };
        sample(int(0), scale, wTorso);
        sample(int(1), scale, wBack);
        sample(int(2), scale, wLimb);
        sample(int(3), scale * 1.12, wJoint);
        tone.addAssign(v.mul(share));
        slope.addAssign(axes[i]!(v.xy.sub(0.5).mul(2)).mul(share));
      });
    });
    return { tone, slope };
  };

  // Shared modular 4-layer detail + 2-layer tint + 2-layer decal evaluator with
  // anti-tiling domain warp and dual golden-ratio pitches.
  const skinBase = (
    scans: Scans,
    rs: N,
    warp: N,
    regions: ReturnType<typeof bodyRegions> | null,
    needBodyL1?: N,
    needSecondOctave?: N,
  ) => {
    const skinWeight = triplanarWeights(facing, 8, SKIN_FAINT);
    const c = Math.cos(0.85);
    const s = Math.sin(0.85);
    const drift = (p: N) =>
      vec2(p.x.mul(c).sub(p.y.mul(s)), p.x.mul(s).add(p.y.mul(c))).mul(GRAIN_ALT);
    const rw = rs.add(warp).toVar();
    const bodyMicro = vec3(0).toVar();
    const bodyCavity = float(0).toVar();
    const pigment = vec3(0).toVar();
    const extraTint = vec3(0).toVar();
    const marks = vec3(0).toVar();
    const marksExtra = vec3(0).toVar();

    // Smooth C^1 partition of unity across all 4 regional detail layers:
    // joint > back > limb > supple torso. Smoothly taper weights <= 0.01 to exact 0 and
    // renormalize so skipping zero-weight fetches is strictly C^1 continuous with unit sum.
    let wTorso: N;
    let wBack: N;
    let wLimb: N;
    let wJoint: N;
    if (regions === null) {
      wTorso = float(1);
      wBack = float(0);
      wLimb = float(0);
      wJoint = float(0);
    } else {
      const rawJoint = regions.joint.clamp(0, 1).toVar();
      const remJ = rawJoint.oneMinus().toVar();
      const rawBack = regions.back.clamp(0, 1).mul(remJ).toVar();
      const rawLimb = regions.limb
        .clamp(0, 1)
        .mul(remJ)
        .mul(regions.back.clamp(0, 1).oneMinus())
        .toVar();
      const rawTorso = float(1).sub(rawJoint).sub(rawBack).sub(rawLimb).max(0).toVar();
      const tTorso = smoothstep(0.01, 0.03, rawTorso).mul(rawTorso).toVar();
      const tBack = smoothstep(0.01, 0.03, rawBack).mul(rawBack).toVar();
      const tLimb = smoothstep(0.01, 0.03, rawLimb).mul(rawLimb).toVar();
      const tJoint = smoothstep(0.01, 0.03, rawJoint).mul(rawJoint).toVar();
      const tSum = tTorso.add(tBack).add(tLimb).add(tJoint).max(1e-5).toVar();
      wTorso = tTorso.div(tSum).toVar();
      wBack = tBack.div(tSum).toVar();
      wLimb = tLimb.div(tSum).toVar();
      wJoint = tJoint.div(tSum).toVar();
    }
    const detailWeights: DetailWeights = { wTorso, wBack, wLimb, wJoint };

    const shares = [skinWeight.x, skinWeight.y, skinWeight.z] as const;
    sides.forEach((side, i) => {
      const share = shares[i]!;
      If(share.greaterThan(0), () => {
        const p = side(rw);
        const pRaw = side(rs);
        const dx = side(across);
        const dy = side(down);
        const arr = (map: THREE.DataArrayTexture, layer: N, uv: N, pitch: number, filter = pitch) =>
          texture(map, uv.mul(pitch)).depth(layer).grad(dx.mul(filter), dy.mul(filter)).xyz;
        const arrDrift = (layer: N) =>
          texture(scans.detail, drift(p)).depth(layer).grad(drift(dx), drift(dy)).xyz.sub(0.5);

        // Smooth 4-layer partition-of-unity primary & oblique second octaves (exact-zero skip).
        const baseD = vec3(0).toVar();
        const b = vec3(0).toVar();
        if (regions === null) {
          baseD.assign(arr(scans.detail, int(0), p, GRAIN, GRAIN * 0.72).sub(0.5));
          b.assign(arrDrift(int(0)));
        } else {
          If(wTorso.greaterThan(0), () => {
            baseD.addAssign(
              arr(scans.detail, int(0), p, GRAIN, GRAIN * 0.72)
                .sub(0.5)
                .mul(wTorso),
            );
            if (needSecondOctave) {
              If(needSecondOctave, () => {
                b.addAssign(arrDrift(int(0)).mul(wTorso));
              });
            } else {
              b.addAssign(arrDrift(int(0)).mul(wTorso));
            }
          });
          If(wBack.greaterThan(0), () => {
            baseD.addAssign(
              arr(scans.detail, int(1), p, GRAIN, GRAIN * 0.72)
                .sub(0.5)
                .mul(wBack),
            );
            b.addAssign(arrDrift(int(1)).mul(wBack));
          });
          If(wLimb.greaterThan(0), () => {
            baseD.addAssign(
              arr(scans.detail, int(2), p, GRAIN, GRAIN * 0.72)
                .sub(0.5)
                .mul(wLimb),
            );
            b.addAssign(arrDrift(int(2)).mul(wLimb));
          });
          If(wJoint.greaterThan(0), () => {
            baseD.addAssign(
              arr(scans.detail, int(3), p, GRAIN * 1.12, GRAIN * 0.8)
                .sub(0.5)
                .mul(wJoint),
            );
            b.addAssign(arrDrift(int(3)).mul(wJoint));
          });
        }

        // flipY=false: R-0.5=+dH/dU, G-0.5=+dH/dV. Undo drift rotation via J^T.
        const first = baseD.xy;
        const second = vec2(b.x.mul(c).add(b.y.mul(s)), b.x.mul(-s).add(b.y.mul(c)));
        const g = first.mul(0.72).add(second.mul(0.46));
        bodyMicro.addAssign(axes[i]!(g).mul(share).mul(2));
        bodyCavity.addAssign(baseD.z.mul(0.7).add(b.z.mul(0.44)).add(0.5).mul(share));

        // Layer 0 tint (clean epidermal melanin, lacy capillaries, 2K body hair) +
        // Layer 1 tint (keratosis stipple in G, dry-vs-sebum micro-roughness breakup in B).
        pigment.addAssign(arr(scans.tint, int(0), p, TINT0_PITCH, TINT0_PITCH * 0.85).mul(share));
        extraTint.addAssign(
          arr(scans.tint, int(1), pRaw, TINT1_PITCH, TINT1_PITCH * 0.9).mul(share),
        );
        if (bodyDecals !== "none") {
          marks.addAssign(arr(scans.body, int(0), pRaw, BODY0_PITCH).mul(share));
          if (bodyDecals === "all") {
            if (needBodyL1) {
              If(needBodyL1, () => {
                marksExtra.addAssign(arr(scans.body, int(1), pRaw, BODY1_PITCH).mul(share));
              });
            } else {
              marksExtra.addAssign(arr(scans.body, int(1), pRaw, BODY1_PITCH).mul(share));
            }
          }
        }
      });
    });
    const reflectance = exp(
      vec3(-0.88, -1.18, -1.36)
        .mul(pigment.x.sub(0.5))
        .add(vec3(0.1, -0.84, -0.66).mul(pigment.y.sub(0.5))),
    );
    const micro = bodyMicro.mul(1.88).toVar();
    return {
      bodyMicro,
      micro,
      bodyCavity,
      reflectance,
      marks,
      marksExtra,
      shafts: pigment.z,
      keratosis: extraTint.y,
      roughBreak: extraTint.z.sub(0.5),
      detailWeights,
      skinWeight,
    };
  };

  return { lay, layDetail, skinBase };
}

/** Resting anatomical flexion lines (wrists, elbows, knees, ankles, axilla, and neck Venus rings).
 * Shades the slope and recess of paired uneven grooves in template metres. */
function flexionLines(site: Site, age: N, slope: N, cavity: N): void {
  const { rest, mottle, across, down } = site;
  const r = rest.xyz;
  const x = abs(r.x);
  const arm = rest.w.greaterThan(0.5).and(x.greaterThan(0.28)).and(x.lessThan(0.58));
  const knee = abs(r.y.sub(0.468)).lessThan(0.058);
  const neck = abs(r.y.sub(1.445)).lessThan(0.048).and(x.lessThan(0.092));
  const ankle = r.y.greaterThan(0.055).and(r.y.lessThan(0.125)).and(x.greaterThan(0.08));
  If(arm.or(knee).or(neck).or(ankle), () => {
    const at = float(0).toVar();
    const axis = vec3(0, 1, 0).toVar();
    const strength = float(0).toVar();
    const extraNeck = float(0).toVar();
    If(arm, () => {
      const wrist = x.greaterThan(0.45);
      const centre = wrist.select(vec3(0.531, 1.018, 0.035), vec3(0.356, 1.187, -0.027));
      const delta = vec3(x, r.y, r.z).sub(centre).toVar();
      const direction = wrist.select(vec3(0.7, -0.67, 0.24), vec3(0.7, -0.71, 0.08));
      axis.assign(direction.mul(vec3(r.x.sign(), 1, 1)));
      at.assign(dot(delta, direction).add(sq(delta.x.add(delta.y)).mul(1.25)));
      // Both anterior antecubital fold and subtle posterior olecranon skin pleats.
      const frontFold = smoothstep(-0.015, 0.026, delta.z);
      const backElbow = wrist.select(float(0), smoothstep(0.0, -0.032, delta.z).mul(0.52));
      strength.assign(wrist.select(0.58, 0.84).mul(max(frontFold, backElbow)));
    }).Else(() => {
      If(knee, () => {
        const d = x.sub(0.135);
        at.assign(r.y.sub(mix(0.469, 0.452, smoothstep(-0.04, 0.04, r.z))).sub(sq(d).mul(3.1)));
        strength.assign(smoothstep(0.066, 0.026, abs(d)).mul(smoothstep(0.01, 0.046, abs(r.z))));
      }).Else(() => {
        If(neck, () => {
          // Two natural curved Venus rings wrapping around the anterior/lateral neck.
          at.assign(r.y.sub(1.438).sub(sq(x).mul(2.5)));
          strength.assign(smoothstep(0.005, 0.055, r.z).mul(0.52));
          extraNeck.assign(float(1));
        }).Else(() => {
          const d = x.sub(0.168);
          at.assign(r.y.sub(0.088).sub(sq(d).mul(2.4)));
          strength.assign(
            smoothstep(0.055, 0.022, abs(d))
              .mul(smoothstep(-0.01, 0.032, r.z))
              .mul(0.48),
          );
        });
      });
    });
    const pixel = max(dot(across, across), dot(down, down));
    const visible = smoothstep(0.0018 ** 2, 0.00048 ** 2, pixel);
    const depth = strength
      .mul(visible)
      .mul(age.mul(0.55).add(0.45))
      .mul(mottle.slow.mul(0.36).add(0.84).clamp(0.22, 1.12));
    const line = at.add(mottle.patch.mul(0.0017)).add(mottle.flake.mul(0.00046));
    const fold = (delta: N, width: number, gain: number) => {
      const d = delta.div(width).toVar();
      const pit = exp(sq(d).negate()).mul(depth).mul(gain).toVar();
      cavity.subAssign(pit);
      slope.addAssign(axis.mul(d.mul(pit).mul(4.6)));
    };
    fold(line, 0.00086, 0.155);
    fold(line.add(mottle.slow.mul(0.0022)).sub(0.0043), 0.00055, 0.085);
    If(extraNeck.greaterThan(0.5), () => {
      fold(line.sub(0.022), 0.00095, 0.11);
    });
  });
}

/** A translucent plate over the nail bed. A thin pink band separates
 * the free edge from the bed. Fade the fine ridges before they alias. */
function nailPlate(
  uv: N,
  dorsal: N,
  skin: N,
  tone: N,
  flake: N,
  nail: N,
  curve: number,
  { across, down }: Pick<Site, "across" | "down">,
): N {
  const u2 = sq(uv.x);
  const edge = max(abs(uv.x), abs(uv.y).add(u2.mul(curve))).toVar();
  nail.assign(smoothstep(1.03, 0.96, edge).mul(dorsal));
  const fold = exp(sq(edge.sub(1.045).div(0.075)).negate()).mul(dorsal);
  const rim = skin.mul(mix(vec3(1), vec3(0.77, 0.6, 0.55), fold));
  const distal = uv.y
    .add(u2.mul(curve * 0.86))
    .add(flake.mul(0.061))
    .toVar();
  const tip = smoothstep(0.77, 0.89, distal);
  const band = exp(sq(distal.sub(0.69).div(0.14)).negate());
  const moon = smoothstep(-0.52, -0.87, uv.y.add(u2.mul(0.56)));
  const pixel = max(dot(across, across), dot(down, down));
  const fine = smoothstep(0.00026 ** 2, 0.00009 ** 2, pixel);
  const along = uv.x.mul(58).add(uv.y.mul(uv.x).mul(1.6)).add(flake.mul(0.72));
  const ridges = sin(along)
    .mul(0.024)
    .add(sin(along.mul(1.63)).mul(0.015));
  const bed = mix(skin, vec3(0.61, 0.29, 0.25).mul(mix(1, 0.56, tone)), 0.57)
    .mul(flake.mul(0.056).add(1).add(ridges.mul(fine)))
    .mul(mix(vec3(1), vec3(0.98, 0.84, 0.81), band));
  const ivory = mix(bed, vec3(0.82, 0.72, 0.61), mix(0.73, 0.46, tone));
  const plate = mix(bed, ivory, tip.mul(0.77).add(moon.mul(0.22)));
  return mix(rim, plate, nail);
}

/** The hairline the roots are planted by, as a shader reads it (`insideHair` in `body/scalp.ts`). */
const hairline = uniformArray([...HAIRLINE], "float");
function insideHair(r: N): N {
  const side = abs(r.x);
  const depth = r.z.sub(0.03);
  const at = atan(side, depth)
    .mul(180 / Math.PI / HAIRLINE_STEP)
    .clamp(0, HAIRLINE.length - 1.001)
    .toVar();
  const i = int(at).toVar();
  const low = hairline.element(i).toVar();
  const high = hairline.element(i.add(1)).toVar();
  const run = sqrt(sq(side).add(sq(depth)))
    .max(0.03)
    .mul((HAIRLINE_STEP * Math.PI) / 180);
  return r.y.sub(mix(low, high, fract(at))).div(sqrt(sq(high.sub(low).div(run)).add(1)));
}

const BODY_PIGMENT = 0.84;
const skinSpecular = (look: Look) => float(0.52).sub(look.tone.mul(0.14));

/** Anatomical sun-protection mask (0 = exposed, 1 = covered) for optional tan lines:
 * 1 = bikini, 2 = onePiece, 3 = shorts, 4 = farmer. Zero cost when code < 0.5. */
function tanProtection(r: N, restW: N, code: N): N {
  const out = float(0).toVar();
  If(code.greaterThan(0.5), () => {
    const ax = abs(r.x);
    const trunk = smoothstep(0.55, 0.45, restW);
    const arm = smoothstep(0.45, 0.55, restW);
    const front = smoothstep(-0.015, 0.035, r.z);
    // 1: Bikini (front cups + thin back band/halter + low V-hip briefs).
    If(code.lessThan(1.5), () => {
      const cups = smoothstep(1.135, 1.155, r.y)
        .mul(smoothstep(1.31, 1.275, r.y))
        .mul(smoothstep(0.175, 0.145, ax))
        .mul(smoothstep(0.008, 0.025, ax).max(smoothstep(1.22, 1.18, r.y)))
        .mul(front)
        .mul(trunk);
      const backBand = smoothstep(1.16, 1.175, r.y)
        .mul(smoothstep(1.225, 1.21, r.y))
        .mul(front.oneMinus())
        .mul(trunk);
      const strap = smoothstep(
        0.014,
        0.007,
        abs(ax.sub(mix(0.072, 0.048, smoothstep(1.28, 1.4, r.y)))),
      )
        .mul(smoothstep(1.27, 1.29, r.y))
        .mul(smoothstep(1.425, 1.405, r.y))
        .mul(front)
        .mul(trunk);
      const topLine = float(0.865).add(smoothstep(0.05, 0.17, ax).mul(0.055));
      const botLine = float(0.71).add(smoothstep(0.045, 0.15, ax).mul(0.11));
      const briefs = smoothstep(botLine, botLine.add(0.018), r.y)
        .mul(smoothstep(topLine.add(0.016), topLine, r.y))
        .mul(trunk);
      out.assign(max(max(cups, backBand), max(strap, briefs)));
    }).Else(() => {
      // 2: One-piece swimsuit (scoop-neck torso + high-leg hip curve + straps).
      If(code.lessThan(2.5), () => {
        const neckCut = mix(float(1.29), float(1.18), front.oneMinus()).add(
          sq(ax.mul(3.2)).mul(0.12),
        );
        const legCut = float(0.705).add(smoothstep(0.045, 0.155, ax).mul(0.145));
        const suit = smoothstep(legCut, legCut.add(0.018), r.y)
          .mul(smoothstep(neckCut.add(0.018), neckCut, r.y))
          .mul(trunk);
        const strap = smoothstep(0.018, 0.01, abs(ax.sub(0.088)))
          .mul(smoothstep(1.24, 1.26, r.y))
          .mul(smoothstep(1.425, 1.405, r.y))
          .mul(trunk);
        out.assign(max(suit, strap));
      }).Else(() => {
        // 3: Athletic tank top + mid-thigh shorts; 4: crew t-shirt (upper sleeves) + knee shorts.
        const isFarmer = code.greaterThan(3.5);
        const hemY = isFarmer.select(float(0.49), float(0.61));
        const neckY = isFarmer.select(float(1.375), float(1.32));
        const torsoCover = smoothstep(hemY, hemY.add(0.022), r.y)
          .mul(smoothstep(neckY.add(0.02), neckY, r.y))
          .mul(trunk);
        const legShorts = smoothstep(hemY, hemY.add(0.022), r.y).mul(smoothstep(0.95, 0.88, r.y));
        const sleeve = isFarmer.select(smoothstep(0.325, 0.302, ax).mul(arm), float(0));
        out.assign(max(max(torsoCover, legShorts), sleeve));
      });
    });
  });
  return out;
}

/** Keep the same pore contrast, indirect light and surface finish either side of a mesh join. */
function skinFinish(look: Look, cavity: N, exposed: N, slow: N, flake: N, roughBreak: N) {
  const sheen = look.skinDetailA.z;
  const grain = look.skinDetailA.w;
  const relief = cavity.sub(0.5).mul(grain.mul(0.28).add(1).clamp(0.58, 1.42)).toVar();
  const recess = relief.negate().max(0).mul(exposed).toVar();
  // Micro-cavity specular occlusion keeps pore valleys, flexion creases and joint pleats
  // from catching flat glassy highlights, breaking up specular across skin micro-relief.
  const specOcc = mix(float(1), smoothstep(0.08, 0.72, cavity), float(0.55));
  return {
    melanin: recess.mul(0.36),
    blood: recess.mul(0.31),
    contrast: relief.mul(1.06),
    specOcc,
    visibility: (sky: N, groove: N = float(0)) =>
      mix(1, sky, 0.72).mul(groove.mul(0.34).add(recess.mul(0.26)).oneMinus()),
    roughness: float(0.55)
      .add(look.tone.mul(0.065))
      .sub(slow.mul(0.022))
      .sub(flake.mul(0.016))
      .add(roughBreak.mul(0.34))
      .sub(sheen.mul(0.11))
      .add(grain.mul(0.032))
      .sub(relief.mul(0.52)),
    coat: float(0.112)
      .sub(recess.mul(0.18))
      .sub(roughBreak.mul(0.22))
      .add(sheen.max(0).mul(0.095))
      .sub(sheen.negate().max(0).mul(0.055)),
  };
}

/** As mip filtering removes surface slopes, restore their variance to both
 * GGX lobes (alpha = roughness²). Use the template footprint within one triangle. */
function filterFinish({ across, down }: Pick<Site, "across" | "down">, rough: N) {
  const footprint = max(dot(across, across), dot(down, down));
  const variance = smoothstep(0.00009 ** 2, 0.00054 ** 2, footprint).mul(0.0058);
  const filtered = (width: N) => sqrt(sqrt(sq(sq(width.max(0.18))).add(variance)));
  return { skin: filtered(rough), film: filtered(rough.mul(0.65).clamp(0.235, 0.46)) };
}

/** What the skin's colour pass settles on its way for the rest of the material. */
const settled = {
  ambient: property("float", "skinAmbient"),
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
function settle(
  material: THREE.MeshPhysicalNodeMaterial,
  site: Site | AttachedSite,
  paint: () => N,
): void {
  material.mrtNode = motionOutput(site.motion, "skin");
  const set = material as unknown as Record<string, N>;
  set.colorNode = Fn(() => {
    // The fallback site is created before this Fn has a stack. Insert its
    // derivatives here so the shader evaluates them across whole pixel quads.
    for (const derivative of site.derivatives ?? []) derivative.toStack();
    const colour = paint().toVar();
    facet.assign(transformNormalToView(site.normal));
    settled.root.assign(sqrt(colour.max(0.0004)));
    return vec4(colour, 1);
  })();
  // Bias shadow lookups along the smooth geometric surface normal instead of the micro-bumped
  // shading normal so skin pores cannot jitter shadow coordinates at grazing angles.
  const smoothWorld = cameraWorldMatrix.mul(vec4(facet, 0)).xyz;
  set.receivedShadowPositionNode = positionWorld.add(smoothWorld.sub(normalWorld).mul(0.0013));
  set.aoNode = settled.ambient;
  set.normalNode = settled.normal;
  set.roughnessNode = settled.roughness;
  set.specularIntensityNode = settled.specular;
  set.metalnessNode = float(0);
  set.clearcoatNode = settled.coat;
  set.clearcoatRoughnessNode = settled.coatRoughness;
  set.clearcoatNormalNode = settled.normal;
  set.sheenNode = settled.sheen;
  set.sheenRoughnessNode = settled.sheenRoughness;
  material.userData.shadowMode = "skin";
  material.setupLightingModel = () =>
    new StudioLighting(settled.root, true, settled.spread, settled.cavity, true) as never;
}

/** Both surfaces meet in a common chart. Keep foreshortening and rotation
 * in its screen-space differentials and limit the footprint at the gutter. */
function areolaPanels(map: THREE.Texture, point: N, across: N, down: N) {
  const uv = point.clamp(0.01, 0.99).toVar();
  const gradient = (d: N) =>
    d
      .mul(float(0.015).div(d.length().max(0.015)))
      .mul(vec2(0.492, 1))
      .toVar();
  const dx = gradient(across);
  const dy = gradient(down);
  const panel = (offset: number) =>
    texture(map, vec2(uv.x.mul(0.492).add(offset), uv.y))
      .grad(dx, dy)
      .xyz.toVar();
  return { normal: panel(0.004), tint: panel(0.504) };
}

/** Canonical 2-panel 4K vulva atlas lookup matching `complexion.py`'s exact half-panel layout
 * (`[0, 0.5]` relief/cavity, `[0.5, 1]` melanin/vascular/moisture), with split-distance-aware
 * gradient clamping so neither the `0.35`/`0.65` chart gutters nor the `0.5` panel seam can bleed. */
function vulvaPanels(map: THREE.Texture, point: N, across: N, down: N) {
  const uv = point.clamp(0.005, 0.995).toVar();
  const splitDist = min(abs(uv.x.sub(0.35)), abs(uv.x.sub(0.65))).toVar();
  const borderDist = min(min(splitDist, min(uv.x, uv.x.oneMinus())), min(uv.y, uv.y.oneMinus()));
  // Keep full texel footprint (including 8x anisotropy & trilinear mips) strictly inside each chart.
  const maxGrad = min(borderDist.mul(0.18), float(0.006)).max(0.0005).toVar();
  const gradient = (d: N) =>
    d
      .mul(maxGrad.div(d.length().max(maxGrad)))
      .mul(vec2(0.5, 1))
      .toVar();
  const dx = gradient(across);
  const dy = gradient(down);
  const panel = (offset: number) =>
    texture(map, vec2(uv.x.mul(0.5).add(offset), uv.y))
      .grad(dx, dy)
      .xyz.toVar();
  return { normal: panel(0), phys: panel(0.5), splitDist };
}

/** Gain for the normal map at both sides of the collar. */
function areolaGain(look: Look, texture: N): N {
  return float(0.72)
    .add(texture.mul(0.52))
    .add(look.cold.mul(0.52))
    .add(look.arousal.mul(0.24))
    .mul(1.16);
}

/** One person's skin and training clothes, wherever `site` says a pixel lies on them. */
export function skinMaterial(look: Look, scans: Scans, site: Site): THREE.MeshPhysicalNodeMaterial {
  const material = new THREE.MeshPhysicalNodeMaterial();
  const glint = property("vec3", "tearReflection");
  (material as unknown as Record<string, N>).emissiveNode = glint;
  // Scans are read and noises worked out only where they show, so all of it is one run of code.
  settle(material, site, () => {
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
    const { lay, layDetail, skinBase } = laying(flat, { rest, across, down });
    /** Reads a scan by a chart of the template that bends, as no scale and turn could tell. */
    const charted = (chart: (r: N) => N) => {
      const uv = chart(r).toVar();
      const right = chart(r.add(across)).sub(uv).toVar();
      const below = chart(r.add(down)).sub(uv).toVar();
      return (map: THREE.Texture) => texture(map, uv).grad(right, below);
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
    const film = tearFilm(look.eyes, r);

    // What cloth and skin leave behind, each worked out only where it shows.
    const colour = vec3(0).toVar();
    const skinBump = vec3(0).toVar();
    const skinRough = float(0).toVar();
    const skinCoat = float(0).toVar();
    const filmRough = float(0.3).toVar();
    const muscleLight = float(1).toVar();
    settled.ambient.assign(1);
    const nail = float(0).toVar();
    const rooted = float(0).toVar();
    const openness = float(1).toVar();

    // Restrict head reads to the front and sides. Hands share the chart attribute.
    const headTheta = float(0).toVar();
    const faceMask = float(0).toVar();
    const earMask = float(0).toVar();
    const vellus = float(0).toVar();
    If(r.y.greaterThan(1.375).and(rest.w.lessThan(0.5)), () => {
      headTheta.assign(atan(r.x, r.z.sub(0.03)));
      faceMask.assign(
        smoothstep(1.375, 1.425, r.y)
          .mul(smoothstep(1.98, 1.72, abs(headTheta)))
          .mul(smoothstep(0.5, 0.2, rest.w)),
      );
      // Dedicated thin-cartilage ear mask anchored to GNM's exact `ears` vertex group
      // (`inRegion(model, "ears")` sets `paint.y = 0.78`; ears have `faceChart.weight = 0`).
      earMask.assign(
        smoothstep(0.064, 0.069, abs(r.x))
          .mul(smoothstep(1.539, 1.546, r.y))
          .mul(smoothstep(1.608, 1.599, r.y))
          .mul(smoothstep(0.011, 0.017, r.z))
          .mul(smoothstep(0.054, 0.047, r.z))
          .mul(smoothstep(0.45, 0.72, paint.y))
          .mul(smoothstep(0.5, 0.2, rest.w)),
      );
    });

    // The folds between and beneath the moving lobes already affect
    // traits.w. Fixed masks are reserved for relief below the control mesh.
    const trunk = smoothstep(0.55, 0.45, rest.w).toVar();
    const paZone = float(0).toVar();
    const paCore = float(0).toVar();
    const paUV = vec2(0).toVar();
    If(
      bareMask
        .greaterThan(0)
        .and(trunk.greaterThan(0))
        .and(abs(r.x).lessThan(0.013))
        .and(abs(r.z.sub(VERGE_Z)).lessThan(0.016)),
      () => {
        const { uv, radius, weight } = perinealChart(r);
        paUV.assign(uv);
        paZone.assign(weight.mul(trunk).mul(bareMask));
        paCore.assign(exp(sq(radius.div(0.0032)).negate()).mul(paZone));
      },
    );

    const spread01 = look.vulvaOuter.y.sub(0.55).div(0.9).clamp(0, 1);
    const vulvaMask = float(0).toVar();
    const hairExclusion = float(0).toVar();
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
        const upperPart = smoothstep(0.062, 0.108, r.z).mul(
          max(float(0), look.vulvaOuter.y.sub(0.98)),
        );
        vulvaMask.assign(
          majoraMask(r, look.vulvaOuter.w).mul(trunk).mul(look.femalePelvis).mul(bareMask),
        );
        // Only grooming needs a central exclusion. The crease itself
        // belongs to the attached surface and has its own geometry.
        const clearWidth = float(0.0048).add(spread01.mul(0.0062)).add(upperPart.mul(0.0028));
        hairExclusion.assign(exp(sq(r.x.div(clearWidth)).negate()).mul(vulvaMask));
        const majCenterX = float(0.0114).add(spread01.mul(0.0086)).add(upperPart.mul(0.0044));
        const majWidth = float(0.0106).add(majFull.sub(0.75).clamp(0, 0.8).mul(0.0038));
        const sulcusX = majCenterX.add(majWidth.mul(1.48));
        labioSulcusOcc.assign(exp(sq(abs(r.x).sub(sulcusX).div(0.0072)).negate()).mul(vulvaMask));
      },
    );

    const region = areolaPatch(look, r, trunk);
    const isLeftBreast = region.left;
    const nippleTone = isLeftBreast.select(look.nippleTone.xy, look.nippleTone.zw);
    const nippleProps = isLeftBreast.select(look.nippleLeft, look.nippleRight);
    const inframammary = float(0).toVar();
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
        If(traits.z.greaterThan(0.0025), () => {
          inframammary.assign(lowerBreastFold(look, r, region.center.y, traits.z).mul(chestFront));
        });
      },
    );
    // Subtle anatomical macro-cavity occlusion for sculpted body hollows outside `folds.ts`
    // (navel bowl, suprasternal notch, spinal furrow, Venus dimples, axilla crease).
    const landmarkOcc = float(0).toVar();
    If(
      bareMask
        .greaterThan(0)
        .and(trunk.greaterThan(0.05))
        .and(r.y.greaterThan(0.84))
        .and(r.y.lessThan(1.44)),
      () => {
        const axL = abs(r.x);
        const navelBowl = exp(
          sq(axL.div(0.011))
            .add(sq(r.y.sub(1.0165).div(0.013)))
            .negate(),
        )
          .mul(smoothstep(0.085, 0.122, r.z))
          .mul(0.42);
        const sternalNotch = exp(
          sq(axL.div(0.022))
            .add(sq(r.y.sub(1.376).div(0.016)))
            .negate(),
        )
          .mul(smoothstep(0.04, 0.085, r.z))
          .mul(0.16);
        const spineFurrow = exp(sq(axL.div(0.02)).negate())
          .mul(smoothstep(0.88, 1.0, r.y))
          .mul(smoothstep(1.38, 1.24, r.y))
          .mul(smoothstep(-0.02, -0.075, r.z))
          .mul(0.14);
        const venusDimple = exp(
          sq(axL.sub(0.052).div(0.014))
            .add(sq(r.y.sub(0.955).div(0.015)))
            .negate(),
        )
          .mul(smoothstep(-0.03, -0.075, r.z))
          .mul(0.1);
        const axillaFold = exp(
          sq(axL.sub(0.172).div(0.028))
            .add(sq(r.y.sub(1.292).div(0.028)))
            .negate(),
        )
          .mul(smoothstep(0.028, -0.022, r.z))
          .mul(0.22);
        landmarkOcc.assign(
          max(max(navelBowl, sternalNotch), max(max(spineFurrow, venusDimple), axillaFold))
            .mul(trunk)
            .mul(bareMask),
        );
      },
    );
    const localOpen = paCore
      .mul(0.66)
      .oneMinus()
      .mul(labioSulcusOcc.mul(0.24).oneMinus())
      .mul(landmarkOcc.oneMinus())
      .toVar();
    openness.assign(traits.w.mul(localOpen).clamp(0.02, 1));
    const microOcc = float(1).toVar();
    If(look.scalp.greaterThan(0).and(r.y.greaterThan(1.5)), () => {
      const { x: part, y: recession, z: thinning, w: twins } = look.hairline;
      const temples = smoothstep(0, 0.048, abs(r.x)).mul(smoothstep(0.087, 0.055, abs(r.x)));
      const peak = smoothstep(0.023, 0, abs(r.x)).mul(0.0025);
      const boundary = insideHair(r)
        .add(sin(r.x.mul(243).add(r.z.mul(155))).mul(0.0014))
        .add(peak.sub(recession.mul(temples.add(0.38))).mul(smoothstep(0.05, 0.11, r.z)));
      // The line the roots leave open (`partAt` in `body/scalp.ts`), to the whorl or the nape.
      const [wx, , wz] = WHORL;
      const ahead = mix(wx, part, smoothstep(wz, 0.045, r.z))
        .add(sin(r.z.mul(61)).mul(0.0014))
        .add(sin(r.z.mul(198)).mul(0.0005));
      const divide = r.z.lessThan(wz).select(smoothstep(-0.05, wz, r.z).mul(partAt(0, wz)), ahead);
      const gap = smoothstep(sin(r.z.mul(537)).mul(0.00045).add(0.0019), 0, abs(r.x.sub(divide)))
        .mul(max(smoothstep(wz, 0.02, r.z), twins))
        .mul(max(smoothstep(1.63, 1.67, r.y), twins))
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
      const { slow, patch, flake } = mottle;
      const molesAmt = look.skinDetailA.x;
      const sunAmt = look.skinDetailA.y;
      const grainAmt = look.skinDetailA.w;
      const vascAmt = look.skinDetailB.x;
      const striaeAmt = look.skinDetailB.y;
      const blemishAmt = look.skinDetailB.z;
      const bodyHairAmt = look.skinDetailB.w;
      const scarAmt = look.skinDetailC.y;
      const freckleMode = look.skinDetailC.z;
      const tanMode = look.skinDetailC.w;

      const frontFace = faceMask
        .mul(smoothstep(1.05, 0.45, abs(headTheta)))
        .mul(smoothstep(1.48, 1.53, r.y))
        .toVar();
      const needBodyL1 = frontFace
        .lessThan(0.999)
        .and(molesAmt.greaterThan(0.02).or(blemishAmt.greaterThan(0)).or(scarAmt.greaterThan(0)))
        .toVar();
      // On frontFace (`weight == 1`), `bodyCavity` is overwritten by facial pores/creases and
      // `bodyMicro` is scaled by 0.17, so the oblique second body-detail octave is redundant.
      const needSecondOctave = frontFace.lessThan(0.99).toVar();

      const regions = bodyRegions(rest, flat);
      const warp = vec3(slow, patch, flake).mul(0.0045).toVar();
      const {
        bodyMicro,
        micro,
        bodyCavity,
        reflectance,
        marks,
        marksExtra,
        shafts,
        keratosis,
        roughBreak,
        detailWeights,
        skinWeight,
      } = skinBase(scans, rs, warp, regions, needBodyL1, needSecondOctave);
      const cavity = bodyCavity.toVar();
      const faceMel = float(0).toVar();
      const faceBlood = float(0).toVar();
      const faceSebum = float(0).toVar();
      const lining = float(0).toVar();
      const fineTone = float(0).toVar();

      If(faceMask.greaterThan(0), () => {
        const { at, right, below } = site.headChart();
        lining.assign(at.w);
        const weight = at.z.mul(faceMask).mul(lining.oneMinus()).toVar();
        If(weight.greaterThan(0), () => {
          const physiology = texture(scans.face, at.xy)
            .grad(right, below)
            .xyz.sub(0.5)
            .mul(weight)
            .toVar();
          const front = smoothstep(0.075, 0.118, r.z).mul(weight).toVar();
          const layer = vec4(0).toVar();
          If(front.greaterThan(0), () => {
            const paintScale = vec2(...FACE_PAINT_SCALE);
            layer.assign(
              texture(look.facePaint, r.xy.mul(paintScale).add(vec2(...FACE_PAINT_ORIGIN)))
                .grad(across.xy.mul(paintScale), down.xy.mul(paintScale))
                .sub(128 / 255)
                .mul(front),
            );
          });
          faceMel.assign(physiology.x.add(layer.x.mul(255 / 92)));
          faceBlood.assign(physiology.y.add(layer.y.mul(255 / 240)));
          faceSebum.assign(
            physiology.z
              .add(front.mul(look.finish.y.mul(0.04).add(0.115)))
              .add(layer.z.mul(255 / 240)),
          );

          // The two resolutions are the same surface. Vary pore placement
          // between people without moving the lip border or the folds.
          const shift = sin(look.seed.xy.mul(43)).mul(0.003).mul(lips.oneMinus());
          const pores = look.atlas.map
            .sample(at.xy.add(shift))
            .grad(right.mul(0.62), below.mul(0.62))
            .xyz.sub(0.5)
            .toVar();
          const brow = smoothstep(1.619, 1.635, r.y);
          const canthus = smoothstep(0.032, 0.048, abs(r.x)).mul(
            smoothstep(0.023, 0.006, abs(r.y.sub(1.603))),
          );
          const expression = brow.mul(look.expression.y).add(canthus.mul(look.expression.x));
          const creasing = look.maturity.y
            .mul(0.78)
            .add(look.maturity.z.mul(0.64))
            .add(0.045)
            .add(expression.mul(0.43))
            .add(look.finish.z.mul(0.2))
            .clamp(0, smoothstep(1.565, 1.586, r.y).mul(0.5).add(1.2))
            .mul(mottle.patch.mul(0.38).add(0.93).clamp(0.55, 1.2))
            .toVar();
          // Near the forehead one chart unit spans 192 mm vertically.
          const warpY = float(0).toVar();
          If(r.y.greaterThan(1.619), () => {
            warpY.assign(
              foreheadY(r, look.seed)
                .sub(r.y)
                .mul(1 / 0.192),
            );
          });
          const drift = vec2(mottle.slow, mottle.patch).mul(0.0034).mul(brow.oneMinus());
          // The age atlas uses a 0.36 cheek slope. Map the personalised
          // lateral shift into UV using the local rest-space differential.
          const foldSlope = r.x.greaterThan(0).select(look.cheeks.z, look.cheeks.x);
          const shiftX = r.y
            .sub(1.56)
            .mul(foldSlope.sub(0.36))
            .mul(r.x.sign())
            .mul(smoothstep(0.012, 0.022, abs(r.x)))
            .mul(smoothstep(0.041, 0.029, abs(r.x)))
            .mul(smoothstep(1.522, 1.539, r.y))
            .mul(smoothstep(1.57, 1.56, r.y));
          const det = across.x.mul(down.y).sub(across.y.mul(down.x));
          const foldWarp = right
            .mul(down.y)
            .sub(below.mul(across.y))
            .mul(shiftX.mul(det.sign()).div(abs(det).max(1e-10)))
            .clamp(-0.02, 0.02);
          const lines = texture(scans.faceAge, at.xy.add(drift).add(vec2(0, warpY)).add(foldWarp))
            .grad(right, below)
            .xyz.sub(0.5)
            .mul(creasing)
            .toVar();

          // Invert the local UV differential. Both encoded slopes point
          // along increasing chart coordinates, even beside the nose.
          const orientation = right.x.mul(below.y).sub(right.y.mul(below.x)).sign();
          const du = normalize(
            across
              .mul(below.y)
              .sub(down.mul(right.y))
              .mul(orientation)
              .add(vec3(1e-14, 0, 0)),
          );
          const dv = normalize(
            down
              .mul(right.x)
              .sub(across.mul(below.x))
              .mul(orientation)
              .add(vec3(0, 1e-14, 0)),
          );
          const grain = pores
            .mul(lips.mul(0.21).oneMinus())
            .mul(
              look.finish.x
                .mul(0.12)
                .add(layer.w.mul(255 / 240))
                .add(look.maturity.x.mul(-0.19).add(look.maturity.z.mul(0.16)).add(1))
                .clamp(0.5, 1.66),
            )
            .toVar();
          const slope = grain.xy.mul(3.2).add(lines.xy.mul(3.05));
          const skin = du.mul(slope.x).add(dv.mul(slope.y));
          micro.assign(mix(micro, skin.add(bodyMicro.mul(0.17)), weight));
          fineTone.assign(grain.z.mul(1.26).add(lines.z.mul(0.82)).mul(weight));
          cavity.assign(mix(bodyCavity, grain.z.add(lines.z.mul(1.05)).add(0.5), weight));
          vellus.assign(
            weight
              .mul(frontFace)
              .mul(smoothstep(0.026, 0.053, abs(r.x)))
              .mul(smoothstep(1.61, 1.58, r.y))
              .mul(smoothstep(1.49, 1.51, r.y)),
          );
        });
        // Only generate these nodes for a named ear site. The template's
        // depth separates the folded rim from the skin behind it.
        if (look.earMark) {
          const d = r.sub(look.earMark.xyz).div(vec3(0.003, 0.0025, 0.003));
          faceMel.addAssign(sq(dot(d, d).oneMinus().max(0)).mul(look.earMark.w).mul(0.63));
        }
        if (look.earScar) {
          const d = r.sub(look.earScar.xyz).div(vec3(0.003, 0.009, 0.002));
          const fade = dot(d, d).oneMinus().max(0).mul(look.earScar.w);
          faceMel.subAssign(sq(fade).mul(0.14));
          faceBlood.addAssign(fade.mul(0.1));
        }
      });
      flexionLines(site, look.age, micro, cavity);
      cavity.assign(cavity.clamp(0.08, 0.94));

      // Local, origin-independent, frame-transported anisotropic pore elongation along the 3D tension axis.
      const stretchDir = vec3(0, 1, 0).toVar();
      If(skinStretch.greaterThan(0.0005), () => {
        const { tU, tV } = tangentBasis(normalize(flat).toVar());
        stretchDir.assign(tU.mul(cos(stretchAngle)).add(tV.mul(sin(stretchAngle))));
        const wElong = smoothstep(0, 0.06, skinStretch).mul(0.55).mul(frontFace.oneMinus()).toVar();
        // Skip the 2x triplanar detail fetches on the front face (where wElong == 0).
        If(wElong.greaterThan(0), () => {
          const dTap = stretchDir.mul(skinStretch.mul(0.0014)).toVar();
          const tapP = layDetail(
            scans.detail,
            detailWeights,
            GRAIN,
            rs.add(warp).add(dTap),
            skinWeight,
          );
          const tapM = layDetail(
            scans.detail,
            detailWeights,
            GRAIN,
            rs.add(warp).sub(dTap),
            skinWeight,
          );
          const elongSlope = tapP.slope.add(tapM.slope).mul(0.5);
          const elongCav = tapP.tone.z.add(tapM.tone.z).mul(0.5);
          micro.assign(mix(micro, elongSlope, wElong));
          cavity.assign(mix(cavity, elongCav, wElong));
        });
      });

      const paTex = vec3(0.5).toVar();
      const paBump = vec3(0).toVar();
      If(paZone.greaterThan(0), () => {
        const uv = paUV.div(0.028).add(0.5).clamp(0.01, 0.99);
        // Clamp analytic footprint <= 0.015 so mipmaps never cross the 0.5 atlas panel boundary.
        const paG = max(across.length(), down.length()).div(0.028).min(0.015).toVar();
        paTex.assign(
          texture(scans.areola, vec2(uv.x.mul(0.492).add(0.004), uv.y)).grad(
            vec2(paG.mul(0.492), float(0)),
            vec2(float(0), paG),
          ).xyz,
        );
        const lateral = look.hipFrame.mul(vec4(1, 0, 0, 0)).xyz;
        const paTanX = normalize(lateral.sub(n0.mul(dot(n0, lateral))).add(vec3(1e-6, 0, 0)));
        const paTanY = cross(n0, paTanX);
        paBump.assign(
          paTanX
            .mul(paTex.x.sub(0.5).mul(2))
            .add(paTanY.mul(float(0.5).sub(paTex.y).mul(2)))
            .mul(paZone)
            .mul(0.78),
        );
      });
      const labiaShade = where(vulvaMask, () =>
        exp(sq(r.x.div(float(0.021).add(spread01.mul(0.006)))).negate()).mul(vulvaMask),
      );

      // Modular 2K decal fields (freckles, lentigines, capillaries, moles, blemishes, scars)
      // plus sun-exposure tan lines, perifollicular limb stipple, and anatomical stretch marks.
      const exposed = lips
        .oneMinus()
        .mul(lining.oneMinus())
        .mul(paint.z.oneMinus())
        .mul(rooted.oneMinus())
        .toVar();
      const upper = rest.w.mul(smoothstep(1.03, 1.22, r.y));
      const tanCover = tanProtection(r, rest.w, tanMode).toVar();
      const effSunAmt = max(sunAmt, tanMode.greaterThan(0.5).select(float(0.52), float(0))).toVar();
      const sunRaw = max(paint.w, upper.mul(0.36)).mul(exposed).mul(tanCover.oneMinus()).toVar();
      const sun = sunRaw.mul(effSunAmt.mul(1.15).add(0.38)).toVar();

      const cluster = patch.mul(0.46).add(slow.mul(0.24)).add(0.84).clamp(0.26, 1.18);
      const bridge = frontFace.mul(smoothstep(0.042, 0.008, abs(r.y.sub(1.576))));
      const shoulders = smoothstep(1.24, 1.38, r.y).mul(smoothstep(1.5, 1.41, r.y));
      const autoFreckle = max(bridge, max(paint.w.mul(0.62), shoulders.mul(0.78)));
      const upperBody = max(smoothstep(1.05, 1.24, r.y), rest.w);
      const shoulderFreckle = max(
        bridge,
        max(
          shoulders.mul(0.92),
          max(
            rest.w.mul(smoothstep(0.54, 0.22, abs(r.x))).mul(0.7),
            paint.w.mul(upperBody).mul(0.75),
          ),
        ),
      );
      const bodyFreckle = max(bridge, float(0.72).mul(regions.ventral.mul(0.38).oneMinus()));
      const freckleZone = freckleMode
        .lessThan(0.5)
        .select(
          autoFreckle,
          freckleMode
            .lessThan(1.5)
            .select(bridge, freckleMode.lessThan(2.5).select(shoulderFreckle, bodyFreckle)),
        )
        .toVar();
      const freckly = marks.x
        .mul(cluster)
        .mul(
          freckleZone
            .mul(mix(look.freckles, look.faceFreckles.mul(0.71), frontFace))
            .add(bridge.mul(look.makeup.freckles))
            .clamp(),
        )
        .mul(exposed);
      const sunSpots = marks.y
        .mul(sun)
        .mul(smoothstep(0.18, 0.92, look.age).add(0.16).mul(effSunAmt.mul(0.85).add(0.45)))
        .mul(slow.mul(0.32).add(0.7).clamp(0.18, 0.98));
      const capillaries = marks.z.mul(exposed).mul(paint.y.mul(0.24).add(0.22));

      // Crisp 2K melanocytic moles/nevi (body L1.R), subtle body blemishes (L1.G),
      // and healed linear micro-scars (L1.B). `molesAmt` controls spatial density & threshold so
      // even low defaults render a tasteful handful of crisp, real beauty marks rather than ghosts.
      const moleField = mottle.mole.mul(0.5).add(0.5);
      const moleKeep = smoothstep(
        float(0.94).sub(molesAmt.mul(1.12)),
        float(1.14).sub(molesAmt.mul(0.92)),
        moleField,
      );
      const mole = marksExtra.x
        .mul(moleKeep)
        .mul(smoothstep(0.02, 0.22, molesAmt))
        .mul(exposed)
        .mul(frontFace.oneMinus())
        .toVar();
      // Subtle perifollicular stippling on outer limbs/glutes + sparse upper-body blemishes.
      // Scales strictly to 0 when `skin.blemishes == 0` so explicit denials stay clear.
      const kpZone = max(regions.limb, regions.back.mul(0.55))
        .mul(exposed)
        .mul(frontFace.oneMinus());
      const kpStipple = keratosis
        .mul(kpZone)
        .mul(blemishAmt.mul(1.05))
        .mul(smoothstep(0.08, 0.92, look.tone).mul(0.45).oneMinus())
        .toVar();
      const bodyBlemishZone = max(
        regions.back,
        max(regions.limb.mul(0.55), smoothstep(1.12, 1.38, r.y).mul(trunk)),
      )
        .mul(exposed)
        .mul(frontFace.oneMinus());
      const bodyBlemish = marksExtra.y.mul(blemishAmt).mul(bodyBlemishZone).toVar();
      const bodyScar = marksExtra.z.mul(scarAmt).mul(exposed).mul(frontFace.oneMinus()).toVar();

      // Organic anatomical stretch marks (striae distensae) on hips, outer thighs, glutes,
      // lower abdomen (boosted by pregnancy) and lower/lateral breasts.
      const striae = float(0).toVar();
      If(striaeAmt.greaterThan(0.01).and(frontFace.lessThan(0.95)), () => {
        const ax = abs(r.x);
        const hipOuter = smoothstep(0.58, 0.72, r.y)
          .mul(smoothstep(1.0, 0.86, r.y))
          .mul(smoothstep(0.095, 0.145, ax));
        const gluteZone = smoothstep(0.68, 0.79, r.y)
          .mul(smoothstep(1.0, 0.87, r.y))
          .mul(smoothstep(0.01, -0.05, r.z))
          .mul(trunk);
        const lowerBelly = smoothstep(0.84, 0.93, r.y)
          .mul(smoothstep(1.09, 0.99, r.y))
          .mul(smoothstep(0.04, 0.1, r.z))
          .mul(smoothstep(0.16, 0.05, ax))
          .mul(trunk)
          .mul(look.pregnancy.mul(0.9).add(0.45));
        const lowerBreast = smoothstep(1.08, 1.16, r.y)
          .mul(smoothstep(1.3, 1.21, r.y))
          .mul(smoothstep(0.025, 0.09, r.z))
          .mul(smoothstep(0.04, 0.12, ax))
          .mul(trunk)
          .mul(look.bust.mul(0.75));
        const zone = max(max(hipOuter, gluteZone), max(lowerBelly, lowerBreast))
          .mul(exposed)
          .toVar();
        If(zone.greaterThan(0.01), () => {
          const striaeUv = vec2(
            atan(rs.x, rs.z.add(0.001)).mul(0.24).add(rs.x.mul(1.8)),
            rs.y.mul(4.1),
          );
          const sDx = vec2(across.x.mul(2.1).add(across.z.mul(1.2)), across.y.mul(4.1));
          const sDy = vec2(down.x.mul(2.1).add(down.z.mul(1.2)), down.y.mul(4.1));
          const rawS = texture(scans.tint, striaeUv).depth(int(1)).grad(sDx, sDy).x;
          striae.assign(rawS.mul(zone).mul(striaeAmt).clamp(0, 1));
        });
      });

      const dry = patch
        .mul(0.32)
        .add(flake.mul(0.16))
        .add(0.42)
        .clamp(0, 1)
        .mul(paint.w.mul(0.65).add(0.35))
        .mul(exposed)
        .mul(mix(0.24, 1, look.age))
        .add(regions.joint.mul(0.22))
        .clamp(0, 1)
        .toVar();

      // Fit the finish to the same signed contour that shapes the mesh.
      // Tension smooths the exposed crests. Intermuscular grooves collect
      // less reflected light. Leave light direction to the physical material.
      const arms = rest.w.mul(smoothstep(0.57, 0.48, abs(r.x)));
      // The thighs meet the trunk at the top of the leg band. Fade the
      // inner edges out there, while retaining the full width of the knees.
      const midline = smoothstep(0.62, 0.68, r.y).mul(smoothstep(0.08, 0.035, abs(r.x)));
      const legs = smoothstep(0.12, 0.23, r.y)
        .mul(smoothstep(0.84, 0.7, r.y))
        .mul(midline.oneMinus())
        .toVar();
      const torso = smoothstep(0.91, 1.02, r.y)
        .mul(smoothstep(1.425, 1.39, r.y))
        .mul(trunk)
        .mul(smoothstep(0.006, 0.0005, traits.z));
      const lean = max(max(arms, legs), torso)
        .mul(smoothstep(27, 4, traits.x))
        .toVar();
      const crest = traits.y.mul(0.32).clamp(0, 1).mul(lean).toVar();
      const groove = traits.y.mul(-0.5).clamp(0, 1).mul(lean).toVar();
      const defined = lean.mul(look.muscle).mul(0.69).add(crest.mul(0.55)).clamp().toVar();
      muscleLight.assign(crest.mul(0.38).sub(groove.mul(0.35)).add(1));

      // Photorealistic 4K macro areola & peri-areolar maps + synced 3D Montgomery's tubercles.
      const insideArBox = float(0).toVar();
      const areola = float(0).toVar();
      const areolaVasc = float(0).toVar();
      const montCrown = float(0).toVar();
      const montMoat = float(0).toVar();
      const arPucker = float(0).toVar();
      const arCav = float(0).toVar();
      const areolaBump = vec3(0).toVar();
      If(region.inside, () => {
        const arRx = isLeftBreast.select(look.reliefLeft.x, look.reliefRight.x).toVar();
        const arRy = arRx.mul(mix(0.94, 1, look.female)).toVar();
        const plane = areolaPlane(look, isLeftBreast, region.dx, region.dy);
        const spanX = arRx.mul(3.1).toVar();
        const spanY = arRy.mul(3.1).toVar();
        const angle = isLeftBreast.select(look.nippleAngle.x, look.nippleAngle.y);
        const arCos = cos(angle).toVar();
        const arSin = sin(angle).toVar();
        const rotate = (p: N) => {
          const u = p.x.div(spanX);
          const v = p.y.div(spanY);
          return vec2(u.mul(arCos).sub(v.mul(arSin)), u.mul(arSin).add(v.mul(arCos))).toVar();
        };
        const rotated = rotate(plane);
        insideArBox.assign(
          smoothstep(0.49, 0.44, max(abs(rotated.x), abs(rotated.y))).mul(region.weight),
        );
        If(insideArBox.greaterThan(0), () => {
          // Columns of the fitted chart, including the mirror on the right.
          const hand = isLeftBreast.select(float(1), float(-1));
          const xAxis = areolaPlane(look, isLeftBreast, hand, float(0));
          const yAxis = areolaPlane(look, isLeftBreast, float(0), float(1));
          const delta = (d: N) => rotate(xAxis.mul(d.x).add(yAxis.mul(d.y)));
          const { normal: arNormTex, tint: arTintTex } = areolaPanels(
            scans.areola,
            rotated.add(0.5),
            delta(across),
            delta(down),
          );

          // Border softness shapes the organic melanin perimeter: crisp tidy rim (petite) to feathered halo (saucer).
          const borderSoft = nippleProps.x;
          const nipTexAmt = nippleProps.y;
          const edgeHalf = mix(float(0.09), float(0.44), borderSoft);
          const edgeMask = smoothstep(
            float(0.5).sub(edgeHalf),
            float(0.5).add(edgeHalf),
            arTintTex.x,
          );
          const internalMottle = arTintTex.x.sub(0.84).mul(0.3).add(1).clamp(0.74, 1.12);
          areola.assign(edgeMask.mul(internalMottle).clamp(0, 1).mul(insideArBox));
          areolaVasc.assign(arTintTex.y.mul(insideArBox));

          // Smooth-muscle contraction puckering from Right Panel B (strong in Cold, moderate in Aroused).
          const puckerDrive = look.cold
            .mul(0.95)
            .add(look.arousal.mul(0.4))
            .mul(mix(float(0.55), float(1.35), nipTexAmt))
            .toVar();
          const puckerWave = arTintTex.z.sub(0.5).mul(2).mul(puckerDrive);
          arPucker.assign(puckerWave.mul(insideArBox));

          // Use the same tubercles as the displaced surface.
          const mont = montgomeryField(
            plane.x,
            plane.y,
            arRx,
            look.seed,
            nippleProps.z,
            look.cold,
            look.arousal,
            isLeftBreast,
          );
          montCrown.assign(mont.crown.mul(insideArBox));
          montMoat.assign(mont.moat.mul(insideArBox));

          // Micro-cavity combines 4K normal cavity, smooth-muscle pucker furrows, and soft tubercle sulcus.
          arCav.assign(
            arNormTex.z
              .sub(0.5)
              .mul(mix(float(0.84), float(1.36), nipTexAmt))
              .add(puckerWave.mul(0.11))
              .sub(mont.moat.mul(0.05))
              .mul(insideArBox),
          );

          // The atlas encodes directions, not heights. The gradient
          // of atlas V is perpendicular to the lines of constant V.
          // Carry it through the fitted chart to get the same unit
          // tangent frame as the attached mesh, even on a wide patch.
          const toLive = (g: N) => site.poseSlope(vec3(dot(xAxis, g), dot(yAxis, g), 0));
          const gradV = toLive(vec2(arSin.mul(spanY).div(spanX), arCos)).toVar();
          const tanV = gradV.div(gradV.length().max(1e-6)).toVar();
          const tanU = cross(tanV, n0).mul(hand);
          const mapped = tanU
            .mul(arNormTex.x.sub(0.5).mul(2))
            .add(tanV.mul(float(0.5).sub(arNormTex.y).mul(2)));
          const radLen = max(sqrt(sq(plane.x).add(sq(plane.y))), float(1e-4));
          const puckerU = plane.x
            .mul(0.75)
            .sub(plane.y.mul(0.45))
            .div(radLen)
            .mul(puckerWave)
            .mul(0.16);
          const puckerV = plane.y
            .mul(0.75)
            .add(plane.x.mul(0.45))
            .div(radLen)
            .mul(puckerWave)
            .mul(0.16);
          const gain = insideArBox.mul(areolaGain(look, nipTexAmt)).toVar();
          // The puckering and tubercles are physical height gradients.
          // The fine mesh already carries most of the tubercle relief.
          const relief = vec2(puckerU, puckerV)
            .mul(gain)
            .add(vec2(mont.gradU, mont.gradV).mul(0.24));
          areolaBump.assign(mapped.mul(gain).add(toLive(relief)));
        });
      });

      // Subtle physiological vasocongestion flush (arousal: chest, neck, cheeks, ears)
      // and cold livedo / acral rosiness (knees, elbows, ears, nose, knuckles).
      const arousalFlush = float(0).toVar();
      If(look.arousal.greaterThan(0).and(r.y.greaterThan(1.12)), () => {
        const decollete = smoothstep(1.12, 1.36, r.y)
          .mul(smoothstep(1.5, 1.38, r.y))
          .mul(smoothstep(0.02, 0.1, r.z))
          .mul(trunk)
          .mul(patch.mul(0.18).add(0.92).clamp(0.65, 1.15));
        arousalFlush.assign(
          look.arousal.mul(max(max(decollete, faceMask.mul(0.55)), earMask.mul(0.7))).mul(0.17),
        );
      });

      // Full-body anatomical joint, flexor, crease & landmark pigmentation calibrated across Fitzpatrick I-VI:
      // knees (patella + popliteal), elbows (olecranon + antecubital), axilla, inner thighs,
      // ankle/heel, posterior neck, knuckles, navel bowl, and subtle linea alba / linea nigra.
      const jointPigment = float(0).toVar();
      const axR = abs(r.x);
      If(r.y.greaterThan(0.32).and(r.y.lessThan(0.62)), () => {
        const patella = exp(sq(r.y.sub(0.475).div(0.036)).negate())
          .mul(smoothstep(0.0, 0.05, r.z))
          .mul(smoothstep(0.06, 0.11, axR));
        const popliteal = exp(sq(r.y.sub(0.462).div(0.026)).negate())
          .mul(smoothstep(0.0, -0.042, r.z))
          .mul(smoothstep(0.06, 0.11, axR))
          .mul(0.58);
        jointPigment.assign(max(patella, popliteal));
      }).Else(() => {
        If(r.y.greaterThan(1.04).and(r.y.lessThan(1.38)), () => {
          const elbow = exp(
            sq(axR.sub(0.356))
              .add(sq(r.y.sub(1.187)))
              .div(0.0015)
              .negate(),
          ).mul(smoothstep(0.03, -0.02, r.z).mul(0.7).add(0.3));
          const axilla = exp(
            sq(axR.sub(0.172).div(0.032))
              .add(sq(r.y.sub(1.292).div(0.032)))
              .negate(),
          )
            .mul(smoothstep(0.024, -0.022, r.z))
            .mul(0.56);
          jointPigment.assign(max(elbow, axilla));
        }).Else(() => {
          If(r.y.greaterThan(0.64).and(r.y.lessThan(1.08)).and(trunk.greaterThan(0.1)), () => {
            const innerThigh = smoothstep(0.84, 0.72, r.y)
              .mul(smoothstep(0.64, 0.71, r.y))
              .mul(smoothstep(0.09, 0.03, axR))
              .mul(0.48);
            const navelRim = exp(
              sq(axR.div(0.016))
                .add(sq(r.y.sub(1.0165).div(0.018)))
                .negate(),
            )
              .mul(smoothstep(0.08, 0.125, r.z))
              .mul(0.68);
            const linea = exp(sq(axR.div(0.0042)).negate())
              .mul(smoothstep(0.85, 0.9, r.y))
              .mul(smoothstep(1.06, 1.01, r.y))
              .mul(smoothstep(0.08, 0.125, r.z))
              .mul(float(0.14).add(look.pregnancy.mul(0.75)));
            jointPigment.assign(max(max(innerThigh, navelRim), linea).mul(trunk));
          }).Else(() => {
            If(r.y.lessThan(0.14), () => {
              jointPigment.assign(
                exp(sq(r.y.sub(0.082).div(0.028)).negate())
                  .mul(smoothstep(0.06, 0.11, axR))
                  .mul(0.55),
              );
            }).Else(() => {
              If(r.y.greaterThan(1.37).and(r.y.lessThan(1.5)).and(r.z.lessThan(0.01)), () => {
                jointPigment.assign(
                  exp(sq(r.y.sub(1.43).div(0.035)).negate())
                    .mul(smoothstep(0.01, -0.045, r.z))
                    .mul(smoothstep(0.085, 0.035, axR))
                    .mul(0.42),
                );
              });
            });
          });
        });
      });

      // Two-pigment physical melanin & haemoglobin model calibrated per skin tone & phenotype.
      // The upper vermilion usually has more pigment. Keep its transition
      // on the rest surface as the lower lip moves with the jaw.
      const upperLip = smoothstep(1.532, 1.536, r.y);
      const lipMelShift = lips.mul(
        mix(float(-0.06), float(-0.17), smoothstep(0.15, 0.85, look.tone))
          .add(look.finish.w.mul(0.065))
          .add(upperLip.mul(look.lipContrast.mul(0.107).add(0.14)).mul(look.tone.add(0.69))),
      );
      const areolaMelBase = mix(float(0.25), float(1.04), look.tone.pow(0.88))
        .add(nippleTone.x.mul(mix(float(0.3), float(0.56), look.tone)))
        .max(0.075);
      // Montgomery sebaceous papules match surrounding areola pigment closely (only whisper-light apex softening).
      const areolaMel = areola
        .mul(areolaMelBase)
        .sub(montCrown.mul(mix(float(0.014), float(0.03), look.tone)))
        .max(0);
      const pelvicMel = max(labiaShade, paZone.mul(0.92)).mul(pelvicMelBase(look));

      // Sun-exposure bronzing: dorsal warming & melanin lift, cleanly stepped across optional tan lines.
      const sunTanFactor = sunRaw.mul(effSunAmt).mul(mix(float(0.24), float(0.13), look.tone));
      const tanLineStep = tanMode.greaterThan(0.5).select(
        tanCover
          .oneMinus()
          .mul(effSunAmt)
          .mul(mix(float(0.42), float(0.22), look.tone)),
        float(0),
      );
      // Voigt's/Futcher's ventral-dorsal limb lightening (vital natural realism on olive/brown/deep skin).
      const ventralLighten = regions.ventral
        .mul(exposed)
        .mul(mix(float(0.06), float(0.27), smoothstep(0.12, 0.92, look.tone)));
      // Mature striae alba & healed linear micro-scars are gently hypopigmented.
      const hypoDrop = max(
        striae.mul(mix(float(0.12), float(0.34), look.tone)),
        bodyScar.mul(mix(float(0.14), float(0.38), look.tone)),
      );

      // Dedicated modular 4K pelvic/mons/pubic atlas: follicle ostia, shaved shadow, regrowth,
      // waxed satin luster, and natural bikini-line skin imperfections across Fitzpatrick I-VI.
      const pub = evalPubicSkin(
        scans.pubic,
        look,
        r,
        across,
        down,
        site.poseSlope,
        bareMask.mul(trunk),
        hairExclusion,
      );

      const finish = skinFinish(look, cavity, exposed, slow, flake, roughBreak);
      microOcc.assign(finish.specOcc);
      settled.ambient.assign(mix(finish.visibility(openness, groove), 1, cover));
      const melanin = baseMelanin(look.tone)
        .mul(slow.mul(0.034).add(patch.mul(0.018)).add(sunTanFactor).add(tanLineStep).add(1))
        .add(faceMel.mul(mix(1.35, 2.2, look.tone)))
        .add(areolaMel)
        .add(pelvicMel)
        .add(pub.melDelta)
        .add(inframammary.mul(mix(0.14, 0.28, look.tone)))
        .add(jointPigment.mul(mix(0.13, 0.34, look.tone)))
        .add(freckly.mul(look.tone.mul(0.42).add(1.05)))
        .add(sunSpots)
        .add(mole.mul(1.48))
        .add(bodyBlemish.mul(mix(float(0.18), float(0.32), look.tone)))
        .add(kpStipple.mul(mix(float(0.04), float(0.1), look.tone)))
        .add(finish.melanin)
        .add(look.age.mul(smoothstep(0.45, 0.78, patch)).mul(0.075))
        .add(lipMelShift)
        .mul(ventralLighten.oneMinus())
        .mul(hypoDrop.oneMinus())
        .mul(paint.z.mul(mix(0.42, 0.62, look.tone)).oneMinus())
        .max(0.03)
        .toVar();

      // Calibrated vascular perfusion: luminous pink on fair, warm berry/plum engorgement in Aroused,
      // and subtle cool vasoconstriction in Cold so Cold and Aroused are visibly distinct.
      const areolaBloodGain = mix(float(0.5), float(0.22), look.tone)
        .add(nippleTone.y.mul(mix(float(0.32), float(0.14), look.tone)))
        .add(look.arousal.mul(mix(float(0.4), float(0.26), look.tone)))
        .sub(look.cold.mul(mix(float(0.09), float(0.04), look.tone)))
        .max(0.04);

      const coldAcralFlush = look.cold
        .mul(max(earMask.mul(0.9), max(regions.joint.mul(0.45), frontFace.mul(0.22))))
        .mul(mix(float(0.16), float(0.07), look.tone));
      const blood = float(0.38)
        .add(slow.mul(0.044))
        .add(patch.mul(0.028))
        .add(flake.mul(0.024))
        .add(paint.y.mul(mix(0.28, 0.14, faceMask)))
        .add(patch.mul(0.04).add(flake.mul(0.035)).mul(paint.y).mul(exposed))
        .add(earMask.mul(mix(float(0.16), float(0.08), look.tone)))
        .add(regions.ventral.mul(0.032).mul(exposed))
        .add(faceBlood.mul(mix(1.35, 0.85, look.tone)))
        .add(capillaries)
        .add(kpStipple.mul(mix(float(0.12), float(0.04), look.tone)))
        .add(bodyBlemish.mul(mix(float(0.22), float(0.09), look.tone)))
        .add(bodyScar.mul(0.04))
        .add(finish.blood)
        .add(skinCompress.mul(0.13))
        .add(lips.mul(mix(0.6, 0.3, look.tone).add(look.finish.w.mul(0.152))))
        .add(areolaVasc.mul(areolaBloodGain))
        .add(arousalFlush)
        .add(coldAcralFlush)
        .add(labiaShade.mul(mix(0.16, 0.07, look.tone)))
        .add(paZone.mul(mix(0.16, 0.07, look.tone)))
        .add(pub.bloodDelta)
        .add(paint.z.mul(0.14))
        // Physiological capillary blanching / slight paling when skin is pulled taut under tension.
        .mul(skinStretch.mul(0.24).add(crest.mul(0.18)).oneMinus())
        .mul(striae.mul(0.22).oneMinus())
        .max(0.04)
        .toVar();

      // Anatomically routed dermal veins (volar forearms/wrists, dorsal hands, upper chest/breasts,
      // anterior shins/ankles, lean biceps, temples/lateral neck), scaled by `skin.vascularity`.
      const breastSkin = smoothstep(0.008, 0.032, traits.z).mul(
        look.tone.mul(1.35).oneMinus().max(0),
      );
      const thin = max(smoothstep(16, 4, traits.x), breastSkin.mul(0.65)).toVar();
      const limbs = max(arms, legs).mul(exposed).toVar();
      const volarArm = arms
        .mul(smoothstep(0.26, 0.38, abs(r.x)))
        .mul(regions.ventral.mul(0.65).add(0.45));
      const dorsalHand = rest.w.mul(smoothstep(0.5, 0.56, abs(r.x)));
      const shinAnkle = legs.mul(smoothstep(0.46, 0.16, r.y)).mul(0.65);
      const templeNeck = smoothstep(1.39, 1.46, r.y)
        .mul(smoothstep(1.64, 1.56, r.y))
        .mul(smoothstep(0.03, 0.068, abs(r.x)))
        .mul(0.42);
      const distal = max(max(volarArm, dorsalHand), max(shinAnkle, templeNeck));
      const veinGain = vascAmt.mul(1.65).add(0.22);
      const veins = smoothstep(0.056, 0, abs(mottle.vein))
        .mul(mix(smoothstep(-0.2, 0.32, mottle.shallow), 1, distal.mul(0.42)))
        .mul(
          thin
            .mul(mix(0.18, 0.34, look.age))
            .add(defined.mul(distal.mul(0.58).add(0.42)))
            .add(distal.mul(0.22)),
        )
        .mul(veinGain)
        .mul(mix(float(1), float(0.42), look.tone))
        .clamp(0, 0.78);

      // Skin under brows, scalp, stubble and pubic hair: discrete single-cell follicles, region-guarded.
      const side = abs(r.x);
      const brow = float(0).toVar();
      const shaved = float(0).toVar();
      If(r.y.greaterThan(1.4).and(r.z.greaterThan(0.015)), () => {
        const { x: inner, y: height, z: arch, w: tail } = look.browArch;
        const { x: width, y: density, z: balance } = look.browFullness;
        const along = side
          .sub(inner)
          .div(float(0.001 * browCurve.end).sub(inner))
          .clamp(0, 1);
        const browLine = height
          .add(balance.mul(r.x.sign()))
          .add(sin(along.mul(0.78).add(0.06).min(1).mul(Math.PI)).mul(arch))
          .sub(
            along
              .sub(0.68)
              .max(0)
              .mul((0.001 * browCurve.drop) / 0.32),
          )
          .add(along.mul(tail));
        brow.assign(
          exp(sq(r.y.sub(browLine).div(mix(0.0036, 0.0013, along).mul(width))).negate())
            .mul(density)
            .mul(smoothstep(-0.0023, 0.0022, side.sub(inner)))
            .mul(smoothstep(0.0545, 0.047, side))
            .mul(smoothstep(0.09, 0.1, r.z)),
        );
        // Only the faint clean-shaven tint follows the frame. An explicit
        // beard or stubble grows on the same facial area on every build.
        const growth = look.stubble.greaterThan(0.1).select(float(1), look.female.oneMinus());
        shaved.assign(beardArea(r).mul(lips.oneMinus()).mul(growth));
      });

      // Two-layer exact 2x2x2 Worley follicles (16 cells total vs 54 in 2x 3x3x3 MaterialX Worley).
      const edge = rooted.mul(rooted.oneMinus());
      const follicle = where(max(shaved, edge), () =>
        max(
          smoothstep(0.26, 0.11, worley2x2x2(r.mul(1450))),
          smoothstep(0.24, 0.1, worley2x2x2(r.mul(2250).add(4.7))).mul(0.78),
        ),
      );
      const stubbleDots = shaved.mul(follicle).mul(look.stubble.mul(0.68).add(0.05)).toVar();
      const hairLuma = look.hair.dot(vec3(0.2126, 0.7152, 0.0722));
      const hairDarkness = smoothstep(0.32, 0.03, hairLuma);
      const subDermalShadow = shaved.mul(look.stubble.mul(0.15).add(0.02)).mul(hairDarkness);
      // Pale roots colour the skin far less than dark ones.
      const scalp = rooted
        .mul(0.92)
        .add(edge.mul(follicle).mul(0.65))
        .mul(
          mix(0.45, 1, smoothstep(0.32, 0.06, look.scalpColour.dot(vec3(0.2126, 0.7152, 0.0722)))),
        );
      // Crisp 2K body hair shafts driven by `skin.bodyHair`: forearms, outer arms, shins, calves,
      // thighs, plus chest/sternum/abdomen/lower-back on fuller bodyHair values.
      const forearm = arms.mul(smoothstep(0.3, 0.4, abs(r.x)));
      const shin = legs.mul(smoothstep(0.56, 0.42, r.y));
      const chestTrail = trunk
        .mul(smoothstep(0.04, 0.1, r.z))
        .mul(smoothstep(0.16, 0.02, abs(r.x)))
        .mul(smoothstep(0.84, 0.94, r.y))
        .mul(smoothstep(1.36, 1.24, r.y))
        .mul(smoothstep(0.32, 0.78, bodyHairAmt));
      const hairRegion = max(
        limbs.mul(max(forearm, shin).mul(0.55).add(0.32)),
        chestTrail.mul(0.85),
      );
      const hairShaft = max(shafts, smoothstep(0.035, 0.24, shafts).mul(0.42));
      const downy = hairShaft
        .mul(hairRegion)
        .mul(bodyHairAmt.mul(2.8))
        .mul(exposed)
        .mul(areola.oneMinus())
        .clamp(0, 0.92)
        .toVar();
      // Subtle vellus peach-fuzz sheen across sunlit shoulders, outer arms, thighs and back.
      const bodyVellus = max(regions.limb.mul(0.42), regions.back.mul(0.32))
        .mul(exposed)
        .mul(float(0.32).add(bodyHairAmt.mul(0.68)));
      vellus.addAssign(downy.mul(1.35).add(bodyVellus).add(pub.vellusDelta));
      const covered = max(brow.mul(0.38), max(max(stubbleDots, scalp), downy));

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
        // Template-space lash roots run between the actual GNM canthi.
        // Keep the tightline on the margin as the lid folds over the eye.
        const span = ex.sub(0.0206).div(0.0238).clamp().toVar();
        const arc = sin(span.mul(Math.PI)).max(0).toVar();
        const corners = span.mul(0.00052).add(1.602);
        const upperLidArc = corners.add(arc.pow(0.69).mul(0.006));
        const lowerLidArc = corners.sub(arc.pow(0.64).mul(0.00383));
        const eyeHoriz = smoothstep(0.014, 0.02, ex)
          .mul(smoothstep(0.05, 0.044, ex))
          .mul(smoothstep(0.105, 0.122, r.z));
        lashTightline.assign(
          exp(sq(r.y.sub(upperLidArc).div(0.00118)).negate())
            .mul(eyeHoriz)
            .mul(frontFace),
        );
        lidWetMargin.assign(
          exp(sq(r.y.sub(lowerLidArc).div(0.00128)).negate())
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

      // On the trunk traits.w describes shadow, not pigmentation.
      // Retain the scanned cavity tint on the head and hands only.
      const tintOpen = r.y
        .greaterThan(1.46)
        .or(abs(r.x).greaterThan(0.49))
        .select(openness, localOpen);
      const coldLivedo = look.cold
        .mul(limbs)
        .mul(smoothstep(0.08, 0.55, patch))
        .mul(mix(float(0.14), float(0.05), look.tone));
      const bare = mix(human, nonHuman, look.tinted)
        .mul(mix(vec3(0.025, 0.007, 0.006), vec3(1), smoothstep(0.02, 0.36, tintOpen)))
        .mul(mix(vec3(1), vec3(0.81, 0.39, 0.37), wetRim))
        .mul(mix(vec3(1), reflectance, mix(BODY_PIGMENT, 0.78, frontFace)))
        .mul(mix(vec3(1), mix(vec3(0.7, 0.88, 0.96), vec3(0.74, 0.84, 0.78), look.tone), veins))
        .mul(
          finish.contrast
            .add(arCav.mul(0.68))
            .add(fineTone.mul(0.86))
            .add(paTex.z.sub(0.5).mul(paZone).mul(0.55))
            .add(pub.cavDelta)
            .sub(striae.mul(0.085))
            .sub(lashTightline.mul(0.52))
            .sub(lipSeam.mul(0.58))
            .add(1)
            .max(0.05),
        )
        .mul(
          mix(
            vec3(1),
            vec3(0.95, 0.96, 1.03),
            max(areola.mul(look.cold).mul(mix(float(0.35), float(0.16), look.tone)), coldLivedo),
          ),
        )
        .mul(mix(vec3(1), vec3(0.78, 0.8, 0.84), subDermalShadow))
        .mul(
          mix(
            vec3(1),
            mix(vec3(0.68, 0.71, 0.78), vec3(0.8, 0.78, 0.76), look.tone),
            pub.subShadow,
          ),
        )
        .mul(clothShadow.mul(-0.18).add(1))
        .toVar();
      const hairedBase = mix(
        bare,
        scalp.greaterThan(0).select(look.scalpColour, look.hair).mul(0.82).add(bare.mul(0.08)),
        covered.clamp(),
      ).toVar();
      const haired = mix(
        hairedBase,
        pub.pubicHairCol.mul(0.86).add(hairedBase.mul(0.08)),
        pub.hairCov.clamp(),
      ).toVar();

      // Nails, dorsal finger creases, and subtle palm flexion lines (evaluated only on hands).
      colour.assign(haired);
      If(rest.w.greaterThan(0.5).and(abs(r.x).greaterThan(0.49)), () => {
        const finger = readFinger();
        const back = smoothstep(-0.6, 0.6, finger.w);
        const along = finger.z.add(flake.mul(0.024)).add(patch.mul(0.036)).toVar();
        const joint = (at: number, width: number) => exp(sq(along.sub(at).div(width)).negate());
        const knuckle = joint(1, 0.19).add(joint(2, 0.16)).toVar();
        const path = along
          .mul(39)
          .add(slow.mul(2.4))
          .add(sin(along.mul(21).add(flake)).mul(0.43));
        const furrows = smoothstep(0.78, 0.08, abs(sin(path)));
        const broken = flake.mul(0.66).add(cavity.mul(0.48)).add(0.55).clamp(0.18, 1);
        const dorsalCrease = knuckle.mul(furrows.mul(broken).add(0.23));
        const palmCrease = joint(1, 0.043).add(joint(2, 0.039));
        const palm = paint.z.toVar();
        const palmNoise = where(palm, () =>
          smoothstep(
            0.06,
            0,
            abs(mx_noise_float(r.mul(vec3(28, 42, 28)).add(vec3(1.2, 0.5, 2.1)))),
          ).mul(palm),
        );
        const crease = mix(palmCrease, dorsalCrease, back).add(palmNoise.mul(0.45));
        const folded = haired.mul(
          mix(vec3(1), vec3(0.7, 0.46, 0.4), crease.mul(mix(0.45, 0.71, look.age)).clamp()),
        );
        colour.assign(folded);
        const dorsal = smoothstep(0.46, 0.89, finger.w).mul(smoothstep(1.95, 2.26, finger.z));
        If(dorsal.greaterThan(0), () => {
          // Subdivision mixes valid coordinates with the palm's sentinel.
          // Remove its share, or the edge of a finger grows a second nail.
          const share = finger.w.mul(0.5).add(0.5);
          const uv = finger.xy.sub(share.oneMinus().mul(OFF_NAIL)).div(share).toVar();
          colour.assign(nailPlate(uv, dorsal, folded, look.tone, flake, nail, 0.28, site));
        });
      });

      // Add small local relief to the mapped slopes.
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
        site
          .poseSlope(stretchedMicro)
          .mul(grainAmt.mul(0.32).add(1).clamp(0.58, 1.42))
          .mul(defined.mul(0.24).oneMinus())
          .mul(mix(1, 0.76, lips))
          .mul(earMask.mul(0.24).oneMinus())
          .mul(striae.mul(0.38).oneMinus())
          .mul(bodyScar.mul(0.45).oneMinus())
          .mul(insideArBox.mul(0.45).oneMinus())
          .mul(look.age.mul(0.22).add(0.95))
          .add(areolaBump)
          .add(paBump)
          .add(pub.bump)
          .add(gooseBump)
          .add(stubbleBump)
          .add(strainWrinkleBump)
          .mul(0.55),
      );

      // Apply subtle fold cavity darkening from dynamic compression & tiny taut brightening from tension.
      colour.mulAssign(float(1).add(strainFoldCav).add(skinStretch.mul(0.03)));

      // Regional anatomical sebum/satin crests (clavicles, sternum, deltoids, upper back, shins, ears)
      // contrasted against slightly drier forearms, knees, elbows, and ankles.
      const satinCrest = max(
        smoothstep(1.26, 1.38, r.y)
          .mul(smoothstep(1.44, 1.37, r.y))
          .mul(smoothstep(0.02, 0.1, r.z))
          .mul(trunk),
        max(regions.back.mul(0.48), earMask.mul(0.65)),
      );
      const oily = paint.w
        .mul(0.022)
        .add(satinCrest.mul(0.042))
        .add(faceSebum.mul(0.235))
        .add(defined.mul(0.068))
        .add(regions.ventral.mul(0.022))
        .add(striae.mul(0.068))
        .add(bodyScar.mul(0.075))
        .sub(groove.mul(0.048));
      const rough = finish.roughness
        .sub(oily)
        .add(dry.mul(0.088))
        .sub(lips.mul(mix(0.055, 0.095, look.female)))
        .add(areola.mul(float(0.036).add(arPucker.abs().mul(0.02))))
        .sub(areola.mul(look.arousal).mul(0.048))
        .sub(montCrown.mul(0.018))
        .add(montMoat.mul(0.014))
        .add(jointPigment.mul(0.052))
        .add(pub.roughDelta)
        .sub(skinStretch.mul(0.048))
        .add(skinCompress.mul(0.055))
        .toVar();
      const filtered = filterFinish(site, rough);
      skinRough.assign(filtered.skin);
      filmRough.assign(filtered.film);
      const lipCoat = lips.mul(mix(0.09, 0.17, look.female)).add(lipSeam.mul(0.18));
      const areolaCoat = montCrown
        .mul(0.022)
        .add(areola.mul(look.arousal).mul(0.085))
        .add(areola.mul(look.cold).mul(0.03));
      const toneCoatAtten = mix(
        look.tone.mul(0.44).oneMinus(),
        float(0.92),
        areola.mul(0.58).add(montCrown.mul(0.3)).clamp(0, 1),
      );
      skinCoat.assign(
        finish.coat
          .add(faceSebum.max(0).mul(0.24))
          .add(satinCrest.mul(0.035))
          .add(defined.mul(0.024))
          .add(striae.mul(0.038))
          .add(bodyScar.mul(0.042))
          .add(areolaCoat)
          .add(lipCoat)
          .add(lidWetMargin.mul(0.38))
          .add(wetRim.mul(0.56))
          .add(skinStretch.mul(0.032))
          .add(arousalFlush.mul(0.18))
          .add(pub.coatDelta)
          .max(0)
          .mul(dry.mul(0.46).oneMinus())
          .mul(toneCoatAtten),
      );
      If(look.makeup.active.greaterThan(0).and(frontFace.greaterThan(0)), () => {
        look.makeup.apply({
          r,
          mask: frontFace.mul(covered.oneMinus()).mul(lining.oneMinus()),
          colour,
          lips,
          upper: lashTightline,
          lower: lidWetMargin,
          water: film.x,
          rough: skinRough,
          coat: skinCoat,
          film: filmRough,
        });
      });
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

    // Squeezing the outer orbicularis gathers short folds towards the
    // temple. The crease above the margin unfolds as the eye looks down.
    If(r.y.greaterThan(1.58).and(r.y.lessThan(1.62)).and(r.z.greaterThan(0.096)), () => {
      const pose = r.x.greaterThan(0).select(look.eyes.left.pose, look.eyes.right.pose);
      const x = abs(r.x).mul(1000).sub(31).toVar();
      const h = r.y.mul(1000).sub(1602);
      const span = smoothstep(16, 10, abs(x));
      const arc = float(1).sub(x.mul(x).div(225)).max(0);
      const lid = r.x.greaterThan(0).select(look.eyelids.z, look.eyelids.x);
      const crease = h
        .sub(2.5)
        .sub(arc.mul(lid.add(7.9)))
        .sub(x.mul(0.095))
        .toVar();
      const down = pose.x.mul(0.85).sub(pose.y.mul(230)).clamp(-0.4, 1);
      const fold = tsl.exp(crease.mul(crease).mul(-0.72)).mul(span).mul(down);
      const crow = h.sub(x.mul(0.082));
      const run = smoothstep(11, 17, x).mul(smoothstep(31, 20, x));
      const gather = run.mul(pose.w).mul(smoothstep(8, 2, abs(crow)));
      const grooves = crow.mul(1.7).add(x.mul(0.47));
      const gradient = fold.mul(crease).mul(-0.088).add(tsl.sin(grooves).mul(gather).mul(0.09));
      skinBump.addAssign(site.poseSlope(vec3(0, gradient, 0)));
      colour.mulAssign(fold.mul(0.038).add(tsl.cos(grooves).sub(1).mul(gather).mul(0.05)).add(1));
    });
    glint.assign(vec3(0));
    If(film.x.greaterThan(0), () => {
      // Pose the water normal in exactly the chart used by the underlying pores.
      skinBump.assign(mix(skinBump, site.poseSlope(vec3(film.y, film.z, 0)), film.x));
      skinCoat.assign(mix(skinCoat, 1, film.x));
      skinRough.assign(mix(skinRough, 0.2, film.x));
      filmRough.assign(mix(filmRough, 0.065, film.x));
      // Water reflects the same window as the cornea. Preserve the bright
      // specular edge even where the skin's diffuse light scatters laterally.
      const normal = transformNormalToView(normalize(n0.sub(skinBump))).toVar();
      const ray = tsl.positionViewDirection
        .negate()
        .reflect(normal)
        .transformDirection(cameraWorldMatrix);
      const facing = tsl.positionViewDirection.dot(normal).clamp();
      glint.assign(reflection(ray, mix(0.032, 0.36, facing.oneMinus().pow(5))).mul(film.x));
      colour.mulAssign(film.x.mul(-0.24).add(film.w.mul(0.045)).add(1));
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
        .mul(
          mix(
            skinSpecular(look).mul(muscleLight).mul(microOcc).add(faceMask.mul(0.17)),
            mix(0.24, 0.14, wornSocks),
            cover,
          ),
        )
        .mul(rooted.mul(0.8).oneMinus()),
    );
    settled.coat.assign(
      smoothstep(0.1, 0.5, openness)
        .mul(mix(mix(skinCoat.mul(microOcc), float(0.55), nail), 0, cover))
        .mul(rooted.oneMinus()),
    );
    settled.coatRoughness.assign(mix(filmRough, float(0.14), nail));
    const skinSheen = vec3(0.045)
      .add(vec3(0.09, 0.076, 0.064).mul(vellus))
      .mul(look.tone.mul(0.35).oneMinus())
      .mul(nail.oneMinus());
    const clothSheen = mix(vec3(0.08, 0.085, 0.095), vec3(0.18, 0.18, 0.175), wornSocks);
    settled.sheen.assign(mix(skinSheen, clothSheen, cover).mul(smoothstep(0.08, 0.45, openness)));
    settled.sheenRoughness.assign(mix(float(0.64), mix(0.7, 0.82, wornSocks), cover));
    settled.spread.assign(
      mix(
        max(
          faceMask
            .mul(smoothstep(1.46, 1.51, r.y))
            .mul(0.57)
            .oneMinus(),
          earMask.mul(0.92),
        )
          .mul(nail.mul(0.75).oneMinus())
          .mul(rooted.mul(0.7).oneMinus()),
        // Zero scatter radius on solid clothing so garments skip the 32-fetch SSSS pass cleanly.
        0,
        cover,
      ),
    );
    settled.cavity.assign(openness.mul(sqrt(openness)).mul(mix(microOcc, float(1), cover)));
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
  settle(material, site, () => {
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
    const isPelvis = kind === "pelvis";
    const isFemaleVulva = isPelvis && look.vulvaBed !== undefined;
    const isNipple = kind === "nipple";

    // Matches `skinMaterial`: slow, patch and flake precomputed once per vertex (zero per-pixel 3D Perlin).
    const slow = attachMottle.x;
    const patch = attachMottle.y;
    const flake = attachMottle.z;

    const r = rest.xyz;
    const rs = personal(r, look).toVar();
    // Nipples sit exclusively on supple anterior torso skin (`wTorso = 1`); keep full `bodyRegions`
    // on pelvis and feet so lower vulva/perineal and ankle joins match `skinMaterial` 1:1.
    const regions = isNipple ? null : bodyRegions(rest, site.flat);
    const warp = vec3(slow, patch, flake).mul(0.0045).toVar();
    const { skinBase } = laying(
      site.flat,
      { rest, across, down },
      isFemaleVulva ? "layer0" : "none",
    );
    const { micro, bodyCavity, reflectance, marks, roughBreak } = skinBase(
      scans,
      rs,
      warp,
      regions,
    );
    const cavity = bodyCavity.clamp(0.12, 0.92).toVar();
    // Preserve the lining's depth attenuation below the albedo ramp.
    const floor = kind === "pelvis" ? mix(0.05, 0.005, look.femalePelvis) : 0.05;
    const openness = anat.w.clamp(floor, 1).toVar();

    // Branch-specific anatomical signals (compiled statically per material kind).
    let melanin: N;
    let blood: N;
    let effUndertone: N = look.undertone;
    let extraCavity: N = float(0);
    let extraBump: N = vec3(0);
    let bodyMicroScale: N = float(1);
    let veinTint: N = float(0);
    let mucosa: N = float(0);
    let arousalFlush: N = float(0);
    let glansLike: N = float(0);
    let rugaeAmt: N = float(0);
    let matteCrepe: N = float(0);
    let moistFilm: N = float(0);
    let moistBreakup: N = float(0.5);
    let vulvaDry: N = float(0);
    let vulvaPubCov: N = float(0);
    let vulvaPubSubShadow: N = float(0);
    let vulvaPubHairCol: N = vec3(0.05);
    let vulvaPubRough: N = float(0);
    let vulvaPubCoat: N = float(0);
    let coldTint: N = float(0);
    let darkMul: N = float(0);
    let nail: N = float(0);
    let nipPapF: N = float(0);
    let nipColdTint: N = float(0);
    let colour: N;

    if (isNipple) {
      const { normal: arNorm, tint: arTint } = areolaPanels(
        scans.areola,
        anat.xy,
        uvAcross,
        uvDown,
      );
      const papF = anat.z.toVar();
      nipPapF = papF;
      const crinkle = anat2.y;
      const erect = anat2.w;
      const left = r.x.greaterThanEqual(0);
      const nippleTone = left.select(look.nippleTone.xy, look.nippleTone.zw);
      const nippleProps = left.select(look.nippleLeft, look.nippleRight);
      const borderSoft = nippleProps.x;
      const nipTexAmt = nippleProps.y;

      const edgeHalf = mix(float(0.09), float(0.44), borderSoft);
      const edgeMask = smoothstep(float(0.5).sub(edgeHalf), float(0.5).add(edgeHalf), arTint.x);
      const internalMottle = arTint.x.sub(0.84).mul(0.3).add(1).clamp(0.74, 1.12);
      const arMask = edgeMask.mul(internalMottle).clamp(0, 1);
      // Smooth continuous blend from exact areola mask at papF = 0 to full papilla saturation at papF = 1.
      const melMask = mix(arMask, max(arMask, float(0.98)), papF).toVar();

      const areolaMelBase = mix(float(0.25), float(1.04), look.tone.pow(0.88))
        .add(nippleTone.x.mul(mix(float(0.3), float(0.56), look.tone)))
        .max(0.075);
      // Subtle organic papilla crown pigmentation depth (0 at papF = 0 -> zero root step).
      const papExtra = papF.mul(mix(float(0.07), float(0.24), look.tone));
      melanin = baseMelanin(look.tone)
        .mul(slow.mul(0.034).add(patch.mul(0.018)).add(1))
        .add(melMask.mul(areolaMelBase))
        .add(papExtra)
        .max(0.03)
        .toVar();

      // Exact match to skinMaterial's areolaBloodGain at papF = 0, rising smoothly with vascular papilla engorgement.
      const areolaBloodGain = mix(float(0.5), float(0.22), look.tone)
        .add(nippleTone.y.mul(mix(float(0.32), float(0.14), look.tone)))
        .add(look.arousal.mul(mix(float(0.4), float(0.26), look.tone)))
        .sub(look.cold.mul(mix(float(0.09), float(0.04), look.tone)))
        .max(0.04);
      const papEngorge = papF
        .mul(float(0.12).add(look.arousal.mul(0.32)))
        .mul(mix(float(1), float(0.62), look.tone));
      const vascMask = mix(arTint.y, max(arTint.y, float(0.94)), papF);
      blood = float(0.38)
        .add(slow.mul(0.044))
        .add(patch.mul(0.028))
        .add(flake.mul(0.024))
        .add(vascMask.mul(areolaBloodGain))
        .add(papEngorge)
        .max(0.04)
        .toVar();

      arousalFlush = look.arousal;
      nipColdTint = melMask.mul(look.cold).mul(mix(float(0.35), float(0.16), look.tone));
      darkMul = melMask.mul(0.28);

      const puckerWave = arTint.z
        .sub(0.5)
        .mul(2)
        .mul(
          look.cold
            .mul(0.95)
            .add(look.arousal.mul(0.4))
            .mul(mix(float(0.55), float(1.35), nipTexAmt)),
        );
      extraCavity = arNorm.z
        .sub(0.5)
        .mul(mix(float(0.84), float(1.36), nipTexAmt))
        .add(puckerWave.mul(0.11))
        .mul(mix(float(0.74), float(0.86), papF));

      // Exact UV-derived tangent frame preserving per-side mirror handedness, rotation, and flipY green sign.
      const tanU = normalize(tang.xyz.sub(n0.mul(dot(tang.xyz, n0))).add(vec3(1e-6, 0, 0)));
      const hand = tang.w.greaterThanEqual(0).select(float(1), float(-1));
      const tanV = normalize(
        cross(n0, tanU)
          .mul(hand)
          .add(vec3(0, 1e-6, 0)),
      );
      const papIntensity = mix(
        areolaGain(look, nipTexAmt),
        float(0.86).add(nipTexAmt.mul(0.48)).add(crinkle.mul(0.48)),
        papF,
      );
      const papRipple = where(crinkle.mul(papF), () =>
        mx_noise_float(r.mul(620)).mul(crinkle).mul(papF).mul(0.22),
      );
      extraBump = tanU
        .mul(arNorm.x.sub(0.5).mul(2).add(papRipple))
        .add(tanV.mul(float(0.5).sub(arNorm.y).mul(2).sub(papRipple)))
        .mul(papIntensity);
      // Smooth satin-moist sheen on aroused papilla crown; zero jump at papF = 0.
      mucosa = papF.mul(float(0.08).add(look.arousal.mul(0.28)).add(look.cold.mul(0.04)));
      glansLike = papF.mul(float(0.12).add(erect.mul(0.14)));
      rugaeAmt = mix(float(0.65), float(0.32), papF).mul(float(1).sub(look.arousal.mul(0.45)));
    } else if (isFemaleVulva) {
      // Dedicated 4K 2-panel canonical vulva atlas (`vulva.avif`) with skin-tone-calibrated
      // outer keratinized skin, wavy organic Hart's line, non-keratinized rose/berry mucosa,
      // smooth pearlescent clitoral glans, dappled wetness, and seamless body-skin join.
      const mucosalRaw = anat.x;
      const marginPig = anat.y;
      const glansZone = anat.z;
      const crepeZone = anat2.x;
      const wetBase = anat2.y;
      const engorge = anat2.z;
      const join = anat2.w;
      const local = join.oneMinus().toVar();

      const invScale = 1 / VULVA_UV_SCALE;
      const vNorm = vec3(0.5).toVar();
      const sharedRootPhys = mix(vec3(0.5, 0.25, 0.1), vec3(0.28, 0.68, 0.68), mucosalRaw).toVar();
      const vPhys = sharedRootPhys.toVar();
      If(local.greaterThan(0), () => {
        const {
          normal: rawNorm,
          phys: rawPhys,
          splitDist,
        } = vulvaPanels(
          scans.vulva,
          uv.mul(invScale),
          uvAcross.mul(invScale),
          uvDown.mul(invScale),
        );
        // Reconcile chart edges at the +/-FLOOR UV split (u = 0.34/0.36 and 0.64/0.66, splitDist = 0.01)
        // so duplicated exterior and lining vertices at the exact same 3D point evaluate identical
        // neutral relief and shared physiological values with zero seam discontinuity.
        const rootSeam = smoothstep(0.0105, 0.026, splitDist).toVar();
        vNorm.assign(mix(vec3(0.5), rawNorm, rootSeam));
        vPhys.assign(mix(sharedRootPhys, rawPhys, rootSeam));
      });

      // Organic wavy Hart's line (mucocutaneous junction) modulated by the 4K melanin field.
      const mucosal = smoothstep(
        0.16,
        0.84,
        mucosalRaw.add(
          vPhys.x.sub(0.5).mul(0.32).mul(mucosalRaw.mul(mucosalRaw.oneMinus()).mul(4)),
        ),
      )
        .clamp(0, 1)
        .toVar();
      mucosa = mucosal;
      glansLike = glansZone;
      arousalFlush = engorge;
      rugaeAmt = crepeZone.mul(float(1).sub(engorge.mul(0.45))).mul(local);
      // Soft velvety thin outer labial skin stays matte-satin (eliminates chalky specular ribbons on crests).
      matteCrepe = crepeZone.mul(mucosal.oneMinus()).mul(local).toVar();

      // Match body skin `dry` term at `join = 1` (fading out smoothly inside hydrated mucosa).
      vulvaDry = patch
        .mul(0.32)
        .add(flake.mul(0.16))
        .add(0.42)
        .clamp(0, 1)
        .mul(0.35)
        .mul(mix(0.24, 1, look.age))
        .mul(mucosal.oneMinus())
        .toVar();

      // Exact UV-derived tangent frame preserving orientation, handedness, and flipY green sign.
      const tanU = normalize(tang.xyz.sub(n0.mul(dot(tang.xyz, n0))).add(vec3(1e-6, 0, 0)));
      const hand = tang.w.greaterThanEqual(0).select(float(1), float(-1));
      const tanV = normalize(
        cross(n0, tanU)
          .mul(hand)
          .add(vec3(0, 1e-6, 0)),
      );

      // Region-specific micro-relief strength:
      // - Outer join: 100% body detail.avif, 0% vulva map (invisible seam)
      // - Labia minora & hood: tactile 4K velvety dermal crepe (tighter in Cold, tauter in Aroused)
      // - Vestibule & canal rugae: silky mucosal striations + rich transverse rugae
      // - Clitoral glans: ultra-smooth taut pearlescent dome
      const reliefGain = mix(
        float(0.46),
        float(1.42).add(look.cold.mul(0.28)).sub(engorge.mul(0.22)),
        crepeZone,
      )
        .mul(mix(float(1), float(0.88), mucosal))
        .mul(mix(float(1), float(0.18), glansZone))
        .mul(local)
        .toVar();
      // Seamless continuation of modular 4K pelvic/pubic follicles, shaved shadow, regrowth and
      // waxed satin luster onto the anterior commissure & outer keratinized labia majora domes,
      // matched 1:1 to `growMajoraPubic` so inner sulcus, minora, mucosa, and perineum stay clear.
      const vU = uv.x.mul(invScale);
      const vV = uv.y.mul(invScale);
      const sExt = vU.lessThan(0.5).select(float(0.34).sub(vU), vU.sub(0.66)).div(0.32).clamp(0, 1);
      const belowHood = smoothstep(0.22, 0.3, vV);
      const outerDome = smoothstep(0.74, 0.84, sExt);
      const innerCleftExcl = belowHood.mul(outerDome.oneMinus()).toVar();
      const outerHairGate = mucosal
        .oneMinus()
        .mul(crepeZone.oneMinus())
        .mul(smoothstep(0.76, 0.5, vV))
        .toVar();
      const vulvaPub = evalPubicSkin(
        scans.pubic,
        look,
        r,
        across,
        down,
        site.poseSlope,
        outerHairGate,
        innerCleftExcl,
      );
      vulvaPubCov = vulvaPub.hairCov;
      vulvaPubSubShadow = vulvaPub.subShadow;
      vulvaPubHairCol = vulvaPub.pubicHairCol;
      vulvaPubRough = vulvaPub.roughDelta;
      vulvaPubCoat = vulvaPub.coatDelta;

      extraBump = tanU
        .mul(vNorm.x.sub(0.5).mul(2))
        .add(tanV.mul(float(0.5).sub(vNorm.y).mul(2)))
        .mul(reliefGain)
        .add(vulvaPub.bump);
      extraCavity = vNorm.z
        .sub(0.5)
        .mul(mix(float(0.32), float(0.88), crepeZone).add(mucosal.mul(0.42)))
        .mul(glansZone.mul(0.75).oneMinus())
        .mul(local)
        .add(vulvaPub.cavDelta);

      // Fade body skin pore grain (detail.avif) off smooth mucosa & clitoral glans while keeping 1.0 at join.
      bodyMicroScale = mix(
        float(1),
        mix(float(0.86), float(0.22), crepeZone)
          .mul(mix(float(1), float(0.14), mucosal))
          .mul(mix(float(1), float(0.06), glansZone)),
        local,
      ).toVar();

      // Multi-skin-tone biologically calibrated keratinized vs non-keratinized melanin model.
      const baseMel = baseMelanin(look.tone).mul(slow.mul(0.034).add(patch.mul(0.018)).add(1));
      const regionalGain = pelvicMelBase(look);
      const labialGain = mix(float(0.3), float(0.74), look.tone)
        .add(look.pelvisPigment.mul(mix(float(0.24), float(0.4), look.tone)))
        .max(0.08);
      // Organic high-res mottled pigment variation on labia/hood/majora (strictly 1.0 at join).
      const mottlePig = mix(float(1), vPhys.x.mul(0.72).add(0.64), local);
      const outerMel = baseMel
        .add(marginPig.mul(mix(labialGain, regionalGain, join)).mul(mottlePig))
        .add(vulvaPub.melDelta);

      // Non-keratinized mucosa inside Hart's line has significantly lower melanin across ALL
      // Fitzpatrick I-VI skin tones while keeping glans harmoniously warm on deep skin.
      const glansMelDrop = glansZone.mul(mix(float(0.06), float(0), look.tone));
      const mucosaMel = float(0.11)
        .add(look.tone.pow(1.22).mul(1.44))
        .add(look.pelvisPigment.mul(0.14))
        .mul(slow.mul(0.05).add(patch.mul(0.04)).add(1))
        .mul(vPhys.x.mul(0.24).add(0.88))
        .mul(glansMelDrop.oneMinus())
        .mul(engorge.mul(0.06).oneMinus())
        .max(0.06);
      melanin = mix(outerMel, mucosaMel, mucosal).max(0.03).toVar();

      // Carotenoid skin undertone fades softly across Hart's line while preserving warm living rose/berry.
      effUndertone = look.undertone.mul(mucosal.mul(0.5).oneMinus());

      // Rich microvascular haemoglobin + fine dermal capillaries + live physiological state response.
      // Matches body `marks.z * 0.22` capillaries at `join = 1` for a 100% invisible mons seam.
      const bodyCaps = marks.z.mul(0.22).mul(mucosal.oneMinus());
      const vascMap = vPhys.y.mul(local);
      const outerMajoraBlood = marginPig.mul(mix(float(0.16), float(0.07), look.tone));
      const labialBlood = crepeZone
        .mul(mix(float(0.36), float(0.2), look.tone))
        .mul(vascMap.mul(0.55).add(0.75));
      const mucosalBlood = mucosal.mul(
        mix(float(0.64), float(0.46), look.tone).add(
          vascMap.mul(mix(float(0.32), float(0.2), look.tone)),
        ),
      );
      const glansBlood = glansZone.mul(mix(float(0.16), float(0.1), look.tone));
      const arousalBlood = engorge
        .mul(mucosal.mul(0.38).add(glansZone.mul(0.24)).add(crepeZone.mul(0.2)))
        .mul(mix(float(1), float(0.68), look.tone));
      const coldVasoconstrict = look.cold.mul(local).mul(mix(float(0.09), float(0.05), look.tone));
      blood = float(0.38)
        .add(slow.mul(0.044))
        .add(patch.mul(0.028))
        .add(flake.mul(0.024))
        .add(bodyCaps)
        .add(outerMajoraBlood)
        .add(labialBlood)
        .add(mucosalBlood)
        .add(glansBlood)
        .add(arousalBlood)
        .add(vulvaPub.bloodDelta)
        .sub(coldVasoconstrict)
        .max(0.04)
        .toVar();

      // Subtle cool tone shift in Cold state on exposed outer labia (distinct from Relaxed & Aroused).
      coldTint = look.cold
        .mul(local)
        .mul(mucosal.mul(0.6).oneMinus())
        .mul(mix(float(0.22), float(0.1), look.tone));

      // Organic micro-broken moisture film for glistening hydrated mucosa without CG plastic chrome.
      moistBreakup = vPhys.z.toVar();
      moistFilm = wetBase
        .mul(vPhys.z.mul(0.7).add(0.48))
        .mul(engorge.mul(0.62).add(0.56))
        .mul(local)
        .clamp(0, 1.1)
        .toVar();

      darkMul = marginPig.mul(0.24).mul(local).add(mucosal.mul(0.12));
    } else if (isPelvis) {
      // High-poly sculpted male external pelvic anatomy sampling seamless intimate.avif with analytic gradients.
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
        .mul(slow.mul(0.034).add(patch.mul(0.018)).add(1))
        .add(pig.mul(pigGain))
        .add(glansLike.mul(mix(float(-0.14), float(0.12), look.tone)))
        .add(scarLine.mul(mix(float(-0.08), float(0.14), look.tone)))
        .max(0.03)
        .toVar();

      blood = float(0.38)
        .add(slow.mul(0.044))
        .add(patch.mul(0.028))
        .add(flake.mul(0.024))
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
      melanin = baseMelanin(look.tone)
        .mul(slow.mul(0.034).add(patch.mul(0.018)).add(1))
        .mul(sole.mul(mix(0.42, 0.62, look.tone)).oneMinus())
        .max(0.03)
        .toVar();
      blood = float(0.38)
        .add(slow.mul(0.044))
        .add(patch.mul(0.028))
        .add(flake.mul(0.024))
        .add(0.15)
        .add(sole.mul(0.14))
        .max(0.04)
        .toVar();
    }

    const finish = skinFinish(look, cavity, float(1), slow, flake, roughBreak);
    settled.ambient.assign(finish.visibility(openness));
    const human = skinColour(melanin.add(finish.melanin), blood.add(finish.blood), effUndertone);
    const grey = human.dot(vec3(0.3, 0.55, 0.15));
    const nonHuman = look.tint.mul(grey.mul(1.9)).mul(darkMul.oneMinus().clamp(0.45, 1));
    const cavityDark = isFemaleVulva ? vec3(0.042, 0.008, 0.011) : vec3(0.025, 0.007, 0.006);
    const bare = mix(human, nonHuman, look.tinted)
      .mul(mix(cavityDark, vec3(1), smoothstep(0.02, 0.36, openness)))
      .mul(
        mix(
          vec3(1),
          reflectance,
          isNipple
            ? mix(float(BODY_PIGMENT), float(0.55), nipPapF)
            : isFemaleVulva
              ? mix(float(BODY_PIGMENT), float(0.35), mucosa)
              : BODY_PIGMENT,
        ),
      )
      .mul(
        mix(vec3(1), vec3(0.68, 0.78, 0.95), veinTint.mul(mix(float(0.48), float(0.2), look.tone))),
      )
      .mul(mix(vec3(1), vec3(0.95, 0.96, 1.03), isFemaleVulva ? coldTint : nipColdTint))
      .mul(
        finish.contrast
          .mul(isFemaleVulva ? bodyMicroScale : float(1))
          .add(extraCavity)
          .add(1)
          .max(0.05),
      );

    // Toenails & cuticle folds (kind === "foot"), plus outer-majora pubic follicle shading.
    colour = isFemaleVulva
      ? mix(
          bare.mul(
            mix(
              vec3(1),
              mix(vec3(0.68, 0.71, 0.78), vec3(0.8, 0.78, 0.76), look.tone),
              vulvaPubSubShadow,
            ),
          ),
          vulvaPubHairCol.mul(0.86).add(bare.mul(0.08)),
          vulvaPubCov.clamp(),
        )
      : bare;
    if (!isPelvis && !isNipple) {
      const nailVar = float(0).toVar();
      // The joint lies just behind the cuticle in each toe's own chart.
      // Keep the paired folds off the pad and fade them around the sides.
      const joint = anat.y.add(1.96).add(sq(anat.x).mul(0.17)).add(flake.mul(0.09)).toVar();
      const fold = (offset: number, width: number) =>
        exp(sq(joint.sub(offset).div(width)).negate());
      const grooves = fold(0, 0.09)
        .add(fold(0.23, 0.064).mul(0.6))
        .add(fold(-0.31, 0.14).mul(0.44));
      const top = smoothstep(0.007, 0.013, r.y).mul(smoothstep(1.24, 0.46, abs(anat.x)));
      const crease = grooves.mul(top).mul(mix(0.38, 0.72, look.age));
      const footCol = bare.mul(mix(vec3(1), vec3(0.7, 0.44, 0.37), crease)).toVar();
      If(anat.z.greaterThan(0.5), () => {
        const nailMask = smoothstep(0.5, 0.85, anat.z);
        footCol.assign(nailPlate(anat, nailMask, footCol, look.tone, flake, nailVar, 0.24, site));
      });
      nail = nailVar;
      colour = footCol;
    }

    const bump = site
      .poseSlope(micro)
      .mul(look.skinDetailA.w.mul(0.32).add(1).clamp(0.58, 1.42))
      .mul(isFemaleVulva ? bodyMicroScale : mix(float(1), float(0.35), max(glansLike, mucosa)))
      .mul(isNipple ? mix(float(0.55), float(0.38), nipPapF) : float(1))
      .mul(look.age.mul(0.22).add(0.95))
      .add(extraBump)
      .mul(0.55)
      .mul(nail.mul(0.92).oneMinus());
    const normal = transformNormalToView(normalize(n0.sub(bump.sub(n0.mul(dot(n0, bump))))));

    const skinRough = (
      isFemaleVulva
        ? finish.roughness
            .add(vulvaDry.mul(0.088))
            .add(rugaeAmt.mul(0.055))
            .add(matteCrepe.mul(0.11))
            .add(vulvaPubRough)
            .sub(moistFilm.mul(0.14))
            .sub(glansLike.mul(0.06))
        : finish.roughness
            .sub(mucosa.mul(float(0.16).add(arousalFlush.mul(0.09))))
            .sub(glansLike.mul(0.06))
            .add(rugaeAmt.mul(0.055))
    ).toVar();
    const filtered = filterFinish(site, skinRough);
    const roughness = filtered.skin
      .mul(mix(1, 0.36, nail))
      .clamp(isFemaleVulva ? 0.22 : 0.18, 0.98);

    settled.normal.assign(normal);
    settled.roughness.assign(roughness);
    settled.specular.assign(
      smoothstep(0.05, 0.5, openness)
        .mul(finish.specOcc)
        .mul(
          isFemaleVulva
            ? skinSpecular(look)
                .mul(matteCrepe.mul(0.28).oneMinus())
                .add(moistFilm.mul(arousalFlush).mul(0.06))
            : skinSpecular(look).add(mucosa.mul(arousalFlush).mul(0.14)),
        ),
    );
    // Natural satin gloss on glans, hydrated mucosa & aroused papillae (soft velvety matte on outer labia minora).
    const wetness = isFemaleVulva
      ? moistFilm
          .mul(float(0.11).add(arousalFlush.mul(0.28)))
          .add(glansLike.mul(float(0.05).add(arousalFlush.mul(0.12))))
      : mucosa.mul(
          isNipple
            ? float(0.12).add(arousalFlush.mul(0.38))
            : float(0.1).add(arousalFlush.mul(smoothstep(0.35, 0.95, mucosa)).mul(0.34)),
        );
    const coatToneAtten = isNipple
      ? mix(look.tone.mul(0.35).oneMinus(), float(0.92), mix(float(0.58), float(0.9), nipPapF))
      : isFemaleVulva
        ? mix(
            look.tone.mul(0.35).oneMinus(),
            float(0.68).sub(look.tone.mul(0.18)),
            moistFilm.clamp(0, 1),
          )
        : mix(look.tone.mul(0.35).oneMinus(), float(0.85), mucosa.mul(0.7));
    const skinCoat = (
      isFemaleVulva
        ? finish.coat.mul(matteCrepe.mul(0.68).oneMinus()).add(vulvaPubCoat).add(wetness)
        : finish.coat.add(wetness)
    )
      .max(0)
      .mul(isFemaleVulva ? vulvaDry.mul(0.46).oneMinus() : float(1))
      .mul(coatToneAtten);
    settled.coat.assign(
      smoothstep(0.1, 0.5, openness).mul(mix(skinCoat.mul(finish.specOcc), float(0.55), nail)),
    );
    settled.coatRoughness.assign(
      mix(
        isFemaleVulva
          ? mix(
              filtered.film,
              mix(
                float(0.29),
                float(0.15),
                moistBreakup.mul(float(0.4).add(arousalFlush.mul(0.6))),
              ),
              moistFilm.clamp(0, 1),
            )
          : mix(filtered.film, float(0.18), mucosa.mul(float(0.4).add(arousalFlush.mul(0.5)))),
        float(0.14),
        nail,
      ),
    );
    settled.sheen.assign(
      vec3(0.045)
        .mul(look.tone.mul(0.35).oneMinus())
        .mul(nail.oneMinus())
        .mul(
          (isFemaleVulva ? max(moistFilm.clamp(0, 1), matteCrepe.mul(0.7)) : mucosa)
            .mul(0.75)
            .oneMinus(),
        )
        .mul(smoothstep(0.08, 0.45, openness)),
    );
    settled.sheenRoughness.assign(float(0.64));
    // Thin, blood-rich labial folds and vascular mucosa have a shorter optical scatter mean-free-path
    // (~1.8-2.6 mm) than broad torso skin (8.5 mm); keeping spread proportional prevents red light
    // from draining off narrow sunlit labia minora ridges into cyan-white edges with orange halos.
    const vulvaSpread = isFemaleVulva
      ? mix(
          float(0.22),
          mix(
            float(0.68),
            float(0.2),
            max(matteCrepe, max(mucosa.mul(0.85), glansLike)).clamp(0, 1),
          ),
          smoothstep(0.05, 0.45, openness),
        )
          .mul(anat2.w.oneMinus())
          .add(anat2.w)
      : float(1);
    settled.spread.assign(isFemaleVulva ? vulvaSpread.clamp(0.18, 1) : nail.mul(0.75).oneMinus());
    settled.cavity.assign(openness.mul(sqrt(openness)).mul(finish.specOcc));
    return colour;
  });
  return material;
}

/** Where a beard grows, from 0 to 1, along the same lines as its strands (`body/beard.ts`). */
function beardArea(r: N): N {
  const side = abs(r.x);
  let cheek = float(CHEEK[0]![1]);
  for (const [i, [to, high]] of CHEEK.slice(1).entries()) {
    const [from, low] = CHEEK[i]!;
    cheek = cheek.add(
      r.z
        .sub(from)
        .div(to - from)
        .clamp()
        .mul(high - low),
    );
  }
  // The moustache reaches higher than the cheek, up to the nose.
  const lip = float(1.559).sub(sq(side).mul(9));
  const line = mix(cheek, lip, smoothstep(0.036, 0.028, side).mul(smoothstep(0.105, 0.12, r.z)));
  const jaw = r.y.sub(float(0.1).sub(r.z).max(0).mul(0.5)).sub(1.47);
  return smoothstep(-0.004, 0.02, jaw)
    .mul(smoothstep(line.add(0.003), line.sub(0.009), r.y))
    .mul(smoothstep(0.028, 0.056, r.z));
}
