import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { modelsQuery } from "../api.ts";
import { CreateScreen } from "../creator/CreateScreen.tsx";
import { artStatusQuery } from "../creator/queries.ts";
import { personasQuery } from "../personas/queries.ts";
import { settingsQuery } from "../settings/settings.ts";

/** Create with AI: a static segment, matched before `/characters/$id`. Nothing of it reaches the URL. */
export const Route = createFileRoute("/characters/create")({
  loader: ({ context }) => {
    void context.queryClient.query(modelsQuery).catch(noop);
    // After the saved settings (the root loader's request), so the saved workflow is the one checked.
    void context.queryClient.query({ ...settingsQuery, staleTime: "static" }).then(
      (settings) => context.queryClient.query(artStatusQuery(settings.comfyuiWorkflow)).catch(noop),
      () => undefined,
    );
    void context.queryClient.query(personasQuery).catch(noop);
  },
  component: CreateScreen,
});
