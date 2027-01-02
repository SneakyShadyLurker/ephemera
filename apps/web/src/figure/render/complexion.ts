import type { FaceTrait, FigureSpec } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { facialAge } from "../body/age.ts";
import { random } from "../body/face.ts";
import { clamp, smooth } from "../body/model.ts";

// Width, height and lower edge of the painted region in template millimetres.
const WIDTH = 148,
  HEIGHT = 192,
  BOTTOM = 1478,
  SIZE = 512;
export const FACE_PAINT_SCALE = [1000 / WIDTH, 1000 / HEIGHT] as const;
export const FACE_PAINT_ORIGIN = [0.5, -BOTTOM / HEIGHT] as const;

// Ears have zero weight in the face chart. An outer ear or lobe mark
// sits on the rim about 40 mm forward of the template origin.
export function earSite(point: FigureSpec["faceMark"], amount: number) {
  if (!point || Math.abs(point[0]) < WIDTH / 2 || amount <= 0) return undefined;
  return new THREE.Vector4(point[0] / 1000, point[1] / 1000, 0.04, amount);
}

/** A small, filtered layer in head space. Its four channels hold changes
 * in melanin, perfusion, surface oil and microrelief. Each feature has
 * its own seed so an edit never moves unrelated marks. No source pixels. */
