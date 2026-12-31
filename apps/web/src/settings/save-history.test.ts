import type { SettingsPatch } from "@ephemera/core";
import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import {
  failedSettingsPatch,
  refusedSettingsSave,
  retainSettingsSaveHistory,
  SETTINGS_MUTATION_KEY,
} from "./save-history.ts";

/** A tab's settings saves, each ending as told. */
function history() {
  const client = new QueryClient();
  const cache = client.getMutationCache();
  retainSettingsSaveHistory(cache);
  const save = async (patch: SettingsPatch, failure?: string) => {
    const mutation = cache.build(client, {
      mutationKey: SETTINGS_MUTATION_KEY,
      gcTime: Number.POSITIVE_INFINITY,
      mutationFn: async (_patch: SettingsPatch) => {
        if (failure !== undefined) throw new Error(failure);
      },
    });
    await mutation.execute(patch).catch(() => undefined);
  };
  const saves = () =>
    cache.getAll().map(({ state }) => ({
      status: state.status,
      patch: state.variables as SettingsPatch,
      error: state.error?.message,
    }));
  return { cache, save, saves };
}

it("keeps each field that is not saved until a later save carries it", async () => {
  const { cache, save, saves } = history();
  await save({ model: "failed", theme: "dark" }, "unreachable");
  await save({ theme: "light" });
  expect(failedSettingsPatch(saves())).toEqual({ model: "failed" });
  for (let i = 0; i < 30; i++) await save({ model: `failed ${i}` }, "signed_out");
  expect(failedSettingsPatch(saves())).toEqual({ model: "failed 29" });
  // The tab's memory holds the newest outcome of a field, not every attempt.
  expect(cache.getAll()).toHaveLength(1);
  await save({ model: "saved" });
  expect(failedSettingsPatch(saves())).toBeUndefined();
  expect(cache.getAll()).toEqual([]);
});

it("never resends a choice the server refused for good, and says so until another is made", async () => {
  const { save, saves } = history();
  await save({ characterId: "gone" }, "signed_out");
  await save({ characterId: "gone" }, "unknown_reference");
  expect(failedSettingsPatch(saves())).toBeUndefined();
  expect(refusedSettingsSave(saves())).toBe(true);
  await save({ characterId: null });
  expect(refusedSettingsSave(saves())).toBe(false);
});
