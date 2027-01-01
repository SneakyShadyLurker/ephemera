import type { CharacterCard } from "../card/schema.ts";
import { castCardKind } from "../cast/prompt.ts";
import type { CastSheetEntry } from "../cast/register.ts";
import { canonFields } from "../memory/canon.ts";
import { tagged } from "../prompt/tagged.ts";
import { FACE_TRAITS } from "./features.ts";
import { DRESSING_LIMITS, HAIR_CONDITIONS, HAIR_STYLES } from "./hair.ts";
import { FIGURE_APPEARANCE_FIELDS } from "./spec.ts";

/*
 * Structured 3D anatomical extraction prompt: static and prefix-cacheable.
 * Reads the character card description directly (in any language) alongside
 * the cast sheet's subject list so each subject gets precise physical measures,
 * body proportions, facial traits, skin tone/undertone, hair, and intimate
 * parameters without prose-to-regex loss.
 */

/** First sentence of the figure anatomy extraction instructions, used by mock upstream detection. */
export const FIGURE_EXTRACT_OPENING =
  "You extract structured 3D anatomical measurements and physical traits for each subject of a character card.";

const PREVIOUS_AGE_RULE = "apparent physical age in years (18 to 90).";
const AGE_RULE =
  "apparent physical age in years from the card description, without fitting it to a range.";

