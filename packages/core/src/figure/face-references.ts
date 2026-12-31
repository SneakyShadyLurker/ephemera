import type { FaceValues } from "./features.ts";
import { FIGURE_GROUPS, type FigureGroup } from "./spec.ts";
import { firstOf, GROUP_WORDS } from "./words.ts";

/** Female centre, male centre and scale in millimetres. Four survey
 * pools contribute equally, independent of how many local names match.
 * The scales approximate within-sample variation. See docs/FACIAL-REFERENCES.md. */
const CALIBRATION = {
  faceWidth: [133.4, 139.7, 6],
  faceLength: [113, 121.9, 6],
  jawWidth: [100.7, 105.9, 8],
  eyeSpacing: [32.9, 34, 3],
  noseWidth: [35.9, 38.9, 3],
  noseHeight: [51.6, 53.8, 4],
  mouthWidth: [48.9, 52.4, 4],
  eyeWidth: [31, 32, 2],
  noseProjection: [15.3, 16.5, 1.5],
} as const;
export type FaceAxis = keyof typeof CALIBRATION;
export const FACE_AXES = Object.keys(CALIBRATION) as FaceAxis[];
export const faceScaleMm = (axis: FaceAxis) => CALIBRATION[axis][2];
export type FaceReference = Partial<Record<FaceAxis, number>>;

// Millimetres, female then male. A gap means there is no comparable
// measurement, including when a study used a different landmark.
type Mm = number | null;
type Distances = readonly [
  zyZy: Mm,
  nGn: Mm,
  goGo: Mm,
  enEn: Mm,
  alAl: Mm,
  nSn: Mm,
  chCh: Mm,
  enEx: Mm,
  snPrn: Mm,
];
type Sample = readonly [female: Distances, male: Distances];
const MISSING: Distances = [null, null, null, null, null, null, null, null, null];

