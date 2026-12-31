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

/** Rendered with the settings and the gallery's character in the cache. */
function render(node: ReactNode, settings: Partial<Settings> = {}) {
  const client = new QueryClient();
  client.setQueryData(settingsQuery.queryKey, {
    ...DEFAULT_SETTINGS,
    model: "model-a",
    characterId: "ava",
    comfyuiBaseUrl: "http://127.0.0.1:8188",
    ...settings,
  });
  client.setQueryData(charactersQuery.queryKey, [
    { id: "ava", name: "Ava", nickname: "", tags: [], portrait: null },
  ] as never);
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}
const thread = (settings?: Partial<Settings>) =>
  render(<Thread composer={{ current: null }} />, settings);

const line = (id: string): ChatMessage => ({
  id,
  role: "user",
  text: "Hi",
  personaId: null,
  sentAt: 0,
});
const reply = (id: string, replyId: string, text = "Hello."): ChatMessage => ({
  id,
  role: "assistant",
  greeting: false,
  edited: false,
  shown: 0,
  replies: [{ id: replyId, text, reasoning: "", thoughtMs: null, status: "complete" }],
});

const RUNNING: SceneRun = {
  status: "running",
  phase: "running",
  value: 3,
  max: 8,
  started: 0,
  heard: 0,
};
const COMPLETE: SceneRun = { status: "complete" };
const STOPPED: SceneRun = { status: "stopped" };

const item = (
  id: string,
  run: SceneRun,
  {
    anchorId = "a1",
    replyId = "r1",
    ...request
  }: Partial<SceneItem> & Partial<SceneItem["request"]> = {},
): SceneItem => ({
  id,
  anchorId,
  replyId,
  run,
  request: {
    characterId: "ava",
    personaId: null,
    model: "model-a",
    workflow: { fallback: "w" },
    turns: [],
    ...request,
  },
  ...(run.status === "complete" ? { png: new Uint8Array([1]) } : {}),
});

describe("a picture's place", () => {
  const view = (run: SceneRun, decoded: SceneBitmap = { status: "none" }) =>
    render(
      <SceneView
        id="s1"
        run={run}
        caption="Scene with Ava"
        decoded={decoded}
        onStop={() => {}}
        onRetry={() => {}}
        onHide={() => {}}
      />,
    );

  it("draws on a named canvas, never as an image or a URL", () => {
    const bitmap: ImageBitmap = { width: 2, height: 3, close: () => {} };
    const out = view(COMPLETE, { status: "ready", bitmap, fresh: true });
    expect(out).toMatch(/<canvas[^>]*role="img"[^>]*aria-label="Scene with Ava"/);
    expect(out).not.toMatch(/<img\b|blob:|data:/);
  });

  const STOP = "Stop the picture";
  const AGAIN = "Paint it again";
  const HIDE = "Hide this picture";
  it.each<[string, SceneRun, string, string[], SceneBitmap?]>([
    ["while painted", RUNNING, "Developing the picture", [STOP]],
    ["waiting for a sign-in", { status: "waiting" }, "Waiting for sign-in", [STOP]],
    ["failed", { status: "failed", code: "comfyui" }, "The picture failed.", [AGAIN, HIDE]],
    [
      "skipped",
      { status: "skipped", reason: "unavailable" },
      "ComfyUI is not ready",
      [AGAIN, HIDE],
    ],
    ["stopped", STOPPED, "Stopped", [AGAIN, HIDE]],
    ["unreadable", COMPLETE, "The picture could not be shown", [HIDE], { status: "failed" }],
  ])("%s: says so, with its ways on", (_, run, words, offered, decoded) => {
    const out = view(run, decoded);
    expect(out).toContain(words);
    for (const action of [STOP, AGAIN, HIDE]) {
      expect(out.includes(action), action).toBe(offered.includes(action));
    }
  });
});

