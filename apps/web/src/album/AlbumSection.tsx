import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { SectionLoadFailed } from "@/app/Browse.tsx";
import { AlbumIcon } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { LEAF_EDGE } from "../portraits/Portrait.tsx";
import { useReworkLocked } from "../rework/session.ts";
import { HELP, SHEET_GRID, sheetLabel } from "../sheet/fields.ts";
import { AlbumImage } from "./AlbumImage.tsx";
import { AlbumSwitch } from "./AlbumSwitch.tsx";
import { albumText } from "./pages.ts";
import { albumQuery } from "./queries.ts";

/** The latest prints shown on the sheet: one row at every width. */
const LATEST = 5;

/**
 * The character sheet's Album section: pictures kept or not, the latest of
 * them, and the way into the album. A character not yet saved has none; it
 * is on once saved. The way in is off while an AI Rework holds the sheet, as
 * the memory's is (leaving would drop the proposal).
 */
export function AlbumSection({ id, name }: { id: string | null; name: string }) {
  return (
    <section id="s-album" aria-labelledby="album-heading" className={SHEET_GRID}>
      <h2 id="album-heading" className={sheetLabel("text")}>
        Album
      </h2>
      {id === null ? (
        <p className={HELP}>
          Once {name} is saved, pictures painted in its chats are kept here unless you turn that
          off.
        </p>
      ) : (
        <AlbumControls id={id} name={name} />
      )}
    </section>
  );
}

function AlbumControls({ id, name }: { id: string; name: string }) {
  const locked = useReworkLocked();
  const album = useQuery(albumQuery(id));
  const [now] = useState(Date.now);
  if (album.data === undefined) {
    return album.isError ? (
      <SectionLoadFailed
        message="The album could not be loaded."
        action="Load album again"
        onRetry={() => void album.refetch()}
      />
    ) : (
      <div aria-busy="true" className="min-h-16" />
    );
  }
  const { enabled, pictures } = album.data;
  return (
    <div className="grid gap-3">
      <AlbumSwitch id={id} name={name} on={enabled} />
      {pictures.length > 0 && (
        <ul aria-hidden="true" className="grid grid-cols-5 gap-2">
          {pictures.slice(0, LATEST).map((picture) => (
            <li
              key={picture.id}
              className={cn(
                "relative isolate aspect-[2/3] overflow-hidden rounded-md bg-surface-hover",
                LEAF_EDGE,
              )}
            >
              <AlbumImage picture={picture} size="fit" />
            </li>
          ))}
        </ul>
      )}
      {(enabled || pictures.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-rush border-t pt-3">
          <p className="text-ink text-ui">{albumText(pictures, now)}</p>
          {locked ? (
            <Button variant="outline" disabled>
              <AlbumIcon size={16} />
              Open album
            </Button>
          ) : (
            <Link
              to="/characters/$id/album"
              params={{ id }}
              className={buttonVariants({ variant: "outline" })}
            >
              <AlbumIcon size={16} />
              Open album
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
