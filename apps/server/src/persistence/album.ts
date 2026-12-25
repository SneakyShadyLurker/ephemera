import {
  ALBUM_ON_BY_DEFAULT,
  albumPatchSchema,
  type Picture,
  picturePatchSchema,
  pictureSubjectSchema,
} from "@ephemera/core";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { type Db, deleteBy, rowExists } from "./db.ts";
import type { PortraitFiles } from "./portrait-files.ts";
import { revised } from "./revised.ts";
import { albums, characters, memories, pictures } from "./schema.ts";
import { type AlbumStore, keptPictureSchema } from "./store.ts";

/** A picture as the API answers it: everything but whose it is and where its files are. */
const PICTURE = {
  id: pictures.id,
  kind: pictures.kind,
  person: pictures.person,
  caption: pictures.caption,
  memoryId: pictures.memoryId,
  width: pictures.width,
  height: pictures.height,
  bytes: pictures.bytes,
  revision: pictures.revision,
  createdAt: pictures.createdAt,
};

/**
 * Characters' albums. A write parses what a picture is, its two WebPs and the
 * owner's caption, so neither a prompt nor a turn has a way in (PRINCIPLES.md
 * 1). Its images go to `files` beside the portraits, staged until the flush;
 * a deleted picture's, or a deleted character's, are collected by the flush
 * whose database image no longer names them.
 */
export function createAlbumStore(db: Db, files: PortraitFiles): AlbumStore {
  const exists = (characterId: string) => rowExists(db, characters, characters.id, characterId);

  const enabled = (characterId: string): boolean =>
    db
      .select({ enabled: albums.enabled })
      .from(albums)
      .where(eq(albums.characterId, characterId))
      .get()?.enabled ?? ALBUM_ON_BY_DEFAULT;

  const picture = (id: string): Picture | undefined =>
    db.select(PICTURE).from(pictures).where(eq(pictures.id, id)).get();

  const get: AlbumStore["get"] = (characterId) =>
    exists(characterId)
      ? {
          enabled: enabled(characterId),
          pictures: db
            .select(PICTURE)
            .from(pictures)
            .where(eq(pictures.characterId, characterId))
            // Two pictures of one millisecond keep the order they came in.
            .orderBy(desc(pictures.createdAt), desc(sql`rowid`))
            .all(),
        }
      : undefined;

  return {
    get,

    keeps: (characterId) => exists(characterId) && enabled(characterId),

    setEnabled(characterId, input) {
      const patch = albumPatchSchema.parse(input);
      return db.transaction(() => {
        if (!exists(characterId)) return undefined;
        db.insert(albums)
          .values({ characterId, ...patch })
          .onConflictDoUpdate({ target: albums.characterId, set: patch })
          .run();
        return get(characterId);
      });
    },

    add({ id, characterId, subject }, input) {
      const { kind, person } = pictureSubjectSchema.parse(subject);
      const { full, preview, width, height } = keptPictureSchema.parse(input);
      return db.transaction(() => {
        if (!exists(characterId) || picture(id) !== undefined) return false;
        db.insert(pictures)
          .values({
            id,
            characterId,
            kind,
            person,
            width,
            height,
            bytes: full.byteLength + preview.byteLength,
            file: files.put(full),
            previewFile: files.put(preview),
            createdAt: Date.now(),
          })
          .run();
        return true;
      });
    },

    update(id, input, expected) {
      const { caption } = picturePatchSchema.parse(input);
      return db.transaction(() =>
        revised(picture(id), expected, {
          apply: (row) => ({ ...row, caption }),
          compare: (row) => row,
          write: (_edited, revision) => {
            db.update(pictures).set({ caption, revision }).where(eq(pictures.id, id)).run();
            return picture(id);
          },
        }),
      );
    },

    fileUnder(memoryId, ids) {
      if (ids.length === 0) return false;
      const owner = db
        .select({ id: memories.characterId })
        .from(memories)
        .where(eq(memories.id, memoryId));
      return (
        db
          .update(pictures)
          .set({ memoryId })
          .where(and(inArray(pictures.id, [...ids]), eq(pictures.characterId, owner)))
          .returning({ id: pictures.id })
          .all().length > 0
      );
    },

    remove: (id) => deleteBy(db, pictures, pictures.id, id),

    removeAll(characterId, ids) {
      return db.transaction(() => {
        // One parameter, however many pictures an album holds.
        const named = sql`${pictures.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;
        db.delete(pictures)
          .where(and(eq(pictures.characterId, characterId), named))
          .run();
        return get(characterId);
      });
    },

    async image(id, size) {
      const row = db
        .select({ file: pictures.file, previewFile: pictures.previewFile })
        .from(pictures)
        .where(eq(pictures.id, id))
        .get();
      return row === undefined
        ? undefined
        : files.load(size === "full" ? row.file : row.previewFile);
    },
  };
}
