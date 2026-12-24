import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { Illustration } from "@/components/illustration.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { charactersQuery } from "../characters/queries.ts";
import { memoryQuery } from "../memory/queries.ts";
import { Portrait } from "../portraits/Portrait.tsx";
import { useSetting } from "../settings/settings.ts";
import { useChatPersona } from "./character.ts";
import { useStartChat } from "./StartChat.tsx";
import { useChat } from "./session.ts";
import { openingPlace, toldTo } from "./story-text.ts";

/**
 * The start page after a chat was remembered and cleared: the story rests,
 * under the memory its ending became, with the way back into it. It holds
 * until the next chat starts. Null when no story rests, or its character is
 * gone, which leaves the plain start page.
 */
export function useRestingStory() {
  const rest = useChat((state) => state.rest);
  const { data: character } = useQuery({
    ...charactersQuery,
    enabled: rest !== null,
    select: (list) => list.find((one) => one.id === rest?.characterId),
  });
  return rest === null || character === undefined ? null : { rest, character };
}

export function StoryRest({ story }: { story: NonNullable<ReturnType<typeof useRestingStory>> }) {
  const { rest, character } = story;
  const { name, portrait } = character;
  const persona = useChatPersona()?.name;
  const opens = useSetting((settings) => settings.memoryOpening);
  const memory = useQuery(memoryQuery(rest.characterId));
  const { start, dialog } = useStartChat();
  const heading = useId();
  const place = opens ? toldTo(openingPlace(memory.data?.state?.opening ?? ""), persona) : "";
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
            {toldTo(rest.title, persona)}
          </p>
          <p className="wrap-break-word line-clamp-6 text-narration text-turn">
            {toldTo(rest.summary, persona)}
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
