import {
  type CastEntry,
  type CastState,
  DEFAULT_SETTINGS,
  emptyCastAnchor,
  emptyCastState,
} from "@ephemera/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { charactersQuery } from "../characters/queries.ts";
import { settingsQuery } from "../settings/settings.ts";
import { CastHeaderControl, CastPanel, RecordText, rosterFit } from "./Cast.tsx";
import { type ChatCast, EMPTY_CAST } from "./cast-slice.ts";
import {
  discoveredRegister,
  openCast,
  removeFromCast,
  setCastFold,
  undoCastRemoval,
  useCastSurface,
} from "./cast-ui.ts";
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
const motion = vi.hoisted(() => ({ reduced: false, factor: "desktop" }));
vi.mock("@/app/form-factor.ts", async (original) => ({
  ...(await original<typeof import("@/app/form-factor.ts")>()),
  useFormFactor: () => motion.factor,
  useSlimPhone: () => false,
  useCoarsePointer: () => false,
}));
vi.mock("@/app/reduced-motion.ts", () => ({
  useReducedMotion: () => motion.reduced,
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

const reply = (id: string, replyId: string): ChatMessage => ({
  id,
  role: "assistant",
  greeting: false,
  edited: false,
  shown: 0,
  replies: [{ id: replyId, text: "Hello.", reasoning: "", thoughtMs: null, status: "complete" }],
});

/** A chat whose one reply holds a snapshot of `entries`, with `cast` laid over. */
function chat(entries: CastEntry[], cast: Partial<ChatCast> = {}) {
  chatStore.setState({
    messages: [reply("m1", "r1")],
    cast: {
      ...EMPTY_CAST,
      snapshots: { r1: { register: { entries }, usage: null, at: 1 } },
      ...cast,
    },
  });
}

/** Renders under a query client, as the app does: the status line reads the settings. */
const inApp = (node: ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>,
  );
const panel = () => inApp(<CastPanel placement="float" />);
const status = (out: string) => /data-cast-status=""[^>]*>(?:<span[^>]*>)?([^<]*)</.exec(out)?.[1];
const updating = (out: string) => /data-cast-updating=""[^>]*>([^<]*)</.exec(out)?.[1];
const entries = (out: string) =>
  [...out.matchAll(/data-cast-entry=""[\s\S]*?<span class="[^"]*">([^<]+)</g)].map((m) => m[1]);

beforeEach(() => {
  motion.reduced = false;
  motion.factor = "desktop";
  vi.useRealTimers();
});

describe("the roster", () => {
  it("lists what fits under the picture: every state line, else names, else one control for all", () => {
    expect(rosterFit(Number.POSITIVE_INFINITY, 7)).toEqual({
      lines: true,
      shown: 5,
      folded: false,
    });
    expect(rosterFit(-3, 4)).toEqual({ lines: false, shown: 1, folded: true });
    // One person and nobody else to lead to: her name is as short as any control.
    expect(rosterFit(-3, 1)).toEqual({ lines: false, shown: 1, folded: false });
    expect(rosterFit(-3, 1, { away: true }).folded).toBe(true);
    for (const away of [false, true]) {
      for (const coarse of [false, true]) {
        for (let present = 1; present <= 8; present++) {
          for (let room = 0; room <= 45; room += 0.25) {
            const { lines, shown, folded } = rosterFit(room, present, { away, coarse });
            // As the rows measure, gaps included: under a finger the bare names and the disclosures are taller.
            const entry = lines ? 4.25 : coarse ? 3 : 1.75;
            const disclosures = (shown < present ? 1 : 0) + (away ? 1 : 0);
            const height = 4.875 + shown * entry + disclosures * (coarse ? 3.25 : 1.875);
            // Taller than the room only folded to one control, or for someone alone.
            expect(folded || (present === 1 && !away) || height <= room).toBe(true);
            expect(folded && height <= room).toBe(false);
            expect(shown).toBeLessThanOrEqual(Math.min(present, 5));
            // More room never shows fewer people.
            expect(rosterFit(room + 0.25, present, { away, coarse }).shown).toBeGreaterThanOrEqual(
              shown,
            );
          }
        }
      }
    }
  });

  it("calls nobody away before the keeper has answered", () => {
    chat([person(1, "Ana", { present: false }), person(2, "Bea")], { snapshots: {} });
    // Without a snapshot the register is the sheet's and the memory's, which place nobody.
    expect(panel()).not.toContain("away");
  });

  it("shows effective ages and fields in roster, record and edit controls", () => {
    const mara = {
      ...person(1, "Mara"),
      developments: { age: "31", hair: "short silver hair" },
      discovered: {
        age: { value: "31", basis: "told" as const, evidence: "test discovery" },
        hair: { value: "short silver hair", basis: "seen" as const, evidence: "test discovery" },
      },
    };
    mara.anchor.hair = "long black hair";
    chat([mara]);
    expect(panel()).toContain("(31)</span>");
    const record = renderToStaticMarkup(<RecordText entry={mara} />);
    expect(record).toContain("short silver hair");
    expect(record).not.toContain("long black hair");
  });
  it("keeps unintroduced people and canonical secrets out of the public register", () => {
    const hidden = person(1, "Hidden", { age: "24" });
    delete hidden.introduced;
    delete hidden.discovered;
    hidden.anchor.breasts = "canonical secret";
    chat([hidden]);
    expect(panel()).toBe("");
    expect(discoveredRegister(chatStore.getState()).entries).toEqual([]);

    const gradual = person(2, "Mara", { age: "24" });
    gradual.anchor.age = "24";
    gradual.anchor.personality = "secretly guarded";
    gradual.anchor.breasts = "canonical secret";
    gradual.discovered = {
      age: { value: "early twenties", basis: "seen", evidence: "test discovery" },
    };
    chat([gradual]);
    const [publicEntry] = discoveredRegister(chatStore.getState()).entries;
    expect(publicEntry?.anchor).toMatchObject({
      name: "Mara",
      age: "early twenties",
      personality: "",
      breasts: "",
    });
    expect(panel()).not.toContain("canonical secret");
    if (!publicEntry) throw new Error("Missing public entry");
    const out = renderToStaticMarkup(<RecordText entry={publicEntry} />);
    expect(out).toContain("Hidden from you");
    expect(out).toContain("early twenties");
    expect(out).not.toContain("canonical secret");
    expect(out).not.toContain("secretly guarded");
    expect(out).not.toContain('data-cast-edit="breasts"');
    expect(out).toContain('data-cast-edit="weight"');
  });

  it("lets owner corrections reveal or clear public fields without exposing canon", () => {
    const mara = person(1, "Mara");
    mara.anchor.personality = "canonical secret";
    mara.discovered = {};
    chat([mara], {
      corrections: { [mara.id]: { anchor: { personality: "owner established" }, state: {} } },
    });
    expect(discoveredRegister(chatStore.getState()).entries[0]?.anchor).toMatchObject({
      personality: "owner established",
      breasts: "",
    });
  });

  it("lists women only, each with the age's first token and a clamped state line of mood and activity", () => {
    chat([
      person(1, "Mara Battin", {
        age: "18, looks younger",
        state: { activity: "scrolling her phone", mood: "nervous", outfit: "a hoodie" },
      }),
      person(2, "Jonas Reyes", { gender: "male", age: "34" }),
      person(3, "Kim", { gender: "other" }),
    ]);
    const out = panel();
    expect(entries(out)).toEqual(["Mara Battin"]);
    expect(out).toContain('<span class="font-normal text-reed"> (18)</span>');
    expect(out).toContain(">nervous, scrolling her phone</span>");
    // Cut at whole lines with an ellipsis, a line more in a roomy column.
    expect(out).toMatch(/class="[^"]*line-clamp-2 [^"]*"[^>]*>nervous/);
    expect(out).not.toContain("max-h-[2lh]");
    expect(out).not.toContain("a hoodie");
    expect(out).toMatch(/<ul aria-label="Cast"/);
    expect(out).toMatch(
      /data-cast-entry="" data-present="true" aria-haspopup="dialog" aria-expanded="false"/,
    );
    expect(out).toContain("touch:min-h-11");
  });

  it("shows five present, then the rest behind a disclosure, and the away by name or count", () => {
    const present = [1, 2, 3, 4, 5, 6, 7].map((n) => person(n, `Woman ${n}`));
    chat([
      ...present,
      person(8, "Ana Pires", { present: false, state: { position: "behind the bar" } }),
    ]);
    let out = panel();
    expect(out.split("<details").length - 1).toBe(2);
    expect(out).toMatch(/<summary[^>]*><span[^>]*>and 2 more/);
    expect(out).toContain(">and Ana Pires away");
    expect(out).toContain(">last seen: behind the bar</span>");
    expect(out).toMatch(/data-present="false"/);

    chat([person(1, "Ana", { present: false }), person(2, "Bea", { present: false })]);
    out = panel();
    // Nobody is listed above it, so nothing for "and" to follow.
    expect(out).toContain(">2 away");
    expect(out).not.toContain("and 2 away");
    expect(out).not.toContain('aria-label="Cast"');
  });

  it("gives an age that leads with a number, and none for one in words", () => {
    chat([person(1, "Mara", { age: "late twenties" }), person(2, "Bea", { age: "31." })]);
    const out = panel();
    expect(out).not.toContain("(late)");
    expect(out).toMatch(/>Mara<\/span>/);
    expect(out).toContain('<span class="font-normal text-reed"> (31)</span>');
  });

  it("shows nothing with no woman in the register, a present man included", () => {
    chat([person(1, "Jonas Reyes", { gender: "male" })]);
    expect(panel()).toBe("");
  });

  it("keeps a narrow column to names and ages, the away as a count", () => {
    motion.factor = "tablet";
    chat([
      person(1, "Mara Battin", { state: { activity: "reading", mood: "calm" } }),
      person(2, "Ana Pires", { present: false }),
    ]);
    const out = panel();
    expect(entries(out)).toEqual(["Mara Battin", "Ana Pires"]);
    expect(out).not.toContain("reading, calm");
    expect(out).toMatch(/<summary[^>]*><span[^>]*>1 away/);
  });

  it("leaves a quiet line with Undo where a removed entry was, until the next snapshot lands", () => {
    const mara = person(1, "Mara");
    const bea = person(2, "Bea");
    chat([mara, bea]);
    removeFromCast(mara);
    let out = panel();
    expect(entries(out)).toEqual(["Bea"]);
    expect(out).toMatch(/aria-live="polite"[^>]*>Mara removed\.<\/span>/);
    expect(out).toContain('aria-label="Undo removing Mara"');
    expect(out.indexOf("Mara removed.")).toBeLessThan(out.indexOf(">Bea<"));

    chatStore.setState((state) => ({
      messages: [...state.messages, reply("m2", "r2")],
      cast: {
        ...state.cast,
        snapshots: {
          ...state.cast.snapshots,
          r2: { register: { entries: [bea] }, usage: null, at: 2 },
        },
      },
    }));
    out = panel();
    expect(out).not.toContain("Mara removed.");
    expect(entries(out)).toEqual(["Bea"]);
  });

  it("stays mounted for the line when the last woman is removed, and Undo brings her back", () => {
    const mara = person(1, "Mara");
    chat([mara]);
    removeFromCast(mara);
    let out = panel();
    expect(out).toContain('data-cast=""');
    expect(out).toContain("Mara removed.");
    expect(out).not.toContain("data-cast-entry");
    undoCastRemoval();
    out = panel();
    expect(entries(out)).toEqual(["Mara"]);
    expect(out).not.toContain("removed.");
  });

  it("ends the line once the panel is used again", () => {
    const mara = person(1, "Mara");
    chat([mara, person(2, "Bea")]);
    removeFromCast(mara);
    openCast(null, null);
    expect(panel()).not.toContain("Mara removed.");
  });

  it("lets go of the whole surface on Clear, the control it hung from included", () => {
    chat([person(1, "Mara")]);
    openCast(
      "00000000-0000-4000-8000-000000000001",
      // A roster control of the old thread; the render has no DOM.
      {} as HTMLElement,
      "inline-end",
    );
    // biome-ignore lint/correctness/noComponentHookFactories: a probe rendered to static markup, with no state to lose.
    function Surface() {
      const [open, anchored, shown] = [
        useCastSurface((surface) => surface.open),
        useCastSurface((surface) => surface.anchor !== null),
        useCastSurface((surface) => surface.entryId),
      ];
      return <p>{`${open} ${anchored} ${shown}`}</p>;
    }
    expect(renderToStaticMarkup(<Surface />)).toContain("true true 00000000");
    chatStore.getState().clear();
    expect(renderToStaticMarkup(<Surface />)).toContain("false false null");
  });
});

describe("the status line", () => {
  const woman = [person(1, "Mara")];

  it("reads the card before anyone is known", () => {
    chatStore.setState({ messages: [], cast: { ...EMPTY_CAST, sheetStatus: "loading" } });
    const out = panel();
    expect(status(out)).toBe("Reading the card");
    expect(out).toContain('aria-live="polite"');
    expect(out).not.toContain("data-cast-entry");
  });

  it.each(["float", "band"] as const)(
    "holds the %s panel from the read card to the first keeper answer, then follows who is listed",
    (placement) => {
      const {
        state: _state,
        introduced: _introduced,
        discovered: _discovered,
        ...subject
      } = person(1, "Mara");
      const sheet = { fingerprint: "f".repeat(64), revision: 0, entries: [subject] };
      const show = () => inApp(<CastPanel placement={placement} />);
      chatStore.setState({
        messages: [reply("m1", "r1")],
        cast: { ...EMPTY_CAST, sheet, status: "seeding" },
      });
      const waiting = show();
      expect(waiting).toContain("Updating…");
      expect(waiting).not.toContain("data-cast-entry");
      // The same wait when the first answer follows a reply instead of the greeting.
      chatStore.setState((state) => ({ cast: { ...state.cast, status: "updating" } }));
      expect(show()).toContain("Updating…");
      // Answered with nobody to list: the panel goes, and later updates never bring it back empty.
      chatStore.setState((state) => ({
        cast: {
          ...state.cast,
          status: "idle",
          snapshots: { r1: { register: { entries: [] }, usage: null, at: 1 } },
        },
      }));
      expect(show()).toBe("");
      chatStore.setState((state) => ({
        messages: [...state.messages, reply("m2", "r2")],
        cast: { ...state.cast, status: "updating" },
      }));
      expect(show()).toBe("");
      // A card that names no one has nobody to wait for.
      chatStore.setState({
        messages: [reply("m1", "r1")],
        cast: { ...EMPTY_CAST, sheet: { ...sheet, entries: [] }, status: "seeding" },
      });
      expect(show()).toBe("");
    },
  );

  it("says what fills the cast while it waits for a model, without a failure or Try again", () => {
    chatStore.setState({ messages: [], cast: { ...EMPTY_CAST, sheetStatus: "waiting" } });
    const out = panel();
    expect(status(out)).toBe("Choose a model to load the cast.");
    expect(out).not.toContain("Try again");
    expect(out).not.toContain("couldn&#x27;t");
  });

  it("says a failure in the interface's voice, with Try again", () => {
    chat(woman, { status: "failed", failure: "cast_failed", failures: 1 });
    chatStore.setState((state) => ({ messages: [...state.messages, reply("m2", "r2")] }));
    const out = panel();
    expect(status(out)).toBe("Cast couldn&#x27;t update.");
    expect(out).toContain('aria-label="Try again to update the cast"');
    chatStore.setState((state) => ({ cast: { ...state.cast, failures: 3 } }));
    expect(status(panel())).toBe("Showing the last known cast.");
    chatStore.setState((state) => ({
      cast: { ...state.cast, failure: "upstream_busy", failures: 1 },
    }));
    expect(status(panel())).toBe("Cast couldn&#x27;t update: the cast model is busy.");
    chatStore.setState((state) => ({
      cast: { ...state.cast, failure: "upstream_signed_out", failures: 1 },
    }));
    expect(status(panel())).toBe(
      "Cast couldn&#x27;t update: the cast model&#x27;s provider has no working sign-in.",
    );
  });

  it.each(["float", "band"] as const)(
    "shows the keeper failure and existing retry in the empty %s panel",
    (placement) => {
      chatStore.setState({
        messages: [reply("m1", "r1")],
        cast: {
          ...EMPTY_CAST,
          sheet: { fingerprint: "f".repeat(64), revision: 0, entries: [] },
          status: "failed",
          failure: "cast_failed",
          failures: 1,
        },
      });
      const out = inApp(<CastPanel placement={placement} />);
      expect(status(out)).toBe("Cast couldn&#x27;t update.");
      expect(out).toContain('aria-label="Try again to update the cast"');
      expect(out).not.toContain("data-cast-entry");

      // Try again keeps the panel up, so its progress shows where the button was.
      chatStore.setState((state) => ({ cast: { ...state.cast, status: "updating" } }));
      const retrying = inApp(<CastPanel placement={placement} />);
      expect(retrying).toContain("Updating…");
      expect(retrying).not.toContain("data-cast-entry");
      chatStore.setState((state) => ({ cast: { ...state.cast, status: "failed" } }));

      // A covered target must not resurrect a failure from a hidden reply.
      chatStore.setState((state) => ({
        cast: {
          ...state.cast,
          snapshots: { r1: { register: { entries: [] }, usage: null, at: 1 } },
        },
      }));
      expect(inApp(<CastPanel placement={placement} />)).toBe("");
    },
  );

  it.each([
    ["complete", "length", "Partial"],
    ["complete", "content-filter", "Partial"],
    ["stopped", undefined, "Stopped"],
    ["failed", undefined, ""],
    ["streaming", undefined, "Streaming"],
  ] as const)(
    "hides a failed C1 behind %s/%s C2 until C1 is shown again",
    (ending, finishReason, text) => {
      chat(woman, { status: "failed", failure: "upstream_busy", failures: 1 });
      const message = reply("m2", "c1");
      if (message.role !== "assistant") throw new Error("assistant fixture");
      const c1 = message.replies[0];
      if (c1 === undefined) throw new Error("reply fixture");
      message.replies.push({
        ...c1,
        id: "c2",
        status: ending,
        text,
        ...(finishReason === undefined ? {} : { finishReason }),
      });
      message.shown = 1;
      chatStore.setState((state) => ({ messages: [...state.messages, message] }));
      const failure = chatStore.getState().cast;
      let out = panel();
      expect(status(out)).toBe(text === "" ? "" : "As of the previous reply");
      expect(out).not.toContain("Try again");
      expect(entries(out)).toEqual(["Mara"]);
      chatStore.setState((state) => ({
        messages: [...state.messages.slice(0, 1), { ...message, shown: 0 }],
      }));
      out = panel();
      expect(status(out)).toBe("Cast couldn&#x27;t update: the cast model is busy.");
      expect(out).toContain('aria-label="Try again to update the cast"');
      expect(chatStore.getState().cast).toBe(failure);
    },
  );

  it("hides the keeper failure while C1 is being continued behind covered B", () => {
    chat(woman, { status: "failed", failure: "cast_failed", failures: 1 });
    const message = reply("m2", "c1");
    if (message.role !== "assistant") throw new Error("assistant fixture");
    message.replies = message.replies.map((reply) => ({ ...reply, status: "streaming" }));
    chatStore.setState((state) => ({ messages: [...state.messages, message] }));
    expect(status(panel())).toBe("As of the previous reply");
    expect(panel()).not.toContain("Try again");
    expect(chatStore.getState().cast).toMatchObject({ status: "failed", failure: "cast_failed" });
  });

  it("keeps the sheet retry available during a first keeper with no entries", () => {
    chatStore.setState({
      messages: [reply("m1", "r1")],
      cast: {
        ...EMPTY_CAST,
        status: "updating",
        sheetStatus: "failed",
      },
    });
    const out = panel();
    expect(status(out)).toBe("Couldn&#x27;t read the cast from the card.");
    expect(out).toContain('aria-label="Try again to read the cast from the card"');
    expect(out).not.toContain('aria-label="Try again to update the cast"');
  });

  it("says the card could not be read when nobody is known yet, with its own Try again", () => {
    chatStore.setState({ messages: [], cast: { ...EMPTY_CAST, sheetStatus: "failed" } });
    const out = panel();
    expect(status(out)).toBe("Couldn&#x27;t read the cast from the card.");
    expect(out).toContain('aria-label="Try again to read the cast from the card"');
    expect(out).not.toContain('aria-label="Try again to update the cast"');
    // With someone known, the panel shows them and stays quiet about the sheet.
    chat(woman, { sheetStatus: "failed" });
    expect(status(panel())).toBe("");
  });

  it("keeps the sheet retry visible for uncovered B behind empty failed C", () => {
    const empty = reply("m2", "r2");
    if (empty.role === "assistant")
      empty.replies = [{ id: "r2", text: "", reasoning: "", thoughtMs: null, status: "failed" }];
    chatStore.setState({
      messages: [reply("m1", "r1"), empty],
      cast: { ...EMPTY_CAST, sheetStatus: "failed" },
    });
    const out = panel();
    expect(status(out)).toBe("Couldn&#x27;t read the cast from the card.");
    expect(out).toContain('aria-label="Try again to read the cast from the card"');
  });

  it.each(["length", "content-filter"] as const)(
    "keeps partial %s text visibly stale after older B has a snapshot",
    (finishReason) => {
      chat(woman);
      const partial = reply("m2", "r2");
      if (partial.role === "assistant")
        partial.replies = partial.replies.map((reply) => ({ ...reply, finishReason }));
      chatStore.setState((state) => ({ messages: [...state.messages, partial] }));
      const out = panel();
      expect(status(out)).toBe("As of the previous reply");
      expect(out).not.toContain("Try again");
    },
  );

  it("says the cast is as of the previous reply when the shown one has no snapshot", () => {
    chat(woman);
    chatStore.setState((state) => ({ messages: [...state.messages, reply("m2", "r2")] }));
    const out = panel();
    expect(status(out)).toBe("As of the previous reply");
    expect(out).not.toContain("Try again");
  });

  it("says Updating beside Cast and runs a light along its hairline while updating", () => {
    chat(woman, { status: "updating" });
    let out = panel();
    expect(updating(out)).toBe("Updating…");
    expect(out).toContain("data-cast-drift");
    expect(out).toContain("lamplight-edge");
    expect(status(out)).toBe("");
    // Under reduced motion the words stay; the light is not drawn (lamplight-edge's own rule).
    motion.reduced = true;
    out = panel();
    expect(updating(out)).toBe("Updating…");
    chat(woman);
    out = panel();
    expect(updating(out)).toBeUndefined();
    expect(out).not.toContain("data-cast-drift");
  });

  it("keeps the band's names in place: Updating is said, and shown only under reduced motion", () => {
    chat(woman, { status: "updating" });
    let out = inApp(<CastPanel placement="band" />);
    expect(updating(out)).toBe("Updating…");
    expect(out).toMatch(/class="sr-only"[^>]*><span[^>]*data-cast-updating/);
    expect(out).toContain("data-cast-drift");
    motion.reduced = true;
    out = inApp(<CastPanel placement="band" />);
    expect(out).not.toMatch(/class="sr-only"[^>]*><span[^>]*data-cast-updating/);
  });

  it("keeps the phone header's control still while updating", () => {
    chat(woman, { status: "updating" });
    expect(renderToStaticMarkup(<CastHeaderControl />)).not.toContain("animate-");
  });
});

describe("a record", () => {
  const mara = person(1, "Mara Battin", {
    state: { outfit: "grey hoodie", activity: "reading" },
  });
  mara.anchor = {
    ...mara.anchor,
    ethnicity: "Portuguese",
    hair: "dark, shoulder-length",
    breasts: "C cup, small and round",
    personality: "shy, curious",
    fetishes: "slow undressing, being watched",
    taboos: "none",
  };

  const headings = (out: string) => [...out.matchAll(/<h3[^>]*>([^<]+)</g)].map((m) => m[1]);
  // The recorded rows: those under More details wait to be written.
  const labels = (out: string) =>
    [...(out.split("More details")[0] ?? "").matchAll(/<dt[^>]*>([^<]+)</g)].map((m) => m[1]);

  it("reads in labelled sections, the state first with the activity as its lead, the body next to the looks", () => {
    chat([mara]);
    const out = renderToStaticMarkup(<RecordText entry={mara} />);
    expect(headings(out)).toEqual(["Now", "Looks", "Intimate", "Character"]);
    expect(out).toMatch(
      /<span class="sr-only">Correct activity: <\/span><span data-cast-field="activity"/,
    );
    expect(labels(out)).toEqual([
      "Outfit",
      "Age",
      "Ethnicity",
      "Hair",
      "Breasts",
      "Fetishes",
      "Taboos",
      "Personality",
    ]);
    expect(out).toMatch(
      /<dt[^>]*>Ethnicity<\/dt><dd[^>]*><button[^>]*data-cast-edit="ethnicity"[^>]*><svg[^>]*data-icon="Edit"[^>]*>[\s\S]*?<\/svg><span class="sr-only">Correct ethnicity: <\/span><span data-cast-field="ethnicity"/,
    );
    // Prose stays plain; keywords take their field's tone, each on its own.
    expect(out).toMatch(/data-cast-field="breasts">C cup, small and round</);
    expect(out).toMatch(/data-tone="rose" class="tone-wash">slow undressing</);
    expect(out).toMatch(/data-tone="iris" class="tone-wash">none</);
    expect(out).toContain('data-cast-field="age"');
    expect(out.split("More details")[1]).not.toContain('data-cast-edit="age"');
    expect(out).not.toContain("Revert");
    expect(out).not.toContain("Last seen");
  });

  it("sets a short keyword list apart, each word its own highlight, and a phrase as written", () => {
    chat([mara]);
    const out = renderToStaticMarkup(<RecordText entry={mara} />);
    // A hidden comma between the words, so they read aloud and copy apart.
    expect(out).toMatch(
      /data-cast-field="personality"[^>]*><span data-tone="sage" class="tone-wash">shy<\/span><span data-tone="sage" class="tone-wash"><span class="sr-only">, <\/span>curious<\/span>/,
    );
    for (const personality of [
      "quiet until she trusts you",
      "shy, but warms up",
      "shy, curious, and loyal",
      "loyal, if guarded",
    ]) {
      const prose = { ...mara, anchor: { ...mara.anchor, personality } };
      chat([prose]);
      expect(renderToStaticMarkup(<RecordText entry={prose} />)).toContain(
        `data-cast-field="personality">${personality}<`,
      );
    }
  });

  it("keeps a keyword list's correction hairline and Revert on the field", () => {
    chat([mara], {
      corrections: { [mara.id]: { anchor: { personality: "shy, curious" }, state: {} } },
    });
    const out = renderToStaticMarkup(<RecordText entry={mara} />);
    expect(out).toMatch(/data-cast-field="personality" data-cast-corrected="" class="flex/);
    expect(out).toContain(">Revert personality</button>");
  });

  it("marks a corrected field with its hairline, and puts its Revert under its row", () => {
    chat([mara], {
      corrections: {
        [mara.id]: {
          anchor: { hair: "dark, shoulder-length" },
          state: { outfit: { value: "grey hoodie", version: 1 } },
        },
      },
    });
    const out = renderToStaticMarkup(<RecordText entry={mara} />);
    expect(out).toMatch(/data-cast-field="hair" data-cast-corrected=""/);
    expect(out).toMatch(
      /shoulder-length<\/span><\/button><div[^>]*><button[^>]*>Revert hair<\/button><\/div><\/dd>/,
    );
    expect(out).toMatch(
      /grey hoodie<\/span><\/button><div[^>]*><button[^>]*>Revert outfit<\/button><\/div><\/dd>/,
    );
  });

  it("keeps a corrected field cleared to nothing, so its Revert stays", () => {
    chat([mara], { corrections: { [mara.id]: { anchor: { ethnicity: "" }, state: {} } } });
    const cleared = { ...mara, anchor: { ...mara.anchor, ethnicity: "" } };
    const out = renderToStaticMarkup(<RecordText entry={cleared} />);
    expect(labels(out)).toContain("Ethnicity");
    expect(out).toContain(">Revert ethnicity</button>");
  });

  it("keeps a cleared, corrected activity as the lead with its Revert", () => {
    const cleared = { ...mara, state: { ...mara.state, activity: "" } };
    chat([cleared], {
      corrections: { [mara.id]: { anchor: {}, state: { activity: { value: "", version: 1 } } } },
    });
    const out = renderToStaticMarkup(<RecordText entry={cleared} />);
    expect(out).toMatch(
      /Correct activity: <\/span><span data-cast-field="activity" data-cast-corrected=""/,
    );
    expect(out).toContain(">Revert activity</button>");
  });

  it("shows only a minor entry's sections that hold something, an absent one as last seen", () => {
    const minor = person(2, "Waitress", { present: false, state: { position: "by the door" } });
    minor.anchor = { ...minor.anchor, ethnicity: "Thai" };
    chat([minor]);
    const out = renderToStaticMarkup(<RecordText entry={minor} />);
    expect(headings(out)).toEqual(["Last seen", "Looks"]);
    expect(labels(out)).toEqual(["Position", "Age", "Ethnicity"]);
    // What a reader looks for is answered even where there is nothing yet.
    expect(out).toContain("Intimate: nothing known yet");
  });

  it("says so when nothing past the name is recorded, and shows an age in words", () => {
    const bare = person(3, "Bea", { age: "late twenties" });
    chat([bare]);
    const out = renderToStaticMarkup(<RecordText entry={bare} />);
    expect(headings(out)).toEqual(["Looks"]);
    expect(labels(out)).toEqual(["Age"]);
    const nothing = person(4, "Cleo", { age: "" });
    chat([nothing]);
    const empty = renderToStaticMarkup(<RecordText entry={nothing} />);
    expect(empty).toContain("No details known yet.");
    expect(empty).not.toContain("Intimate: nothing known yet");
  });

  it("washes the fields the newest snapshot changed as it lands, and joins it where it is once remounted", () => {
    const at = Date.UTC(2026, 9, 25, 12);
    const before = person(1, "Mara Battin", { state: { activity: "reading" } });
    const after = person(1, "Mara Battin", { state: { activity: "dancing" } });
    chatStore.setState({
      messages: [
        reply("m1", "r1"),
        { id: "u1", role: "user", text: "Hi", personaId: null, sentAt: 0 },
        reply("m2", "r2"),
      ],
      cast: {
        ...EMPTY_CAST,
        snapshots: {
          r1: { register: { entries: [before] }, usage: null, at: at - 60_000 },
          r2: { register: { entries: [after] }, usage: null, at },
        },
      },
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at + 100);
    const fresh = renderToStaticMarkup(<RecordText entry={after} />);
    expect(fresh).toMatch(/data-cast-field="activity" data-cast-changed=""/);
    expect(fresh).not.toMatch(/data-cast-field="outfit" data-cast-changed/);
    expect(panel()).toMatch(/data-cast-changed=""[^>]*>dancing</);
    expect(fresh).toContain('style="animation-delay:-100ms"');
    // Mounted again later (Presence moved to the next reply): the wash joins its fade where it
    // is, past its end, so styles.css's --duration-wash alone says it shows none.
    vi.setSystemTime(at + 5_000);
    expect(renderToStaticMarkup(<RecordText entry={after} />)).toContain(
      'data-cast-changed="" style="animation-delay:-5000ms"',
    );
  });

  it("offers every recorded value to correct where it stands, in the sections' order", () => {
    chat([mara]);
    const out = renderToStaticMarkup(<RecordText entry={mara} />);
    const editable = [...out.matchAll(/data-cast-edit="([a-z]+)"/g)].map((m) => m[1]);
    expect(editable.slice(0, 2)).toEqual(["activity", "outfit"]);
    expect(editable).toContain("personality");
    // At rest each is its value, not a field.
    expect(out).not.toContain("<textarea");
    expect(out).not.toContain("Edit record");
    expect(out).not.toContain(">Save</button>");
  });

  it("keeps the details not recorded under More details, each to write, with the help", () => {
    chat([mara]);
    const out = renderToStaticMarkup(<RecordText entry={mara} />);
    const more = out.slice(out.indexOf("More details"));
    expect(more).toMatch(/<dt[^>]*>Skin<\/dt><dd[^>]*><button[^>]*data-cast-edit="skin"/);
    expect(more).toMatch(
      /<dt[^>]*>Clothing state<\/dt><dd[^>]*><button[^>]*data-cast-edit="disarray"/,
    );
    expect(more).not.toContain('data-cast-edit="outfit"');
    // How long a correction holds is said once there is one.
    const help = "Corrections to looks and character hold for this chat";
    expect(out).not.toContain(help);
    chat([mara], { corrections: { [mara.id]: { anchor: { hair: "red" }, state: {} } } });
    expect(renderToStaticMarkup(<RecordText entry={mara} />)).toContain(help);
    expect(out).not.toContain("Updated behind this edit");
  });

  describe("the sections that fold", () => {
    const opened = (entry: CastEntry) =>
      [
        ...renderToStaticMarkup(<RecordText entry={entry} />).matchAll(
          /<details class="disclosure"( open="")?><summary[^>]*><h3>(\w+)</g,
        ),
      ].flatMap(([, open, title]) => (open ? [title] : []));
    const aroused = { ...mara, state: { ...mara.state, arousal: "flushed, breathing fast" } };

    it("opens Intimate by itself in an intimate scene, and neither otherwise", () => {
      chat([mara]);
      expect(opened(mara)).toEqual([]);
      chat([aroused]);
      expect(opened(aroused)).toEqual(["Intimate"]);
      const gone = { ...aroused, state: { ...aroused.state, present: false } };
      chat([gone]);
      expect(opened(gone)).toEqual([]);
    });

    it("keeps to how the owner left a section, for everyone in the chat, until it is cleared", () => {
      chat([mara, aroused]);
      setCastFold("Looks", true);
      setCastFold("Intimate", false);
      expect(opened(mara)).toEqual(["Looks"]);
      expect(opened(aroused)).toEqual(["Looks"]);
      chatStore.setState((state) => ({ epoch: state.epoch + 1 }));
      expect(opened(aroused)).toEqual(["Intimate"]);
    });
  });

  describe("Hidden from you", () => {
    const hidden = {
      injuries: "a cut palm, kept in her pocket",
      mood: "furious behind the smile",
      position: "where the mirror shows her the door",
    };
    const holding = { ...mara, hidden };
    const section = (out: string) =>
      /<details data-cast-hidden=""[\s\S]*?<\/details>/.exec(out)?.[0];
    const rows = (out: string) =>
      [...(section(out) ?? "").matchAll(/data-cast-hidden-field="([^"]+)"/g)].map((m) => m[1]);

    it("is not there for an entry that holds nothing hidden", () => {
      chat([mara]);
      const out = renderToStaticMarkup(<RecordText entry={mara} />);
      expect(out).not.toContain("Hidden from you");
      expect(out).not.toContain("data-cast-hidden");
    });

    it("is the record's last disclosure, closed, saying what opening shows", () => {
      chat([holding]);
      // The panel passes the public projection: the section reads the register by itself.
      const out = renderToStaticMarkup(<RecordText entry={mara} />);
      const folded = section(out) ?? "";
      expect(folded).not.toMatch(/<details[^>]* open/);
      expect(out.indexOf("More details")).toBeLessThan(out.indexOf("Hidden from you"));
      expect(out.indexOf("<details", out.indexOf("Hidden from you"))).toBe(-1);
      expect(folded).toMatch(
        /<summary aria-labelledby="([^"]+)" aria-describedby="([^"]+)"[^>]*><span id="\1">Hidden from you<\/span><svg[\s\S]*?<\/svg><span id="\2"[^>]*>Opening shows what the story keeps from you\.<\/span><\/summary>/,
      );
      expect(folded).toContain(
        "End a hidden scene detail that no longer holds. Undo stays until the cast next updates.",
      );
      // Nothing of it stands anywhere else in the record.
      const rest = out.replace(folded, "");
      for (const value of Object.values(hidden)) expect(rest).not.toContain(value);
    });

    it("lists each hidden field under its label in the record's order, read only, with End", () => {
      chat([holding]);
      const folded = section(renderToStaticMarkup(<RecordText entry={mara} />)) ?? "";
      expect(rows(folded)).toEqual(["mood", "position", "injuries"]);
      expect(folded).toMatch(
        /<dt[^>]*>Mood<\/dt><dd[^>]*>(?:<div[^>]*>)+furious behind the smile<div[^>]*><button[^>]*data-cast-hidden-end="mood"[^>]*aria-label="End hidden mood"[^>]*>End<\/button>/,
      );
      expect(folded).toContain('aria-label="End hidden position"');
      expect(folded).toContain('aria-label="End hidden injuries"');
      expect(folded).not.toContain("data-cast-edit");
      expect(folded).not.toContain("<textarea");
      expect(folded).not.toContain("data-cast-changed");
      expect(folded).not.toContain("data-cast-hidden-undo");
    });

    it("says an ended field where it stood, with Undo, and shows its value no longer", () => {
      chat([holding], {
        corrections: { [mara.id]: { anchor: {}, state: {}, hidden: { mood: { version: 1 } } } },
      });
      const folded = section(renderToStaticMarkup(<RecordText entry={mara} />)) ?? "";
      expect(rows(folded)).toEqual(["mood", "position", "injuries"]);
      expect(folded).toMatch(/data-cast-hidden-field="mood" data-ended=""/);
      expect(folded).toMatch(
        /<dt[^>]*>Mood<\/dt><dd[^>]*><div data-closed=""><\/div>(?:<div[^>]*>)+<span role="presentation"[^>]*><span aria-live="polite"[^>]*><span class="sr-only">Hidden mood ended\.<\/span><span aria-hidden="true">Ended\.<\/span><\/span><button[^>]*data-cast-hidden-undo="mood"[^>]*aria-label="Undo ending hidden mood"[^>]*>Undo<\/button>/,
      );
      expect(folded).not.toContain("furious behind the smile");
      expect(folded).not.toContain('data-cast-hidden-end="mood"');
      expect(folded).toContain('data-cast-hidden-end="position"');
    });

    it("holds a fact that differs by a not or by being exact, and not the same one in other words", () => {
      const told = (truth: string, shownAs: string, field: "relationship" | "height" | "build") => {
        const entry = { ...mara, anchor: { ...mara.anchor, [field]: truth } };
        chat([entry]);
        const known = { ...mara, anchor: { ...mara.anchor, [field]: shownAs } };
        return section(renderToStaticMarkup(<RecordText entry={known} />)) !== undefined;
      };
      expect(told("married", "not married", "relationship")).toBe(true);
      expect(told("180cm", "~180cm", "height")).toBe(true);
      expect(
        told("broad-shouldered, full-figured", "full-figured, broad-shouldered build", "build"),
      ).toBe(false);
    });

    it("stays for its Undo while every field is ended, and goes once the record holds none", () => {
      const ended = { mood: { version: 1 }, position: { version: 2 }, injuries: { version: 3 } };
      chat([holding], {
        corrections: { [mara.id]: { anchor: {}, state: {}, hidden: ended } },
      });
      const folded = section(renderToStaticMarkup(<RecordText entry={mara} />)) ?? "";
      expect(folded.match(/>Undo<\/button>/g)).toHaveLength(3);
      expect(folded).not.toContain(">End</button>");
      // An ending the snapshot no longer holds a value for has nothing to bring back.
      chat([mara], { corrections: { [mara.id]: { anchor: {}, state: {}, hidden: ended } } });
      expect(renderToStaticMarkup(<RecordText entry={mara} />)).not.toContain("Hidden from you");
    });
  });
});

describe("Presence and the cast", () => {
  function withCharacter(node: ReactNode, characterId: string | null) {
    const client = new QueryClient();
    client.setQueryData(settingsQuery.queryKey, {
      ...DEFAULT_SETTINGS,
      characterId,
      comfyuiBaseUrl: "",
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

  it("builds the float for the roster without a portrait", () => {
    chat([person(1, "Mara")]);
    const out = withCharacter(<Presence placement="float" />, "ava");
    expect(out).toContain("data-presence");
    expect(out).toContain("data-cast");
  });

  it("shows nothing in the float with neither a portrait nor anyone to list", () => {
    chat([person(1, "Jonas", { gender: "male" })]);
    expect(withCharacter(<Presence placement="float" />, "ava")).toBe("");
  });

  it("shows nothing without a character, whatever the register holds", () => {
    chat([person(1, "Mara")]);
    expect(withCharacter(<Presence placement="float" />, null)).toBe("");
    expect(withCharacter(<Presence placement="band" />, null)).toBe("");
  });

  it("lays the band's roster under the name", () => {
    chat([person(1, "Mara")]);
    const out = withCharacter(<Presence placement="band" />, "ava");
    expect(out.indexOf(">Ava</p>")).toBeLessThan(out.indexOf("data-cast"));
    expect(out).toContain("flex-wrap");
  });
});
