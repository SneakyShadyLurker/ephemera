import { CREATOR_ART, DEFAULT_SETTINGS } from "@ephemera/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createStore, type StoreApi } from "zustand/vanilla";
import { modelsQuery } from "../api.ts";
import { settingsQuery } from "../settings/settings.ts";
import { ArtStack } from "./ArtStack.tsx";
import type { DecodedBatch } from "./art.ts";
import { ArtSessionProvider } from "./art-session.tsx";
import { ART_EMPTY, type ArtRun, type ArtSliceState, createArtSlice } from "./art-slice.ts";

/** The decode the test sets: the batch's bitmaps arrive in effects, which a static render runs none of. */
const decode = vi.hoisted(() => ({ status: "decoding" as "decoding" | "ready" }));

vi.mock("./art.ts", async (original) => {
  const actual = await original<typeof import("./art.ts")>();
  const READY = {
    status: "ready" as const,
    bitmap: { width: 2, height: 3, close: () => {} } satisfies ImageBitmap,
    pixels: new Uint8ClampedArray(4),
  };
  return {
    ...actual,
    useDecodedBatch: (store: StoreApi<ArtSliceState>): DecodedBatch => {
      const { images } = store.getState();
      const place = decode.status === "decoding" ? { status: "decoding" as const } : READY;
      return {
        status: images.length === 0 ? "none" : place.status,
        places: images.map((image) => (image === null ? null : place)),
      };
    },
  };
});
// The creator's own session (the direction field's look comes from its Describe screen) stays out.
vi.mock("./session.ts", () => ({}));
vi.mock("@/app/theme.tsx", () => ({ useScheme: () => "light" }));
vi.mock("@/app/reduced-motion.ts", () => ({ useReducedMotion: () => false }));

/** An art session holding `art` and the first `count` of four portraits, as a host's store would. */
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

/** The showcase's art for Ada Reed on the desktop, through the provider. */
function render(store: ReturnType<typeof session>) {
  const client = new QueryClient();
  client.setQueryData(settingsQuery.queryKey, {
    ...DEFAULT_SETTINGS,
    comfyuiBaseUrl: "http://127.0.0.1:8188",
  });
  client.setQueryData(modelsQuery.queryKey, []);
  const ref = { current: null };
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ArtSessionProvider
        host={{
          store,
          kind: "subject",
          defaults: { model: "model-a", reasoning: "provider-default" },
          locked: false,
          leaving: false,
          copy: { off: "Off.", stopped: "Stopped.", unavailable: "Portraits unavailable." },
          focusAfter: () => null,
        }}
      >
        <ArtStack name="Ada Reed" phone={false} newArt={ref} again={ref} />
      </ArtSessionProvider>
    </QueryClientProvider>,
  );
}

const RUNNING: ArtRun = {
  status: "running",
  phase: "status",
  value: 0,
  max: 1,
  started: 0,
  heard: 0,
};

