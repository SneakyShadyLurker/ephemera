import { DEFAULT_SETTINGS, type Settings, type SettingsPatch } from "@ephemera/core";
import { noop } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../app/query.ts";
import { failedSettingsPatch, refusedAddress, SETTINGS_MUTATION_KEY } from "./save-history.ts";
import {
  applySettings,
  castPatch,
  currentSettings,
  MEMORY_MODEL,
  memoryPatch,
  queueSettingsSave,
  REPLY_MODEL,
  retryFailedSettings,
  settingsQuery,
} from "./settings.ts";

const saved: Settings = { ...DEFAULT_SETTINGS, theme: "light", model: "saved" };

/** Every PATCH sent since the test began; `answer` answers each. */
let sent: { patch: SettingsPatch; keepalive: boolean | undefined }[];
const server = (answer: (patch: SettingsPatch) => Response) =>
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const patch = JSON.parse(String(init?.body ?? "{}")) as SettingsPatch;
    if (init?.method === "PATCH") sent.push({ patch, keepalive: init.keepalive });
    await Promise.resolve();
    return answer(patch);
  });
const accepts = () => server(() => Response.json({ settings: saved }));
/** Refused for good, so nothing is retried on a timer. */
const signedOut = () => server(() => new Response(null, { status: 401 }));

const saves = () =>
  queryClient
    .getMutationCache()
    .findAll({ mutationKey: SETTINGS_MUTATION_KEY })
    .map(({ state }) => ({
      status: state.status,
      patch: state.variables as SettingsPatch,
      error: state.error?.message,
    }));

beforeEach(() => {
  sent = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  queryClient.clear();
});

it("lays a change made before the settings loaded over them once they do", async () => {
  server(() => new Response(null, { status: 503 }));
  await queryClient.query({ ...settingsQuery, retry: false }).catch(noop);
  accepts();
  applySettings({ theme: "dark" });
  expect(currentSettings()).toEqual({ ...DEFAULT_SETTINGS, theme: "dark" });
  await vi.waitFor(() => expect(currentSettings()).toEqual({ ...saved, theme: "dark" }));
});

it("takes no other tab's choices from the answer to a save", async () => {
  queryClient.setQueryData(settingsQuery.queryKey, { ...saved, model: "this tab's" });
  accepts();
  await queueSettingsSave({ theme: "light" });
  expect(currentSettings().model).toBe("this tab's");
});

it("resends what failed in parts, before a newer choice, so one refusal holds up nothing else", async () => {
  signedOut();
  const address = "https://elsewhere.test:8188";
  const failed = [
    { theme: "dark" },
    { characterId: "first" },
    { comfyuiBaseUrl: address },
  ] as const;
  for (const patch of failed) await queueSettingsSave(patch).catch(noop);
  sent = [];
  server((patch) =>
    patch.comfyuiBaseUrl === undefined
      ? Response.json({ settings: saved })
      : Response.json({ error: "comfyui_origin_not_allowed" }, { status: 422 }),
  );
  await Promise.all([retryFailedSettings(), queueSettingsSave({ characterId: "newer" })]);
  expect(sent.map(({ patch }) => patch)).toEqual([...failed, { characterId: "newer" }]);
  // The address is final, and its own field says why.
  expect(failedSettingsPatch(saves())).toBeUndefined();
  expect(refusedAddress(saves())).toBe(address);
});

it("lets the browser finish a save as the page unloads, unless it is past what fetch takes", async () => {
  accepts();
  await queueSettingsSave({ theme: "dark" });
  // Three bytes a character: the limit is in bytes.
  const models = Array.from({ length: 120 }, (_, index) => [`${index}${"日".repeat(180)}`, 1_024]);
  await queueSettingsSave({ contextWindows: Object.fromEntries(models) });
  expect(sent.map(({ keepalive }) => keepalive)).toEqual([true, undefined]);
});

it("saves the choices that follow another setting as null, and sizes within their limits", () => {
  expect(
    memoryPatch({ model: REPLY_MODEL, reasoning: "provider-default", spanTokens: 999_999 }),
  ).toEqual({ memoryModel: null, memoryReasoning: null, memorySpanTokens: 32_000 });
  expect(memoryPatch({ keepTurns: 0, recapTokens: null })).toEqual({
    memoryKeepTurns: 1,
    memoryRecapTokens: null,
  });
  // The cast can ask for the model's own effort although memory asks for another.
  expect(castPatch({ model: MEMORY_MODEL, reasoning: "provider-default" })).toEqual({
    castModel: null,
    castReasoning: "provider-default",
  });
});
