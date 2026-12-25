import {
  albumPatchSchema,
  type albumSchema,
  type PictureSubject,
  pictureMemorySchema,
  picturePatchRequestSchema,
} from "@ephemera/core";
import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { createGate } from "./gate.ts";
import { toKeptPicture } from "./images.ts";
import { errorClass, type Logger } from "./log.ts";
import { PICTURE_SIZES, type UserInstance } from "./persistence/store.ts";
import { answerUpdate, idParam, invalid, jsonLimit, notFound, removed } from "./routes.ts";
import type { UserEnv } from "./user.ts";

/*
 * A character's album (PRINCIPLES.md 1): the finished pictures of its chats,
 * character data from the moment they are kept. The scene run keeps them
 * (`keepPicture`); the owner captions, files and deletes them here. Every
 * answer is `no-store`, images included, so the browser's disk holds none.
 */

/** Pictures encoded at once, across all users: each decodes a PNG of up to a few megabytes. */
const encodings = createGate(2);

/** A finished picture's place in line is never given up: the chat may be gone, the picture stays. */
const stay = new AbortController().signal;

/**
 * Keeps a finished picture of a character's chat: encoded, inserted and
 * durable before the answer, its id. Undefined when it is not to be kept (the
 * album is off, the character is gone). Null when it could not be, logged by
 * class: then nothing of it is stored, and the chat still has the picture.
 */
export async function keepPicture(
  user: UserInstance,
  log: Logger,
  characterId: string,
  subject: PictureSubject,
  painted: Uint8Array,
): Promise<string | null | undefined> {
  const { album } = user.stores;
  if (!album.keeps(characterId)) return undefined;
  const release = await encodings.enter(stay);
  let id: string | undefined;
  try {
    id = album.add(characterId, subject, await toKeptPicture(painted));
    if (id !== undefined) await user.flushIfDirty();
    return id;
  } catch (error) {
    // A failed flush is retried with the next one, which must not store what was called lost.
    if (id !== undefined) album.remove(id);
    log.error({ event: "album.keep", errorClass: errorClass(error) });
    return null;
  } finally {
    release?.();
  }
}

const imageQuery = z.object({ size: z.enum(PICTURE_SIZES).default("preview") });

/** The album as it stands, or 404 for an unknown character. */
const answerAlbum = (c: Context, album: z.output<typeof albumSchema> | undefined) =>
  album === undefined ? notFound(c) : c.json(album, 200);

export function createAlbumApi() {
  return new Hono<UserEnv>()
    .get("/characters/:id", idParam, (c) =>
      answerAlbum(c, c.var.user.stores.album.get(c.req.valid("param").id)),
    )
    .patch(
      "/characters/:id",
      idParam,
      jsonLimit,
      zValidator("json", albumPatchSchema, invalid),
      (c) =>
        answerAlbum(
          c,
          c.var.user.stores.album.setEnabled(c.req.valid("param").id, c.req.valid("json")),
        ),
    )
    .delete("/characters/:id", idParam, (c) =>
      answerAlbum(c, c.var.user.stores.album.clear(c.req.valid("param").id)),
    )
    .patch(
      "/pictures/:id",
      idParam,
      jsonLimit,
      zValidator("json", picturePatchRequestSchema, invalid),
      (c) => {
        const { revision, ...patch } = c.req.valid("json");
        return answerUpdate(
          c,
          c.var.user.stores.album.update(c.req.valid("param").id, patch, revision),
        );
      },
    )
    .put(
      "/pictures/:id/memory",
      idParam,
      jsonLimit,
      zValidator("json", pictureMemorySchema, invalid),
      (c) => {
        const { id } = c.req.valid("param");
        const { memoryId } = c.req.valid("json");
        // 204 once it is filed, 404 when the picture or that memory is gone.
        return removed(c, c.var.user.stores.album.fileUnder(memoryId, [id]));
      },
    )
    .delete("/pictures/:id", idParam, (c) =>
      removed(c, c.var.user.stores.album.remove(c.req.valid("param").id)),
    )
    .get("/pictures/:id/image", idParam, zValidator("query", imageQuery, invalid), async (c) => {
      const image = await c.var.user.stores.album.image(
        c.req.valid("param").id,
        c.req.valid("query").size,
      );
      if (image === undefined) return notFound(c);
      return c.body(new Uint8Array(image), 200, {
        "Content-Type": "image/webp",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
      });
    });
}
