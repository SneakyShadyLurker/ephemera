import { FACE_TRAITS, type FigureSpec, faceValues, isFaceShape } from "@ephemera/core";
import type * as THREE from "three/webgpu";
import { facialAge } from "../body/age.ts";
import { type BodyModel, clamp, LIDS } from "../body/model.ts";
import type { Eyes } from "./eyes.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";

const FOLD = { shallow: 0.21, steep: 0.55, bend: 0.006 } as const;

export interface FacialDrive {
  expression: Uniform<THREE.Vector3>;
  accents: Uniform<THREE.Vector4>;
  sides: Uniform<THREE.Vector2>;
}

export interface FacialForm {
  eyes: Eyes;
  eyelids: Uniform<THREE.Vector4>;
  cheeks: Uniform<THREE.Vector4>;
  mouth: Uniform<THREE.Vector4>;
  maturity: Uniform<THREE.Vector4>;
}

/** Compare each side of the final resting face to its template. All
 * distances are in mm at the same outer canthus span. The fine detail
 * follows the resulting form even on a portrait or after a slider edit. */
export function fitFacialForm(
  form: FacialForm,
  model: BodyModel,
  skin: Float32Array,
  spec: FigureSpec,
  portrait: boolean,
) {
  const { vertices, landmarkIndices, landmarkWeights } = model.facial;
  const mark = (n: number, axis: number, rest: boolean) => {
    let value = 0;
    for (let i = 3 * n; i < 3 * n + 3; i++) {
      const v = vertices[landmarkIndices[i]!]!;
      value += landmarkWeights[i]! * (rest ? model.template[3 * v + axis]! : skin[4 * v + axis]!);
    }
    return value;
  };
  const span = (rest: boolean) => Math.abs(mark(45, 0, rest) - mark(36, 0, rest));
  const scale = span(true) / Math.max(0.055, span(false));
  const difference = (a: number, b: number, axis: number) =>
    1000 *
    (scale * (mark(a, axis, false) - mark(b, axis, false)) -
      (mark(a, axis, true) - mark(b, axis, true)));
  const f = faceValues(spec);
  const { youth, fine, deep, descent } = facialAge(spec.age, spec.seed);
  let hood = 0;
  if (portrait) {
    // The fitted mesh already contains the sitter's anatomy at the
    // reference age. Shape controls are shifts around that surface.
    for (const key of FACE_TRAITS) if (isFaceShape(key)) f[key] = spec.faceLocks?.[key] ?? 0;
    f.lidCrease += spec.portraitLidCrease ?? 0;
    // Signed lid edits shift the sculpt and crease, leaving the age delta intact.
    if (spec.portraitAge !== undefined)
      hood = Math.max(0, descent - facialAge(spec.portraitAge, spec.seed).descent);
  } else if (spec.faceModel === 2 && spec.face.hooding === undefined) {
    hood = descent * clamp(1 + 0.18 * f.hooding, 0.5, 1.4);
  }
  form.maturity.value.set(youth, fine, deep, hood);
  const eye = (first: number, brow: number, side: number) => {
    const opening =
      (difference(first + 1, first + 5, 1) + difference(first + 2, first + 4, 1)) * 0.5;
    const orbit = difference(brow, first + 1, 2);
    return [
      clamp(
        0.56 * f.lidCrease -
          0.42 * f.hooding +
          0.2 * opening +
          0.19 * side * f.lidBalance -
          0.6 * deep,
        -1.85,
        1.9,
      ),
      clamp(1 + 0.13 * orbit + 0.17 * f.lidCrease - 0.2 * f.hooding + 0.28 * fine, 0.22, 1.85),
    ] as const;
  };
  form.eyelids.value.set(...eye(36, 19, -1), ...eye(42, 24, 1));
  const cheek = (wing: number, corner: number, side: number) =>
    [
      clamp(0.36 + 0.028 * side * difference(corner, wing, 0), FOLD.shallow, FOLD.steep),
      clamp(1 + 0.065 * difference(wing, corner, 2) + 0.11 * f.cheekFullness, 0.6, 1.58),
    ] as const;
  form.cheeks.value.set(...cheek(31, 48, -1), ...cheek(35, 54, 1));
  form.mouth.value.set(
    clamp(0.34 * difference(51, 57, 1) + 0.29 * f.cupidsBow, -1.3, 1.3),
    clamp(1 + 0.12 * difference(51, 33, 2) + 0.11 * f.philtrumDepth, 0.54, 1.58),
    clamp(1 + 0.1 * difference(57, 8, 2) + 0.13 * f.chinProjection, 0.5, 1.65),
    clamp(1 + 0.13 * f.lowerLid + 0.14 * f.underEye, 0.52, 1.62),
  );
}

