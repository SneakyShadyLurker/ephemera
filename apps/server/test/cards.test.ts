import {
  blankCard,
  CARD_LIMITS,
  normalizeCard,
  serializeCharacter,
  toCharacterFile,
} from "@ephemera/core";
import { decode } from "fast-png";
import { describe, expect, it, vi } from "vitest";
import v2 from "../../../packages/core/test-fixtures/imports/v2-full.json";
import v3 from "../../../packages/core/test-fixtures/imports/v3-full.json";
import { cardToPng, readCardFile } from "../src/cards.ts";
import { textChunk, withChunks } from "../src/png.ts";
import {
  bombCardPng,
  cardChunk,
  compressedMetadataPng,
  jpegWithMetadata,
  plainPng,
  pngWithText,
  svg,
} from "./image-fixtures.ts";

const read = (file: Uint8Array | string) =>
  readCardFile(typeof file === "string" ? new TextEncoder().encode(file) : file);
const oversized = "A".repeat(Math.ceil((CARD_LIMITS.cardJsonBytes * 4) / 3) + 100);

describe("reading a card file", () => {
  it.each([
    ["chara", v2],
    ["ccv3", v3],
  ] as const)(
    "takes a card from a %s PNG and from JSON, and fetches nothing",
    async (chunk, file) => {
      const fetched = vi.spyOn(globalThis, "fetch");
      const card = normalizeCard(file);
      if (!card.ok) throw new Error(card.error);
      const expected = { ok: true, card: card.card };
      const png = await read(pngWithText({ [chunk]: cardChunk(file) }, 30, 45));
      expect(png).toMatchObject({ ...expected, portrait: { width: 30, height: 45 } });
      expect(png.ok && Buffer.from(png.portrait?.png ?? []).includes(chunk)).toBe(false);
      const json = await read(JSON.stringify(file));
      expect(json).toMatchObject(expected);
      expect(json).not.toHaveProperty("portrait");
      expect(fetched).not.toHaveBeenCalled();
      fetched.mockRestore();
    },
  );

  it("prefers Ephemera's own chunk, then V3, then V2", async () => {
    const native = cardChunk(toCharacterFile(blankCard("Native")));
    const [ccv3, chara] = [cardChunk(v3), cardChunk(v2)];
    const nameOf = async (text: Record<string, string>) => {
      const result = await read(pngWithText(text));
      return result.ok ? result.card.name : result.error;
    };
    expect(await nameOf({ chara, ccv3, ephemera: native })).toBe("Native");
    expect(await nameOf({ chara, ccv3 })).toBe(v3.data.name);
    for (const broken of ["!!not base64!!", cardChunk({ hello: "world" }), oversized])
      expect(await nameOf({ chara, ccv3: broken })).toBe(v2.data.name);
    // A broken file of our own is refused rather than read as a foreign one beside it.
    for (const broken of ["!", ccv3, oversized])
      expect(await nameOf({ chara, ephemera: broken })).not.toBe(v2.data.name);
    const twice = withChunks(pngWithText({ ephemera: native, chara }), [
      textChunk("ephemera", native),
    ]);
    expect((await read(twice ?? new Uint8Array())).ok).toBe(false);
  });

  it.each([
    ["a PNG without a card", plainPng, "not_a_card"],
    ["a JPEG", jpegWithMetadata, "not_a_card"],
    ["an SVG", () => svg, "not_json"],
    ["broken JSON in a chunk", () => pngWithText({ ccv3: btoa("{broken") }), "not_json"],
    ["an oversized chunk", () => pngWithText({ ccv3: oversized }), "too_large"],
    ["an oversized upload", () => new Uint8Array(CARD_LIMITS.uploadBytes + 1), "too_large"],
  ])("refuses %s", async (_label, make, error) => {
    expect(await read(await make())).toEqual({ ok: false, error });
  });

  it("spends little on hostile files: whitespace runs, image and text bombs", async () => {
    const ccv3 = cardChunk(v3);
    const files = [
      pngWithText({ chara: `${" ".repeat(2_000_000)}!` }),
      bombCardPng({ ccv3 }),
      compressedMetadataPng("zTXt", { ccv3 }),
    ];
    const memory = process.memoryUsage().rss;
    const started = process.cpuUsage();
    const accepted: boolean[] = [];
    for (const file of files) accepted.push((await read(file)).ok);
    expect(accepted).toEqual([false, true, true]);
    // CPU time counts a decode wherever it runs, and leaves out waiting on a busy machine.
    const cpu = process.cpuUsage(started);
    expect(cpu.user + cpu.system).toBeLessThan(4_000_000);
    expect(process.memoryUsage().rss - memory).toBeLessThan(100 * 1024 * 1024);
  });
});

describe("a card written as a PNG", () => {
  it("holds one chunk of our own, and reads back as the same card and portrait", async () => {
    const card = { ...blankCard("Élodie 界"), description: "Keeps the lamp." };
    const png = await cardToPng(card, await plainPng(30, 45));
    const chunks = decode(png, { checkCrc: true }).text;
    expect(Object.keys(chunks)).toEqual(["ephemera"]);
    expect(Buffer.from(chunks.ephemera ?? "", "base64").toString()).toBe(serializeCharacter(card));
    expect(await read(png)).toMatchObject({
      ok: true,
      card,
      portrait: { width: 30, height: 45 },
    });
  });

  it("without a portrait still has a picture to carry it", async () => {
    const card = blankCard("Mara");
    expect(await read(await cardToPng(card, undefined))).toMatchObject({
      ok: true,
      card,
      portrait: { width: 512, height: 768 },
    });
  });
});
