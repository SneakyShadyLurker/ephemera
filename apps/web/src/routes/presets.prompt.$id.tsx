import { createFileRoute } from "@tanstack/react-router";
import { loadFresh } from "@/app/query.ts";
import { PromptPresetScreen } from "../presets/PromptSheet.tsx";
import { presetQuery } from "../presets/queries.ts";

/** The prompt preset editor, loaded on demand as its own chunk. */
export const Route = createFileRoute("/presets/prompt/$id")({
  preloadStaleTime: 0,
  loader: {
    staleReloadMode: "blocking",
    handler: ({ context, params }) =>
      loadFresh(context.queryClient, presetQuery("prompt", params.id)),
  },
  component: function PromptPresetRoute() {
    const { id } = Route.useParams();
    return <PromptPresetScreen id={id} />;
  },
});
