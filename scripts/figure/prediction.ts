/**
 * Rebuild the on-device portrait models. Run from the repository root with
 * bun scripts/figure/prediction.ts facial.npz. Downloads only the pinned public data
 * below. Normal builds and the application never contact these hosts.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile as readBytes, writeFile as save } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { LIDS, readModel, smooth } from "../../apps/web/src/figure/body/model.ts";
import { earlier, readFile, squeeze, writeFile } from "../../apps/web/src/figure/body/packing.ts";
import { atOnce } from "../../apps/web/src/figure/body/work.ts";
import { FIGURE_PORTRAIT_COEFFICIENTS } from "../../packages/core/src/figure/profile.ts";
import { readNpz } from "./npz.ts";

const channels = readNpz(await Bun.file(process.argv[2] ?? "facial.npz").bytes());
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

// The exact, unquantised correspondence from facial.py also gives
// reliable GLR points around the outline beyond the central face mask.
const shared = channels.get("headMapping");
const identity = channels.get("headIdentity");
const expressions = channels.get("headExpressions");
if (
  !(shared instanceof Int32Array) ||
  shared.length !== vertices.length ||
  shared.filter((i) => i >= 0).length !== 10891 ||
  shared.subarray(skin).includes(-1) ||
  !(identity instanceof Float32Array) ||
  identity.length !== 3 * vertices.length * FIGURE_PORTRAIT_COEFFICIENTS ||
  !(expressions instanceof Float32Array) ||
  expressions.length !== 3 * vertices.length * 48
)
  throw new Error("Incompatible Head and Body topology");
const extra: number[] = [];
const iris: number[] = [];
const fitLocal = [...local];
for (let i = 0; i < face.length; i++) {
  if (face[i] === "1") continue;
  for (let k = 0; k < vertices.length; k++) {
    if (coordinate(shared, k) < 0) continue;
    const v = coordinate(vertices, k);
    let distance = 0;
    for (const [a, shift] of offset.entries())
      distance += (coordinate(template, 3 * v + a) - coordinate(tpl, 3 * i + a) - shift) ** 2;
    if (distance >= 1e-10) continue;
    if (k >= skin) iris.push(i);
    else {
      extra.push(i);
      fitLocal.push(k);
    }
    break;
  }
}
if (extra.length !== 151 || new Set(fitLocal).size !== fitLocal.length || iris.length !== 16)
  throw new Error("Unexpected GLR outline or iris layout");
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
const identityStep = 2e-6;
const before = earlier([Uint32Array.from(quads)], vertices.length);
const mean = new Float32Array(3 * fitLocal.length);
const expression = new Float32Array(48 * mean.length);
for (const [i, u] of fitLocal.entries())
  for (let c = 0; c < 3; c++) {
    const t = 3 * coordinate(vertices, u) + c,
      dst = 3 * i + c;
    mean[dst] =
      1000 *
      (coordinate(template, t) + LIDS * stock.closed.step * coordinate(stock.closed.values, t));
    for (let k = 0; k < 48; k++)
      expression[48 * dst + k] = 1000 * coordinate(expressions, 3 * (k * vertices.length + u) + c);
  }

const headBasis = writeFile(
  {
    steps: { identity: identityStep },
    counts: { directions: FIGURE_PORTRAIT_COEFFICIENTS },
    regions: [],
    joints: [],
  },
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
    outline: Uint16Array.from(extra),
    iris: Uint16Array.from(iris),
    fitLocal: Uint16Array.from(fitLocal),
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
