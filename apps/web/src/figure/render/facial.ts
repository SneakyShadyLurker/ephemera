import type * as THREE from "three/webgpu";
import { type N, tsl, type Uniform } from "./nodes.ts";

export interface FacialDrive {
  expression: Uniform<THREE.Vector3>;
  accents: Uniform<THREE.Vector4>;
  sides: Uniform<THREE.Vector2>;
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
    if (u > 26 && u < 36 && d > 124 && crease < 0.28) return 5;
    if (u > 19 && u < 43 && d > 122 && Math.min(crease, rim) < 0.68) return 4;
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
  if (h > 1527 && h < 1560 && Math.abs(u - (19 + (1560 - h) * 0.36)) < 3) return 3;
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
export function facialHeight(r: N, age: N, seed: N) {
  const { abs, exp, float, sin, smoothstep } = tsl;
  const u = abs(r.x).mul(1000).toVar();
  const h = r.y.mul(1000).toVar();
  const d = r.z.mul(1000).toVar();
  const sq = (n: N) => n.mul(n);
  const bell = (n: N, w: number) => exp(sq(n.div(w)).negate());
  const window = (n: N, a: number, b: number, w: number) =>
    smoothstep(a - w, a, n).mul(smoothstep(b + w, b, n));
  const result = float(0).toVar();
  // Let the relief cross the lips, chin and forehead without a step in the normals.
  const side = smoothstep(-0.015, 0.015, r.x).mul(2).sub(1);
  const asymmetry = side.mul(sin(seed.x)).mul(0.09).add(1);
  // Upper eyelid fold, lower tarsal ridge and the transition to the cheek.
  const along = u.sub(31);
  const arc = sq(along.div(15)).oneMinus().max(0).toVar();
  const crease = h.sub(1604.5).sub(arc.mul(7.9)).sub(along.mul(0.095));
  const rim = h.sub(1601.2).add(arc.mul(3.9)).sub(along.mul(0.08));
  const orbital = window(u, 19, 43, 6).mul(smoothstep(113, 123, d));
  result.addAssign(
    bell(crease, 0.89)
      .mul(-0.19)
      .add(bell(rim, 0.82).mul(0.12))
      .sub(bell(rim.add(3.7), 1.6).mul(age.mul(0.22).add(0.07)))
      .mul(orbital),
  );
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
    .sub(bell(u.sub(5), 3.3).mul(0.95));
  const lower = h.sub(1525).sub(sq(u).mul(0.015));
  const lip = bell(bow, 0.94)
    .mul(0.17)
    .add(bell(lower, 1.25).mul(0.135))
    .mul(smoothstep(23, 12, u))
    .mul(smoothstep(135, 144, d));
  result.addAssign(
    lip.add(
      bell(u.sub(4.4), 1.65)
        .mul(0.22)
        .sub(bell(u, 2.6).mul(0.14))
        .mul(bell(h.sub(1547), 5.2)),
    ),
  );
  // Nasolabial and mentolabial creases deepen with age.
  const fold = u.sub(19).add(h.sub(1560).mul(0.36));
  const depth = age.mul(0.33).add(0.085);
  result.subAssign(
    bell(fold, 1.75)
      .mul(bell(h.sub(1546), 17))
      .mul(depth),
  );
  result.subAssign(
    bell(h.sub(1510).add(sq(u).mul(0.008)), 2.35)
      .mul(bell(u, 17))
      .mul(0.24),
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
    const depth = sin(r.x.mul(114).add(seed.x).add(centre)).mul(0.041).add(0.087);
    result.subAssign(bell(line.sub(centre), FURROWS.width).mul(bell(u, 32)).mul(age).mul(depth));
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
  const occlusion = concha.mul(0.46).add(groove.mul(0.29)).mul(auricle);
  const jaw = bell(h.sub(1518), 9)
    .mul(bell(d.sub(53), 13))
    .mul(smoothstep(48, 57, u))
    .mul(0.23);
  return { height: face.add(ear).add(jaw).mul(asymmetry).mul(0.001), occlusion };
}

/** Expression-only displacement in metres. All fixed relief is cached. */
export function expressionHeight(r: N, action: N): N {
  const { abs, exp, smoothstep } = tsl;
  const u = abs(r.x).mul(1000),
    h = r.y.mul(1000);
  const bell = (a: N, width: number) => exp(a.mul(a).div(-width * width));
  const fold = u.sub(19).add(h.sub(1560).mul(0.36));
  const smile = bell(fold, 1.75)
    .mul(bell(h.sub(1546), 17))
    .mul(action.x)
    .mul(0.00034);
  const lift = bell(u.sub(5.5), 1.7)
    .mul(bell(h.sub(1626), 10))
    .mul(action.y)
    .mul(0.000105);
  return smile
    .add(lift)
    .mul(smoothstep(0.106, 0.122, r.z))
    .negate();
}
