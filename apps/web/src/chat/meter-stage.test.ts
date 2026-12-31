import { expect, it } from "vitest";
import { meterStage } from "./meter-stage.ts";

it.each([
  [0.74, 0, "quiet", "quiet"],
  [0.75, 0, "quiet", "near"],
  [0.7, 0, "near", "near"],
  [0.69, 0, "near", "quiet"],
  [0.1, 1, "quiet", "full"],
] as const)(
  "a window filled to %s with %i turns left out goes from %s to %s",
  (share, trimmed, previous, stage) => {
    const level = { estimate: share * 1_000, window: 1_000, reserve: 10, trimmed };
    expect(meterStage(level, previous)).toBe(stage);
  },
);
