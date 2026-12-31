/** Measures of a face, each in standard deviations from the typical one. */
export const MEASURED_FACE_TRAITS = [
  "faceWidth",
  "faceLength",
  "jawWidth",
  "chinWidth",
  "cheekbones",
  "noseWidth",
  "noseLength",
  "noseTilt",
  "lips",
  "mouthWidth",
  "eyeSize",
  "eyeTilt",
  "foreheadHeight",
  "browRidge",
  "eyeSpacing",
  "eyeDepth",
  "noseBridge",
  "chinProjection",
  "lipRatio",
  "cheekFullness",
] as const;
export type MeasuredFaceTrait = (typeof MEASURED_FACE_TRAITS)[number];

/** A single vocabulary for extraction, the stored recipe, and the regional editor.
 * Each entry names the direction of increasing values. */
export const FACE_REGIONS = [
  [
    "Head",
    [
      ["faceWidth", "Face width"],
      ["faceLength", "Face length"],
      ["skullWidth", "Skull width"],
      ["skullDepth", "Skull depth"],
      ["foreheadHeight", "Forehead height"],
      ["foreheadSlope", "Sloping forehead"],
      ["hollowTemples", "Hollow temples"],
      ["midfaceLength", "Midface length"],
    ],
  ],
  [
    "Eyes",
    [
      ["eyeSize", "Opening height"],
      ["eyeWidth", "Opening width"],
      ["eyeSpacing", "Eye spacing"],
      ["eyeTilt", "Outer corner lift"],
      ["eyeDepth", "Eye depth"],
      ["almond", "Almond contour"],
      ["hooding", "Hooded lids"],
      ["lidCrease", "Crease height"],
      ["innerFold", "Inner eye fold"],
      ["lowerLid", "Lower lid fullness"],
      ["lidBalance", "Left lid lift"],
      ["lashLength", "Lash length"],
      ["irisSize", "Iris size"],
      ["pupil", "Pupil size"],
    ],
  ],
  [
    "Brows",
    [
      ["browRidge", "Brow ridge"],
      ["browThickness", "Brow thickness"],
      ["browDensity", "Brow density"],
      ["browArch", "Brow arch"],
      ["browHeight", "Brow height"],
      ["browGap", "Brow separation"],
      ["browTail", "Tail lift"],
      ["browBalance", "Left brow lift"],
    ],
  ],
  [
    "Nose",
    [
      ["noseWidth", "Nose width"],
      ["noseLength", "Nose length"],
      ["noseTilt", "Tip lift"],
      ["noseBridge", "Bridge height"],
      ["noseRoot", "Root depth"],
      ["noseCurve", "Dorsal hump"],
      ["noseProjection", "Tip projection"],
      ["tipWidth", "Tip width"],
      ["nostrilTilt", "Nostril lift"],
      ["wingThickness", "Wing thickness"],
      ["noseBend", "Deviation to left"],
    ],
  ],
  [
    "Cheeks",
    [
      ["cheekbones", "Cheekbone prominence"],
      ["malarHeight", "Cheekbone height"],
      ["malarDepth", "Cheek projection"],
      ["cheekFullness", "Cheek fullness"],
      ["dimples", "Cheek dimples"],
      ["definition", "Plane definition"],
    ],
  ],
  [
    "Mouth",
    [
      ["mouthWidth", "Mouth width"],
      ["lips", "Lip fullness"],
      ["lipRatio", "Lower lip share"],
      ["lipProjection", "Lip projection"],
      ["upperLip", "Upper lip roll"],
      ["lowerLip", "Lower lip roll"],
      ["cupidsBow", "Cupid’s bow"],
      ["mouthCorners", "Corner lift"],
      ["smileBalance", "Left corner lift"],
      ["philtrumLength", "Philtrum length"],
      ["philtrumDepth", "Philtrum depth"],
      ["lipColour", "Lip pigment"],
      ["lipContrast", "Upper lip contrast"],
      ["toothSize", "Tooth size"],
      ["toothGap", "Front tooth gap"],
    ],
  ],
  [
    "Jaw and ears",
    [
      ["jawWidth", "Jaw width"],
      ["jawAngle", "Jaw angle"],
      ["ramus", "Ramus height"],
      ["jawBalance", "Left jaw width"],
      ["chinWidth", "Chin width"],
      ["chinHeight", "Chin height"],
      ["chinProjection", "Chin projection"],
      ["chinCleft", "Chin cleft"],
      ["earHeight", "Ear height"],
      ["earProjection", "Ear projection"],
      ["earTilt", "Ear tilt"],
      ["earlobe", "Lobe size"],
      ["lobeAttachment", "Lobe attachment"],
    ],
  ],
  [
    "Complexion",
    [
      ["flush", "Cheek warmth"],
      ["underEye", "Under-eye shadow"],
      ["lines", "Expression lines"],
      ["skinGrain", "Pore contrast"],
      ["sheen", "Skin sheen"],
      ["beautyMark", "Beauty mark"],
      ["blemishes", "Blemishes"],
      ["scar", "Facial scar"],
      ["hairline", "Hairline height"],
    ],
  ],
] as const;
export type FaceTrait = (typeof FACE_REGIONS)[number][1][number][0];
export type FaceValues = Partial<Record<FaceTrait, number>>;
export type FaceVariation = { readonly masks: number[]; readonly weight: number };
export const FACE_TRAITS: readonly FaceTrait[] = FACE_REGIONS.flatMap(([, items]) =>
  items.map(([name]) => name),
);

