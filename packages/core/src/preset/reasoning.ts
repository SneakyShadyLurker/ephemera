import { z } from "zod";

/*
 * Kept free of local imports: chat.ts's request contract and sampler.ts's preset
 * both read it, and sampler.ts already imports chat.ts.
 */

/**
 * Every effort a preset can choose: the AI SDK's `reasoning` levels, which the
 * server checks against the SDK's own type (upstream.ts); "provider-default"
 * sends nothing. CLIProxyAPI's catalog also lists `ultra`, which its chat
 * endpoint refuses, so it is not one. The levels rise in this order, which
 * `effortFor` reads to find the nearest lower one a model offers.
 */
export const REASONING_EFFORTS = [
  "provider-default",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export const reasoningEffortSchema = z.enum(REASONING_EFFORTS);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;
