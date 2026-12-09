import type { PromptProcessingSettings } from "@ephemera/core";

export type PromptProcessingMode = PromptProcessingSettings[string];

/** Display names for prompt post-processing modes shared by Settings and the prompt inspector. */
export const POST_PROCESSING_LABELS: Record<PromptProcessingMode, string> = {
  merge: "Merge consecutive roles",
  semiStrict: "One system message",
  strict: "Strict alternation",
  single: "Single user message",
};
