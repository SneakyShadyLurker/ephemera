import { createFileRoute } from "@tanstack/react-router";
import { loadList } from "@/app/query.ts";
import { GalleryScreen } from "../characters/Gallery.tsx";
import { charactersQuery } from "../characters/queries.ts";

export const Route = createFileRoute("/characters/")({
  // The list arrives with the screen. A failure renders at once (no retries here, so a click never stalls); the gallery shows it and retries.
  loader: async ({ context }) => {
    await loadList(context.queryClient, charactersQuery);
  },
  component: GalleryScreen,
});
