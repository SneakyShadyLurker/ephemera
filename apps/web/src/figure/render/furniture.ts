import * as THREE from "three/webgpu";
import type { Work } from "../body/work.ts";
import type { Joinery, Paint, Point } from "./joinery.ts";

export const walnut = { colour: 0xb38a70, finish: "walnut", roughness: 0.39 } as const;
const rosewood = { ...walnut, colour: 0x895d4d };
const brass = { colour: 0xf3bd73, roughness: -0.32 };
const pottery = { colour: 0x427572, roughness: 0.24 };
const iron = { colour: 0x302b28, roughness: 0.38 };
const linen = 0xffe6bc;
const covers = [0x40534f, 0x8e4134, 0x563832, 0xb88b57, 0xd4b997, 0x243b42, 0x612e34];
const halfPi = Math.PI / 2;

function vase(b: Joinery, at: Point, paint: Paint = pottery) {
  b.turn(paint, at, [
    [0.065, 0],
    [0.068, 0.012],
    [0.111, 0.076],
    [0.12, 0.13],
    [0.114, 0.166],
    [0.097, 0.193],
    [0.047, 0.221],
    [0.039, 0.242],
    [0.042, 0.28],
    [0.033, 0.28],
    [0.027, 0.245],
    [0.032, 0.219],
    [0, 0.165],
  ]);
}

function stack(b: Joinery, x: number, y: number, z: number) {
  for (let i = 0; i < 3; i++) {
    b.at([x, y + 0.035 * i, z], b.next() * 0.5 - 0.25, () => {
      const w = 0.255 - 0.018 * i;
      const colour = covers[i + 2]!;
      b.box(colour, [0, 0.0175, 0], [w, 0.035, 0.176]);
      b.box(0xe4cfa8, [0, 0.0175, 0.003], [w - 0.011, 0.025, 0.174]);
    });
  }
}

/** Fluted doors, inset feet, a solid top and two little pulls per pair. */
function cabinet(b: Joinery, width: number, height: number, count: number) {
  b.box(rosewood, [0, 0.075, 0.2], [width - 0.13, 0.15, 0.31]);
  b.box(rosewood, [0, height / 2 + 0.04, 0.22], [width, height - 0.16, 0.43]);
  b.box(walnut, [0, height - 0.02, 0.245], [width + 0.04, 0.04, 0.49], 0.009);
  for (let i = 0; i < count; i++) {
    const w = width / count;
    const x = (i - (count - 1) / 2) * w;
    const h = height - 0.18;
    b.box(walnut, [x, h / 2 + 0.128, 0.444], [w - 0.009, h, 0.027], 0.006);
    for (let j = 0; j < 17; j++) {
      const xx = x + ((j - 8) * (w - 0.09)) / 17;
      b.post(
        walnut,
        [xx, 0.148, 0.456],
        [xx, height - 0.075, 0.456],
        (w - 0.12) / 34,
        undefined,
        6,
      );
    }
    const pull = x + (i % 2 ? -1 : 1) * (w / 2 - 0.058);
    b.post(brass, [pull, height * 0.59, 0.48], [pull, height * 0.59, 0.511], 0.008, 0.021);
  }
}

function bookcase(b: Joinery) {
  cabinet(b, 1.34, 0.58, 2);
  b.box(rosewood, [0, 1.71, 0.033], [1.32, 2.27, 0.06]);
  for (const x of [-0.648, 0.648]) {
    b.box(walnut, [x, 1.72, 0.195], [0.051, 2.28, 0.39], 0.006);
    b.box(brass, [x, 1.72, 0.392], [0.008, 2.27, 0.005]);
  }
  for (let row = 0; row < 6; row++) {
    const y = 0.58 + row * 0.375;
    b.box(walnut, [0, y + 0.36, 0.19], [1.31, 0.03, 0.38]);
    const gap = row === 1 || row === 3;
    if (gap) {
      if (row === 1) vase(b, [0.412, y, 0.214], linen);
      else stack(b, 0.412, y, 0.23);
    }
    for (let x = -0.615; x < (gap ? 0.17 : 0.577); ) {
      const w = 0.025 + b.next() * 0.044;
      const h = 0.198 + b.next() * 0.115;
      const z = 0.279 + b.next() * 0.06;
      const cover = covers[Math.floor(b.next() * covers.length)]!;
      const cx = x + w / 2;
      b.box(cover, [cx, y + h / 2, z - 0.103], [w, h, 0.206]);
      b.add(
        new THREE.PlaneGeometry(w - 0.008, 0.184),
        0xbfa883,
        [cx, y + h + 0.001, z - 0.115],
        [-halfPi, 0, 0],
      );
      for (const line of b.next() > 0.37 ? [0.025, h - 0.045, h - 0.035] : [h - 0.071])
        b.add(new THREE.PlaneGeometry(w * 0.92, 0.004), brass, [cx, y + line, z + 0.001]);
      x += w + 0.003;
    }
  }
}

