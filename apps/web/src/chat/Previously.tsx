import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/shallow";
import { useFormFactor } from "@/app/form-factor.ts";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { memoryQuery } from "../memory/queries.ts";
import { useSetting } from "../settings/settings.ts";
import { useChatPersona } from "./character.ts";
import { useChat } from "./session.ts";
import { continuesStory } from "./shown-reply.ts";
import type { ChatState } from "./store.ts";
import { latestEpisode, toldTo } from "./story-text.ts";

/** At most this many open threads: a reminder, not the notebook. */
const THREADS = 3;

/** From this window height the recap, the opening and the portrait beside them show together. */
const ROOM_PX = 760;

/** This chat's own memories: they are the story now, not what came before it. */
const ownEpisodes = (state: ChatState): string[] => [
  ...state.memory.recap,
  ...state.memory.held.map((span) => span.id),
];

/**
 * Before the opening of a chat that goes on with the story: what came before
 * it, from the character's memory, by its title, its summary and the threads
 * still open. The opening is one short sentence, so beside the portrait this
 * takes room nothing else needs. It is the page's, not the message's: no
 * request, copy or edit carries it.
 */
export function Previously() {
  const shows = useChat((state) => continuesStory(state.messages));
  const characterId = useSetting((settings) => settings.characterId);
  if (!shows || characterId === null) return null;
  return <Recap key={characterId} characterId={characterId} />;
}

function Recap({ characterId }: { characterId: string }) {
  const persona = useChatPersona()?.name;
  const phone = useFormFactor() === "phone";
  const [open] = useState(() => !phone && window.innerHeight >= ROOM_PX);
  const own = useChat(useShallow(ownEpisodes));
  const { data: memory } = useQuery(memoryQuery(characterId));
  const latest = useMemo(() => latestEpisode(memory, new Set(own)), [memory, own]);
  if (latest === undefined) return null;
  const threads = memory?.state?.notebook.threads.slice(0, THREADS) ?? [];
  return (
    <details
      data-previously=""
      open={open}
      className="disclosure change-arrive mb-4 border-rush border-b pb-2 font-story text-note"
    >
      <summary className="flex min-h-8 cursor-pointer list-none items-baseline gap-x-2.5 rounded-md touch:min-h-11 touch:items-center [&::-webkit-details-marker]:hidden">
        <span className="shrink-0 font-display text-ink text-lead">Previously</span>
        <span className="wrap-break-word min-w-0 font-semibold text-ink">
          {toldTo(latest.title, persona)}
        </span>
        <DisclosureChevron className="shrink-0 translate-y-0.5 text-reed touch:translate-y-0" />
      </summary>
      <div className="grid gap-2 pt-0.5 pb-1.5">
        <p className="wrap-break-word text-narration">{toldTo(latest.summary, persona)}</p>
        {threads.length > 0 && (
          <div className="grid gap-0.5">
            <p className="font-sans text-reed">Still open</p>
            <ul className="grid gap-0.5 text-ink">
              {threads.map((thread) => (
                <li key={thread} className="wrap-break-word">
                  {toldTo(thread, persona)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}
