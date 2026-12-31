import { z } from "zod";
import { modelIdSchema } from "./chat.ts";
import { MEMORY_LIMITS } from "./memory/limits.ts";
import { contextLimitsSchema, contextWindowsSchema, perModel } from "./models.ts";
import { DEFAULT_PALETTE, PALETTE_CHOICES } from "./palettes.ts";
import { reasoningEffortSchema } from "./preset/reasoning.ts";
import { PROMPT_PROCESSING } from "./prompt/postprocess.ts";
import { artFamilySchema } from "./workflow/family.ts";

/*
 * UI settings: what the app comes back to after a reload. Not chat content
 * (PRINCIPLES.md 1): they persist on the server, never in the browser.
 */

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

/**
 * How the chat shows its character: the card's portrait, the portrait with
 * the 3D figure beside it, or the figure alone.
 */
export const CHAT_VIEWS = ["portrait", "both", "figure"] as const;
export type ChatView = (typeof CHAT_VIEWS)[number];

/** Poses offered both in Settings and in the 3D viewer. */
export const FIGURE_MOTIONS = ["idle", "standing", "turn", "walk", "bend"] as const;
export type FigureMotion = (typeof FIGURE_MOTIONS)[number];
export const FIGURE_VIEWS = ["front", "side", "back", "face"] as const;
export type FigureView = (typeof FIGURE_VIEWS)[number];

/**
 * A ComfyUI workflow for card portraits: a server file by its file name, or
 * a user's import as `user-<uuid>`. The server says which exist
 * (`ComfyuiWorkflowOption`).
 */
export const comfyuiWorkflowIdSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/** One workflow the owner can choose: its name on screen, its family and whose it is. */
export const comfyuiWorkflowOptionSchema = z.strictObject({
  id: comfyuiWorkflowIdSchema,
  name: z.string().min(1).max(128),
  family: artFamilySchema,
  scope: z.enum(["server", "user"]),
});
export type ComfyuiWorkflowOption = z.infer<typeof comfyuiWorkflowOptionSchema>;

const MAX_COMFYUI_URL_LENGTH = 2048;

/**
 * The owner's ComfyUI, or empty for none. Only http and https; no
 * credentials, query or fragment, since the client appends its own paths
 * and the token lives in the server environment (PRINCIPLES.md 2).
 */
const comfyuiBaseUrl = z.union([
  z.literal(""),
  z
    .url({ protocol: /^https?$/ })
    .max(MAX_COMFYUI_URL_LENGTH)
    .refine((value) => {
      const url = new URL(value);
      return url.username === "" && url.password === "" && url.search === "" && url.hash === "";
    }, "must be a plain http or https address"),
]);

const reference = z.uuid().nullable();

/** A whole number within one of the memory limits' ranges. */
const ranged = ({ min, max }: { min: number; max: number }) => z.number().int().min(min).max(max);

/** Post-processing set for models whose chat template needs it; a model not listed gets none. */
const promptProcessingSchema = perModel(
  z.enum(PROMPT_PROCESSING).exclude(["none"]),
  "post-processing settings",
);
export type PromptProcessingSettings = z.infer<typeof promptProcessingSchema>;

