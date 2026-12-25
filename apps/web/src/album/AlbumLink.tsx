import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentProps, ReactNode } from "react";
import { AlbumIcon } from "@/components/icons";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { useSetting } from "../settings/settings.ts";
import { albumQuery } from "./queries.ts";

/** How many pictures the album of the chat's character holds; none before it loads. */
export function useKeptCount(): number {
  const characterId = useSetting((settings) => settings.characterId);
  const { data } = useQuery({
    ...albumQuery(characterId ?? ""),
    enabled: characterId !== null,
    select: (album) => album.pictures.length,
  });
  return characterId === null ? 0 : (data ?? 0);
}

/** What the chat's ways into the album share: its character, and Back to the chat. */
type FromChat = Omit<ComponentProps<typeof Link>, "to" | "params" | "search" | "children"> & {
  children?: ReactNode;
};

/** To the album of the chat's character, from which Back returns to the chat; nothing without one. */
export function ChatAlbumLink({ children, ...props }: FromChat) {
  const characterId = useSetting((settings) => settings.characterId);
  if (characterId === null) return null;
  return (
    <Link
      to="/characters/$id/album"
      params={{ id: characterId }}
      search={{ from: "chat" }}
      {...props}
    >
      {children}
    </Link>
  );
}

/** Beside a picture's name in the chat's viewer: it is kept, and where. */
export function AlbumLink() {
  return (
    <ChatAlbumLink
      aria-label="In the album: open it"
      className={cn(buttonVariants({ variant: "quiet" }), "shrink-0 gap-1.5 rounded-full")}
    >
      <AlbumIcon size={16} />
      Album
    </ChatAlbumLink>
  );
}
