import {
  type CastEntry,
  type CastState,
  DEFAULT_SETTINGS,
  emptyCastAnchor,
  emptyCastState,
} from "@ephemera/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { charactersQuery } from "../characters/queries.ts";
import { settingsQuery } from "../settings/settings.ts";
import { CastPanel, RecordText, rosterFit } from "./Cast.tsx";
import { type ChatCast, EMPTY_CAST } from "./cast-slice.ts";
import { discoveredRegister, openCast, removeFromCast, undoCastRemoval } from "./cast-ui.ts";
import { Presence } from "./Presence.tsx";
import { chatStore } from "./session.ts";
import type { ChatMessage } from "./store.ts";

// A bare chat store the tests fill; a static render reads it as it is now.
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
    { clock: () => ({ now: 0, timeZone: "UTC" }), fetchPreview: () => new Promise(() => {}) },
  );
  return {
    chatStore,
    useChat: <T,>(selector: (state: ReturnType<typeof chatStore.getState>) => T) =>
      selector(chatStore.getState()),
  };
});
// The surface's store read as it is now too: a server render would read its initial state.
vi.mock("zustand", async (original) => ({
  ...(await original<typeof import("zustand")>()),
  useStore: <S, T>(api: { getState: () => S }, selector?: (state: S) => T) =>
    selector === undefined ? api.getState() : selector(api.getState()),
}));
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

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function person(
  n: number,
  name: string,
  { gender = "female", age = "18", state = {}, present = true } = {} as {
    gender?: "female" | "male" | "other";
    age?: string;
    state?: Partial<CastState>;
    present?: boolean;
  },
): CastEntry {
  return {
    id: uuid(n),
    role: "principal",
    anchor: { ...emptyCastAnchor(name, gender), age },
    introduced: true,
    discovered:
      age === "" ? {} : { age: { value: age, basis: "seen", evidence: "test discovery" } },
    aka: [],
    state: { ...emptyCastState(present), ...state },
  };
}

const reply = (id: string): ChatMessage => ({
  id: `message ${id}`,
  role: "assistant",
  greeting: false,
  edited: false,
  shown: 0,
  replies: [{ id, text: "Hello.", reasoning: "", thoughtMs: null, status: "complete" }],
});

/** A chat whose one reply holds a snapshot of `entries`, with `cast` laid over. */
function chat(entries: CastEntry[], cast: Partial<ChatCast> = {}) {
  chatStore.setState({
    messages: [reply("r1")],
    cast: {
      ...EMPTY_CAST,
      snapshots: { r1: { register: { entries }, usage: null, at: 1 } },
      ...cast,
    },
  });
}

/** Renders under a query client, as the app does: the status line reads the settings. */
const panel = () =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <CastPanel placement="float" />
    </QueryClientProvider>,
  );
