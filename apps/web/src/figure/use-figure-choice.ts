import type { FigureMotion } from "@ephemera/core";
import { useState } from "react";
import { chatStore, useChat } from "../chat/session.ts";

export const TOGETHER = "together";
/** Wider motions need a stride each. Standing has its own close formation. */
const ROW = 3;

/** Visits from the character sheet have their own selection. */
export function useFigureChoice<T extends { id: string }>(
  chatId: string | null,
  people: readonly T[],
  motion: FigureMotion,
) {
  const [local, setLocal] = useState<string | null>(null);
  const choice = useChat((state) => state.figureChoice);
  const chosen = chatId === null ? local : choice?.characterId === chatId ? choice.person : null;
  const one =
    people.find(({ id }) => id === chosen) ??
    (chatId !== null && chosen !== TOGETHER && motion !== "standing" && people.length > ROW
      ? people[0]
      : undefined);
  const choose = (person: string) => {
    if (chatId === null) setLocal(person);
    else chatStore.setState({ figureChoice: { characterId: chatId, person } });
  };
  return [one, choose] as const;
}
