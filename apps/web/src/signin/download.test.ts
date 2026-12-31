import type { MouseEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ settings: vi.fn(), file: vi.fn() }));
vi.mock("../api.ts", () => ({
  api: { settings: { $get: calls.settings } },
  apiFetch: calls.file,
}));

import { downloadWhenSignedIn } from "./download.ts";

const HREF = "/api/presets/prompt/id/export";
const link = { href: "", click: vi.fn(), remove: vi.fn() };
const share = vi.fn();
const said = vi.fn();

/** Clicks the export of a preset, whose edits are saved unless `ready` says otherwise. */
const click = (ready = true, download = "Preset.json") =>
  downloadWhenSignedIn(
    {
      button: 0,
      preventDefault() {},
      currentTarget: { href: HREF, download },
    } as unknown as MouseEvent<HTMLAnchorElement>,
    async () => ready,
    said,
  );
/** The export route's answer, with the tag that names its bytes. */
const answers = (text: string) =>
  calls.file.mockImplementation(
    async () => new Response(text, { headers: { "X-Ephemera-Content": text } }),
  );
const device = (apple: boolean) => vi.stubGlobal("CSS", { supports: () => apple });

beforeEach(() => {
  vi.clearAllMocks();
  calls.settings.mockResolvedValue(new Response());
  answers("as saved");
  vi.stubGlobal("document", { createElement: () => link, body: { append: vi.fn() } });
  vi.stubGlobal("navigator", { share });
});
afterEach(() => vi.unstubAllGlobals());

describe("an export", () => {
  it("downloads once the edits are saved and the session is confirmed, and not without", async () => {
    device(false);
    click(false);
    calls.settings.mockRejectedValueOnce(new Error("signed out"));
    click();
    await vi.waitFor(() => expect(calls.settings).toHaveBeenCalledOnce());
    expect(link.click).not.toHaveBeenCalled();
    click();
    await vi.waitFor(() => expect(link.click).toHaveBeenCalledOnce());
    expect(link.href).toBe(HREF);
  });

  it("that fails is said in place, never navigated to", async () => {
    device(false);
    calls.file.mockResolvedValueOnce(new Response(null, { status: 413 }));
    click();
    await vi.waitFor(() => expect(said).toHaveBeenCalledWith(expect.stringContaining("limits")));
    calls.file.mockRejectedValueOnce(new TypeError("offline"));
    click();
    await vi.waitFor(() => expect(said).toHaveBeenCalledTimes(2));
    expect(link.click).not.toHaveBeenCalled();
  });
});

// A download on an iPhone's Home Screen takes the window, and the chat, away.
describe("an export on an iPhone", () => {
  const shared = async (times: number) => {
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(times));
    const [{ files }] = share.mock.lastCall as [{ files: File[] }];
    return { name: files[0]?.name, text: await files[0]?.text() };
  };

  it("goes to the share sheet", async () => {
    device(true);
    click();
    expect(await shared(1)).toEqual({ name: "Preset.json", text: "as saved" });
    expect(link.click).not.toHaveBeenCalled();
  });

  it("too late for its tap waits for the next, which shares what is saved by then", async () => {
    device(true);
    share.mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
    click();
    await vi.waitFor(() => expect(said).toHaveBeenCalledWith(expect.stringContaining("Tap again")));
    answers("edited since");
    click(true, "Renamed.json");
    expect(await shared(2)).toEqual({ name: "Renamed.json", text: "edited since" });
  });
});
