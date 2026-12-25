import type { CastAnchorField, CastStateField } from "@ephemera/core";

/**
 * Field names: for assistive technology in the cast record's reading mode,
 * visible labels in its edit mode and on the memory notebook's cast.
 */
export const CAST_FIELD_LABELS: Record<CastAnchorField | CastStateField, string> = {
  age: "Age",
  ethnicity: "Ethnicity",
  skin: "Skin",
  face: "Face",
  experience: "Sexual experience",
  relationship: "Relationship",
  height: "Height",
  weight: "Weight",
  build: "Build",
  hair: "Hair",
  eyes: "Eyes",
  breasts: "Breasts",
  genitals: "Sex",
  ass: "Ass",
  personality: "Personality",
  fetishes: "Fetishes",
  taboos: "Taboos",
  outfit: "Outfit",
  disarray: "Clothing state",
  position: "Position",
  activity: "Activity",
  mood: "Mood",
  arousal: "Arousal",
  injuries: "Injuries",
  intoxication: "Intoxication",
};
