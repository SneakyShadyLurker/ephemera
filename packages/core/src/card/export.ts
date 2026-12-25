import { clipText } from "./limits.ts";

/** Safe filename shared by HTTP downloads and the browser. */
export function exportFileName(name: string, extension: "png" | "json" | "webp"): string {
  const cleaned = clipText(
    name
      .toWellFormed()
      .replace(/[\p{Cc}\p{Cf}\\/:*?"<>|]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim(),
    100,
  ).trim();
  return `${cleaned === "" ? "character" : cleaned}.${extension}`;
}
