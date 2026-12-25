import { z } from "zod";
import { CAST_LIMITS } from "../cast/limits.ts";
import { isOneLine } from "../lines.ts";
import { revisionSchema, withRevision } from "../revision.ts";

/*
 * A character's album: the finished pictures of its chats, kept with the
 * character as its memories are (PRINCIPLES.md 1). A picture carries what it
 * is, when it was painted, the memory it belongs to and the owner's caption;
 * the prompt, the words and the chat it came from have no field here.
 */

export const ALBUM_LIMITS = {
  /** Characters of a caption, after trimming; one line, as under a print. */
  caption: 200,
  /** Pictures one memory call files under the memory it writes; later ones stay under their day. */
  filed: 200,
} as const;

/** The box a picture's small rendition covers, never enlarged: a phone's half-width leaf at 3x. */
export const ALBUM_PREVIEW = { width: 512, height: 768 } as const;

/**
 * Pictures are kept for every character until its owner turns the album off:
 * the one owner of this default, for a character whose switch was never moved.
 */
export const ALBUM_ON_BY_DEFAULT = true;

/** What a picture shows: a moment of the story, a photo someone in it took, or someone of the cast. */
export const PICTURE_KINDS = ["scene", "selfie", "photo", "portrait"] as const;
export type PictureKind = (typeof PICTURE_KINDS)[number];

const personSchema = z.string().trim().min(1).max(CAST_LIMITS.name).refine(isOneLine, "one line");

/** What a picture is of; only a portrait names its person. */
export const pictureSubjectSchema = z
  .strictObject({ kind: z.enum(PICTURE_KINDS), person: personSchema.nullable() })
  .refine(({ kind, person }) => (kind === "portrait") === (person !== null), {
    message: "a portrait, and nothing else, names its person",
  });
export type PictureSubject = z.infer<typeof pictureSubjectSchema>;

const captionSchema = z.string().trim().max(ALBUM_LIMITS.caption).refine(isOneLine, "one line");

export const pictureSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(PICTURE_KINDS),
  person: z.string().nullable(),
  /** The owner's words under it; empty for none. */
  caption: z.string(),
  /** The memory whose turns it was painted in; null until one is written, and once it is forgotten. */
  memoryId: z.uuid().nullable(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** What its images take on the server's disk. */
  bytes: z.number().int().nonnegative(),
  revision: revisionSchema,
  createdAt: z.number().int(),
});
export type Picture = z.infer<typeof pictureSchema>;

/** A character's album: whether new pictures are kept, and the kept ones, newest first. */
export const albumSchema = z.strictObject({
  enabled: z.boolean(),
  pictures: z.array(pictureSchema),
});
export type Album = z.infer<typeof albumSchema>;

/** Turning a character's album on or off. */
export const albumPatchSchema = z.strictObject({ enabled: z.boolean() });

/** The pictures to delete together, as the owner saw them; one kept since stays. */
export const albumRemovalSchema = z.strictObject({ pictures: z.array(z.uuid()) });

/** The one thing the owner writes on a picture. */
export const picturePatchSchema = z.strictObject({ caption: captionSchema });
export const picturePatchRequestSchema = withRevision(picturePatchSchema);

/** The memory a picture belongs to, by its id. */
export const pictureMemorySchema = z.strictObject({ memoryId: z.uuid() });

/** What a picture is called wherever it is named: `character` is the card's name. */
export function pictureLabel({ kind, person }: PictureSubject, character: string): string {
  if (kind === "portrait") return `Portrait of ${person ?? character}`;
  return kind === "scene" ? `Scene with ${character}` : `Photo of ${character}`;
}
