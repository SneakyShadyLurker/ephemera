import { type BodyModel, clamp } from "./model.ts";

/** Neutral GNM Head identity in the shared vertex order. The worker keeps
 * the image points, camera and expression out of the rendering path. */
export interface DensePortrait {
  kind: "gnm";
  /** Correspondences used to centre and scale the neutral surface. */
  local: Uint16Array;
  /** Metres from the shared template, xyz per head vertex. */
  offsets: Float32Array;
  /** 0 outside the common surface to 255 above the jaw. */
  seam: Uint8Array;
}

export function prepareDense(model: BodyModel, input: DensePortrait): DensePortrait {
  const { local, offsets, seam } = input;
  const n = model.facial.vertices.length;
  if (
    !(local instanceof Uint16Array) ||
    !(offsets instanceof Float32Array) ||
    !(seam instanceof Uint8Array) ||
    local.length !== 383 ||
    new Set(local).size !== local.length ||
    local.some((v) => v >= model.facial.lining.length) ||
    seam.length !== n ||
    offsets.length !== 3 * n ||
    !offsets.every((x) => Number.isFinite(x) && Math.abs(x) < 0.2)
  )
    throw new RangeError("Invalid GNM head surface");
  return { kind: "gnm", local: local.slice(), offsets: offsets.slice(), seam: seam.slice() };
}

/** The standing body keeps the head upright. Align the neutral fitted head
 * to it with a single scale and translation, preserving facial proportions.
 * Anchoring on the whole face avoids sliding the jaw when the nose moves.
 * The existing portrait pass then blends into the scalp and limits motion. */
export function registerHead(model: BodyModel, skin: Float32Array, head: DensePortrait) {
  const { vertices } = model.facial;
  const { local, offsets, seam } = head;
  const bodyCentre = new Float64Array(3),
    headCentre = new Float64Array(3);
  for (const u of local)
    for (let c = 0; c < 3; c++) {
      const t = 3 * vertices[u]! + c;
      bodyCentre[c]! += skin[t]! / local.length;
      headCentre[c]! += (model.template[t]! + offsets[3 * u + c]!) / local.length;
    }
  let cross = 0,
    norm = 0;
  for (const u of local)
    for (let c = 0; c < 3; c++) {
      const t = 3 * vertices[u]! + c;
      const x = model.template[t]! + offsets[3 * u + c]! - headCentre[c]!;
      cross += x * (skin[t]! - bodyCentre[c]!);
      norm += x * x;
    }
  if (!(norm > 1e-8 && cross > 0)) throw new RangeError("Degenerate GNM head");
  const scale = clamp(cross / norm, 0.92, 1.08);
  const delta = new Float32Array(offsets.length);
  for (let u = 0; u < vertices.length; u++) {
    if (!seam[u]) continue;
    for (let c = 0; c < 3; c++) {
      const i = 3 * u + c,
        t = 3 * vertices[u]! + c;
      const target = (model.template[t]! + offsets[i]! - headCentre[c]!) * scale + bodyCentre[c]!;
      delta[i] = ((target - skin[t]!) * seam[u]!) / 255;
    }
  }
  return delta;
}
