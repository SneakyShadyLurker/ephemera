import {
  cardHasFigures,
  type FigureUserOverrides,
  figureAgeConflict,
  figureAppearanceHash,
  figureCardAppearance,
  figureModelOf,
  mergeUserOverrides,
  profileToFigureSpec,
  resolveFigureSubject,
  sha256Hex,
} from "@ephemera/core";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { castSheetQuery } from "../cast/queries.ts";
import { characterQuery } from "../characters/queries.ts";
import { currentRegister } from "../chat/cast-slice.ts";
import { useChat } from "../chat/session.ts";
import { useSetting } from "../settings/settings.ts";
import { SHEET_QUERY_OPTIONS } from "../sheet/SheetFrame.tsx";
import { applyPortraitFace, type Sitter } from "./match.ts";
import { chatFigureStatus, currentFigures, type FigurePerson, figurePeople } from "./people.ts";
import { figureProfileQuery } from "./queries.ts";

export interface FigurePreview {
  person: FigurePerson;
  patch: FigureUserOverrides;
}

export type RefitFigure = (person: FigurePerson, patch: FigureUserOverrides) => FigurePerson;

/**
 * What is saved of a card's figures, and who they are now: the card, its cast
 * sheet and the profile, the people these give, and those people with the
 * notebook's and the open chat's changes (`projected`). It only reads; the
 * figure's page asks for a reading (FigureScreen). `id` null reads nothing.
 * `refetchOnMount` is for a screen whose route does not renew what another
 * screen changed.
 */
export function useFigureReading(
  id: string | null,
  {
    refetchOnMount = false,
    preview,
  }: { refetchOnMount?: boolean; preview?: FigurePreview | null } = {},
) {
  const options = { ...SHEET_QUERY_OPTIONS, refetchOnMount };
  const saved = { ...options, enabled: id !== null };
  const character = useQuery({ ...characterQuery(id ?? ""), ...saved });
  const cast = useQuery({ ...castSheetQuery(id ?? ""), ...saved });
  const entries = cast.data?.sheet?.entries;
  const excluded = useMemo(
    () => entries?.filter((entry) => figureAgeConflict(entry) !== undefined) ?? [],
    [entries],
  );
  // Saved edits belong to individuals, even when only part of a group
  // is visible. Only a fresh model reading needs the complete cast.
  const hasFigures = cast.data?.current === true && (entries?.length ?? 0) > excluded.length;
  const profile = useQuery({
    ...figureProfileQuery(id ?? ""),
    ...options,
    enabled: hasFigures,
  });
  const card = character.data?.card;
  const appearance = useMemo(
    () => (card && entries ? figureCardAppearance(card, entries) : ""),
    [card, entries],
  );
  const clientAppearanceHash = useMemo(
    () =>
      hasFigures && card !== undefined && entries !== undefined
        ? figureAppearanceHash(entries, card.tags, appearance)
        : null,
    [card, entries, hasFigures, appearance],
  );
  const people = useMemo(
    () => (profile.isPending ? [] : figurePeople(cast.data, profile.data, card?.tags, appearance)),
    [cast.data, profile.data, profile.isPending, card?.tags, appearance],
  );
  const selected = useSetting((settings) => id !== null && settings.characterId === id);
  const sheet = cast.data?.sheet;
  const bound = useChat((state) => (selected ? state.cast.sheet : null));
  const register = useChat((state) => (bound ? currentRegister(state) : null));
  const corrections = useChat((state) => (bound ? state.cast.corrections : null));
  const memory =
    profile.data?.appearanceHash === clientAppearanceHash ? profile.data?.memory : undefined;
  // Pending presets in the editor and the 3D preview must resolve from
  // the same card reading, before any portrait or story changes.
  const refit = useCallback<RefitFigure>(
    (person, patch) => {
      const entry = entries?.find((item) => item.id === person.id);
      if (!entry) return person;
      const prior = person.profileSubject;
      const subject = resolveFigureSubject({
        entry,
        prior,
        appearance,
        extracted: prior?.extracted,
        newSeed: () => person.spec.seed,
        overrides: mergeUserOverrides(prior?.overrides, patch),
      });
      const spec = {
        ...profileToFigureSpec(subject, entry.anchor.hair),
        statedAdult: person.spec.statedAdult === true,
      };
      return { ...person, spec, profileSubject: subject, specKey: sha256Hex(JSON.stringify(spec)) };
    },
    [entries, appearance],
  );

  const projected = useMemo(() => {
    if (!sheet) return;
    const staged =
      preview && people.includes(preview.person) ? refit(preview.person, preview.patch) : undefined;
    const views = currentFigures(
      staged ? people.map((person) => (person.id === staged?.id ? staged : person)) : people,
      sheet,
      memory,
      bound && register && corrections ? { sheet: bound, register, corrections } : undefined,
    );
    if (staged && !views.has(staged.id)) views.set(staged.id, staged);
    return views;
  }, [people, preview, refit, sheet, memory, bound, register, corrections]);
  return {
    character,
    cast,
    profile,
    card,
    entries,
    excluded,
    hasFigures,
    clientAppearanceHash,
    people,
    refit,
    projected,
  };
}

/** What a chat can show of its character in 3D. */
export type ChatFigures =
  | { status: "reading" }
  /** Drawn from the saved profile, as the figure's page last left them. */
  | { status: "ready"; sitters: readonly Sitter[] }
  /** The card may have a figure: its page reads the card and saves the measurements. */
  | { status: "unread" }
  /** Nobody to draw: a scenario, or somebody on the card without a confirmed adult age. */
  | { status: "none" };

/**
 * The figures of the card `id` for a chat, from what is saved alone: the chat
 * never asks a model for a reading, which costs tokens, nor shows a body the
 * figure's page would still withhold.
 */
export function useChatFigures(id: string | null): ChatFigures {
  const reading = useFigureReading(id, { refetchOnMount: true });
  const { character, cast, profile, card, entries, excluded, people, projected } = reading;
  const model = useSetting(figureModelOf);
  const sitters = useMemo(
    () =>
      people.map((person) =>
        applyPortraitFace(projected?.get(person.id) ?? person, person.profileSubject?.portraitFace),
      ),
    [people, projected],
  );
  // A failed first read leaves the portrait; a failed refresh leaves what is shown.
  const lost = [character, cast, profile].some((read) => read.isError && read.data === undefined);
  if (id === null || lost) return { status: "none" };
  if (card === undefined || cast.data === undefined) return { status: "reading" };
  if (!cardHasFigures(card.tags)) return { status: "none" };
  if (!cast.data.current) return { status: "unread" };
  // Without a sheet, or with nobody an adult, there is no profile to wait for.
  if (!reading.hasFigures) return { status: "none" };
  if (profile.data === undefined) return { status: "reading" };
  if (profile.data.ageConflictRevision !== undefined) return { status: "none" };
  const current =
    profile.data.current && profile.data.appearanceHash === reading.clientAppearanceHash;
  if (!current && profile.isFetching) return { status: "reading" };
  const status = chatFigureStatus({
    cast: entries?.length ?? 0,
    conflicting: excluded.length,
    confirmed: people.length,
    current,
    readable: model !== null && card.description.trim() !== "",
  });
  return status === "ready" ? { status, sitters } : { status };
}
