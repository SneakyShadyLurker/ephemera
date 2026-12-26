import type { Work } from "../body/work.ts";

/*
 * Finite-element soft tissue at rest. Tetrahedra of nearly incompressible fat
 * and gland sit between a rigid inner wall and an elastic skin that stretches
 * but never pushes. A damped Newton solver moves them until every force
 * balances, so how a body hangs follows from its tissue, not from a stored
 * shape. Metres, kilograms, seconds.
 */

type Vec = readonly [number, number, number];

/** The front of the trunk as a height map, for a breast to rest on. */
export interface HeightField {
  x0: number;
  y0: number;
  cell: number;
  w: number;
  h: number;
  z: Float32Array;
}

export interface Material {
  /** Stiffness in pascals of the cell over three cage nodes. */
  young: (a: number, b: number, c: number) => number;
}

/** Layers of cells between the wall and the skin. */
export const LAYERS = 2;
const POISSON = 0.46;
/** Fat, in kilograms per cubic metre. */
const DENSITY = 920;
/** Skin of 1.8 mm at 22 kPa, as fibres along the mesh's edges. */
const FIBRE = 0.866 * 22000 * 0.0018;
const GRAVITY = 9.81;

export class Tissue {
  /** Nodes, layer by layer: the wall first, the skin last. */
  readonly n: number;
  readonly free: Uint8Array;
  /** Where the nodes are, and where they would be without weight. */
  readonly x: Float64Array;
  readonly X: Float64Array;
  /** Pairs of cage nodes that a skin fibre joins, and the fibres' rest lengths. */
  readonly fibres: Uint32Array;
  readonly rest: Float64Array;
  /** Skin nodes that may touch the trunk below them. */
  readonly overhang: Uint8Array;
  field: HeightField | null = null;

  private readonly cells: Uint32Array;
  private readonly count: number;
  private readonly area: Float64Array;
  private readonly mass: Float64Array;
  private readonly inverse: Float64Array;
  private readonly size: Float64Array;
  private readonly mu: Float64Array;
  private readonly lambda: Float64Array;
  private readonly F: Float64Array;
  private readonly C: Float64Array;
  private readonly J: Float64Array;
  private readonly gradient: Float64Array;
  private readonly diagonal: Float64Array;
  private readonly contact: Float64Array;
  private readonly precond: Float64Array;
  private readonly cgStep: Float64Array;
  private readonly cgR: Float64Array;
  private readonly cgP: Float64Array;
  private readonly cgQ: Float64Array;
  private readonly cgZ: Float64Array;
  private readonly settleStart: Float64Array;
  private touching: number[] = [];

  private readonly nodes: number;
  private readonly tris: Uint32Array;

