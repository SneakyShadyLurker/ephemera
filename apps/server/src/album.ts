import {
  albumPatchSchema,
  albumRemovalSchema,
  type albumSchema,
  type PictureSubject,
  pictureMemorySchema,
  picturePatchRequestSchema,
} from "@ephemera/core";
import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { CONTENT_TAG_HEADER } from "./content-tag.ts";
import { createGate } from "./gate.ts";
import { toKeptPicture } from "./images.ts";
import { errorClass, type Logger } from "./log.ts";
import { PICTURE_SIZES, type UserInstance } from "./persistence/store.ts";
import { answerUpdate, idParam, invalid, jsonLimit, notFound, removed } from "./routes.ts";
import { perUserMap, type UserEnv } from "./user.ts";

/*
 * A character's album (PRINCIPLES.md 1): the finished pictures of its chats,
 * character data from the moment they are kept. The scene run keeps them
 * (`pictureDue`); the owner captions, files and deletes them here. Every
 * answer is `no-store`, images included, so the browser's disk holds none.
 */

/** Pictures encoded at once, across all users: each decodes a PNG of up to a few megabytes. */
const encodings = createGate(2);

/** A finished picture's place in line is never given up: the chat may be gone, the picture stays. */
const stay = new AbortController().signal;

/** Pictures asked for and not stored yet, by id, each with the memory that tells its turn by now. */
const due = perUserMap<{ memoryId: string | undefined }>();

/** Every picture on its way into an album, across all users. */
const keeping = new Set<Promise<void>>();

/** Every picture finished so far is stored: an orderly stop waits for it (index.ts). */
export async function picturesKept(): Promise<void> {
  while (keeping.size > 0) await Promise.all(keeping);
}

/**
 * A picture a run is about to paint, under the id its tab chose. From here to
 * `release`, at the run's end, a memory that takes its turn is noted on it
 * (`filePictures`), whether or not there is a picture yet.
 */
export function pictureDue(
  user: UserInstance,
  log: Logger,
  asked: {
    id: string;
    characterId: string;
    /** The memory that told its turn as it was asked for. */
    memoryId: string | undefined;
  },
) {
  const { album } = user.stores;
  const { id, characterId } = asked;
  const waiting = due(user);
  const noted = { memoryId: asked.memoryId };
  waiting.set(id, noted);

  const store = async (subject: PictureSubject, painted: Uint8Array) => {
    const release = await encodings.enter(stay);
    try {
      const stored = album.add({ id, characterId, subject }, await toKeptPicture(painted));
      if (stored && noted.memoryId !== undefined) album.fileUnder(noted.memoryId, [id]);
    } catch (error) {
      log.error({ event: "album.keep", errorClass: errorClass(error) });
    } finally {
      release?.();
    }
  };

  return {
    /**
     * Keeps the finished picture when the character's album is on at this
     * moment: a switch turned off while it is encoded is for the next one. The
     * request that painted it makes it durable (`withUser`). It never throws:
     * one that cannot be encoded is logged by class, and only the chat has it.
     */
    keep(subject: PictureSubject, painted: Uint8Array): Promise<void> {
      if (!album.keeps(characterId)) return Promise.resolve();
      const kept: Promise<void> = store(subject, painted).finally(() => keeping.delete(kept));
      keeping.add(kept);
      return kept;
    },
    release() {
      if (waiting.get(id) === noted) waiting.delete(id);
    },
  };
}

/**
 * Files pictures under a memory of their character, one not stored yet as
 * soon as it is; false when none of them is there or due.
 */
export function filePictures(
  user: UserInstance,
  memoryId: string,
  ids: readonly string[],
): boolean {
  let filed = user.stores.album.fileUnder(memoryId, ids);
  const waiting = due(user);
  for (const id of ids) {
    const noted = waiting.get(id);
    if (noted === undefined) continue;
    noted.memoryId = memoryId;
    filed = true;
  }
  return filed;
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
    .post(
      "/characters/:id/remove",
      idParam,
      jsonLimit,
      zValidator("json", albumRemovalSchema, invalid),
      (c) =>
        answerAlbum(
          c,
          c.var.user.stores.album.remove(c.req.valid("param").id, c.req.valid("json").pictures),
        ),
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
        return removed(c, filePictures(c.var.user, memoryId, [id]));
      },
    )
    .get("/pictures/:id/image", idParam, zValidator("query", imageQuery, invalid), async (c) => {
      const { id } = c.req.valid("param");
      const { size } = c.req.valid("query");
      const image = await c.var.user.stores.album.image(id, size);
      if (image === undefined) return notFound(c);
      return c.body(new Uint8Array(image), 200, {
        "Content-Type": "image/webp",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
        // A kept picture never changes.
        [CONTENT_TAG_HEADER]: `${id}-${size}`,
      });
    });
}
