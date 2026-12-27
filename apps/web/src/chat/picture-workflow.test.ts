import { type CharacterSummary, DEFAULT_SETTINGS } from "@ephemera/core";
import { QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/app/query.ts";
import { charactersQuery } from "../characters/queries.ts";
import { settingsQuery } from "../settings/settings.ts";
import {
  pictureWorkflow,
  preparedWorkflow,
  sceneWorkflowQuery,
  setWorkflowOverride,
} from "./picture-workflow.ts";

const ID = "6f0c1b8e-2d4f-4c1a-9b3e-5a7d8c9e0f12";
const fallback = DEFAULT_SETTINGS.comfyuiWorkflow;

const portrait = (version: number | null) =>
  queryClient.setQueryData(charactersQuery.queryKey, [
    { id: ID, portrait: version } as CharacterSummary,
  ]);

beforeEach(() => {
  queryClient.setQueryData(settingsQuery.queryKey, DEFAULT_SETTINGS);
});
afterEach(() => {
  setWorkflowOverride({ id: ID, portrait: 0 }, null);
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("Session's choice of a character's workflow", () => {
  it("holds for the portrait it was made beside, until it is taken back", () => {
    portrait(3);
    expect(pictureWorkflow(ID)).toEqual({ fallback });
    setWorkflowOverride({ id: ID, portrait: 3 }, "moss-own");
    expect(pictureWorkflow(ID)).toEqual({
      chosen: { workflow: "moss-own", portrait: 3 },
      fallback,
    });
    // Another portrait, or none, brings its own answer.
    portrait(4);
    expect(pictureWorkflow(ID)).toEqual({ fallback });
    portrait(null);
    expect(pictureWorkflow(ID)).toEqual({ fallback });
    portrait(3);
    setWorkflowOverride({ id: ID, portrait: 3 }, null);
    expect(pictureWorkflow(ID)).toEqual({ fallback });
  });
});

describe("a picture's own lookup", () => {
  it("names the portrait its choice was made beside, and drops a choice that no longer counts", async () => {
    portrait(3);
    setWorkflowOverride({ id: ID, portrait: 3 }, "moss-own");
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

  it("goes on when Session, asking the same, closes", async () => {
    const answer = { workflow: "moss-own", match: "workflow", status: { state: "ready" } };
    const waiting: (() => void)[] = [];
    vi.stubGlobal("fetch", (_input: unknown, init?: RequestInit) => {
      const { promise, resolve, reject } = Promise.withResolvers<Response>();
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      waiting.push(() => resolve(Response.json(answer)));
      return promise;
    });
    const session = new QueryObserver(
      queryClient,
      sceneWorkflowQuery({ id: ID, portrait: 3 }, { fallback }),
    );
    const close = session.subscribe(() => {});
    const picture = preparedWorkflow(ID, { fallback }, new AbortController().signal);
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    close();
    for (const go of waiting) go();
    expect(await picture).toEqual(answer);
  });
});
