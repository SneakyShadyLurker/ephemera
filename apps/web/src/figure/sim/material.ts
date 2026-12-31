import { breastVolumeFor, sideOf } from "@ephemera/core";
import { type Anatomy, axillaryFascia, CONTACT_EPSILON, type Mound } from "../body/anatomy.ts";
import type { ButtMorph } from "../body/glutes.ts";
import { type BodyModel, clamp, mix, smooth } from "../body/model.ts";
import type { Composition, Person } from "../body/person.ts";
import type { Tissue } from "./tissue.ts";

/** Stiffness per unit mass at full attachment (4 ms response). */
export const AXILLARY_TETHER = 250 ** 2;

/** Thickness of the layer that follows the ribs, in metres. */
export const breastRootDepth = (stress: number) => 0.02 * Math.cbrt(stress);

const average =
  (field: Float64Array, n: number) => (a: number, b: number, c: number, layer: number) => {
    const start = layer * n;
    return (field[start + a]! + field[start + b]! + field[start + c]!) / 3;
  };

/** Where the superficial fascia binds to bone, stiffen the same tissue
 * whose deep boundary loses its ability to slide. Template metres. */
export function midlineAttachment(ax: number, y: number, z: number): number {
  const sternum = smooth(1.08, 1.13, y) * smooth(1.37, 1.32, y) * smooth(0.04, 0.08, z);
  const sacrum = smooth(0.71, 0.77, y) * smooth(0.975, 0.93, y) * smooth(-0.02, -0.065, z);
  return smooth(0.04, 0.012, ax) * Math.max(sternum, sacrum);
}

/**
 * Material present in the standing scan, before local sculpting. Use the
 * same regional response to unload gravity and to put the weight back on.
 * The site ordering is qualitative (PMID 29942420). The multipliers and
 * transition lengths are estimates for this cage.
 */
export function passiveMaterial(
  model: BodyModel,
  belly: Float32Array,
  skin: Float32Array,
  wall: Float32Array,
  muscle: number,
  fat: number,
) {
  const {
    template: T,
    cage: { nodes },
    joints,
    jointNames,
  } = model;
  const n = nodes.length;
  const bulk = new Float64Array(2 * n);
  const dermis = new Float64Array(n);
  const damping = new Float32Array(n);
  const shoulder = 3 * jointNames.indexOf("left_arm");
  const elbow = 3 * jointNames.indexOf("left_elbow");
  const dx = joints[elbow]! - joints[shoulder]!;
  const dy = joints[elbow + 1]! - joints[shoulder + 1]!;
  const length = Math.hypot(dx, dy);
  for (let i = 0; i < n; i++) {
    const v = nodes[i]!;
    const p = 3 * v;
    const x = Math.abs(T[p]!);
    const y = T[p + 1]!;
    // Signed distance to the upper-arm axis in the template's coronal plane.
    const medial = ((x - joints[shoulder]!) * dy - (y - joints[shoulder + 1]!) * dx) / length;
    const arm = smooth(0.18, 0.225, x) * smooth(0.385, 0.325, x) * smooth(1.13, 1.2, y);
    const leg = smooth(0.83, 0.7, y);
    const compliant = Math.max(arm * smooth(-0.02, 0.035, medial), belly[v]!);
    const depth = Math.hypot(
      skin[p]! - wall[p]!,
      skin[p + 1]! - wall[p + 1]!,
      skin[p + 2]! - wall[p + 2]!,
    );
    const thick = smooth(0.005, 0.04, depth);
    // The muscle stays on the wall. Thin limb columns transmit its
    // support most strongly at the deep attachment. The outer fat slides.
    const support = (arm + leg) * (1 - 0.8 * thick) * (0.25 + 0.75 * muscle);
    bulk[i] = fat * (1 + 0.58 * support);
    bulk[n + i] = fat * (1 - 0.14 * compliant * thick);
    dermis[i] = 1 - 0.24 * compliant + 0.12 * support;
    damping[i] = 9.5 + 2.8 * support - 1.3 * compliant * thick;
  }
  return {
    fat,
    bulk,
    dermis,
    damping,
    young: average(bulk, n),
    reinforcement: (a: number, b: number) => 0.5 * (dermis[a]! + dermis[b]!),
  };
}

/**
 * Two strata per cage column. Volume comes from the corrected tetrahedra,
 * not the label, cup, age or a second animation mass. The mixture, moduli,
 * directional support and loss rates are estimates, not patient measurements.
 */
