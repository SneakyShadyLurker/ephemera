import { type SceneWorkflow, sceneWorkflowSchema } from "@ephemera/core";
import { queryOptions } from "@tanstack/react-query";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { queryClient } from "@/app/query.ts";
import { api } from "../api.ts";
import { ART_STATUS_KEY, artStatusQuery, artWorkflowsQuery } from "../creator/queries.ts";
import { CreatorStreamError } from "../creator/stream.ts";
import { currentSettings } from "../settings/settings.ts";
import { retryable } from "../signin/signin.ts";
import type { PictureWorkflow } from "./scene-slice.ts";

/**
 * The workflows Session chose in place of the portraits' own, by character.
 * In this tab only and never saved, so a reload follows the portraits again.
 */
const overrides = createStore<{ byCharacter: Readonly<Record<string, string>> }>()(() => ({
  byCharacter: {},
}));

export function useWorkflowOverride(characterId: string | undefined): string | undefined {
  return useStore(overrides, ({ byCharacter }) =>
    characterId === undefined ? undefined : byCharacter[characterId],
  );
}

/** Paints the character's pictures with `workflow`; null follows its portrait. */
export function setWorkflowOverride(characterId: string, workflow: string | null): void {
  overrides.setState(({ byCharacter }) => {
    const { [characterId]: _before, ...others } = byCharacter;
    return { byCharacter: workflow === null ? others : { ...others, [characterId]: workflow } };
  });
}

/**
 * What the character's pictures are painted with, resolved by the server from
 * its portrait's record; `fallback` is the workflow Settings chose. Asked
 * again as a workflow's status is (`artStatusQuery`), under the same key.
 */
export const sceneWorkflowQuery = (characterId: string, fallback: string) =>
  queryOptions({
    queryKey: [...ART_STATUS_KEY, "portrait", characterId, fallback],
    queryFn: async ({ signal }): Promise<SceneWorkflow> => {
      const response = await api.scene.workflow[":characterId"].$get(
        { param: { characterId }, query: { fallback } },
        { init: { signal } },
      );
      if (!response.ok) throw new CreatorStreamError("http");
      return sceneWorkflowSchema.parse(await response.json());
    },
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: (count, error) => retryable(error) && count < 1,
  });

/** What a picture asked for now is painted with. A chosen workflow deleted since no longer counts. */
export function pictureWorkflow(characterId: string): PictureWorkflow {
  const chosen = overrides.getState().byCharacter[characterId];
  const listed = queryClient.getQueryData(artWorkflowsQuery.queryKey);
  return chosen !== undefined && listed?.some(({ id }) => id === chosen) !== false
    ? { id: chosen, chosen: true }
    : { id: currentSettings().comfyuiWorkflow, chosen: false };
}

/** The workflow that paints and whether it can, asked as the picture starts. */
export async function preparedWorkflow(
  characterId: string,
  { id, chosen }: PictureWorkflow,
): Promise<Pick<SceneWorkflow, "workflow" | "status">> {
  return chosen
    ? { workflow: id, status: await queryClient.query(artStatusQuery(id)) }
    : queryClient.query(sceneWorkflowQuery(characterId, id));
}
