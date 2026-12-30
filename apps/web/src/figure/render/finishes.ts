import * as THREE from "three/webgpu";
import { random } from "../body/face.ts";
import type { Work } from "../body/work.ts";

/** One atlas for the entire room. Coordinates are in swatches of 512 texels. */
export const SWATCH = {
  walnut: [0, 0],
  linen: [1, 0],
  print: [0, 1],
  garden: [1, 1],
  wool: [2, 0],
} as const;
export type Finish = keyof typeof SWATCH;
const TILE = 512;

type Brush = OffscreenCanvasRenderingContext2D;

function wood(c: Brush, next: () => number) {
  c.fillStyle = "#dec6ad";
  c.fillRect(0, 0, TILE, TILE);
  for (let i = 0; i < 1650; i++) {
    const y = next() * 550 - 18;
    const wave = Math.sin(y / 54) * 11;
    c.lineWidth = next() ** 3 * 3 + 0.3;
    c.strokeStyle = i % 4 === 1 ? "rgba(255,244,214,.24)" : "rgba(65,22,6,.10)";
    c.beginPath();
    c.moveTo(0, y);
    c.bezierCurveTo(160, y + wave, 400, y - wave * 2 + next() * 8, TILE, y + wave);
    c.stroke();
  }
}

function textile(c: Brush, next: () => number) {
  c.fillStyle = "#e9e4dc";
  c.fillRect(0, 0, TILE, TILE);
  for (let i = 0; i < TILE; i += 2) {
    c.fillStyle = `rgba(46,27,19,${0.028 + next() * 0.06})`;
    c.fillRect(0, i, TILE, 1);
    c.fillRect(i, 0, 1, TILE);
  }
  // Slubs of different lengths break up the regular warp.
  for (let i = 0; i < 4900; i++) {
    c.fillStyle = i % 2 ? "#ffffff50" : "#554b4024";
    c.fillRect(next() * TILE, next() * TILE, 2 + next() * 24, next() * 2);
  }
}

function disk(c: Brush, x: number, y: number, radius: number, colour: string) {
  c.fillStyle = colour;
  c.beginPath();
  c.arc(x, y, radius, 0, Math.PI * 2);
  c.fill();
}

/** A cut-paper valley on the wall, and the distant tree line beyond the glazing. */
function* landscape(c: Brush, next: () => number, outside: boolean): Work<void> {
  const gradient = c.createLinearGradient(0, 0, 0, 420);
  gradient.addColorStop(0, outside ? "#849ba6" : "#c3855c");
  gradient.addColorStop(0.65, outside ? "#f8edd0" : "#f1d8ac");
  c.fillStyle = gradient;
  c.fillRect(0, 0, TILE, TILE);
  if (!outside) disk(c, 334, 172, 65, "#f7e6bd");
  const ridges = ["#b8a78d", "#927e6c", "#666659", "#404e47", "#263938", "#172b28"];
  ridges.forEach((colour, i) => {
    c.fillStyle = colour;
    let ridge = 0;
    for (let x = 0; x < TILE; x++) {
      ridge = ridge * 0.987 + next() * 4 - 2;
      const y = 206 + 44 * i + Math.cos(x * 0.012 + i * 4) * 48 + ridge;
      c.fillRect(x, y, 1, TILE - y);
      if (i < 2 || next() < 0.6) continue;
      const h = (0.25 + next() ** 2) * i * (outside ? 18 : 8);
      for (let j = 0; j < h; j++) {
        const w = j * (0.015 + next() * 0.12);
        c.fillRect(x - w, y - h + j, 2 * w + 1, 2);
      }
    }
  });
  if (outside) {
    yield;
    // Leaf clusters resolve into small highlights through the frosted glass.
    for (let i = 0; i < 180; i++) {
      if (i === 90) yield;
      const x = next() * TILE;
      const y = 428 + 71 * Math.sin(x / 88) - next() ** 2 * 142;
      for (let j = 0; j < 42; j++) {
        const u = x + (next() - 0.5) * 55;
        const v = y + (next() - 0.5) * 48;
        disk(c, u, v, 3 + next() * 5, j % 3 === 0 ? "#88956e70" : "#33473e55");
      }
    }
    const haze = c.createLinearGradient(0, 0, 0, TILE);
    haze.addColorStop(0.35, "#f5e6c980");
    haze.addColorStop(0.95, "#ced6b615");
    c.fillStyle = haze;
    c.fillRect(0, 0, TILE, TILE);
  }
}

