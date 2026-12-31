import { z } from "zod";

/** Counts come from the card, never guesses about names in prose or the chat. */
export interface PictureRequirements {
  people?: number;
  title?: string | null;
  directed?: boolean;
  diptych?: boolean;
  /** A scene's moment, which is always a POV shot. */
  pov?: boolean;
  /** A selfie or photo developed from the chat. */
  photo?: boolean;
}

// Check the writer's top-level signal before a schema strips unknown keys.
// Treating a misspelling as an absent flag could attach a portrait to an empty view or non-card photo.
export function malformedViewKey(answer: unknown): boolean {
  return (
    answer !== null &&
    typeof answer === "object" &&
    Object.keys(answer).some((key) => key !== "viewOnly" && /^view[\\_ -]*only$/i.test(key.trim()))
  );
}

export function malformedNoPortraitKey(answer: unknown): boolean {
  return (
    answer !== null &&
    typeof answer === "object" &&
    Object.keys(answer).some(
      (key) => key !== "noPortrait" && /^no[\\_ -]*portrait$/i.test(key.trim()),
    )
  );
}

// An unrelated direction (such as time of day) must not relax the composition checks.
export const changedFields = z
  .array(z.enum(["people", "title", "views"]))
  .max(3)
  .optional();
export const changesRule = (layout: "photo" | "group" | "poster" | "diptych") =>
  `Only if the owner's direction explicitly changes the composition, add a top-level "changed" array listing the affected fields ("people" for a different number of people${layout === "poster" ? ', "title" for different lettering' : layout === "diptych" ? ', "views" for different panels' : ""}). Otherwise omit it.`;
export const IDENTITY =
  'In "identity" give the one shared description of build, face, hair, clothing and identifying features. Keep it compact. Give only the visible pose, expression and details particular to each view in that view’s entry. If the direction changes the head count or replaces the two views, use "changed" as below, omit identity and view markers and describe each person fully instead.';

export function pairedViews(expected: PictureRequirements, changed: z.infer<typeof changedFields>) {
  return expected.diptych && !changed?.includes("views") && !changed?.includes("people");
}

export function matchesPicture(
  expected: PictureRequirements,
  changed: z.infer<typeof changedFields>,
  people: number,
  title?: string,
): boolean {
  if (changed?.length && !expected.directed) return false;
  if (
    expected.people !== undefined &&
    !changed?.includes("people") &&
    !changed?.includes("views") &&
    people !== expected.people
  )
    return false;
  if (changed?.includes("views") && !expected.diptych) return false;
  if (changed?.includes("title") && expected.title === undefined) return false;
  if (expected.title === undefined || changed?.includes("title")) return true;
  // Long titles can be stacked at an existing word boundary.
  return expected.title === null
    ? title === undefined
    : title !== undefined && title.replace(/\r?\n/g, " ") === expected.title.replace(/\r?\n/g, " ");
}

/** Estimate the encoder input after serialization, including duplicate identities, keys and escapes. */
export function estimatedImageTokens(prompt: string): number {
  let tokens = 16;
  for (const [part] of prompt.matchAll(/[A-Za-z]+|\d{1,3}|[^\s]/gu)) {
    tokens += /^[A-Za-z]/.test(part)
      ? Math.ceil(part.length / 4)
      : part.charCodeAt(0) > 127
        ? 2
        : 1;
  }
  return tokens;
}

/*
 * Closes what every image model reads about the whole picture, whatever its
 * family, surface or graph. Core adds it after the writer's answer, so the
 * metaprompts never mention it and no writer can drop or reword it.
 */
const REALISM =
  "Highly realistic anatomy and anatomical details. Realistic skin details including subtle natural imperfections.";

export const withRealism = (text: string) =>
  `${text}${/[.!?…]["'”’)]*$/.test(text) ? "" : "."} ${REALISM}`;

/*
 * A scene's moment is a POV shot, and the image model must read the keyword.
 * The metaprompts ask for it; an answer that left it out opens with it here.
 */
export const withPov = (text: string) =>
  /\bPOV\b/.test(text) ? text : `A POV shot, seen through the viewer's own eyes. ${text}`;

export const REPAIR_ART =
  "Rebuild one complete valid answer from the original notes and instructions. Check the requested people, views, shared identity, exact title, field names and placement. Keep descriptions concise. Remove repetition and secondary scenery before shortening any identifying details or action. Return only the requested answer.";

/* The same where the graph reads prose, without the words on fields and placement that suggest JSON. */
export const REPAIR_PROSE =
  "Write one complete answer again from the original notes and instructions, in plain text as they ask, never as JSON or with field names. Return only the requested answer.";
