import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArtImage, ArtRun } from "./art-slice.ts";
import { KeepBar } from "./KeepBar.tsx";
import type { CreatorState, KeepRun } from "./store.ts";

const held = vi.hoisted(() => ({ state: {} as Partial<CreatorState> }));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {} }));
vi.mock("./session.ts", async () => {
  const { withoutPortraitYet } = await vi.importActual<typeof import("./store.ts")>("./store.ts");
  return {
    creatorStore: {},
    useCreator: <T,>(selector: (state: Partial<CreatorState>) => T) => selector(held.state),
    withoutPortraitYet,
  };
});

const RUNNING: ArtRun = {
  status: "running",
  phase: "queued",
  value: 0,
  max: 1,
  started: 0,
  heard: 0,
};
const PNG: ArtImage = new Uint8Array(8);

/** The bar's last button: its words, and whether it is the primary. */
function keep(
  art: ArtRun | null,
  images: (ArtImage | null)[] = [],
  keepRun: KeepRun | null = null,
) {
  held.state = { art, images, keepRun };
  const out = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <KeepBar kind="subject" />
    </QueryClientProvider>,
  );
  const button = out.match(/<button[^>]*>.*?<\/button>/g)?.at(-1) ?? "";
  return [button.replace(/<[^>]*>/g, ""), button.includes("bg-dusk ") ? "primary" : "outline"];
}

describe("the Keep action", () => {
  beforeEach(() => {
    held.state = {};
  });

  it("says it keeps no portrait, in the outline, while they are made and none is in hand", () => {
    expect(keep(RUNNING)).toEqual(["Keep without portrait", "outline"]);
    expect(keep({ status: "waiting" })).toEqual(["Keep without portrait", "outline"]);
  });

  it("is the primary from the first portrait on, and once none is on its way", () => {
    const primary = ["Keep character", "primary"];
    expect(keep({ ...RUNNING, arrived: 1 }, [null, PNG, null, null])).toEqual(primary);
    expect(keep(RUNNING, [PNG, PNG, PNG, PNG])).toEqual(primary);
    expect(keep({ status: "stopped" })).toEqual(primary);
    expect(keep({ status: "failed", code: "comfyui" })).toEqual(primary);
    expect(keep({ status: "skipped", reason: "off" })).toEqual(primary);
  });
});