export const settingsSchema = z.strictObject({
  theme: z.enum(THEMES),
  /** A built-in palette or a saved custom one; the server refuses an empty slot. */
  palette: z.enum(PALETTE_CHOICES),
  /**
   * The room leans toward the portrait's hue in the chat and the creator's
   * art (portraits/atmosphere.ts); off, the palette shows as chosen.
   */
  atmosphere: z.boolean(),
  /** What a chat shows of its character; where no figure can be drawn the portrait stands alone. */
  chatView: z.enum(CHAT_VIEWS),
  /** The model replies use. */
  model: modelIdSchema.nullable(),
  /**
   * The model that starts writing image prompts; null uses each surface's own
   * default. A session's Prompt model still overrides it.
   */
  imagePromptModel: modelIdSchema.nullable(),
  /** The character chosen last. */
  characterId: reference,
  /** The persona chosen last. */
  personaId: reference,
  /** The persona new chats start as, unless the character goes with another. */
  defaultPersonaId: reference,
  promptPresetId: reference,
  samplerPresetId: reference,
  /** Windows the owner set for models the provider reports none for. */
  contextWindows: contextWindowsSchema,
  /**
   * The most of each model's window a prompt may use; a model not listed uses
   * `DEFAULT_CONTEXT_LIMIT`. A Settings value, never a preset value: an
   * imported preset's `openai_max_context` stays ignored.
   */
  contextLimits: contextLimitsSchema,
  promptProcessing: promptProcessingSchema,
  /** Reasoning shows open instead of collapsed. */
  reasoningOpen: z.boolean(),
  /** Thinking time for models that keep their reasoning hidden. */
  showHiddenReasoning: z.boolean(),
  /** Where card portraits are painted; empty leaves AI cards without art. */
  comfyuiBaseUrl,
  /** Chosen in Create with AI; the server refuses an id it has no graph for. */
  comfyuiWorkflow: comfyuiWorkflowIdSchema,
  /**
   * A new chat with a character opens on the memory's opening, the card's
   * greetings following as swipes; off, the card's greeting opens it.
   */
  memoryOpening: z.boolean(),
  /** The model memory calls use; null uses the reply's. */
  memoryModel: modelIdSchema.nullable(),
  /** The memory call's reasoning effort; null leaves it to the model. */
  memoryReasoning: reasoningEffortSchema.nullable(),
  /** Estimated tokens of unremembered turns that start a memory call. */
  memorySpanTokens: ranged(MEMORY_LIMITS.spanTokens),
  /** Newest turns a memory call leaves live. */
  memoryKeepTurns: ranged(MEMORY_LIMITS.keepTurns),
  /**
   * The most estimated tokens of a chat's episodes before the oldest merge
   * into a chapter; null leaves it to the window (`recapBudget`).
   */
  memoryRecapTokens: ranged(MEMORY_LIMITS.recapTokens).nullable(),
  /** Automatic chat casting only. Reading a character's sheet manually is independent. */
  castFrequency: z.enum(["every", "paired", "off"]),
  /** The model the cast keeper and the cast sheet use; null uses memory's (`castModelOf`). */
  castModel: modelIdSchema.nullable(),
  /** The cast calls' reasoning effort; null uses memory's (`castReasoningOf`). */
  castReasoning: reasoningEffortSchema.nullable(),
  /** The model that reads a card for 3D figures. Null follows the cast model. */
  figureModel: modelIdSchema.nullable(),
  /** Reasoning for figure extraction. Null follows the cast effort. */
  figureReasoning: reasoningEffortSchema.nullable(),
  /** Opening pose. Changing motion inside the viewer only affects that visit. */
  figureMotion: z.enum(FIGURE_MOTIONS),
  /** Null uses the usual framing for the opening pose and group size. */
  figureView: z.enum(FIGURE_VIEWS).nullable(),
});
export type Settings = z.infer<typeof settingsSchema>;

/** What a new installation starts with, and what a tab uses until the server answers. */
export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  palette: DEFAULT_PALETTE,
  atmosphere: false,
  chatView: "portrait",
  model: null,
  imagePromptModel: null,
  characterId: null,
  personaId: null,
  defaultPersonaId: null,
  promptPresetId: null,
  samplerPresetId: null,
  contextWindows: {},
  contextLimits: {},
  promptProcessing: {},
  reasoningOpen: false,
  showHiddenReasoning: false,
  comfyuiBaseUrl: "",
  comfyuiWorkflow: "h3-image",
  memoryOpening: true,
  memoryModel: null,
  memoryReasoning: null,
  memorySpanTokens: MEMORY_LIMITS.spanTokens.default,
  memoryKeepTurns: MEMORY_LIMITS.keepTurns.default,
  memoryRecapTokens: null,
  castFrequency: "every",
  castModel: null,
  castReasoning: null,
  figureModel: null,
  figureReasoning: null,
  figureMotion: "idle",
  figureView: null,
};

/**
 * The model that writes an image prompt: the session's own choice, else
 * Settings' image prompt model, else the surface's default (the card's, the
 * saved chat model, the chat's); null without any.
 */
export const imagePromptModelOf = (
  chosen: string | null,
  setting: Settings["imagePromptModel"],
  fallback: string | null,
): string | null => chosen ?? setting ?? fallback;

/** The model memory calls go to: the memory model, else the reply's; null without either. */
export const memoryModelOf = (settings: Pick<Settings, "memoryModel" | "model">): string | null =>
  settings.memoryModel ?? settings.model;

/**
 * The model cast calls go to: the cast model, else memory's, else the reply's;
 * background bookkeeping like memory, so it does not fall back to the reply's first.
 */
export const castModelOf = (
  settings: Pick<Settings, "castModel" | "memoryModel" | "model">,
): string | null => settings.castModel ?? memoryModelOf(settings);

/** The cast calls' reasoning effort, following the same chain as `castModelOf` up to memory's. */
export const castReasoningOf = (
  settings: Pick<Settings, "castReasoning" | "memoryReasoning">,
): Settings["castReasoning"] => settings.castReasoning ?? settings.memoryReasoning;

/** Only figure extraction uses these choices. Reading a missing cast sheet
 * still follows the cast settings. */
export const figureModelOf = (
  settings: Pick<Settings, "figureModel" | "castModel" | "memoryModel" | "model">,
): string | null => settings.figureModel ?? castModelOf(settings);

export const figureReasoningOf = (
  settings: Pick<Settings, "figureReasoning" | "castReasoning" | "memoryReasoning">,
): Settings["figureReasoning"] => settings.figureReasoning ?? castReasoningOf(settings);

export const settingsPatchSchema = settingsSchema.partial();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;
