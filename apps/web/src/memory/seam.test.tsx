import { DEFAULT_SETTINGS, type StoredEpisode } from "@ephemera/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatStore } from "../chat/session.ts";
import { type ChatMemory, type ChatMessage, NO_MEMORY } from "../chat/store.ts";
import { Thread } from "../chat/Thread.tsx";
import { settingsQuery } from "../settings/settings.ts";
import { EpisodeList } from "./EpisodeList.tsx";

// The tab's own session stays out: the thread reads a store of its own.
vi.mock("../chat/session.ts", async () => {
  const { createChatStore } = await import("../chat/store.ts");
  const chatStore = createChatStore(
    async function* () {},
    () => ({
      model: "model-a",
      samplerPresetId: null,
      promptPresetId: null,
      characterId: null,
      personaId: null,
      reasoning: null,
      reasoningEffort: null,
    }),
    {
      clock: () => ({ now: 0, timeZone: "UTC" }),
      fetchPreview: () => Promise.reject(new Error("No previews here")),
    },
  );
  return {
    chatStore,
    // A static render reads the store as it is now (a server render would read its initial state).
    useChat: <T,>(selector: (state: ReturnType<typeof chatStore.getState>) => T) =>
      selector(chatStore.getState()),
  };
});
vi.mock("../chat/character.ts", async (importActual) => ({
  speakerName: (await importActual<typeof import("../chat/character.ts")>()).speakerName,
  useChatCharacter: () => ({ id: "5a1e2b3c-4d5e-4f60-8a1b-2c3d4e5f6a7b", name: "Mira" }),
  usePersona: () => undefined,
  useChatPersona: () => undefined,
  useStoryPersona: () => undefined,
}));
vi.mock("@/app/form-factor.ts", () => ({
  useFormFactor: () => "desktop",
  useSlimPhone: () => false,
  useCoarsePointer: () => false,
}));
vi.mock("../chat/Presence.tsx", () => ({ PictureColumn: () => null, Presence: () => null }));

const EPISODE: StoredEpisode = {
  id: "6b2f3c4d-5e6f-4a71-8b2c-3d4e5f6a7b8c",
  characterId: "5a1e2b3c-4d5e-4f60-8a1b-2c3d4e5f6a7b",
  seq: 0,
  kind: "episode",
  title: "The ferry at dawn",
  summary: "{{user}} was late.",
  cues: ["{{user}}'s map"],
  turns: 4,
  chapterId: null,
  pinned: false,
  revision: 0,
  createdAt: 0,
  updatedAt: 0,
};

const user = (id: string, text: string): ChatMessage => ({
  id,
  role: "user",
  text,
  personaId: null,
  sentAt: 0,
});
const reply = (id: string, text: string): ChatMessage => ({
  id,
  role: "assistant",
  greeting: false,
  edited: false,
  shown: 0,
  replies: [{ id: `${id}-reply`, text, reasoning: "", thoughtMs: null, status: "complete" }],
});

/** The thread of six turns, the first four remembered as `memory` says. */
function thread(memory: Partial<ChatMemory>) {
  chatStore.setState({
    messages: [
      user("u1", "Take me across."),
      reply("r1", "The ferryman pushes off."),
      user("u2", "What do I owe you?"),
      reply("r2", "A favour."),
      user("u3", "We reach the far bank."),
      reply("r3", "Mira steps ashore."),
    ],
    memory: { ...NO_MEMORY, ...memory },
  });
  const client = new QueryClient();
  client.setQueryData(settingsQuery.queryKey, DEFAULT_SETTINGS);
  return () => {
    const out = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <Thread composer={{ current: null }} />
      </QueryClientProvider>,
    );
    return {
      out,
      seam: out.indexOf("data-memory-seam"),
      /** How many turns offer their actions. */
      open: out.match(/aria-label="More actions, /g)?.length ?? 0,
    };
  };
}

afterEach(() => chatStore.setState(chatStore.getInitialState()));

describe("the thread's remembered turns", () => {
  it("are out of sight once folded, and read-only when shown", () => {
    const render = thread({
      horizon: 4,
      recap: [EPISODE.id],
      foldedLatest: { id: EPISODE.id, title: EPISODE.title, from: 0 },
    });
    const { out, seam } = render();
    expect(out).toContain("The ferry at dawn");
    expect(out).not.toContain("Take me across");
    expect(seam).toBeLessThan(out.indexOf("We reach the far bank."));
    chatStore.getState().showFolded(true);
    const shown = render();
    expect(shown.out.indexOf("Take me across")).toBeLessThan(shown.seam);
    expect(shown.open).toBe(2);
  });

  const pending = { attempt: EPISODE.id, boundary: 4, from: 0 };
  it.each<[string, Partial<ChatMemory>]>([
    ["held", { held: [{ id: EPISODE.id, title: EPISODE.title, from: 0, to: 4 }] }],
    ["being written", { status: "remembering", boundary: 4, pending }],
    ["unconfirmed", { status: "failed", failure: "unreachable", boundary: 4, pending }],
  ])("stay in sight above the seam, read-only, while %s", (_, memory) => {
    const { out, seam, open } = thread(memory)();
    expect(out.indexOf("Take me across")).toBeGreaterThan(-1);
    expect(out.indexOf("Take me across")).toBeLessThan(seam);
    expect(open).toBe(2);
  });
});

it("the memories are told to whoever plays, the newest first and a chapter over its own", () => {
  const chapter = { ...EPISODE, id: crypto.randomUUID(), seq: 2, title: "The crossing" };
  const episodes: StoredEpisode[] = [
    { ...EPISODE, chapterId: chapter.id },
    { ...EPISODE, id: crypto.randomUUID(), seq: 1, title: "The bank" },
    { ...chapter, kind: "chapter" },
  ];
  const list = (persona?: string) =>
    renderToStaticMarkup(
      <EpisodeList episodes={episodes} onOpen={() => {}} persona={persona} now={0} />,
    );
  expect(list()).toContain("You were late.");
  expect(list("Aria")).toContain("Aria was late.");
  expect(list("Aria")).not.toContain("{{user}}");
  expect(list().indexOf("The crossing")).toBeLessThan(list().indexOf("The bank"));
  expect(list()).toContain("Show the 1 memory it gathers");
});
