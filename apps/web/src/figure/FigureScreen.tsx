import { cardHasFigures } from "@ephemera/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useCallback, useState } from "react";
import { EmptyState } from "@/app/EmptyState.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { isNotFound } from "../api.ts";
import { ReadFailure } from "../cast/CastSection.tsx";
import { castSheetQuery } from "../cast/queries.ts";
import { readCastSheet } from "../cast/read.ts";
import { characterQuery } from "../characters/queries.ts";
import { currentSettings } from "../settings/settings.ts";
import { HELP } from "../sheet/fields.ts";
import {
  type BackTarget,
  SHEET_QUERY_OPTIONS,
  SheetHeaderFrame,
  SheetLoading,
  SheetMissing,
  useLeavingSheet,
  useSheetState,
} from "../sheet/SheetFrame.tsx";
import { FigureFacts, type Girths } from "./FigureFacts.tsx";
import { FigurePlate } from "./FigurePlate.tsx";
import { type FigurePerson, figurePeople, sittersOf } from "./people.ts";

/*
 * A card's people as lifelike figures. Everything comes from the cast sheet
 * the card was read into; the bodies are calculated here in the tab and kept
 * nowhere. The open chat survives the visit.
 */

const FRAME = "mx-auto box-content max-w-[110rem] px-4 tablet:px-6";
/** Shows everyone at once. */
const TOGETHER = "together";

/** The screen was opened from the chat, or (undefined) from the character's sheet. */
type FigureFrom = "chat" | undefined;

export function FigureScreen({ id, from }: { id: string; from?: FigureFrom }) {
  const character = useQuery({ ...characterQuery(id), ...SHEET_QUERY_OPTIONS });
  const cast = useQuery({ ...castSheetQuery(id), ...SHEET_QUERY_OPTIONS });
  const state = useSheetState(id, cast);
  if ((character.isError && character.data === undefined) || state === "error") {
    const gone = isNotFound(character.error) || isNotFound(cast.error);
    return (
      <SheetMissing
        back={
          from === "chat" ? { to: "/", label: "Chat" } : { to: "/characters", label: "Characters" }
        }
        noun={gone ? "character" : "figure"}
        notFound={gone}
        onRetry={() => {
          void character.refetch();
          void cast.refetch();
        }}
      />
    );
  }
  if (state === "loading" || cast.data === undefined || character.data === undefined) {
    return <SheetLoading />;
  }
  const { card } = character.data;
  const people = figurePeople(cast.data);
  const back: BackTarget =
    from === "chat" ? { to: "/", label: "Chat" } : { to: "/characters/$id", id, label: card.name };
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <SheetHeaderFrame
        back={back}
        frame={FRAME}
        title="Figure"
        subtitle={card.name}
        titleProps={{ tabIndex: -1, "aria-label": "Figure" }}
      />
      {!cardHasFigures(card.tags) ? (
        <Without id={id} title="A scenario has no figure">
          It sets a world and leaves its people to play. Subject and Multiple Subjects cards have
          figures.
        </Without>
      ) : cast.data.sheet === null || !cast.data.current || people.length === 0 ? (
        <Unread
          id={id}
          name={card.name}
          why={cast.data.sheet === null ? "never" : cast.data.current ? "nobody" : "changed"}
        />
      ) : sittersOf(people).length === 0 ? (
        <Without id={id} title="No figure to show">
          {people.map((person) => (
            <FigureFacts key={person.id} person={person} girths={undefined} heading />
          ))}
        </Without>
      ) : (
        // A new reading is another set of people: nothing of the last one stays.
        <Sitting key={`${id} ${cast.data.sheet.revision}`} people={people} />
      )}
    </main>
  );
}

/** What stands in for a figure, in a scroller of its own: a group can fill more than a low window. */
function Instead({
  title,
  actions,
  children,
}: {
  title: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className={FRAME}>
        <EmptyState title={title} skipTarget actions={actions}>
          {children}
        </EmptyState>
      </div>
    </div>
  );
}

/** A card with nobody to draw: why, and the way to the card. */
function Without({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <Instead
      title={title}
      actions={
        <Link
          to="/characters/$id"
          params={{ id }}
          className={buttonVariants({ variant: "outline" })}
        >
          Open the card
        </Link>
      }
    >
      <div className="grid gap-4">{children}</div>
    </Instead>
  );
}

