import type { FeatureBundle } from "motion/react";

let loaded: FeatureBundle | undefined;

/** Loads Motion's features once and keeps them, so every later scope gets them at once. */
export const loadMotionFeatures = () =>
  import("../chat/motion-features.ts").then((module) => (loaded = module.default));

/**
 * Motion's drag and spring features for a LazyMotion: loaded on first use,
 * then handed over at once. A scope given only the loader has no renderer
 * until it resolves again, and an exit that lands in that tick never runs,
 * leaving the leaving element on screen.
 */
export const motionFeatures = () => loaded ?? loadMotionFeatures;