const SURVEYS = {
  EUROPE: [
    [131.1, 112, 98.7, 29.6, 32.8, 52.1, 48.6, 32.7, null],
    [137.9, 119.9, 106.5, 31.4, 35.9, 54, 52.2, 34.3, null],
  ],
  NORDIC: [
    [null, null, null, null, 30.9, 48.6, null, null, 16.4],
    [142.7, 122.3, null, null, 34.3, 51.6, null, null, 17.6],
  ],
  BALTIC: [
    [123.1, 118.8, 99.1, 27.1, 32.8, 58.3, 46.7, null, null],
    [132.5, 124.8, 106.6, 28.7, 35.7, 58.5, 51.2, null, null],
  ],
  WEST_EUROPE: [
    [123.4, 109.5, 91.5, 28.6, 31, 51.4, 48.2, 31.8, null],
    [133.2, 116, 97.6, 31.2, 34, 52, 50.9, 31.9, null],
  ],
  EAST_EUROPE: [
    [131.1, 111.3, 98.7, 30, 33.1, 51.6, 49, 32.8, null],
    [140.1, 118.7, 106.5, 31.9, 36, 53.9, 52.8, 34.3, null],
  ],
  SOUTH_EUROPE: [
    // The three sites disagree on breadth and its direction across sexes.
    [null, 116.4, 99.2, 29.1, 31.9, 52.8, 47.7, 32.7, null],
    [null, 124.5, 108.7, 30.2, 35.7, 56.2, 50.8, 34.8, null],
  ],

  BULGARIA: [
    [130.9, 111, 98.7, 29.7, 33, 52.1, 46.2, 30.4, null],
    [139.5, 122.9, 108.8, 32.3, 36, 54, 49.8, 31.3, null],
  ],
  CROATIA: [
    [133.2, 110.4, 94.6, 29.7, 32.9, 50, 46.9, null, null],
    [140.7, 119.8, 102.1, 31.5, 36.5, 53.8, 50.5, 30.5, null],
  ],
  CZECHIA: [
    [126.4, 112.6, 107.1, 29.1, 33.8, 52.1, 50.2, 28.2, null],
    [134.9, 117.5, 109.5, 30.9, 36.2, 54, 53.8, 29.4, null],
  ],
  HUNGARY: [
    [131.3, 112.4, 95, 31.2, 33.5, 52.5, 51.6, 34.9, null],
    [142.1, 120, 106.6, 31.7, 37.3, 55, 57, 37.7, null],
  ],
  POLAND: [
    [135.5, 111.6, 93.9, 29.2, 32.6, 51.2, 49, 32.8, null],
    [142.6, 117.5, 98.8, 30.3, 35.2, 53.7, 52.5, 34, null],
  ],
  RUSSIA: [
    [132.3, 114.2, 98.6, 32.7, 33.2, 50.4, 48.1, 34.5, null],
    [141.2, 122.9, 103.8, 34.2, 35.8, 51.7, 52.5, 34.6, null],
  ],
  SLOVAKIA: [
    [125, 109.3, 105.4, 30.7, 30.6, 49.4, 48.9, 32.3, null],
    [134.7, 115, 118.6, 32.6, 33.6, 53.5, 53.2, 34.9, null],
  ],
  SLOVENIA: [
    [129.5, 108.8, 100.7, 30.2, 33.1, 52, 49.2, 33.2, null],
    [136.2, 116.6, 106.3, 32, 35.9, 56.2, 53, 36.4, null],
  ],
  GREECE: [
    [null, 116.4, 99.2, 29.5, 32.4, 52.8, 50.3, 32, null],
    [null, 120, 108.7, 30, 35.7, 55.5, 51.8, 34.8, null],
  ],
  ITALY: [
    [133.3, 113.8, 104.9, 27.6, 29.5, 52.1, 47.7, 32.7, null],
    [143.2, 124.7, 116.3, 30.2, 32.1, 56.2, 50.8, 33.9, null],
  ],
  PORTUGAL: [
    [120.4, 118.2, 84.3, 29.1, 31.9, 57.8, 45.3, 35.9, null],
    [125.1, 124.5, 87.6, 30.5, 36.6, 59.5, 50, 38.1, null],
  ],
  SPAIN: [
    [null, 110.7, null, 31.8, 32.3, 54.7, 48.2, 30.4, 21],
    [null, 117.3, null, 33.8, 35.6, 56.2, 50.9, 31.3, 21.8],
  ],

  NORTH_AMERICA: [
    [135.1, null, 110.1, null, 33.2, null, 48, null, null],
    [143.5, null, 120.4, null, 36.6, null, 51.1, null, null],
  ],
  AFRICAN_AMERICAN: [
    [130.5, 116.5, 96.7, 34.4, 40.1, 48.8, 53.6, 32.2, null],
    [138.7, 125.9, 104.2, 35.8, 44.1, 51.9, 54.6, 32.9, null],
  ],
  AFRO_CARIBBEAN: [
    [null, null, null, 34.6, null, null, 52.9, null, null],
    [null, null, null, 33.8, null, null, 54.9, null, null],
  ],
  CUBA: [MISSING, [139.3, 126.3, null, null, null, null, null, null, null]],
  MEXICO: [
    [null, 111.1, null, 34.1, 34.2, 48.9, 49.2, 30.3, null],
    [null, 119.1, null, 35.1, 38.1, 51.9, 52.2, 30.9, null],
  ],
  CHILE: [
    [132.7, null, 103.3, null, 34, null, 52.8, null, null],
    [142.4, null, 109.9, null, 38.3, null, 55.8, null, null],
  ],
  MAPUCHE: [MISSING, [143.5, 123.1, 108.2, null, null, null, null, null, null]],
  COLOMBIA: [
    [136.2, null, 108.4, 33, 31.4, null, 47.6, 29.8, null],
    [143.1, null, 120.6, 33.7, 35.6, null, 51.4, 32, null],
  ],
  PERU: [
    [135.6, 118.7, null, 34.4, 35.9, 54.3, 52, null, 14.8],
    [144.6, 123.6, null, 33, 39.7, 55.7, 56.1, null, 17.2],
  ],
  BRAZIL: [
    [136.4, 111.5, null, 31.4, 33.2, 49.5, 49, null, 15],
    [146.8, 120.3, null, 33.5, 38.2, 53.5, 53.4, null, 18.5],
  ],

  WEST_ASIA: [
    [134.5, 116.4, 102.7, 30.5, 32.9, 55.2, 47.6, 31.8, null],
    [140.4, 127.7, 106.3, 30.8, 35.7, 58.1, 53, 32.5, null],
  ],
  AZERBAIJAN: [
    [138.7, 111.5, 102.9, 30.5, 33.8, 52.3, 49.7, 33.8, null],
    [147.5, 121.3, 106.3, 30.8, 35.7, 55.9, 53.4, 34.4, null],
  ],
  IRAN: [
    [131.7, 120.3, 102.7, 24.6, 32.1, 58.5, 45, null, null],
    [138.4, 132.4, 105.9, 27.3, 35.3, 62.6, 50.3, null, null],
  ],
  TURKEY: [
    [134.5, 116.4, 100, 31.7, 32.9, 55.2, 47.6, 29.8, null],
    [140.4, 127.7, 109.5, 32.8, 36.8, 58.1, 53, 30.6, null],
  ],
  CENTRAL_ASIA: [
    [137.6, 112, 109.2, 30.5, 32, 48.1, 47.7, null, null],
    [145.7, 121.7, 116.6, 31.2, 34.9, 52.7, 51.4, null, null],
  ],
  SOUTH_ASIA: [
    [124.9, 101.5, 97.4, 30.9, 33.2, 47.3, 46.5, 31.3, 15.7],
    [135.8, 112.5, 102.8, 34.1, 37.5, 50.8, 51, 30.2, 16.6],
  ],
  CHINESE: [
    [136.2, 114.9, 102.3, 36.1, 37.2, 51.7, 47.3, 28.4, 14.5],
    [144.6, 123.6, 107.3, 37.6, 39.2, 53.8, 49.6, 29.4, 15.8],
  ],
  JAPAN: [
    [141.2, 113.8, 115.6, 35, 37.1, 53.3, 46.5, 29.2, 14.5],
    [147.2, 122.8, 117.3, 37.5, 38.2, 56.9, 48.4, 30.7, 15.8],
  ],
  KOREA: [
    [132.9, null, 109.1, null, 36.8, null, 46.3, null, 14.5],
    [138.6, null, 110.6, null, 39.7, null, 49.2, null, 15.8],
  ],
  THAILAND: [
    [138.3, 112.8, 106, 36, 40.2, 49.5, 45.4, 28.9, null],
    [147.1, 123.5, 109.5, 37.2, 40.8, 51.5, 50.3, 29.8, null],
  ],
  VIETNAM: [
    [134.3, 113.1, 104.8, 36.6, 39.8, 50.4, 48.5, 29.2, null],
    [144, 121.2, 110.4, 36.7, 40.2, 52.1, 47.5, 29.1, null],
  ],

  NORTH_AFRICA: [
    [130.3, 103.1, 91.2, 30.9, 29.3, 47.4, 46.7, 30.8, null],
    [139.8, 116.4, 97.9, 31.8, 32.4, 54.6, 48.3, 31.5, null],
  ],
  WEST_AFRICA: [
    [137, null, null, 35, 40.4, 49.2, 51.5, 28.3, 14.4],
    [143, null, null, 35.6, 43.8, 50.1, 54.4, 28.7, 15.9],
  ],
  CENTRAL_AFRICA: [
    [132.8, 106.5, 90.3, 36.6, 40.8, 46.6, 52.9, 27.1, null],
    [139.8, 112.1, 97.4, 36.3, 46.3, 49.8, 54.4, 28.5, null],
  ],
  EAST_AFRICA: [
    [null, null, null, 32.1, 40.7, 47.6, 52, 33.7, null],
    [null, null, null, 32.2, 43.2, 51, 55.9, 34, null],
  ],
  SOUTH_AFRICA: [
    [128.4, 113.7, 102, 34.5, 38, 49.5, 52.2, 33.4, null],
    [129.3, 121.8, 104.4, 36.5, 42, 50.2, 56.2, 34.5, null],
  ],
} as const satisfies Record<string, Sample>;

