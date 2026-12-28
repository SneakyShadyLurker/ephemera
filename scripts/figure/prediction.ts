/**
 * Rebuild the on-device portrait models. Run from the repository root with
 * bun scripts/figure/prediction.ts. Downloads only the pinned public data
 * below. Normal builds and the application never contact these hosts.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile as readBytes, writeFile as save } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { LIDS, readModel, smooth } from "../../apps/web/src/figure/body/model.ts";
import { earlier, readFile, squeeze, writeFile } from "../../apps/web/src/figure/body/packing.ts";
import { atOnce } from "../../apps/web/src/figure/body/work.ts";

const assets = "apps/web/src/figure/assets";
const source =
  "https://raw.githubusercontent.com/super3/photohuman/fdcc34f76512f52f04f68a2f833ccf0905864f4a";
const segmenter =
  "https://huggingface.co/senty-au/selfie_multiclass_256x256-ONNX/resolve/6db8421a7150ac20558f2c24675078eb3a1a04d0/onnx/model.onnx";
const runtime = "https://raw.githubusercontent.com/microsoft/onnxruntime/v1.31.1";

async function verified(url: string, digest: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (createHash("sha256").update(data).digest("hex") !== digest)
    throw new Error(`Unexpected bytes for ${url}`);
  return data;
}

const photo = (file: string, hash: string) => verified(`${source}/assets/photo/${file}`, hash);
const detector = await photo(
  "faces.onnx",
  "a2c42950ec5181659f722d145bd8e21144a01f2601842d813cf47c7857c4717c",
);
const graph = await photo(
  "glr.onnx",
  "f231f5c913b1a6fe2ee305f60aee9eb7db8ee1555eda8ce86d3dee94c02ce6df",
);
const weights = await photo(
  "glr.bin",
  "b74dbcfe3008c7a1c14eee6fe17fa351e987c1e889e2dac4803cf0de33607203",
);
const layout = await photo(
  "glr.json",
  "4be49ce9d32440799b3538e252be87d8ec637c1805ba67f9b8e2592a2ebaa868",
);
const points = await photo(
  "points.json",
  "eea52895da42c51d72e3bbd06daa6b9f07f5a8ddfd5ba37279a633d84cb132ac",
);
const parts = await verified(
  segmenter,
  "35ec1ecd9ee7f85073c99c00020b7f6751b69506eeacf683bc8665f6117f85b0",
);

// Head v4 and the shipped Body share vertices, with a different origin.
// points.json rounds to 10 micrometres. Accept only unique matches within
// that tolerance, never a nearest approximation across separate surfaces.
const { tpl, face, mirror } = JSON.parse(new TextDecoder().decode(points)) as {
  tpl: number[];
  face: string;
  mirror: number[];
};
const body = readFile(Uint8Array.from(gunzipSync(await readBytes(`${assets}/body.gnm`))).buffer);
const template = body.part("template", "Float32Array");
const vertices = body.part("faceVertices", "Uint32Array");
const skin = body.part("lining", "Uint8Array").length;
const offset = [0.00023991, 1.30123964, 0.01363547] as const;
function coordinate(array: ArrayLike<number>, index: number) {
  const value = array[index];
  if (value === undefined || !Number.isFinite(value)) throw new Error("Missing GNM coordinate");
  return value;
}
const marks: number[] = [];
const local: number[] = [];
for (let i = 0; i < face.length; i++) {
  if (face[i] !== "1") continue;
  const matches: number[] = [];
  for (let k = 0; k < skin; k++) {
    const v = coordinate(vertices, k);
    let d2 = 0;
    for (const [a, shift] of offset.entries())
      d2 += (coordinate(template, 3 * v + a) - coordinate(tpl, 3 * i + a) - shift) ** 2;
    if (d2 < 1e-10) matches.push(k);
  }
  const [match] = matches;
  if (matches.length !== 1 || match === undefined)
    throw new Error(`No unique Body vertex for GLR point ${i}`);
  marks.push(i);
  local.push(match);
}
if (
  face.length !== 729 ||
  marks.length !== 383 ||
  new Set(local).size !== marks.length ||
  mirror.length !== face.length
)
  throw new Error("Unexpected GNM landmark topology");

// Re-index GNM Head v4's first 100 identity directions. The Body model's
// face-only directions omit some of the strongest variations in head shape.
// Bind by neutral position, never by assuming Body and Head vertex order.
const descriptor = await photo(
  "gnm.json",
  "0c70fdd3d1a14648e36682449812249db332eb393fad01d8fcdd36d628647de5",
);
const sourceHead = await photo(
  "gnm.bin",
  "471e7ec3fef7baaf6f70037cd0c38796347d3d74f1d1c5c87246ba787ddd06fd",
);
const { nHead, arrays } = JSON.parse(new TextDecoder().decode(descriptor)) as {
  nHead: number;
  arrays: Record<string, { off: number; shape: number[]; scale?: number }>;
};
function headPart<T extends Int8Array | Int16Array | Uint16Array | Float32Array>(
  name: string,
  View: new (buffer: ArrayBufferLike, offset: number, length: number) => T,
): T {
  const part = arrays[name];
  if (!part) throw new Error(`Missing GNM Head array ${name}`);
  return new View(
    sourceHead.buffer,
    sourceHead.byteOffset + part.off,
    part.shape.reduce((a, b) => a * b, 1),
  );
}
const coords = headPart("tpl", Int16Array);
const step = arrays.tpl?.scale;
if (!step || coords.length !== 3 * nHead) throw new Error("Missing neutral Head template");
const neutral = Float32Array.from(coords, (v) => v * step);
const shared = new Int32Array(vertices.length).fill(-1);
for (const [i, v] of vertices.entries()) {
  const x = coordinate(template, 3 * v) - offset[0];
  const y = coordinate(template, 3 * v + 1) - offset[1];
  const z = coordinate(template, 3 * v + 2) - offset[2];
  // Quantisation of the full template is coarser than points.json.
  for (let t = 0; t < neutral.length; t += 3) {
    const u = x - coordinate(neutral, t);
    if (Math.abs(u) > 14e-6) continue;
    if (
      u * u + (y - coordinate(neutral, t + 1)) ** 2 + (z - coordinate(neutral, t + 2)) ** 2 >
      14e-6 ** 2
    )
      continue;
    if (shared[i] !== -1) throw new Error("Ambiguous Head vertex");
    shared[i] = t / 3;
  }
}
const lm = headPart("lm", Uint16Array);
if (
  shared.filter((i) => i >= 0).length !== 10891 ||
  shared.subarray(skin).includes(-1) ||
  marks.some((m, i) => shared[coordinate(local, i)] !== lm[m])
)
  throw new Error("Incompatible Head and Body topology");
const stock = atOnce(readModel(body));
const index = new Int32Array(stock.n).fill(-1);
vertices.forEach((v, i) => {
  index[v] = i;
});
const border = new Set<number>();
const quads: number[] = [];
for (const group of [stock.skinQuads, stock.eyeQuads]) {
  for (let t = 0; t < group.length; t += 4) {
    const quad = Array.from(group.subarray(t, t + 4), (v) => coordinate(index, v));
    if (quad.every((v) => v >= 0)) quads.push(...quad);
    const mapped = (v: number) => v >= 0 && coordinate(shared, v) >= 0;
    if (quad.some((v) => !mapped(v)))
      for (const v of quad) if (mapped(v)) border.add(coordinate(vertices, v));
  }
}
// Fade to zero at the edge under the jaw. All positions, including the
// eyelids and both eyeballs, use a single scale in the final registration.
const seam = Uint8Array.from(shared, (j, i) => {
  if (j < 0) return 0;
  const t = 3 * coordinate(vertices, i);
  let nearest = 0.022 ** 2;
  for (const v of border) {
    let d = 0;
    for (let k = 0; k < 3; k++)
      d += (coordinate(template, t + k) - coordinate(template, 3 * v + k)) ** 2;
    nearest = Math.min(nearest, d);
  }
  return Math.round(255 * smooth(0, 0.022, Math.sqrt(nearest)));
});
const wide = headPart("id16", Int16Array),
  fine = headPart("id8", Int8Array);
const scales = [...headPart("id16s", Float32Array), ...headPart("id8s", Float32Array)];
const identity = new Float32Array(100 * vertices.length * 3);
for (let k = 0; k < 100; k++) {
  const input = k < 12 ? wide : fine,
    start = 3 * nHead * (k < 12 ? k : k - 12);
  const scale = coordinate(scales, k);
  for (const [i, j] of shared.entries()) {
    if (j < 0) continue;
    for (let dim = 0; dim < 3; dim++)
      identity[3 * (k * vertices.length + i) + dim] =
        coordinate(input, start + 3 * j + dim) * scale;
  }
}
const identityStep = 2e-6;
const before = earlier([Uint32Array.from(quads)], vertices.length);
const mean = new Float32Array(3 * local.length),
  expression = new Float32Array(4 * mean.length);
for (const [i, u] of local.entries())
  for (let c = 0; c < 3; c++) {
    const t = 3 * coordinate(vertices, u) + c,
      dst = 3 * i + c;
    const closure = stock.closed.step * coordinate(stock.closed.values, t);
    mean[dst] = 1000 * (coordinate(template, t) + LIDS * closure);
    for (const [k, direction] of stock.facial.actions.entries())
      expression[4 * dst + k] = 1000 * coordinate(direction, t);
    expression[4 * dst + 3] = 450 * closure;
  }

const headBasis = writeFile(
  { steps: { identity: identityStep }, counts: { directions: 100 }, regions: [], joints: [] },
  {
    local: Uint16Array.from(local),
    seam,
    from: before.from.slice(),
    to: before.to.slice(),
    identity: squeeze(identity, vertices.length, identityStep, before),
  },
);
const model = writeFile(
  { steps: {}, counts: {}, regions: [], joints: [] },
  {
    detector,
    graph,
    weights,
    layout,
    marks: Uint16Array.from(marks),
    mirror: Uint16Array.from(mirror),
    mean,
    expression,
  },
);
await save(`${assets}/head.gnm`, gzipSync(headBasis, { level: 9 }));
await save(`${assets}/prediction.gnm`, gzipSync(model, { level: 9 }));
await save(`${assets}/parts.gnm`, gzipSync(parts, { level: 9 }));

const licences = "apps/web/public/licences";
await mkdir(licences, { recursive: true });
const notices = [
  [
    "GNM.txt",
    `${source}/docs/licenses/GNM.txt`,
    "ba12fffb7f905c67daa3e0d9656e8638d3a0d0eee70862ec17da7db429be19f0",
  ],
  [
    "PhotoHuman.txt",
    `${source}/LICENSE`,
    "c1b8f0fffafbd892e5f74a9a30341274bde922cbeb43a46a386653add0821257",
  ],
  [
    "ONNX-Runtime.txt",
    `${runtime}/LICENSE`,
    "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c",
  ],
  [
    "ONNX-ThirdPartyNotices.txt",
    `${runtime}/ThirdPartyNotices.txt`,
    "143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3",
  ],
] as const;
for (const [file, url, digest] of notices) {
  const text = new TextDecoder().decode(await verified(url, digest));
  await save(`${licences}/${file}`, `${text.replace(/[ \t]+$/gm, "").trimEnd()}\n`);
}
