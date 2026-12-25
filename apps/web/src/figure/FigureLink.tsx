import { cardHasFigures } from "@ephemera/core";
import { Link } from "@tanstack/react-router";
import { FigureIcon } from "@/components/icons";
import { MenuLinkItem } from "@/components/ui/menu";
import { useChatCharacter } from "../chat/character.ts";

/** In the chat's menu: the figure of the chat's character, from which Back returns to the chat. */
export function FigureMenuItem() {
  const character = useChatCharacter();
  if (character === undefined || !cardHasFigures(character.tags)) return null;
  return (
    <MenuLinkItem
      closeOnClick
      render={
        <Link to="/characters/$id/figure" params={{ id: character.id }} search={{ from: "chat" }} />
      }
    >
      <FigureIcon size={16} />
      <span className="flex-1">Figure</span>
    </MenuLinkItem>
  );
}
