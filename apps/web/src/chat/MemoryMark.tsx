import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { MemoryIcon } from "@/components/icons";
import { buttonVariants } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { memoryOnIn, memoryQuery } from "../memory/queries.ts";
import { useSetting } from "../settings/settings.ts";
import { useChat } from "./session.ts";
import { foldedTurns, heldTurns } from "./store.ts";

/** The remembered count, short enough for four figures ("1.2K"). */
const n = new Intl.NumberFormat("en", { notation: "compact" });

/**
 * Whether the chat's character has memory on (every character, until turned
 * off), once its memory loaded, and how many turns are remembered, held or
 * folded; null before the memory first loads, for a character gone or with
 * memory off.
 */
function useMemoryStatus(): { characterId: string; remembered: number } | null {
  const characterId = useSetting((settings) => settings.characterId);
  const memory = useQuery({
    ...memoryQuery(characterId ?? ""),
    enabled: characterId !== null,
  });
  const remembered = useChat((state) => foldedTurns(state) + heldTurns(state));
  if (characterId === null || !memoryOnIn(memory)) return null;
  return { characterId, remembered };
}

/** Back from the character's memory screen returns to this chat. */
function MemoryLink({
  characterId,
  ...props
}: { characterId: string } & Omit<ComponentProps<typeof Link>, "to" | "params" | "search">) {
  return (
    <Link
      to="/characters/$id/memory"
      params={{ id: characterId }}
      search={{ from: "chat" }}
      {...props}
    />
  );
}

/**
 * The header shows the remembered count beside Memory from tablet up.
 * On phones the tooltip carries the count, even when only the icon fits.
 */
export function MemoryMark({ compact = false }: { compact?: boolean }) {
  const status = useMemoryStatus();
  if (status === null) return null;
  const link = (
    <MemoryLink
      characterId={status.characterId}
      aria-label="Memory"
      data-memory-mark=""
      className={cn(
        buttonVariants(),
        "fade-quick",
        compact && "gap-1 px-2 touch:px-2 @max-[30rem]/chat:w-11",
      )}
    >
      {compact ? <MemoryIcon className="@min-[30rem]/chat:hidden" /> : <MemoryIcon size={16} />}
      <span className={compact ? "@max-[30rem]/chat:hidden" : undefined}>Memory</span>
      {!compact && status.remembered > 0 && (
        <span key={status.remembered} className="text-meta text-reed tabular-nums fade-quick">
          {n.format(status.remembered)}
        </span>
      )}
    </MemoryLink>
  );
  if (!compact) return link;
  const count = status.remembered;
  const label =
    count === 0
      ? "Memory is on"
      : `Memory holds ${n.format(count)} ${count === 1 ? "turn" : "turns"}`;
  return <Tooltip label={label}>{link}</Tooltip>;
}
