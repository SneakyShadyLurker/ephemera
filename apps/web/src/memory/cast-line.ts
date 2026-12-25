import {
  CAST_ANCHOR_FIELDS,
  type CastAnchorField,
  type CastGender,
  readMemoryCastLine,
} from "@ephemera/core";

/*
 * The notebook's cast lines as the owner reads and edits them: a stored line
 * is one JSON object, and only one that reads as a remembered person
 * (`readMemoryCastLine`, the reader that seeds a chat) is a name, a gender and
 * fixed details here, written back in the same shape. Any other line stays
 * raw text.
 */

export const CAST_GENDERS: readonly CastGender[] = ["female", "male", "other"];

/** By field, what the owner's persona knows of a person: `true` for the detail as written. */
export type CastLineKnown = Readonly<Partial<Record<CastAnchorField, string | true>>>;

/** A person as edited: the name, the gender and the details set, and what of them is known. */
export interface CastLinePerson {
  fields: Readonly<Record<string, string>>;
  known: CastLineKnown;
}

/** A person with nothing set yet. */
export const NEW_PERSON: CastLinePerson = { fields: { name: "", gender: "female" }, known: {} };

/** The person in a stored line, or null when it does not read as one that seeds a chat. */
export function castLinePerson(line: string): CastLinePerson | null {
  const person = readMemoryCastLine(line);
  if (person === null) return null;
  const { known = {}, ...details } = person;
  return {
    fields: Object.fromEntries(
      Object.entries(details).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
    known,
  };
}

/** What is known of a person, by field in the anchor's order, as it reads: a detail left empty is not known by `true`. */
export const castLineKnown = ({ fields, known }: CastLinePerson): [CastAnchorField, string][] =>
  CAST_ANCHOR_FIELDS.flatMap((field) => {
    const said = known[field];
    const text = (said === true ? fields[field] : said)?.trim() ?? "";
    return text === "" ? [] : [[field, text]];
  });

/** The person without what is known of `field`: the story tells it again. */
export function castLineForget(person: CastLinePerson, field: CastAnchorField): CastLinePerson {
  const { [field]: _forgotten, ...known } = person.known;
  return { ...person, known };
}

/**
 * The line for an edited person: name, gender, then the details in the
 * anchor's order, empty details left out, and what is known of them. A person
 * with no name yet is unfinished, a blank line, which is not saved.
 */
export function castLineText(person: CastLinePerson): string {
  const { fields, known } = person;
  if ((fields.name ?? "").trim() === "") return "";
  const kept = castLineKnown(person).map(([field]) => [field, known[field]]);
  return JSON.stringify({
    ...Object.fromEntries(
      ["name", "gender", ...CAST_ANCHOR_FIELDS].flatMap((key) => {
        const value = fields[key];
        return value === undefined || (key !== "gender" && value.trim() === "")
          ? []
          : [[key, value]];
      }),
    ),
    ...(kept.length === 0 ? {} : { known: Object.fromEntries(kept) }),
  });
}

/** The details set on a person, in the anchor's order. */
export const castLineDetails = ({ fields }: CastLinePerson): CastAnchorField[] =>
  CAST_ANCHOR_FIELDS.filter((field) => (fields[field] ?? "").trim() !== "");

/**
 * The length of a person's line once named: one with no name yet is
 * measured with a one-letter name, so their details keep within a line's
 * limit before the name comes and the name's first letter still fits.
 */
export const castLineLength = (person: CastLinePerson): number =>
  castLineText(
    (person.fields.name ?? "").trim() === ""
      ? { ...person, fields: { ...person.fields, name: "x" } }
      : person,
  ).length;
