import { createFileRoute } from "@tanstack/react-router";
import { prefetchQueries } from "@/app/query.ts";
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
    prefetchQueries(context.queryClient, modelsQuery, charactersQuery);
  },
  component: CollectionScreen,
});