  constructor(nodes: number, tris: Uint32Array, border: Uint8Array) {
    this.nodes = nodes;
    this.tris = tris;
    const cells: number[] = [];
    for (let t = 0; t < tris.length; t += 3) {
      const o = [tris[t]!, tris[t + 1]!, tris[t + 2]!];
      // One order for shared faces, so neighbouring prisms split alike.
      const s = o.toSorted((a, b) => a - b);
      const turned = o.indexOf(s[0]!);
      const even = o[(turned + 1) % 3] === s[1];
      for (let layer = 0; layer < LAYERS; layer++) {
        const [a, b, c] = s.map((v) => v + layer * nodes) as [number, number, number];
        const [A, B, D] = [a + nodes, b + nodes, c + nodes];
        for (const q of [
          [a, b, c, D],
          [a, B, b, D],
          [a, A, B, D],
        ] as const) {
          cells.push(...(even ? q : ([q[0], q[2], q[1], q[3]] as const)));
        }
      }
    }
    this.cells = Uint32Array.from(cells);
    this.n = nodes * (LAYERS + 1);
    this.count = cells.length / 4;
    this.free = new Uint8Array(this.n).fill(1, nodes);
    border.forEach((held, i) => {
      if (held) for (let l = 1; l <= LAYERS; l++) this.free[l * nodes + i] = 0;
    });
    const edges = new Set<number>();
    for (let i = 0; i < tris.length; i++) {
      const a = tris[i]!;
      const b = tris[i - (i % 3) + ((i + 1) % 3)]!;
      edges.add(Math.min(a, b) * nodes + Math.max(a, b));
    }
    this.fibres = Uint32Array.from([...edges].flatMap((e) => [Math.floor(e / nodes), e % nodes]));
    this.rest = new Float64Array(edges.size);
    const reals = (size: number) => new Float64Array(size);
    const L = 3 * this.n;
    const m = this.count;
    this.x = reals(L);
    this.X = reals(L);
    this.mass = reals(this.n);
    this.area = reals(nodes);
    this.overhang = new Uint8Array(nodes);
    this.inverse = reals(9 * m);
    this.size = reals(m);
    this.mu = reals(m);
    this.lambda = reals(m);
    this.F = reals(9 * m);
    this.C = reals(9 * m);
    this.J = reals(m);
    this.gradient = reals(L);
    this.diagonal = reals(6 * this.n);
    this.contact = reals(6 * nodes);
    this.precond = reals(6 * this.n);
    this.cgStep = reals(L);
    this.cgR = reals(L);
    this.cgP = reals(L);
    this.cgQ = reals(L);
    this.cgZ = reals(L);
    this.settleStart = reals(L);
  }

  /** The stress-free shape. Skin fibres keep rest lengths of their own. */
  setRest(X: Float64Array, material: Material): void {
    const { cells, inverse: B, nodes, tris, mass, size, mu, lambda } = this;
    this.X.set(X);
    mass.fill(0);
    for (let e = 0; e < this.count; e++) {
      const ia = cells[4 * e]!;
      const ib = cells[4 * e + 1]!;
      const ic = cells[4 * e + 2]!;
      const id = cells[4 * e + 3]!;
      const a = 3 * ia;
      const b = 3 * ib;
      const c = 3 * ic;
      const d = 3 * id;
      const ax = X[a]!;
      const ay = X[a + 1]!;
      const az = X[a + 2]!;
      const p = X[b]! - ax;
      const s = X[b + 1]! - ay;
      const v = X[b + 2]! - az;
      const q = X[c]! - ax;
      const t = X[c + 1]! - ay;
      const w = X[c + 2]! - az;
      const r = X[d]! - ax;
      const u = X[d + 1]! - ay;
      const x = X[d + 2]! - az;
      const det = p * (t * x - u * w) - q * (s * x - u * v) + r * (s * w - t * v);
      const o = 9 * e;
      // A crease pinches a cell flat, and a flat cell carries nothing.
      if (det > 2e-11) {
        size[e] = det / 6;
        const inv = 1 / det;
        B[o] = (t * x - u * w) * inv;
        B[o + 1] = (r * w - q * x) * inv;
        B[o + 2] = (q * u - r * t) * inv;
        B[o + 3] = (u * v - s * x) * inv;
        B[o + 4] = (p * x - r * v) * inv;
        B[o + 5] = (r * s - p * u) * inv;
        B[o + 6] = (s * w - t * v) * inv;
        B[o + 7] = (q * v - p * w) * inv;
        B[o + 8] = (p * t - q * s) * inv;
      } else {
        size[e] = 0;
        B.fill(0, o, o + 9);
      }
      const c0 = ia % nodes;
      const c1 = ib % nodes;
      const c2 = ic % nodes;
      const c3 = id % nodes;
      // Each prism tetrahedron connects 3 distinct base cage nodes across 2 adjacent layers.
      const n1 = c1 !== c0 ? c1 : c2;
      const n2 = c2 !== c0 && c2 !== n1 ? c2 : c3;
      const young = material.young(c0, n1, n2);
      const m = young / (2 * (1 + POISSON));
      mu[e] = m;
      lambda[e] = (young * POISSON) / ((1 + POISSON) * (1 - 2 * POISSON)) + m;
      const quarter = (DENSITY * size[e]!) / 4;
      mass[ia]! += quarter;
      mass[ib]! += quarter;
      mass[ic]! += quarter;
      mass[id]! += quarter;
    }
    this.area.fill(0);
    const skin = 3 * LAYERS * nodes;
    for (let t = 0; t < tris.length; t += 3) {
      const t0 = tris[t]!;
      const t1 = tris[t + 1]!;
      const t2 = tris[t + 2]!;
      const a = skin + 3 * t0;
      const b = skin + 3 * t1;
      const c = skin + 3 * t2;
      const ux = X[b]! - X[a]!;
      const uy = X[b + 1]! - X[a + 1]!;
      const uz = X[b + 2]! - X[a + 2]!;
      const vx = X[c]! - X[a]!;
      const vy = X[c + 1]! - X[a + 1]!;
      const vz = X[c + 2]! - X[a + 2]!;
      const third = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 6;
      this.area[t0]! += third;
      this.area[t1]! += third;
      this.area[t2]! += third;
    }
    // The skin's own mass keeps pinched nodes from being weightless.
    for (let i = 0; i < nodes; i++) {
      for (let l = 1; l <= LAYERS; l++)
        mass[l * nodes + i]! += this.area[i]! * (l === LAYERS ? 1.8 : 0.2);
    }
  }

