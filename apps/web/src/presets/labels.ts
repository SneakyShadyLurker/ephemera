import type { CallSettings, ReasoningEffort } from "@ephemera/core";

export const REASONING_LABELS: Record<ReasoningEffort, string> = {
  "provider-default": "Model default",
  none: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Maximum",
};

/** Display labels for sampler call settings shared by the sampler sheet and prompt inspector. */
export const SAMPLER_LABELS: Record<Exclude<keyof CallSettings, "reasoning">, string> = {
  maxOutputTokens: "Reply length",
  temperature: "Temperature",
  topP: "Top-p",
  frequencyPenalty: "Frequency penalty",
  presencePenalty: "Presence penalty",
  seed: "Seed",
};
