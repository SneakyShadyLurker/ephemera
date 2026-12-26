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
  private readonly settleStart: Float64Array;
  /** Each mover's own block turned into its inverse, and the solver's vectors, three numbers per mover. */
  private readonly inverses: Float64Array;
  private readonly work: Readonly<Record<"b" | "r" | "p" | "t" | "u" | "q" | "sum", Float64Array>>;
  private readonly step: Float64Array;
  private touching: number[] = [];
  /**
   * The energy's second derivative as a sparse matrix of 3 by 3 blocks between
   * the nodes that move: `heads[r]` to `heads[r + 1]` are the blocks of node
   * `movers[r]`: its own first, then those to nodes before it, and from
   * `turns[r]` on those to nodes after it. `beside` tells which mover each is to.
   */
  private readonly movers: Uint32Array;
  private readonly heads: Uint32Array;
  private readonly turns: Uint32Array;
  private readonly beside: Uint32Array;
  private readonly blocks: Float64Array;
  /** Where each cell's sixteen pairs of corners, and each fibre's four of ends, add to that; none where one is held. */
  private readonly cellAt: Int32Array;
  private readonly fibreAt: Int32Array;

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
    this.settleStart = reals(L);

    // Which nodes that move meet in a cell; the fibres run along the cells' edges.
    const { free } = this;
    const row = new Int32Array(this.n).fill(-1);
    const movers: number[] = [];
    const met: number[][] = [];
    for (let i = 0; i < this.n; i++) {
      if (free[i] === 0) continue;
      row[i] = movers.length;
      movers.push(i);
      met.push([i]);
    }
    for (let i = 0; i < this.cells.length; i++) {
      const near = met[row[this.cells[i]!]!];
      if (near === undefined) continue;
      for (let k = 0; k < 4; k++) {
        const other = this.cells[(i & ~3) + k]!;
        if (free[other] !== 0 && !near.includes(other)) near.push(other);
      }
    }
    for (const near of met) {
      const [own] = near;
      near.sort((a, b) => (a === own ? -1 : b === own ? 1 : a - b));
    }
    this.movers = Uint32Array.from(movers);
    this.heads = new Uint32Array(movers.length + 1);
    this.turns = new Uint32Array(movers.length);
    met.forEach((near, r) => {
      const before = near.filter((other) => other < near[0]!).length;
      this.turns[r] = this.heads[r]! + 1 + before;
      this.heads[r + 1] = this.heads[r]! + near.length;
    });
    this.beside = Uint32Array.from(met.flat(), (i) => row[i]!);
    this.blocks = reals(9 * this.beside.length);
    this.inverses = reals(9 * movers.length);
    const vector = () => reals(3 * movers.length);
    this.work = {
      b: vector(),
      r: vector(),
      p: vector(),
      t: vector(),
      u: vector(),
      q: vector(),
      sum: vector(),
    };
    this.step = reals(L);
    const place = (a: number, b: number): number => {
      const r = row[a]!;
      return r < 0 || row[b]! < 0 ? -1 : 9 * (this.heads[r]! + met[r]!.indexOf(b));
    };
    this.cellAt = new Int32Array(16 * m);
    for (let e = 0; e < m; e++) {
      for (let k = 0; k < 16; k++) {
        this.cellAt[16 * e + k] = place(
          this.cells[4 * e + (k >> 2)]!,
          this.cells[4 * e + (k & 3)]!,
        );
      }
    }
    const skin = LAYERS * nodes;
    this.fibreAt = new Int32Array(2 * this.fibres.length);
    for (let e = 0; e < this.rest.length; e++) {
      const [a, b] = [skin + this.fibres[2 * e]!, skin + this.fibres[2 * e + 1]!];
      this.fibreAt.set([place(a, a), place(b, b), place(a, b), place(b, a)], 4 * e);
    }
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

  /** Works out the energy's second derivative at `x`, from what `energy` left there. */
  private assemble(x: Float64Array): void {
    const { blocks: K, cellAt, fibreAt, inverse: B, size, mu, lambda, F: f, C: k, J } = this;
    K.fill(0);
    // Of each corner: its slope on the shape at rest, and what it does to the cell's volume.
    const g = new Float64Array(12);
    const c = new Float64Array(12);
    for (let e = 0; e < this.count; e++) {
      const V = size[e]!;
      if (V === 0) continue;
      const i = 9 * e;
      for (let r = 0; r < 3; r++) {
        g[3 + r] = B[i + r]!;
        g[6 + r] = B[i + 3 + r]!;
        g[9 + r] = B[i + 6 + r]!;
        g[r] = -(g[3 + r]! + g[6 + r]! + g[9 + r]!);
      }
      for (let q = 0; q < 12; q += 3) {
        const x0 = g[q]!;
        const x1 = g[q + 1]!;
        const x2 = g[q + 2]!;
        c[q] = k[i]! * x0 + k[i + 1]! * x1 + k[i + 2]! * x2;
        c[q + 1] = k[i + 3]! * x0 + k[i + 4]! * x1 + k[i + 5]! * x2;
        c[q + 2] = k[i + 6]! * x0 + k[i + 7]! * x1 + k[i + 8]! * x2;
      }
      const M = mu[e]! * V;
      const L = lambda[e]! * V;
      const s = V * (lambda[e]! * (J[e]! - 1) - mu[e]!);
      for (let a = 0; a < 4; a++) {
        for (let b = a; b < 4; b++) {
          const o = cellAt[16 * e + 4 * a + b]!;
          if (o < 0) continue;
          const p = 3 * a;
          const q = 3 * b;
          const a0 = g[p]!;
          const a1 = g[p + 1]!;
          const a2 = g[p + 2]!;
          const b0 = g[q]!;
          const b1 = g[q + 1]!;
          const b2 = g[q + 2]!;
          const stretch = M * (a0 * b0 + a1 * b1 + a2 * b2);
          const c0 = L * c[p]!;
          const c1 = L * c[p + 1]!;
          const c2 = L * c[p + 2]!;
          const d0 = c[q]!;
          const d1 = c[q + 1]!;
          const d2 = c[q + 2]!;
          // Two corners turn each other's share of the volume about this axis.
          const n0 = a1 * b2 - a2 * b1;
          const n1 = a2 * b0 - a0 * b2;
          const n2 = a0 * b1 - a1 * b0;
          const w0 = s * (f[i]! * n0 + f[i + 1]! * n1 + f[i + 2]! * n2);
          const w1 = s * (f[i + 3]! * n0 + f[i + 4]! * n1 + f[i + 5]! * n2);
          const w2 = s * (f[i + 6]! * n0 + f[i + 7]! * n1 + f[i + 8]! * n2);
          const xx = stretch + c0 * d0;
          const xy = c0 * d1 + w2;
          const xz = c0 * d2 - w1;
          const yx = c1 * d0 - w2;
          const yy = stretch + c1 * d1;
          const yz = c1 * d2 + w0;
          const zx = c2 * d0 + w1;
          const zy = c2 * d1 - w0;
          const zz = stretch + c2 * d2;
          K[o]! += xx;
          K[o + 1]! += xy;
          K[o + 2]! += xz;
          K[o + 3]! += yx;
          K[o + 4]! += yy;
          K[o + 5]! += yz;
          K[o + 6]! += zx;
          K[o + 7]! += zy;
          K[o + 8]! += zz;
          if (a === b) continue;
          const t = cellAt[16 * e + 4 * b + a]!;
          K[t]! += xx;
          K[t + 1]! += yx;
          K[t + 2]! += zx;
          K[t + 3]! += xy;
          K[t + 4]! += yy;
          K[t + 5]! += zy;
          K[t + 6]! += xz;
          K[t + 7]! += yz;
          K[t + 8]! += zz;
        }
      }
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
      const h = (FIBRE - q) / l2;
      for (let j = 0; j < 4; j++) {
        const o = fibreAt[4 * e + j]!;
        if (o < 0) continue;
        const sign = j < 2 ? 1 : -1;
        const hu = sign * h * u;
        const hv = sign * h * v;
        const hw = sign * h * w;
        K[o]! += hu * u + sign * q;
        K[o + 1]! += hu * v;
        K[o + 2]! += hu * w;
        K[o + 3]! += hv * u;
        K[o + 4]! += hv * v + sign * q;
        K[o + 5]! += hv * w;
        K[o + 6]! += hw * u;
        K[o + 7]! += hw * v;
        K[o + 8]! += hw * w + sign * q;
      }
    }
    for (const i of this.touching) {
      const at = this.movers.indexOf(LAYERS * this.nodes + i);
      if (at < 0) continue;
      // A node's own block comes first in its row.
      const o = 9 * this.heads[at]!;
      const S = this.contact;
      const [xx, xy, xz, yy, yz, zz] = [0, 1, 2, 3, 4, 5].map((j) => S[6 * i + j]!) as [
        number,
        number,
        number,
        number,
        number,
        number,
      ];
      [xx, xy, xz, xy, yy, yz, xz, yz, zz].forEach((v, j) => {
        K[o + j]! += v;
      });
    }
  }

  /** Turns each mover's own block into its inverse. */
  private invert(): void {
    const { blocks: K, heads, inverses: I } = this;
    for (let r = 0; r < this.movers.length; r++) {
      const k = 9 * heads[r]!;
      const a = K[k]! || 1;
      const b = K[k + 1]!;
      const c = K[k + 2]!;
      const d = K[k + 4]! || 1;
      const e = K[k + 5]!;
      const f = K[k + 8]! || 1;
      const A = d * f - e * e;
      const C = c * e - b * f;
      const G = b * e - c * d;
      const t = 1 / (a * A + b * C + c * G);
      const o = 9 * r;
      I[o] = A * t;
      I[o + 1] = I[o + 3] = C * t;
      I[o + 2] = I[o + 6] = G * t;
      I[o + 4] = (a * f - c * c) * t;
      I[o + 5] = I[o + 7] = (b * c - a * e) * t;
      I[o + 8] = (a * d - b * b) * t;
    }
  }

  /**
   * Solves the lower half of the matrix, own blocks included, for `out`; with
   * `back` the upper half. `moved`, where given, learns what the other nodes'
   * share in each row came to.
   */
  private sweep(from: Float64Array, out: Float64Array, back: boolean, moved?: Float64Array): void {
    const { heads, turns, beside, blocks: K, inverses: I } = this;
    const n = this.movers.length;
    for (let i = 0; i < n; i++) {
      const r = back ? n - 1 - i : i;
      const last = back ? heads[r + 1]! : turns[r]!;
      let u = 0;
      let v = 0;
      let w = 0;
      for (let j = back ? turns[r]! : heads[r]! + 1; j < last; j++) {
        const o = 9 * j;
        const b = 3 * beside[j]!;
        const x = out[b]!;
        const y = out[b + 1]!;
        const z = out[b + 2]!;
        u += K[o]! * x + K[o + 1]! * y + K[o + 2]! * z;
        v += K[o + 3]! * x + K[o + 4]! * y + K[o + 5]! * z;
        w += K[o + 6]! * x + K[o + 7]! * y + K[o + 8]! * z;
      }
      const a = 3 * r;
      if (moved !== undefined) {
        moved[a] = u;
        moved[a + 1] = v;
        moved[a + 2] = w;
      }
      u = from[a]! - u;
      v = from[a + 1]! - v;
      w = from[a + 2]! - w;
      const o = 9 * r;
      out[a] = I[o]! * u + I[o + 1]! * v + I[o + 2]! * w;
      out[a + 1] = I[o + 3]! * u + I[o + 4]! * v + I[o + 5]! * w;
      out[a + 2] = I[o + 6]! * u + I[o + 7]! * v + I[o + 8]! * w;
    }
  }

  /** `p` becomes each own block times `r`, plus `keep` times what it was; returns `r` times the product. */
  private turn(r: Float64Array, p: Float64Array, keep: (squared: number) => number): number {
    const { blocks: K, heads } = this;
    const { q: z } = this.work;
    let squared = 0;
    for (let i = 0; i < heads.length - 1; i++) {
      const o = 9 * heads[i]!;
      const a = 3 * i;
      const x = r[a]!;
      const y = r[a + 1]!;
      const w = r[a + 2]!;
      z[a] = K[o]! * x + K[o + 1]! * y + K[o + 2]! * w;
      z[a + 1] = K[o + 3]! * x + K[o + 4]! * y + K[o + 5]! * w;
      z[a + 2] = K[o + 6]! * x + K[o + 7]! * y + K[o + 8]! * w;
      squared += x * z[a]! + y * z[a + 1]! + w * z[a + 2]!;
    }
    const share = keep(squared);
    for (let i = 0; i < p.length; i++) p[i] = z[i]! + share * p[i]!;
    return squared;
  }

  /**
   * The step Newton's method asks for, by conjugate gradients steered by a
   * sweep over the nodes there and back (symmetric Gauss-Seidel). Solved for
   * the swept unknowns, a step needs one sweep each way and no product with
   * the matrix beside them (Eisenstat 1981): the way back leaves in `u` what
   * the way there starts from.
   */
  private *direction(residual: number): Work<Float64Array> {
    this.assemble(this.x);
    yield;
    this.invert();
    const { movers, gradient, step } = this;
    const { b, r, p, t, u, q, sum } = this.work;
    for (let i = 0; i < b.length; i++) b[i] = -gradient[3 * movers[Math.floor(i / 3)]! + (i % 3)]!;
    sum.fill(0);
    p.fill(0);
    this.sweep(b, r, false);
    let rz = this.turn(r, p, () => 0);
    const enough = Math.min(0.1, Math.sqrt(residual)) ** 2 * rz;
    for (let k = 0; k < 300; k++) {
      if (k % 4 === 0) yield;
      this.sweep(p, t, true, u);
      this.sweep(u, q, false);
      let curvature = 0;
      for (let i = 0; i < q.length; i++) {
        q[i]! += t[i]!;
        curvature += p[i]! * q[i]!;
      }
      if (curvature <= 0) {
        if (k === 0) sum.set(t);
        break;
      }
      const a = rz / curvature;
      for (let i = 0; i < q.length; i++) {
        sum[i]! += a * t[i]!;
        r[i]! -= a * q[i]!;
      }
      const last = rz;
      rz = this.turn(r, p, (squared) => squared / last);
      if (rz < enough) break;
    }
    step.fill(0);
    for (let i = 0; i < sum.length; i++) step[3 * movers[Math.floor(i / 3)]! + (i % 3)] = sum[i]!;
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
