let next = 1_000;

/** The `n`th synthetic version-4 UUID, or one of its own (core has no runtime crypto global). */
export const uuid = (n = ++next) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
