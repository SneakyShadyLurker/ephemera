import { useQuery } from "@tanstack/react-query";
import { albumQuery } from "../album/queries.ts";
import { useSetting } from "../settings/settings.ts";
import type { SceneItem } from "./scene-slice.ts";
import { useChat } from "./session.ts";

/*
 * What becomes of the chat's pictures when it goes: those the character's
 * album has stay, the others leave with the chat. The album itself is asked,
 * so one deleted there, or painted while it was off, is never called kept.
 */

/** In the album, in the chat alone, or not known yet: its run or the album's answer is still to come. */
export type Keeping = "kept" | "apart" | "unknown";

/**
 * Reads the album of the chat's character while `asked`, and says how it has a
 * picture of the chat. `asking` while a newer answer is on its way: until it
 * is there, the last one may name a picture deleted elsewhere since.
 */
export function useKeeping(asked: boolean): {
  keeping: (item: SceneItem) => Keeping;
  asking: boolean;
} {
  const characterId = useSetting((settings) => settings.characterId);
  const album = useQuery({
    ...albumQuery(characterId ?? ""),
    enabled: asked && characterId !== null,
  });
  const ids = new Set(album.data?.pictures.map((picture) => picture.id));
  const asking = album.fetchStatus === "fetching";
  const keeping = ({ picture, ended }: SceneItem): Keeping => {
    // Failed, or waiting for a connection: what was read before says nothing of now.
    if (!album.isSuccess || album.fetchStatus === "paused") return "unknown";
    if (picture !== undefined && ids.has(picture)) return "kept";
    return ended === true && !asking ? "apart" : "unknown";
  };
  return { keeping, asking };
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

/** What the open dialog says of the chat's pictures; never by an album read before it opened. */
export function useKeepingText(open: boolean): string {
  const scenes = useChat((state) => state.scenes);
  const pictures = scenes.filter((item) => item.png !== undefined);
  const { keeping, asking } = useKeeping(open && pictures.length > 0);
  return keepingText(pictures.map((item) => (asking ? "unknown" : keeping(item))));
}
