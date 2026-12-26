import type { MouseEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ settings: vi.fn(), file: vi.fn() }));
vi.mock("../api.ts", () => ({
  api: { settings: { $get: calls.settings } },
  apiFetch: calls.file,
}));

import { downloadWhenSignedIn } from "./download.ts";

function click(download = "Preset.json") {
  return {
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: vi.fn(),
    currentTarget: { href: "/api/presets/prompt/id/export", download },
  } as unknown as MouseEvent<HTMLAnchorElement>;
}

const link = { href: "", download: "", hidden: false, click: vi.fn(), remove: vi.fn() };
const append = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  calls.settings.mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal("document", { createElement: () => link, body: { append } });
  vi.stubGlobal("CSS", { supports: () => false });
});
afterEach(() => vi.unstubAllGlobals());

describe("native export downloads", () => {
  it("waits for a successful flush before checking the session and downloading", async () => {
    let settle: (saved: boolean) => void = () => {};
    const ready = new Promise<boolean>((resolve) => {
      settle = resolve;
    });
    calls.file.mockResolvedValue(new Response("native file"));
    downloadWhenSignedIn(click(), () => ready);
    expect(calls.settings).not.toHaveBeenCalled();
    settle(true);
    await vi.waitFor(() => expect(link.click).toHaveBeenCalledOnce());
    expect(link.href).toBe("/api/presets/prompt/id/export");
    expect(link.download).toBe("Preset.json");
    expect(link.remove).toHaveBeenCalledOnce();
  });

  it("does not export failed or conflicting edits", async () => {
    const ready = vi.fn().mockResolvedValue(false);
    downloadWhenSignedIn(click(), ready);
    await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
    expect(calls.settings).not.toHaveBeenCalled();
    expect(calls.file).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it("reports an oversized readable item inline and creates no download", async () => {
    calls.file.mockResolvedValue(new Response(null, { status: 413 }));
    const error = vi.fn();
    downloadWhenSignedIn(click(), async () => true, error);
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "Not exported: this saved item exceeds the file limits. Shorten its text, then try again.",
      ),
    );
    expect(append).not.toHaveBeenCalled();
  });

  it("keeps the tab in place when the native export fails", async () => {
    calls.file.mockRejectedValue(new TypeError("Network unavailable"));
    const error = vi.fn();
    downloadWhenSignedIn(click(), async () => true, error);
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "Not exported: the file could not be prepared. Try again.",
      ),
    );
    expect(append).not.toHaveBeenCalled();
  });
});

describe("exports on iPhone and iPad", () => {
  const share = vi.fn();
  const cancelled = vi.fn();
  /** The export route's answer: its bytes, and the tag that names them. */
  const saved = (text = "native file") =>
    new Response(
      new ReadableStream(
        {
          pull: (body) => {
            body.enqueue(new TextEncoder().encode(text));
            body.close();
          },
          cancel: cancelled,
        },
        { highWaterMark: 0 },
      ),
      {
        headers: { "Content-Type": "image/webp", "X-Ephemera-Content": text },
      },
    );
  const refused = (name: string) => new DOMException("", name);
  beforeEach(() => {
    share.mockReset().mockResolvedValue(undefined);
    cancelled.mockReset();
    vi.stubGlobal("CSS", { supports: () => true });
    vi.stubGlobal("navigator", { share });
    calls.file.mockImplementation(async () => saved());
  });

  it("hands the file to the share sheet and never navigates to it", async () => {
    downloadWhenSignedIn(click());
    await vi.waitFor(() => expect(share).toHaveBeenCalledOnce());
    const [{ files }] = share.mock.calls[0] as [{ files: File[] }];
    expect(files[0]?.name).toBe("Preset.json");
    expect(files[0]?.type).toBe("image/webp");
    expect(await files[0]?.text()).toBe("native file");
    expect(append).not.toHaveBeenCalled();
    // Nothing navigates, so nothing but the file is asked for: the tap must still be fresh.
    expect(calls.settings).not.toHaveBeenCalled();
  });

  it("keeps a file that came too late for its tap, and the next tap opens it at once", async () => {
    const error = vi.fn();
    share.mockRejectedValueOnce(refused("NotAllowedError"));
    downloadWhenSignedIn(click(), async () => true, error);
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith("The file is ready. Tap again to save or share it."),
    );
    downloadWhenSignedIn(click(), async () => true, error);
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(2));
    const [first, second] = share.mock.calls as [{ files: File[] }][];
    expect(second?.[0].files[0]).toBe(first?.[0].files[0]);
    // Only the tag was read of the second answer.
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("gives a waiting picture the name it has now", async () => {
    const error = vi.fn();
    share.mockRejectedValueOnce(refused("NotAllowedError"));
    downloadWhenSignedIn(click("An old caption.webp"), async () => true, error);
    await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
    downloadWhenSignedIn(click("Scene.webp"), async () => true, error);
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(2));
    const [{ files }] = share.mock.calls[1] as [{ files: File[] }];
    expect(files[0]?.name).toBe("Scene.webp");
    expect(files[0]?.type).toBe("image/webp");
    expect(await files[0]?.text()).toBe("native file");
  });

  it("says nothing when the sheet is dismissed, and reports a refusal inline", async () => {
    const error = vi.fn();
    share.mockRejectedValueOnce(refused("AbortError"));
    downloadWhenSignedIn(click(), async () => true, error);
    await vi.waitFor(() => expect(share).toHaveBeenCalledOnce());
    calls.file.mockImplementation(async () => new Response(null, { status: 413 }));
    downloadWhenSignedIn(click(), async () => true, error);
    await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
    expect(error.mock.calls[0]?.[0]).toContain("exceeds the file limits");
    expect(share).toHaveBeenCalledOnce();
  });

  it("shares the file as it is now when it changed while one waited, whoever changed it", async () => {
    const error = vi.fn();
    share.mockRejectedValueOnce(refused("NotAllowedError"));
    downloadWhenSignedIn(click(), async () => true, error);
    await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
    // An edit that cannot be saved keeps every file back.
    const conflicting = vi.fn().mockResolvedValue(false);
    downloadWhenSignedIn(click(), conflicting, error);
    await vi.waitFor(() => expect(conflicting).toHaveBeenCalledOnce());
    expect(share).toHaveBeenCalledOnce();
    // An upload finished, or another tab saved.
    calls.file.mockImplementation(async () => saved("edited file"));
    downloadWhenSignedIn(click(), async () => true, error);
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(2));
    const [{ files }] = share.mock.calls[1] as [{ files: File[] }];
    expect(await files[0]?.text()).toBe("edited file");
  });
});
