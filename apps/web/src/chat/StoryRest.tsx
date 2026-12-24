import { resolvePersona } from "@ephemera/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { Illustration } from "@/components/illustration.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { charactersQuery } from "../characters/queries.ts";
import { memoryOnIn, memoryQuery } from "../memory/queries.ts";
import { boundPersona, personasQuery } from "../personas/queries.ts";
import { Portrait } from "../portraits/Portrait.tsx";
import { useSetting } from "../settings/settings.ts";
import { usePersona } from "./character.ts";
import { useStartChat } from "./StartChat.tsx";
import { useChat } from "./session.ts";
import { openingPlace, toldTo } from "./story-text.ts";

/**
 * The start page after a chat was remembered and cleared: the story rests,
 * under the memory its ending became, with the way back into it. It holds
 * until the next chat starts, and reads the memory as it is now, so an edit
 * shows. Null, which leaves the plain start page, when no story rests, its
 * character or that memory is gone, or memory was turned off.
 */
export function useRestingStory() {
  const rest = useChat((state) => state.rest);
  const { data: character } = useQuery({
    ...charactersQuery,
    enabled: rest !== null,
    select: (list) => list.find((one) => one.id === rest?.characterId),
  });
  const memory = useQuery({ ...memoryQuery(rest?.characterId ?? ""), enabled: rest !== null });
  if (rest === null || character === undefined || !memoryOnIn(memory)) return null;
  const episode = memory.data?.episodes.find(({ id }) => id === rest.episodeId);
  if (episode === undefined) return null;
  return { character, episode, opening: memory.data?.state?.opening ?? "" };
}

/** The persona the next chat with a character starts as, as `useStartChat` resolves it. */
function useNextPersona(characterId: string) {
  const { data: personas } = useQuery(personasQuery);
  const defaultPersona = useSetting((settings) => settings.defaultPersonaId);
  const current = useSetting((settings) => settings.personaId);
  return usePersona(
    resolvePersona({ bound: boundPersona(personas, characterId), defaultPersona, current }),
  );
}

export function StoryRest({ story }: { story: NonNullable<ReturnType<typeof useRestingStory>> }) {
  const { character, episode, opening } = story;
  const { name, portrait } = character;
  const persona = useNextPersona(character.id)?.name;
  const opens = useSetting((settings) => settings.memoryOpening);
  const { start, dialog } = useStartChat();
  const heading = useId();
  const place = opens ? toldTo(openingPlace(opening), persona) : "";
  return (
    <section
      aria-labelledby={heading}
      data-story-rest=""
      className="grid min-h-[min(62dvh,42rem)] min-w-0 grid-cols-[auto_minmax(0,1fr)] content-center items-center gap-x-4 gap-y-5 @min-[44rem]/story:gap-x-12"
    >
      <div
        className={cn(
          "w-20 @min-[44rem]/story:row-span-2 @min-[44rem]/story:w-[min(--spacing(60),calc(var(--portrait-tallest)*2/3))]",
          portrait !== null && "portrait-frame relative",
        )}
      >
        {portrait === null ? (
          <Illustration name="empty-memory" />
        ) : (
          <Portrait
            id={character.id}
            name={name}
            version={portrait}
            size="fit"
            className="shadow-leaf"
            lazy={false}
          />
        )}
      </div>
      <h2
        id={heading}
        className="text-balance font-display font-normal text-ink text-title-phone tablet:text-title @min-[44rem]/story:self-end"
      >
        The story rests here
      </h2>
      <div className="col-span-2 grid min-w-0 max-w-empty justify-items-start gap-5 @min-[44rem]/story:col-span-1 @min-[44rem]/story:self-start">
        <div className="grid gap-1.5 font-story">
          <p className="wrap-break-word font-semibold text-ink text-lead">
            {toldTo(episode.title, persona)}
          </p>
          <p className="wrap-break-word line-clamp-6 text-narration text-turn">
            {toldTo(episode.summary, persona)}
          </p>
        </div>
        {place !== "" && (
          <p className="change-arrive wrap-break-word text-note text-reed">
            Next time: <span className="text-ink">{place}</span>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 max-tablet:w-full max-tablet:*:w-full">
          <Button
            variant="primary"
            data-continue-story=""
            className="max-w-full font-semibold"
            onClick={() => start(character.id, name)}
          >
            <span className="truncate">Continue with {name}</span>
          </Button>
          <Link to="/characters" className={buttonVariants({ variant: "quiet" })}>
            Choose another character
          </Link>
        </div>
      </div>
      {dialog}
    </section>
  );
}
