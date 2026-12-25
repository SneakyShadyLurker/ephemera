import { type Album, albumSchema, type Picture, pictureSchema } from "@ephemera/core";
import type { PictureSize } from "@ephemera/server/api";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, apiHref, entityError, entityRetry } from "../api.ts";
import { SAVE_TIMEOUT_MS, type SaveResult, saving, unsafeOptions } from "../sheet/saving.ts";
import { notReached } from "../signin/signin.ts";

/*
 * Server data for a character's album: which pictures it holds and what is
 * written on them, in memory only like every query. Which message a picture
 * follows is chat content and lives in the chat store, never here.
 */

export const ALBUM_KEY = (characterId: string) => ["album", characterId] as const;

async function readAlbum(characterId: string, signal: AbortSignal): Promise<Album> {
  const response = await api.album.characters[":id"].$get(
    { param: { id: characterId } },
    { init: { signal } },
  );
  if (!response.ok) throw entityError(response.status);
  return albumSchema.parse(await response.json());
}

export const albumQuery = (characterId: string) =>
  queryOptions({
    queryKey: ALBUM_KEY(characterId),
    retry: entityRetry,
    queryFn: ({ signal }) => readAlbum(characterId, signal),
  });

/** A read of the album for one `reader` alone, which joins none under way and is not kept. */
export const albumQueryFor = (characterId: string, reader: string) =>
  queryOptions({
    queryKey: [...ALBUM_KEY(characterId), reader],
    retry: entityRetry,
    gcTime: 0,
    queryFn: async ({ signal, client }) => {
      const album = await readAlbum(characterId, signal);
      // The page's own copy, and a read of it still under way, may be older than this answer.
      await changed(client, characterId, () => album);
      void refreshAlbum(client, characterId);
      return album;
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
 * Takes a change the server made into the cached album, and ends a load under
 * way, which may answer without it. True when there was one: what it was to
 * bring has to be asked for again.
 */
async function changed(
  queryClient: QueryClient,
  characterId: string,
  change: (album: Album) => Album,
): Promise<boolean> {
  const queryKey = ALBUM_KEY(characterId);
  const loading = queryClient.isFetching({ queryKey, exact: true }) > 0;
  await queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData<Album>(queryKey, (album) =>
    album === undefined ? undefined : change(album),
  );
  return loading;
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
 * Sends a change and takes it into the cache once the server made it. One
 * refused, or whose answer was lost, may stand there all the same, so the
 * album itself then says whether it `stands`: by a read of its own, which
 * neither another change nor the query's wait for a connection holds up.
 */
async function changing(
  queryClient: QueryClient,
  characterId: string,
  send: () => Promise<Response>,
  change: (album: Album) => Album,
  stands: (album: Album) => boolean,
): Promise<Outcome> {
  let made: boolean | undefined;
  try {
    made = (await send()).ok;
  } catch {}
  if (!made) {
    try {
      made = stands(await readAlbum(characterId, AbortSignal.timeout(SAVE_TIMEOUT_MS)));
    } catch {
      made = undefined;
    }
  }
  if (made) await changed(queryClient, characterId, change);
  // The page may lack what was painted elsewhere, which a deletion of all it showed left.
  void refreshAlbum(queryClient, characterId);
  if (made === undefined) return "unknown";
  return made ? "done" : "refused";
}

export const setAlbumOn = (queryClient: QueryClient, characterId: string, enabled: boolean) =>
  changing(
    queryClient,
    characterId,
    () =>
      api.album.characters[":id"].$patch(
        { param: { id: characterId }, json: { enabled } },
        unsafeOptions(),
      ),
    (album) => ({ ...album, enabled }),
    (album) => album.enabled === enabled,
  );

/**
 * Deletes the pictures the owner was shown; one kept since stays, and so does
 * the switch. One already gone counts as deleted.
 */
export const deletePictures = (
  queryClient: QueryClient,
  characterId: string,
  pictures: readonly string[],
) => {
  const named = new Set(pictures);
  const others = (album: Album) => album.pictures.filter(({ id }) => !named.has(id));
  return changing(
    queryClient,
    characterId,
    () =>
      api.album.characters[":id"].remove.$post(
        { param: { id: characterId }, json: { pictures: [...named] } },
        unsafeOptions(),
      ),
    (album) => ({ ...album, pictures: others(album) }),
    (album) => others(album).length === album.pictures.length,
  );
};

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
export async function captionSaved(
  queryClient: QueryClient,
  characterId: string,
  { id, caption, revision }: Picture,
): Promise<void> {
  const interrupted = await changed(queryClient, characterId, (album) => ({
    ...album,
    pictures: album.pictures.map((picture) =>
      picture.id === id && picture.revision < revision
        ? { ...picture, caption, revision }
        : picture,
    ),
  }));
  if (interrupted) void refreshAlbum(queryClient, characterId);
}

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
