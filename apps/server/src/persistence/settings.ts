import {
  customPaletteSlot,
  DEFAULT_SETTINGS,
  isCustomPalette,
  type PaletteChoice,
  type Settings,
  type SettingsPatch,
  settingsPatchSchema,
} from "@ephemera/core";
import { and, desc, eq } from "drizzle-orm";
import { type Db, rowExists } from "./db.ts";
import {
  characters,
  customPalettes,
  personas,
  promptPresets,
  SETTINGS_ROW_ID,
  samplerPresets,
  settings,
} from "./schema.ts";
import type { SettingsStore } from "./store.ts";

/**
 * Resets a single settings column from `from` to `to` and bumps `updatedAt`,
 * used inside delete transactions when the currently selected preset, palette
 * or workflow is removed.
 */
export function fallbackSetting<
  K extends "promptPresetId" | "samplerPresetId" | "palette" | "comfyuiWorkflow",
>(db: Db, column: K, from: string, to: string): void {
  db.update(settings)
    .set({ [column]: to, updatedAt: Date.now() })
    .where(and(eq(settings.id, SETTINGS_ROW_ID), eq(settings[column], from)))
    .run();
}

/*
 * The one settings row (PRINCIPLES.md 1: UI settings, never chat content).
 * Every write parses the strict settings patch; references must name rows
 * that exist, and clear themselves when those rows are deleted. A custom
 * palette must be saved in its slot to be chosen. A new row starts on the
 * server's default workflow (the workflow registry's) and its default reply
 * model, if any; an existing row keeps its own.
 */
export function createSettingsStore(
  db: Db,
  defaultWorkflow: string = DEFAULT_SETTINGS.comfyuiWorkflow,
  defaultModel?: string,
): SettingsStore {
  const latest = (table: typeof promptPresets | typeof samplerPresets) =>
    db.select({ id: table.id }).from(table).orderBy(desc(table.updatedAt)).limit(1).get()?.id ??
    null;

  const row = () => db.select().from(settings).where(eq(settings.id, SETTINGS_ROW_ID)).get();

  const values = ({ id: _id, updatedAt: _updatedAt, ...rest }: typeof settings.$inferSelect) =>
    // A retired selection cleared by migration follows the configured default.
    ({ ...rest, comfyuiWorkflow: rest.comfyuiWorkflow || defaultWorkflow }) satisfies Settings;

  /** Reads the row, creating it, or pointing it at a preset, when needed. */
  const get = (): Settings => {
    const current = row();
    const promptPresetId = current?.promptPresetId ?? latest(promptPresets);
    const samplerPresetId = current?.samplerPresetId ?? latest(samplerPresets);
    if (
      current !== undefined &&
      current.promptPresetId === promptPresetId &&
      current.samplerPresetId === samplerPresetId
    ) {
      return values(current);
    }
    db.insert(settings)
      .values({
        id: SETTINGS_ROW_ID,
        ...DEFAULT_SETTINGS,
        model: defaultModel ?? null,
        comfyuiWorkflow: defaultWorkflow,
        promptPresetId,
        samplerPresetId,
        updatedAt: Date.now(),
      })
      .onConflictDoUpdate({ target: settings.id, set: { promptPresetId, samplerPresetId } })
      .run();
    const saved = row();
    if (saved === undefined) throw new Error("settings row missing");
    return values(saved);
  };

  const exists = (
    table: typeof characters | typeof personas | typeof promptPresets | typeof samplerPresets,
    id: string | null | undefined,
  ) => id === undefined || id === null || rowExists(db, table, table.id, id);

  /** A built-in palette always exists; a custom one only once its slot is saved. */
  const paletteExists = (palette: PaletteChoice | undefined) =>
    palette === undefined ||
    !isCustomPalette(palette) ||
    rowExists(db, customPalettes, customPalettes.slot, customPaletteSlot(palette));

  return {
    get: () => db.transaction(get),

    update(input: SettingsPatch): Settings | undefined {
      const patch = settingsPatchSchema.parse(input);
      return db.transaction(() => {
        get();
        const known =
          exists(characters, patch.characterId) &&
          exists(personas, patch.personaId) &&
          exists(personas, patch.defaultPersonaId) &&
          exists(promptPresets, patch.promptPresetId) &&
          exists(samplerPresets, patch.samplerPresetId) &&
          paletteExists(patch.palette);
        if (!known) return undefined;
        db.update(settings)
          .set({ ...patch, updatedAt: Date.now() })
          .where(eq(settings.id, SETTINGS_ROW_ID))
          .run();
        return get();
      });
    },
  };
}
