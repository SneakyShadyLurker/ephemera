import { type FaceTrait, faceValues } from "@ephemera/core";
import { areaNormals, type BodyModel, clamp, inRegion, smooth } from "./model.ts";
import type { Person } from "./person.ts";

type Features = Pick<Person, "face" | "seed">;
const bell = (v: number) => Math.exp(-v * v);
const weight = (x: number, y: number) => Math.exp(-x * x - y * y);

/**
 * Smooth local fields in neutral template millimetres. Whole cross-sections
 * move together near the mouth and nostrils, including their inner linings.
 * A single bound on each displacement keeps combinations of extremes gentle.
 */
export function sculpt(
  model: BodyModel,
  person: Features,
  delta: Float32Array,
  only?: ReadonlySet<FaceTrait>,
) {
  const f = faceValues(person);
  if (only) for (const key of Object.keys(f) as FaceTrait[]) if (!only.has(key)) f[key] = 0;
  const {
    template,
    facial: { vertices, lining },
  } = model;
  const socket = inRegion(model, "eye_sockets");
  const nose = inRegion(model, "nose_region");
  const width = (v: number) => template[3 * v]! + delta[3 * v]!;
  // Measure the wings *after* identity and any stated width. Carving may
  // change cartilage and tip contour, but must not widen the nose.
  let lo = 0,
    hi = 0;
  for (const v of vertices)
    if (nose(v) && template[3 * v + 1]! < 1.57) {
      lo = Math.min(lo, width(v));
      hi = Math.max(hi, width(v));
    }
  for (let i = 0; i < lining.length; i++) {
    const v = vertices[i]!,
      t = 3 * v;
    const x = template[t]! * 1000 - 0.24,
      y = template[t + 1]! * 1000,
      z = template[t + 2]! * 1000;
    if (y < 1455 || y > 1720) continue;
    const a = Math.abs(x),
      sign = Math.sign(x);
    let dx = 0,
      dy = 0,
      dz = 0;
    const skull = smooth(1570, 1655, y) * smooth(1725, 1695, y);
    dx += x * 0.023 * f.skullWidth * skull;
    dz += (z - 38) * 0.022 * f.skullDepth * skull;
    dz -= f.foreheadSlope * 3.1 * weight((y - 1668) / 36, (z - 118) / 48);
    dx -= sign * f.hollowTemples * 1.7 * weight((y - 1622) / 30, (z - 72) / 27) * smooth(46, 66, a);
    const front = smooth(66, 115, z);
    const sx = dx,
      sz = dz;
    if (front > 0) {
      const orbit = weight((a - 31) / 19, (y - 1603) / 12);
      const inner = weight((a - 17) / 6, (y - 1602) / 7);
      const lid = weight((a - 31) / 15, (y - 1609) / 5);
      const fold = weight((a - 31) / 17, (y - 1613) / 4);
      const rim = weight((a - 32) / 16, (y - 1595) / 5);
      const eye = (a - 31) / 15;
      const aperture = bell((y - 1603) / 8);
      // The canthi slide along the globe. Preserve the spherical arc
      // rather than stretching an eye and its socket in screen space.
      const widen = (1.68 * f.eyeWidth + 0.76 * f.almond) * eye * orbit;
      dx += sign * (widen + 0.48 * f.innerFold * inner);
      dz += -0.58 * eye * widen + 0.63 * f.innerFold * inner;
      dy +=
        (sign * 0.5 * f.lidBalance - 0.48 * f.hooding) * lid +
        f.almond * (0.16 - 0.46 * eye * eye) * aperture * orbit;
      if (!socket(v)) {
        dz += f.hooding * (0.96 * fold - 0.22 * lid) + f.lowerLid * 0.61 * rim;
        dz += 0.59 * f.lidCrease * (fold - weight((a - 31) / 15, (y - 1617) / 3.3));
        dy += f.lidCrease * 0.62 * fold;
      }
      const cheek = weight((a - 43) / 22, (y - 1573) / 21);
      const dimple = weight((a - 31) / 4.3, (y - 1539) / 5.5);
      dy += f.malarHeight * 2.15 * cheek;
      dz += f.malarDepth * 1.65 * cheek - f.dimples * 0.78 * dimple;
      dy -= f.midfaceLength * 2.2 * weight(x / 55, (y - 1555) / 34);

      const bridge = weight(x / 9.5, (y - 1584) / 14);
      const root = weight(x / 10, (y - 1601) / 10);
      const tip = weight(x / 10, (y - 1569) / 9);
      const nasal = smooth(126, 149, z);
      const wing = weight((a - 14.6) / 5.7, (y - 1562) / 6.7);
      const rimN = weight((a - 9.2) / 5.3, (y - 1559) / 4.3);
      dz +=
        nasal * (1.36 * f.noseCurve * bridge + 1.85 * f.noseProjection * tip) -
        1.22 * f.noseRoot * root;
      dx +=
        f.noseBend * 1.65 * weight(x / 15, (y - 1574) / 16) * nasal +
        f.tipWidth * 0.255 * x * tip * nasal;
      dy += f.nostrilTilt * (1.05 * wing - 0.52 * rimN);
      dz += f.wingThickness * (0.78 * wing - 0.42 * rimN) + (only ? 0 : 0.34 * wing - 0.28 * rimN);
      // The distal wing stays pinned horizontally. The control affects
      // rim thickness and nasal depth, never the stated horizontal span.
      if (y < 1576 && a > 12 && z > 124)
        dx *= 1 - smooth(12, 19, a) * smooth(1576, 1568, y) * smooth(1546, 1556, y);

      const mouth = weight(x / 24, (y - 1533) / 14);
      const upper = weight(x / 18, (y - 1539) / 4.7);
      const lower = weight(x / 17, (y - 1527) / 4.9);
      const corners = weight((a - 23.7) / 10, (y - 1533) / 11);
      const bow = (bell((a - 4.9) / 3.4) - 0.73 * bell(x / 3.3)) * bell((y - 1541) / 4.9);
      const groove = (bell((a - 4.7) / 2.9) - bell(x / 3.7)) * bell((y - 1548) / 6.1);
      const lip = smooth(119, 139, z);
      dz +=
        lip *
        (f.lipProjection * 1.55 * mouth +
          0.88 * (f.upperLip * upper + f.lowerLip * lower) +
          0.5 * f.philtrumDepth * groove +
          0.26 * f.cupidsBow * bow);
      dy +=
        lip * (0.87 * f.cupidsBow * bow + 0.66 * (f.upperLip * upper - f.lowerLip * lower)) +
        corners * (1.43 * f.mouthCorners + 0.82 * sign * f.smileBalance) -
        1.25 * f.philtrumLength * mouth;
      const chin = weight(x / 25, (y - 1497) / 17);
      dy -= 1.85 * f.chinHeight * chin;
      dz -= f.chinCleft * 1.16 * weight(x / 4.6, (y - 1496) / 7);
      dy *= front;
      dz = sz + (dz - sz) * front;
      dx = sx + (dx - sx) * front;
    }
    const angle = weight((y - 1524) / 23, (z - 49) / 32) * smooth(25, 57, a);
    dx += sign * (1.75 * f.jawAngle + sign * 1.24 * f.jawBalance) * angle;
    dy -= 2.2 * f.ramus * angle;
    dz -= 1.67 * f.jawAngle * angle;
    const ear = smooth(61, 78, a) * weight((y - 1574) / 40, (z - 31) / 20);
    const lobe = weight((y - 1549) / 10, (z - 36) / 11) * smooth(61, 77, a);
    dy += 0.086 * (y - 1574) * f.earHeight * ear - 1.6 * f.earlobe * lobe;
    dx += sign * (1.85 * f.earProjection * ear - 1.32 * f.lobeAttachment * lobe);
    dz -= 0.11 * (y - 1574) * f.earTilt * ear;
    const gain = 0.001 / Math.sqrt(1 + (dx * dx + dy * dy + dz * dz) / 25);
    delta[t]! += gain * dx;
    delta[t + 1]! += gain * dy;
    delta[t + 2]! += gain * dz;
    if (nose(v) && y < 1570) delta[t] = clamp(width(v), lo, hi) - template[t]!;
  }
}

