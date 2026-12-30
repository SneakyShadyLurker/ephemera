import { edgesOf, long } from "../body/model.ts";
import type { Work } from "../body/work.ts";
import { around } from "../render/subdivide.ts";
import {
  ARM_PATCH,
  armNormal,
  breastSites,
  CONTACT_MODULUS,
  contactSlope,
  type HeightField,
  MAX_CONTACT_STEP,
  type standingArms,
  trunkContact,
} from "./contact.ts";

/*
 * Finite-element soft tissue at rest. Tetrahedra of nearly incompressible fat
 * and gland sit between a rigid inner wall and an elastic skin that stretches
 * but never pushes. A damped Newton solver moves them until every force
 * balances, so how a body hangs follows from its tissue, not from a stored
 * shape. Metres, kilograms, seconds.
 */

export interface Material {
  /** Stiffness in pascals of the cell over three cage nodes. */
  young: (a: number, b: number, c: number, layer: number) => number;
  /** Relative resistance to shear at unchanged bulk modulus. */
  shearScale?: (a: number, b: number, c: number, layer: number) => number;
  /** Dimensionless resistance to severe local volume loss. */
  compression?: number;
  /** Fascial attachment stiffness per unit mass, s⁻². */
  fascialTether?: Float32Array;
  /** Tension-only connections to deep fascia, with stiffness per mass
   * (s⁻²) and height of the insertion above the column base (m). */
  septa?: { rate: Float32Array; rise: Float32Array };
  /** Effective mass per unit rest volume, kg/m³. Unloading the scan uses fat. */
  density?: (a: number, b: number, c: number, layer: number) => number;
}

/** Layers of cells between the wall and the skin. */
export const LAYERS = 2;
const POISSON = 0.46;
/** Fat, in kilograms per cubic metre. */
const DENSITY = 920;
/** Skin of 1.8 mm at 22 kPa, as fibres along the mesh's edges. */
const FIBRE = 0.866 * 22000 * 0.0018;
/** Gradual collagen recruitment. Estimated strain scale and additional
 * stiffness relative to the small-strain elastin response. */
export const RECRUITMENT = { strain: 0.28, gain: 1.25 } as const;

/**
 * For positive extension s, E = k s² energy / 2. Its derivatives are
 * k s force and k tangent. The finite high-strain slope keeps short edges
 * near folds from acquiring unbounded stiffness. The XPBD constraint for
 * this same potential is s sqrt(energy), with gradient force / sqrt(energy).
 */
export function fibreResponse(extension: number, rest: number) {
  const strain = extension / (rest * RECRUITMENT.strain);
  const q = 1 / (1 + strain * strain);
  const energy = 1 + RECRUITMENT.gain * (1 - q);
  const force = 1 + RECRUITMENT.gain * (1 - q * q);
  return { energy, force, tangent: force + 4 * RECRUITMENT.gain * q * q * (1 - q) };
}

export const GRAVITY = 9.81;
/** Below this volume ratio the energy gains a cubic compression penalty.
 * Its first two derivatives vanish at the join. */
export const COMPRESSION_START = 0.48;

/** The FEM and XPBD permutation must start from the same prism split. */
export function cageCells(tris: Uint32Array, nodes: number) {
  const cells = new Uint32Array(4 * tris.length * LAYERS);
  let size = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const [i, j, k] = [tris[t]!, tris[t + 1]!, tris[t + 2]!];
    // One order for shared faces, so neighbouring prisms split alike.
    const least = Math.min(i, j, k);
    const most = Math.max(i, j, k);
    const middle = i + j + k - least - most;
    const even = (i === least ? j : j === least ? k : i) === middle;
    for (let layer = 0; layer < LAYERS; layer++) {
      const a = least + layer * nodes;
      const b = middle + layer * nodes;
      const c = most + layer * nodes;
      const [A, B, D] = [a + nodes, b + nodes, c + nodes];
      cells.set(
        even ? [a, b, c, D, a, B, b, D, a, A, B, D] : [a, c, b, D, a, b, B, D, a, B, A, D],
        size,
      );
      size += 12;
    }
  }
  return cells;
}

export function skinEdges(tris: Uint32Array, nodes: number) {
  const fibres = edgesOf(tris, nodes, 3);
  for (let e = 0; e < fibres.length; e += 2) {
    const a = fibres[e]!;
    const b = fibres[e + 1]!;
    fibres[e] = Math.min(a, b);
    fibres[e + 1] = Math.max(a, b);
  }
  return fibres;
}

/** Tangent of an axial spring: isotropic tension plus a rank-one
 * stiffness along the fibre. The off-diagonal blocks take the opposite sign. */