describe("the showcase's art regions", () => {
  it("while the first batch develops: the leaf with its stage and Stop, no choices", () => {
    const out = render(session(RUNNING));
    // The name on the leaf, word by word.
    expect(out).toContain(">Reed</span>");
    expect(out).toContain("Checking ComfyUI");
    expect(out).toContain(">Stop</button>");
    expect(out).not.toContain('role="radiogroup"');
    expect(out).not.toContain('aria-label="Next art"');
    expect(out).not.toContain("Portraits ready.");
  });

  it("holds the four places from the first run's start, and shows a portrait with its stage as it finishes", () => {
    decode.status = "ready";
    expect(render(session(RUNNING)).match(/data-place="held"/g)).toHaveLength(4);
    const out = render(
      session({ ...RUNNING, phase: "receiving", value: 2, max: 4, arrived: 2, first: true }, 2),
    );
    expect(out.match(/role="radio"/g)).toHaveLength(2);
    expect(out.match(/data-place="held"/g)).toHaveLength(2);
    expect(out).toContain('aria-label="Portrait of Ada Reed, option 2 of 4"');
    // The stage and Stop under the four; the next batch's choices wait for the run's end.
    expect(out).toContain("Receiving the portraits");
    expect(out).toContain("2 of 4</p>");
    expect(out).toContain(">Stop</button>");
    expect(out).not.toContain('aria-label="Next art"');
    expect(out).toContain("First portrait ready.");
    expect(out).not.toContain("Portraits ready.");
  });

  it("keeps the choices beside the batch while New art's portraits arrive", () => {
    decode.status = "ready";
    const out = render(session({ ...RUNNING, arrived: 1 }, 1));
    expect(out).toContain('aria-label="Next art"');
    expect(out.match(/data-place="held"/g)).toHaveLength(3);
  });

  it("holds no place for an earlier batch's missing portraits while New art starts", () => {
    decode.status = "ready";
    const out = render(session(RUNNING, 2));
    expect(out.match(/data-place="blank"/g)).toHaveLength(2);
    expect(out).not.toContain('data-place="held"');
    expect(out).not.toContain("First portrait ready.");
  });

  it("says how many of four arrived when a run stops or fails part way", () => {
    decode.status = "ready";
    const stopped = render(session({ status: "stopped", arrived: 2 }, 2));
    expect(stopped).toContain("Art stopped. 2 of 4 portraits arrived.");
    expect(stopped).not.toContain('data-place="held"');
    const failed = render(session({ status: "failed", code: "comfyui", arrived: 1 }, 1));
    expect(failed).toContain("1 of 4 portraits arrived before the art failed.");
    // None of its own: the portraits on show are the batch before it.
    const none = render(session({ status: "failed", code: "comfyui" }, 4));
    expect(none).toContain("New art failed. The current portraits are kept.");
  });

  it("puts the direction first and folds the workflow, prompt model and reasoning into Options", () => {
    decode.status = "ready";
    const out = render(session({ status: "complete" }, CREATOR_ART.count));
    const at = [
      'aria-label="Direction for the next art"',
      ">Composition</span>",
      ">Look</span>",
      ">Options</span>",
      "</summary>",
      ">Workflow</span>",
      ">Prompt model</span>",
      ">Reasoning</span>",
    ].map((text) => out.indexOf(text));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(out).toMatch(/<details class="[^"]*">/);
    const summary = out.match(/<summary[^>]*>.*?<\/summary>/)?.[0].replace(/<[^>]*>/g, "");
    expect(summary).toContain("Prompt model model-a");
    expect(summary).toContain("Reasoning Model default");
  });

  it("without a batch after a failure: the reason, Try the art again and the choices", () => {
    const out = render(session({ status: "failed", code: "not_found" }));
    expect(out).toContain("Portraits unavailable.");
    expect(out).toContain("This character was deleted.");
    expect(out).toContain("Try the art again");
    expect(out).toContain('aria-label="Next art"');
    expect(out).toContain('aria-label="Direction for the next art"');
    expect(out).not.toContain(">Stop</button>");
    expect(out).not.toContain('role="radiogroup"');
  });

  it("with a batch on show: the four as Portraits, New art and the choices", () => {
    decode.status = "ready";
    const out = render(session({ status: "complete" }, CREATOR_ART.count));
    expect(out).toContain('role="radiogroup" aria-label="Portraits"');
    expect(out.match(/role="radio"/g)).toHaveLength(CREATOR_ART.count);
    expect(out).toContain('aria-label="Portrait of Ada Reed, option 2 of 4"');
    expect(out).toContain("New art");
    expect(out).toContain('aria-label="Next art"');
    expect(out).toContain("develop-in");
    expect(out).not.toContain(">Stop</button>");
    expect(out).toContain("Portraits ready.");
  });

  it("lights the frame's rim for a first batch that completed before the frame mounted, so its light still closes on it", () => {
    // The batch landed while the card's light was closing: the showcase mounts on it complete.
    decode.status = "decoding";
    expect(render(session({ status: "complete" }, CREATOR_ART.count))).toContain(
      'data-lamplight="busy"',
    );
    // Without a batch to close on, nothing is owed.
    expect(render(session({ status: "failed", code: "not_found" }))).not.toContain(
      "data-lamplight",
    );
  });

  it("says Portraits ready once the batch is decoded, not when its stream completes", () => {
    decode.status = "decoding";
    const out = render(session({ status: "complete" }, CREATOR_ART.count));
    expect(out).not.toContain("Portraits ready.");
    expect(out).not.toContain('role="radiogroup"');
  });
});
