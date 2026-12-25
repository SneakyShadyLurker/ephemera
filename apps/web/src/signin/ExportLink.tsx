import { exportFileName } from "@ephemera/core";
import type { ComponentProps } from "react";
import { pictureUrl } from "../album/queries.ts";
import { exportUrl } from "../characters/queries.ts";
import { lorebookExportUrl } from "../lorebooks/queries.ts";
import { type PresetKind, presetExportUrl } from "../presets/queries.ts";
import { downloadWhenSignedIn } from "./download.ts";

/** What an export link downloads: a card file, a library lorebook, one preset or a kept picture. */
export type ExportTarget =
  | { kind: "picture"; id: string }
  | { kind: "character"; id: string; format: "png" | "json" }
  | { kind: "lorebook"; id: string }
  | { kind: PresetKind; id: string };

const hrefOf = (target: ExportTarget): string => {
  switch (target.kind) {
    case "character":
      return exportUrl(target.id, target.format);
    case "lorebook":
      return lorebookExportUrl(target.id);
    case "picture":
      return pictureUrl(target.id, "full");
    default:
      return presetExportUrl(target.kind, target.id);
  }
};

const extensionOf = (target: ExportTarget) =>
  target.kind === "character" ? target.format : target.kind === "picture" ? "webp" : "json";

/**
 * An export download: a same-origin link to the export route with
 * `download`, so the page does not navigate (no leave prompt) and no object
 * URL is made. The persistence audit exempts exactly this file for the
 * `download` attribute: it builds its address from an export target, so it
 * can only ever point at a card, lorebook or preset export or a picture of
 * the album, never at chat content.
 */
export function ExportLink({
  file,
  name,
  ready,
  onClick,
  onError,
  ...props
}: {
  file: ExportTarget;
  /** The exported item's name, which names the file. */
  name: string;
  /** Saves pending edits first; false keeps the file from downloading without them. */
  ready?: () => Promise<boolean>;
  onError?: (message: string) => void;
} & Omit<ComponentProps<"a">, "href" | "download" | "onError">) {
  // Chromium names the file after the attribute, so it carries the same name as the header.
  return (
    <a
      href={hrefOf(file)}
      download={exportFileName(name, extensionOf(file))}
      onClick={(event) => {
        onClick?.(event);
        downloadWhenSignedIn(event, ready, onError);
      }}
      {...props}
    />
  );
}
