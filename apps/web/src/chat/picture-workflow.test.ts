import { type CharacterSummary, DEFAULT_SETTINGS } from "@ephemera/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "@/app/query.ts";
import { charactersQuery } from "../characters/queries.ts";
import { settingsQuery } from "../settings/settings.ts";
import { pictureWorkflow, preparedWorkflow, setWorkflowOverride } from "./picture-workflow.ts";

const ID = "6f0c1b8e-2d4f-4c1a-9b3e-5a7d8c9e0f12";
const fallback = DEFAULT_SETTINGS.comfyuiWorkflow;

const portrait = (version: number | null) =>
  queryClient.setQueryData(charactersQuery.queryKey, [
    { id: ID, portrait: version } as CharacterSummary,
  ]);

beforeEach(() => {
  queryClient.setQueryData(settingsQuery.queryKey, DEFAULT_SETTINGS);
  portrait(3);
  setWorkflowOverride({ id: ID, portrait: 3 }, "moss-own");
});
afterEach(() => {
  setWorkflowOverride({ id: ID, portrait: 0 }, null);
  queryClient.clear();
  vi.unstubAllGlobals();
});

it("Session's choice holds for the portrait it was made beside, until it is taken back", () => {
  expect(pictureWorkflow(ID)).toEqual({ chosen: { workflow: "moss-own", portrait: 3 }, fallback });
  portrait(4);
  expect(pictureWorkflow(ID)).toEqual({ fallback });
  portrait(3);
  setWorkflowOverride({ id: ID, portrait: 3 }, null);
  expect(pictureWorkflow(ID)).toEqual({ fallback });
});

it("a picture asks with its choice, and drops one the server no longer counts", async () => {
  const urls: URL[] = [];
  vi.stubGlobal("fetch", async (input: string | URL) => {
    urls.push(new URL(String(input), "http://ephemera.test"));
    return Response.json({ workflow: fallback, match: "default", status: { state: "ready" } });
  });
  await preparedWorkflow(ID, pictureWorkflow(ID), new AbortController().signal);
  expect(Object.fromEntries(urls[0]?.searchParams ?? [])).toEqual({
    chosen: "moss-own",
    portrait: "3",
    fallback,
  });
  expect(pictureWorkflow(ID)).toEqual({ fallback });
});