  /** Rest lengths of the skin's fibres from a surface, scaled for each node. */
  setFibres(surface: Float64Array, offset: number, scale: (node: number) => number): void {
    for (let e = 0; e < this.rest.length; e++) {
      const a = this.fibres[2 * e]!;
      const b = this.fibres[2 * e + 1]!;
      const i = offset + 3 * a;
      const j = offset + 3 * b;
      const length = Math.hypot(
        surface[i]! - surface[j]!,
        surface[i + 1]! - surface[j + 1]!,
        surface[i + 2]! - surface[j + 2]!,
      );
      this.rest[e] = Math.max(1e-4, length * 0.5 * (scale(a) + scale(b)));
    }
  }

  private touch(i: number, depth: number, normal: Vec, full: boolean): number {
    const stiffness = 1.6e6 * this.area[i]!;
    if (full) {
      const a = 3 * (LAYERS * this.nodes + i);
      const K = this.contact;
      for (let k = 0; k < 3; k++) this.gradient[a + k]! -= stiffness * depth * normal[k]!;
      const o = 6 * i;
      const [x, y, z] = normal;
      this.touching.push(i);
      K.set(
        [x * x, x * y, x * z, y * y, y * z, z * z].map((v) => stiffness * v),
        o,
      );
    }
    return 0.5 * stiffness * depth * depth;
  }

  /** Energy of the skin nodes pressed into the height field. */
  private resting(x: Float64Array, full: boolean): number {
    const field = this.field;
    if (field === null) return 0;
    const { cell, w, h, z: heights } = field;
    let energy = 0;
    for (let i = 0; i < this.nodes; i++) {
      if (this.overhang[i] === 0) continue;
      const a = 3 * (LAYERS * this.nodes + i);
      const u = (x[a]! - field.x0) / cell;
      const v = (x[a + 1]! - field.y0) / cell;
      const iu = Math.floor(u);
      const iv = Math.floor(v);
      if (iu < 0 || iv < 0 || iu >= w - 1 || iv >= h - 1) continue;
      const fu = u - iu;
      const fv = v - iv;
      const o = iv * w + iu;
      const z0 = heights[o]!;
      const z1 = heights[o + 1]!;
      const z2 = heights[o + w]!;
      const z3 = heights[o + w + 1]!;
      const top = z0 * (1 - fu) * (1 - fv) + z1 * fu * (1 - fv) + z2 * (1 - fu) * fv + z3 * fu * fv;
      const depth = top - x[a + 2]!;
      if (depth <= 0 || depth > 0.05) continue;
      const gx = ((z1 - z0) * (1 - fv) + (z3 - z2) * fv) / cell;
      const gy = ((z2 - z0) * (1 - fu) + (z3 - z1) * fu) / cell;
      const l = Math.hypot(gx, gy, 1);
      energy += this.touch(i, depth / l, [-gx / l, -gy / l, 1 / l], full);
    }
    return energy;
  }