const extractionInstructions = (
  volumeField: "breastMl" | "statedBreastMl",
  bustInstructions: string,
  ageRule = PREVIOUS_AGE_RULE,
  bustRange = "65 to 165",
) => `${FIGURE_EXTRACT_OPENING} Read the card description directly (in any language) and return one compact JSON object with key "subjects": a list containing one entry per listed subject, matched by exact "name".

Rules:
- Omit any field the card does not state or strongly imply; unstated features are filled deterministically elsewhere. Never invent unmentioned details or emit null/placeholder strings.
- Honor negations explicitly: "no freckles" -> skin.freckles: 0, "no bangs" -> hair.fringe: false, "not muscular" -> low activity (0.5 to 1.2), "shaved / no pubic hair" -> pubic: "none", "flat chest / no breasts" -> ${volumeField}: 0.
- Use metric physical units and bounded normalized scales:
  - "male": 0 female body statistics, 1 male, 0.5 androgynous/unspecified.
  - "age": ${ageRule}
  - "heightCm": 145 to 205; "weightKg": exact stated weight in kg; "bmi": 15 to 55 (when weight is unstated but build implies it).
  - "activity": 0 sedentary, 1 light, 2 toned/fit, 3 athletic, 4 heavily muscular/bodybuilder.
  - "waistCm" (50 to 170), "hipsCm" (70 to 170), "bustCm" (${bustRange}): exact stated girths only.
  - "waistOffsetCm" (-14 to 24), "hipsOffsetCm" (-12 to 18): shape offsets beside typical when girths are unstated.
${bustInstructions}
  - "proportions": optional object of regional SD offsets (-2 to +2, 0 is typical): "shoulders" (-2 narrow to +2 broad), "legRatio" (-2 short legs to +2 long-legged), "thighs" (-2 slender to +2 thick/muscular), "arms" (-2 slender to +2 muscular/thick), "glutes" (-2 flat to +2 prominent/round), "belly" (-2 flat/taut to +2 protruding/potbelly).
  - "groups": ancestry weights summing to 1 across "middleEastern", "asian", "white", "black".
  - "face": optional object of traits in SD (-2.2 to +2.2): "faceWidth", "faceLength", "jawWidth", "chinWidth", "cheekbones", "noseWidth", "noseLength", "noseTilt" (+ upturned, - hooked), "lips" (+ full, - thin), "mouthWidth", "eyeSize", "eyeTilt" (+ upturned/almond, - downturned), "foreheadHeight", "browRidge", "eyeSpacing" (+ wide-set, - close-set), "eyeDepth" (+ deep-set, - shallow), "noseBridge" (+ high/aquiline, - flat), "chinProjection" (+ jutting, - receding), "lipRatio" (+ fuller lower lip, - fuller upper), "cheekFullness" (+ plump/round, - hollow/gaunt).
  - "skin": optional { "tone": 0 (very fair porcelain) to 1 (deep ebony), "undertone": -1 (cool/rosy) to +1 (warm/olive/golden), "freckles": 0 to 1, "tintHex": "#rrggbb" (non-human skin colour only) }.
  - "eyes": optional { "innerHex": "#rrggbb", "outerHex": "#rrggbb" } in sRGB.
  - "hair": optional { "lengthM": 0 (bald) to 1.0, "sidesM": 0 to 1.0, "curl": 0 (straight) to 1 (tight coils), "volume": 0 to 1, "mess": 0 to 1, "tie": "loose"|"ponytail"|"bun"|"braid"|"twintails"|"braids", "parting": "middle"|"side"|"back", "fringe": boolean, "locks": boolean, "rootHex": "#rrggbb", "tipHex": "#rrggbb" }.
  - "beard": "none"|"stubble"|"moustache"|"goatee"|"short"|"full".
  - "pubic": "natural"|"trimmed"|"none".
  - "intimate": optional sparse object with:
    - "anatomy": "male"|"female" (external pelvic rig when explicit or clear from gender).
    - "breasts": { "shape": "round"|"perky"|"augmented"|"full"|"teardrop"|"bell"|"athletic"|"eastWest"|"sideSet"|"closeSet"|"slender"|"conical"|"relaxed"|"asymmetric", "upperFullness" (0.45..1.42), "lowerFullness" (0.72..1.48), "spacing" (-0.38..0.55), "splay" (-0.2..0.85), "projection" (0.72..1.42), "conicality" (0.65..1.45), "ptosis" (0.08..1.0), "firmness" (0.1..1.0), "asymmetry" (-0.24..0.24, +left larger), "heightOffset" (-0.35..0.35) }.
    - "butt": { "shape": "round"|"bubble"|"heart"|"pear"|"square"|"vShape"|"athletic"|"saggy"|"flat", "upperFullness" (0.45..1.48), "lowerFullness" (0.55..1.5), "projection" (0.55..1.55), "width" (0.72..1.38), "hipDip" (0..1), "cleftDepth" (0.55..1.5), "lift" (-0.45..0.45), "dimples" (0.1..1) }.
    - "nipples": { "shape": "classic"|"puffy"|"prominent"|"flat"|"inverted", "areolaScale" (0.62..1.62), "papillaScale" (0.65..1.65), "papillaWidth" (0.72..1.45), "pigmentShift" (-1..1), "roseShift" (-0.5..1), "montgomery" (0.15..1) }.
    - "penis": { "flaccidLength" (6..13.5 cm), "erectLength" (11..24 cm), "flaccidGirth" (7..12 cm), "erectGirth" (10..16.5 cm), "foreskin": "intact"|"partial"|"circumcised", "prepuceDetail" (0.15..1), "erectAngle" (-10..38 deg), "curveUp" (-0.6..1), "curveSide" (-0.7..0.7, +left), "glansFlare" (0.65..1.35), "scrotumHang" (0.65..1.45), "pigmentShift" (-0.6..0.8) }.
    - "vulva": { "shape": "closed"|"tulip"|"horseshoe"|"curtain"|"butterfly"|"asymmetric"|"puffy"|"open", "majoraFullness" (0.62..1.5), "majoraSpread" (0.55..1.45), "monsFullness" (0.65..1.5), "cleftLength" (0.82..1.18), "minora": "tucked"|"flush"|"prominent", "minoraScale" (0.45..1.75), "minoraThickness" (0.65..1.45), "minoraRuffle" (0.1..1), "minoraPeak" (0.24..0.72), "minoraFlare" (0.05..1), "asymmetry" (-0.55..0.55, +left fuller), "clitorisScale" (0.7..1.45), "hoodCoverage" (0.25..1), "pigmentShift" (-0.6..0.9), "marginDarkening" (0.15..1) }.

Answer with the JSON object alone, with nothing before or after it and no code fence.`;

const measurementInstructions = (range: string) =>
  extractionInstructions(
    "statedBreastMl",
    `  - "statedBreastMl" is the volume of ONE breast in mL only if the card gives a volume (${range}). Divide an explicit bilateral total by two. Do not convert a cup to mL or estimate mL from appearance. Copy a stated band and cup to "cupSize" (e.g. "EU 75D", "UK 34DD", "C cup"). "bustCm" measures around the fullest point. "underbustCm" (55 to 125) is a separate stated tape measurement. A bra band is neither girth.`,
  );
