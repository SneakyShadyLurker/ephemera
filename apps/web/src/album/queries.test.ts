import type { Album, Picture } from "@ephemera/core";
import { onlineManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tick } from "../testing.ts";
import {
  albumQuery,
  captionSaved,
  deletePictures,
  filePicture,
  outcomeText,
  setAlbumOn,
} from "./queries.ts";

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
  const methods: string[] = [];
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    methods.push(init?.method ?? "GET");
    const answer = queue.shift() ?? "lost";
    if (answer === "lost") throw new TypeError("lost");
    return answer;
  });
  const client = new QueryClient();
  const observer = new QueryObserver(client, albumQuery(CHARACTER));
  onTestFinished(observer.subscribe(() => {}));
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(ALBUM));
  const album = () => client.getQueryData(albumQuery(CHARACTER).queryKey);
  return { client, methods, album };
}

const refused = () => Response.json({ error: "internal" }, { status: 500 });
const CHANGES = [
  {
    name: "the switch",
    change: (client: QueryClient) => setAlbumOn(client, CHARACTER, false),
    after: { ...ALBUM, enabled: false },
  },
  {
    name: "a deletion",
    change: (client: QueryClient) => deletePictures(client, CHARACTER, [ONE.id]),
    after: { ...ALBUM, pictures: [TWO] },
  },
  {
    name: "a deletion of all",
    change: (client: QueryClient) => deletePictures(client, CHARACTER, [ONE.id, TWO.id]),
    after: { ...ALBUM, pictures: [] },
  },
];

describe.each(CHANGES)("$name", ({ change, after }) => {
  it("whose answer failed or was lost stands when the album says so", async () => {
    for (const answer of [refused(), "lost"] as const) {
      const { client, methods, album } = await shown(answer, Response.json(after));
      expect(await change(client)).toBe("done");
      expect(album()).toEqual(after);
      expect(methods.slice(1, 3)).toEqual([expect.stringMatching(/PATCH|POST/), "GET"]);
    }
  });

  it("is refused only once the album shows it was not made, else unknown", async () => {
    const made = await shown(refused(), Response.json(ALBUM));
    expect(await change(made.client)).toBe("refused");
    const silent = await shown("lost", "lost");
    expect(await change(silent.client)).toBe("unknown");
    expect(silent.album()).toEqual(ALBUM);
  });

  it("is checked by a read no other change of the album ends", async () => {
    const check = Promise.withResolvers<Response>();
    const { client, album } = await shown("lost", check.promise);
    const outcome = change(client);
    await tick();
    await captionSaved(client, CHARACTER, { ...TWO, caption: "Our pier", revision: 1 });
    check.resolve(Response.json(after));
    expect(await outcome).toBe("done");
    // The caption saved meanwhile stays: only the change itself is taken in.
    expect(album()).toEqual({
      ...after,
      pictures: after.pictures.map((own) =>
        own.id === TWO.id ? { ...TWO, caption: "Our pier", revision: 1 } : own,
      ),
    });
  });

  it("says that it is not confirmed while the browser is offline, without waiting for it", async () => {
    const { client } = await shown("lost", "lost");
    onlineManager.setOnline(false);
    onTestFinished(() => onlineManager.setOnline(true));
    expect(await change(client)).toBe("unknown");
  });
});

it("says what is not known without calling it unchanged", () => {
  expect(outcomeText("refused", "Not deleted.")).toBe("Not deleted.");
  expect(outcomeText("unknown", "Not deleted.")).toBe(
    "Not confirmed: Ephemera could not be reached.",
  );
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

it("asks to file a picture again unless the server answered for it", async () => {
  for (const [status, answered] of [
    [204, true],
    // The album was off, or the picture or the memory is gone: nothing is left to file.
    [404, true],
    [500, false],
  ] as const) {
    vi.stubGlobal("fetch", async () => new Response(null, { status }));
    expect(await filePicture(ONE.id, crypto.randomUUID())).toBe(answered);
  }
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("lost");
  });
  expect(await filePicture(ONE.id, crypto.randomUUID())).toBe(false);
});
