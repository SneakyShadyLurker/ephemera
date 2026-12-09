import { createFileRoute } from "@tanstack/react-router";
import { prefetchQueries } from "@/app/query.ts";
import { PresetsScreen } from "../presets/List.tsx";
import { presetsQuery } from "../presets/queries.ts";

export const Route = createFileRoute("/presets/")({
  loader: ({ context }) => {
    prefetchQueries(context.queryClient, presetsQuery("sampler"), presetsQuery("prompt"));
  },
  component: PresetsScreen,
});
