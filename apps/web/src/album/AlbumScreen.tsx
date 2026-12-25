import { type Album, type Picture, pictureLabel } from "@ephemera/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useRef, useState } from "react";
import { EmptyState } from "@/app/EmptyState.tsx";
import { scrollBehavior } from "@/app/reduced-motion.ts";
import { SCROLL_GUTTERS } from "@/app/Screen.tsx";
import { ChatIcon, MoreIcon, SectionsIcon } from "@/components/icons";
import { Illustration } from "@/components/illustration.tsx";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Unfold } from "@/components/ui/disclosure";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { cn } from "@/lib/cn";
import { countOf } from "@/lib/text";
import { isNotFound } from "../api.ts";
import { characterQuery } from "../characters/queries.ts";
import { useStoryPersona } from "../chat/character.ts";
import { useStartChat } from "../chat/StartChat.tsx";
import { toldTo } from "../chat/story-text.ts";
import { whenText } from "../memory/memory.ts";
import { memoryQuery } from "../memory/queries.ts";
import { LEAF_EDGE, PortraitLeaf } from "../portraits/Portrait.tsx";
import { travel } from "../portraits/travel.ts";
import { useSetting } from "../settings/settings.ts";
import { WindowLink } from "../settings/window-link.tsx";
import { DISPLAY_HEADING, STORY_SECTION_HEADING } from "../sheet/fields.ts";
import {
  type BackTarget,
  SHEET_QUERY_OPTIONS,
  SheetHeaderFrame,
  SheetLoading,
  SheetMissing,
  SheetNotice,
  SheetTitleBoundary,
  useLeavingSheet,
  useSheetState,
} from "../sheet/SheetFrame.tsx";
import { AlbumImage } from "./AlbumImage.tsx";
import { AlbumSwitch, NotTurned, useAlbumSwitch } from "./AlbumSwitch.tsx";
import { AlbumViewer } from "./AlbumViewer.tsx";
import { type AlbumPage, albumPages, albumText, dayText, mosaic, roomText } from "./pages.ts";
import { albumQuery, deletePictures, outcomeText } from "./queries.ts";

/*
 * A character's album: the finished pictures of its chats, on pages that
 * follow what the character remembers. Each page sets its words beside its
 * prints, one of them large; a print opens in the viewer and settles back
 * where it lives. Character data only; the open chat survives the visit.
 */

/**
 * The album's column: the words' margin, the gap and the prints, which stay
 * whole in a low window. Box-content, so its padding sits outside the cap.
 */
const FRAME =
  "mx-auto box-content max-w-[calc(16rem+3rem+var(--prints))] px-4 [--prints:min(44rem,75dvh)] tablet:px-6";

/** Beyond this many pages, a menu goes to one directly. */
const PAGES_AT_A_GLANCE = 5;

const HEADING = "album-title";

/** The screen was opened from the chat, or (undefined) from the character's sheet. */
type AlbumFrom = "chat" | undefined;

export function AlbumScreen({ id, from }: { id: string; from?: AlbumFrom }) {
  const character = useQuery({ ...characterQuery(id), ...SHEET_QUERY_OPTIONS });
  const album = useQuery({ ...albumQuery(id), ...SHEET_QUERY_OPTIONS });
  const state = useSheetState(id, album);
  if ((character.isError && character.data === undefined) || state === "error") {
    const gone = isNotFound(character.error) || isNotFound(album.error);
    return (
      <SheetMissing
        back={
          from === "chat" ? { to: "/", label: "Chat" } : { to: "/characters", label: "Characters" }
        }
        noun={gone ? "character" : "album"}
        notFound={gone}
        onRetry={() => {
          void character.refetch();
          void album.refetch();
        }}
      />
    );
  }
  if (state === "loading" || album.data === undefined || character.data === undefined) {
    return <SheetLoading />;
  }
  const { card, portrait } = character.data;
  return (
    <AlbumBook
      key={id}
      id={id}
      name={card.name}
      portrait={portrait}
      album={album.data}
      from={from}
    />
  );
}