export function regionalMaterial(
  anatomy: Anatomy,
  person: Person,
  c: Composition,
  depth: Float32Array,
  mound: Mound | null,
  butt: ButtMorph,
  base: ReturnType<typeof passiveMaterial>,
  tissue: Tissue,
) {
  const { model } = anatomy;
  const {
    template: T,
    cage: { nodes },
  } = model;
  const n = nodes.length;
  const age = clamp((person.age - 25) / 55, 0, 1);
  const female = 1 - person.male;
  const chestWeight = Math.max(female, mound?.development ?? 0);
  const adiposity = smooth(16, 50, c.fatPercent);
  const tone = clamp(0.55 * c.muscle + 0.45 * (butt.lift + 0.5), 0, 1);
  const stiffness = new Float64Array(2 * n);
  const shearScale = new Float64Array(2 * n);
  const density = new Float64Array(2 * n);
  const damping = new Float32Array(n);
  const axillaryTether = new Float32Array(n);
  const fascialTether = new Float32Array(n);
  const septa = { rate: new Float32Array(n), rise: new Float32Array(n) };
  const fibreLength = new Float64Array(n);
  const dermis = new Float64Array(n);
  const vertical = new Float64Array(n);
  // Pressure grows with mass per unit attachment area. More of the load
  // passes through the deep tissue and the upper skin. Keep the free pole
  // compliant, with a longer response time as its length increases.
  const supportFor = (side: 1 | -1) => {
    const pair = person.intimate?.breasts;
    const b = pair && sideOf(pair, side);
    const stress = mound?.loadScale[side > 0 ? 0 : 1] ?? 1;
    const load = smooth(
      120,
      1450,
      pair ? breastVolumeFor(person.breast, pair, side) : person.breast,
    );
    const implanted = b?.shape === "augmented";
    // Placement still follows the saved profile. An implant retains its
    // support even on an older body or a profile with low natural firmness.
    const laxity = implanted ? 0 : age;
    const ptosis = implanted ? 0 : (b?.ptosis ?? 0.34);
    const firmness = implanted ? 1 : (b?.firmness ?? 0.54);
    const support = 0.72 + 1.85 * firmness ** 2;
    const gland = implanted
      ? 12000
      : Math.max(
          850,
          2200 * (1 - 0.38 * age * (1 - 0.7 * firmness)) * (1.42 - 0.9 * ptosis) * support,
        );
    const glandFraction = clamp(0.44 - 0.16 * age - 0.18 * adiposity - 0.075 * load, 0.08, 0.5);
    // The fat and gland can shear relative to one another without losing
    // volume. Limit the reduction where the tissue is already very soft.
    const shear = Math.max(690 / gland, 0.17 + 0.24 * firmness);
    const slack = implanted
      ? -0.015
      : 0.032 * age * (1 - 0.65 * firmness) + 0.085 * clamp(ptosis - 0.25, -0.2, 0.75);
    return {
      implanted,
      load,
      laxity,
      ptosis,
      firmness,
      gland,
      glandFraction,
      shear,
      slack,
      stress,
      compliance: 1 / stress ** 2,
      skin: stress ** 0.86,
      loss: stress ** (-1 / 6),
      root: breastRootDepth(stress),
      fold: (205 * (1 - 1 / stress)) ** 2 * Math.cbrt(stress),
    };
  };
  const left = supportFor(1);
  const right = supportFor(-1);
  for (let i = 0; i < n; i++) {
    const v = nodes[i]!;
    const tx = T[3 * v]!;
    const ax = Math.abs(tx);
    const y = T[3 * v + 1]!;
    const z = T[3 * v + 2]!;
    const h = mound?.height[v] ?? 0;
    const scale = tx > 0 ? left : right;
    const { implanted, load, laxity, ptosis, firmness, gland, glandFraction, shear, slack } = scale;
    const glute =
      smooth(-0.035, -0.085, z) *
      smooth(0.71, 0.8, y) *
      smooth(0.985, 0.91, y) *
      smooth(0.18, 0.12, ax);
    const upper = smooth(0.75, 0.9, y);
    const chest = smooth(0.003, 0.023, h);
    // Follow this side's fitted meridian rather than a fixed horizontal
    // stripe. A low, long lobe recruits its superior fibres lower down.
    const level = mound?.elevation[v] ?? 0;
    const suspension = smooth(-0.26, 0.86, level);
    const inferior = smooth(0.06, -0.75, level);
    const thick = smooth(0.005, 0.045, depth[v]!);
    const lock =
      midlineAttachment(ax, y, z) * mix(1, 1 / (1 + (h / scale.root) ** 4), scale.compliance);
    const free = smooth(0.001, 0.012, h) * (1 - lock);
    const naturalSupport = implanted ? 0 : free;
    const gluteE = base.fat * (0.78 + 0.72 * tone + 0.38 * upper);
    // Gravitational stress rises with column thickness. Increase the
    // effective support of a deep implant while retaining finite compliance.
    const implantSupport = implanted ? 1 + 0.8 * smooth(0.025, 0.085, h) : 1;
    // The thin peripheral attachment transmits load to the ribs. Let
    // the thicker lower envelope shear and recoil over its deeper core.
    const yieldLower = inferior * (1 - firmness) * smooth(0.006, 0.045, h);
    const breastE = gland * (1 + 0.32 * firmness * suspension) * implantSupport * scale.stress;
    const coverage = h / (h + Math.max(0.004, depth[v]!));
    for (let layer = 0; layer < 2; layer++) {
      const deep = layer === 0;
      // Preserve the fitted lean core. Only the mobile volume over it is
      // mixed here. Dense tissue is concentrated nearer the chest wall.
      const contractile = female * (deep ? 0.4 : 0.06) * (0.35 + 0.65 * tone) * (1 - 0.65 * thick);
      const gluteLayer = gluteE * (1 + female * (deep ? 0.32 * tone : -0.23 * thick));
      const breastLayer =
        breastE *
        (implanted
          ? deep
            ? 1.15
            : 0.74
          : deep
            ? 1.08 + 0.46 * glandFraction
            : 0.86 - 0.1 * thick - 0.09 * yieldLower);
      const at = layer * n + i;
      // A supported implant still moves with its envelope. Allow more
      // shear near the skin than in the core, keeping the attachment and
      // resistance to compression intact. Recruit support under heavy loads.
      const slip = implanted
        ? 1 - (deep ? 0.56 : 0.86) * scale.compliance
        : shear * (1 - (0.54 + (deep ? 0 : 0.07 * yieldLower)) * scale.compliance);
      shearScale[at] = mix(1, slip, free);
      const bulk = mix(mix(base.bulk[at]!, gluteLayer, glute), breastLayer, chest);
      stiffness[at] = mix(bulk, 18000, lock);
      // Nominal breast adipose and glandular densities, kg/m³.
      const fraction = glandFraction * (deep ? 1.36 : 0.64);
      const breastRho = implanted && deep ? 970 : mix(930, 1040, fraction);
      density[at] = mix(920 + 135 * glute * contractile, breastRho, coverage);
    }
    const mobile = female * glute;
    const loose = 0.52 * age + 0.48 * thick;
    // Relaxation is relative to the moving wall. Thick mobile tissue has a
    // longer time scale than a firm or closely tethered attachment.
    const gluteLoss = 12.5 + 2.5 * tone - 3.8 * loose;
    const breastLoss = implanted
      ? 19
      : 8.4 + 5.4 * firmness - 1.7 * load - 1.2 * ptosis + 1.1 * adiposity;
    // Thin tissue follows the ribs. Scale the 20 mm reference depth
    // with the linear size of the load, leaving the free pole mobile.
    const wallLoss = (100 * chestWeight * anatomy.breast[v]!) / (1 + (h / scale.root) ** 4);
    damping[i] =
      mix(mix(base.damping[i]!, gluteLoss, mobile), breastLoss * scale.loss, chest) + wallLoss;
    // Skin above the free pole extends first. The same fibres progressively
    // recruit as the load pulls them taut, while the underside can shorten.
    const stretch = naturalSupport * suspension;
    fibreLength[i] =
      1 +
      slack * smooth(0.003, 0.015, h) +
      0.017 * mobile * (loose - 0.4) * (1 - upper) +
      0.075 * stretch;
    dermis[i] =
      base.dermis[i]! +
      mobile * (0.16 * tone - 0.25 * loose) +
      chest *
        (0.22 * firmness -
          0.27 * laxity -
          0.14 * ptosis +
          (scale.skin - 1) * (0.35 + 0.65 * suspension));
    vertical[i] =
      mobile * (0.12 + 0.55 * upper * tone) +
      chest * (0.16 + 0.94 * suspension * firmness) * (1 - 0.4 * laxity) * (1 - 0.82 * stretch);

    // The fold ties into fascia between the moving arm and breast.
    // Fade out before either mobile surface. The 4 ms attachment response
    // is an estimate, shared by the weight-bearing and moving solvers.
    if (person.male < 0.75 && !model.cage.border[i]) {
      axillaryTether[i] = AXILLARY_TETHER * axillaryFascia(ax, y, z) * smooth(0.005, 0.001, h);
    }
    // The inframammary crease attaches to the chest fascia. Recruit
    // support at the root as its load increases, fading toward the pole.
    const fold =
      smooth(1.24, 1.16, y) *
      smooth(1.03, 1.12, y) *
      smooth(0.025, 0.1, z) *
      smooth(0.185, 0.135, ax);
    // Continue the fold's support down the side of the ribs. It carries
    // the weight of the flank without binding the arm or the free mound.
    const rib =
      smooth(0.09, 0.14, ax) *
      smooth(0.225, 0.18, ax) *
      smooth(1.025, 1.14, y) *
      smooth(1.35, 1.28, y) *
      smooth(-0.095, -0.05, z) *
      smooth(0.065, 0.025, z) *
      smooth(0.005, 0.001, h);
    // The upper fans share an attachment to the sacrum. Give the
    // superficial layers an 8 ms restoring time there so palm pressure
    // dissipates at the root instead of pulling the opposite cheek.
    const sacral = z < 0 ? 125 ** 2 * lock * smooth(0.85, 0.93, y) : 0;
    fascialTether[i] =
      sacral +
      axillaryTether[i]! +
      0.2 * AXILLARY_TETHER * rib +
      (scale.fold * fold) / (1 + (h / ((1.85 - 0.65 * scale.compliance) * scale.root)) ** 2) ** 2;
    septa.rate[i] = 360 * glute * (1 - lock);
    if (naturalSupport > 0) {
      // The lower surface hangs from higher on the ribs. For a lower
      // resting pole the attachment spans more of the breast footprint.
      // Taper to zero at the rim and limit the rise on deep projections.
      const reach = h * (0.5 + ptosis ** 2) * (1 + 0.28 * inferior - 0.42 * suspension);
      const rise = reach / Math.hypot(1, reach / 0.06);
      // For an elastic strand k/m scales as (EA/L)/(rho A L). Add
      // the rise to the load-scaled path in units of its estimated
      // 15 mm reference span. The actual rest length comes from the cage.
      const span2 = scale.stress ** 2 + (rise / 0.015) ** 2;
      septa.rise[i] = rise;
      septa.rate[i]! += (5400 * naturalSupport * smooth(0.005, 0.025, h)) / span2;
    }
    tissue.overhang[i] = h > 0.005 ? 1 : 0;
    tissue.medial[i] = 0;
    if (tissue.overhang[i]) tissue.medial[i] = Math.sign(tx) * CONTACT_EPSILON;
    else if (glute > 0 && ax > 0.004 && ax < 0.09) {
      // Preserve the thigh separation where the lower fold overlaps its contact band.
      const gap = y < 0.8 && ax > 0.015 ? 0.0025 : 0.0015 + 0.001 * glute;
      tissue.medial[i] = Math.sign(tx) * gap;
    }
  }
  return {
    young: average(stiffness, n),
    shearScale: average(shearScale, n),
    density: average(density, n),
    damping,
    axillaryTether,
    fascialTether,
    septa,
    compression: 192 * female,
    slack: (i: number) => fibreLength[i]!,
    // The squared direction cosine increases resistance along the meridian
    // without making circumferential stretch equally stiff.
    reinforcement(a: number, b: number) {
      const i = 3 * nodes[a]!,
        j = 3 * nodes[b]!;
      const dy2 = (T[j + 1]! - T[i + 1]!) ** 2;
      const length2 = dy2 + (T[j]! - T[i]!) ** 2 + (T[j + 2]! - T[i + 2]!) ** 2;
      const alignment = dy2 / Math.max(1e-12, length2);
      return 0.5 * (dermis[a]! + dermis[b]! + (vertical[a]! + vertical[b]!) * alignment);
    },
  };
}
