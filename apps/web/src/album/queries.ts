import { type Album, albumSchema, type Picture, pictureSchema } from "@ephemera/core";
import type { PictureSize } from "@ephemera/server/api";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, apiHref, entityError, entityRetry } from "../api.ts";
import { loadFresh } from "../app/query.ts";
import { type SaveResult, saving, unsafeOptions } from "../sheet/saving.ts";
import { notReached } from "../signin/signin.ts";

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

/**
 * Takes a change the server made into the cached album. A load under way may
 * answer without it, so it is asked again: what it was to bring still comes.
 */
async function changed(
  queryClient: QueryClient,
  characterId: string,
  change: (album: Album) => Album,
): Promise<void> {
  const queryKey = ALBUM_KEY(characterId);
  const loading = queryClient.isFetching({ queryKey, exact: true }) > 0;
  await queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData<Album>(queryKey, (album) =>
    album === undefined ? undefined : change(album),
  );
  if (loading) void refreshAlbum(queryClient, characterId);
}

/**
 * What came of a change to the album: the server made it, it did not, or
 * neither its answer nor the album read after it could say.
 */
export type Outcome = "done" | "refused" | "unknown";

/** Why a change that did not come through is not on the page; `refused` is the sentence for one not made. */
export const outcomeText = (outcome: Exclude<Outcome, "done">, refused: string): string =>
  outcome === "refused" ? refused : `Not confirmed: ${notReached()}.`;

/**
 * Sends a change. One refused, or whose answer was lost, may stand on the
 * server all the same, so the album itself then says whether it `stands`.
 */
async function changing(
  queryClient: QueryClient,
  characterId: string,
  send: () => Promise<Response>,
  made: (response: Response) => Promise<(album: Album) => Album>,
  stands: (album: Album) => boolean,
): Promise<Outcome> {
  try {
    const response = await send();
    if (response.ok) {
      await changed(queryClient, characterId, await made(response));
      return "done";
    }
  } catch {}
  const query = albumQuery(characterId);
  // A load from before the change says nothing of it.
  await queryClient.cancelQueries({ queryKey: query.queryKey, exact: true });
  const album = await loadFresh(queryClient, { ...query, retry: false });
  if (album === undefined) return "unknown";
  return stands(album) ? "done" : "refused";
}

/** A change that answers with the whole album. */
const whole = async (response: Response) => {
  const answer = albumSchema.parse(await response.json());
  return () => answer;
};

const has = (album: Album, id: string) => album.pictures.some((picture) => picture.id === id);

export const setAlbumOn = (queryClient: QueryClient, characterId: string, enabled: boolean) =>
  changing(
    queryClient,
    characterId,
    () =>
      api.album.characters[":id"].$patch(
        { param: { id: characterId }, json: { enabled } },
        unsafeOptions(),
      ),
    whole,
    (album) => album.enabled === enabled,
  );

/** Deletes the pictures the owner was shown; one kept since stays, and so does the switch. */
export const deletePictures = (
  queryClient: QueryClient,
  characterId: string,
  pictures: readonly string[],
) =>
  changing(
    queryClient,
    characterId,
    () =>
      api.album.characters[":id"].remove.$post(
        { param: { id: characterId }, json: { pictures: [...pictures] } },
        unsafeOptions(),
      ),
    whole,
    (album) => !pictures.some((id) => has(album, id)),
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

/** Takes a saved caption, and nothing else of the answer: the picture may have been filed since. */
export const captionSaved = (
  queryClient: QueryClient,
  characterId: string,
  { id, caption, revision }: Picture,
) =>
  changed(queryClient, characterId, (album) => ({
    ...album,
    pictures: album.pictures.map((picture) =>
      picture.id === id && picture.revision < revision
        ? { ...picture, caption, revision }
        : picture,
    ),
  }));

/** Deletes one picture; one already gone, which the album read after it shows, counts as deleted. */
export const deletePicture = (queryClient: QueryClient, characterId: string, id: string) =>
  changing(
    queryClient,
    characterId,
    () => api.album.pictures[":id"].$delete({ param: { id } }, unsafeOptions()),
    async () => (album) => ({
      ...album,
      pictures: album.pictures.filter((picture) => picture.id !== id),
    }),
    (album) => !has(album, id),
  );

/**
 * Files a picture finished while or after its turns were remembered under
 * that memory. False when the server gave no answer worth keeping: a picture
 * or a memory it does not have (404) is one, as nothing is left to file.
 */
export async function filePicture(id: string, memoryId: string): Promise<boolean> {
  try {
    const { ok, status } = await api.album.pictures[":id"].memory.$put(
      { param: { id }, json: { memoryId } },
      unsafeOptions(),
    );
    return ok || status === 404;
  } catch {
    return false;
  }
}
