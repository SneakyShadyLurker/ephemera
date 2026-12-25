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
import { createGate } from "./gate.ts";
import { toKeptPicture } from "./images.ts";
import { errorClass, type Logger } from "./log.ts";
import { PICTURE_SIZES, type UserInstance } from "./persistence/store.ts";
import { answerUpdate, idParam, invalid, jsonLimit, notFound, removed } from "./routes.ts";
import { perUserMap, type UserEnv } from "./user.ts";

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

/** Pictures being encoded, by id, each with the memory that took its turn meanwhile. */
const arriving = perUserMap<{ memoryId: string | undefined }>();

/** Every picture on its way into an album, across all users. */
const keeping = new Set<Promise<void>>();

/** Every picture finished so far is stored: an orderly stop waits for it (index.ts). */
export async function picturesKept(): Promise<void> {
  while (keeping.size > 0) await Promise.all(keeping);
}

/**
 * Keeps a finished picture of a character's chat under the id its tab chose,
 * when the character's album is on at this moment: a switch turned off while
 * it is encoded is for the next one. The request that painted it makes it
 * durable (`withUser`). It never throws: one that cannot be encoded is logged
 * by class, and only the chat then has it.
 */
export function keepPicture(
  user: UserInstance,
  log: Logger,
  {
    memoryId,
    ...of
  }: {
    id: string;
    characterId: string;
    subject: PictureSubject;
    /** The memory that told its turn as it was asked for. */
    memoryId: string | undefined;
  },
  painted: Uint8Array,
): Promise<void> {
  const { album } = user.stores;
  if (!album.keeps(of.characterId)) return Promise.resolve();
  const waiting = arriving(user);
  const arrival = { memoryId };
  waiting.set(of.id, arrival);
  const store = async () => {
    const release = await encodings.enter(stay);
    try {
      const stored = album.add(of, await toKeptPicture(painted));
      if (stored && arrival.memoryId !== undefined) album.fileUnder(arrival.memoryId, [of.id]);
    } catch (error) {
      log.error({ event: "album.keep", errorClass: errorClass(error) });
    } finally {
      release?.();
      waiting.delete(of.id);
    }
  };
  const kept: Promise<void> = store().finally(() => keeping.delete(kept));
  keeping.add(kept);
  return kept;
}

/**
 * Files pictures under a memory of their character, one still being encoded
 * as soon as it is stored; false when none of them is there or on its way.
 */
export function filePictures(
  user: UserInstance,
  memoryId: string,
  ids: readonly string[],
): boolean {
  let filed = user.stores.album.fileUnder(memoryId, ids);
  const waiting = arriving(user);
  for (const id of ids) {
    const arrival = waiting.get(id);
    if (arrival === undefined) continue;
    arrival.memoryId = memoryId;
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