function cheekFold(u: N, h: N, slope: N) {
  const down = h.sub(1560);
  const bend = h.sub(1547);
  return u.sub(19).add(down.mul(slope)).add(bend.mul(bend).mul(FOLD.bend));
}

/** Same seven actions for the skin and attached beard. */
export function facialOffset(data: N, at: N, { expression, accents, sides }: FacialDrive) {
  const first = data.element(at);
  return first.xyz
    .mul(expression.x.add(first.w.mul(sides.x)))
    .add(data.element(at.add(1)).xyz.mul(expression.y.add(first.w.mul(sides.y))))
    .add(data.element(at.add(2)).xyz.mul(expression.z))
    .add(data.element(at.add(3)).xyz.mul(accents.x))
    .add(data.element(at.add(4)).xyz.mul(accents.y))
    .add(data.element(at.add(5)).xyz.mul(accents.z))
    .add(data.element(at.add(6)).xyz.mul(accents.w));
}

// Millimetres. One shared mesh has to cover the full range of seeded bends.
const FURROWS = { centres: [1636, 1644, 1652], width: 1.2, arc: 0.86, ripple: 0.29 } as const;

/** Distance tests use millimetres on the common GNM template, before identity or pose. */
export function facialLevel(x: number, y: number, z: number): number {
  if (y < 1.475 || y > 1.662 || z < 0.008) return 2;
  const u = Math.abs(x * 1000);
  const h = y * 1000;
  const d = z * 1000;
  if (d < 85) {
    // Helix, conchal bowl, lobe and mandibular angle.
    if (u > 73 && h > 1544 && h < 1603 && d > 14 && d < 49) {
      if (u > 79 && d < 24 && h > 1570 && h < 1596) return 4;
      if (d < 24 || (d > 28 && d < 38) || h < 1555) return 3;
    }
    return h > 1509 && h < 1528 && u > 52 && d > 44 && d < 63 ? 3 : 2;
  }
  if (h > 1592 && h < 1616 && u > 12 && u < 51 && d > 115) {
    // The upper orbital fold and fine tear-line just outside the lid margin.
    const arc = Math.max(0, 1 - ((u - 31) / 15) ** 2);
    const crease = Math.abs(h - (1604.5 + 7.9 * arc + 0.095 * (u - 31)));
    const rim = Math.abs(h - (1601.2 - 3.9 * arc + 0.08 * (u - 31)));
    if (u > 26 && u < 36 && d > 124 && crease < 0.36) return 5;
    if (u > 19 && u < 43 && d > 122 && (crease < 0.68 + 1.18 * arc || rim < 0.68)) return 4;
    if (Math.min(crease, rim) < 1.8 || (u < 24 && u > 18 && Math.abs(h - 1602) < 3)) return 3;
  }
  if (h > 1551 && h < 1580 && d > 133 && u < 23) {
    const ala = Math.abs(u - (18.7 - 0.04 * (h - 1564) ** 2));
    if (ala < 0.25 && h > 1561 && h < 1568) return 5;
    if (ala < 0.85 && h > 1559 && h < 1571) return 4;
    if (ala < 2.1 || (u > 4 && u < 13 && h > 1560 && h < 1564 && d > 149)) return 3;
  }
  if (h > 1522 && h < 1555 && d > 131 && u < 26) {
    const rim = Math.min(
      Math.abs(h - (1541.4 - 0.014 * u * u)),
      Math.abs(h - (1525 + 0.015 * u * u)),
    );
    if (d > 144 && u < 9 && rim < 0.36) return 5;
    if (d > 140 && rim < 1.25) return 4;
    if (rim < 2.3 || (h > 1539 && u < 6) || (u > 19 && Math.abs(h - 1533) < 3)) return 3;
  }
  // Cover the range of fitted curves on the shared, pre-identity mesh.
  if (h > 1510 && h < 1563) {
    const run = 1560 - h;
    const centre = 19 - FOLD.bend * (h - 1547) ** 2 + run * (FOLD.shallow + FOLD.steep) * 0.5;
    const radius = 3.2 + Math.abs(run) * (FOLD.steep - FOLD.shallow) * 0.5;
    if (h > 1518 && Math.abs(u - centre) < radius) return 3;
    if (h < 1540 && Math.abs(u - 24 - 0.17 * (1533 - h)) < 4.2) return 3;
  }
  if (h > 1590 && h < 1611 && u > 43 && u < 60 && d > 104) return 3;
  if (d > 137 && h > 1578 && h < 1605 && u < 7) return 3;
  if (h > 1560 && h < 1591 && Math.abs(u - 41 - 0.42 * (h - 1570)) < 6) return 3;
  if (h > 1505 && h < 1514 && u < 22 && d > 130) return 3;
  if (h > 1620 && h < 1640 && u < 13 && d > 121) return 3;
  if (h > 1630 && u < 39) {
    const line = h + u * u * 0.001;
    for (const centre of FURROWS.centres)
      if (Math.abs(line - centre) <= FURROWS.width + FURROWS.arc + FURROWS.ripple) return 3;
  }
  return 2;
}

