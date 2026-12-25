import type { Album } from "@ephemera/core";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { albumQuery, albumQueryFor } from "../album/queries.ts";
import { useSetting } from "../settings/settings.ts";
import type { SceneItem } from "./scene-slice.ts";
import { useChat } from "./session.ts";

/*
 * What becomes of the chat's pictures when it goes: those the character's
 * album has stay, the others leave with the chat. The album itself is asked,
 * so one deleted there, or painted while it was off, is never called kept.
 */

/** In the album, in the chat alone, or not known: its run or the album's answer is still to come. */
export type Keeping = "kept" | "apart" | "unknown";

/** How an album, as it was read, has a picture of the chat. */
function keepingIn(
  {
    data,
    isSuccess,
    fetchStatus,
  }: Pick<UseQueryResult<Album>, "data" | "isSuccess" | "fetchStatus">,
  { picture, ended }: SceneItem,
): Keeping {
  // Failed, or waiting for a connection: what was read before says nothing of now.
  if (!isSuccess || fetchStatus === "paused") return "unknown";
  if (data?.pictures.some(({ id }) => id === picture)) return "kept";
  return ended === true && fetchStatus === "idle" ? "apart" : "unknown";
}

/** How the album has a picture of the chat, as the page last read it. */
export function useKeeping(item: SceneItem | undefined): Keeping {
  const characterId = useSetting((settings) => settings.characterId);
  const album = useQuery({ ...albumQuery(characterId ?? ""), enabled: characterId !== null });
  return item === undefined ? "unknown" : keepingIn(album, item);
}

/** The sentence for a dialog that closes the chat, "" when it has no finished picture. */
export function keepingText(pictures: readonly Keeping[]): string {
  const count = pictures.length;
  const [kept, unknown] = (["kept", "unknown"] as const).map(
    (state) => pictures.filter((own) => own === state).length,
  ) as [number, number];
  if (count === 0) return "";
  if (kept === count)
    return count === 1 ? "Its picture stays in the album." : "Its pictures stay in the album.";
  if (unknown > 0) {
    return count === 1
      ? "The album has not confirmed its picture yet."
      : `The album has not confirmed ${unknown} of its ${count} pictures yet.`;
  }
  if (kept > 0) {
    const others = count - kept === 1 ? "the other goes" : "the others go";
    return `${kept} of its ${count} pictures ${kept === 1 ? "stays" : "stay"} in the album; ${others} with it.`;
  }
  return count === 1
    ? "Its picture is not in the album and goes with it."
    : "Its pictures are not in the album and go with it.";
}

/**
 * What a dialog that closes the chat says of its pictures, from a read of the
 * album made for this opening of it: one already under way as it opened may
 * name a picture deleted since. A picture finished meanwhile has it read again.
 */
export function useClosingText(): string {
  const [opening] = useState(() => crypto.randomUUID());
  const characterId = useSetting((settings) => settings.characterId);
  const scenes = useChat((state) => state.scenes);
  const pictures = scenes.filter((item) => item.png !== undefined);
  const ended = pictures.filter((item) => item.ended === true).length;
  const album = useQuery({
    ...albumQueryFor(characterId ?? "", `${opening} ${ended}`),
    enabled: characterId !== null && pictures.length > 0,
  });
  const asking = album.fetchStatus === "fetching";
  return keepingText(pictures.map((item) => (asking ? "unknown" : keepingIn(album, item))));
}
