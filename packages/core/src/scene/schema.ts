import { z } from "zod";
import { CAST_LIMITS } from "../cast/limits.ts";
import { modelIdSchema } from "../chat.ts";
import {
  creatorArtStatusSchema,
  creatorKindSchema,
  creatorReasoningSchema,
} from "../creator/schema.ts";
import { isOneLine } from "../lines.ts";
import { comfyuiWorkflowIdSchema } from "../settings.ts";
import { ORIGIN_MATCHES } from "../workflow/origin.ts";
import { SCENE_LIMITS } from "./limits.ts";
import { PHOTO_KINDS } from "./photo.ts";

/** What a picture is of besides the chat's current moment or a photo it talks about. */
export const SCENE_FOCUSES = ["passage", "person"] as const;
export type SceneFocus = (typeof SCENE_FOCUSES)[number];

/**
 * `POST /api/scene`: write an image prompt for the chat's current moment,
 * then paint one picture. Its events are the art stream's, with one image.
 */
export const sceneRequestSchema = z
  .strictObject({
    model: modelIdSchema,
    cacheKey: z.uuid().exactOptional(),
    /** How long the model thinks before writing; absent, its default. */
    reasoning: creatorReasoningSchema,
    /** The workflow to paint with, refused without a graph on the server; absent, the saved one. */
    workflow: comfyuiWorkflowIdSchema.optional(),
    /** The chat's character, whose portrait the server loads from the requester's own store. */
    characterId: z.uuid(),
    /** The finished picture's id in the character's album, chosen by the tab: a new one each run. */
    picture: z.uuid(),
    /** The memory that tells the turn it is of already; the album files the picture under it. */
    memoryId: z.uuid().exactOptional(),
    /** The card's kind as the tab read it; the server reads the stored card's own. */
    kind: creatorKindSchema,
    /** A photo the excerpt talks about, painted instead of its current moment; absent for the moment. */
    photo: z.enum(PHOTO_KINDS).exactOptional(),
    /**
     * `passage`: the moment a chosen passage tells, quoted in the source. `person`: a portrait of
     * someone of the cast, from what the player knows of them alone; the source is those notes.
     */
    focus: z.enum(SCENE_FOCUSES).exactOptional(),
    /** Who a portrait is of, for the album; nothing is painted from it. */
    person: z.string().trim().min(1).max(CAST_LIMITS.name).refine(isOneLine).exactOptional(),
    /**
     * What `sceneSource` made in the tab: the notes, the names and the excerpt; for a person,
     * `castPersonNotes`. Chat content.
     */
    source: z.string().trim().min(1).max(SCENE_LIMITS.sourceLength),
  })
  .refine(({ photo, focus }) => photo === undefined || focus === undefined, {
    message: "a photo has no focus",
  })
  .refine(({ focus, person }) => (focus === "person") === (person !== undefined), {
    message: "a portrait, and nothing else, names its person",
  });
export type SceneRequest = z.infer<typeof sceneRequestSchema>;

/**
 * `GET /api/scene/workflow/:characterId`: `chosen` is Session's choice beside the portrait of
 * version `portrait`, and `fallback` the tab's Settings choice. A workflow deleted meanwhile
 * counts as absent, and so does a choice made beside another portrait.
 */
export const sceneWorkflowQuerySchema = z.strictObject({
  chosen: comfyuiWorkflowIdSchema.optional(),
  portrait: z.coerce.number().int().optional(),
  fallback: comfyuiWorkflowIdSchema.optional(),
});

/** The workflow a character's chat pictures are painted with, and whether it can paint now. */
export const sceneWorkflowSchema = z.strictObject({
  workflow: comfyuiWorkflowIdSchema,
  /**
   * `chosen`, or how it follows from what the card's portrait was painted with
   * (`closestWorkflows`); `default` when nothing close can paint, null without a record.
   */
  match: z.enum(["chosen", ...ORIGIN_MATCHES, "default"]).nullable(),
  status: creatorArtStatusSchema,
});
export type SceneWorkflow = z.infer<typeof sceneWorkflowSchema>;
