import { addressUser, type CharacterSummary } from "@ephemera/core";
import { useId } from "react";
import { MemoryIcon } from "@/components/icons";
import { Leaf } from "../portraits/Portrait.tsx";
import { useStartChat } from "./StartChat.tsx";

/** At most this many stories wait on the start page; the gallery has them all. */
const SHELF = 3;

type Story = CharacterSummary & { story: NonNullable<CharacterSummary["story"]> };

/** The characters with a story to continue, the latest first. */
export const storiesToContinue = (characters: readonly CharacterSummary[]): Story[] =>
  characters
    .filter((character): character is Story => character.story !== null)
    .sort((a, b) => b.story.at - a.story.at)
    .slice(0, SHELF);

/**
 * On the start page, the stories a memory waits in: who, and where the story
 * stands by its latest memory's title. One press goes on with it.
 */
export function StoryShelf({ stories }: { stories: readonly Story[] }) {
  const heading = useId();
  const { start, dialog } = useStartChat();
  return (
    <section aria-labelledby={heading} className="mt-6 grid gap-2">
      <h2 id={heading} className="text-note text-reed">
        Pick up a story
      </h2>
      <ul className="-mx-2 grid gap-0.5">
        {stories.map(({ id, name, portrait, story }) => (
          <li key={id} className="min-w-0">
            <button
              type="button"
              aria-label={`Continue with ${name}`}
              aria-describedby={`${heading}-${id}`}
              onClick={() => start(id, name)}
              className="press grid min-h-14 w-full grid-cols-[2rem_minmax(0,1fr)] items-center gap-3 rounded-md px-2 py-1.5 text-start hover:bg-surface-hover"
            >
              {portrait === null ? (
                <span className="grid h-12 place-items-center rounded-sm bg-surface text-reed">
                  <MemoryIcon size={16} />
                </span>
              ) : (
                <Leaf id={id} name={name} version={portrait} className="w-8" />
              )}
              <span className="grid min-w-0">
                <span className="truncate font-medium text-ink text-ui">{name}</span>
                <span id={`${heading}-${id}`} className="truncate font-story text-note text-reed">
                  {addressUser(story.title)}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {dialog}
    </section>
  );
}
