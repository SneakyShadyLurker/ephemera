import {
  type FigureProfile,
  type FigureProfileWrite,
  figureProfileWriteSchema,
} from "@ephemera/core";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { type Db, deleteBy } from "./db.ts";
import { revised } from "./revised.ts";
import { figureProfiles } from "./schema.ts";
import type { FigureProfileStore, Updated } from "./store.ts";

/**
 * Characters' persisted 3D anatomical profiles (card-derived character data
 * only, never chat content: PRINCIPLES.md 1). Validated through strict core
 * schemas on every write; cascades when the owning character is deleted.
 * Revision 0 is reserved strictly for row absence; inserted rows start at 1.
 */
export function createFigureProfileStore(db: Db): FigureProfileStore {
  const stored = {
    characterId: figureProfiles.characterId,
    appearanceHash: figureProfiles.appearanceHash,
    subjects: figureProfiles.subjects,
    revision: figureProfiles.revision,
    updatedAt: figureProfiles.updatedAt,
  };

  const get = (characterId: string): FigureProfile | null =>
    db
      .select(stored)
      .from(figureProfiles)
      .where(eq(figureProfiles.characterId, characterId))
      .get() ?? null;

  return {
    get,

    put(requestedId, input) {
      const characterId = z.uuid().parse(requestedId);
      const { appearanceHash, subjects } = figureProfileWriteSchema.parse(input);
      const time = Date.now();
      return db
        .insert(figureProfiles)
        .values({
          characterId,
          appearanceHash,
          subjects,
          revision: 1,
          createdAt: time,
          updatedAt: time,
        })
        .onConflictDoUpdate({
          target: figureProfiles.characterId,
          set: {
            appearanceHash,
            subjects,
            revision: sql`${figureProfiles.revision} + 1`,
            updatedAt: time,
          },
        })
        .returning(stored)
        .get();
    },

    patch(
      requestedId,
      expected,
      next: (current: FigureProfile | null) => FigureProfileWrite | undefined,
    ): Updated<FigureProfile> {
      const characterId = z.uuid().parse(requestedId);
      return db.transaction(() => {
        const current =
          db
            .select(stored)
            .from(figureProfiles)
            .where(eq(figureProfiles.characterId, characterId))
            .get() ?? null;
        if (current === null) {
          if (expected !== 0) return { status: "conflict", revision: 0 };
          const proposed = next(null);
          if (proposed === undefined) return { status: "missing" };
          const validated = figureProfileWriteSchema.parse(proposed);
          const time = Date.now();
          const created = db
            .insert(figureProfiles)
            .values({
              characterId,
              appearanceHash: validated.appearanceHash,
              subjects: validated.subjects,
              revision: 1,
              createdAt: time,
              updatedAt: time,
            })
            .returning(stored)
            .get();
          return { status: "updated", value: created };
        }
        const proposed = next(current);
        if (proposed === undefined) return { status: "missing" };
        const validated = figureProfileWriteSchema.parse(proposed);
        // Allow a first edit (revision 0) to layer cleanly onto an unedited revision-1 baseline
        // created concurrently by background analysis for the same appearance, while conflicting
        // user edits still return 409.
        const effectiveExpected =
          expected === 0 &&
          current.revision === 1 &&
          current.appearanceHash === validated.appearanceHash &&
          current.subjects.every((s) => s.overrides === undefined && s.portraitFace === undefined)
            ? current.revision
            : expected;
        return revised(current, effectiveExpected, {
          apply: () => ({ appearanceHash: validated.appearanceHash, subjects: validated.subjects }),
          compare: (row) => ({ appearanceHash: row.appearanceHash, subjects: row.subjects }),
          write: (nextState, revision) => {
            const time = Date.now();
            db.update(figureProfiles)
              .set({
                appearanceHash: nextState.appearanceHash,
                subjects: nextState.subjects,
                revision,
                updatedAt: time,
              })
              .where(eq(figureProfiles.characterId, characterId))
              .run();
            return {
              characterId,
              appearanceHash: nextState.appearanceHash,
              subjects: nextState.subjects,
              revision,
              updatedAt: time,
            };
          },
        });
      });
    },

    remove(characterId: string): boolean {
      return deleteBy(db, figureProfiles, figureProfiles.characterId, characterId);
    },
  };
}