describe("Picture this scene", () => {
  const NAME = 'aria-label="Picture this scene"';
  const button = (settings?: Partial<Settings>) => render(<SceneButton className="" />, settings);

  it("stands in the newest turn alone, with an address and a character", () => {
    for (const messages of [[line("u1")], [line("u1"), reply("a1", "r1"), line("u2")]]) {
      chatStore.setState({ messages, scenes: [], memory: NO_MEMORY });
      expect(thread().split(NAME)).toHaveLength(2);
      expect(thread({ comfyuiBaseUrl: "" })).not.toContain(NAME);
      expect(thread({ characterId: null })).not.toContain(NAME);
    }
  });

  it("waits for a model of its own or the chat's, and for the picture on its way", () => {
    const messages = [line("u1"), reply("a1", "r1")];
    chatStore.setState({ messages, scenes: [], memory: NO_MEMORY });
    expect(button({ model: null })).toContain('aria-disabled="true"');
    expect(button({ model: null, imagePromptModel: "b" })).toContain('aria-disabled="false"');
    chatStore.setState({ scenes: [item("s1", RUNNING)] });
    expect(button()).toContain('aria-disabled="true"');
  });
});

it("a photo is offered after the turn that talks about it, until its picture is there", () => {
  const messages = [line("u1"), reply("a1", "r1", "A selfie.")];
  chatStore.setState({ messages, scenes: [], memory: NO_MEMORY });
  expect(thread()).toContain("Develop this selfie");
  expect(thread({ comfyuiBaseUrl: "" })).not.toContain("Develop this");
  const photo = photoOffer(chatStore.getState());
  if (photo === null) throw new Error("no offer");
  chatStore.setState({ scenes: [item("s1", COMPLETE, { photo })] });
  expect(thread()).not.toContain("Develop this");
});

it("a picture folds away with the turn it follows", () => {
  const messages = [line("u1"), reply("a1", "r1"), line("u2"), reply("a2", "r2")];
  const scenes = [item("early", STOPPED), item("late", STOPPED, { anchorId: "a2", replyId: "r2" })];
  const shown = () => thread().split('<li data-scene=""').length - 1;
  chatStore.setState({ messages, scenes, memory: { ...NO_MEMORY, horizon: 2 } });
  expect(shown()).toBe(1);
  chatStore.setState({ memory: { ...NO_MEMORY, horizon: 2, shown: true } });
  expect(shown()).toBe(2);
});

describe("where a turn's pictures go", () => {
  const done = item("done", COMPLETE);
  const running = item("running", RUNNING);
  const failed = item("failed", { status: "failed", code: "comfyui" });
  const photo = item("photo", COMPLETE, { photo: { kind: "selfie", of: "r1" } });
  const otherDone = item("other", COMPLETE, { replyId: "r0" });
  const otherRunning = item("busy", RUNNING, { replyId: "r0" });
  const beside = { shown: "r1", column: true, portrait: true };

  it.each<[string, SceneItem[], Partial<typeof beside>, string[] | null, string[]]>([
    [
      "finished ones and a newer try beside the reply",
      [done, running],
      {},
      ["done", "running"],
      [],
    ],
    [
      "another alternate's nowhere, but its running one below",
      [otherDone, otherRunning, done],
      {},
      ["done"],
      ["busy"],
    ],
    ["a failed try beside the portrait", [failed], {}, ["failed"], []],
    [
      "a failed try below, without a portrait to keep a frame",
      [failed],
      { portrait: false },
      null,
      ["failed"],
    ],
    ["a photo below, never in the portrait's place", [done, photo], {}, ["done"], ["photo"]],
    ["all below off the desktop", [done], { column: false }, null, ["done"]],
  ])("%s", (_, items, place, column, below) => {
    const placed = placeScenes(items, { ...beside, ...place });
    const { arts = [], trying } = placed.column ?? {};
    const ids = [...arts, ...(trying === undefined ? [] : [trying])].map(({ id }) => id);
    expect(placed.column === null ? null : ids).toEqual(column);
    expect(placed.below.map(({ id }) => id)).toEqual(below);
  });
});