  /** Potential energy of the cells; with `full`, their gradient and block diagonal too. */
  private cellEnergy(x: Float64Array, full: boolean): number {
    const {
      cells: T,
      inverse: B,
      size,
      mu,
      lambda,
      F: f,
      C: k,
      J: volumes,
      gradient: g,
      diagonal: D,
    } = this;
    let W = 0;
    for (let e = 0; e < this.count; e++) {
      const V = size[e]!;
      if (V === 0) continue;
      const a = 3 * T[4 * e]!;
      const b = 3 * T[4 * e + 1]!;
      const c = 3 * T[4 * e + 2]!;
      const d = 3 * T[4 * e + 3]!;
      const i = 9 * e;
      const b0 = B[i]!,
        b1 = B[i + 1]!,
        b2 = B[i + 2]!;
      const b3 = B[i + 3]!,
        b4 = B[i + 4]!,
        b5 = B[i + 5]!;
      const b6 = B[i + 6]!,
        b7 = B[i + 7]!,
        b8 = B[i + 8]!;
      for (let r = 0; r < 3; r++) {
        const o = x[a + r]!;
        const u = x[b + r]! - o;
        const v = x[c + r]! - o;
        const w = x[d + r]! - o;
        const q = i + 3 * r;
        f[q] = u * b0 + v * b3 + w * b6;
        f[q + 1] = u * b1 + v * b4 + w * b7;
        f[q + 2] = u * b2 + v * b5 + w * b8;
      }
      const f0 = f[i]!,
        f1 = f[i + 1]!,
        f2 = f[i + 2]!;
      const f3 = f[i + 3]!,
        f4 = f[i + 4]!,
        f5 = f[i + 5]!;
      const f6 = f[i + 6]!,
        f7 = f[i + 7]!,
        f8 = f[i + 8]!;
      k[i] = f4 * f8 - f5 * f7;
      k[i + 1] = f5 * f6 - f3 * f8;
      k[i + 2] = f3 * f7 - f4 * f6;
      k[i + 3] = f2 * f7 - f1 * f8;
      k[i + 4] = f0 * f8 - f2 * f6;
      k[i + 5] = f1 * f6 - f0 * f7;
      k[i + 6] = f1 * f5 - f2 * f4;
      k[i + 7] = f2 * f3 - f0 * f5;
      k[i + 8] = f0 * f4 - f1 * f3;
      const J = f0 * k[i]! + f1 * k[i + 1]! + f2 * k[i + 2]!;
      const M = mu[e]!;
      const L = lambda[e]!;
      volumes[e] = J;
      const squares =
        f0 * f0 + f1 * f1 + f2 * f2 + f3 * f3 + f4 * f4 + f5 * f5 + f6 * f6 + f7 * f7 + f8 * f8;
      W += V * (0.5 * M * (squares - 3) - M * (J - 1) + 0.5 * L * (J - 1) * (J - 1));
      if (!full) continue;
      const s = L * (J - 1) - M;
      for (let r = 0; r < 3; r++) {
        const q = i + 3 * r;
        const p0 = V * (M * f[q]! + s * k[q]!);
        const p1 = V * (M * f[q + 1]! + s * k[q + 1]!);
        const p2 = V * (M * f[q + 2]! + s * k[q + 2]!);
        const u = p0 * b0 + p1 * b1 + p2 * b2;
        const v = p0 * b3 + p1 * b4 + p2 * b5;
        const w = p0 * b6 + p1 * b7 + p2 * b8;
        g[b + r]! += u;
        g[c + r]! += v;
        g[d + r]! += w;
        g[a + r]! -= u + v + w;
      }
      for (let q = 0; q < 4; q++) {
        const o = i + 3 * (q - 1);
        const x0 = q === 0 ? -(b0 + b3 + b6) : B[o]!;
        const x1 = q === 0 ? -(b1 + b4 + b7) : B[o + 1]!;
        const x2 = q === 0 ? -(b2 + b5 + b8) : B[o + 2]!;
        const c0 = k[i]! * x0 + k[i + 1]! * x1 + k[i + 2]! * x2;
        const c1 = k[i + 3]! * x0 + k[i + 4]! * x1 + k[i + 5]! * x2;
        const c2 = k[i + 6]! * x0 + k[i + 7]! * x1 + k[i + 8]! * x2;
        const l = M * (x0 * x0 + x1 * x1 + x2 * x2) * V;
        const z = L * V;
        const y = 6 * T[4 * e + q]!;
        D[y]! += l + z * c0 * c0;
        D[y + 1]! += z * c0 * c1;
        D[y + 2]! += z * c0 * c2;
        D[y + 3]! += l + z * c1 * c1;
        D[y + 4]! += z * c1 * c2;
        D[y + 5]! += l + z * c2 * c2;
      }
    }
    return W;
  }

