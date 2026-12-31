import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect } from "@playwright/test";
import {
  decryptSnapshot,
  ENCRYPTED_FILE,
  type EncryptionScope,
  isTempFile,
  PORTRAIT_FILE_SUFFIX,
  PORTRAITS_DIR,
  parsePortraitFileName,
  portraitContext,
  USERS_DIR,
} from "../../apps/server/src/persistence/encrypted-file.ts";
import { E2E_DATA_KEY } from "./env.ts";

/** Text, or bytes such as a fragment of an image. */
export type Needle = string | Buffer;

/**
 * The byte patterns a needle is looked for as: itself (text as UTF-8 and
 * UTF-16LE), and its base64 forms inside any longer base64 text, one for each
 * offset it can start at within a 3-byte group, without the characters its
 * neighbours share.
 */
function patterns(needle: Needle): Buffer[] {
  const bytes = Buffer.from(needle);
  const base64 = [0, 1, 2].map((offset) =>
    Buffer.concat([Buffer.alloc(offset), bytes])
      .toString("base64")
      .slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6)),
  );
  const texts = typeof needle === "string" ? [needle, ...base64] : base64;
  return [bytes, ...texts.flatMap((text) => [Buffer.from(text), Buffer.from(text, "utf16le")])];
}

/** A test for whether bytes hold any of the needles, in any form. */
export function finder(needles: Needle | readonly Needle[]): (bytes: Buffer) => boolean {
  const list = typeof needles === "string" || Buffer.isBuffer(needles) ? [needles] : needles;
  const wanted = list.flatMap(patterns);
  return (bytes) => wanted.some((pattern) => bytes.includes(pattern));
}

export const holds = (bytes: Buffer, needle: Needle): boolean => finder(needle)(bytes);

export interface TreeRead {
  /** Paths that could not be read; the hop is unverified while any remain. */
  unreadable: string[];
  scanned: number;
  /** Encrypted user files opened and read as plaintext too (`key`). */
  decrypted: number;
}