/** Pool available observations per dimension, giving each sample equal
 * weight. A pooled region then counts once in a mixed background. */
function pool(...samples: (keyof typeof SURVEYS)[]) {
  const mean = (sex: 0 | 1) =>
    FACE_AXES.map((_, i) => {
      const values = samples.flatMap((sample) => SURVEYS[sample][sex][i] ?? []);
      return values.length ? values.reduce((a, b) => a + b) / values.length : null;
    });
  return [mean(0), mean(1)] as const;
}

const SOUTH_AMERICAN_SAMPLES = ["CHILE", "COLOMBIA", "PERU", "BRAZIL"] as const;
const ASIAN_SAMPLES = [
  "WEST_ASIA",
  "CENTRAL_ASIA",
  "SOUTH_ASIA",
  "CHINESE",
  "JAPAN",
  "KOREA",
  "THAILAND",
  "VIETNAM",
] as const;
const AFRICAN_SAMPLES = [
  "NORTH_AFRICA",
  "WEST_AFRICA",
  "CENTRAL_AFRICA",
  "EAST_AFRICA",
  "SOUTH_AFRICA",
] as const;

const SAMPLES = {
  ...SURVEYS,
  southAmerica: pool(...SOUTH_AMERICAN_SAMPLES),
  latinAmerica: pool("MEXICO", ...SOUTH_AMERICAN_SAMPLES),
  asia: pool(...ASIAN_SAMPLES),
  eastAsia: pool("CHINESE", "JAPAN", "KOREA"),
  southeastAsia: pool("THAILAND", "VIETNAM"),
  africa: pool(...AFRICAN_SAMPLES),
} as const;
type Row = keyof typeof SAMPLES;