export function facePaint(spec: FigureSpec, f: Record<FaceTrait, number>) {
  const field = new Float32Array(SIZE * SIZE * 4);
  function paint(
    x: number,
    y: number,
    rx: number,
    ry: number,
    melanin: number,
    blood = 0,
    oil = 0,
    relief = 0,
    power = 2,
  ) {
    const u = (x / WIDTH + 0.5) * SIZE - 0.5,
      v = ((y - BOTTOM) * SIZE) / HEIGHT - 0.5;
    const a = (rx * SIZE) / WIDTH,
      b = (ry * SIZE) / HEIGHT;
    const right = Math.min(SIZE - 2, Math.floor(u + a)),
      top = Math.min(SIZE - 2, Math.floor(v + b));
    for (let j = Math.max(1, Math.ceil(v - b)); j <= top; j++) {
      const dy = ((j - v) / b) ** 2;
      for (let i = Math.max(1, Math.ceil(u - a)); i <= right; i++) {
        const d = dy + ((i - u) / a) ** 2;
        if (d > 1) continue;
        const w = (1 - d) ** power,
          t = 4 * (j * SIZE + i);
        field[t]! += w * melanin;
        field[t + 1]! += w * blood;
        field[t + 2]! += w * oil;
        field[t + 3]! += w * relief;
      }
    }
  }

  const next = random(spec.seed ^ 0x6a8b2f3);
  const [x, y] = spec.faceMark ?? [
    (next() < 0.5 ? -1 : 1) * (27 + next() * 15),
    1530 + next() * 52,
  ];
  if (f.beautyMark > 0 && Math.abs(x) < WIDTH / 2) {
    paint(x, y, 2.1, 2.2, 0.22 * f.beautyMark, 0.02, -0.03, -0.04, 2);
    paint(x, y, 1.35, 1.5, 0.58 * f.beautyMark, 0.02, -0.05, -0.08, 1.25);
  }
  const scar = random(spec.seed ^ 0x4617);
  const [start, centre] = spec.faceScar ?? [scar() < 0.5 ? -44 : 44, 1565],
    tilt = 0.45 * scar() - 0.225;
  if (f.scar > 0 && Math.abs(start) < WIDTH / 2)
    for (let i = -16; i <= 16; i++) {
      // Separate the warm margin from the smoother, pale centre. A single
      // stroke loses its contrast when blood and pigment cancel each other.
      const taper = smooth(16, 7, Math.abs(i));
      const amount = taper * f.scar;
      const x = start + i * tilt + 0.36 * Math.sin(i * 0.23) + 0.19 * (scar() - 0.5);
      paint(x, centre + i, 1.3 + taper, 1.32, 0.15 * amount, 0.12 * amount);
      paint(
        x,
        centre + i,
        0.84 + 0.43 * taper,
        1.37,
        -(0.255 + 0.085 * spec.skin.tone) * amount,
        -0.156 * amount,
        0.095 * amount,
        -0.19 * amount,
      );
    }
  const { youth, fine, deep } = facialAge(spec.age, spec.seed);
  // Continuous pigment and vascular fields. Keep their pattern fixed as
  // someone ages, including in the absence of a photographic sample.
  const tissue = random(spec.seed ^ 0xb4e32);
  const heat =
    spec.faceWarmth ??
    Array.from({ length: 5 }, (_, i) => {
      const variation = 0.48 * (tissue() - 0.5);
      return i < 2 && spec.face.flush !== undefined ? 0 : variation;
    });
  const speck = random(spec.seed ^ 0x613a3df);
  for (let i = 0; i < 88; i++) {
    const side = speck() < 0.5 ? -1 : 1;
    const x = side * (21 + speck() * 36),
      y = speck() < 0.76 ? 1555 + speck() * 39 : 1621 + speck() * 32;
    const r = 0.7 + speck() ** 2 * 2.7;
    const pigment = smooth(speck() * 0.72, 1.3, deep) * (0.12 + 0.29 * speck());
    paint(x, y, r, 0.84 * r, pigment, 0, -0.05 * pigment, 0.08 * pigment, 1.45);
  }
  // Diffuse warmth and orbital shadow, with independent fine variation.
  for (const sign of [-1, 1]) {
    paint(sign * 39, 1570, 30, 23, 0, heat[sign > 0 ? 0 : 1]! * 0.19 + youth * 0.04, -0.04 * fine);
    paint(sign * 32, 1590, 20, 7, 0.047 * fine, 0.025 * fine, -0.03 * fine);
    paint(sign * 57, 1612, 17, 26, 0.038 * deep, 0, -0.04 * fine);
    paint(sign * 33, 1592, 26, 10, 0.076 * f.underEye, 0.012 * f.underEye);
    paint(sign * 41, 1565, 34, 36, 0, 0.115 * f.flush);
    paint(sign * 35, 1571, 31, 25, 0, 0, 0.034 * f.sheen, 0.072 * f.skinGrain);
  }
  paint(0, 1570, 18, 19, 0, heat[2]! * 0.2 + 0.039, 0.06);
  paint(0, 1505, 21, 18, 0, heat[3]! * 0.18);
  paint(0, 1641, 52, 24, 0, heat[4]! * 0.15);
  paint(0, 1587, 22, 47, 0, 0, 0.075 * f.sheen, 0.075 * f.skinGrain);
  paint(0, 1642, 60, 28, 0, 0, 0.06 * f.sheen, 0.046 * f.skinGrain);
  const blemish = random(spec.seed ^ 0x7967);
  for (let i = 0; i < Math.round(15 * f.blemishes); i++) {
    const x = (blemish() < 0.5 ? -1 : 1) * (25 + blemish() * 23),
      y = 1517 + blemish() * 68;
    const size = 0.79 + blemish() * 1.7;
    paint(x, y, size * 1.6, size * 1.55, 0.04, 0.16 + blemish() * 0.14, -0.02, 0.16);
    paint(x, y, size, size, 0.11, 0.11);
  }
  // Keep the salient observed clusters in place. Fill in the finer,
  // unresolved freckles mainly on the upper cheeks and nose bridge.
  for (const [x, y, r, d] of spec.faceSpots ?? [])
    paint(x, y, r * 1.62, r * 1.67, d * 1.27, d * 0.075);
  const amount = spec.faceFreckles ?? spec.skin.freckles;
  const freckles = random(spec.seed ^ 0x2cc816);
  const count = Math.round(240 * amount);
  for (let i = 0; i < count; i++) {
    const roll = i % 10;
    const sign = freckles() < 0.5 ? -1 : 1;
    let x: number;
    let y: number;
    if (roll < 3) {
      // Nose bridge and nasal flanks.
      x = sign * freckles() * 14;
      y = 1574 + (freckles() + freckles() - 1) * 14;
    } else if (roll < 8) {
      // Malar cheeks and infraorbital scatter.
      x = sign * (17 + freckles() * 38);
      y = 1568 + (freckles() + freckles() - 1) * 20;
    } else {
      // Subtle forehead, temple and chin continuation for denser freckling.
      x = sign * freckles() * 48;
      y = freckles() < 0.65 ? 1626 + freckles() * 24 : 1506 + freckles() * 20;
    }
    const r = 0.52 + 1.35 * freckles() ** 1.9;
    const aspect = 0.72 + freckles() * 0.64;
    const strength = 0.09 + 0.44 * freckles() ** 1.8;
    // Two offset micro-lobes produce organic non-circular ephelides with crisp 512px margins.
    paint(x, y, r, r * aspect, strength * 0.76, strength * 0.09, 0, 0, 1.35);
    paint(
      x + (freckles() - 0.5) * r * 0.7,
      y + (freckles() - 0.5) * r * 0.7,
      r * 0.72,
      r * aspect * 0.76,
      strength * 0.42,
      strength * 0.05,
      0,
      0,
      1.35,
    );
  }
  const bytes = new Uint8Array(field.length);
  for (let i = 0; i < field.length; i++)
    bytes[i] = Math.round(128 + clamp(field[i]! * (i % 4 === 0 ? 92 : 240), -128, 127));
  const map = new THREE.DataTexture(bytes, SIZE, SIZE);
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}
