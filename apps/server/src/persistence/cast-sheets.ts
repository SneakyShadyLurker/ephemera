import { type CastSheet, castSheetWriteSchema } from "@ephemera/core";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./db.ts";
import { castSheets } from "./schema.ts";
import type { CastSheetStore } from "./store.ts";

/**
 * Characters' cast sheets (spec: character data derived from the card
 * alone, PRINCIPLES.md 1). Every write parses the core schema first, which
 * refuses volatile state; the row goes with its character.
 */
export function createCastSheetStore(db: Db): CastSheetStore {
  const stored = {
    characterId: castSheets.characterId,
    fingerprint: castSheets.fingerprint,
    entries: castSheets.entries,
    revision: castSheets.revision,
    updatedAt: castSheets.updatedAt,
  };

  const get = (characterId: string): CastSheet | null =>
    db.select(stored).from(castSheets).where(eq(castSheets.characterId, characterId)).get() ?? null;

  return {
    get,

    put(requestedId, input) {
      const characterId = z.uuid().parse(requestedId);
      const { fingerprint, entries } = castSheetWriteSchema.parse(input);
      const time = Date.now();
      return db
        .insert(castSheets)
        .values({ characterId, fingerprint, entries, createdAt: time, updatedAt: time })
        .onConflictDoUpdate({
          target: castSheets.characterId,
          set: { fingerprint, entries, revision: sql`${castSheets.revision} + 1`, updatedAt: time },
        })
        .returning(stored)
        .get();
    },
  };
}
