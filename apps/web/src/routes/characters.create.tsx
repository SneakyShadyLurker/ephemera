import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { prefetchQueries } from "@/app/query.ts";
import { modelsQuery } from "../api.ts";
import { CreateScreen } from "../creator/CreateScreen.tsx";
import { artStatusQuery } from "../creator/queries.ts";
import { personasQuery } from "../personas/queries.ts";
import { settingsQuery } from "../settings/settings.ts";

/** Create with AI: a static segment, matched before `/characters/$id`. Nothing of it reaches the URL. */
export const Route = createFileRoute("/characters/create")({
  loader: ({ context }) => {
    prefetchQueries(context.queryClient, modelsQuery, personasQuery);
    // After the saved settings (the root loader's request), so the saved workflow is the one checked.
    void context.queryClient.query({ ...settingsQuery, staleTime: "static" }).then(
      (settings) => context.queryClient.query(artStatusQuery(settings.comfyuiWorkflow)).catch(noop),
      () => undefined,
    );
  },
  component: CreateScreen,
});