  /** Energy of the stretched fibres; slack skin wrinkles instead of pushing back. */
  private fibreEnergy(x: Float64Array, full: boolean): number {
    const { fibres, rest, gradient: g, diagonal: D } = this;
    const skin = 3 * LAYERS * this.nodes;
    let W = 0;
    for (let e = 0; e < rest.length; e++) {
      const a = skin + 3 * fibres[2 * e]!;
      const b = skin + 3 * fibres[2 * e + 1]!;
      const u = x[b]! - x[a]!;
      const v = x[b + 1]! - x[a + 1]!;
      const w = x[b + 2]! - x[a + 2]!;
      const l = Math.sqrt(u * u + v * v + w * w);
      const s = l - rest[e]!;
      if (s <= 0) continue;
      W += 0.5 * FIBRE * s * s;
      if (!full) continue;
      const q = (FIBRE * s) / l;
      const h = (FIBRE - q) / (l * l);
      g[a]! -= q * u;
      g[a + 1]! -= q * v;
      g[a + 2]! -= q * w;
      g[b]! += q * u;
      g[b + 1]! += q * v;
      g[b + 2]! += q * w;
      for (const y of [2 * a, 2 * b]) {
        D[y]! += h * u * u + q;
        D[y + 1]! += h * u * v;
        D[y + 2]! += h * u * w;
        D[y + 3]! += h * v * v + q;
        D[y + 4]! += h * v * w;
        D[y + 5]! += h * w * w + q;
      }
    }
    return W;
  }

  private energy(x: Float64Array, full: boolean): number {
    const { gradient: g, diagonal: D, free, mass } = this;
    if (full) {
      g.fill(0);
      D.fill(0);
      this.contact.fill(0);
      this.touching = [];
    }
    let W = this.cellEnergy(x, full) + this.fibreEnergy(x, full) + this.resting(x, full);
    for (let i = 0; i < this.n; i++) {
      const a = 3 * i;
      if (free[i] === 0) {
        if (full) g.fill(0, a, a + 3);
        continue;
      }
      W += mass[i]! * GRAVITY * x[a + 1]!;
      if (full) g[a + 1]! += mass[i]! * GRAVITY;
    }
    if (full) {
      for (const i of this.touching) {
        const y = 6 * (LAYERS * this.nodes + i);
        for (let j = 0; j < 6; j++) D[y + j]! += this.contact[6 * i + j]!;
      }
    }
    return W;
  }

