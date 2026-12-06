import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { modelsQuery } from "../api.ts";
import { charactersQuery } from "../characters/queries.ts";
import { CollectionScreen } from "../rework/collection/CollectionScreen.tsx";

/**
 * AI Rework for the whole collection: a static segment, matched before
 * `/characters/$id`. Nothing of it reaches the URL. The loader only starts
 * the requests; a failed list shows on the screen, with Try again.
 */
export const Route = createFileRoute("/characters/rework")({
  loader: ({ context }) => {
    void context.queryClient.query(modelsQuery).catch(noop);
    void context.queryClient.query(charactersQuery).catch(noop);
  },
  component: CollectionScreen,
});
