import { type FeatureBundle, LazyMotion, MotionConfig } from "motion/react";
import type { ReactNode } from "react";
import { loadMotionFeatures, motionFeatures } from "./motion-loader.ts";
import { fadeEase, motionSeconds, type Token } from "./motion-tokens.ts";

export { loadMotionFeatures, motionFeatures };

/*
 * Motion's contract for the app: one feature loader, one provider pair, and
 * Motion's transitions built from the motion tokens in styles.css, read as
 * they apply (./motion-tokens.ts). Tune them with those tokens.
 */

/**
 * The calm spring without overshoot (`--ease-spring`), over a duration
 * token, `--duration-panel-in` unless another is named.
 */
export const spring = (duration: Token = "--duration-panel-in") =>
  ({ type: "spring", bounce: 0, duration: motionSeconds(duration) }) as const;

/** A fade on `--ease-fade` over a duration token, `--duration-arrive` unless another is named. */
export function fade(duration: Token = "--duration-arrive") {
  const ease = fadeEase();
  return ease === undefined
    ? { duration: motionSeconds(duration) }
    : { duration: motionSeconds(duration), ease };
}

/** Motion's features and the reduced-motion rule for what is inside. */
export function MotionScope({
  children,
  features,
}: {
  children: ReactNode;
  features?: FeatureBundle;
}) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={features ?? motionFeatures()} strict>
        {children}
      </LazyMotion>
    </MotionConfig>
  );
}
