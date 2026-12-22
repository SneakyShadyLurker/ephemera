import {
  creatorOutputTokens,
  type EffectiveWindow,
  MEMORY_LIMITS,
  type ModelInfo,
} from "@ephemera/core";
import { helperInputTokens } from "./object-call.ts";

// Output limits include reasoning. Short tasks need less space than a complete
// sheet, which can include three full subject blocks plus the opening.
const budgets = {
  card: { reserve: MEMORY_LIMITS.replyReserve, cap: 32_768 },
  rework: { reserve: MEMORY_LIMITS.replyReserve, cap: 32_768 },
  classify: { reserve: 128, cap: 2_048 },
  brainstorm: { reserve: 2_048, cap: 16_384 },
  art: { reserve: 1_024, cap: 8_192 },
};

export type CreatorTask = keyof typeof budgets;

export function creatorRoom(
  task: CreatorTask,
  { info, window }: { info: ModelInfo | undefined; window: EffectiveWindow | null },
  ratio: number,
  texts: readonly string[],
  extraTokens = 0,
): number | null {
  const { cap, reserve } = budgets[task];
  const output = Math.min(cap, creatorOutputTokens(info));
  if (window === null) return output;
  const left = Math.floor(window.tokens - (helperInputTokens(texts) + extraTokens) * ratio);
  return left < reserve ? null : Math.min(output, left);
}
