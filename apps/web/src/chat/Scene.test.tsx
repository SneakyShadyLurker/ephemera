import { DEFAULT_SETTINGS, type Settings } from "@ephemera/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { charactersQuery } from "../characters/queries.ts";
import { settingsQuery } from "../settings/settings.ts";
import { photoOffer } from "./photo-offer.ts";
import { placeScenes, SceneButton, SceneView } from "./Scene.tsx";
import type { SceneBitmap } from "./scene-bitmap.ts";
import type { SceneItem, SceneRun } from "./scene-slice.ts";
import { chatStore } from "./session.ts";
import { type ChatMessage, NO_MEMORY } from "./store.ts";
import { Thread } from "./Thread.tsx";

// The tab's session, without its requests or its sign-in: a bare chat store the tests fill.
vi.mock("./session.ts", async () => {
  const { createChatStore } = await import("./store.ts");
  const chatStore = createChatStore(
    async function* () {},
    () => ({
      model: "model-a",
      samplerPresetId: null,
      promptPresetId: null,
      characterId: "ava",
      personaId: null,
      reasoning: null,
      reasoningEffort: null,
    }),
    {
      clock: () => ({ now: 0, timeZone: "UTC" }),
      fetchPreview: () => new Promise(() => {}),
    },
  );
  // A static render reads the store as it is now, not as it began.
  return {
    chatStore,
    useChat: <T,>(selector: (state: ReturnType<typeof chatStore.getState>) => T) =>
      selector(chatStore.getState()),
  };
});
vi.mock("@/app/form-factor.ts", async (original) => ({
  ...(await original<typeof import("@/app/form-factor.ts")>()),
  useFormFactor: () => "desktop",
  useSlimPhone: () => false,
  useCoarsePointer: () => false,
}));
vi.mock("@/app/reduced-motion.ts", () => ({
  useReducedMotion: () => false,
  scrollBehavior: () => "instant",
}));

const BITMAP: ImageBitmap = { width: 2, height: 3, close: () => {} };
const RUNNING: SceneRun = {
  status: "running",
  phase: "running",
  value: 3,
  max: 8,
  started: 0,
  heard: 0,
};

const noop = () => {};

function view(run: SceneRun, decoded: SceneBitmap = { status: "none" }, photo = false) {
  return withQueries(
    <SceneView
      id="s1"
      run={run}
      caption={photo ? "Photo of Ava" : "Scene with Ava"}
      decoded={decoded}
      onStop={noop}
      onRetry={noop}
      onHide={noop}
    />,
  );
}

