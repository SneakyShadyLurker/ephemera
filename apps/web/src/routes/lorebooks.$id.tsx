import { createFileRoute } from "@tanstack/react-router";
import { loadFresh } from "@/app/query.ts";
import { entrySearch, useEntryNavigation } from "../lorebook/entry-search.ts";
import { BookScreen } from "../lorebooks/BookScreen.tsx";
import { lorebookQuery } from "../lorebooks/queries.ts";

/**
 * A library lorebook, loaded on demand as its own chunk. The
 * `entry` search parameter opens an entry (lorebook/entry-search.ts).
 */
export const Route = createFileRoute("/lorebooks/$id")({
  validateSearch: entrySearch,
  preloadStaleTime: 0,
  loader: {
    staleReloadMode: "blocking",
    handler: ({ context, params }) => loadFresh(context.queryClient, lorebookQuery(params.id)),
  },
  component: function BookRoute() {
    const { id } = Route.useParams();
    const { entry } = Route.useSearch();
    const onEntry = useEntryNavigation(Route.fullPath);
    return <BookScreen id={id} entry={entry} onEntry={onEntry} />;
  },
});
