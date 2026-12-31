import { randomBytes, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { type FileHandle, mkdtemp, open, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  decryptSnapshot,
  encryptSnapshot,
  portraitContext,
  writeEncryptedFile,
} from "../src/persistence/encrypted-file.ts";

const alice = { key: randomBytes(32), username: "alice" };
const plain = Buffer.from("canary: a serialized database");

describe("encryption at rest", () => {
  it("round-trips, shows no plaintext and never repeats a ciphertext", () => {
    const [first, second] = [encryptSnapshot(plain, alice), encryptSnapshot(plain, alice)];
    expect(Buffer.from(decryptSnapshot(first, alice)).equals(plain)).toBe(true);
    expect(Buffer.from(first).includes("canary")).toBe(false);
    // Salt and nonce, which reuse would break the encryption with.
    expect(first.slice(9, 53)).not.toEqual(second.slice(9, 53));
  });

  it("opens a file sealed by the first release: the format every user's data is in", () => {
    const sealed = Buffer.from(
      "455048454d45524101b99df838384331c492efc8d425ed22af915839ef66470c03e87dc9bb969abf55b5072bb8063542c45a5531ec10f82cc045b5d3dad139280f890ee4a2eb893977f3d6e8800ba14b69bb8962cc8edea7b2fb2e",
      "hex",
    );
    const scope = { key: Buffer.alloc(32, 0x2a), username: "alice" };
    expect(Buffer.from(decryptSnapshot(sealed, scope)).toString()).toBe("portrait-files fixture");
  });

  const portrait = { ...alice, context: portraitContext(randomUUID()) };
  it.each([
    ["another key", alice, { ...alice, key: randomBytes(32) }],
    ["another user", alice, { ...alice, username: "bob" }],
    ["another portrait's id", portrait, { ...alice, context: portraitContext(randomUUID()) }],
    ["a portrait taken for a database", portrait, alice],
  ])("refuses %s, naming nobody", (_case, sealedFor, openedAs) => {
    const sealed = encryptSnapshot(plain, sealedFor);
    expect(() => decryptSnapshot(sealed, openedAs)).toThrow(
      /^The encrypted file cannot be opened \(auth\)$/,
    );
  });

  it("refuses an altered header, body or tag, and a file that is none of ours", () => {
    const sealed = Buffer.from(encryptSnapshot(plain, alice));
    for (const offset of [0, 20, 60, sealed.length - 1]) {
      const altered = Buffer.from(sealed);
      altered[offset] = (altered[offset] ?? 0) ^ 1;
      expect(() => decryptSnapshot(altered, alice)).toThrow("cannot be opened");
    }
    expect(() => decryptSnapshot(Buffer.from("SQLite format 3"), alice)).toThrow("(format)");
  });
});

describe("the atomic write", () => {
  /** Makes fsync fail for directories or for files, as some filesystems answer. */
  async function failSync(dir: string, target: "directory" | "file") {
    const probe = await open(dir, "r");
    const prototype: FileHandle = Object.getPrototypeOf(probe);
    await probe.close();
    const { sync } = prototype;
    const spy = vi.spyOn(prototype, "sync").mockImplementation(async function (this: FileHandle) {
      if ((await this.stat()).isDirectory() === (target === "directory"))
        throw Object.assign(new Error("no fsync"), { code: "EINVAL" });
      return sync.call(this);
    });
    onTestFinished(() => spy.mockRestore());
  }

  async function folder() {
    const dir = await mkdtemp(join(tmpdir(), "ephemera-enc-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    return { dir, path: join(dir, "file.enc") };
  }

  it("replaces an owner-only file, also where a directory cannot be synced", async () => {
    const { dir, path } = await folder();
    await writeEncryptedFile(path, Buffer.from("first"));
    await failSync(dir, "directory");
    await writeEncryptedFile(path, Buffer.from("second"));
    expect((await readFile(path)).toString()).toBe("second");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(["file.enc"]);
  });

  it("leaves the old file and no temp file when the new one cannot be made durable", async () => {
    const { dir, path } = await folder();
    await writeEncryptedFile(path, Buffer.from("first"));
    await failSync(dir, "file");
    await expect(writeEncryptedFile(path, Buffer.from("second"))).rejects.toThrow("no fsync");
    expect((await readFile(path)).toString()).toBe("first");
    expect(await readdir(dir)).toEqual(["file.enc"]);
  });
});