/** The print in its place on the page. */
const placeOf = (picture: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-picture="${picture}"]`);

function AlbumBook({
  id,
  name,
  portrait,
  album: { enabled, pictures },
  from,
}: {
  id: string;
  name: string;
  portrait: number | null;
  album: Album;
  from: AlbumFrom;
}) {
  const leaving = useLeavingSheet();
  // Memories name the pages; until they load, or if they cannot, pictures stand under their days.
  const memories = useQuery({ ...memoryQuery(id), ...SHEET_QUERY_OPTIONS }).data?.episodes ?? [];
  const persona = useStoryPersona(id)?.name;
  const [now] = useState(Date.now);
  const [viewing, setViewing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pages = albumPages(pictures, memories);
  const leaves = pages.flatMap((page) => page.pictures.map((picture) => ({ picture, page })));
  // The last picture was deleted in the viewer, which closed with it.
  if (viewing !== null && leaves.length === 0) setViewing(null);
  const back: BackTarget =
    from === "chat" ? { to: "/", label: "Chat" } : { to: "/characters/$id", id, label: name };

  const lift = (picture: string) => travel(placeOf(picture), true, () => setViewing(picture));
  const layBack = (shown: string | null) => {
    const place = shown === null ? null : placeOf(shown);
    // The page turns behind the viewer, so the print settles where it can be seen.
    if (place !== null && !onScreen(place)) {
      place.scrollIntoView({ block: "center", behavior: "instant" });
    }
    travel(place, false, () => setViewing(null));
  };

  return (
    <main className="flex min-w-0 flex-1 flex-col [timeline-scope:--thread]">
      <SheetHeaderFrame
        back={back}
        frame={FRAME}
        gutters={SCROLL_GUTTERS}
        title="Album"
        subtitle={name}
        titleProps={{ tabIndex: -1, "aria-label": "Album" }}
      >
        {pages.length > PAGES_AT_A_GLANCE && (
          <PagesMenu pages={pages} persona={persona} now={now} />
        )}
        {pictures.length > 0 && (
          <AlbumMenu id={id} name={name} pictures={pictures} onFailed={setNotice} />
        )}
      </SheetHeaderFrame>
      <div
        inert={leaving}
        data-skip-target=""
        tabIndex={-1}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto outline-none [scroll-timeline:--thread]",
          SCROLL_GUTTERS,
        )}
      >
        <SheetTitleBoundary />
        <div className={cn(FRAME, "@container/album pt-4 pb-16 tablet:pt-8")}>
          {pictures.length === 0 ? (
            <EmptyAlbum id={id} name={name} on={enabled} />
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-14 @min-[56rem]/album:gap-20">
              <TitlePage id={id} name={name} portrait={portrait} on={enabled}>
                {albumText(pictures, now)}
              </TitlePage>
              {notice !== null && <SheetNotice notice={notice} onDismiss={() => setNotice(null)} />}
              {pages.map((page) => (
                <Page
                  key={page.key}
                  page={page}
                  name={name}
                  persona={persona}
                  now={now}
                  onOpen={lift}
                />
              ))}
              <footer className="grid max-w-help gap-4 border-rush border-t pt-6">
                <AlbumSwitch id={id} name={name} on={enabled} />
                <p className="text-note text-reed">
                  {countOf(pictures.length, "picture")}, {roomText(pictures)}, encrypted on this
                  server with {name}.
                </p>
              </footer>
            </div>
          )}
        </div>
      </div>
      <AlbumViewer
        characterId={id}
        name={name}
        persona={persona}
        leaves={leaves}
        start={viewing}
        onClose={layBack}
        returnTo={(shown) =>
          (shown === null ? null : placeOf(shown)) ?? document.getElementById(HEADING)
        }
      />
    </main>
  );
}

/** Whether a print can be seen whole enough in its page's scroller to travel back to. */
function onScreen(place: HTMLElement): boolean {
  const view = place.closest("[data-skip-target]")?.getBoundingClientRect();
  const { top, bottom } = place.getBoundingClientRect();
  return view !== undefined && top >= view.top - 1 && bottom <= view.bottom + 1;
}

/** The album's first page: whose it is, set as a title page is, and what it holds. */
function TitlePage({
  id,
  name,
  portrait,
  on,
  children,
}: {
  id: string;
  name: string;
  portrait: number | null;
  on: boolean;
  children: string;
}) {
  const { turn, busy, failed } = useAlbumSwitch(id);
  return (
    <header className="grid grid-cols-[auto_minmax(0,1fr)] items-end gap-x-5">
      <PortraitLeaf
        id={id}
        name={name}
        version={portrait}
        className="w-16 shadow-leaf tablet:w-20"
      />
      <div className="grid gap-1 pb-1">
        <h2
          id={HEADING}
          tabIndex={-1}
          data-sheet-heading=""
          className={cn(DISPLAY_HEADING, "flex items-center gap-4 outline-none")}
        >
          <span className="min-w-0 text-balance [overflow-wrap:anywhere]">{name}</span>
          <span aria-hidden="true" className="mt-1 h-px min-w-6 flex-1 bg-rush" />
        </h2>
        <p className="text-reed text-ui">{children}</p>
      </div>
      <Unfold show={!on} className="col-span-full">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-5">
          <p className="text-pretty text-ink text-ui">
            The album is off: new pictures leave with their chat.
          </p>
          <Button variant="outline" disabled={busy} onClick={() => void turn(true)}>
            Turn on
          </Button>
          {failed && <NotTurned on={on} outcome={failed} />}
        </div>
      </Unfold>
    </header>
  );
}

/** What a page is called: its memory's title, else its day. */
const pageTitle = (page: AlbumPage, persona: string | undefined, now: number): string =>
  page.memory === null ? dayText(page.at, now) : toldTo(page.memory.title, persona);

/** Where the menu of pages goes: the page's heading. */
const headingOf = (page: AlbumPage) => `album-page-${page.key}`;

/**
 * One page. On a wide album its words stand in the margin and stay while its
 * prints scroll; a single print is as large as a lead. Narrower, the words
 * stand above. Column gaps are two thirds of the
 * row gaps, so a print of two rows keeps the 2:3 of the ones beside it.
 */
function Page({
  page,
  name,
  persona,
  now,
  onOpen,
}: {
  page: AlbumPage;
  name: string;
  persona: string | undefined;
  now: number;
  onOpen: (picture: string) => void;
}) {
  const { memory, pictures } = page;
  const alone = pictures.length === 1;
  const places = mosaic(pictures.length);
  return (
    <section
      aria-labelledby={headingOf(page)}
      className="grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-5 @min-[56rem]/album:grid-cols-[16rem_minmax(0,1fr)]"
    >
      <div className="grid max-w-measure content-start gap-2 self-start @min-[56rem]/album:sticky @min-[56rem]/album:top-8">
        <h3
          id={headingOf(page)}
          tabIndex={-1}
          className={cn(
            STORY_SECTION_HEADING,
            "scroll-mt-8 text-balance [overflow-wrap:anywhere] tablet:text-band",
          )}
        >
          {pageTitle(page, persona, now)}
        </h3>
        {memory !== null && (
          <>
            <p className="text-note text-reed first-letter:uppercase">{whenText(page.at, now)}</p>
            <p className="line-clamp-8 whitespace-pre-line text-pretty font-story text-narration text-turn max-tablet:line-clamp-3">
              {toldTo(memory.summary, persona)}
            </p>
          </>
        )}
      </div>
      <ul
        className={cn(
          "grid gap-x-3 gap-y-4.5",
          alone
            ? "grid-cols-1 tablet:max-w-[calc(var(--prints)*2/3)]"
            : "max-w-(--prints) grid-cols-2 @min-[30rem]/album:grid-cols-12",
        )}
      >
        {pictures.map((picture, index) => (
          <Print
            key={picture.id}
            picture={picture}
            name={name}
            day={dayText(picture.createdAt, now)}
            onOpen={onOpen}
            className={cn(
              // In two columns an odd page opens on a print across both.
              !alone && pictures.length % 2 === 1 && index === 0 && "col-span-2",
              !alone &&
                "@min-[30rem]/album:col-span-(--columns) @min-[30rem]/album:row-span-(--rows)",
            )}
            style={
              {
                "--columns": places[index]?.columns,
                "--rows": places[index]?.rows,
              } as CSSProperties
            }
          />
        ))}
      </ul>
    </section>
  );
}

/** A print on its page, whole-tile button; what the owner wrote on it stands on a label at its foot. */
function Print({
  picture,
  name,
  day,
  onOpen,
  className,
  style,
}: {
  picture: Picture;
  name: string;
  day: string;
  onOpen: (picture: string) => void;
  className: string;
  style: CSSProperties;
}) {
  const label = `${picture.caption || pictureLabel(picture, name)}, ${day}`;
  return (
    <li className={cn("min-w-0", className)} style={style}>
      <button
        type="button"
        data-picture={picture.id}
        data-portrait-travel=""
        aria-label={`${label}: show larger`}
        aria-haspopup="dialog"
        onClick={() => onOpen(picture.id)}
        className={cn(
          "relative isolate block aspect-[2/3] w-full cursor-zoom-in overflow-hidden rounded-lg bg-surface-hover shadow-leaf outline-offset-4 transition-[filter] duration-(--duration-tint) ease-fade hover:brightness-[1.04] active:brightness-95",
          LEAF_EDGE,
        )}
      >
        <AlbumImage picture={picture} size="fit" />
        {picture.caption !== "" && (
          <span
            aria-hidden="true"
            className="absolute bottom-2 left-2 max-w-[calc(100%-1rem)] truncate rounded-sm bg-canvas px-2 py-1 font-story text-ink text-meta shadow-leaf"
          >
            {picture.caption}
          </span>
        )}
      </button>
    </li>
  );
}

/** A long album's pages by name, as Memory's Sections: choosing one goes to its heading. */
function PagesMenu({
  pages,
  persona,
  now,
}: {
  pages: readonly AlbumPage[];
  persona: string | undefined;
  now: number;
}) {
  const chosen = useRef<string | null>(null);
  return (
    <Menu>
      <MenuTrigger render={<Button className="px-2 touch:px-2" />}>
        <SectionsIcon size={16} />
        Pages
      </MenuTrigger>
      <MenuContent
        label="Pages"
        finalFocus={() => {
          const heading = chosen.current === null ? null : document.getElementById(chosen.current);
          chosen.current = null;
          if (heading === null) return true;
          heading.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
          heading.focus({ preventScroll: true });
          return false;
        }}
      >
        {pages.map((page) => (
          <MenuItem
            key={page.key}
            onClick={() => {
              chosen.current = headingOf(page);
            }}
          >
            <span className="max-w-72 flex-1 truncate">{pageTitle(page, persona, now)}</span>
            <span aria-hidden="true" className="text-meta text-reed tabular-nums">
              {page.pictures.length}
            </span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

/** Delete all pictures, behind a confirmation that says how many go: those, and none kept since. */
function AlbumMenu({
  id,
  name,
  pictures,
  onFailed,
}: {
  id: string;
  name: string;
  pictures: readonly Picture[];
  onFailed: (notice: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [named, setNamed] = useState<readonly string[]>([]);
  const clear = async () => {
    onFailed(null);
    const outcome = await deletePictures(queryClient, id, named);
    if (outcome !== "done") return onFailed(outcomeText(outcome, "Not deleted. Try again."));
    // The menu left with the pictures: the empty album's title takes the focus.
    requestAnimationFrame(() => document.getElementById(HEADING)?.focus());
  };
  return (
    <>
      <Menu>
        <MenuTrigger render={<Button size="icon" aria-label="Album actions" />}>
          <MoreIcon />
        </MenuTrigger>
        <MenuContent label="Album actions">
          <MenuItem
            danger
            onClick={() => {
              setNamed(pictures.map((picture) => picture.id));
              setConfirm(true);
            }}
          >
            Delete all pictures
          </MenuItem>
        </MenuContent>
      </Menu>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Delete every picture of ${name}?`}
        description={`${countOf(named.length, "picture")} and their captions are deleted for good. Memories stay, and so do the character's portrait and the pictures in the open chat.`}
        confirm="Delete all pictures"
        cancel="Keep them"
        onConfirm={() => void clear()}
      />
    </>
  );
}

