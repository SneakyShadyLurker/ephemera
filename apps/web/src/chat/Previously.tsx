import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useFormFactor } from "@/app/form-factor.ts";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { memoryOnIn, memoryQuery } from "../memory/queries.ts";
import { useSetting } from "../settings/settings.ts";
import { useChatPersona } from "./character.ts";
import { useChat } from "./session.ts";
import { continuesStory, shownReply } from "./shown-reply.ts";
import type { ChatState, StoryBefore } from "./store.ts";
import { toldTo } from "./story-text.ts";

/** At most this many open threads: a reminder, not the notebook. */
const THREADS = 3;

/** From this window height the recap, the opening and the portrait beside them show together. */
const ROOM_PX = 760;

/** The memory this chat goes on from, while it stands on the memory's opening; else null. */
const goesOnFrom = ({ messages }: ChatState): StoryBefore | null => {
  const [first] = messages;
  return first?.role === "assistant" && continuesStory(messages)
    ? (shownReply(first).after ?? null)
    : null;
};

/**
 * Before the opening of a chat that goes on with the story: what came before
 * it, from the character's memory, by its title, its summary and the threads
 * still open. The opening is one short sentence, so beside the portrait this
 * takes room nothing else needs. It is the page's, not the message's: no
 * request, copy or edit carries it.
 */
export function Previously() {
  const after = useChat(goesOnFrom);
  const characterId = useSetting((settings) => settings.characterId);
  if (after === null || characterId === null) return null;
  return <Recap key={after.episodeId} characterId={characterId} after={after} />;
}

function Recap({ characterId, after }: { characterId: string; after: StoryBefore }) {
  const persona = useChatPersona()?.name;
  const phone = useFormFactor() === "phone";
  const [open] = useState(() => !phone && window.innerHeight >= ROOM_PX);
  const memory = useQuery(memoryQuery(characterId));
  const before = memory.data?.episodes.find(({ id }) => id === after.episodeId);
  // Memory turned off, or this memory forgotten since: the page tells nothing of it either.
  if (before === undefined || !memoryOnIn(memory)) return null;
  // A notebook written since holds this chat's threads too, even once its memory is forgotten.
  const current = memory.data?.state?.revision === after.revision;
  const threads = current ? (memory.data?.state?.notebook.threads.slice(0, THREADS) ?? []) : [];
  return (
    <details
      data-previously=""
      open={open}
      className="disclosure change-arrive mb-4 border-rush border-b pb-2 font-story text-note"
    >
      <summary className="flex min-h-8 cursor-pointer list-none items-baseline gap-x-2.5 rounded-md touch:min-h-11 touch:items-center [&::-webkit-details-marker]:hidden">
        <span className="shrink-0 font-display text-ink text-lead">Previously</span>
        <span className="wrap-break-word min-w-0 font-semibold text-ink">
          {toldTo(before.title, persona)}
        </span>
        <DisclosureChevron className="shrink-0 translate-y-0.5 text-reed touch:translate-y-0" />
      </summary>
      <div className="grid gap-2 pt-0.5 pb-1.5">
        <p className="wrap-break-word text-narration">{toldTo(before.summary, persona)}</p>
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
