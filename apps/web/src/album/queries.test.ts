import type { Album, Picture } from "@ephemera/core";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tick } from "../testing.ts";
import { albumQuery, captionSaved, deletePictures, filePicture, setAlbumOn } from "./queries.ts";

const CHARACTER = "5a1e2b3c-4d5e-4f60-8a1b-2c3d4e5f6a7b";
const picture = (extra: Partial<Picture> = {}): Picture => ({
  id: crypto.randomUUID(),
  kind: "scene",
  person: null,
  caption: "",
  memoryId: null,
  width: 1024,
  height: 1536,
  bytes: 1,
  revision: 0,
  createdAt: 1,
  ...extra,
});
const [ONE, TWO] = [picture(), picture()];
const ALBUM: Album = { enabled: true, pictures: [ONE, TWO] };

afterEach(() => {
  vi.unstubAllGlobals();
});

type Answer = Response | "lost" | Promise<Response>;

/** A client showing ALBUM, and the server's answers in order: to the change, then to the reads after it. */
async function shown(...answers: Answer[]) {
  const queue: Answer[] = [Response.json(ALBUM), ...answers];
  vi.stubGlobal("fetch", async () => {
    const answer = queue.shift() ?? "lost";
    if (answer === "lost") throw new TypeError("lost");
    return answer;
  });
  const client = new QueryClient();
  const observer = new QueryObserver(client, albumQuery(CHARACTER));
  onTestFinished(observer.subscribe(() => {}));
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(ALBUM));
  const album = () => client.getQueryData(albumQuery(CHARACTER).queryKey);
  return { client, album };
}

const refused = () => Response.json({ error: "internal" }, { status: 500 });
/** A deletion whose answer never came, and what the album is once it was made. */
const deletion = (client: QueryClient) => deletePictures(client, CHARACTER, [ONE.id]);
const DELETED = { ...ALBUM, pictures: [TWO] };

describe("a change whose answer failed or was lost", () => {
  it("stands when the album says so, and is refused only once it says not", async () => {
    for (const answer of [refused(), "lost"] as const) {
      const { client, album } = await shown(answer, Response.json(DELETED));
      expect(await deletion(client)).toBe("done");
      expect(album()).toEqual(DELETED);
    }
    const off = await shown("lost", Response.json({ ...ALBUM, enabled: false }));
    expect(await setAlbumOn(off.client, CHARACTER, false)).toBe("done");
    const made = await shown(refused(), Response.json(ALBUM));
    expect(await deletion(made.client)).toBe("refused");
    const silent = await shown("lost", "lost");
    expect(await deletion(silent.client)).toBe("unknown");
    expect(silent.album()).toEqual(ALBUM);
  });

  it("is checked by a read that a caption saved meanwhile neither ends nor undoes", async () => {
    const check = Promise.withResolvers<Response>();
    const { client, album } = await shown("lost", check.promise);
    const outcome = deletion(client);
    await tick();
    const captioned = { ...TWO, caption: "Our pier", revision: 1 };
    await captionSaved(client, CHARACTER, captioned);
    check.resolve(Response.json(DELETED));
    expect(await outcome).toBe("done");
    expect(album()).toEqual({ ...ALBUM, pictures: [captioned] });
  });
});

describe("a saved caption", () => {
  it("takes nothing of the picture but its words, and asks again for what a load was to bring", async () => {
    const filed = { ...ONE, memoryId: crypto.randomUUID() };
    const arrived = picture({ kind: "selfie" });
    const { client, album } = await shown(
      // The load a finished picture asked for, still on its way when the caption is saved.
      new Promise<Response>(() => {}),
      Response.json({ enabled: true, pictures: [arrived, filed, TWO] }),
    );
    client.setQueryData(albumQuery(CHARACTER).queryKey, { ...ALBUM, pictures: [filed, TWO] });
    void client.invalidateQueries({ queryKey: albumQuery(CHARACTER).queryKey });
    await tick();
    await captionSaved(client, CHARACTER, { ...ONE, caption: "Our pier", revision: 1 });
    expect(album()?.pictures[0]).toEqual({ ...filed, caption: "Our pier", revision: 1 });
    await vi.waitFor(() => expect(album()?.pictures).toHaveLength(3));
  });

  it("never takes back one saved after it", async () => {
    const { client, album } = await shown();
    await captionSaved(client, CHARACTER, { ...ONE, caption: "Newer", revision: 2 });
    await captionSaved(client, CHARACTER, { ...ONE, caption: "Older", revision: 1 });
    expect(album()?.pictures[0]).toMatchObject({ caption: "Newer", revision: 2 });
  });
});

it("a picture is filed again unless the server answered for it", async () => {
  const filed = () => filePicture(ONE.id, crypto.randomUUID());
  for (const [status, answered] of [
    [204, true],
    // The picture or the memory is gone: nothing is left to file.
    [404, true],
    [500, false],
  ] as const) {
    vi.stubGlobal("fetch", async () => new Response(null, { status }));
    expect(await filed()).toBe(answered);
  }
});
