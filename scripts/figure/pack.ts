/**
 * Step 2 of 2: writes the body model the web app loads, from the raw archive
 * `pack.py` makes. Lays the soft tissue's coarse cage on the skin, squeezes
 * the shape directions and zips the file.
 *
 *     bun scripts/figure/pack.ts <raw.npz or body.gnm> <facial.npz> <output.gnm>
 */
import { gunzipSync, gzipSync } from "node:zlib";
import { MeshoptSimplifier } from "meshoptimizer";
import { Anatomy } from "../../apps/web/src/figure/body/anatomy.ts";
import { type BodyModel, type Cage, readModel } from "../../apps/web/src/figure/body/model.ts";
import {
  earlier,
  readFile,
  squeeze,
  type Typed,
  writeFile,
} from "../../apps/web/src/figure/body/packing.ts";
import { atOnce } from "../../apps/web/src/figure/body/work.ts";
import { readNpz } from "./npz.ts";

const [source = "", facial = "", target = ""] = process.argv.slice(2);
const channels = readNpz(await Bun.file(facial).bytes());
const keys = [
  "faceVertices",
  "facialResidual",
  "lining",
  "landmarkIndices",
  "landmarkWeights",
  "faceChart",
  "expressions",
  "oral",
  "oralQuads",
  "identityLayers",
  "identityParams",
  "nativeLayers",
  "nativeCentres",
  "nativeSteps",
  "nativeFrame",
  "dental",
  "dentalScale",
  "ocular",
  "carveRings",
];
const faceData = Object.fromEntries(
  keys.map((key) => {
    const data = channels.get(key);
    if (!ArrayBuffer.isView(data)) throw new Error(`Missing facial channel ${key}`);
    return [key, data];
  }),
);
// For face-only iterations preserve the exact fitted body, directions and
// simulation cage. Both routes use the same array order and runtime decoder.
if (source.endsWith(".gnm")) {
  const bytes = gunzipSync(await Bun.file(source).bytes());
  const { head, part } = readFile(Uint8Array.from(bytes).buffer);
  const { parts, ...meta } = head;
  const base = Object.fromEntries(
    Object.entries(parts)
      .filter(([key]) => !keys.includes(key))
      .map(([key, entry]) => [key, part(key, entry.kind)]),
  );
  const updated = writeFile(meta, { ...base, ...faceData });
  atOnce(readModel(readFile(updated.buffer)));
  await Bun.write(target, gzipSync(updated, { level: 9 }));
  process.exit(0);
}
const raw = readNpz(await Bun.file(source).bytes());
const get = <T extends Typed>(name: string) => raw.get(name) as T;
const names = (name: string) => raw.get(name) as string[];
const count = raw.get("skinCount") as number;

/** Metres per step: fine enough that shading shows no facets. */
const STEPS = { basis: 4e-6, face: 2e-6, groups: 2e-6, closed: 2e-6 } as const;
const CAGE_TRIANGLES = 6400;

const template = get<Float32Array<ArrayBuffer>>("template");
const n = template.length / 3;
const skinQuads = get<Uint32Array<ArrayBuffer>>("skinQuads");
const eyeQuads = get<Uint32Array<ArrayBuffer>>("eyeQuads");
const before = earlier([skinQuads, eyeQuads], n);

function pack(cage: Cage): Uint8Array<ArrayBuffer> {
  const squeezed = Object.fromEntries(
    Object.entries(STEPS).map(([name, step]) => [
      name,
      squeeze(get<Float32Array<ArrayBuffer>>(name), n, step, before),
    ]),
  );
  return writeFile(
    {
      steps: STEPS,
      counts: {
        n,
        skinCount: count,
        skeletal: raw.get("skeletal") as number,
        hands: raw.get("hands") as number,
      },
      joints: names("jointNames"),
      regions: names("regionNames"),
    },
    {
      template,
      skinQuads,
      eyeQuads,
      ...squeezed,
      joints: get("joints"),
      jointBasis: get("jointBasis"),
      parents: get("parents"),
      boneIndex: get("boneIndex"),
      boneWeight: Uint16Array.from(get<Float32Array<ArrayBuffer>>("boneWeight"), (w) =>
        Math.round(w * 65535),
      ),
      open: get("open"),
      regions: get("regions"),
      cageNodes: Uint32Array.from(cage.nodes),
      cageTris: Uint32Array.from(cage.tris),
      cageBorder: Uint8Array.from(cage.border),
      cageSoft: Uint32Array.from(cage.soft),
      cageCorner: Uint32Array.from(cage.corner),
      cageBary: Float32Array.from(cage.bary),
      ...faceData,
    },
  );
}

