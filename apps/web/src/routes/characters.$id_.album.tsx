import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { loadFresh } from "@/app/query.ts";
import { AlbumScreen } from "../album/AlbumScreen.tsx";
import { albumQuery } from "../album/queries.ts";
import { characterQuery } from "../characters/queries.ts";
import { memoryQuery } from "../memory/queries.ts";

/**
 * A character's album, loaded on demand as its own chunk; the open chat
 * survives the visit. `from` says the chat opened it (a static UI origin,
 * never chat content), so Back returns to the chat.
 */
export const Route = createFileRoute("/characters/$id_/album")({
  validateSearch: z.object({ from: z.literal("chat").optional().catch(undefined) }),
  preloadStaleTime: 0,
  loader: {
    staleReloadMode: "blocking",
    handler: ({ context, params }) =>
      Promise.all([
        loadFresh(context.queryClient, characterQuery(params.id)),
        loadFresh(context.queryClient, albumQuery(params.id)),
        // Its memories name the pages; without them the pictures stand under their days.
        loadFresh(context.queryClient, memoryQuery(params.id)),
      ]),
  },
  component: function AlbumRoute() {
    const { id } = Route.useParams();
    const { from } = Route.useSearch();
    return <AlbumScreen id={id} from={from} />;
  },
});
