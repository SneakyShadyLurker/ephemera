import type { StoredEpisode } from "@ephemera/core";
import { useId, useState } from "react";
import { EmptyState } from "@/app/EmptyState.tsx";
import { Illustration } from "@/components/illustration.tsx";
import { Button } from "@/components/ui/button";
import { DisclosureChevron, Unfold } from "@/components/ui/disclosure";
import { ROW_META, rowLayout } from "@/components/ui/row-layout";
import { cn } from "@/lib/cn";
import { countOf } from "@/lib/text";
import type { OpenEpisode } from "./EpisodeEditor.tsx";
import { type BookRow, bookRows } from "./memory.ts";

/** Said where the book is empty: memories come by themselves. */
export const NOTHING_REMEMBERED = {
  title: "Nothing remembered yet",
  direction: "Memories arrive as the story grows.",
} as const;

/**
 * What a row says under its summary: how much of the story it holds. A
 * chapter counts the memories it gathers directly, as its disclosure does.
 */
function metaText(episode: StoredEpisode, members: number): string {
  const turns = countOf(episode.turns, "turn");
  const size =
    episode.kind === "chapter"
      ? `A chapter of ${countOf(members, "memory", "memories")}, ${turns}`
      : turns;
  return episode.pinned ? `${size}, always in the prompt.` : `${size}.`;
}

/**
 * The memories, newest first: each its title, its summary and its cues;
 * a chapter folds the memories it gathers under a disclosure, a chapter
 * among them with its own. A row opens its editor, which the screen owns.
 */
export function EpisodeList({
  episodes,
  onOpen,
}: {
  episodes: StoredEpisode[];
  onOpen: OpenEpisode;
}) {
  const rows = bookRows(episodes);
  if (rows.length === 0) {
    return (
      <EmptyState
        level={3}
        title={NOTHING_REMEMBERED.title}
        art={{ role: "spot", image: <Illustration name="empty-memory" /> }}
        className="pt-1 pb-0 tablet:pt-3.5"
      >
        {NOTHING_REMEMBERED.direction}
      </EmptyState>
    );
  }
  return (
    // One column at the screen's width: no title, summary or cue widens it.
    <ol aria-label="Memories" data-memory-list="" className="grid grid-cols-[minmax(0,1fr)]">
      {rows.map((row) => (
        <li key={row.episode.id} className="border-rush border-t first:border-t-0">
          <BookEntry row={row} onOpen={onOpen} />
        </li>
      ))}
    </ol>
  );
}

/**
 * One row and, for a chapter, the rows it gathers under their disclosure,
 * indented a step per level; on phones a level below the first steps in
 * by its rule alone, so a deep chapter keeps its width. The rows unfold on
 * the spring and fold away again.
 */
function BookEntry({
  row,
  onOpen,
  depth = 0,
}: {
  row: BookRow;
  onOpen: OpenEpisode;
  depth?: number;
}) {
  const { episode, members } = row;
  const [open, setOpen] = useState(false);
  const membersId = useId();
  const count = members.length;
  return (
    <>
      <EpisodeRow episode={episode} members={count} onOpen={onOpen} />
      {count > 0 && (
        <div className="pb-3">
          <Button
            size="text"
            aria-expanded={open}
            aria-controls={membersId}
            onClick={() => setOpen((current) => !current)}
            className="-ml-2 gap-1 font-normal"
          >
            <DisclosureChevron />
            {open
              ? "Hide the memories it gathers"
              : `Show the ${countOf(count, "memory", "memories")} it gathers`}
          </Button>
          <Unfold show={open} id={membersId}>
            <ol
              className={cn(
                "mt-1 grid grid-cols-[minmax(0,1fr)] border-dusk-line/50 border-l",
                depth < 1 ? "ml-3 pl-4" : "ml-3 pl-4 max-tablet:ml-0 max-tablet:pl-3",
              )}
            >
              {members.map((member) => (
                <li key={member.episode.id}>
                  <BookEntry row={member} onOpen={onOpen} depth={depth + 1} />
                </li>
              ))}
            </ol>
          </Unfold>
        </div>
      )}
    </>
  );
}

function EpisodeRow({
  episode,
  members,
  onOpen,
}: {
  episode: StoredEpisode;
  members: number;
  onOpen: OpenEpisode;
}) {
  return (
    <button
      type="button"
      data-episode={episode.id}
      onClick={() => onOpen(episode.id, members)}
      className={cn(
        rowLayout("entry"),
        "press -mx-3 w-[calc(100%+1.5rem)] grid-cols-[minmax(0,1fr)] [overflow-wrap:anywhere]",
      )}
    >
      <span className="font-semibold font-story text-ink text-name">{episode.title}</span>
      <span className="line-clamp-4 whitespace-pre-line font-story text-narration text-turn">
        {episode.summary}
      </span>
      <span className={cn(ROW_META, "mt-1 gap-x-1.5")}>
        {episode.cues.map((cue, at) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: a model may repeat a cue; the list never reorders.
            key={`${at}:${cue}`}
            // The row's one column holds it: a long cue truncates at the row's width instead of widening it.
            className="min-w-0 max-w-full truncate rounded-full bg-surface-selected px-2 py-0.5 text-meta text-reed"
          >
            {cue}
          </span>
        ))}
        <span className="text-meta text-reed">{metaText(episode, members)}</span>
      </span>
    </button>
  );
}