/** A stuffed pillow has full faces and pinches at the four sewn corners. */
function pillow(b: Joinery, side: number) {
  const cushion = new THREE.BoxGeometry(2, 2, 2, 14, 14, 4);
  const p = cushion.getAttribute("position");
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i);
    const fullness = (1 - 0.95 * x * x) * (1 - 0.95 * y * y);
    const fold = Math.sin(17 * x + 3 * y) * 0.012 * Math.abs(y) ** 4;
    p.setXYZ(
      i,
      x * (0.201 + 0.016 * y * y - 0.017 * z * z),
      y * (0.202 + 0.014 * x * x - 0.017 * z * z),
      z * (0.026 + 0.109 * Math.sqrt(fullness) + fold),
    );
  }
  cushion.computeVertexNormals();
  b.add(
    cushion,
    side === 1 ? 0xf2cd8f : 0x395c56,
    [side * 0.669, 0.65, -0.035],
    [-0.32, 0.14 * side, side * -0.19],
  );
}

/** Pleats follow the top, rounded edge and hanging fold of a striped woven throw. */
function throwRug(b: Joinery) {
  const fold = (u: number, t: number): Point => {
    const angle = Math.max(0, Math.min(1, (t - 0.41) / 0.16)) * halfPi;
    const wave = 0.019 * Math.cos(27 * u + 2.5 * t) + 0.011 * Math.sin(49 * u - t);
    const radius = 0.102 + wave;
    return [
      0.44 + 0.497 * u - 0.139 * t,
      0.385 + radius * Math.cos(angle) - Math.max(t - 0.57, 0) * (0.62 - 0.112 * u),
      0.365 + radius * Math.sin(angle) + Math.min(0, t - 0.41) * 0.94 + 0.046 * u,
    ];
  };
  let start = 0;
  for (const [end, rows, dye] of [
    [0.804, 21, 0x496966],
    [0.85, 1, linen],
    [0.91, 2, 0x304c4b],
    [0.928, 1, linen],
    [1, 2, 0x496966],
  ] as const) {
    const cloth = new THREE.PlaneGeometry(1, 1, 48, rows);
    const p = cloth.getAttribute("position");
    for (let i = 0; i < p.count; i++)
      p.setXYZ(i, ...fold(p.getX(i), start + (0.5 - p.getY(i)) * (end - start)));
    cloth.computeVertexNormals();
    b.add(cloth, dye, [0, 0, 0]);
    start = end;
  }
  for (let i = -18; i <= 18; i++)
    b.post(linen, fold(i / 36, 1), fold(i / 36, 1.064 + b.next() * 0.028), 0.0026, 0.0018, 4);
}

/** A bentwood daybed with a channelled back, loose seat pads and piped bolsters. */
function settee(b: Joinery) {
  const velvet = 0xb55d3c;
  for (const side of [-1, 1]) {
    for (const z of [-1, 1]) {
      const foot: Point = [1.06 * side, 0, z * 0.355];
      b.post(rosewood, foot, [side * 0.99, 0.24, z * 0.295], 0.021, 0.041);
      b.post(brass, foot, [side * 1.045, 0.048, z * 0.343], 0.023, 0.027);
    }
    b.box(velvet, [side * 0.532, 0.366, 0.035], [1.066, 0.186, 0.777], 0.075);
    b.box(velvet, [side * 1.116, 0.427, 0], [0.19, 0.42, 0.821], 0.094);
    b.add(
      new THREE.CylinderGeometry(0.107, 0.107, 0.52, 32),
      0x2d5954,
      [side * 0.937, 0.568, 0.07],
      [halfPi, 0, 0],
    );
    for (const end of [-0.17, 0.31]) {
      b.add(new THREE.TorusGeometry(0.107, 0.004, 5, 32), 0xe7b874, [side * 0.937, 0.568, end]);
    }
    pillow(b, side);
  }
  b.box(rosewood, [0, 0.229, 0], [2.4, 0.094, 0.846], 0.038);
  b.box(brass, [0, 0.206, 0.42], [2.28, 0.007, 0.003]);
  b.box(velvet, [0, 0.57, -0.347], [2.36, 0.655, 0.188], 0.087, [-0.14, 0, 0]);
  for (let i = -5; i <= 5; i++) {
    b.box(velvet, [0.204 * i, 0.661, -0.269], [0.215, 0.492, 0.143], 0.07, [-0.14, 0, 0]);
  }
  throwRug(b);
}