/** Why there is no record to build from: none was read, the card moved past it, or it names nobody. */
type NoRecord = "never" | "changed" | "nobody";
const NO_RECORD: Record<NoRecord, { title: string; action: string }> = {
  never: { title: "Read the card first", action: "Read the card" },
  changed: { title: "The card changed since it was read", action: "Read the card again" },
  nobody: { title: "The card names nobody to draw", action: "Read the card again" },
};

/**
 * Offers to read the card, with the settings as they are at the click. A
 * record the card has moved past draws nobody: its people may be older,
 * younger or other ones by now.
 */
function Unread({ id, name, why }: { id: string; name: string; why: NoRecord }) {
  const queryClient = useQueryClient();
  const read = useMutation({
    mutationFn: () => readCastSheet(queryClient, id, currentSettings(), why !== "never"),
  });
  const { title, action } = NO_RECORD[why];
  return (
    <Instead
      title={title}
      actions={
        <Button variant="outline" disabled={read.isPending} onClick={() => read.mutate()}>
          {read.isPending ? "Reading the card" : action}
        </Button>
      }
    >
      <div className="grid gap-3">
        <p>
          A figure is built from the record the cast model reads from {name}: age, height, weight,
          build and looks.
        </p>
        {read.data != null && !read.isPending && <ReadFailure reason={read.data} />}
      </div>
    </Instead>
  );
}

function Sitting({ people }: { people: readonly FigurePerson[] }) {
  const leaving = useLeavingSheet();
  const sitters = sittersOf(people);
  const [chosen, setChosen] = useState<string>(TOGETHER);
  const [girths, setGirths] = useState<Readonly<Record<string, Girths>>>({});
  const onBuilt = useCallback((sitter: string, measured: Girths) => {
    setGirths((known) =>
      known[sitter]?.waist === measured.waist && known[sitter].hips === measured.hips
        ? known
        : { ...known, [sitter]: measured },
    );
  }, []);
  const alone = sitters.filter((sitter) => sitter.id === chosen);
  const shown = alone.length > 0 ? alone : sitters;
  const listed = alone.length > 0 ? people.filter((person) => person.id === chosen) : people;
  const label =
    shown.length === 1
      ? `Figure of ${shown[0]?.name ?? ""}, standing`
      : `Figures of ${new Intl.ListFormat("en-GB").format(shown.map(({ name }) => name))}, standing side by side`;
  return (
    <div
      inert={leaving}
      data-skip-target=""
      tabIndex={-1}
      className="min-h-0 flex-1 overflow-y-auto outline-none"
    >
      <div
        className={`${FRAME} grid grid-cols-[minmax(0,1fr)] gap-5 pt-4 pb-6 desktop:h-[calc(100%-3rem)] desktop:grid-rows-[minmax(0,1fr)] desktop:grid-cols-[minmax(0,1fr)_20rem] desktop:gap-8 desktop:pt-6`}
      >
        <FigurePlate
          sitters={shown}
          label={label}
          onBuilt={onBuilt}
          className="h-[max(24rem,68dvh)] desktop:h-auto"
        />
        <aside className="grid min-h-0 content-start gap-5 desktop:overflow-y-auto desktop:pr-1">
          {sitters.length > 1 && (
            <ToggleGroup
              aria-label="Who is shown"
              value={[chosen]}
              onValueChange={(value) => setChosen(value[0] ?? TOGETHER)}
              className="flex w-fit max-w-full flex-wrap"
            >
              <ToggleGroupItem value={TOGETHER} labelled>
                Together
              </ToggleGroupItem>
              {sitters.map((sitter) => (
                <ToggleGroupItem key={sitter.id} value={sitter.id} labelled>
                  <span className="max-w-40 truncate">{sitter.name}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
          {listed.map((person) => (
            <FigureFacts
              key={person.id}
              person={person}
              girths={girths[person.id]}
              heading={people.length > 1}
            />
          ))}
          <p className={HELP}>
            What the card leaves open is typical for the rest. Clothes, tattoos and scars are not
            drawn: everyone wears the same training clothes.
          </p>
        </aside>
      </div>
    </div>
  );
}
