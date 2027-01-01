import type { FigureHair } from "@ephemera/core";
import { clamp, mix, smooth } from "./model.ts";

export const isWet = (hair: FigureHair) =>
  hair.condition === "Wet" || hair.condition === "Wind and rain";

/** Material of a single circular fibre. Distances are in metres, except
 * diameter in micrometres in the editor. The solver uses ratios to a dry
 * 70 µm fibre to map these quantities to its much coarser bundles. */
export function fibreOf(hair: FigureHair, mist = 0, fine = false) {
  const { curl, volume, mess, locks, dressing } = hair;
  const diameter = dressing?.diameter ?? Math.round(52 + volume * 30 + curl * 9);
  const moisture = isWet(hair) ? 1 : mist;
  const oil = dressing?.oil ?? 0.18;
  const staticCharge = dressing?.charge ?? 0.14 + 0.32 * mess;
  const charge = staticCharge * (1 - moisture) * (1 - 0.8 * oil);
  const r = diameter * 0.5e-6 * (fine ? 0.65 : 1);
  // Cylindrical mass per length and flexural rigidity (EI). Absorbed
  // water adds inertia and softens keratin. Gravity remains acceleration.
  const mass = 1300 * Math.PI * r * r * (1 + 0.26 * moisture);
  const rigidity = (3.6e9 * (1 - 0.42 * moisture) * Math.PI * r ** 4) / 4;
  const friction = clamp(0.39 + 0.13 * curl + 0.15 * moisture - 0.24 * oil, 0.12, 0.7);
  const cohesion = clamp(0.11 + 0.68 * oil + 0.56 * moisture - 0.21 * charge, 0, 1);
  const period = locks
    ? 0.062
    : curl > 0.85
      ? hair.style === "Afro"
        ? 0.021
        : 0.037
      : curl > 0.5
        ? mix(0.095, 0.044, smooth(0.5, 0.85, curl))
        : curl > 0.2
          ? 0.117
          : 0.16;
  const radius = locks
    ? 0.0015
    : hair.length < 0.02
      ? 0
      : curl > 0.85
        ? hair.style === "Afro"
          ? 0.0036
          : 0.0046
        : curl > 0.5
          ? period * 0.12
          : curl > 0.2
            ? 0.023 * curl
            : 0.0006 + 0.004 * curl;
  return {
    diameter,
    mass,
    rigidity,
    friction,
    cohesion,
    moisture,
    charge,
    staticCharge,
    oil,
    period,
    radius,
  };
}

export const canPart = (hair: FigureHair) =>
  hair.length >= 0.03 &&
  (hair.curl <= 0.85 || hair.tie !== "loose") &&
  hair.style !== "Cornrows" &&
  hair.style !== "Top knot";

export const MECHANICS = 12;

/** Three vec4s per guide, appended to the existing rest binding. Bundle
 * calibration stays here, independent of display rate and solver substeps. */
export function mechanics(
  hair: FigureHair,
  fibre: ReturnType<typeof fibreOf>,
  fine: boolean,
  out: Float32Array,
  at: number,
) {
  const { mass, rigidity, friction, cohesion, moisture, charge, diameter } = fibre;
  const braid = !fine && (hair.tie === "braid" || hair.tie === "braids" || hair.locks);
  const inertia = mass / (1300 * Math.PI * 35e-6 ** 2);
  const bend = rigidity / ((3.6e9 * Math.PI * 35e-6 ** 4) / 4);
  const elastic = clamp(bend / inertia, 0.22, 2.25);
  const dragArea = ((fine ? 0.65 : 1) * diameter) / 70;
  const curl = hair.curl;
  out.set(
    [
      // Stretch compliance, curvature relaxation, restoring acceleration, air load.
      (braid ? 8e-8 : 3e-7 + 2e-6 * curl) / Math.sqrt(elastic),
      braid ? 0.285 : clamp((0.122 + 0.108 * curl) * Math.sqrt(elastic), 0.052, 0.284),
      (braid ? 17 : 26 + curl * curl * 88) * (0.42 + 0.58 * elastic),
      clamp(dragArea / inertia, 0.47, 2.15) * (1 - 0.25 * moisture),
      // Angular damping, velocity exchange, fraction of skin slip, residual rest load.
      braid ? 3.2 : 2.55 + friction * 3.1 + cohesion * 1.72,
      (fine ? 2.1 : 4.7) + 9 * cohesion,
      1 - friction,
      0.95 - 0.13 * moisture,
      // Short-range pressure, capillary attraction at a lock's edge, static lift, fine flag.
      braid ? 0.1 : 1.55 + charge * 0.83 - 0.58 * moisture,
      braid ? 0.04 : cohesion * (fine ? 1.65 : 1.25),
      charge * (fine ? 2.5 : 0.52),
      fine ? 1 : 0,
    ],
    at,
  );
}