/** Keep the moving skin at native density over the chest, hip and arm contact bands. */
async function lay({
  model,
  soft,
  breast,
  normals,
}: {
  model: BodyModel;
  soft: Float32Array;
  breast: Float32Array;
  normals: Float32Array;
}): Promise<Cage> {
  await MeshoptSimplifier.ready;
  const T = model.template;
  type Vec = [number, number, number];
  const point = (v: number): Vec => [T[3 * v] ?? 0, T[3 * v + 1] ?? 0, T[3 * v + 2] ?? 0];
  const moving: number[] = [];
  for (let q = 0; q < skinQuads.length; q += 4) {
    const [a, b, c, d] = skinQuads.subarray(q, q + 4) as unknown as [
      number,
      number,
      number,
      number,
    ];
    if ([a, b, c, d].every((v) => (soft[v] ?? 0) > 0.01)) moving.push(a, b, c, a, c, d);
  }
  const lock = Uint8Array.from({ length: count }, (_, v) => {
    const [tx, y, z] = point(v);
    const x = Math.abs(tx);
    const hip = y > 0.685 && y < 0.96 && z < -0.035 && x < 0.195;
    // Continue through the front of the shoulder. Ending at the armpit
    // leaves a long triangle across the hinge between the arm and chest.
    const axilla = y > 1.17 && y < 1.355 && x > 0.168 && x < 0.232 && z > 0;
    return (breast[v] ?? 0) > 0 || hip || axilla ? 1 : 0;
  });
  const [kept] = MeshoptSimplifier.simplifyWithAttributes(
    Uint32Array.from(moving),
    T.slice(0, 3 * count),
    3,
    new Float32Array(count),
    1,
    [0],
    lock,
    3 * CAGE_TRIANGLES,
    1,
    ["LockBorder", "Regularize"],
  );
  const id = new Map<number, number>();
  const tris = Uint32Array.from(kept, (v) => {
    if (!id.has(v)) id.set(v, id.size);
    return id.get(v) ?? 0;
  });
  const nodes = Uint32Array.from(id.keys());
  const edges = new Map<number, number>();
  for (let i = 0; i < tris.length; i++) {
    const a = tris[i] ?? 0;
    const b = tris[i - (i % 3) + ((i + 1) % 3)] ?? 0;
    const key = Math.min(a, b) * id.size + Math.max(a, b);
    edges.set(key, (edges.get(key) ?? 0) + 1);
  }
  const border = Uint8Array.from(nodes, (v) => ((soft[v] ?? 0) < 0.04 ? 1 : 0));
  for (const [key, uses] of edges) {
    if (uses !== 1) continue;
    border[Math.floor(key / id.size)] = 1;
    border[key % id.size] = 1;
  }

  const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cell = 0.03;
  const key = (p: Vec, by: Vec = [0, 0, 0]) =>
    p.map((x, k) => Math.floor(x / cell) + (by[k] ?? 0)).join();
  const grid = new Map<string, Set<number>>();
  const corners = (i: number) =>
    [0, 1, 2].map((k) => point(nodes[tris[i + k] ?? 0] ?? 0)) as [Vec, Vec, Vec];
  for (let i = 0; i < tris.length; i += 3) {
    const [A, B, C] = corners(i);
    for (let u = 0; u <= 4; u++) {
      for (let w = 0; u + w <= 4; w++) {
        const p = A.map(
          (x, k) => x + (u / 4) * ((B[k] ?? 0) - x) + (w / 4) * ((C[k] ?? 0) - x),
        ) as Vec;
        const at = key(p);
        grid.set(at, (grid.get(at) ?? new Set()).add(i));
      }
    }
  }
  const list: number[] = [];
  const corner: number[] = [];
  const bary: number[] = [];
  for (let v = 0; v < count; v++) {
    if ((soft[v] ?? 0) <= 0.01) continue;
    const p = point(v);
    const normal: Vec = [normals[3 * v] ?? 0, normals[3 * v + 1] ?? 0, normals[3 * v + 2] ?? 0];
    let best = { distance: Infinity, i: -1, w: [1, 0, 0] };
    for (let c = 0; c < 27; c++) {
      const near = grid.get(
        key(p, [(c % 3) - 1, (Math.floor(c / 3) % 3) - 1, Math.floor(c / 9) - 1]),
      );
      for (const i of near ?? []) {
        const [A, B, C] = corners(i);
        const [e1, e2, d] = [sub(B, A), sub(C, A), sub(p, A)];
        const face: Vec = [
          e1[1] * e2[2] - e1[2] * e2[1],
          e1[2] * e2[0] - e1[0] * e2[2],
          e1[0] * e2[1] - e1[1] * e2[0],
        ];
        if (dot(face, normal) <= 0) continue;
        const [a11, a12, a22, b1, b2] = [
          dot(e1, e1),
          dot(e1, e2),
          dot(e2, e2),
          dot(e1, d),
          dot(e2, d),
        ];
        const det = a11 * a22 - a12 * a12;
        if (det <= 0) continue;
        const u = (a22 * b1 - a12 * b2) / det;
        const w = (a11 * b2 - a12 * b1) / det;
        const consider = (s: number, t: number) => {
          const distance =
            (d[0] - s * e1[0] - t * e2[0]) ** 2 +
            (d[1] - s * e1[1] - t * e2[1]) ** 2 +
            (d[2] - s * e1[2] - t * e2[2]) ** 2;
          if (distance < best.distance) best = { distance, i, w: [1 - s - t, s, t] };
        };
        if (u >= 0 && w >= 0 && u + w <= 1) {
          consider(u, w);
        } else {
          // Outside the triangle the closest point lies on an edge.
          // Clamping barycentric weights would slide it along a skew edge.
          const unit = (value: number) => Math.max(0, Math.min(1, value));
          consider(unit(b1 / a11), 0);
          consider(0, unit(b2 / a22));
          const t = unit((b2 - b1 + a11 - a12) / (a11 + a22 - 2 * a12));
          consider(1 - t, t);
        }
      }
    }
    if (best.i < 0) continue;
    list.push(v);
    corner.push(...tris.subarray(best.i, best.i + 3));
    bary.push(...best.w);
  }
  return {
    nodes,
    tris,
    border,
    soft: Uint32Array.from(list),
    corner: Uint32Array.from(corner),
    bary: Float32Array.from(bary),
  };
}

const none = new Uint32Array();
const bare = atOnce(
  readModel(
    readFile(
      pack({
        nodes: none,
        tris: none,
        border: new Uint8Array(),
        soft: none,
        corner: none,
        bary: new Float32Array(),
      }).buffer,
    ),
  ),
);
const anatomy = new Anatomy(bare);
const cage = await lay({
  model: bare,
  soft: anatomy.soft,
  breast: anatomy.breast,
  normals: anatomy.normals(template),
});
const file = pack(cage);
const zipped = gzipSync(file, { level: 9 });
await Bun.write(target, zipped);
console.log(
  `${(file.length / 1e6).toFixed(1)} MB, zipped ${(zipped.length / 1e6).toFixed(2)} MB; cage of ${cage.nodes.length} nodes, ${cage.tris.length / 3} triangles, ${cage.soft.length} vertices on it`,
);