const REGIONS = {
  europe: "EUROPE",
  nordic: "NORDIC",
  baltic: "BALTIC",
  westEurope: "WEST_EUROPE",
  eastEurope: "EAST_EUROPE",
  southEurope: "SOUTH_EUROPE",
  northAmerica: "NORTH_AMERICA",
  centralAmerica: "MEXICO",
  southAmerica: "southAmerica",
  latinAmerica: "latinAmerica",
  caribbean: null,
  asia: "asia",
  westAsia: "WEST_ASIA",
  centralAsia: "CENTRAL_ASIA",
  southAsia: "SOUTH_ASIA",
  eastAsia: "eastAsia",
  southeastAsia: "southeastAsia",
  africa: "africa",
  northAfrica: "NORTH_AFRICA",
  westAfrica: "WEST_AFRICA",
  eastAfrica: "EAST_AFRICA",
  southAfrica: "SOUTH_AFRICA",
} as const satisfies Record<string, Row | null>;
export type FaceRegion = keyof typeof REGIONS;

// Some surveys resolve a narrower area than the stature table.
const LOCAL: Partial<Record<FaceRegion, readonly [RegExp, Row][]>> = {
  eastEurope: [
    [/\bbulgarian\b/, "BULGARIA"],
    [/\bcroatian\b/, "CROATIA"],
    [/\bczech\b/, "CZECHIA"],
    [/\bhungarian\b/, "HUNGARY"],
    [/\bpolish\b/, "POLAND"],
    [/\brussian\b/, "RUSSIA"],
    [/\bslovak\b/, "SLOVAKIA"],
    [/\bslovenian\b/, "SLOVENIA"],
  ],
  southEurope: [
    [/\bgreek\b/, "GREECE"],
    [/\b(?:italian|sicilian)\b/, "ITALY"],
    [/\bportuguese\b/, "PORTUGAL"],
    [/\bspanish\b/, "SPAIN"],
  ],
  westAsia: [
    [/\b(?:iranian|persian)\b/, "IRAN"],
    [/\bturkish\b/, "TURKEY"],
  ],
  southAmerica: [
    [/\bchilean\b/, "CHILE"],
    [/\bcolombian\b/, "COLOMBIA"],
    [/\bperuvian\b/, "PERU"],
    [/\bbrazilian\b/, "BRAZIL"],
  ],
  caribbean: [
    [/\b(?:afro|african) caribbean\b/, "AFRO_CARIBBEAN"],
    [/\bcuban\b/, "CUBA"],
  ],
  eastAsia: [
    [/\bchinese\b/, "CHINESE"],
    [/\bjapanese\b/, "JAPAN"],
    [/\bkorean\b/, "KOREA"],
  ],
  southeastAsia: [
    [/\bsingaporean chinese\b/, "CHINESE"],
    [/\bthai\b/, "THAILAND"],
    [/\bvietnamese\b/, "VIETNAM"],
  ],
  westAfrica: [
    [/\b(?:central african?|cameroonian|congolese)\b/, "CENTRAL_AFRICA"],
    [
      /\b(?:west african?|beninese|burkinab[eé]|ghanaian|malian|nigerien|nigerian|senegalese|togolese)\b/,
      "WEST_AFRICA",
    ],
  ],
};