/** Amplify local changes of surface direction at two physical scales. The
 * rendered high-resolution mesh interpolates the resulting normal displacement.
 * No global sharpening pass, and no new work per frame. */
export function planeRelief(
  model: BodyModel,
  person: Features,
  skin: Float32Array,
  anchors: ReadonlySet<number>,
) {
  const { rings, vertices, lining } = model.facial;
  const { template } = model;
  const normals = areaNormals(skin, model.skinQuads, model.skinCount);
  const relief = new Float32Array(lining.length);
  const protectedSkin = inRegion(
    model,
    "eye_sockets",
    "upper_lip",
    "lower_lip",
    "mouth_sock",
    "ears",
  );
  const strength = 1 + 0.28 * faceValues(person).definition;
  for (let i = 0; i < rings.length; i += 17) {
    const j = rings[i]!,
      v = vertices[j]!,
      p = 3 * v;
    if (protectedSkin(v) || anchors.has(v) || lining[j]) continue;
    const x = Math.abs(template[p]! * 1000),
      y = template[p + 1]! * 1000,
      z = template[p + 2]! * 1000;
    const jaw = smooth(1478, 1498, y) * smooth(1558, 1525, y) * smooth(28, 66, z);
    const nose = weight(x / 19, (y - 1577) / 24) * smooth(114, 137, z);
    const cheek = weight((x - 46) / 24, (y - 1571) / 27) * smooth(58, 100, z);
    const exclude = Math.max(
      weight((x - 31) / 20, (y - 1603) / 10),
      weight(x / 28, (y - 1533) / 11),
    );
    const mask = Math.max(jaw, cheek, nose) * smooth(0.85, 0.12, exclude);
    if (mask < 0.01) continue;
    let edge = 0;
    for (let k = 1; k <= 16; k++) {
      const q = 3 * vertices[rings[i + k]!]!;
      const h =
        (skin[p]! - skin[q]!) * normals[p]! +
        (skin[p + 1]! - skin[q + 1]!) * normals[p + 1]! +
        (skin[p + 2]! - skin[q + 2]!) * normals[p + 2]!;
      edge += ((k <= 8 ? 0.43 : 0.15) * h) / 8;
    }
    // Preserve the alar span under the additional rendered relief too.
    const pin =
      1 -
      smooth(12, 18, x) *
        smooth(23, 19, x) *
        smooth(1576, 1568, y) *
        smooth(1547, 1555, y) *
        smooth(123, 135, z);
    relief[j] = 0.00068 * mask * pin * Math.tanh((edge * strength) / 0.00068);
  }
  return relief;
}
