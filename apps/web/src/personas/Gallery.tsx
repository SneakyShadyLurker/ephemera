import type { PersonaSummary } from "@ephemera/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { HeaderAction, ListLoadFailed, PortraitTile } from "@/app/Browse.tsx";
import { EmptyState } from "@/app/EmptyState.tsx";
import { KeptScroll } from "@/app/KeptScroll.tsx";
import {
  BROWSE_BODY,
  BROWSE_FRAME,
  BROWSE_GRID,
  PAGE_FRAME,
  SCROLL_GUTTERS,
  ScreenHeader,
} from "@/app/Screen.tsx";
import { PlusIcon } from "@/components/icons";
import { Illustration } from "@/components/illustration.tsx";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { andList } from "@/lib/text";
import { charactersQuery } from "../characters/queries.ts";
import { useSetting, useUpdateSettings } from "../settings/settings.ts";
import { personasQuery } from "./queries.ts";

/**
 * The persona last opened, whose tile carries the portrait morph to and from
 * its sheet. A store, so setting it re-renders the tile before the route's
 * view transition captures it, as the character gallery does.
 */
const openedPersona = createStore<string | null>()(() => null);
export const setOpenedPersona = (id: string | null) => openedPersona.setState(id, true);

/** "Mara Voss", "Mara Voss and Wren", "Mara Voss, Wren and Tobias Hale". */
export function PersonasScreen() {
  const navigate = useNavigate();
  const personas = useQuery(personasQuery);
  const list = personas.data ?? [];
  const empty = personas.isSuccess && list.length === 0;
  const defaultPersonaId = useSetting((settings) => settings.defaultPersonaId);
  const defaultPersona = list.find((persona) => persona.id === defaultPersonaId);
  // The header sits on what the body shows: the cast and an empty list share one frame.
  const frame = personas.isError ? PAGE_FRAME : BROWSE_FRAME;
  const newPersona = () => void navigate({ to: "/personas/$id", params: { id: "new" } });

  return (
    <main className="flex min-w-0 flex-1 flex-col [timeline-scope:--thread]">
      <ScreenHeader
        collection
        frame={frame}
        gutters={SCROLL_GUTTERS}
        title={
          <span className="flex items-baseline gap-2">
            Personas
            {list.length > 0 && (
              <span className="self-center rounded-full bg-surface-selected px-2 py-0.5 font-sans font-medium text-meta text-reed tabular-nums">
                {list.length}
              </span>
            )}
          </span>
        }
      >
        <HeaderAction
          label="New persona"
          variant={empty ? "quiet" : "primary"}
          text="New"
          labelledOnPhone
          icon={PlusIcon}
          onClick={newPersona}
        />
      </ScreenHeader>
      <div
        data-skip-target=""
        tabIndex={-1}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto outline-none [scroll-timeline:--thread]",
          SCROLL_GUTTERS,
        )}
      >
        <KeptScroll id="personas" ready={personas.data !== undefined && !personas.isError} />
        {personas.isError ? (
          <ListLoadFailed what="Personas" onRetry={() => void personas.refetch()} />
        ) : empty ? (
          <EmptyPersonas onNew={newPersona} />
        ) : (
          // A container, so the cards' minimum grows with the space (`cqi`).
          <div className={cn(BROWSE_BODY, BROWSE_FRAME)}>
            <p className="max-w-measure text-pretty text-note text-reed">
              New chats write as {defaultPersona?.name ?? "You"}, unless the character goes with
              another persona.
            </p>
            <Cast list={list} />
          </div>
        )}
      </div>
    </main>
  );
}

function Cast({ list }: { list: PersonaSummary[] }) {
  const defaultPersonaId = useSetting((settings) => settings.defaultPersonaId);
  const updateSettings = useUpdateSettings();
  const opened = useStore(openedPersona);
  const characters = useQuery(charactersQuery);
  const nameOf = (id: string) => characters.data?.find((character) => character.id === id)?.name;
  return (
    <ul aria-label="Personas" className={BROWSE_GRID}>
      {list.map((persona) => {
        const isDefault = persona.id === defaultPersonaId;
        const bound = persona.characterIds.map(nameOf).filter((name) => name !== undefined);
        return (
          <li key={persona.id} data-persona={persona.id}>
            <PortraitTile
              owner="personas"
              id={persona.id}
              name={persona.name}
              version={persona.portrait}
              transition={opened === persona.id}
              onOpen={() => setOpenedPersona(persona.id)}
              actionsBelow
              actions={
                !isDefault && (
                  <Button
                    variant="link"
                    size="text"
                    onClick={() => {
                      updateSettings({ defaultPersonaId: persona.id });
                      // Becoming the default removes this action; return focus to its card.
                      requestAnimationFrame(() =>
                        document
                          .querySelector<HTMLElement>(`[data-persona="${persona.id}"] a`)
                          ?.focus(),
                      );
                    }}
                  >
                    Make default
                  </Button>
                )
              }
              caption={
                isDefault || bound.length > 0 ? (
                  <>
                    {isDefault && <span className="block font-sans text-reed">Default</span>}
                    {bound.length > 0 && `With ${andList(bound)}`}
                  </>
                ) : null
              }
            />
          </li>
        );
      })}
    </ul>
  );
}

function EmptyPersonas({ onNew }: { onNew: () => void }) {
  return (
    <EmptyState
      className={BROWSE_FRAME}
      title="No personas yet"
      art={{ role: "spot", image: <Illustration name="empty-personas" /> }}
      actions={
        <Button variant="primary" onClick={onNew}>
          <PlusIcon size={16} />
          New persona
        </Button>
      }
    >
      Who you are in the story: a name, a portrait and a description. Until you make one, your lines
      are cued as You.
    </EmptyState>
  );
}
