import { type Album, albumSchema, type Picture, pictureSchema } from "@ephemera/core";
import type { PictureSize } from "@ephemera/server/api";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, apiHref, entityError, entityRetry } from "../api.ts";
import { removing, type SaveResult, saving, unsafeOptions } from "../sheet/saving.ts";

/*
 * Server data for a character's album: which pictures it holds and what is
 * written on them, in memory only like every query. Which message a picture
 * follows is chat content and lives in the chat store, never here.
 */

export const ALBUM_KEY = (characterId: string) => ["album", characterId] as const;

export const albumQuery = (characterId: string) =>
  queryOptions({
    queryKey: ALBUM_KEY(characterId),
    retry: entityRetry,
    queryFn: async ({ signal }): Promise<Album> => {
      const response = await api.album.characters[":id"].$get(
        { param: { id: characterId } },
        { init: { signal } },
      );
      if (!response.ok) throw entityError(response.status);
      return albumSchema.parse(await response.json());
    },
  });

/**
 * The same-origin address of a kept picture. The server answers it
 * `no-store`, so the browser holds it only while the page shows it.
 */
export const pictureUrl = (id: string, size: PictureSize): string =>
  apiHref(
    api.album.pictures[":id"].image.$path({
      param: { id: encodeURIComponent(id) },
      query: { size },
    }),
  );

/** After any change to an album made elsewhere (a picture painted in the chat, a memory written). */
export const refreshAlbum = (queryClient: QueryClient, characterId: string): Promise<void> =>
  queryClient.invalidateQueries({ queryKey: ALBUM_KEY(characterId), exact: true });

/** Takes a change the server made into the cached album, over a load that may still answer without it. */
async function changed(
  queryClient: QueryClient,
  characterId: string,
  change: (album: Album) => Album,
): Promise<void> {
  const queryKey = ALBUM_KEY(characterId);
  await queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData<Album>(queryKey, (album) =>
    album === undefined ? undefined : change(album),
  );
}

/** Sends a change that answers with the whole album; false when the server did not make it. */
async function album(
  queryClient: QueryClient,
  characterId: string,
  send: () => Promise<Response>,
): Promise<boolean> {
  try {
    const response = await send();
    if (!response.ok) return false;
    const answer = albumSchema.parse(await response.json());
    await changed(queryClient, characterId, () => answer);
    return true;
  } catch {
    return false;
  }
}

export const setAlbumOn = (queryClient: QueryClient, characterId: string, enabled: boolean) =>
  album(queryClient, characterId, () =>
    api.album.characters[":id"].$patch(
      { param: { id: characterId }, json: { enabled } },
      unsafeOptions(),
    ),
  );

/** Deletes every picture; the switch stays as it is. */
export const clearAlbum = (queryClient: QueryClient, characterId: string) =>
  album(queryClient, characterId, () =>
    api.album.characters[":id"].$delete({ param: { id: characterId } }, unsafeOptions()),
  );

/** Saves the owner's caption against `revision`; the saved picture is in the cache at once. */
export function saveCaption(
  id: string,
  caption: string,
  revision: number,
): Promise<SaveResult<Picture>> {
  return saving(
    (init) =>
      api.album.pictures[":id"].$patch({ param: { id }, json: { caption, revision } }, { init }),
    async (response) => pictureSchema.parse(await response.json()),
  );
}

export const captionSaved = (queryClient: QueryClient, characterId: string, saved: Picture) =>
  changed(queryClient, characterId, (album) => ({
    ...album,
    pictures: album.pictures.map((picture) => (picture.id === saved.id ? saved : picture)),
  }));

/** Deletes one picture; false when the server did not (already gone counts as deleted). */
export async function deletePicture(
  queryClient: QueryClient,
  characterId: string,
  id: string,
): Promise<boolean> {
  const gone = await removing((init) => api.album.pictures[":id"].$delete({ param: { id } }, init));
  if (gone) {
    await changed(queryClient, characterId, (album) => ({
      ...album,
      pictures: album.pictures.filter((picture) => picture.id !== id),
    }));
  }
  return gone;
}

/**
 * Files a picture finished while or after its turns were remembered under
 * that memory. Nothing waits for it: one that fails stands under its day.
 */
export async function filePicture(id: string, memoryId: string): Promise<void> {
  try {
    await api.album.pictures[":id"].memory.$put(
      { param: { id }, json: { memoryId } },
      unsafeOptions(),
    );
  } catch {}
}