function standingLamp(b: Joinery) {
  b.turn(
    brass,
    [0, 0, 0],
    [
      [0.174, 0],
      [0.174, 0.022],
      [0.05, 0.045],
      [0.018, 0.094],
      [0.014, 1.59],
    ],
  );
  b.post(iron, [0, 1.475, 0], [0, 1.526, 0], 0.029);
  b.add(new THREE.SphereGeometry(0.047, 16, 10), linen, [0, 1.561, 0]);
  for (let i = 0; i < 3; i++)
    b.at([0, 0, 0], (i * Math.PI * 2) / 3, () =>
      b.post(brass, [0, 1.485, 0], [0.28, 1.31, 0], 0.003),
    );
  const shade = new THREE.CylinderGeometry(0.192, 0.287, 0.365, 112, 1, true);
  const p = shade.getAttribute("position");
  for (let i = 1; i < p.count; i += 2) p.setXYZ(i, 0.94 * p.getX(i), p.getY(i), 0.94 * p.getZ(i));
  shade.computeVertexNormals();
  b.add(shade, linen, [0, 1.492, 0]);
  for (const [r, y] of [
    [0.187, 1.673],
    [0.28, 1.31],
  ] as const) {
    b.add(new THREE.TorusGeometry(r, 0.008, 6, 48), brass, [0, y, 0], [halfPi, 0, 0]);
  }
}

function table(b: Joinery) {
  b.turn(
    rosewood,
    [0, 0, 0],
    [
      [0.19, 0],
      [0.19, 0.026],
      [0.136, 0.04],
      [0.068, 0.071],
      [0.036, 0.126],
      [0.037, 0.385],
      [0.084, 0.44],
      [0.175, 0.469],
    ],
  );
  b.post(brass, [0, 0.461, 0], [0, 0.481, 0], 0.304, 0.304, 48);
  b.post(walnut, [0, 0.481, 0], [0, 0.505, 0], 0.3, 0.3, 48);
  stack(b, -0.08, 0.505, 0);
  b.turn(
    linen,
    [0.155, 0.505, 0.06],
    [
      [0.033, 0],
      [0.049, 0.039],
      [0.052, 0.083],
      [0.047, 0.083],
      [0.044, 0.06],
      [0, 0.06],
    ],
  );
  b.add(new THREE.TorusGeometry(0.029, 0.006, 7, 18), linen, [0.209, 0.549, 0.06]);
  b.post(0x291913, [0.155, 0.56, 0.06], [0.155, 0.57, 0.06], 0.045);
}

function foliage(b: Joinery) {
  b.turn(
    0xb07c5f,
    [0, 0, 0],
    [
      [0.148, 0],
      [0.205, 0.372],
      [0.22, 0.379],
      [0.219, 0.422],
      [0.193, 0.422],
      [0.192, 0.38],
      [0, 0.38],
    ],
  );
  b.post(0x352419, [0, 0.38, 0], [0, 0.397, 0], 0.192);
  for (let i = 0; i < 27; i++) {
    const fraction = i / 27;
    const height = 0.63 + 1.056 * fraction;
    const out = 0.095 + 0.26 * (1 - fraction);
    const length = 0.36 + 0.2 * b.next();
    const width = 0.134 + 0.116 * b.next();
    b.at([0, 0, 0], i * 2.4, () => {
      b.post(0x496039, [0, 0.385, 0], [0, height, out], 0.009, 0.004, 6);
      const blade = new THREE.PlaneGeometry(1, 1, 4, 12);
      const positions = blade.getAttribute("position");
      for (let j = 0; j < positions.count; j++) {
        const t = positions.getY(j) + 0.5;
        const x = positions.getX(j) * width * Math.sin(Math.PI * t) ** 0.65;
        const bow = length * t * (0.75 + 0.66 * fraction - t);
        positions.setXYZ(j, x, bow + Math.abs(x) * 0.45, t * length * (1 - 0.45 * fraction));
      }
      blade.computeVertexNormals();
      b.add(
        blade,
        [0x4c7036, 0x2e5b3e, 0x628348][i % 3]!,
        [0, height, out],
        [0, 0, (b.next() - 0.5) * 0.81],
      );
    });
  }
}