interface TreeOptions {
  skip?: (path: string) => boolean;
  modifiedSince?: number;
  /** Opens every user's encrypted files, as a server's data directory holds them. */
  key?: Buffer;
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

async function listFiles(dir: string, skip: (path: string) => boolean): Promise<string[]> {
  const nested = await Promise.all(
    (await readdir(dir, { withFileTypes: true })).map(async (entry) => {
      const path = join(dir, entry.name);
      if (skip(path)) return [];
      if (!entry.isDirectory()) return entry.isFile() ? [path] : [];
      return listFiles(path, skip).catch((error) => {
        if (isMissing(error)) return [];
        throw error;
      });
    }),
  );
  return nested.flat();
}

/**
 * The scope a user's encrypted file opens under, from its path: the database
 * in `users/<name>/`, or a file in `users/<name>/portraits/`, bound to the id
 * in its name; undefined for any other file.
 */
function scopeOf(dataDir: string, path: string, key: Buffer): EncryptionScope | undefined {
  const [root, username = "", file = "", portrait] = relative(dataDir, path).split("/");
  if (root !== USERS_DIR) return undefined;
  if (portrait === undefined)
    return file.startsWith(ENCRYPTED_FILE) ? { key, username } : undefined;
  if (file !== PORTRAITS_DIR) return undefined;
  // An unfinished write's `<id>.enc.<uuid>.tmp` holds the same id.
  const id = parsePortraitFileName(portrait.split(PORTRAIT_FILE_SUFFIX)[0] + PORTRAIT_FILE_SUFFIX);
  // Without an id nothing opens it, which reports it as unreadable.
  return { key, username, context: portraitContext(id ?? "") };
}

/** How often a tree is listed again while its files are still being written. */
const PASSES = 40;

/**
 * Hands the bytes of every file under `dir` to `look` once, an encrypted
 * user file's plaintext beside its own bytes as `<path>#plaintext`. What
 * cannot be read or opened is reported, never counted as clean (PRINCIPLES.md
 * 1). A write goes to a temp file that is renamed over its target: one that
 * is gone, or not whole yet, has its folder read again.
 */
export async function readTree(
  dir: string,
  look: (bytes: Buffer, path: string) => void,
  { skip = () => false, modifiedSince = 0, key }: TreeOptions = {},
): Promise<TreeRead> {
  const read: TreeRead = { unreadable: [], scanned: 0, decrypted: 0 };
  const done = new Set<string>();
  for (let pass = 1; ; pass++) {
    let again = false;
    const readOne = async (path: string) => {
      done.add(path);
      try {
        if (modifiedSince > 0 && (await stat(path)).mtimeMs < modifiedSince) return;
        const bytes = await readFile(path);
        const scope = key === undefined ? undefined : scopeOf(dir, path, key);
        if (scope !== undefined) {
          look(Buffer.from(decryptSnapshot(bytes, scope)), `${path}#plaintext`);
          read.decrypted++;
        }
        look(bytes, path);
        read.scanned++;
      } catch (error) {
        const temp = isTempFile(path);
        if (isMissing(error)) {
          // Its bytes are now the target's: `<target>.<uuid>.tmp`.
          if (temp)
            done.delete(join(dirname(path), basename(path).split(".").slice(0, -2).join(".")));
          again ||= temp;
        } else if (temp && pass < PASSES) {
          done.delete(path);
          again = true;
        } else {
          read.unreadable.push(path);
        }
      }
    };
    const paths = await listFiles(dir, skip).catch(() => undefined);
    if (paths === undefined) {
      read.unreadable.push(dir);
      return read;
    }
    const left = paths.filter((path) => !done.has(path));
    for (let at = 0; at < left.length; at += 24)
      await Promise.all(left.slice(at, at + 24).map(readOne));
    if (!again) return read;
    if (pass === PASSES) {
      read.unreadable.push(dir);
      return read;
    }
    await sleep(50);
  }
}

interface ScanResult extends TreeRead {
  /** Where any of the needles was found; compressed content is not decoded. */
  hits: string[];
}

export async function filesContaining(
  dir: string,
  needle: Needle | readonly Needle[],
  options: TreeOptions = {},
): Promise<ScanResult> {
  const hits: string[] = [];
  const found = finder(needle);
  const read = await readTree(dir, (bytes, path) => found(bytes) && hits.push(path), options);
  return { hits, ...read };
}

/** The master key the e2e servers encrypt under. */
export const DATA_KEY = Buffer.from(E2E_DATA_KEY, "hex");

/** `filesContaining` over a server's data directory, every user's files decrypted. */
export const dataDirContaining = (
  dataDir: string,
  needle: Needle | readonly Needle[],
  key: Buffer = DATA_KEY,
) => filesContaining(dataDir, needle, { key });

/**
 * Where fragments are taken, inside each image's compressed noise: a model's
 * JPEG copy of a noisy portrait (683 x 1024, about 9.5 KB, its noise from
 * about 3 KB on) and a noisy PNG portrait, as the mock ComfyUI paints it or
 * as the server re-encodes it (e2e/support/creator-fixtures.ts).
 */
export const FRAGMENT_OFFSETS = {
  jpeg: [3_584, 5_120, 6_656, 8_192],
  png: [2_048, 16_384, 40_960, 65_536],
  webp: [2_048, 8_192, 16_384],
} as const;
const FRAGMENT_BYTES = 32;

/**
 * Fragments of an image, each from its compressed noise so only a copy of
 * this image holds one. Positive control: a scan finds every fragment in
 * planted copies of the image, raw and in each extra copy given.
 */
export async function imageFragments(
  bytes: Buffer,
  offsets: readonly number[],
  copies: Record<string, string> = {},
): Promise<Buffer[]> {
  const fragments = offsets.map((offset) => bytes.subarray(offset, offset + FRAGMENT_BYTES));
  const dir = await mkdtemp(join(tmpdir(), "ephemera-image-scan-"));
  try {
    await writeFile(join(dir, "clean.bin"), Buffer.alloc(4096, 7));
    await writeFile(join(dir, "raw.bin"), Buffer.concat([Buffer.alloc(100), bytes]));
    for (const [name, text] of Object.entries(copies)) await writeFile(join(dir, name), text);
    for (const fragment of fragments) {
      // Random bytes, not the flat rows' repeated pattern, which every portrait shares.
      expect(fragment.byteLength).toBe(FRAGMENT_BYTES);
      expect(new Set(fragment).size).toBeGreaterThan(FRAGMENT_BYTES / 2);
      const { hits } = await filesContaining(dir, fragment);
      expect(hits.map((path) => basename(path)).sort()).toEqual(
        ["raw.bin", ...Object.keys(copies)].sort(),
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return fragments;
}
