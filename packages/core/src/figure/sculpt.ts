import type { FigureIntimate } from "./spec.ts";

type Region = Exclude<keyof FigureIntimate, "anatomy">;
type Dimension<R extends Region> = {
  [K in keyof FigureIntimate[R]]-?: number extends FigureIntimate[R][K] ? K : never;
}[keyof FigureIntimate[R]];

function dimension<R extends Region>(region: R, field: Dimension<R>, min: number, max: number) {
  return { region, field, min, max, read: (body: FigureIntimate) => Number(body[region][field]) };
}

/** The flat keys are independent locks in an intimate patch. The resolved
 * profile and the editor share their bounds. No defaults enter a patch. */
export const SCULPT = {
  buttUpperFullness: dimension("butt", "upperFullness", 0.45, 1.48),
  buttLowerFullness: dimension("butt", "lowerFullness", 0.55, 1.5),
  buttProjection: dimension("butt", "projection", 0.55, 1.55),
  buttWidth: dimension("butt", "width", 0.72, 1.38),
  buttHipDip: dimension("butt", "hipDip", 0, 1),
  buttCleftDepth: dimension("butt", "cleftDepth", 0.55, 1.5),
  buttLift: dimension("butt", "lift", -0.45, 0.45),
  buttDimples: dimension("butt", "dimples", 0.1, 1),
  breastUpperFullness: dimension("breasts", "upperFullness", 0.45, 1.42),
  breastLowerFullness: dimension("breasts", "lowerFullness", 0.72, 1.48),
  breastSpacing: dimension("breasts", "spacing", -0.38, 0.55),
  breastSplay: dimension("breasts", "splay", -0.2, 0.85),
  breastProjection: dimension("breasts", "projection", 0.72, 1.42),
  breastConicality: dimension("breasts", "conicality", 0.65, 1.45),
  breastPtosis: dimension("breasts", "ptosis", 0.08, 1.0),
  breastFirmness: dimension("breasts", "firmness", 0.1, 1.0),
  breastHeightOffset: dimension("breasts", "heightOffset", -0.35, 0.35),
  nippleAreolaScale: dimension("nipples", "areolaScale", 0.55, 1.75),
  nipplePapillaScale: dimension("nipples", "papillaScale", 0.55, 1.75),
  nipplePapillaWidth: dimension("nipples", "papillaWidth", 0.65, 1.55),
  nipplePigmentShift: dimension("nipples", "pigmentShift", -1, 1),
  nippleRoseShift: dimension("nipples", "roseShift", -0.5, 1),
  nippleMontgomery: dimension("nipples", "montgomery", 0.1, 1),
  nipplePuffiness: dimension("nipples", "puffiness", 0, 1),
  nippleBorderSoftness: dimension("nipples", "borderSoftness", 0.1, 1),
  nippleFirmness: dimension("nipples", "firmness", 0.1, 1),
  nippleTexture: dimension("nipples", "texture", 0.15, 1),
  nippleInversion: dimension("nipples", "inversion", 0, 1),
  nippleAsymmetry: dimension("nipples", "asymmetry", -0.35, 0.35),
  penisFlaccidLength: dimension("penis", "flaccidLength", 6, 13.5),
  penisErectLength: dimension("penis", "erectLength", 11, 24),
  penisFlaccidGirth: dimension("penis", "flaccidGirth", 7, 12),
  penisErectGirth: dimension("penis", "erectGirth", 10, 16.5),
  penisPrepuceDetail: dimension("penis", "prepuceDetail", 0.15, 1),
  penisErectAngle: dimension("penis", "erectAngle", -10, 38),
  penisCurveUp: dimension("penis", "curveUp", -0.6, 1),
  penisCurveSide: dimension("penis", "curveSide", -0.7, 0.7),
  penisGlansFlare: dimension("penis", "glansFlare", 0.65, 1.35),
  penisScrotumHang: dimension("penis", "scrotumHang", 0.65, 1.45),
  penisPigmentShift: dimension("penis", "pigmentShift", -0.6, 0.8),
  vulvaMajoraFullness: dimension("vulva", "majoraFullness", 0.62, 1.5),
  vulvaMajoraSpread: dimension("vulva", "majoraSpread", 0.55, 1.45),
  vulvaMonsFullness: dimension("vulva", "monsFullness", 0.65, 1.5),
  vulvaCleftLength: dimension("vulva", "cleftLength", 0.82, 1.18),
  vulvaMinoraScale: dimension("vulva", "minoraScale", 0.45, 1.75),
  vulvaMinoraThickness: dimension("vulva", "minoraThickness", 0.65, 1.45),
  vulvaMinoraRuffle: dimension("vulva", "minoraRuffle", 0.1, 1),
  vulvaMinoraPeak: dimension("vulva", "minoraPeak", 0.24, 0.72),
  vulvaMinoraFlare: dimension("vulva", "minoraFlare", 0.05, 1),
  vulvaAsymmetry: dimension("vulva", "asymmetry", -0.55, 0.55),
  vulvaClitorisScale: dimension("vulva", "clitorisScale", 0.7, 1.45),
  vulvaHoodCoverage: dimension("vulva", "hoodCoverage", 0.25, 1),
  vulvaPigmentShift: dimension("vulva", "pigmentShift", -0.6, 0.9),
  vulvaMarginDarkening: dimension("vulva", "marginDarkening", 0.15, 1),
};
export type SculptKey = keyof typeof SCULPT;
export const SCULPT_KEYS = Object.keys(SCULPT) as SculptKey[];

/** Apply individual measurements after any preset. A bilateral edit also
 * reaches the named sides without replacing their other measurements. */
export function sculptValues<R extends Region>(
  region: R,
  edits: Partial<Record<SculptKey, number>> | undefined,
): Partial<FigureIntimate[R]> {
  const values: Partial<FigureIntimate[R]> = {};
  if (edits) {
    for (const key of SCULPT_KEYS) {
      const { region: target, field } = SCULPT[key];
      const value = edits[key];
      if (region === target && value !== undefined) Object.assign(values, { [field]: value });
    }
  }
  return values;
}