const FIGURE_EXTRACT_INSTRUCTIONS = measurementInstructions(
  "0 to 1600, including amounts below 80 and 0 for an explicitly flat chest",
);

/** Preserve earlier prompts byte for byte for saved profile matching. */
const BEFORE_SMALL_VOLUMES = measurementInstructions(
  "80 to 1600, or 0 for an explicitly flat chest",
);
export const figureExtractInstructionsBeforeSmallVolumes = (): string => BEFORE_SMALL_VOLUMES;

const BEFORE_MEASUREMENTS = extractionInstructions(
  "breastMl",
  '  - "breastMl" (80 to 1600, or 0 for flat/male chest) and/or "cupSize" (exact EU/US/UK cup string like "EU 75D" or "34C").',
);
export const figureExtractInstructionsBeforeMeasurements = (): string => BEFORE_MEASUREMENTS;

/** Update the age rule independently of the measurement rules saved with earlier cards. */
export const figureExtractInstructionsBeforeAgeCheck = (): string => FIGURE_EXTRACT_INSTRUCTIONS;
const BEFORE_LARGE_VOLUMES = FIGURE_EXTRACT_INSTRUCTIONS.replace(PREVIOUS_AGE_RULE, AGE_RULE);
export const figureExtractInstructionsBeforeLargeVolumes = (): string => BEFORE_LARGE_VOLUMES;
const BEFORE_IMPLANT_VOLUMES = extractionInstructions(
  "statedBreastMl",
  `  - "statedBreastMl" is the exact volume of ONE breast in mL, including oversized volumes (1 L = 1000 mL), or 0 for an explicitly flat chest. Divide an explicit bilateral total by two. Never estimate mL from appearance or cup size. Copy the original cup letters, band and sizing system as given to "cupSize" (e.g. "EU 75D", "UK 34GG", "GG cup"). "bustCm" measures around the fullest point. "underbustCm" (55 to 125) is a separate stated tape measurement. A bra band is neither girth.`,
  AGE_RULE,
  "65 or more",
);

/** The last pre-block prompt is part of every saved v2 digest. */
export const figureExtractInstructionsV2 = (): string => BEFORE_IMPLANT_VOLUMES;

const BEFORE_FACE_DETAIL = BEFORE_IMPLANT_VOLUMES.replace(
  "Never estimate mL from appearance or cup size.",
  "Exclude implant amounts. Never estimate mL from appearance or cup size.",
);

export const figureExtractInstructionsV3 = (): string => BEFORE_FACE_DETAIL;

const BEFORE_NIPPLE_DETAIL = BEFORE_FACE_DETAIL.replace(
  /^ {2}- "face": .*$/m,
  '  - "face": optional SD offsets (-2.2 to 2.2), only stated features. Omit marks outside the face. Keys: ' +
    FACE_TRAITS.join(", ") +
    ". Positive means more or higher, eyeSize = opening height, eyeTilt/noseTilt = upturn, eyeDepth = deep set, lipRatio = fuller lower lip, Balance and noseBend favour the subject’s left. Distinguish hooding from eye size, brow hair from ridge, almond contour from tilt, and cleft from width.",
).replace('  - "beard": ', '  - "beard": only if stated, ');

export const figureExtractInstructionsV4 = (): string => BEFORE_NIPPLE_DETAIL;

const BEFORE_HIP_BREADTH = BEFORE_NIPPLE_DETAIL.replace(
  '    - "nipples": { "shape": "classic"|"puffy"|"prominent"|"flat"|"inverted", "areolaScale" (0.62..1.62), "papillaScale" (0.65..1.65), "papillaWidth" (0.72..1.45), "pigmentShift" (-1..1), "roseShift" (-0.5..1), "montgomery" (0.15..1) }.',
  '    - "nipples": { "shape": "classic" (balanced)|"petite" (tiny/button)|"puffy" (domed/swollen areola)|"prominent" (long protruding papilla)|"broad" (thick/wide/bulbous papilla)|"conical" (tapered/pointed cone)|"flat" (flush low papilla)|"inverted" (recessed inward)|"bumpy" (prominent Montgomery glands/pebbled)|"saucer" (very wide silver-dollar areola), "areolaScale" (0.55..1.75, relative diameter, 1=typical), "papillaScale" (0.55..1.75, relative height, 1=typical), "papillaWidth" (0.65..1.55, relative width, 1=typical), "pigmentShift" (-1 pale..+1 deep dark), "roseShift" (-0.5 brown/neutral..+1 pink/rosy), "montgomery" (0.1 smooth..1 prominent glands), "puffiness" (0 flat..1 pillowy domed areola), "borderSoftness" (0.1 crisp..1 feathered), "firmness" (0.1 soft/supple..1 firm/taut), "asymmetry" (-0.35..0.35, +left fuller), "texture" (0.15 smooth..1 pebbled/crinkled), "inversion" (0 none, 0.4 mild/grade I, 0.7 moderate/grade II, 0.95 deep/grade III) }. Pick the stated papilla shape over areola width; omit unstated fields.',
);

