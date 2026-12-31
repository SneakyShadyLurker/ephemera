import type { CallAccounting } from "@ephemera/core";
import { afterEach, expect, it, vi } from "vitest";
import { ensureCastSheet, updateCast } from "./queries.ts";

const CHARACTER = "6f0c1b8e-2d4f-4c1a-9b3e-5a7d8c9e0f12";
const sheet = (fingerprint: string) => ({
  characterId: CHARACTER,
  fingerprint: fingerprint.repeat(64),
  entries: [],
  revision: 0,
  updatedAt: 0,
});
const accounting: CallAccounting = {
  calls: [{ id: CHARACTER, purpose: "cast.update", model: "m", status: "failed", usage: {} }],
  truncated: false,
};
const signal = new AbortController().signal;

afterEach(() => vi.unstubAllGlobals());

it("asks for a sheet once more when it joined a reading of the card as it was", async () => {
  const receive = vi.fn();
  for (const second of [true, false]) {
    let asked = 0;
    vi.stubGlobal("fetch", async () =>
      Response.json({ sheet: sheet("a"), current: asked++ > 0 && second, accounting }),
    );
    expect(await ensureCastSheet(CHARACTER, { model: "m" }, signal, receive)).toMatchObject({
      ok: true,
      current: second,
    });
    expect(asked).toBe(2);
  }
  // Every call that was paid for is counted.
  expect(receive).toHaveBeenCalledTimes(4);
});

it("counts the calls of a keeper answer that is a refusal", async () => {
  const receive = vi.fn();
  vi.stubGlobal("fetch", async () => Response.json({ error: "cast_failed", accounting }));
  const request = {
    model: "m",
    mode: "update" as const,
    sheetFingerprint: null,
    register: { entries: [] },
    turns: [{ role: "user" as const, content: "Synthetic" }],
  };
  expect(await updateCast(request, signal, receive)).toEqual({ ok: false, reason: "cast_failed" });
  expect(receive).toHaveBeenCalledWith(accounting);
});
