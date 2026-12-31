import { Collapsible } from "@base-ui/react/collapsible";
import {
  Component,
  type CSSProperties,
  lazy,
  type ReactNode,
  type RefObject,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import { HeaderAction } from "@/app/Browse.tsx";
import { useFormFactor } from "@/app/form-factor.ts";
import { SCROLL_GUTTERS, ScreenHeader } from "@/app/Screen.tsx";
import { useScheme } from "@/app/theme.tsx";
import { UpdateDock } from "@/app/UpdateFloat.tsx";
import {
  markInspectorUnavailable,
  overlayIntent,
  overlayOwnsKeys,
  setEventsOpen,
  toggleSession,
  useUi,
} from "@/app/ui.ts";
import {
  AlbumIcon,
  ClearIcon,
  EventsIcon,
  InspectIcon,
  MoreIcon,
  PlusIcon,
  SceneIcon,
  SessionIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLinkItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { ChatAlbumLink, useKeptCount } from "../album/AlbumLink.tsx";
import { api, useModelInfo } from "../api.ts";
import { FigureMenuItem } from "../figure/FigureLink.tsx";
import { OpenEpisodeContext, useEpisodeEditor } from "../memory/EpisodeEditor.tsx";
import { applyAtmosphere, useAtmosphere } from "../portraits/atmosphere.ts";
import { useSetting } from "../settings/settings.ts";
import { SignInDock } from "../signin/SignInSlots.tsx";
import { CastHeaderControl, CastSurface } from "./Cast.tsx";
import { useClearChatDialog } from "./ClearChat.tsx";
import { Composer } from "./Composer.tsx";
import { useChatCharacter } from "./character.ts";
import { CharacterViewProvider, StageSlot, useCharacterView } from "./character-view.tsx";
import { EventsSheet } from "./EventsSheet.tsx";
import { SCRIPT_FRAME } from "./frame.ts";
import { useGreetings } from "./greetings.ts";
import { MemoryMark } from "./MemoryMark.tsx";
import { METER_ID, MeterFigures, useMeterFigures, Waterline } from "./Meter.tsx";
import { ModelNotice } from "./ModelNotice.tsx";
import { loadInspector, openInspector } from "./open-inspector.ts";
import { HeaderPortrait } from "./Presence.tsx";
import { PicturesViewer, usePictureCount } from "./ScenePictures.tsx";
import { SESSION_SHEET, SessionPanel } from "./SessionPanel.tsx";
import { chatStore, useChat } from "./session.ts";
import { useChatShortcuts } from "./shortcuts.ts";
import { hasChatContent } from "./store.ts";
import { RetentionNote, Thread } from "./Thread.tsx";

// The inspector's code arrives with the page's preload (app/preload.ts).
const Inspector = lazy(() => loadInspector().then((module) => ({ default: module.Inspector })));

/**
 * If the inspector's code did not arrive, opening it closes it again instead
 * of taking the chat screen down; the browser keeps a failed module fetch
 * until the page reloads, so there is nothing to retry.
 */
class InspectorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    markInspectorUnavailable();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function ChatScreen() {
  return (
    <CharacterViewProvider>
      <Chat />
    </CharacterViewProvider>
  );
}

function Chat() {
  // Leaving the chat cancels an inspector still loading.
  useEffect(() => () => void overlayIntent.next(), []);
  useSessionShortcut();
  useChatShortcuts();
  useGreetings();
  usePreviewOnArrival();
  useWarmReplyModel();
  useRoomTint();
  const composer = useRef<HTMLTextAreaElement>(null);
  const sessionToggle = useRef<HTMLButtonElement>(null);
  // While a reply is in flight; the composer's listening ring reads it (styles.css `lamplight-rim`).
  const writing = useChat((state) => state.generating);
  const editing = useChat((state) => state.editing !== null);
  // One memory editor for the chat, so the seam moving under it keeps it open; a Clear closes it.
  const characterId = useSetting((settings) => settings.characterId);
  const epoch = useChat((state) => state.epoch);
  const [episodeEditor, openEpisode] = useEpisodeEditor(characterId, epoch);
  const { view, place } = useCharacterView();
  // The figure takes the portrait's side when it stands alone, and the other one beside the portrait.
  const stage = place !== "side" ? undefined : view === "figure" ? "start" : "end";
  return (
    <>
      <SideStage side="start" open={stage === "start"} />
      <main
        data-writing={writing ? "" : undefined}
        data-editing={editing ? "" : undefined}
        data-beside-stage={stage}
        className={cn(
          "@container/chat flex min-w-0 flex-1 flex-col [timeline-scope:--thread,--presence]",
          characterId !== null && "character-chat",
        )}
      >
        <ChatHeader composer={composer} sessionToggle={sessionToggle} />
        <OpenEpisodeContext value={openEpisode}>
          <Thread composer={composer} />
        </OpenEpisodeContext>
        {/* From tablet up, the thread scroller's gutters on both sides, so the composer shares the story's width. */}
        {/* It makes way for a turn edited over an on-screen keyboard, where the two leave two lines of it. */}
        <div
          className={cn(
            "shrink-0 overflow-hidden pt-1 sliver:pt-0 [[data-soft-keyboard]_main[data-editing]_&:not(:focus-within)]:hidden",
            SCROLL_GUTTERS,
          )}
        >
          <ModelNotice composer={composer} />
          <SignInDock composer={composer} />
          <div className={SCRIPT_FRAME}>
            <UpdateDock />
          </div>
          <RetentionNote />
          <Composer field={composer} />
        </div>
      </main>
      <SideStage side="end" open={stage === "end"} />
      <SessionPanel toggle={sessionToggle} />
      <InspectorMount />
      <CastSurface />
      {episodeEditor}
    </>
  );
}

/** The figure at full height beside the story, before it or after it. */
function SideStage({ side, open }: { side: "start" | "end"; open: boolean }) {
  const { width } = useCharacterView();
  // A stage on its way out keeps the width it had.
  const [kept, setKept] = useState(width);
  if (open && kept !== width) setKept(width);
  return (
    <Collapsible.Root open={open} className="contents">
      <Collapsible.Panel
        data-side={side}
        className="stage-side"
        style={{ "--stage": `${kept}rem` } as CSSProperties}
      >
        <StageSlot open={open} />
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

function ChatHeader({
  composer,
  sessionToggle,
}: {
  composer: RefObject<HTMLTextAreaElement | null>;
  sessionToggle: RefObject<HTMLButtonElement | null>;
}) {
  const blank = useChat((state) => !hasChatContent(state));
  // With a character chosen there is always something to clear: Clear also closes it.
  const chosen = useSetting((settings) => settings.characterId) !== null;
  const empty = blank && !chosen;
  const sessionOpen = useUi((state) => state.sessionOpen);
  const character = useChatCharacter();
  const phone = useFormFactor() === "phone";
  const { view } = useCharacterView();
  const eventsOpen = useUi((state) => state.eventsOpen);
  const [newEvent, setNewEvent] = useState(false);
  // Route-driven closure clears the local intent too, including during the sheet's exit.
  if (!eventsOpen && newEvent) setNewEvent(false);
  const openEvents = (create = false) => {
    setNewEvent(create);
    setEventsOpen(true);
  };
  // Navigation closes the sheet, as the header's former local state did.
  useEffect(() => () => setEventsOpen(false), []);
  const eventsButton = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  return (
    <ScreenHeader
      title={character?.name ?? "Chat"}
      edge={<Waterline />}
      // In the script frame from tablet up: the title over the story's start, the actions ending with it.
      frame={SCRIPT_FRAME}
      gutters={SCROLL_GUTTERS}
      lead={
        phone && view !== "figure" && character?.portrait != null ? <HeaderPortrait /> : undefined
      }
      // The compact title uses the reading face when it takes over from the nameplate.
      storyTitle={character !== undefined}
      // A character's nameplate in view names them already (Thread's NameShown).
      yieldsTitle={character !== undefined}
    >
      <div
        className={cn(
          "flex min-w-0 items-center justify-end gap-1",
          chosen && "@max-[22rem]/chat:gap-0",
          !phone &&
            "tablet:max-[58rem]:[&_:is(a,button)]:gap-1 tablet:max-[58rem]:[&_:is(a,button)]:px-2 tablet:max-[52rem]:[&_:is(a,button)>svg]:hidden",
        )}
      >
        {phone ? (
          <>
            {/* The roster scrolls away with the band; this keeps the cast in reach. */}
            <CastHeaderControl />
            <MemoryMark compact />
            <ChatMenu
              composer={composer}
              empty={empty}
              chosen={chosen}
              trigger={menuButton}
              events={openEvents}
            />
            <Tooltip label="Session" shortcut="Ctrl ." side="bottom">
              <Button
                ref={sessionToggle}
                className={cn(
                  "gap-1 border-rush bg-surface px-2 text-ink aria-pressed:border-dusk-line aria-pressed:bg-surface-selected touch:px-2",
                  chosen && "@max-[30rem]/chat:w-11",
                )}
                aria-label="Session"
                aria-pressed={sessionOpen}
                onClick={toggleSession}
              >
                {chosen && <SessionIcon className="@min-[30rem]/chat:hidden" />}
                <span className={chosen ? "@max-[30rem]/chat:hidden" : undefined}>Session</span>
              </Button>
            </Tooltip>
          </>
        ) : (
          <>
            <MeterFigures />
            <MemoryMark />
            <HeaderAction
              ref={eventsButton}
              label="Events"
              icon={EventsIcon}
              aria-haspopup="dialog"
              onClick={() => openEvents()}
            />
            <ChatMenu composer={composer} empty={empty} chosen={chosen} trigger={menuButton} />
            {/* Labelled from tablet up; the tooltip still teaches its shortcut. */}
            <Tooltip label="Session" shortcut="Ctrl ." side="bottom">
              <HeaderAction
                ref={sessionToggle}
                label="Session"
                icon={SessionIcon}
                aria-pressed={sessionOpen}
                onClick={toggleSession}
                className="border-rush bg-surface text-ink aria-pressed:border-dusk-line aria-pressed:bg-surface-selected"
              />
            </Tooltip>
          </>
        )}
      </div>
      <EventsSheet
        open={eventsOpen}
        newEvent={newEvent}
        onOpenChange={setEventsOpen}
        returnTo={() => (phone ? menuButton.current : eventsButton.current)}
      />
    </ScreenHeader>
  );
}

/**
 * What a chat needs now and then waits here, so the header keeps the story's
 * name and the actions of play: the prompt, the chat's pictures and the
 * character's album once there are any, and Clear, and on phones Events.
 * In narrow character chats only Cast keeps its word so every action fits.
 */
function ChatMenu({
  composer,
  empty,
  chosen,
  trigger,
  events,
}: {
  composer: RefObject<HTMLTextAreaElement | null>;
  empty: boolean;
  chosen: boolean;
  trigger: RefObject<HTMLButtonElement | null>;
  /** Opens Events, at a new one with `create`; absent where Events has a button of its own. */
  events?: (create: boolean) => void;
}) {
  const phone = useFormFactor() === "phone";
  const figures = useMeterFigures();
  const clear = useClearChatDialog({ composer, returnTo: trigger });
  const pictures = usePictureCount();
  const kept = useKeptCount();
  const [viewing, setViewing] = useState(false);
  return (
    <>
      <Menu>
        <MenuTrigger
          aria-label="More"
          render={
            <Button
              ref={trigger}
              className={cn(
                phone && "gap-1 px-2 touch:px-2",
                phone && chosen && "@max-[30rem]/chat:w-11",
              )}
            />
          }
        >
          {phone ? (
            chosen && <MoreIcon className="@min-[30rem]/chat:hidden" />
          ) : (
            <MoreIcon size={16} />
          )}
          <span className={phone && chosen ? "@max-[30rem]/chat:hidden" : undefined}>More</span>
        </MenuTrigger>
        <MenuContent label="Chat actions">
          {events && (
            <>
              <MenuItem aria-haspopup="dialog" onClick={() => events(false)}>
                <EventsIcon size={16} />
                Events
              </MenuItem>
              <MenuItem aria-haspopup="dialog" onClick={() => events(true)}>
                <PlusIcon size={16} />
                New event
              </MenuItem>
            </>
          )}
          <MenuItem
            aria-describedby={figures === null ? undefined : METER_ID}
            onClick={() => void openInspector()}
          >
            <InspectIcon size={16} />
            <span className="flex-1">Prompt</span>
            {figures !== null && (
              <span aria-hidden="true" className="text-meta text-reed tabular-nums">
                {figures}
              </span>
            )}
          </MenuItem>
          {pictures > 0 && (
            <MenuItem aria-haspopup="dialog" onClick={() => setViewing(true)}>
              <SceneIcon size={16} />
              <span className="flex-1">Pictures in this chat</span>
              <span className="text-meta text-reed tabular-nums">{pictures}</span>
            </MenuItem>
          )}
          {kept > 0 && (
            <MenuLinkItem closeOnClick render={<ChatAlbumLink />}>
              <AlbumIcon size={16} />
              <span className="flex-1">Album</span>
              <span className="text-meta text-reed tabular-nums">{kept}</span>
            </MenuLinkItem>
          )}
          <FigureMenuItem />
          <MenuSeparator />
          <MenuItem danger disabled={empty} onClick={clear.request}>
            <ClearIcon size={16} />
            Clear chat
          </MenuItem>
        </MenuContent>
      </Menu>
      {clear.dialog}
      <PicturesViewer open={viewing} onClose={() => setViewing(false)} returnTo={trigger} />
    </>
  );
}

/** Only the operator's opt-in model gets a hint, independent of previews and replies. */
function useWarmReplyModel() {
  const selected = useSetting((settings) => settings.model);
  const model = useModelInfo(selected)?.warmOnChat ? selected : null;
  useEffect(() => {
    if (model === null) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    window.addEventListener("pagehide", abort);
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void api.models.warm
        .$post({ json: { model } }, { init: { signal: controller.signal } })
        .catch(() => undefined);
    });
    return () => {
      window.removeEventListener("pagehide", abort);
      abort();
    };
  }, [model]);
}

/**
 * Returning to the chat rebuilds the next prompt's preview, so a card or
 * preset edited on another screen shows; settings changes are followed
 * wherever they happen (session.ts).
 */
function usePreviewOnArrival() {
  useEffect(() => {
    chatStore.getState().schedulePreview();
  }, []);
}

/**
 * With Atmosphere on, the room leans toward the character portrait's hue
 * while the chat shows; leaving the chat, or turning it off, fades it out.
 * The tint lives in this screen's memory only.
 */
function useRoomTint() {
  const on = useSetting((settings) => settings.atmosphere);
  const character = useChatCharacter();
  const tint = useAtmosphere(on ? character : undefined, useScheme());
  useEffect(() => applyAtmosphere(tint), [tint]);
  useEffect(() => () => applyAtmosphere(null), []);
}

/** Mounts the inspector the first time it is opened, then keeps it for its exit motion. */
function InspectorMount() {
  const open = useUi((state) => state.inspectorOpen);
  const [opened, setOpened] = useState(false);
  if (open && !opened) setOpened(true);
  if (!open && !opened) return null;
  return (
    <InspectorBoundary>
      <Suspense fallback={null}>
        <Inspector />
      </Suspense>
    </InspectorBoundary>
  );
}

/**
 * Ctrl+. (or Cmd+.) opens and closes Session from anywhere in the chat,
 * Session's own sheet included, except while another overlay owns the keys.
 */
function useSessionShortcut() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "." &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !overlayOwnsKeys(event, SESSION_SHEET)
      ) {
        event.preventDefault();
        toggleSession();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
