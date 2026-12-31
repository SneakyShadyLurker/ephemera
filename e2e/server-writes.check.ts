import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  encryptSnapshot,
  portraitContext,
  portraitFileName,
} from "../apps/server/src/persistence/encrypted-file.ts";
import { MATRIX_ROWS, type RowLabel, retentionRowPolicy, SERVER_HOPS } from "./retention-matrix.ts";
import { portraitPng } from "./support/creator-fixtures.ts";
import { APP_SERVERS, CLASSES_DIR, canary, FOCUSED_SPECS } from "./support/env.ts";
import { expectHopClean } from "./support/retention.ts";
import { DATA_KEY, dataDirContaining, filesContaining } from "./support/scan.ts";

/**
 * The retention matrix's server hops, once every spec is done: each is read
 * once across every app server and names the rows whose canaries it holds. A
 * clean hop counts for a row that ran: its content existed and did not
 * persist. A focused run leaves out the rows of specs it left out.
 */

test("every row of the matrix ran", async () => {
  const ran = await readdir(CLASSES_DIR).catch(() => []);
  const missing: string[] = [];
  for (const label of Object.keys(MATRIX_ROWS) as RowLabel[]) {
    try {
      const skipped = retentionRowPolicy(label, ran, FOCUSED_SPECS) === "skip";
      if (skipped) test.info().annotations.push({ type: "outside this run", description: label });
    } catch (error) {
      missing.push((error as Error).message);
    }
  }
  expect(missing).toEqual([]);
});

for (const hop of SERVER_HOPS) {
  test(`${hop} holds no canary`, async () => {
    test.setTimeout(120_000);
    await expectHopClean(hop);
  });
}

/** Runs `check` on a directory of its own. */
async function withDir(check: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "ephemera-scan-"));
  try {
    await check(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("the scan finds a portrait's marker as raw bytes and as base64", () =>
  withDir(async (dir) => {
    const marker = canary("control");
    const png = portraitPng(marker);
    const planted: Record<string, Buffer> = {
      "raw.png": Buffer.concat([Buffer.alloc(100), png]),
    };
    // The art stream's form, at each offset a 3-byte group can put the marker.
    for (const lead of [0, 1, 2]) {
      const base64 = Buffer.concat([Buffer.alloc(lead, 1), png]).toString("base64");
      planted[`stream-${lead}.ndjson`] = Buffer.from(JSON.stringify({ png: base64 }));
      planted[`utf16-${lead}.txt`] = Buffer.from(base64, "utf16le");
    }
    await writeFile(join(dir, "clean.bin"), Buffer.alloc(4096, 7));
    for (const [name, bytes] of Object.entries(planted)) await writeFile(join(dir, name), bytes);
    const scan = await filesContaining(dir, marker);
    expect(scan).toMatchObject({ scanned: 8, unreadable: [] });
    expect(scan.hits.sort()).toEqual(
      Object.keys(planted)
        .map((name) => join(dir, name))
        .sort(),
    );
  }));

test("the S-data scan opens users' encrypted files, and reports the ones it cannot", () =>
  withDir(async (dir) => {
    const marker = canary("control");
    const id = randomUUID();
    const database = join("control", "ephemera.sqlite.enc");
    const portrait = join("control", "portraits", portraitFileName(id));
    const plant = async (path: string, bytes: Uint8Array) => {
      const file = join(dir, "users", path);
      await mkdir(join(file, ".."), { recursive: true });
      await writeFile(file, bytes);
      return file;
    };
    const seal = (context?: string) =>
      encryptSnapshot(Buffer.from(`row ${marker} row`), {
        key: DATA_KEY,
        username: "control",
        ...(context === undefined ? {} : { context }),
      });
    const [sealed, sealedPortrait] = [seal(), seal(portraitContext(id))];
    // An unfinished write's temp file is a user's file too.
    const files = [
      await plant(database, sealed),
      await plant(`${database}.0f3c.tmp`, sealed),
      await plant(portrait, sealedPortrait),
      await plant(`${portrait}.${randomUUID()}.tmp`, sealedPortrait),
    ];
    expect(await filesContaining(dir, marker)).toMatchObject({ hits: [], unreadable: [] });
    const scan = await dataDirContaining(dir, marker);
    expect(scan).toMatchObject({ unreadable: [], decrypted: 4 });
    expect(scan.hits.sort()).toEqual(files.map((path) => `${path}#plaintext`).sort());

    // A file the key, user or id does not open leaves the hop unverified, never clean.
    const closed = [
      await plant(join("other", "ephemera.sqlite.enc"), sealed),
      await plant(join("other", "portraits", portraitFileName(id)), sealedPortrait),
      await plant(join("control", "portraits", portraitFileName(randomUUID())), sealedPortrait),
    ];
    expect((await dataDirContaining(dir, marker)).unreadable.sort()).toEqual(closed.sort());
    expect((await dataDirContaining(join(dir, "gone"), marker)).unreadable).toHaveLength(1);
  }));

// The whole suite sends a chat through every server; a focused run may not.
if (FOCUSED_SPECS === undefined) {
  test("both servers wrote where the scans look, errors included", async () => {
    for (const { data, log } of Object.values(APP_SERVERS)) {
      expect(await readdir(join(data, "users"))).not.toEqual([]);
      expect(await readFile(log, "utf8")).toContain('"event":"generation.end"');
    }
    expect(await readFile(APP_SERVERS.main.log, "utf8")).toContain('"event":"generation.error"');
  });
}