/** These controls describe the neutral surface. The rest are appearance
 * or attachment controls that apply to both measured and generated faces. */
const surfaceDetails = new Set<FaceTrait>([
  "definition",
  "lashLength",
  "irisSize",
  "pupil",
  "lipColour",
  "lipContrast",
  "toothSize",
  "toothGap",
  ...FACE_REGIONS[2][1].slice(1).map(([key]) => key),
  ...FACE_REGIONS[7][1].map(([key]) => key),
]);
export const isFaceShape = (key: FaceTrait) => !surfaceDetails.has(key);

/** An unmeasured proportion comes from the full learned identity. Its
 * slider gives a signed shift around that draw, with zero preserving it. */
export const isFaceShift = (face: FaceValues, key: FaceTrait, portrait = false) =>
  portrait
    ? isFaceShape(key)
    : face[key] === undefined && (MEASURED_FACE_TRAITS as readonly FaceTrait[]).includes(key);

function detail(h: number) {
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return ((h & 1023) + ((h >>> 10) & 1023) + ((h >>> 20) & 1023)) / 1023 - 1.5;
}

/** One stable stream per detail. Adding or locking a feature never rerolls the others.
 * Named measurements are handled by the model solve. Marks require evidence. */
export function faceValues({
  face,
  seed,
  faceVariation,
}: {
  face: Readonly<FaceValues>;
  seed: number;
  faceVariation?: FaceVariation;
}): Record<FaceTrait, number> {
  const values = {} as Record<FaceTrait, number>;
  for (const trait of FACE_TRAITS) {
    const stated = face[trait];
    if (stated !== undefined) {
      values[trait] = stated;
      continue;
    }
    if (
      isFaceShift(face, trait) ||
      trait === "beautyMark" ||
      trait === "scar" ||
      trait === "blemishes"
    ) {
      values[trait] = 0;
      continue;
    }
    let h = seed ^ 0x64d12ca1;
    for (let i = 0; i < trait.length; i++) h = Math.imul(h ^ trait.charCodeAt(i), 16777619);
    let variation = detail(h);
    if (faceVariation && (isFaceShape(trait) || trait.startsWith("brow"))) {
      // Share the variation between this person and the individual draw
      // within each reference. Keep the same variance and original bounds.
      // No reference dictates a particular brow, eyelid or lip contour.
      const { masks, weight } = faceVariation;
      const share = 0.8 * Math.min(weight, 1 / masks.length);
      variation *= Math.sqrt(1 - masks.length * share ** 2);
      for (const mask of masks) variation += share * detail(h ^ mask);
      variation = Math.max(-1.5, Math.min(1.5, variation));
    }
    values[trait] = variation * (trait.endsWith("Balance") || trait === "noseBend" ? 0.78 : 1.26);
  }
  return values;
}