// Recognise surveyed groups outside the stature table without changing
// their body measurements or treating "American" as a second origin.
const ADDITIONAL: readonly [RegExp, Row, string?][] = [
  [/\b(?:afro|african|black) american\b/, "AFRICAN_AMERICAN"],
  [/\bfaroese\b/, "NORDIC", "nordic"],
  [/\bmaltese\b/, "SOUTH_EUROPE"],
  [/\bmapuche\b/, "MAPUCHE", "indigenous"],
  [/\b(?:azeri|azerbaijani)\b/, "AZERBAIJAN", "middle eastern"],
  [/\b(?:kurdish|yemeni)\b/, "WEST_ASIA", "middle eastern"],
  [/\btaiwanese\b/, REGIONS.eastAsia],
  [/\bhispanic\b/, REGIONS.latinAmerica],
  [/\bangolan\b/, "CENTRAL_AFRICA", "african"],
  [/\bzulu\b/, "SOUTH_AFRICA"],
];

// Use a term the existing head model recognises for each survey.
// The original description still owns colour, hair and body defaults.
const HEAD_TERMS: Partial<Record<FaceRegion, string>> = {
  europe: "european",
  nordic: "nordic",
  baltic: "european",
  westEurope: "european",
  eastEurope: "european",
  southEurope: "mediterranean",
  centralAmerica: "latino",
  southAmerica: "latino",
  latinAmerica: "latino",
  asia: "asian",
  eastAsia: "east asian",
  southeastAsia: "southeast asian",
  centralAsia: "central asian",
  westAsia: "middle eastern",
  southAsia: "south asian",
  africa: "african",
  northAfrica: "middle eastern",
  westAfrica: "african",
  eastAfrica: "african",
  southAfrica: "african",
};

// A continent and a more specific label can describe the same origin,
// even in separate parts of the field. Keep the more local evidence.
const localRows = (region: FaceRegion) => LOCAL[region]?.map(([, row]) => row) ?? [];
const BROAD: readonly [Row, RegExp, readonly Row[]][] = [
  [
    "EUROPE",
    /\b(?:europe(?:an)?|white|caucasian)\b/g,
    [
      "NORDIC",
      "BALTIC",
      "WEST_EUROPE",
      "EAST_EUROPE",
      "SOUTH_EUROPE",
      ...localRows("eastEurope"),
      ...localRows("southEurope"),
    ],
  ],
  [
    REGIONS.asia,
    /\basian?\b/g,
    [
      ...ASIAN_SAMPLES,
      REGIONS.eastAsia,
      REGIONS.southeastAsia,
      ...localRows("westAsia"),
      "AZERBAIJAN",
    ],
  ],
  [REGIONS.africa, /\bafrican?\b/g, [...AFRICAN_SAMPLES, "AFRO_CARIBBEAN", "AFRICAN_AMERICAN"]],
  [
    REGIONS.latinAmerica,
    /\b(?:latin american?|latin[oax]|hispanic)\b/g,
    ["MEXICO", REGIONS.southAmerica, ...SOUTH_AMERICAN_SAMPLES, "CUBA"],
  ],
];

// Some descriptors span more than one survey region. Only suppress a
// qualifier where it overlaps the named origin, not in unrelated mixes.
const OVERLAP: Record<string, readonly Row[]> = {
  "eastern european": ["BALTIC"],
  "middle eastern": ["NORTH_AFRICA"],
  mediterranean: ["NORTH_AFRICA", "WEST_ASIA", "TURKEY", "CROATIA", "SLOVENIA"],
};

type Groups = Record<FigureGroup, number>;
type Origin = {
  text: string;
  unmatched: string;
  regions: { region: FaceRegion; label: string }[];
};