/** Nothing kept yet: what will be, and the way to the first picture. */
function EmptyAlbum({ id, name, on }: { id: string; name: string; on: boolean }) {
  const painting = useSetting((settings) => settings.comfyuiBaseUrl !== "");
  const { turn, busy, failed } = useAlbumSwitch(id);
  const { start, dialog } = useStartChat();
  return (
    <>
      <EmptyState
        title={
          <span id={HEADING} tabIndex={-1} className="outline-none">
            No pictures yet
          </span>
        }
        art={{ role: "spot", image: <Illustration name="empty-album" /> }}
        actions={
          !on ? (
            <Button variant="primary" disabled={busy} onClick={() => void turn(true)}>
              Turn on
            </Button>
          ) : painting ? (
            <Button variant="primary" onClick={() => start(id, name)}>
              <ChatIcon size={16} />
              Chat with {name}
            </Button>
          ) : (
            <WindowLink
              model={null}
              section="pictures"
              className={buttonVariants({ variant: "primary" })}
            >
              Set up pictures
            </WindowLink>
          )
        }
      >
        <p>
          {on
            ? `Pictures painted in chats with ${name} are kept here, even after the chat ends.`
            : "The album is off: pictures leave with the chat they were painted in."}
        </p>
        {on && !painting && (
          <p className="mt-2">Painting needs a picture server, which Settings connects.</p>
        )}
      </EmptyState>
      {failed && <NotTurned on={on} outcome={failed} />}
      {dialog}
    </>
  );
}