/** A common material coordinate for the surface grooves and their fine
 * shading. The asymmetric bends fade out before the eyebrows. */
export function foreheadY(r: N, seed: N): N {
  const { sin, smoothstep } = tsl;
  const band = smoothstep(1.619, 1.634, r.y).mul(smoothstep(1.68, 1.66, r.y));
  const arc = sin(r.x.mul(81).add(seed.y).add(r.y.mul(103))).mul(FURROWS.arc / 1000);
  const ripple = sin(r.x.mul(223).add(seed.z).sub(r.y.mul(147))).mul(FURROWS.ripple / 1000);
  return r.y.add(band.mul(arc.add(ripple)));
}

/** Signed relief on the refined surface and the extra occlusion of its
 * smallest folds. Widths and amplitudes in mm, output in metres. */
export function facialHeight(r: N, age: N, seed: N, form: FacialForm) {
  const { abs, exp, float, sin, smoothstep } = tsl;
  const u = abs(r.x).mul(1000).toVar();
  const h = r.y.mul(1000).toVar();
  const d = r.z.mul(1000).toVar();
  const sq = (n: N) => n.mul(n);
  const bell = (n: N, w: number) => exp(sq(n.div(w)).negate());
  const window = (n: N, a: number, b: number, w: number) =>
    smoothstep(a - w, a, n).mul(smoothstep(b + w, b, n));
  const result = float(0).toVar();
  const shadow = float(0).toVar();
  const { eyelids, cheeks, mouth, maturity } = form;
  const left = r.x.greaterThan(0);
  const lid = left.select(eyelids.zw, eyelids.xy).toVar();
  const cheek = left.select(cheeks.zw, cheeks.xy).toVar();
  const fine = maturity.y,
    deep = maturity.z;
  // Let the relief cross the lips, chin and forehead without a step in the normals.
  const side = smoothstep(-0.015, 0.015, r.x).mul(2).sub(1);
  const asymmetry = side.mul(sin(seed.x)).mul(0.09).add(1);
  // Upper eyelid fold, lower tarsal ridge and the transition to the cheek.
  const along = u.sub(31);
  const arc = sq(along.div(15)).oneMinus().max(0).toVar();
  const crease = h
    .sub(1604.5)
    .sub(arc.mul(lid.x.add(7.9)))
    .sub(along.mul(0.095));
  const rim = h.sub(1601.2).add(arc.mul(3.9)).sub(along.mul(0.08));
  const orbital = window(u, 19, 43, 6).mul(smoothstep(113, 123, d));
  const lidLine = bell(crease, 0.86).mul(lid.y);
  const trough = rim.add(3.9).sub(along.mul(0.12));
  const bag = bell(trough.sub(2.1), 2.1).mul(mouth.w);
  result.addAssign(
    lidLine
      .mul(-0.29)
      .add(bell(crease.sub(1.7), 1.25).mul(deep.mul(0.17).add(0.13)))
      .add(bell(rim, 0.82).mul(0.14))
      .add(bag.mul(fine.mul(0.29).add(deep.mul(0.27))))
      .sub(bell(trough, 1.55).mul(age.mul(0.29).add(deep.mul(0.23)).add(0.065)))
      .mul(orbital),
  );
  shadow.addAssign(lidLine.mul(0.23).add(bell(trough, 1.6).mul(fine).mul(0.14)).mul(orbital));
  // Fine, tapered canthal creases fan out from the outer corner.
  const run = u.sub(43);
  const fan = window(u, 42, 60, 6).mul(fine.mul(0.05).add(deep.mul(0.18)));
  for (const slope of [-0.56, -0.23, 0.24]) {
    const line = h
      .sub(1603)
      .sub(run.add(4).mul(slope))
      .add(sin(run.mul(0.39).add(seed.z)).mul(0.42));
    const cut = bell(line, 0.78).mul(fan);
    result.subAssign(cut);
    shadow.addAssign(cut.mul(0.62));
  }
  // Alar groove, philtral columns, upper and lower vermilion roll.
  const ala = u.sub(18.7).add(sq(h.sub(1564)).mul(0.04));
  result.subAssign(
    bell(ala, 1.32)
      .mul(window(h, 1559, 1569, 5))
      .mul(0.32),
  );
  const bow = h
    .sub(1541.4)
    .add(sq(u).mul(0.014))
    .sub(bell(u.sub(5), 3.3).mul(mouth.x.mul(0.42).add(1.15)));
  const lower = h.sub(1525).sub(sq(u).mul(0.015));
  const lip = bell(bow, 0.94)
    .mul(mouth.y.mul(0.23))
    .add(bell(lower, 1.25).mul(mouth.x.mul(0.045).add(0.19)))
    .mul(smoothstep(23, 12, u))
    .mul(smoothstep(135, 144, d));
  result.addAssign(
    lip.add(
      bell(u.sub(4.4), 1.65)
        .mul(mouth.y.mul(0.28))
        .sub(bell(u, 2.6).mul(0.14))
        .mul(bell(h.sub(1547), 5.2)),
    ),
  );
  // Nasolabial and mentolabial creases deepen with age.
  const fold = cheekFold(u, h, cheek.x);
  const depth = age.mul(0.255).add(deep.mul(0.26)).add(0.065).mul(cheek.y).min(0.7);
  const grooveAtMouth = bell(fold, 2.25)
    .mul(bell(h.sub(1546), 18))
    .mul(depth);
  result.subAssign(grooveAtMouth);
  result.addAssign(
    bell(fold.sub(3.8), 4.6)
      .mul(bell(h.sub(1548), 14))
      .mul(depth)
      .mul(0.31),
  );
  const corner = bell(u.sub(24).add(h.sub(1533).mul(0.17)), 2.5)
    .mul(bell(h.sub(1525), 10))
    .mul(deep);
  result.subAssign(corner.mul(0.24));
  shadow.addAssign(grooveAtMouth.mul(0.11).add(corner.mul(0.07)));
  result.subAssign(
    bell(h.sub(1510).add(sq(u).mul(0.008)), 2.35)
      .mul(bell(u, 17))
      .mul(mouth.z.mul(0.26).add(deep.mul(0.18))),
  );
  result.subAssign(
    bell(u.sub(5.5), 1.7)
      .mul(bell(h.sub(1626), 10))
      .mul(age.mul(0.18)),
  );
  // Malar eminence, nasal bridge and subtle horizontal forehead furrows.
  result.addAssign(
    bell(u.sub(42), 14)
      .mul(bell(h.sub(1573), 12))
      .mul(0.23),
  );
  result.subAssign(
    bell(u.sub(6.7), 2.6)
      .mul(bell(h.sub(1592), 10))
      .mul(0.098),
  );
  const line = foreheadY(r, seed).mul(1000).add(sq(u).mul(0.001));
  for (const centre of FURROWS.centres) {
    const depth = sin(r.x.mul(114).add(seed.x).add(centre)).mul(0.34).add(0.92);
    const furrow = bell(line.sub(centre), FURROWS.width)
      .mul(bell(u, 36))
      .mul(fine.mul(0.1).add(deep.mul(0.23)))
      .mul(depth);
    result.subAssign(furrow);
    shadow.addAssign(furrow.mul(0.48));
  }
  const face = result.mul(smoothstep(94, 122, d));
  // The antihelix forks around the triangular fossa. Its outer branch
  // parallels the helix, with a narrow groove between the two rims.
  const outer = d.sub(18).sub(sq(h.sub(1580)).mul(0.014));
  const inner = d.sub(25.4).add(h.sub(1576).mul(0.17));
  const helix = bell(outer, 2.65).mul(0.53);
  const groove = bell(outer.sub(3.9), 1.64).mul(window(h, 1569, 1590, 5));
  const fork = bell(inner.sub(h.sub(1580).mul(0.87)), 2.3).mul(bell(h.sub(1586), 6.8));
  const ridge = bell(inner, 2.38)
    .mul(window(h, 1567, 1589, 7))
    .add(fork.mul(0.87));
  const concha = bell(d.sub(33), 5.4)
    .mul(bell(h.sub(1573), 9))
    .toVar();
  const tragus = bell(d.sub(42), 2.9).mul(bell(h.sub(1571), 4.1));
  const lobe = bell(d.sub(38), 6)
    .mul(bell(h.sub(1550), 6))
    .mul(0.23);
  const auricle = window(h, 1547, 1597, 6)
    .mul(smoothstep(68, 76, u))
    .mul(window(d, 18, 42, 6));
  const ear = helix
    .add(ridge.mul(0.62))
    .sub(groove.mul(0.46))
    .mul(smoothstep(76, 84, u))
    .sub(concha.mul(0.77))
    .add(tragus.mul(0.61))
    .add(lobe)
    .mul(auricle);
  const occlusion = concha
    .mul(0.46)
    .add(groove.mul(0.29))
    .mul(auricle)
    .add(shadow.mul(smoothstep(94, 122, d)))
    .clamp(0, 0.65);
  const jaw = bell(h.sub(1518), 9)
    .mul(bell(d.sub(53), 13))
    .mul(smoothstep(48, 57, u))
    .mul(0.23);
  return { height: face.add(ear).add(jaw).mul(asymmetry).mul(0.001), occlusion };
}