export function faceSources(parts: Origin[], male: number) {
  const found = new Map<Row, string>();
  const general = new Map<string, FaceRegion>();
  // An origin without a survey retains its own head prior and share.
  // Distinct names such as Dominican and Haitian must not overwrite one another.
  const unsurveyed = new Set<string>();
  const regional = (region: FaceRegion, term: string) => {
    const sample = REGIONS[region];
    if (sample) found.set(sample, term);
    else unsurveyed.add(term);
  };
  const rest = parts.map(({ text, unmatched, regions }) => {
    for (const [pattern, sample, alias] of ADDITIONAL) {
      const match = pattern.exec(text);
      if (!match) continue;
      found.set(sample, alias ?? match[0]);
      unmatched = unmatched.replace(new RegExp(pattern.source, "g"), " ");
    }
    if (/\bmediterranean\b/.test(text)) {
      if (!regions.length && unmatched === text) general.set("mediterranean", "southEurope");
      unmatched = unmatched.replace(/\bmediterranean\b/g, " ");
    }
    for (const { region, label } of regions) {
      const term = HEAD_TERMS[region] ?? label;
      // Match one origin at a time, keeping compound names such as
      // "Singaporean Chinese" and "Afro-Caribbean" together.
      const local = LOCAL[region]?.find(
        ([pattern]) => pattern.test(label) || pattern.exec(text)?.[0].includes(label),
      );
      if (local) {
        found.set(local[1], term);
      } else if (
        /^(?:(?:south ?)?east asian?|south american?|caribbean|(?:south|east)ern european|slavic|west asian?|middle eastern)$/.test(
          label,
        )
      ) {
        general.set(label, region);
      } else {
        regional(region, term);
      }
    }
    return unmatched;
  });
  // "East Asian, Japanese" is one origin. A distinct named origin
  // such as Mongolian still contributes its regional proxy.
  for (const [label, region] of general)
    if (
      !LOCAL[region]?.some(([, sample]) => found.has(sample)) &&
      !OVERLAP[label]?.some((sample) => found.has(sample)) &&
      !(region === "caribbean" && unsurveyed.size) &&
      !(region === "westAsia" && found.has("AZERBAIJAN"))
    )
      regional(region, HEAD_TERMS[region] ?? label);
  for (const [pool, pattern, members] of BROAD) {
    if (!members.some((sample) => found.has(sample))) continue;
    found.delete(pool);
    for (const [i, other] of rest.entries()) rest[i] = other.replace(pattern, " ");
  }
  // An extra specific name can share a head group with a survey, as in
  // "Tibetan-Japanese". The head reader already counts broad labels.
  // Keep "Japanese, American" separate from the compound "Japanese American".
  const named = [...found.values(), ...unsurveyed].join(", ");
  const head = [named, ...rest].join(" ").replace(/\s+/g, " ").trim();
  for (const other of rest) {
    const specific = other
      .replace(
        /\b(?:white|black|caucasian|afro|african|asian|arab(?:ic|ian)?|desi|latin[oax]|hispanic|mediterranean|european|(?<!native )american)\b/g,
        " ",
      )
      .trim();
    if (firstOf(specific, GROUP_WORDS)) unsurveyed.add(specific);
  }
  return {
    sources: [...found.keys()].sort(),
    head,
    face: (stated: FaceValues, origins: number, groupsFor: (term: string) => Groups) =>
      faceReference(
        found,
        male,
        stated,
        Math.max(found.size + unsurveyed.size, origins),
        groupsFor,
      ),
  };
}

function faceReference(
  found: Map<Row, string>,
  male: number,
  stated: FaceValues,
  count: number,
  groupsFor: (term: string) => Groups,
) {
  const faceReference: FaceReference = {};
  const faceCoverage: Partial<Record<FaceAxis, Groups>> = {};
  const rows = Array.from(found, ([sample, term]) => ({
    sample: SAMPLES[sample],
    groups: count > 1 ? groupsFor(term) : undefined,
  }));
  for (const [i, axis] of FACE_AXES.entries()) {
    // Remove only card evidence. A slider can lock the displayed value
    // without changing the reference underneath it.
    if (stated[axis === "noseHeight" ? "noseLength" : axis] !== undefined) continue;
    if (axis === "noseProjection" && stated.noseLength !== undefined) continue;
    let seen = 0,
      target = 0;
    const coverage = { middleEastern: 0, asian: 0, white: 0, black: 0 };
    for (const { sample, groups } of rows) {
      const f = sample[0][i],
        m = sample[1][i];
      if ((male < 1 && f == null) || (male > 0 && m == null)) continue;
      const [femaleCentre, maleCentre, scale] = CALIBRATION[axis];
      const shift = (1 - male) * ((f ?? 0) - femaleCentre) + male * ((m ?? 0) - maleCentre);
      target += Math.max(-2.5, Math.min(2.5, shift / scale));
      if (groups) for (const group of FIGURE_GROUPS) coverage[group] += groups[group] / count;
      seen++;
    }
    if (!seen) continue;
    faceReference[axis] = target / count;
    // Only the covered share can be subtracted from the model's group
    // shape. Fully measured axes can use the whole existing head.
    if (seen < count) faceCoverage[axis] = coverage;
  }
  return {
    sourceCount: count,
    ...(Object.keys(faceReference).length && { faceReference }),
    ...(Object.keys(faceCoverage).length && { faceCoverage }),
  };
}