export function* library(b: Joinery): Work<void> {
  for (const x of [-2.36, 2.36]) {
    b.at([x, 0, 0], 0, () => bookcase(b));
    yield;
  }
  b.at([0, 0, 0.67], 0, () => settee(b));
  yield;
  b.at([-1.53, 0, 1.015], 0.43, () => table(b));
  b.at([1.37, 0, 0.575], 0, () => standingLamp(b));
  b.at([2.03, 0, 1.018], 0, () => foliage(b));
}

function framedPrint(b: Joinery, x: number, y: number, w: number, h: number) {
  b.box(iron, [x, y, 0.05], [w, h, 0.076], 0.01);
  b.box(brass, [x, y, 0.088], [w - 0.035, h - 0.035, 0.008]);
  b.box(linen, [x, y, 0.095], [w - 0.057, h - 0.057, 0.01]);
  b.add(new THREE.PlaneGeometry(w - 0.187, h - 0.187), { colour: 0xffffff, finish: "print" }, [
    x,
    y,
    0.103,
  ]);
}

function clock(b: Joinery) {
  b.post(rosewood, [0, 0, 0], [0, 0, 0.073], 0.365, 0.358, 64);
  b.post(0x243b3a, [0, 0, 0.072], [0, 0, 0.078], 0.333, 0.333, 64);
  b.add(new THREE.TorusGeometry(0.335, 0.009, 8, 64), brass, [0, 0, 0.079]);
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6;
    b.box(
      brass,
      [0.277 * Math.sin(a), 0.277 * Math.cos(a), 0.082],
      [0.012, i % 3 ? 0.038 : 0.069, 0.007],
      0,
      [0, 0, -a],
    );
  }
  b.post(linen, [0, 0, 0.091], [-0.15, 0.09, 0.091], 0.012, 0.005);
  b.post(linen, [0, 0, 0.098], [0.195, 0.143, 0.098], 0.008, 0.004);
  b.post(brass, [0, 0, 0.074], [0, 0, 0.111], 0.024);
}

/** A crate of sleeves alongside the gramophone cabinet. */
function records(b: Joinery) {
  b.box(walnut, [0, 0.027, 0], [0.448, 0.054, 0.371]);
  for (const side of [-1, 1]) {
    b.box(rosewood, [side * 0.21, 0.126, 0], [0.028, 0.252, 0.37], 0.006);
    for (const y of [0.096, 0.198])
      b.box(walnut, [0, y, side * 0.176], [0.405, 0.074, 0.023], 0.004);
  }
  for (let i = 0; i < 21; i++) {
    const cover = covers[Math.floor(b.next() * covers.length)]!;
    b.box(cover, [0, 0.211, -0.155 + i * 0.011], [0.321, 0.321, 0.01], 0, [0.017 * i, 0, 0]);
  }
  b.add(new THREE.CircleGeometry(0.093, 36), iron, [0, 0.246, 0.083], [0.34, 0, 0]);
  b.add(new THREE.CircleGeometry(0.034, 24), brass, [0, 0.246, 0.085], [0.34, 0, 0]);
}

