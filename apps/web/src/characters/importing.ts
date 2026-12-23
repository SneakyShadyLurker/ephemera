import type { QueryClient } from "@tanstack/react-query";
import { createImportQueue } from "@/app/importing";
import { readSavedCast } from "../cast/read.ts";
import { galleryStore } from "./gallery-state.ts";
import { importCard, refreshCharacters } from "./queries.ts";

/**
 * The gallery's card imports, one at a time (each can be 32 MB): the list
 * refreshes as each arrives so portraits surface in order, then every file
 * is reported. A card imported alone has its cast read at once; those of a
 * batch wait for their first chat, so bringing in a library costs nothing.
 */
export const cardImports = createImportQueue(importCard);

export function importCards(files: File[], queryClient: QueryClient): Promise<void> {
  return cardImports.add(files, async (outcome) => {
    galleryStore.setState((state) => ({ arrived: [...state.arrived, outcome.id] }));
    await refreshCharacters(queryClient);
    if (files.length === 1) readSavedCast(outcome.id);
  });
}

/** Card files a drop or picker may offer; anything else is left to the server to refuse. */
export const CARD_FILE_TYPES = ".png,.json,image/png,application/json";