function addSpringBlock(
  K: Float32Array,
  o: number,
  u: number,
  v: number,
  w: number,
  q: number,
  h: number,
) {
  const hu = h * u,
    hv = h * v,
    hw = h * w;
  K[o]! += hu * u + q;
  K[o + 1]! += hu * v;
  K[o + 2]! += hu * w;
  K[o + 3]! += hv * u;
  K[o + 4]! += hv * v + q;
  K[o + 5]! += hv * w;
  K[o + 6]! += hw * u;
  K[o + 7]! += hw * v;
  K[o + 8]! += hw * w + q;
}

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
  /** Axial tension stiffness for each skin edge, N/m. */
  private readonly tension: Float64Array;
  /** Skin nodes that may touch the trunk below them. */
  readonly overhang: Uint8Array;
  /** Signed sagittal contact limit in metres. Zero leaves the node unconstrained. */
  readonly medial: Float32Array;
  breastSites = new Float32Array(0);
  field: HeightField | null = null;

  readonly cells: Uint32Array;
  private readonly cells3: Uint32Array;
  /** Indices of cells that have at least one moving corner (all-held cells carry zero strain). */
  private readonly activeCells: Uint32Array;
  /** Number of free corners (0..4) per cell, and their local corner slots (0..3) packed 4 per cell. */
  private readonly cellFreeCount: Uint8Array;
  private readonly cellFreeSlots: Uint8Array;
  readonly count: number;
  /** Tributary rest area of each outer skin node, in square metres. */
  readonly area: Float64Array;
  private readonly contactNormal = new Float64Array(3);
  // One row of [a, b, normal.xyz, gap, stiffness] per local contact.
  private readonly armPlanes: number[] = [];
  private readonly armTangent: number[] = [];
  private readonly interfaceTangent: number[] = [];
  /** Lumped kg at each node, shared with the motion solver before constraints. */
  readonly mass: Float64Array;
  compression = 0;
  private weightNorm = 1;
  private readonly inverse: Float64Array;
  private readonly size: Float64Array;
  private readonly mu: Float64Array;
  private readonly lambda: Float64Array;
  private readonly F: Float64Array;
  private readonly C: Float64Array;
  private readonly J: Float64Array;
  private readonly gradient: Float64Array;
  private readonly contact: Float64Array;
  private readonly settleStart: Float64Array;
  /** Scratch per-cell shape gradients and volume cofactors reused across `assemble`. */
  private readonly cellG = new Float64Array(12);
  private readonly cellC = new Float64Array(12);
  /** Each mover's own block turned into its inverse (float32), and the solver's vectors (float64). */
  private readonly inverses: Float32Array;
  private readonly work: Readonly<Record<"b" | "r" | "p" | "t" | "u" | "q" | "sum", Float64Array>>;
  private readonly step: Float64Array;
  private touching: number[] = [];
  private readonly attachments: { node: number; stiffness: number }[] = [];
  private readonly septa: {
    a: number;
    b: number;
    rise: number;
    rest: number;
    rate: number;
    stiffness: number;
  }[] = [];
  /**
   * The energy's second derivative as a sparse matrix of 3 by 3 blocks between
   * the nodes that move: `heads[r]` to `heads[r + 1]` are the blocks of node
   * `movers[r]`: its own first, then those to nodes before it, and from
   * `turns[r]` on those to nodes after it. `beside3` holds `3 * moverIndex`.
   */
  private readonly row: Int32Array;
  private readonly movers: Uint32Array;
  private readonly movers3: Uint32Array;
  private readonly heads: Uint32Array;
  private readonly turns: Uint32Array;
  private readonly beside: Uint32Array;
  private readonly beside3: Uint32Array;
  private readonly blocks: Float32Array;
  /** Where each cell's sixteen pairs of corners, and each fibre's four of ends, add to that; none where one is held. */
  private readonly cellAt: Int32Array;
  private readonly fibreAt: Int32Array;

  private readonly nodes: number;
  private readonly tris: Uint32Array;

  constructor(nodes: number, tris: Uint32Array, border: Uint8Array) {
    this.nodes = nodes;
    this.tris = tris;
    this.count = tris.length * LAYERS;
    const cells = cageCells(tris, nodes);
    this.cells = cells;
    this.cells3 = new Uint32Array(cells.length);
    for (let i = 0; i < cells.length; i++) this.cells3[i] = 3 * cells[i]!;
    this.n = nodes * (LAYERS + 1);
    this.free = new Uint8Array(this.n).fill(1, nodes);
    for (let i = 0; i < border.length; i++) {
      if (border[i]) for (let l = 1; l <= LAYERS; l++) this.free[l * nodes + i] = 0;
    }
    this.fibres = skinEdges(tris, nodes);
    this.rest = new Float64Array(this.fibres.length / 2);
    this.tension = new Float64Array(this.rest.length);
    const reals = (size: number) => new Float64Array(size);
    const L = 3 * this.n;
    const m = this.count;
    this.x = reals(L);
    this.X = reals(L);
    this.mass = reals(this.n);
    this.area = reals(nodes);
    this.overhang = new Uint8Array(nodes);
    this.medial = new Float32Array(nodes);
    this.inverse = reals(9 * m);
    this.size = reals(m);
    this.mu = reals(m);
    this.lambda = reals(m);
    this.F = reals(9 * m);
    this.C = reals(9 * m);
    this.J = reals(m);
    this.gradient = reals(L);
    this.contact = reals(6 * nodes);
    this.settleStart = reals(L);

    // Interleave thickness layers per base node so through-thickness pairs sit adjacent in L1 and SGS sweeps.
    const { free } = this;
    const row = new Int32Array(this.n).fill(-1);
    const movers = new Uint32Array(this.n);
    let moving = 0;
    for (let i = 0; i < nodes; i++) {
      for (let l = 1; l <= LAYERS; l++) {
        const node = l * nodes + i;
        if (free[node] === 0) continue;
        row[node] = moving;
        movers[moving++] = node;
      }
    }
    this.row = row;
    this.movers = movers.slice(0, moving);
    this.movers3 = new Uint32Array(moving);
    for (let r = 0; r < moving; r++) this.movers3[r] = 3 * this.movers[r]!;
    this.heads = new Uint32Array(moving + 1);
    this.turns = new Uint32Array(moving);
    this.cellAt = new Int32Array(16 * m).fill(-1);
    const { offset, face } = around(cells, this.n);
    let besideCap = Math.max(64, moving * 14);
    let besideBuf = new Uint32Array(besideCap);
    let besideLen = 0;
    const place = new Int32Array(moving).fill(-1);
    const near = new Uint32Array(moving);
    for (let r = 0; r < moving; r++) {
      const own = this.movers[r]!;
      const start = this.heads[r]!;
      let found = 0;
      place[r] = start;
      const oStart = offset[own]!;
      const oEnd = offset[own + 1]!;
      for (let j = oStart; j < oEnd; j++) {
        const cellBase = 4 * face[j]!;
        for (let k = cellBase; k < cellBase + 4; k++) {
          const other = row[cells[k]!]!;
          if (other < 0 || place[other]! >= start) continue;
          place[other] = start;
          near[found++] = other;
        }
      }
      const beyond = near.subarray(0, found);
      // Insertion sort for small neighbour lists (~10-16 items), zero allocations.
      for (let i = 1; i < found; i++) {
        const val = beyond[i]!;
        let p = i - 1;
        while (p >= 0 && beyond[p]! > val) {
          beyond[p + 1] = beyond[p]!;
          p--;
        }
        beyond[p + 1] = val;
      }
      const need = besideLen + 1 + found;
      if (need > besideCap) {
        while (besideCap < need) besideCap *= 2;
        const grown = new Uint32Array(besideCap);
        grown.set(besideBuf.subarray(0, besideLen));
        besideBuf = grown;
      }
      besideBuf[besideLen++] = r;
      let before = 0;
      for (let i = 0; i < found; i++) {
        const nb = beyond[i]!;
        besideBuf[besideLen++] = nb;
        place[nb] = start + 1 + i;
        if (nb < r) before++;
      }
      this.turns[r] = start + 1 + before;
      this.heads[r + 1] = start + 1 + found;
      for (let j = oStart; j < oEnd; j++) {
        const fIdx = face[j]!;
        const cell = 4 * fIdx;
        const mine =
          cells[cell] === own ? 0 : cells[cell + 1] === own ? 1 : cells[cell + 2] === own ? 2 : 3;
        const dstBase = 16 * fIdx + 4 * mine;
        for (let k = 0; k < 4; k++) {
          const other = row[cells[cell + k]!]!;
          if (other >= 0) this.cellAt[dstBase + k] = 9 * place[other]!;
        }
      }
    }
    this.beside = besideBuf.slice(0, besideLen);
    this.beside3 = new Uint32Array(besideLen);
    for (let i = 0; i < besideLen; i++) this.beside3[i] = 3 * this.beside[i]!;
    // Mixed-precision Newton-PCG: Hessian blocks in float32 halve L2 bandwidth while outer energy/gradient stay float64.
    this.blocks = new Float32Array(9 * besideLen);
    this.inverses = new Float32Array(9 * moving);

    // Precompute active cells and their free corner slots so `cellEnergy` and `assemble` skip rigid wall cells/corners.
    this.cellFreeCount = new Uint8Array(m);
    this.cellFreeSlots = new Uint8Array(4 * m);
    const active = new Uint32Array(m);
    let activeCount = 0;
    for (let e = 0; e < m; e++) {
      let fc = 0;
      const e4 = 4 * e;
      for (let a = 0; a < 4; a++) {
        if (row[cells[e4 + a]!]! >= 0) this.cellFreeSlots[e4 + fc++] = a;
      }
      this.cellFreeCount[e] = fc;
      if (fc > 0) active[activeCount++] = e;
    }
    this.activeCells = active.slice(0, activeCount);

    const vector = () => reals(3 * moving);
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
    const findBlock = (a: number, b: number): number => {
      if (a < 0 || b < 0) return -1;
      const start = this.heads[a]!;
      const end = this.heads[a + 1]!;
      if (b === a) return 9 * start;
      // Neighbours in `beside[start+1..end)` are sorted ascending.
      let lo = start + 1;
      let hi = end - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const v = this.beside[mid]!;
        if (v === b) return 9 * mid;
        if (v < b) lo = mid + 1;
        else hi = mid - 1;
      }
      return -1;
    };
    const skin = LAYERS * nodes;
    this.fibreAt = new Int32Array(2 * this.fibres.length);
    for (let e = 0; e < this.rest.length; e++) {
      const a = row[skin + this.fibres[2 * e]!]!;
      const b = row[skin + this.fibres[2 * e + 1]!]!;
      const f4 = 4 * e;
      this.fibreAt[f4] = findBlock(a, a);
      this.fibreAt[f4 + 1] = findBlock(b, b);
      this.fibreAt[f4 + 2] = findBlock(a, b);
      this.fibreAt[f4 + 3] = findBlock(b, a);
    }
  }

  /** The stress-free shape. Skin fibres keep rest lengths of their own. */
  setRest(X: Float64Array, material: Material): void {
    const { cells, inverse: B, nodes, tris, mass, size, mu, lambda } = this;
    this.compression = material.compression ?? 0;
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
      // The first corner of every tet is on the lower face of its prism.
      const layer = Math.floor(ia / nodes);
      const young = material.young(c0, n1, n2, layer);
      const density = material.density?.(c0, n1, n2, layer) ?? DENSITY;
      const bulk = young / (3 * (1 - 2 * POISSON));
      const m = (young / (2 * (1 + POISSON))) * (material.shearScale?.(c0, n1, n2, layer) ?? 1);
      mu[e] = m;
      // The tangent bulk modulus of this energy at J = 1 is lambda - mu/3.
      lambda[e] = bulk + m / 3;
      const quarter = (density * size[e]!) / 4;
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
      const third = long(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 6;
      this.area[t0]! += third;
      this.area[t1]! += third;
      this.area[t2]! += third;
    }
    // The skin's own mass keeps pinched nodes from being weightless.
    for (let i = 0; i < nodes; i++) {
      // Only the moving solver releases the wall tangentially.
      mass[i]! += this.area[i]! * 1.4;
      for (let l = 1; l <= LAYERS; l++)
        mass[l * nodes + i]! += this.area[i]! * (l === LAYERS ? 1.8 : 0.2);
    }
    this.attachments.length = 0;
    this.septa.length = 0;
    let weight = 0;
    for (let r = 0; r < this.movers.length; r++) {
      const node = this.movers[r]!;
      const i = node % nodes;
      const tether = material.fascialTether?.[i];
      if (tether) this.attachments.push({ node, stiffness: mass[node]! * tether });
      if (node >= LAYERS * nodes && material.septa?.rate[i]) {
        const rate = material.septa.rate[i]!;
        const rise = material.septa.rise[i]!;
        const a = 3 * node;
        const b = 3 * i;
        const rest = long(X[a]! - X[b]!, X[a + 1]! - X[b + 1]! - rise, X[a + 2]! - X[b + 2]!);
        this.septa.push({ a, b, rise, rest, rate, stiffness: mass[node]! * rate });
      }
      const mg = mass[node]! * GRAVITY;
      weight += mg * mg;
    }
    this.weightNorm = weight || 1;
  }

  /** Rest lengths of the skin's fibres from a surface, scaled for each node. */
  setFibres(
    surface: Float64Array,
    offset: number,
    scale: (node: number) => number,
    reinforcement?: (a: number, b: number) => number,
  ): void {
    for (let e = 0; e < this.rest.length; e++) {
      const a = this.fibres[2 * e]!;
      const b = this.fibres[2 * e + 1]!;
      const i = offset + 3 * a;
      const j = offset + 3 * b;
      const length = long(
        surface[i]! - surface[j]!,
        surface[i + 1]! - surface[j + 1]!,
        surface[i + 2]! - surface[j + 2]!,
      );
      this.rest[e] = Math.max(1e-4, length * 0.5 * (scale(a) + scale(b)));
      this.tension[e] = FIBRE * (reinforcement?.(a, b) ?? 1);
    }
  }

  /** Rest-volume weighted harmonic modulus for layers compressed in series.
   * The constrained tangent K + 4μ/3 is λ + μ in this energy. Each group
   * of three cells spans one prism, with its base in the first three slots. */
  constrainedModulus(): Float64Array {
    const volume = new Float64Array(this.nodes);
    const compliance = new Float64Array(this.nodes);
    for (let e = 0; e < this.size.length; e += 3) {
      const dv = this.size[e]! + this.size[e + 1]! + this.size[e + 2]!;
      const contribution = dv / (this.lambda[e]! + this.mu[e]!);
      for (let k = 0; k < 3; k++) {
        const i = this.cells[4 * e + k]! % this.nodes;
        volume[i]! += dv;
        compliance[i]! += contribution;
      }
    }
    return volume.map((v, i) => (v > 0 ? v / compliance[i]! : 0));
  }

  /** Permute the actual FEM elements once for conflict-free XPBD batches.
   * Each rig owns its copy. The engine can immediately start the next fit. */
  pack(tetOrder: Uint32Array, fibreOrder: Uint32Array) {
    const tetInvRest = new Float32Array(tetOrder.length * 9);
    const tetMat = new Float32Array(tetOrder.length * 4);
    for (let i = 0; i < tetOrder.length; i++) {
      const e = tetOrder[i]!;
      for (let j = 0; j < 9; j++) tetInvRest[9 * i + j] = this.inverse[9 * e + j]!;
      tetMat[4 * i] = this.size[e]!;
      tetMat[4 * i + 1] = this.mu[e]!;
      tetMat[4 * i + 2] = this.lambda[e]!;
      tetMat[4 * i + 3] = 1 + this.mu[e]! / this.lambda[e]!;
    }
    const fibreMaterial = new Float32Array(fibreOrder.length * 2);
    for (let i = 0; i < fibreOrder.length; i++) {
      const e = fibreOrder[i]!;
      fibreMaterial[2 * i] = this.rest[e]!;
      fibreMaterial[2 * i + 1] = 1 / this.tension[e]!;
    }
    const septa = new Float32Array(this.nodes * 3);
    for (const { b, rest, rate, rise } of this.septa) {
      septa[b] = rest;
      septa[b + 1] = rate;
      septa[b + 2] = rise;
    }
    return { tetInvRest, tetMat, fibreMaterial, septa };
  }

  private touch(
    i: number,
    depth: number,
    nx: number,
    ny: number,
    nz: number,
    full: boolean,
  ): number {
    const stiffness = CONTACT_MODULUS * this.area[i]!;
    if (full) {
      const a = 3 * (LAYERS * this.nodes + i);
      const sd = stiffness * depth;
      this.gradient[a]! -= sd * nx;
      this.gradient[a + 1]! -= sd * ny;
      this.gradient[a + 2]! -= sd * nz;
      const o = 6 * i;
      const K = this.contact;
      // Medial and chest-wall contacts can be active together. Assemble their sum once.
      if (K[o] === 0 && K[o + 3] === 0 && K[o + 5] === 0) this.touching.push(i);
      K[o]! += stiffness * nx * nx;
      K[o + 1]! += stiffness * nx * ny;
      K[o + 2]! += stiffness * nx * nz;
      K[o + 3]! += stiffness * ny * ny;
      K[o + 4]! += stiffness * ny * nz;
      K[o + 5]! += stiffness * nz * nz;
    }
    return 0.5 * stiffness * depth * depth;
  }

  /** Freeze the contact tangent planes and integration weights for one
   * Newton line search. Refresh them whenever the surface moves. */
  private sampleArms(arms?: ReturnType<typeof standingArms>): void {
    const { x, contactNormal: n, armPlanes: planes } = this;
    planes.length = 0;
    this.armTangent.length = 0;
    if (!arms) return;
    const { pairs, axes } = arms;
    for (let k = 0; k < pairs.length; k += 5) {
      const a = pairs[k]!,
        b = pairs[k + 1]!,
        gap = pairs[k + 3]!;
      const dx = x[a]! - x[b]!,
        dy = x[a + 1]! - x[b + 1]!,
        dz = x[a + 2]! - x[b + 2]!;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= 0.12 ** 2) continue;
      armNormal(x, a, axes, pairs[k + 2]!, n);
      const signed = dx * n[0]! + dy * n[1]! + dz * n[2]!;
      const support = 1 - (d2 - signed * signed) / (ARM_PATCH * ARM_PATCH);
      if (support <= 0) continue;
      const stiffness = pairs[k + 4]! * support * support;
      planes.push(a, b, n[0]!, n[1]!, n[2]!, gap, stiffness);
      if (signed < gap && signed > gap - MAX_CONTACT_STEP) {
        this.armTangent.push(
          3 * this.row[a / 3]!,
          3 * this.row[b / 3]!,
          n[0]!,
          n[1]!,
          n[2]!,
          stiffness,
        );
      }
    }
  }

  /** Unilateral contact at the midline, on the chest wall and against the arm. */
  private resting(x: Float64Array, full: boolean): number {
    const field = this.field;

    const skinNodeBase = LAYERS * this.nodes;
    const sternumZ = field?.sternumZ ?? 0;
    const slope = contactSlope(this.breastSites, x, sternumZ);
    if (full) this.interfaceTangent.length = 0;
    let energy = 0;
    for (let i = 0; i < this.nodes; i++) {
      const limit = this.medial[i]!;
      if (!limit) continue;
      const side = Math.sign(limit);
      const node = skinNodeBase + i;
      const lever = this.overhang[i] ? Math.max(0, x[3 * node + 2]! - sternumZ) : 0;
      const gap = side * (x[3 * node]! - limit - slope * lever);
      if (gap < 0) {
        energy += this.touch(i, -gap, side, 0, lever ? -side * slope : 0, full);
        if (full && lever && this.free[node]) {
          this.interfaceTangent.push(
            3 * this.row[node]!,
            CONTACT_MODULUS * this.area[i]! * lever,
            lever,
            slope,
          );
        }
      }
    }
    const p = this.armPlanes;
    for (let k = 0; k < p.length; k += 7) {
      const a = p[k]!,
        b = p[k + 1]!;
      let depth = p[k + 5]!;
      for (let d = 0; d < 3; d++) depth -= (x[a + d]! - x[b + d]!) * p[k + 2 + d]!;
      if (depth <= 0) continue;
      const compression = Math.min(depth, MAX_CONTACT_STEP);
      const force = p[k + 6]! * compression;
      energy += force * (depth - 0.5 * compression);
      if (full) {
        for (let d = 0; d < 3; d++) {
          const reaction = force * p[k + 2 + d]!;
          this.gradient[a + d]! -= reaction;
          this.gradient[b + d]! += reaction;
        }
      }
    }
    for (const { node, stiffness } of this.attachments) {
      for (let a = 3 * node; a < 3 * node + 3; a++) {
        const delta = x[a]! - this.X[a]!;
        energy += 0.5 * stiffness * delta * delta;
        if (full) this.gradient[a]! += stiffness * delta;
      }
    }
    // The septum can swing around its insertion and buckle in compression.
    // Only the extension of a taut column carries load back to the wall.
    for (const { a, b, rise, rest, stiffness } of this.septa) {
      const dx = x[a]! - this.X[b]!,
        dy = x[a + 1]! - this.X[b + 1]! - rise,
        dz = x[a + 2]! - this.X[b + 2]!;
      const l = long(dx, dy, dz);
      if (l <= rest) continue;
      const s = l - rest;
      energy += 0.5 * stiffness * s * s;
      if (full) {
        const q = (stiffness * s) / l;
        this.gradient[a]! += q * dx;
        this.gradient[a + 1]! += q * dy;
        this.gradient[a + 2]! += q * dz;
      }
    }
    if (field === null) return energy;
    const normal = this.contactNormal;
    for (let i = 0; i < this.nodes; i++) {
      if (!this.overhang[i]) continue;
      const a = 3 * (skinNodeBase + i);
      const depth = trunkContact(field, x[a]!, x[a + 1]!, x[a + 2]!, normal, true);
      if (depth > 0) energy += this.touch(i, depth, normal[0]!, normal[1]!, normal[2]!, full);
    }
    return energy;
  }

  /** Potential energy of the active cells; with `full`, their gradient and cached F/C/J too. */
  private cellEnergy(x: Float64Array, full: boolean): number {
    const {
      activeCells,
      cells3: T3,
      inverse: B,
      size,
      mu,
      lambda,
      F: f,
      C: k,
      J: volumes,
      gradient: g,
    } = this;
    let W = 0;
    for (let idx = 0; idx < activeCells.length; idx++) {
      const e = activeCells[idx]!;
      const V = size[e]!;
      if (V === 0) continue;
      const e4 = 4 * e;
      const a = T3[e4]!;
      const b = T3[e4 + 1]!;
      const c = T3[e4 + 2]!;
      const d = T3[e4 + 3]!;
      const i = 9 * e;
      const b0 = B[i]!;
      const b1 = B[i + 1]!;
      const b2 = B[i + 2]!;
      const b3 = B[i + 3]!;
      const b4 = B[i + 4]!;
      const b5 = B[i + 5]!;
      const b6 = B[i + 6]!;
      const b7 = B[i + 7]!;
      const b8 = B[i + 8]!;

      const ax = x[a]!;
      const ux = x[b]! - ax;
      const vx = x[c]! - ax;
      const wx = x[d]! - ax;
      const f0 = ux * b0 + vx * b3 + wx * b6;
      const f1 = ux * b1 + vx * b4 + wx * b7;
      const f2 = ux * b2 + vx * b5 + wx * b8;

      const ay = x[a + 1]!;
      const uy = x[b + 1]! - ay;
      const vy = x[c + 1]! - ay;
      const wy = x[d + 1]! - ay;
      const f3 = uy * b0 + vy * b3 + wy * b6;
      const f4 = uy * b1 + vy * b4 + wy * b7;
      const f5 = uy * b2 + vy * b5 + wy * b8;

      const az = x[a + 2]!;
      const uz = x[b + 2]! - az;
      const vz = x[c + 2]! - az;
      const wz = x[d + 2]! - az;
      const f6 = uz * b0 + vz * b3 + wz * b6;
      const f7 = uz * b1 + vz * b4 + wz * b7;
      const f8 = uz * b2 + vz * b5 + wz * b8;

      const k0 = f4 * f8 - f5 * f7;
      const k1 = f5 * f6 - f3 * f8;
      const k2 = f3 * f7 - f4 * f6;
      const J = f0 * k0 + f1 * k1 + f2 * k2;
      const M = mu[e]!;
      const L = lambda[e]!;
      const jm1 = J - 1;
      const squares =
        f0 * f0 + f1 * f1 + f2 * f2 + f3 * f3 + f4 * f4 + f5 * f5 + f6 * f6 + f7 * f7 + f8 * f8;
      const loss = Math.max(0, COMPRESSION_START - J);
      const barrier = this.compression * loss * loss;
      W += V * (0.5 * M * (squares - 3) - M * jm1 + L * (0.5 * jm1 * jm1 + (barrier * loss) / 3));
      if (!full) continue;

      const k3 = f2 * f7 - f1 * f8;
      const k4 = f0 * f8 - f2 * f6;
      const k5 = f1 * f6 - f0 * f7;
      const k6 = f1 * f5 - f2 * f4;
      const k7 = f2 * f3 - f0 * f5;
      const k8 = f0 * f4 - f1 * f3;

      f[i] = f0;
      f[i + 1] = f1;
      f[i + 2] = f2;
      f[i + 3] = f3;
      f[i + 4] = f4;
      f[i + 5] = f5;
      f[i + 6] = f6;
      f[i + 7] = f7;
      f[i + 8] = f8;
      k[i] = k0;
      k[i + 1] = k1;
      k[i + 2] = k2;
      k[i + 3] = k3;
      k[i + 4] = k4;
      k[i + 5] = k5;
      k[i + 6] = k6;
      k[i + 7] = k7;
      k[i + 8] = k8;
      volumes[e] = J;

      const s = L * (jm1 - barrier) - M;
      // Row 0 (x)
      let p0 = V * (M * f0 + s * k0);
      let p1 = V * (M * f1 + s * k1);
      let p2 = V * (M * f2 + s * k2);
      let gu = p0 * b0 + p1 * b1 + p2 * b2;
      let gv = p0 * b3 + p1 * b4 + p2 * b5;
      let gw = p0 * b6 + p1 * b7 + p2 * b8;
      g[b]! += gu;
      g[c]! += gv;
      g[d]! += gw;
      g[a]! -= gu + gv + gw;
      // Row 1 (y)
      p0 = V * (M * f3 + s * k3);
      p1 = V * (M * f4 + s * k4);
      p2 = V * (M * f5 + s * k5);
      gu = p0 * b0 + p1 * b1 + p2 * b2;
      gv = p0 * b3 + p1 * b4 + p2 * b5;
      gw = p0 * b6 + p1 * b7 + p2 * b8;
      g[b + 1]! += gu;
      g[c + 1]! += gv;
      g[d + 1]! += gw;
      g[a + 1]! -= gu + gv + gw;
      // Row 2 (z)
      p0 = V * (M * f6 + s * k6);
      p1 = V * (M * f7 + s * k7);
      p2 = V * (M * f8 + s * k8);
      gu = p0 * b0 + p1 * b1 + p2 * b2;
      gv = p0 * b3 + p1 * b4 + p2 * b5;
      gw = p0 * b6 + p1 * b7 + p2 * b8;
      g[b + 2]! += gu;
      g[c + 2]! += gv;
      g[d + 2]! += gw;
      g[a + 2]! -= gu + gv + gw;
    }
    return W;
  }

  /** Energy of the stretched fibres; slack skin wrinkles instead of pushing back. */
  private fibreEnergy(x: Float64Array, full: boolean): number {
    const { fibres, rest, gradient: g } = this;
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
      const stiffness = this.tension[e]!;
      const { energy, force } = fibreResponse(s, rest[e]!);
      W += 0.5 * stiffness * s * s * energy;
      if (!full) continue;
      const q = (stiffness * s * force) / l;
      g[a]! -= q * u;
      g[a + 1]! -= q * v;
      g[a + 2]! -= q * w;
      g[b]! += q * u;
      g[b + 1]! += q * v;
      g[b + 2]! += q * w;
    }
    return W;
  }

  private energy(x: Float64Array, full: boolean): number {
    const { gradient: g, free, mass } = this;
    if (full) {
      g.fill(0);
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
    return W;
  }

  /** Works out the energy's second derivative at `x`, from what `energy` left there. */
  private assemble(x: Float64Array): void {
    const {
      activeCells,
      cellFreeCount,
      cellFreeSlots,
      blocks: K,
      cellAt,
      fibreAt,
      inverse: B,
      size,
      mu,
      lambda,
      F: f,
      C: k,
      J,
      cellG: g,
      cellC: c,
    } = this;
    K.fill(0);
    for (let idx = 0; idx < activeCells.length; idx++) {
      const e = activeCells[idx]!;
      const V = size[e]!;
      if (V === 0) continue;
      const i = 9 * e;
      const b0 = B[i]!;
      const b1 = B[i + 1]!;
      const b2 = B[i + 2]!;
      const b3 = B[i + 3]!;
      const b4 = B[i + 4]!;
      const b5 = B[i + 5]!;
      const b6 = B[i + 6]!;
      const b7 = B[i + 7]!;
      const b8 = B[i + 8]!;
      g[0] = -(b0 + b3 + b6);
      g[1] = -(b1 + b4 + b7);
      g[2] = -(b2 + b5 + b8);
      g[3] = b0;
      g[4] = b1;
      g[5] = b2;
      g[6] = b3;
      g[7] = b4;
      g[8] = b5;
      g[9] = b6;
      g[10] = b7;
      g[11] = b8;

      const fc = cellFreeCount[e]!;
      const e4 = 4 * e;
      const k0 = k[i]!;
      const k1 = k[i + 1]!;
      const k2 = k[i + 2]!;
      const k3 = k[i + 3]!;
      const k4 = k[i + 4]!;
      const k5 = k[i + 5]!;
      const k6 = k[i + 6]!;
      const k7 = k[i + 7]!;
      const k8 = k[i + 8]!;
      for (let fa = 0; fa < fc; fa++) {
        const q = 3 * cellFreeSlots[e4 + fa]!;
        const x0 = g[q]!;
        const x1 = g[q + 1]!;
        const x2 = g[q + 2]!;
        c[q] = k0 * x0 + k1 * x1 + k2 * x2;
        c[q + 1] = k3 * x0 + k4 * x1 + k5 * x2;
        c[q + 2] = k6 * x0 + k7 * x1 + k8 * x2;
      }

      const M = mu[e]! * V;
      const loss = Math.max(0, COMPRESSION_START - J[e]!);
      const L = lambda[e]! * V * (1 + 2 * this.compression * loss);
      const s = V * (lambda[e]! * (J[e]! - 1 - this.compression * loss * loss) - mu[e]!);
      const e16 = 16 * e;
      const f0 = f[i]!;
      const f1 = f[i + 1]!;
      const f2 = f[i + 2]!;
      const f3 = f[i + 3]!;
      const f4 = f[i + 4]!;
      const f5 = f[i + 5]!;
      const f6 = f[i + 6]!;
      const f7 = f[i + 7]!;
      const f8 = f[i + 8]!;

      for (let fa = 0; fa < fc; fa++) {
        const a = cellFreeSlots[e4 + fa]!;
        const p = 3 * a;
        const a0 = g[p]!;
        const a1 = g[p + 1]!;
        const a2 = g[p + 2]!;
        const c0 = L * c[p]!;
        const c1 = L * c[p + 1]!;
        const c2 = L * c[p + 2]!;
        // Diagonal 3x3 block (a === b): symmetric with zero cross term.
        const diagOff = cellAt[e16 + 4 * a + a]!;
        const diagStretch = M * (a0 * a0 + a1 * a1 + a2 * a2);
        const da0 = c[p]!;
        const da1 = c[p + 1]!;
        const da2 = c[p + 2]!;
        const dxy = c0 * da1;
        const dxz = c0 * da2;
        const dyz = c1 * da2;
        K[diagOff]! += diagStretch + c0 * da0;
        K[diagOff + 1]! += dxy;
        K[diagOff + 2]! += dxz;
        K[diagOff + 3]! += dxy;
        K[diagOff + 4]! += diagStretch + c1 * da1;
        K[diagOff + 5]! += dyz;
        K[diagOff + 6]! += dxz;
        K[diagOff + 7]! += dyz;
        K[diagOff + 8]! += diagStretch + c2 * da2;

        // Off-diagonal 3x3 blocks (a < b), both corners guaranteed free.
        for (let fb = fa + 1; fb < fc; fb++) {
          const b = cellFreeSlots[e4 + fb]!;
          const o = cellAt[e16 + 4 * a + b]!;
          const q = 3 * b;
          const b0v = g[q]!;
          const b1v = g[q + 1]!;
          const b2v = g[q + 2]!;
          const stretch = M * (a0 * b0v + a1 * b1v + a2 * b2v);
          const d0 = c[q]!;
          const d1 = c[q + 1]!;
          const d2 = c[q + 2]!;
          const n0 = a1 * b2v - a2 * b1v;
          const n1 = a2 * b0v - a0 * b2v;
          const n2 = a0 * b1v - a1 * b0v;
          const w0 = s * (f0 * n0 + f1 * n1 + f2 * n2);
          const w1 = s * (f3 * n0 + f4 * n1 + f5 * n2);
          const w2 = s * (f6 * n0 + f7 * n1 + f8 * n2);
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
          const t = cellAt[e16 + 4 * b + a]!;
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
      const stiffness = this.tension[e]!;
      const { force, tangent } = fibreResponse(s, rest[e]!);
      const q = (stiffness * s * force) / l;
      const h = (stiffness * tangent - q) / l2;
      const e4 = 4 * e;
      for (let j = 0; j < 4; j++) {
        const o = fibreAt[e4 + j]!;
        if (o < 0) continue;
        const sign = j < 2 ? 1 : -1;
        addSpringBlock(K, o, u, v, w, sign * q, sign * h);
      }
    }
    const skinBase = LAYERS * this.nodes;
    for (const { node, stiffness } of this.attachments) {
      const o = 9 * this.heads[this.row[node]!]!;
      K[o]! += stiffness;
      K[o + 4]! += stiffness;
      K[o + 8]! += stiffness;
    }
    for (const { a, b, rise, rest, stiffness } of this.septa) {
      const dx = x[a]! - this.X[b]!,
        dy = x[a + 1]! - this.X[b + 1]! - rise,
        dz = x[a + 2]! - this.X[b + 2]!;
      const l = long(dx, dy, dz);
      if (l <= rest) continue;
      const q = stiffness * (1 - rest / l);
      const h = (stiffness - q) / (l * l);
      const o = 9 * this.heads[this.row[a / 3]!]!;
      addSpringBlock(K, o, dx, dy, dz, q, h);
    }
    const S = this.contact;
    for (let ti = 0; ti < this.touching.length; ti++) {
      const i = this.touching[ti]!;
      const at = this.row[skinBase + i]!;
      if (at < 0) continue;
      // A node's own block comes first in its row.
      const o = 9 * this.heads[at]!;
      const c6 = 6 * i;
      const xx = S[c6]!;
      const xy = S[c6 + 1]!;
      const xz = S[c6 + 2]!;
      const yy = S[c6 + 3]!;
      const yz = S[c6 + 4]!;
      const zz = S[c6 + 5]!;
      K[o]! += xx;
      K[o + 1]! += xy;
      K[o + 2]! += xz;
      K[o + 3]! += xy;
      K[o + 4]! += yy;
      K[o + 5]! += yz;
      K[o + 6]! += xz;
      K[o + 7]! += yz;
      K[o + 8]! += zz;
    }
  }

  /** Turns each mover's own block into its inverse. */
  private invert(): void {
    const { blocks: K, heads, inverses: I } = this;
    const n = this.movers.length;
    for (let r = 0; r < n; r++) {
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

  /** Solves the lower half of the matrix (own blocks included) into `out`. */
  private sweepForward(from: Float64Array, out: Float64Array): void {
    const { heads, turns, beside3, blocks: K, inverses: I } = this;
    const n = this.movers.length;
    for (let r = 0; r < n; r++) {
      const start = heads[r]! + 1;
      const last = turns[r]!;
      let u = 0;
      let v = 0;
      let w = 0;
      for (let j = start; j < last; j++) {
        const o = 9 * j;
        const b = beside3[j]!;
        const x = out[b]!;
        const y = out[b + 1]!;
        const z = out[b + 2]!;
        u += K[o]! * x + K[o + 1]! * y + K[o + 2]! * z;
        v += K[o + 3]! * x + K[o + 4]! * y + K[o + 5]! * z;
        w += K[o + 6]! * x + K[o + 7]! * y + K[o + 8]! * z;
      }
      const a = 3 * r;
      u = from[a]! - u;
      v = from[a + 1]! - v;
      w = from[a + 2]! - w;
      const o = 9 * r;
      out[a] = I[o]! * u + I[o + 1]! * v + I[o + 2]! * w;
      out[a + 1] = I[o + 3]! * u + I[o + 4]! * v + I[o + 5]! * w;
      out[a + 2] = I[o + 6]! * u + I[o + 7]! * v + I[o + 8]! * w;
    }
  }

  /** Solves the upper half of the matrix (own blocks included) into `out`, recording `U * out` in `moved`. */
  private sweepBackward(from: Float64Array, out: Float64Array, moved: Float64Array): void {
    const { heads, turns, beside3, blocks: K, inverses: I } = this;
    for (let r = this.movers.length - 1; r >= 0; r--) {
      const start = turns[r]!;
      const last = heads[r + 1]!;
      let u = 0;
      let v = 0;
      let w = 0;
      for (let j = start; j < last; j++) {
        const o = 9 * j;
        const b = beside3[j]!;
        const x = out[b]!;
        const y = out[b + 1]!;
        const z = out[b + 2]!;
        u += K[o]! * x + K[o + 1]! * y + K[o + 2]! * z;
        v += K[o + 3]! * x + K[o + 4]! * y + K[o + 5]! * z;
        w += K[o + 6]! * x + K[o + 7]! * y + K[o + 8]! * z;
      }
      const a = 3 * r;
      moved[a] = u;
      moved[a + 1] = v;
      moved[a + 2] = w;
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
  private turn(r: Float64Array, p: Float64Array, keep: number): number {
    const { blocks: K, heads } = this;
    const { q: z } = this.work;
    const n = this.movers.length;
    let squared = 0;
    for (let i = 0; i < n; i++) {
      const o = 9 * heads[i]!;
      const a = 3 * i;
      const x = r[a]!;
      const y = r[a + 1]!;
      const w = r[a + 2]!;
      const zx = K[o]! * x + K[o + 1]! * y + K[o + 2]! * w;
      const zy = K[o + 3]! * x + K[o + 4]! * y + K[o + 5]! * w;
      const zw = K[o + 6]! * x + K[o + 7]! * y + K[o + 8]! * w;
      z[a] = zx;
      z[a + 1] = zy;
      z[a + 2] = zw;
      squared += x * zx + y * zy + w * zw;
    }
    const share = keep > 0 ? squared / keep : 0;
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
  private *direction(residual: number, tolerance: number): Work<Float64Array> {
    this.assemble(this.x);
    yield;
    this.invert();
    const { movers3, gradient, step } = this;
    const { b, r, p, t, u, q, sum } = this.work;
    const mLen = movers3.length;
    for (let i = 0; i < mLen; i++) {
      const g3 = movers3[i]!;
      const b3 = 3 * i;
      b[b3] = -gradient[g3]!;
      b[b3 + 1] = -gradient[g3 + 1]!;
      b[b3 + 2] = -gradient[g3 + 2]!;
    }
    sum.fill(0);
    p.fill(0);
    this.sweepForward(b, r);
    let rz = this.turn(r, p, 0);
    const eta = Math.min(
      0.45,
      Math.max(Math.min(0.1, Math.sqrt(residual)), (0.35 * tolerance) / residual),
    );
    const enough = eta * eta * rz;
    for (let k = 0; k < 300; k++) {
      if (k % 4 === 0) yield;
      this.sweepBackward(p, t, u);
      // Contact neighbours change with pose and do not share a mesh
      // edge. Add their symmetric rank-one products to the swept system
      // without changing the sparse tissue graph or its preconditioner.
      const contacts = this.armTangent;
      for (let j = 0; j < contacts.length; j += 6) {
        const a = contacts[j]!,
          b = contacts[j + 1]!;
        let stretch = 0;
        for (let d = 0; d < 3; d++) stretch += (t[a + d]! - t[b + d]!) * contacts[j + 2 + d]!;
        const load = stretch * contacts[j + 5]!;
        for (let d = 0; d < 3; d++) {
          const delta = load * contacts[j + 2 + d]!;
          u[a + d]! += delta;
          u[b + d]! -= delta;
        }
      }
      // The diagonal contact blocks assume a fixed obstacle. Eliminate
      // the shared rotation so turning together costs no compression.
      const patch = this.interfaceTangent;
      if (patch.length) {
        let travel = 0,
          stiffness = 0;
        for (let j = 0; j < patch.length; j += 4) {
          const a = patch[j]!;
          travel += (t[a]! - patch[j + 3]! * t[a + 2]!) * patch[j + 1]!;
          stiffness += patch[j + 1]! * patch[j + 2]!;
        }
        for (let j = 0; j < patch.length; j += 4) {
          const a = patch[j]!;
          const load = patch[j + 1]! * (travel / stiffness);
          u[a]! -= load;
          u[a + 2]! += load * patch[j + 3]!;
        }
      }
      this.sweepForward(u, q);
      let curvature = 0;
      for (let i = 0; i < q.length; i++) {
        const qi = q[i]! + t[i]!;
        q[i] = qi;
        curvature += p[i]! * qi;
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
      rz = this.turn(r, p, rz);
      if (rz < enough) break;
    }
    step.fill(0);
    for (let i = 0; i < mLen; i++) {
      const s3 = movers3[i]!;
      const b3 = 3 * i;
      step[s3] = sum[b3]!;
      step[s3 + 1] = sum[b3 + 1]!;
      step[s3 + 2] = sum[b3 + 2]!;
    }
    return step;
  }

  /** What is left unbalanced, as a share of the tissue's weight. */
  private imbalance(): number {
    return Math.sqrt(dot(this.gradient, this.gradient) / this.weightNorm);
  }

  /** Moves the tissue to rest: every force balances to within `tolerance` of its weight. */
  *settle(tolerance: number, steps = 40, arms?: ReturnType<typeof standingArms>): Work<number> {
    const { x, settleStart: start } = this;
    this.breastSites = breastSites(this);
    for (let n = 0; n < steps; n++) {
      this.sampleArms(arms);
      const W0 = this.energy(x, true);
      const residual = this.imbalance();
      if (residual < tolerance) return residual;
      const step = yield* this.direction(residual, tolerance);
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
    this.sampleArms(arms);
    this.energy(x, true);
    return this.imbalance();
  }
}

function dot(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}
