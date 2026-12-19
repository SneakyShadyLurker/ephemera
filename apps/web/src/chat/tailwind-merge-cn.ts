import { cn } from "@/lib/cn";

/**
 * Bridges Streamdown's internal `extendTailwindMerge` call to Ephemera's
 * build-time compiled `cn` engine so `tailwind-merge` is not bundled twice.
 */
export const extendTailwindMerge = () => cn;
export const twMerge = cn;
