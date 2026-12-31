import { type FaceRegion, faceSources } from "./face-references.ts";

// Regional observations are weak hints for missing dimensions. Each row
// holds adult stature (cm) and sitting height / stature, female then male.
// The two surveys have different coverage. Pool the latter where sparse.
// The samples, groupings and conversions are documented in docs/FIGURE.md.
type Pair = readonly [female: number, male: number];
const EUROPE: Pair = [0.5285, 0.5233];
const LATIN_AMERICA: Pair = [0.5324, 0.5277];
const WEST_ASIA_NORTH_AFRICA: Pair = [0.5247, 0.5233];
const SUB_SAHARAN: Pair = [0.5068, 0.507];
const ASIA: Pair = [0.525, 0.518];

type Reference = readonly [pattern: RegExp, stature: Pair, sitting: Pair, face: FaceRegion];
const NORTH_AMERICA: Pair = [0.5262, 0.5231];
const REFERENCES: readonly Reference[] = [
  [
    /\b(?:nordics?|scandinavian?|swedish|norwegian|danish|finnish|icelandic)\b/,
    [167.6, 181.1],
    EUROPE,
    "nordic",
  ],
  [/\b(?:baltics?|estonian|latvian|lithuanian)\b/, [168.4, 181.6], EUROPE, "baltic"],
  [
    /\b(?:western european|austrian|belgian|french|german|irish|dutch|swiss|british|english|welsh|scottish)\b/,
    [165.5, 179.5],
    EUROPE,
    "westEurope",
  ],
  [
    /\b(?:southern european|greek|italian|sicilian|portuguese|spanish)\b/,
    [162.7, 176],
    EUROPE,
    "southEurope",
  ],
  [
    /\b(?:eastern european|slavic|belarusian|bulgarian|croatian|czech|hungarian|polish|romanian|russian|serbian|slovak|slovenian|ukrainian)\b/,
    [166.1, 179.2],
    EUROPE,
    "eastEurope",
  ],
  [/\b(?:north american?|canadian)\b/, [164, 177.8], NORTH_AMERICA, "northAmerica"],
  [
    /\b(?:central american?|costa rican|salvadoran|guatemalan|honduran|mexican|nicaraguan|panamanian)\b/,
    [156.4, 169.9],
    LATIN_AMERICA,
    "centralAmerica",
  ],
  [
    /\b(?:south american?|argentin(?:e|ian)|bolivian|brazilian|chilean|colombian|ecuadorian|paraguayan|peruvian|uruguayan|venezuelan)\b/,
    [158.8, 171.9],
    LATIN_AMERICA,
    "southAmerica",
  ],
  [
    /\b(?:caribbean|west indian|cuban|dominican|haitian|jamaican|puerto rican|trinidadian)\b/,
    [162.1, 175.5],
    LATIN_AMERICA,
    "caribbean",
  ],
  [
    /\b(?:(?<!south )east asian?|chinese|japanese|mongolian|korean)\b/,
    [161.3, 173.5],
    [0.545, 0.5395],
    "eastAsia",
  ],
  [
    /\b(?:south ?east asian?|cambodian|indonesian|laotian|malaysian|burmese|filipin[oa]|singaporean|thai|vietnamese)\b/,
    [156.4, 167.7],
    [0.526, 0.5172],
    "southeastAsia",
  ],
  [
    /\b(?:south asian?|bangladeshi|bhutanese|(?<!american |native |west )indian|nepali|pakistani|sri lankan|tamil|punjabi|bengali)\b/,
    [154.3, 166.4],
    [0.5185, 0.5141],
    "southAsia",
  ],
  [
    /\b(?:central asian?|kazakh(?:stani)?|kyrgyz|tajik|turkmen|uzbek)\b/,
    [160.6, 172.2],
    ASIA,
    "centralAsia",
  ],
  [
    /\b(?:west asian?|middle eastern|armenian|iranian|persian|iraqi|israeli|jordanian|lebanese|saudi|syrian|turkish)\b/,
    [160.6, 174.6],
    WEST_ASIA_NORTH_AFRICA,
    "westAsia",
  ],
  [
    /\b(?:north african?|algerian|egyptian|libyan|moroccan|tunisian)\b/,
    [161.7, 175.8],
    WEST_ASIA_NORTH_AFRICA,
    "northAfrica",
  ],
  [
    /\b(?:(?:west|central) african?|beninese|burkinab[eé]|cameroonian|congolese|ghanaian|malian|nigerien|nigerian|senegalese|togolese)\b/,
    [159.7, 171.4],
    SUB_SAHARAN,
    "westAfrica",
  ],
  [
    /\b(?:east african?|burundian|ethiopian|kenyan|rwandan|somali|sudanese|tanzanian|ugandan)\b/,
    [158, 169],
    SUB_SAHARAN,
    "eastAfrica",
  ],
  [
    /\b(?:south(?:ern)? african?|botswanan|mozambican|namibian|zambian|zimbabwean)\b/,
    [158.9, 169.2],
    SUB_SAHARAN,
    "southAfrica",
  ],
];

const GENERAL: readonly Reference[] = [
  [/\beurope(?:an)?\b/, [166, 179.4], EUROPE, "europe"],
  [/\b(?:latin american?|latin[oax])\b/, [158.9, 172.2], LATIN_AMERICA, "latinAmerica"],
  [/^american$/, [164, 177.8], NORTH_AMERICA, "northAmerica"],
  [/\basian?\b/, [158.4, 170.7], ASIA, "asia"],
  [/\bafrican?\b(?! american)/, [159.4, 171.1], [0.5082, 0.5063], "africa"],
];

/** Only read the subject's own background field. A name, a place in
 * the story, skin colour and face coefficients never choose a body. */
export function regionalReferences(background: string, male: number) {
  const text = background
    .toLowerCase()
    .trim()
    .replace(/[-‐‑–\s]+/g, " ");
  const found = new Set<Reference>();
  const parts = text.split(/\s*(?:[,/+;&]|\band\b)\s*/).map((part) => {
    const matches = ([pattern]: Reference) => pattern.test(part);
    const specific = REFERENCES.filter(matches);
    const rows = specific.length ? specific : GENERAL.filter(matches);
    let unmatched = part;
    const regions = rows.flatMap((row) => {
      found.add(row);
      const terms = new RegExp(row[0].source, "g");
      unmatched = unmatched.replace(terms, " ");
      return (part.match(terms) ?? [part]).map((label) => ({ region: row[3], label }));
    });
    return { text: part, unmatched, regions };
  });
  return { frame: frameReference([...found], male), ...faceSources(parts, male) };
}

function frameReference(rows: Reference[], male: number) {
  if (!rows.length) return undefined;
  const mean = (key: 1 | 2) =>
    rows.reduce((sum, row) => {
      const [f, m] = row[key];
      return sum + f + (m - f) * male;
    }, 0) / rows.length;
  const stature = mean(1);
  // ANSUR II conditional leg-length slope is about -0.83 cm per cm
  // seated at fixed height. Halve the group effect and express it in
  // the fitter's leg units (~3.56 cm). A local description replaces it.
  const [f, m] = NORTH_AMERICA;
  const shift = (f + male * (m - f) - mean(2)) * stature * 0.83 * 0.5;
  return { stature, legRatio: shift / 3.56 };
}