  /** The energy's second derivative at `x` along `p`. */
  private multiply(x: Float64Array, p: Float64Array, out: Float64Array): void {
    out.fill(0);
    const { cells: T, inverse: B, size, mu, lambda, F: f, C: k, J } = this;
    for (let e = 0; e < this.count; e++) {
      const V = size[e]!;
      if (V === 0) continue;
      const a = 3 * T[4 * e]!;
      const b = 3 * T[4 * e + 1]!;
      const c = 3 * T[4 * e + 2]!;
      const h = 3 * T[4 * e + 3]!;
      const i = 9 * e;
      const b0 = B[i]!,
        b1 = B[i + 1]!,
        b2 = B[i + 2]!;
      const b3 = B[i + 3]!,
        b4 = B[i + 4]!,
        b5 = B[i + 5]!;
      const b6 = B[i + 6]!,
        b7 = B[i + 7]!,
        b8 = B[i + 8]!;
      const ax = p[a]!,
        ay = p[a + 1]!,
        az = p[a + 2]!;
      const ux = p[b]! - ax,
        vx = p[c]! - ax,
        wx = p[h]! - ax;
      const uy = p[b + 1]! - ay,
        vy = p[c + 1]! - ay,
        wy = p[h + 1]! - ay;
      const uz = p[b + 2]! - az,
        vz = p[c + 2]! - az,
        wz = p[h + 2]! - az;
      const d0 = ux * b0 + vx * b3 + wx * b6,
        d1 = ux * b1 + vx * b4 + wx * b7,
        d2 = ux * b2 + vx * b5 + wx * b8;
      const d3 = uy * b0 + vy * b3 + wy * b6,
        d4 = uy * b1 + vy * b4 + wy * b7,
        d5 = uy * b2 + vy * b5 + wy * b8;
      const d6 = uz * b0 + vz * b3 + wz * b6,
        d7 = uz * b1 + vz * b4 + wz * b7,
        d8 = uz * b2 + vz * b5 + wz * b8;
      const f0 = f[i]!,
        f1 = f[i + 1]!,
        f2 = f[i + 2]!;
      const f3 = f[i + 3]!,
        f4 = f[i + 4]!,
        f5 = f[i + 5]!;
      const f6 = f[i + 6]!,
        f7 = f[i + 7]!,
        f8 = f[i + 8]!;
      const k0 = k[i]!,
        k1 = k[i + 1]!,
        k2 = k[i + 2]!;
      const k3 = k[i + 3]!,
        k4 = k[i + 4]!,
        k5 = k[i + 5]!;
      const k6 = k[i + 6]!,
        k7 = k[i + 7]!,
        k8 = k[i + 8]!;
      const M = mu[e]! * V;
      const z =
        lambda[e]! *
        V *
        (k0 * d0 + k1 * d1 + k2 * d2 + k3 * d3 + k4 * d4 + k5 * d5 + k6 * d6 + k7 * d7 + k8 * d8);
      const s = V * (lambda[e]! * (J[e]! - 1) - mu[e]!);
      const p0 = M * d0 + z * k0 + s * (d4 * f8 - d5 * f7 + f4 * d8 - f5 * d7);
      const p1 = M * d1 + z * k1 + s * (d5 * f6 - d3 * f8 + f5 * d6 - f3 * d8);
      const p2 = M * d2 + z * k2 + s * (d3 * f7 - d4 * f6 + f3 * d7 - f4 * d6);
      const p3 = M * d3 + z * k3 + s * (d7 * f2 - d8 * f1 + f7 * d2 - f8 * d1);
      const p4 = M * d4 + z * k4 + s * (d8 * f0 - d6 * f2 + f8 * d0 - f6 * d2);
      const p5 = M * d5 + z * k5 + s * (d6 * f1 - d7 * f0 + f6 * d1 - f7 * d0);
      const p6 = M * d6 + z * k6 + s * (d1 * f5 - d2 * f4 + f1 * d5 - f2 * d4);
      const p7 = M * d7 + z * k7 + s * (d2 * f3 - d0 * f5 + f2 * d3 - f0 * d5);
      const p8 = M * d8 + z * k8 + s * (d0 * f4 - d1 * f3 + f0 * d4 - f1 * d3);
      let u = p0 * b0 + p1 * b1 + p2 * b2;
      let v = p0 * b3 + p1 * b4 + p2 * b5;
      let w = p0 * b6 + p1 * b7 + p2 * b8;
      out[b]! += u;
      out[c]! += v;
      out[h]! += w;
      out[a]! -= u + v + w;
      u = p3 * b0 + p4 * b1 + p5 * b2;
      v = p3 * b3 + p4 * b4 + p5 * b5;
      w = p3 * b6 + p4 * b7 + p5 * b8;
      out[b + 1]! += u;
      out[c + 1]! += v;
      out[h + 1]! += w;
      out[a + 1]! -= u + v + w;
      u = p6 * b0 + p7 * b1 + p8 * b2;
      v = p6 * b3 + p7 * b4 + p8 * b5;
      w = p6 * b6 + p7 * b7 + p8 * b8;
      out[b + 2]! += u;
      out[c + 2]! += v;
      out[h + 2]! += w;
      out[a + 2]! -= u + v + w;
    }
    const { fibres, rest } = this;
    const skin = 3 * LAYERS * this.nodes;
    for (let e = 0; e < rest.length; e++) {
      const a = skin + 3 * fibres[2 * e]!;
      const b = skin + 3 * fibres[2 * e + 1]!;
      const u = x[b]! - x[a]!;
      const v = x[b + 1]! - x[a + 1]!;
      const w = x[b + 2]! - x[a + 2]!;
      const l2 = u * u + v * v + w * w;
      const l = Math.sqrt(l2);
      const s = l - rest[e]!;
      if (s <= 0) continue;
      const q = (FIBRE * s) / l;
      const du = p[b]! - p[a]!;
      const dv = p[b + 1]! - p[a + 1]!;
      const dw = p[b + 2]! - p[a + 2]!;
      const h = ((u * du + v * dv + w * dw) * (FIBRE - q)) / l2;
      const r0 = h * u + q * du;
      const r1 = h * v + q * dv;
      const r2 = h * w + q * dw;
      out[a]! -= r0;
      out[a + 1]! -= r1;
      out[a + 2]! -= r2;
      out[b]! += r0;
      out[b + 1]! += r1;
      out[b + 2]! += r2;
    }
    for (const i of this.touching) this.block(this.contact, 6 * i, p, skin + 3 * i, out);
    for (let i = 0; i < this.n; i++) if (this.free[i] === 0) out.fill(0, 3 * i, 3 * i + 3);
  }

