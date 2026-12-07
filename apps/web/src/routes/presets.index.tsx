import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { PresetsScreen } from "../presets/List.tsx";
import { presetsQuery } from "../presets/queries.ts";

export const Route = createFileRoute("/presets/")({
  loader: ({ context }) => {
    void context.queryClient.query(presetsQuery("sampler")).catch(noop);
    void context.queryClient.query(presetsQuery("prompt")).catch(noop);
  },
  component: PresetsScreen,
});
