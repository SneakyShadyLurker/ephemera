import { CREATOR_ART, DEFAULT_SETTINGS } from "@ephemera/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createStore, type StoreApi } from "zustand/vanilla";
import { modelsQuery } from "../api.ts";
import type { DecodedBatch } from "../creator/art.ts";
import { ArtSessionProvider } from "../creator/art-session.tsx";
import {
  ART_EMPTY,
  type ArtRun,
  type ArtSliceState,
  createArtSlice,
} from "../creator/art-slice.ts";
import { settingsQuery } from "../settings/settings.ts";
import { StudioActions } from "./ArtStudio.tsx";
import type { UseRun } from "./store.ts";

// A batch is decoded at once here: the bitmaps arrive in effects, which a static render runs none of.
vi.mock("../creator/art.ts", async (original) => {
  const actual = await original<typeof import("../creator/art.ts")>();
  const READY = {
    status: "ready" as const,
    bitmap: { width: 2, height: 3, close: () => {} } satisfies ImageBitmap,
    pixels: new Uint8ClampedArray(4),
  };
  return {
    ...actual,
    useDecodedBatch: (store: StoreApi<ArtSliceState>): DecodedBatch => {
      const { images } = store.getState();
      return {
        status: images.length === 0 ? "none" : "ready",
        places: images.map((image) => (image === null ? null : READY)),
      };
    },
  };
});
// The tab's own session (its page listeners) stays out; the footer reads the store it is given.
vi.mock("./session.ts", () => ({}));
vi.mock("../creator/session.ts", () => ({}));
vi.mock("@/app/theme.tsx", () => ({ useScheme: () => "light" }));
vi.mock("@/app/reduced-motion.ts", () => ({ useReducedMotion: () => false }));

/** An art session holding `art` and the first `count` of four candidates. */
function session(art: ArtRun | null, count = 0) {
  return createStore<ArtSliceState>()((set, get) => ({
    epoch: 0,
    ...ART_EMPTY,
    art,
    images: Array.from({ length: count === 0 ? 0 : CREATOR_ART.count }, (_, index) =>
      index < count ? new Uint8Array(new ArrayBuffer(8)) : null,
    ),
    ...createArtSlice(set, get, {
      streamArt: async () => {
        throw new Error("Nothing is painted here");
      },
      artStatus: async () => ({ state: "ready" }),
      subject: () => null,
      locked: () => false,
      register: () => () => {},
    }),
  }));
}

/** The studio's footer actions over `store`; `held`: a rework or a save holds the portrait. */
function footer(
  store: ReturnType<typeof session>,
  {
    useRun = null,
    held = false,
    noModel = false,
  }: { useRun?: UseRun | null; held?: boolean; noModel?: boolean } = {},
) {
  const client = new QueryClient();
  client.setQueryData(settingsQuery.queryKey, {
    ...DEFAULT_SETTINGS,
    comfyuiBaseUrl: "http://127.0.0.1:8188",
  });
  client.setQueryData(modelsQuery.queryKey, []);
  const out = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ArtSessionProvider
        host={{
          store,
          kind: "subject",
          defaults: { model: "model-a", reasoning: "provider-default" },
          locked: held,
          leaving: false,
          copy: { off: "Off.", stopped: "Art stopped.", unavailable: "Portraits unavailable." },
          focusAfter: () => null,
        }}
      >
        <StudioActions useRun={useRun} noModel={noModel} onUse={() => {}} />
      </ArtSessionProvider>
    </QueryClientProvider>,
  );
  // The buttons, without the provider's status line: New art, then Use once a batch is on show.
  const buttons = (out.match(/<button[^>]*>.*?<\/button>/g) ?? []).map((html) => ({
    text: html.replace(/<[^>]*>/g, ""),
    primary: html.includes("bg-dusk"),
    disabled: html.includes('aria-disabled="true"'),
  }));
  return { newArt: buttons[0], use: buttons[1] };
}

const RUNNING: ArtRun = {
  status: "running",
  phase: "status",
  value: 0,
  max: 1,
  started: 0,
  heard: 0,
};

describe("the studio's actions", () => {
  it("lead with New art until a portrait is on show", () => {
    const { newArt, use } = footer(session(null));
    expect(newArt).toEqual({ text: "New art", primary: true, disabled: false });
    expect(use).toBeUndefined();
  });

  it("wait without a model to write the image prompt", () => {
    expect(footer(session(null), { noModel: true }).newArt?.disabled).toBe(true);
    const batch = footer(session({ status: "complete" }, 4), { noModel: true });
    expect(batch.newArt?.disabled).toBe(true);
    expect(batch.use?.disabled).toBe(false);
  });

  it("lead with Use as portrait once a batch is on show, New art beside it", () => {
    const { newArt, use } = footer(session({ status: "complete" }, CREATOR_ART.count));
    expect(newArt).toEqual({ text: "New art", primary: false, disabled: false });
    expect(use).toEqual({ text: "Use as portrait", primary: true, disabled: false });
  });

  it("offer the portrait in hand while the rest are painted, New art waiting", () => {
    for (const store of [session({ ...RUNNING, arrived: 1 }, 1), session(RUNNING, 4)]) {
      const { newArt, use } = footer(store);
      expect(newArt).toMatchObject({ text: "New art", disabled: true });
      expect(use).toEqual({ text: "Use as portrait", primary: true, disabled: false });
    }
  });

  it("say Saving portrait while the upload runs, and Retry save after it failed", () => {
    const store = session({ status: "complete" }, CREATOR_ART.count);
    const saving = footer(store, { useRun: { status: "saving" }, held: true });
    expect(saving.use).toMatchObject({ text: "Saving portrait…", disabled: true });
    const failed = footer(store, {
      useRun: { status: "failed", reason: "That image could not be read." },
    });
    expect(failed.use).toMatchObject({ text: "Retry save", disabled: false });
  });

  it("wait while the sheet holds the portrait (a rework)", () => {
    const batch = footer(session({ status: "complete" }, CREATOR_ART.count), { held: true });
    expect([batch.newArt?.disabled, batch.use?.disabled]).toEqual([true, true]);
    expect(footer(session(null), { held: true }).newArt?.disabled).toBe(true);
  });
});