  /** Adds a symmetric 3 by 3 block times three entries of `p` to `out`. */
  private block(K: Float64Array, o: number, p: Float64Array, a: number, out: Float64Array): void {
    const u = p[a]!;
    const v = p[a + 1]!;
    const w = p[a + 2]!;
    out[a]! += K[o]! * u + K[o + 1]! * v + K[o + 2]! * w;
    out[a + 1]! += K[o + 1]! * u + K[o + 3]! * v + K[o + 4]! * w;
    out[a + 2]! += K[o + 2]! * u + K[o + 4]! * v + K[o + 5]! * w;
  }

  /** The inverse of each node's own block, which steers the inner solver (reuses preallocated buffer). */
  private preconditioner(): Float64Array {
    const D = this.diagonal;
    const out = this.precond;
    for (let o = 0; o < D.length; o += 6) {
      const a = D[o]! || 1;
      const b = D[o + 1]!;
      const c = D[o + 2]!;
      const d = D[o + 3]! || 1;
      const e = D[o + 4]!;
      const f = D[o + 5]! || 1;
      const A = d * f - e * e;
      const C = c * e - b * f;
      const G = b * e - c * d;
      const t = 1 / (a * A + b * C + c * G);
      out[o] = A * t;
      out[o + 1] = C * t;
      out[o + 2] = G * t;
      out[o + 3] = (a * f - c * c) * t;
      out[o + 4] = (b * c - a * e) * t;
      out[o + 5] = (a * d - b * b) * t;
    }
    return out;
  }

