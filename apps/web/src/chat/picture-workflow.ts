import { type CharacterSummary, type SceneWorkflow, sceneWorkflowSchema } from "@ephemera/core";
import { queryOptions } from "@tanstack/react-query";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { queryClient } from "@/app/query.ts";
import { api } from "../api.ts";
import { charactersQuery } from "../characters/queries.ts";
import { prepare } from "../creator/art-session-deps.ts";
import { ART_STATUS_KEY, artWorkflowsQuery } from "../creator/queries.ts";
import { CreatorStreamError } from "../creator/stream.ts";
import { currentSettings } from "../settings/settings.ts";
import { retryable } from "../signin/signin.ts";
import type { PictureWorkflow } from "./scene-slice.ts";

/** A character and the version of the portrait its choice stands in for. */
type Portrayed = Pick<CharacterSummary, "id"> & { portrait: number };

type Choice = NonNullable<PictureWorkflow["chosen"]>;

/**
 * The workflows Session chose in place of the portraits' own, by character.
 * Each holds for the portrait it was chosen beside. In this tab only and
 * never saved, so a reload follows the portraits again.
 */
interface Overrides {
  byCharacter: Readonly<Record<string, Choice>>;
}
const overrides = createStore<Overrides>()(() => ({ byCharacter: {} }));

const overrideIn = (
  { byCharacter }: Overrides,
  character: Pick<CharacterSummary, "id" | "portrait"> | undefined,
): Choice | undefined => {
  const own = character === undefined ? undefined : byCharacter[character.id];
  return own !== undefined && own.portrait === character?.portrait ? own : undefined;
};

export function useWorkflowOverride(character: Portrayed | undefined): Choice | undefined {
  return useStore(overrides, (state) => overrideIn(state, character));
}

/** Paints the character's pictures with `workflow`; null follows its portrait. */
export function setWorkflowOverride({ id, portrait }: Portrayed, workflow: string | null): void {
  overrides.setState(({ byCharacter }) => {
    const { [id]: _before, ...others } = byCharacter;
    return {
      byCharacter: workflow === null ? others : { ...others, [id]: { portrait, workflow } },
    };
  });
}

/** What the character's pictures are painted with, as the server settles it now. */
async function fetchSceneWorkflow(
  characterId: string,
  { chosen, fallback }: PictureWorkflow,
  signal: AbortSignal,
): Promise<SceneWorkflow> {
  const query = {
    fallback,
    ...(chosen === undefined ? {} : { chosen: chosen.workflow, portrait: String(chosen.portrait) }),
  };
  const response = await api.scene.workflow[":characterId"].$get(
    { param: { characterId }, query },
    { init: { signal } },
  );
  if (!response.ok) throw new CreatorStreamError("http");
  const answer = sceneWorkflowSchema.parse(await response.json());
  // The choice no longer counts: its workflow was deleted, or the portrait replaced, elsewhere.
  if (chosen !== undefined && answer.match !== "chosen") {
    if (overrides.getState().byCharacter[characterId] === chosen)
      setWorkflowOverride({ id: characterId, portrait: chosen.portrait }, null);
    void queryClient.invalidateQueries({ queryKey: artWorkflowsQuery.queryKey });
    void queryClient.invalidateQueries({ queryKey: charactersQuery.queryKey });
  }
  return answer;
}

/**
 * The same for Session's picker. A new portrait is a new question, and it is
 * asked again as every workflow's status is, under the same key.
 */
export const sceneWorkflowQuery = ({ id, portrait }: Portrayed, query: PictureWorkflow) =>
  queryOptions({
    queryKey: [...ART_STATUS_KEY, "portrait", id, portrait, query],
    queryFn: ({ signal }) => fetchSceneWorkflow(id, query, signal),
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: (count, error) => retryable(error) && count < 1,
  });

/** The query of a choice; without one the portrait decides. */
export const pictureQuery = (chosen: Choice | undefined, fallback: string): PictureWorkflow => ({
  ...(chosen === undefined ? {} : { chosen }),
  fallback,
});

/** What a picture of the character asked for now is painted with, as far as the tab knows. */
export function pictureWorkflow(characterId: string): PictureWorkflow {
  const character = queryClient
    .getQueryData(charactersQuery.queryKey)
    ?.find(({ id }) => id === characterId);
  return pictureQuery(
    overrideIn(overrides.getState(), character),
    currentSettings().comfyuiWorkflow,
  );
}

/** Asked by the picture itself, never through the picker's query: closing Session would cancel it. */
export const preparedWorkflow = (
  characterId: string,
  query: PictureWorkflow,
  signal: AbortSignal,
): Promise<SceneWorkflow> =>
  prepare(() => fetchSceneWorkflow(characterId, query, signal), signal, 1);
