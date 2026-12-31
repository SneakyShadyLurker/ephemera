import { cardHasFigures } from "@ephemera/core";
import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { FigureIcon } from "@/components/icons";
import { MenuLinkItem } from "@/components/ui/menu";
import { useChatCharacter } from "../chat/character.ts";

/** To a character's figure from the chat, to which its Back returns. */
export function ChatFigureLink({
  id,
  ...props
}: { id: string } & Omit<ComponentProps<"a">, "id" | "href" | "target">) {
  return <Link to="/characters/$id/figure" params={{ id }} search={{ from: "chat" }} {...props} />;
}

/** In the chat's menu: the figure of the chat's character. */
export function FigureMenuItem() {
  const character = useChatCharacter();
  if (character === undefined || !cardHasFigures(character.tags)) return null;
  return (
    <MenuLinkItem closeOnClick render={<ChatFigureLink id={character.id} />}>
      <FigureIcon size={16} />
      <span className="flex-1">Figure</span>
    </MenuLinkItem>
  );
}
