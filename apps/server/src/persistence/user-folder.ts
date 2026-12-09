import { readdirSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Username } from "../identity.ts";
import { DataDirectoryError, ensureOwnerDir } from "./db.ts";
import { isTempFile, userPaths } from "./encrypted-file.ts";

/**
 * The user's folder, `<dataDir>/users/<username>/`, created owner-only (0700)
 * with `users/` itself and the folder's `portraits/` on first use and asserted
 * a direct child of `users/`. Each directory whose entries gained a folder is
 * pushed onto `created`, so the caller syncs it (`syncDirectory`) before
 * relying on the new folder. A write that crashed before its rename leaves a
 * temp file (ciphertext only); it is removed here, in both folders.
 */
export function userFolder(dataDir: string, username: Username, created: string[]): string {
  const { usersDir, dir, portraitsDir } = userPaths(dataDir, username);
  if (dirname(dir) !== usersDir || basename(dir) !== username) {
    throw new DataDirectoryError("A user's folder must be a direct child of the users directory");
  }
  ensureOwnerDir(usersDir, dataDir, created);
  ensureOwnerDir(dir, usersDir, created);
  ensureOwnerDir(portraitsDir, dir, created);
  for (const folder of [dir, portraitsDir]) {
    for (const name of readdirSync(folder)) {
      if (isTempFile(name)) unlinkSync(join(folder, name));
    }
  }
  return dir;
}
