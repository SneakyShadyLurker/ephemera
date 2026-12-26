import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { loadFresh } from "@/app/query.ts";
import { castSheetQuery } from "../cast/queries.ts";
import { characterQuery } from "../characters/queries.ts";
import { FigureScreen } from "../figure/FigureScreen.tsx";
import { figureProfileQuery } from "../figure/queries.ts";

/**
 * A card's people as figures; the open chat survives the visit. `from` says
 * the chat opened it (a static UI origin, never chat content), so Back
 * returns to the chat. The page is small: what draws loads once it is open.
 */
export const Route = createFileRoute("/characters/$id_/figure")({
  validateSearch: z.object({ from: z.literal("chat").optional().catch(undefined) }),
  preloadStaleTime: 0,
  loader: {
    staleReloadMode: "blocking",
    handler: ({ context, params }) =>
      Promise.all([
        loadFresh(context.queryClient, characterQuery(params.id)),
        loadFresh(context.queryClient, castSheetQuery(params.id)),
        loadFresh(context.queryClient, figureProfileQuery(params.id)).catch(() => undefined),
      ]),
  },
  component: function FigureRoute() {
    const { id } = Route.useParams();
    const { from } = Route.useSearch();
    return <FigureScreen id={id} from={from} />;
  },
});