export const figureExtractInstructionsV5 = (): string => BEFORE_HIP_BREADTH;

const BEFORE_SKIN_DETAILS = BEFORE_HIP_BREADTH.replace(
  /^ {2}- "proportions": .*$/m,
  '  - "proportions": optional object of regional SD offsets (-2 to +2, 0 is typical): "shoulders" (-2 narrow to +2 broad), "legRatio" (-2 short legs to +2 long-legged), "thighs" (-2 slender to +2 thick/muscular), "arms" (-2 slender to +2 muscular/thick), "hipBreadth" (-2 narrow to +2 broad from the front), "glutes" (-2 flat to +2 projecting/round), "belly" (-2 flat/taut to +2 protruding/potbelly). Give hip breadth and glute projection separately when described. A circumference alone leaves both open.',
);

export const figureExtractInstructionsV6 = (): string => BEFORE_SKIN_DETAILS;

const BEFORE_PUBIC_STYLES = BEFORE_SKIN_DETAILS.replace(
  /^ {2}- "skin": .*$/m,
  '  - "skin": optional { "tone": 0 (very fair porcelain) to 1 (deep ebony), "undertone": -1 (cool/rosy) to +1 (warm/olive/golden), "freckles": 0 to 1, "freckleZones": "auto"|"face"|"shoulders"|"body", "moles": 0 to 1 (body moles/nevi), "sunExposure": 0 to 1 (sheltered..sun-kissed/weathered), "tanLines": "none"|"bikini"|"onePiece"|"shorts"|"farmer", "sheen": -1 (dry/matte) to +1 (dewy/oily/glossy), "grain": -1 (silky smooth) to +1 (textured/coarse/weathered), "vascularity": 0 to 1 (visible veins), "stretchMarks": 0 to 1 (striae on hips/thighs/glutes/belly/breasts), "blemishes": 0 to 1 (body blemishes/follicular stipple), "bodyHair": 0 to 1 (0 smooth/hairless..1 hairy arms/legs/torso), "cellulite": 0 to 1 (thigh/glute dimpling), "scars": 0 to 1 (body scars), "tintHex": "#rrggbb" (non-human skin colour only) }. Omit unstated fields; honor negations (e.g. "no moles/scars/stretch marks/cellulite/body hair" -> 0, "flawless/unblemished" -> blemishes: 0).',
);

export const figureExtractInstructionsV7 = (): string => BEFORE_PUBIC_STYLES;

const BEFORE_HAIR_DETAIL = BEFORE_PUBIC_STYLES.replace(
  '"shaved / no pubic hair" -> pubic: "none"',
  '"shaved" -> pubic: "shaved", "waxed / brazilian wax / lasered" -> pubic: "waxed", "no pubic hair / naturally hairless" -> pubic: "none", "waxed or shaved, growing back / stubbly" -> pubic: "regrowth"',
).replace(
  /^ {2}- "pubic": .*$/m,
  '  - "pubic": "full" (bushy/thick/untamed)|"natural" (untrimmed)|"trimmed" (cropped/neat)|"triangle" (shaped bikini triangle)|"landingStrip" (narrow vertical strip)|"regrowth" (waxed/shaved slowly growing back or light stubble)|"shaved" (freshly razor-shaved)|"waxed" (smooth brazilian wax/waxed/lasered; never from nationality)|"none" (naturally hairless/bare).',
);

/** Static system instructions for structured figure anatomy extraction. */
export const figureExtractInstructionsV8 = (): string => BEFORE_HAIR_DETAIL;

