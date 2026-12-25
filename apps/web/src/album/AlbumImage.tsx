import { ALBUM_PREVIEW, type Picture } from "@ephemera/core";
import { useState } from "react";
import { cn } from "@/lib/cn";
import { useRenewals } from "../signin/hooks.ts";
import { pictureUrl } from "./queries.ts";

/** How wide a picture's preview is: it covers its box, and is never enlarged. */
const previewWidth = ({ width, height }: Pick<Picture, "width" | "height">): number =>
  Math.min(
    width,
    Math.round(Math.max(ALBUM_PREVIEW.width, (ALBUM_PREVIEW.height * width) / height)),
  );

/**
 * A kept picture filling its place from the top, as every portrait does.
 * `fit` lets the browser take the smaller file that has the place's pixels
 * and loads it near the screen; the viewer names the file it wants. It fades
 * in once drawn, unless it stands in for one already on screen (`instant`).
 * A picture refused while signed out is asked for again after the renewal;
 * until then, or when its file is gone, `unavailable` says so in its place.
 */
export function AlbumImage({
  picture,
  size,
  instant = false,
  quiet = false,
}: {
  picture: Picture;
  size: "fit" | "preview" | "full";
  instant?: boolean;
  /** Shows nothing when it cannot load: another image under it already does. */
  quiet?: boolean;
}) {
  const renewals = useRenewals();
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const [drawn, setDrawn] = useState(false);
  if (failedAt === renewals) {
    return quiet ? null : (
      <span className="absolute inset-0 grid place-content-center px-3 text-center text-note text-reed">
        Picture unavailable
      </span>
    );
  }
  const source =
    size === "fit"
      ? {
          loading: "lazy" as const,
          sizes: "auto, 50vw",
          srcSet: `${pictureUrl(picture.id, "preview")} ${previewWidth(picture)}w, ${pictureUrl(picture.id, "full")} ${picture.width}w`,
          src: pictureUrl(picture.id, "preview"),
        }
      : { src: pictureUrl(picture.id, size) };
  return (
    <img
      {...source}
      alt=""
      draggable={false}
      decoding={instant ? "sync" : "async"}
      onLoad={() => setDrawn(true)}
      onError={() => setFailedAt(renewals)}
      className={cn(
        "absolute inset-0 size-full object-cover object-top",
        !instant && "transition-opacity duration-(--duration-arrive) ease-fade",
        !instant && !drawn && "opacity-0",
      )}
    />
  );
}
