import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ROOT } from "./env.ts";
import { isVersionFolder, REPOSITORY } from "./release.ts";

it("counts only the folders the installer and updates make as versions to remove", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  for (const name of [`app-${commit}`, `app-${commit}.partial`, `app-${commit}.partial.tar.gz`]) {
    expect(isVersionFolder(name)).toBe(true);
  }
  for (const name of ["app-library", "app-data", `app-${commit}-old`, "data", ".env", "current"]) {
    expect(isVersionFolder(name)).toBe(false);
  }
});

it("keeps Windows installer and shell launchers aligned with release.ts and each other", () => {
  const installer = readFileSync(join(ROOT, "install.ps1"), "utf8");
  expect(installer).toContain(`$Repository = '${REPOSITORY}'`);
  expect(installer).toContain("Join-Path $HomeDir 'current'");
  expect(installer).toContain("Join-Path $partial 'REVISION'");
  expect(installer).toContain('Join-Path $HomeDir "app-$revision"');

  const sh = readFileSync(join(ROOT, "ephemera"), "utf8");
  const ps = readFileSync(join(ROOT, "scripts/ephemera/launch.ps1"), "utf8");
  const shMajor = /^MIN_BUN_MAJOR=(\d+)$/m.exec(sh)?.[1];
  const shMinor = /^MIN_BUN_MINOR=(\d+)$/m.exec(sh)?.[1];
  const psVersion = /^\$MinBun = \[version\]'(\d+\.\d+)\.\d+'$/m.exec(ps)?.[1];
  expect(`${shMajor}.${shMinor}`).toBe(psVersion);
});