export function* listening(b: Joinery): Work<void> {
  cabinet(b, 2.49, 0.77, 4);
  yield;
  framedPrint(b, -0.25, 1.686, 1.59, 1.097);
  for (const side of [-1, 1]) {
    const x = side * 0.97;
    b.box(rosewood, [x, 0.972, 0.224], [0.256, 0.404, 0.292], 0.012);
    for (const [y, r] of [
      [0.897, 0.092],
      [1.08, 0.048],
    ] as const) {
      b.post(iron, [x, y, 0.37], [x, y, 0.384], r, r, 32);
      b.post(0x514b44, [x, y, 0.384], [x, y, 0.393], r * 0.81, r * 0.47, 32);
      b.post(iron, [x, y, 0.393], [x, y, 0.401], r * 0.33);
    }
  }
  b.box(iron, [-0.312, 0.812, 0.253], [0.504, 0.084, 0.39], 0.008);
  b.post(0x171719, [-0.35, 0.854, 0.25], [-0.35, 0.876, 0.25], 0.162, 0.162, 48);
  b.post(0xd77b46, [-0.35, 0.876, 0.25], [-0.35, 0.879, 0.25], 0.052);
  b.post(brass, [-0.119, 0.85, 0.12], [-0.119, 0.913, 0.12], 0.022);
  b.post(brass, [-0.119, 0.91, 0.12], [-0.214, 0.892, 0.319], 0.006);
  vase(b, [0.477, 0.77, 0.238]);
  stack(b, 0.168, 0.77, 0.285);
  b.at([1.54, 0, 0.386], -0.19, () => records(b));
  b.at([-1.91, 0, 0.829], 0, () => foliage(b));
  b.at([2, 0, 0.65], 0, () => standingLamp(b));
}

export function* writing(b: Joinery): Work<void> {
  b.box(walnut, [-0.53, 0.75, 0.45], [1.935, 0.065, 0.791], 0.019);
  for (const x of [-1.365, 0.305]) {
    for (const z of [0.164, 0.761]) b.post(rosewood, [x, 0, z], [x, 0.72, z], 0.023, 0.041);
    b.box(walnut, [x, 0.64, 0.45], [0.18, 0.163, 0.684]);
  }
  stack(b, -1.18, 0.783, 0.519);
  vase(b, [0.167, 0.783, 0.315], linen);
  b.turn(
    pottery,
    [-0.937, 0.783, 0.246],
    [
      [0.046, 0],
      [0.054, 0.115],
      [0.048, 0.115],
      [0.04, 0.014],
      [0, 0.014],
    ],
  );
  for (let i = -2; i < 3; i++)
    b.post(
      i % 2 ? rosewood : brass,
      [-0.937, 0.82, 0.246],
      [-0.937 + i * 0.037, 0.954 + b.next() * 0.052, 0.222 + b.next() * 0.054],
      0.005,
    );
  b.box(linen, [-0.532, 0.794, 0.621], [0.37, 0.021, 0.21], 0, [0, 0.116, 0]);
  b.post(iron, [-0.478, 0.81, 0.672], [-0.357, 0.81, 0.595], 0.006);
  b.at([-0.7, 0, 1.209], -0.43, () => {
    b.box(0x395b55, [0, 0.468, 0], [0.494, 0.106, 0.485], 0.052);
    for (const sign of [-1, 1]) {
      b.post(rosewood, [sign * 0.215, 0, -0.214], [sign * 0.184, 0.44, -0.19], 0.019, 0.029);
      b.post(rosewood, [sign * 0.215, 0, 0.204], [sign * 0.2, 0.92, 0.283], 0.022);
    }
    b.box(walnut, [0, 0.862, 0.276], [0.54, 0.161, 0.067], 0.03, [0.08, 0, 0]);
    for (let i = -2; i <= 2; i++)
      b.post(rosewood, [i * 0.067, 0.468, 0.21], [i * 0.067, 0.831, 0.27], 0.01);
  });
  b.at([-0.61, 1.758, 0.035], 0, () => clock(b));
  yield;
  b.box(rosewood, [1.92, 1.37, 0.052], [1.79, 2.74, 0.105]);
  for (const sign of [-1, 1]) {
    const x = 1.92 + sign * 0.426;
    b.box(walnut, [x, 1.35, 0.108], [0.837, 2.67, 0.05]);
    for (const [y, h] of [
      [0.52, 0.757],
      [1.81, 1.575],
    ] as const) {
      b.box(rosewood, [x, y, 0.135], [0.665, h, 0.016]);
      b.box(walnut, [x, y, 0.155], [0.577, h - 0.088, 0.04], 0.012);
    }
    b.post(
      brass,
      [1.92 + sign * 0.064, 0.987, 0.135],
      [1.92 + sign * 0.064, 0.987, 0.218],
      0.019,
      0.045,
    );
  }
}