/** Expression-only displacement in metres. All fixed relief is cached. */
export function expressionHeight(r: N, action: N, form: FacialForm): N {
  const { abs, exp, smoothstep } = tsl;
  const u = abs(r.x).mul(1000),
    h = r.y.mul(1000);
  const bell = (a: N, width: number) => exp(a.mul(a).div(-width * width));
  const cheek = r.x.greaterThan(0).select(form.cheeks.zw, form.cheeks.xy);
  const fold = cheekFold(u, h, cheek.x);
  const smile = bell(fold, 2.15)
    .mul(bell(h.sub(1546), 17))
    .mul(action.x)
    .mul(cheek.y)
    .mul(0.00034);
  const lift = bell(u.sub(5.5), 1.7)
    .mul(bell(h.sub(1626), 10))
    .mul(action.y)
    .mul(0.000105);
  // Relax the lateral hood as the lid closes or looks down. Only the
  // gathered tissue moves. Keep a clear strip above the lash margin.
  const pose = r.x.greaterThan(0).select(form.eyes.left.pose, form.eyes.right.pose);
  const release = smoothstep(0, 0.68, pose.x.sub(LIDS).sub(pose.y.mul(110)));
  const hood = bell(u.sub(44), 9)
    .mul(bell(h.sub(1612.5), 4.6))
    .mul(smoothstep(1609.5, 1612, h))
    .mul(smoothstep(34, 40, u))
    .mul(form.maturity.w)
    .mul(release.mul(0.85).oneMinus())
    .mul(0.00072);
  return smile
    .add(lift)
    .sub(hood)
    .mul(smoothstep(0.106, 0.122, r.z))
    .negate();
}