  /** Applies block-diagonal preconditioner `P * src -> dst` without allocations. */
  private applyPrecond(P: Float64Array, src: Float64Array, dst: Float64Array): void {
    for (let i = 0; i < this.n; i++) {
      const o = 6 * i;
      const a = 3 * i;
      const u = src[a]!;
      const v = src[a + 1]!;
      const w = src[a + 2]!;
      dst[a] = P[o]! * u + P[o + 1]! * v + P[o + 2]! * w;
      dst[a + 1] = P[o + 1]! * u + P[o + 3]! * v + P[o + 4]! * w;
      dst[a + 2] = P[o + 2]! * u + P[o + 4]! * v + P[o + 5]! * w;
    }
  }

  /** The step Newton's method asks for, by conjugate gradients (zero inner-loop allocations). */
  private *direction(residual: number): Work<Float64Array> {
    const L = 3 * this.n;
    const step = this.cgStep;
    const r = this.cgR;
    const p = this.cgP;
    const q = this.cgQ;
    const z = this.cgZ;
    step.fill(0);
    for (let i = 0; i < L; i++) r[i] = -this.gradient[i]!;
    const P = this.preconditioner();
    this.applyPrecond(P, r, p);
    let rz = dot(r, p);
    const enough = Math.min(0.1, Math.sqrt(residual)) ** 2 * dot(r, r);
    for (let k = 0; k < 300; k++) {
      yield;
      this.multiply(this.x, p, q);
      const curvature = dot(p, q);
      if (curvature <= 0) return k === 0 ? p : step;
      const a = rz / curvature;
      let rr = 0;
      for (let i = 0; i < L; i++) {
        step[i]! += a * p[i]!;
        const ri = r[i]! - a * q[i]!;
        r[i] = ri;
        rr += ri * ri;
      }
      if (rr < enough) break;
      this.applyPrecond(P, r, z);
      const next = dot(r, z);
      const beta = next / rz;
      for (let i = 0; i < L; i++) p[i] = z[i]! + beta * p[i]!;
      rz = next;
    }
    return step;
  }

  /** What is left unbalanced, as a share of the tissue's weight. */
  private imbalance(): number {
    let weight = 0;
    for (let i = 0; i < this.n; i++)
      if (this.free[i] !== 0) weight += (this.mass[i]! * GRAVITY) ** 2;
    return Math.sqrt(dot(this.gradient, this.gradient) / (weight || 1));
  }

  /** Moves the tissue to rest: every force balances to within `tolerance` of its weight. */
  *settle(tolerance: number, steps = 40): Work<number> {
    const { x, settleStart: start } = this;
    for (let n = 0; n < steps; n++) {
      const W0 = this.energy(x, true);
      const residual = this.imbalance();
      if (residual < tolerance) return residual;
      const step = yield* this.direction(residual);
      const slope = dot(this.gradient, step);
      let largest = 0;
      for (let i = 0; i < step.length; i++) {
        const a = Math.abs(step[i]!);
        if (a > largest) largest = a;
      }
      start.set(x);
      let gain = Math.min(1, 0.03 / largest);
      let found = false;
      for (let k = 0; k < 12 && !found; k++, gain /= 2) {
        yield;
        for (let i = 0; i < x.length; i++) x[i] = start[i]! + gain * step[i]!;
        found = this.energy(x, false) <= W0 + 1e-4 * gain * slope + 1e-12 * Math.abs(W0);
      }
      if (!found) {
        x.set(start);
        break;
      }
    }
    this.energy(x, true);
    return this.imbalance();
  }
}

function dot(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}