/** Hooked diamonds and reciprocal borders, woven on a fine irregular ground. */
function carpet(c: Brush, next: () => number) {
  const red = "#873f32",
    blue = "#293d3d",
    straw = "#d5a967",
    flax = "#d5bd90";
  c.fillStyle = red;
  c.fillRect(0, 0, 1024, 1024);
  const diamond = (x: number, y: number, size: number, colour: string) => {
    c.fillStyle = colour;
    for (let i = -size; i < size; i += 3) {
      const w = size - Math.abs(i);
      c.fillRect(x - w, y + i, 2 * w, 3);
    }
  };
  for (let row = 0; row < 17; row++) {
    for (let col = 0; col < 9; col++) {
      const x = 64 + col * 112 + (row % 2) * 56,
        y = 64 + row * 56;
      diamond(x, y, 45, "#532c28");
      diamond(x, y, 40, row % 2 ? "#b35d37" : blue);
      diamond(x, y, 27, row % 2 ? blue : red);
      diamond(x, y, 14, straw);
      for (const sign of [-1, 1]) {
        diamond(x + sign * 44, y, 6, flax);
        diamond(x, y + sign * 43, 6, flax);
      }
    }
  }
  for (let edge = 0; edge < 4; edge++) {
    for (const [y, w, colour] of [
      [0, 130, blue],
      [9, 3, straw],
      [22, 87, red],
      [28, 74, flax],
      [33, 64, blue],
      [114, 3, straw],
      [122, 3, straw],
    ] as const) {
      c.fillStyle = colour;
      c.fillRect(y, y, 1024 - y * 2, w);
    }
    for (let j = 0; j < 17; j++) {
      const x = 64 + 56 * j;
      diamond(x, 65, 26, j % 2 ? red : straw);
      diamond(x, 65, 16, j % 2 ? flax : red);
      diamond(x, 65, 7, blue);
    }
    c.translate(1024, 0);
    c.rotate(Math.PI / 2);
  }
  // A faded central field lets the medallion and the border show through the pile.
  const wear = c.createRadialGradient(512, 512, 20, 512, 512, 490);
  wear.addColorStop(0, "#552623c4");
  wear.addColorStop(0.78, "#58292285");
  wear.addColorStop(1, "#5c333030");
  c.fillStyle = wear;
  c.fillRect(0, 0, 1024, 1024);
  for (let y = 0; y < 1024; y++) {
    c.fillStyle = y % 2 ? "#fff6cb0d" : "#1e151511";
    c.fillRect(0, y, 1024, 1);
    c.fillRect(y, 0, 1, 1024);
    c.fillStyle = "#f3ce9c21";
    c.fillRect(next() * 1012, y, 2 + next() * 10, 1);
  }
}

export function* finishes(): Work<THREE.CanvasTexture<OffscreenCanvas>> {
  const sheet = new OffscreenCanvas(4 * TILE, 2 * TILE);
  const c = sheet.getContext("2d")!;
  const next = random(4928);
  for (const [name, [x, y]] of Object.entries(SWATCH)) {
    c.save();
    c.translate(x * TILE, y * TILE);
    c.beginPath();
    const width = name === "wool" ? TILE * 2 : TILE;
    c.rect(0, 0, width, width);
    c.clip();
    if (name === "walnut") wood(c, next);
    else if (name === "linen") textile(c, next);
    else if (name === "wool") carpet(c, next);
    else yield* landscape(c, next, name === "garden");
    c.restore();
    yield;
  }
  // Mottle the plaster in broad translucent passes. It shares the linen tile.
  for (const size of [32, 16, 8, 4]) {
    const flecks = new OffscreenCanvas(size, size);
    const brush = flecks.getContext("2d")!;
    const noise = brush.createImageData(size, size);
    for (let i = 0; i < noise.data.length; i += 4) {
      noise.data.fill(next() > 0.5 ? 255 : 0, i, i + 3);
      noise.data[i + 3] = 19 * next();
    }
    brush.putImageData(noise, 0, 0);
    c.drawImage(flecks, TILE, 0, TILE, TILE);
  }
  const map = new THREE.CanvasTexture(sheet);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

/** Project the low parts of the furniture onto the floor on layout. Shadows from
 * the sun move independently of the diffuse occlusion under feet and seats. */
export class Footprints {
  private readonly sheet = new OffscreenCanvas(512, 512);
  /** Made with the sheet: a canvas without a context cannot be copied to the graphics chip. */
  private readonly brush = this.sheet.getContext("2d")!;
  private readonly marks: { bounds: THREE.Box3; wall: THREE.Vector3 }[] = [];
  private scale = 0;
  readonly map = new THREE.CanvasTexture(this.sheet);

  readonly width: number;

  constructor(width: number) {
    this.width = width;
  }

  add(shape: THREE.BufferGeometry, wall: THREE.Vector3): void {
    shape.computeBoundingBox();
    const { min, max } = shape.boundingBox!;
    if (min.y < 0.48 && max.x - min.x < 3 && max.z - min.z < 3)
      this.marks.push({ bounds: shape.boundingBox!, wall });
  }

  arrange(scale: number): void {
    if (scale === this.scale) return;
    this.scale = scale;
    const c = this.brush;
    c.resetTransform();
    c.fillStyle = "white";
    c.fillRect(0, 0, this.sheet.width, this.sheet.height);
    c.translate(this.sheet.width / 2, this.sheet.height / 2);
    c.scale(this.sheet.width / (this.width * scale), this.sheet.height / (this.width * scale));
    for (const { bounds, wall } of this.marks) {
      c.save();
      c.translate(wall.x * scale, wall.z * scale);
      this.shade(c, bounds);
      c.restore();
    }
    this.map.needsUpdate = true;
  }

  private shade(c: Brush, { min, max }: THREE.Box3): void {
    const gap = Math.max(0, min.y);
    const blur = 0.092 + gap;
    c.translate((max.x + min.x) / 2, (max.z + min.z) / 2);
    c.scale(0.7 * (max.x - min.x) + blur, 0.7 * (max.z - min.z) + blur);
    c.globalAlpha = 0.94 * Math.exp(-3.8 * gap);
    const shade = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    shade.addColorStop(0, "#000");
    shade.addColorStop(0.45, "#000a");
    shade.addColorStop(1, "#0000");
    c.fillStyle = shade;
    c.fillRect(-1, -1, 2, 2);
  }
}
