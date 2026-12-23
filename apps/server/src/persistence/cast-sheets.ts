import { type CastSheet, castChangesSchema, castSheetWriteSchema } from "@ephemera/core";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./db.ts";
import { castSheets } from "./schema.ts";
import type { CastSheetStore } from "./store.ts";

/** Openings a sheet keeps, the newest: more than a card's greetings in use, few enough to stay small. */
const OPENINGS = 16;

/**
 * Characters' cast sheets (spec: character data derived from the card
 * alone, PRINCIPLES.md 1). Every write parses the core schema first, and a
 * sheet's refuses volatile state: how people stand is kept only as the card's
 * own greetings place them, in its openings. The row goes with its character.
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

  const openingsOf = (characterId: string) =>
    db
      .select({ openings: castSheets.openings, revision: castSheets.revision })
      .from(castSheets)
      .where(eq(castSheets.characterId, characterId))
      .get();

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
          set: {
            fingerprint,
            entries,
            // Read over the sheet this one replaces.
            openings: {},
            revision: sql`${castSheets.revision} + 1`,
            updatedAt: time,
          },
        })
        .returning(stored)
        .get();
    },

    opening: (characterId, key) => openingsOf(characterId)?.openings[key] ?? null,

    putOpening(characterId, revision, key, input) {
      const changes = castChangesSchema.parse(input);
      const row = openingsOf(characterId);
      if (row === undefined || row.revision !== revision) return false;
      const { [key]: _old, ...others } = row.openings;
      const openings = Object.fromEntries(
        [...Object.entries(others), [key, changes] as const].slice(-OPENINGS),
      );
      db.update(castSheets)
        .set({ openings })
        .where(and(eq(castSheets.characterId, characterId), eq(castSheets.revision, revision)))
        .run();
      return true;
    },
  };
}