const record = (entry: CastEntry) => renderToStaticMarkup(<RecordText entry={entry} />);
const entries = (out: string) =>
  [...out.matchAll(/data-cast-entry=""[\s\S]*?<span class="[^"]*">([^<]+)</g)].map((m) => m[1]);

describe("the roster", () => {
  it("fits the room under the picture, folding to one control when nothing else does", () => {
    expect(rosterFit(Number.POSITIVE_INFINITY, 7)).toEqual({
      lines: true,
      shown: 5,
      folded: false,
    });
    expect(rosterFit(12, 3)).toMatchObject({ lines: false, folded: false });
    expect(rosterFit(-3, 4)).toMatchObject({ shown: 1, folded: true });
    expect(rosterFit(-3, 1).folded).toBe(false);
  });

  it("lists the women the story introduced, the rest folded and the away apart", () => {
    const unmet = person(9, "Unmet");
    delete unmet.introduced;
    chat([
      ...[1, 2, 3, 4, 5, 6].map((n) => person(n, `Woman ${n}`, { state: { mood: `mood ${n}` } })),
      person(7, "Ana Pires", { present: false }),
      person(8, "Jonas Reyes", { gender: "male" }),
      unmet,
    ]);
    const out = panel();
    expect(entries(out)).toEqual([...[1, 2, 3, 4, 5, 6].map((n) => `Woman ${n}`), "Ana Pires"]);
    expect(out).toContain("mood 1");
    expect(out).toContain("and 1 more");
    expect(out).toContain("and Ana Pires away");
    chat([person(8, "Jonas Reyes", { gender: "male" }), unmet]);
    expect(panel()).toBe("");
  });

  it("keeps what the player has not learned out of the panel, a correction apart", () => {
    const mara = person(1, "Mara", { age: "early twenties" });
    mara.anchor = { ...mara.anchor, age: "24", breasts: "secret", personality: "secret" };
    chat([mara], {
      corrections: { [mara.id]: { anchor: { personality: "guarded" }, state: {} } },
    });
    const [known] = discoveredRegister(chatStore.getState()).entries;
    if (known === undefined) throw new Error("Mara is not listed");
    expect(known.anchor).toMatchObject({
      age: "early twenties",
      breasts: "",
      personality: "guarded",
    });
    expect(panel() + record(known)).not.toContain("secret");
  });

  it("offers Undo where someone was removed, until the panel is used again", () => {
    const mara = person(1, "Mara");
    chat([mara]);
    removeFromCast(mara);
    expect(entries(panel())).toEqual([]);
    expect(panel()).toContain("Undo removing Mara");
    undoCastRemoval();
    expect(entries(panel())).toEqual(["Mara"]);
    removeFromCast(mara);
    openCast(null, null);
    expect(panel()).not.toContain("Undo removing Mara");
  });
});

describe("the status line", () => {
  const TRY_AGAIN = "Try again to update the cast";
  const sheet = { fingerprint: "f".repeat(64), revision: 0, entries: [] };

  it.each([
    ["the card is read", { sheetStatus: "loading" }, null],
    ["a model is missing", { sheetStatus: "waiting" }, null],
    ["the card could not be read", { sheetStatus: "failed" }, "Try again to read the cast"],
    [
      "the keeper failed",
      { sheet, status: "failed", failure: "cast_failed", failures: 1 },
      TRY_AGAIN,
    ],
  ] as const)("shows while nobody is known and %s", (_, cast, action) => {
    chatStore.setState({ messages: [reply("r1")], cast: { ...EMPTY_CAST, ...cast } });
    const out = panel();
    expect(out).toContain("data-cast-status");
    expect(out.includes("Try again")).toBe(action !== null);
    if (action !== null) expect(out).toContain(action);
  });

  it("is gone once the keeper answered with nobody to list", () => {
    chat([], { sheet });
    expect(panel()).toBe("");
  });

  it("offers the retry only while the reply that failed is shown", () => {
    chat([person(1, "Mara")], { status: "failed", failure: "upstream_busy", failures: 1 });
    const failed = reply("r2");
    chatStore.setState((state) => ({ messages: [...state.messages, failed] }));
    expect(panel()).toContain(TRY_AGAIN);
    if (failed.role !== "assistant") throw new Error("Expected a reply");
    const stopped = failed.replies.map((shown) => ({ ...shown, status: "stopped" as const }));
    chatStore.setState((state) => ({
      messages: [...state.messages.slice(0, 1), { ...failed, replies: stopped }],
    }));
    expect(panel()).not.toContain(TRY_AGAIN);
    expect(entries(panel())).toEqual(["Mara"]);
  });
});

describe("a record", () => {
  const mara = person(1, "Mara Battin", { state: { outfit: "grey hoodie", activity: "reading" } });
  mara.anchor = { ...mara.anchor, hair: "dark", personality: "shy, curious" };
  const editable = (out: string) =>
    [...out.matchAll(/data-cast-edit="([a-z]+)"/g)].map((match) => match[1]);

  it("offers what is known first and every other detail to write under it", () => {
    chat([mara]);
    const [known = "", more = ""] = record(mara).split("More details");
    expect(editable(known)).toEqual(["activity", "outfit", "age", "hair", "personality"]);
    expect(editable(more)).toContain("skin");
    expect(editable(more)).not.toContain("hair");
  });

  it("offers Revert on a corrected field, an emptied one included", () => {
    chat([mara], { corrections: { [mara.id]: { anchor: { hair: "" }, state: {} } } });
    const out = record({ ...mara, anchor: { ...mara.anchor, hair: "" } });
    expect(out).toContain("Revert hair");
    expect(out).not.toContain("Revert outfit");
  });

  it("marks what the newest reply changed", () => {
    chatStore.setState({
      messages: [reply("r1"), reply("r2")],
      cast: {
        ...EMPTY_CAST,
        snapshots: {
          r1: { register: { entries: [mara] }, usage: null, at: 1 },
          r2: {
            register: { entries: [{ ...mara, state: { ...mara.state, activity: "dancing" } }] },
            usage: null,
            at: 2,
          },
        },
      },
    });
    const out = record(mara);
    expect(out).toMatch(/data-cast-field="activity" data-cast-changed/);
    expect(out).not.toMatch(/data-cast-field="outfit" data-cast-changed/);
  });

  it("keeps hidden details in a closed section of their own, each to end or take back", () => {
    chat([{ ...mara, hidden: { mood: "furious", injuries: "a cut palm" } }], {
      corrections: { [mara.id]: { anchor: {}, state: {}, hidden: { mood: { version: 1 } } } },
    });
    const out = record(mara);
    const section = /<details data-cast-hidden=""[\s\S]*?<\/details>/.exec(out)?.[0] ?? "";
    expect(section).not.toMatch(/<details[^>]* open/);
    expect(section).toContain("a cut palm");
    expect(section).toContain("End hidden injuries");
    expect(section).toContain("Undo ending hidden mood");
    expect(out.replace(section, "")).not.toContain("a cut palm");
    expect(out).not.toContain("furious");
    chat([mara]);
    expect(record(mara)).not.toContain("data-cast-hidden");
  });
});

describe("the presence column", () => {
  function presence(characterId: string | null) {
    const client = new QueryClient();
    const settings = { ...DEFAULT_SETTINGS, characterId, comfyuiBaseUrl: "" };
    client.setQueryData(settingsQuery.queryKey, settings);
    const ava = { id: "ava", name: "Ava", tags: [], portrait: null };
    client.setQueryData(charactersQuery.queryKey, [ava] as never);
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <Presence placement="float" />
      </QueryClientProvider>,
    );
  }

  it("holds the roster without a portrait, and nothing without a character", () => {
    chat([person(1, "Mara")]);
    expect(presence("ava")).toContain("Mara");
    expect(presence(null)).toBe("");
  });
});