/** Rendered with the settings and the gallery's character in the cache. */
function withQueries(
  node: ReactNode,
  address = "http://127.0.0.1:8188",
  models: Pick<Settings, "model" | "imagePromptModel"> = {
    model: "model-a",
    imagePromptModel: null,
  },
  characterId: string | null = "ava",
) {
  const client = new QueryClient();
  client.setQueryData(settingsQuery.queryKey, {
    ...DEFAULT_SETTINGS,
    ...models,
    characterId,
    comfyuiBaseUrl: address,
  });
  client.setQueryData(charactersQuery.queryKey, [
    {
      id: "ava",
      name: "Ava",
      nickname: "",
      creator: "",
      tags: [],
      portrait: null,
      createdAt: 0,
      updatedAt: 0,
    },
  ] as never);
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

/** The live regions' words, in order. */
const live = (out: string) =>
  [...out.matchAll(/<span role="status" class="sr-only">([^<]*)<\/span>/g)].map(
    (match) => match[1],
  );

describe("a scene picture", () => {
  it("draws its picture on a named canvas, never as an image or a URL", () => {
    const out = view({ status: "complete" }, { status: "ready", bitmap: BITMAP, fresh: true });
    expect(out).toMatch(/<canvas[^>]*role="img"[^>]*aria-label="Scene with Ava"/);
    expect(out).toContain("develop-in");
    expect(out).not.toMatch(/<img\b/);
    expect(out).not.toMatch(/blob:|data:/);
    expect(out).not.toContain("Hide this picture");
  });

  it("comes back with a quick fade, not the develop, once shown before", () => {
    const out = view({ status: "complete" }, { status: "ready", bitmap: BITMAP, fresh: false });
    expect(out).not.toContain("develop-in");
  });

  it("says the stage while it is painted, with the step count to read but not announced, and Stop", () => {
    const out = view(RUNNING);
    expect(live(out)).toEqual(["Developing the picture"]);
    expect(out).toContain("Step 3 of 8");
    expect(out).toContain('aria-label="Stop the picture"');
    expect(out).toContain('data-lamplight="busy"');
    expect(out).not.toContain("<canvas");
    expect(out).not.toContain("Paint it again");
  });

  it("waits for a sign-in with Stop", () => {
    const out = view({ status: "waiting" });
    expect(live(out)).toEqual(["Waiting for sign-in"]);
    expect(out).toContain('aria-label="Stop the picture"');
    expect(out).not.toContain("data-lamplight");
  });

  it("says why it failed, with Paint it again and Hide", () => {
    const out = view({ status: "failed", code: "comfyui" });
    expect(live(out)).toEqual([
      "The picture failed. ComfyUI failed or returned an unusable picture.",
    ]);
    expect(out).toContain('<span class="text-ember">failed</span>');
    expect(out).toContain(">Paint it again</button>");
    expect(out).toContain('aria-label="Hide this picture"');
    expect(out).not.toContain("Stop the picture");
  });

  it("is skipped while ComfyUI is not ready, and stopped, each with Paint it again and Hide", () => {
    const skipped = view({ status: "skipped", reason: "unavailable" });
    expect(live(skipped)[0]).toContain("ComfyUI is not ready");
    expect(skipped).toContain(">Paint it again</button>");
    expect(skipped).toContain('aria-label="Hide this picture"');
    const stopped = view({ status: "stopped" });
    expect(live(stopped)).toEqual([""]);
    expect(stopped).toContain("Stopped");
    expect(stopped).toContain(">Paint it again</button>");
    expect(stopped).toContain('aria-label="Hide this picture"');
  });

  it("says when its picture cannot be shown, with Hide only", () => {
    const out = view({ status: "complete" }, { status: "failed" });
    expect(live(out)).toEqual(["The picture could not be shown"]);
    expect(out).toContain('aria-label="Hide this picture"');
    expect(out).not.toContain("Paint it again");
    expect(out).not.toContain("<canvas");
  });
});

describe("Picture this scene", () => {
  const reply: ChatMessage = {
    id: "m1",
    role: "assistant",
    greeting: true,
    edited: false,
    shown: 0,
    replies: [{ id: "r1", text: "Hello.", reasoning: "", thoughtMs: null, status: "complete" }],
  };

  it("is hidden without a ComfyUI address, and always named as the whole action", () => {
    chatStore.setState({ messages: [reply], scenes: [], memory: NO_MEMORY });
    expect(withQueries(<SceneButton className="" />, "")).toBe("");
    const out = withQueries(<SceneButton className="" />);
    expect(out).toContain('aria-label="Picture this scene"');
    expect(out).toContain(`aria-disabled="false"`);
  });

  it("sits in the action row of a lone greeting, a reply and the owner's newest line, never under the portrait", () => {
    const at = (messages: ChatMessage[], address?: string) => {
      chatStore.setState({ messages, scenes: [], memory: NO_MEMORY });
      return withQueries(<Thread composer={{ current: null }} />, address);
    };
    const named = 'aria-label="Picture this scene"';
    const line: ChatMessage = { id: "u1", role: "user", text: "Hi", personaId: null, sentAt: 0 };
    const answer: ChatMessage = { ...reply, id: "m2", greeting: false };
    for (const messages of [[reply], [reply, line], [reply, line, answer]]) {
      expect(at(messages).split(named)).toHaveLength(2);
      expect(at(messages, "")).not.toContain(named);
    }
    expect(at([reply])).toMatch(/data-reply-actions=""[\s\S]*aria-label="Picture this scene"/);
  });

  it("is not offered in a chat without a character, on the model's reply or the owner's line", () => {
    const line: ChatMessage = { id: "u1", role: "user", text: "Hi", personaId: null, sentAt: 0 };
    for (const messages of [[line], [line, { ...reply, greeting: false }]]) {
      chatStore.setState({ messages, scenes: [], memory: NO_MEMORY });
      const out = withQueries(<Thread composer={{ current: null }} />, undefined, undefined, null);
      expect(out).not.toContain("Picture this scene");
    }
  });

  it("waits for a model, which Settings' image prompt model supplies without a chat model", () => {
    chatStore.setState({ messages: [reply], scenes: [], memory: NO_MEMORY });
    const address = "http://127.0.0.1:8188";
    expect(
      withQueries(<SceneButton className="" />, address, { model: null, imagePromptModel: null }),
    ).toContain(`aria-disabled="true"`);
    expect(
      withQueries(<SceneButton className="" />, address, {
        model: null,
        imagePromptModel: "model-b",
      }),
    ).toContain(`aria-disabled="false"`);
  });

  it("is held while a picture is on its way, which describes it", () => {
    const running: SceneItem = {
      id: "s1",
      anchorId: "m1",
      replyId: "r1",
      run: RUNNING,
      request: {
        characterId: "ava",
        personaId: null,
        model: "model-a",
        workflow: { id: "w", chosen: false },
        turns: [],
      },
    };
    chatStore.setState({ messages: [reply], scenes: [running], memory: NO_MEMORY });
    const out = withQueries(<SceneButton className="" />);
    expect(out).toContain(`aria-disabled="true"`);
    expect(out).toContain('aria-describedby="scene-stage-s1"');
  });
});

describe("the offer to develop a photo", () => {
  const messages = (text: string): ChatMessage[] => [
    { id: "u1", role: "user", text: "Hi", personaId: null, sentAt: 0 },
    {
      id: "a1",
      role: "assistant",
      greeting: false,
      edited: false,
      shown: 0,
      replies: [{ id: "r1", text, reasoning: "", thoughtMs: null, status: "complete" }],
    },
  ];
  const thread = (address?: string) =>
    withQueries(<Thread composer={{ current: null }} />, address);

  it("follows a turn that talks about one, by its name, and needs a ComfyUI address", () => {
    chatStore.setState({ messages: messages("A selfie."), scenes: [], memory: NO_MEMORY });
    expect(thread()).toContain("Develop this selfie");
    expect(thread("")).not.toContain("Develop this");
    chatStore.setState({ messages: messages("A photo.") });
    expect(thread()).toContain("Develop this photo");
    // A chat with no character has no one to picture.
    expect(
      withQueries(<Thread composer={{ current: null }} />, undefined, undefined, null),
    ).not.toContain("Develop this");
    chatStore.setState({ messages: messages("Good evening.") });
    expect(thread()).not.toContain("Develop this");
  });

  it("gives its place to the picture, captioned as a photo", () => {
    const picture: SceneItem = {
      id: "s1",
      anchorId: "a1",
      replyId: "r1",
      run: { status: "complete" },
      png: new Uint8Array([1]),
      request: {
        characterId: "ava",
        personaId: null,
        model: "model-a",
        workflow: { id: "w", chosen: false },
        turns: [],
      },
    };
    chatStore.setState({ messages: messages("A photo."), scenes: [], memory: NO_MEMORY });
    const photo = photoOffer(chatStore.getState());
    if (photo !== null) picture.request.photo = photo;
    chatStore.setState({ scenes: [picture] });
    const out = thread();
    expect(out).not.toContain("Develop this");
    // After the turn, never in the portrait's column.
    expect(out).toMatch(/<li data-scene="" data-status="complete"/);
    expect(out).not.toContain('data-pictures=""');
  });

  it("is captioned as a photo", () => {
    const out = view({ status: "complete" }, { status: "none" }, true);
    expect(out).toContain("Photo of Ava");
    expect(out).not.toContain("Scene with Ava");
  });
});

describe("the thread's pictures", () => {
  const messages: ChatMessage[] = [
    { id: "u1", role: "user", text: "Hi", personaId: null, sentAt: 0 },
    {
      id: "a1",
      role: "assistant",
      greeting: false,
      edited: false,
      shown: 0,
      replies: [{ id: "r1", text: "Hello.", reasoning: "", thoughtMs: null, status: "complete" }],
    },
    { id: "u2", role: "user", text: "Look", personaId: null, sentAt: 0 },
    {
      id: "a2",
      role: "assistant",
      greeting: false,
      edited: false,
      shown: 0,
      replies: [{ id: "r2", text: "There.", reasoning: "", thoughtMs: null, status: "complete" }],
    },
  ];
  const item = (
    id: string,
    anchorId: string,
    replyId: string | null,
    run: SceneRun = { status: "stopped" },
  ): SceneItem => ({
    id,
    anchorId,
    replyId,
    run,
    request: {
      characterId: "ava",
      personaId: null,
      model: "model-a",
      workflow: { id: "w", chosen: false },
      turns: [],
    },
    ...(run.status === "complete" ? { png: new Uint8Array([1]) } : {}),
  });
  const thread = () => withQueries(<Thread composer={{ current: null }} />);
  /** How many pictures follow a turn, and how many stand in a column. */
  const pictures = () => {
    const out = thread();
    return {
      below: [...out.matchAll(/<li data-scene=""/g)].length,
      column: [...out.matchAll(/<div data-scene=""/g)].length,
    };
  };

  it("show with the message they follow: folded away with it, back when the folded turns are shown or unfold", () => {
    chatStore.setState({
      messages,
      scenes: [item("early", "a1", "r1"), item("late", "a2", "r2")],
      memory: { ...NO_MEMORY, horizon: 2 },
    });
    expect(pictures()).toEqual({ below: 1, column: 0 });
    chatStore.setState({ memory: { ...NO_MEMORY, horizon: 2, shown: true } });
    expect(pictures()).toEqual({ below: 2, column: 0 });
    chatStore.setState({ memory: NO_MEMORY });
    expect(pictures()).toEqual({ below: 2, column: 0 });
  });

  it("stand beside their own reply on desktop, while painted and once finished", () => {
    chatStore.setState({
      messages,
      scenes: [
        item("early", "a1", "r1", { status: "complete" }),
        item("late", "a2", "r2", RUNNING),
      ],
      memory: NO_MEMORY,
    });
    expect(pictures()).toEqual({ below: 0, column: 2 });
    // The earlier reply keeps its picture in a column of its own.
    expect(thread()).toContain('data-pictures=""');
  });

  describe("where they go", () => {
    const complete: SceneRun = { status: "complete" };
    const stopped: SceneRun = { status: "stopped" };
    const place = (
      items: SceneItem[],
      options: Partial<Parameters<typeof placeScenes>[1]> = {},
    ) => {
      const { column, below } = placeScenes(items, {
        shown: "r1",
        column: true,
        portrait: true,
        ...options,
      });
      return {
        arts: column?.arts.map((one) => one.id),
        trying: column?.trying?.id,
        below: below.map((one) => one.id),
      };
    };
    const one = item("one", "a1", "r1", complete);
    const two = item("two", "a1", "r1", complete);

    it("the column holds every finished picture of the shown reply, and a newer try", () => {
      expect(place([one, two])).toEqual({ arts: ["one", "two"], trying: undefined, below: [] });
      expect(place([one, item("new", "a1", "r1", RUNNING)])).toEqual({
        arts: ["one"],
        trying: "new",
        below: [],
      });
    });

    it("another alternate's wait for it, but one still painted keeps its row and Stop", () => {
      const other = item("other", "a1", "r0", complete);
      expect(place([other, one])).toEqual({ arts: ["one"], trying: undefined, below: [] });
      expect(place([item("busy", "a1", "r0", RUNNING), one])).toEqual({
        arts: ["one"],
        trying: undefined,
        below: ["busy"],
      });
    });

    it("no empty frame is left: without a portrait or a picture, a failed try speaks after the turn", () => {
      const failed = item("failed", "a1", "r1", { status: "failed", code: "comfyui" });
      expect(place([failed], { portrait: false })).toEqual({
        arts: undefined,
        trying: undefined,
        below: ["failed"],
      });
      expect(place([failed])).toMatchObject({ arts: [], trying: "failed", below: [] });
      expect(place([item("on", "a1", "r1", RUNNING)], { portrait: false })).toMatchObject({
        arts: [],
        trying: "on",
      });
    });

    it("a developed photo follows the turn from its first stage on, and leaves the column to the scenes", () => {
      const photo = (id: string, run: SceneRun): SceneItem => {
        const own = item(id, "a1", "r1", run);
        return { ...own, request: { ...own.request, photo: { kind: "selfie", of: "r1" } } };
      };
      for (const portrait of [true, false]) {
        for (const run of [RUNNING, stopped, complete]) {
          expect(place([photo("selfie", run)], { portrait })).toEqual({
            arts: undefined,
            trying: undefined,
            below: ["selfie"],
          });
        }
        expect(place([one, photo("selfie", complete)], { portrait })).toEqual({
          arts: ["one"],
          trying: undefined,
          below: ["selfie"],
        });
      }
      expect(place([photo("selfie", complete)], { shown: "r0" }).below).toEqual([]);
    });

    it("they follow the turn off the desktop, and always after a line of the owner's", () => {
      expect(place([one], { column: false }).below).toEqual(["one"]);
      expect(place([item("line", "u1", null, stopped)], { shown: null }).below).toEqual(["line"]);
    });
  });
});