const CURRENT_INSTRUCTIONS = BEFORE_HAIR_DETAIL.replace(
  /^ {2}- "eyes": .*$/m,
  '  - "eyes": sRGB iris centre and rim as "innerHex", "outerHex" (#rrggbb). If the eyes differ, give these for the subject’s left and add "rightInnerHex", "rightOuterHex" for their right.',
).replace(
  /^ {2}- "hair": .*$/m,
  `  - "hair": only stated scalp hair traits. "style" if named (${HAIR_STYLES.join("|")}), "lengthM" (crown) and "sidesM" in metres 0 (shaved) to 1.2, "curl" 0 straight to 1 tight coils, "volume" and "mess" 0 to 1, "tie" loose|ponytail|bun|braid|twintails|braids, "parting" middle|side|back, booleans "fringe" and "locks", "rootHex" and "tipHex" in sRGB #rrggbb, "condition" ${HAIR_CONDITIONS.join("|")}, fibre "diameter" ${DRESSING_LIMITS.diameter.min} to ${DRESSING_LIMITS.diameter.max} µm, "oil" and static "charge" 0 to 1. Omit unstated measurements and defaults supplied by the style.`,
);

export const figureExtractInstructions = (): string => CURRENT_INSTRUCTIONS;

const FIGURE_EXTRACT_INSTRUCTIONS_V1 = BEFORE_MEASUREMENTS.replace(
  '    - "breasts": { "shape": "round"|"perky"|"augmented"|"full"|"teardrop"|"bell"|"athletic"|"eastWest"|"sideSet"|"closeSet"|"slender"|"conical"|"relaxed"|"asymmetric", "upperFullness" (0.45..1.42), "lowerFullness" (0.72..1.48), "spacing" (-0.38..0.55), "splay" (-0.2..0.85), "projection" (0.72..1.42), "conicality" (0.65..1.45), "ptosis" (0.08..1.0), "firmness" (0.1..1.0), "asymmetry" (-0.24..0.24, +left larger), "heightOffset" (-0.35..0.35) }.\n    - "butt": { "shape": "round"|"bubble"|"heart"|"pear"|"square"|"vShape"|"athletic"|"saggy"|"flat", "upperFullness" (0.45..1.48), "lowerFullness" (0.55..1.5), "projection" (0.55..1.55), "width" (0.72..1.38), "hipDip" (0..1), "cleftDepth" (0.55..1.5), "lift" (-0.45..0.45), "dimples" (0.1..1) }.',
  '    - "breasts": { "shape": "round"|"teardrop"|"bell"|"athletic"|"eastWest"|"sideSet"|"closeSet"|"slender"|"conical"|"relaxed"|"asymmetric", "upperFullness" (0.45..1.42), "lowerFullness" (0.72..1.48), "spacing" (-0.38..0.55), "splay" (-0.2..0.85), "projection" (0.72..1.42), "conicality" (0.65..1.45), "ptosis" (0.08..1.0), "asymmetry" (-0.24..0.24, +left larger), "heightOffset" (-0.35..0.35) }.',
);

/** Legacy v1 extraction instructions used solely to recognize unchanged persisted v1 profile hashes. */
export const figureExtractInstructionsV1 = (): string => FIGURE_EXTRACT_INSTRUCTIONS_V1;

/** User message for structured figure anatomy extraction from the card and cast sheet. */
export function figureExtractMessage(
  card: Pick<CharacterCard, "name" | "description" | "tags">,
  entries: readonly CastSheetEntry[],
): string {
  const fields = canonFields({ card, names: { char: card.name, user: "{{user}}" } });
  const subjects = entries.map(({ anchor }) => {
    const summary: Record<string, string> = { name: anchor.name, gender: anchor.gender };
    for (const key of FIGURE_APPEARANCE_FIELDS) {
      // The card supplies apparent age. Repeating the cast year here
      // would make it indistinguishable from another measurement.
      if (key !== "age" && anchor[key] !== "") summary[key] = anchor[key];
    }
    return summary;
  });
  return [
    `Kind: ${castCardKind(card.tags) ?? "none"}`,
    `Card: ${card.name}`,
    tagged("subjects", JSON.stringify(subjects)),
    tagged("card", fields === "" ? "The card has no description." : fields),
    "Extract the structured anatomical JSON for every listed subject above.",
  ].join("\n\n");
}
