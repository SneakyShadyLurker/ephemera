import { type ChatView, cardHasFigures } from "@ephemera/core";
import {
  createContext,
  type ReactNode,
  use,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useCanDock, useFormFactor } from "@/app/form-factor.ts";
import { useUi } from "@/app/ui.ts";
import { noteNoDevice, useDrawable } from "../figure/drawable.ts";
import { useChatFigures } from "../figure/use-reading.ts";
import type { StudioFailure } from "../figure/use-studio.ts";
import { useSetting } from "../settings/settings.ts";
import { useChatCharacter } from "./character.ts";
import { Stage } from "./Stage.tsx";

/*
 * How the chat shows its character: the portrait in the story, the 3D figure
 * on a stage outside it, or both (Settings > Appearance). Where no figure can
 * be drawn, the portrait stands as it does without the setting, so every
 * reader of the view asks here and never the setting.
 */

/** Beside the story, or as a band over the latest reply where the story has no width to spare. */
type StagePlace = "side" | "band";

interface CharacterView {
  /** What the chat shows now. */
  view: ChatView;
  /** Where the figure stands; null while the view has none. */
  place: StagePlace | null;
  /** The width a stage beside the story takes from it, in rem. */
  width: number;
  /** Why the chosen figure is not shown, where the reader can do something about it. */
  missing: "unread" | "closed" | null;
  /** Opens the stage again after it closed. */
  reopen: () => void;
}

const PORTRAIT: CharacterView = {
  view: "portrait",
  place: null,
  width: 0,
  missing: null,
  reopen: () => undefined,
};

const View = createContext<CharacterView>(PORTRAIT);
export const useCharacterView = () => use(View);

/** The element the stage is drawn into, which moves between the places that hold it. */
const StageBox = createContext<HTMLElement | null>(null);

/**
 * Whether the story's own frame holds the portrait: beside the latest reply,
 * or over it on phones. A view of the figure alone has none, and a band
 * carries the portrait with the figure.
 */
export function useStoryPortrait(): boolean {
  const { view, place } = useCharacterView();
  const portrait = useChatCharacter()?.portrait != null;
  return portrait && view !== "figure" && place !== "band";
}

export function CharacterViewProvider({ children }: { children: ReactNode }) {
  const chosen = useSetting((settings) => settings.chatView);
  const character = useChatCharacter();
  /** The card whose figure failed. */
  const [failed, setFailed] = useState<string | null>(null);
  const closed = failed !== null && failed === character?.id;
  const drawable = useDrawable(chosen !== "portrait");
  const wanted =
    chosen !== "portrait" &&
    character !== undefined &&
    cardHasFigures(character.tags) &&
    drawable !== false;
  const figures = useChatFigures(wanted ? character.id : null);
  const staged = !closed && (figures.status === "ready" || figures.status === "reading");
  const view = wanted && staged ? chosen : "portrait";
  const width = useStageWidth(view);
  const place = view === "portrait" ? null : width > 0 ? "side" : "band";
  // One canvas for the visit: a new reply or a docked Session moves it, and the studio on it goes on.
  const [box] = useState(() => {
    const element = document.createElement("div");
    element.className = "contents";
    return element;
  });
  const onFailure = (failure: StudioFailure) => {
    if (failure === "graphics") noteNoDevice();
    setFailed(character?.id ?? null);
  };
  return (
    <View
      value={{
        view,
        place,
        width,
        missing: !wanted ? null : figures.status === "unread" ? "unread" : closed ? "closed" : null,
        reopen: () => setFailed(null),
      }}
    >
      <StageBox value={box}>
        {children}
        {character !== undefined &&
          place !== null &&
          createPortal(
            <Stage
              key={character.id}
              character={character}
              sitters={drawable && figures.status === "ready" ? figures.sitters : null}
              place={place}
              onFailure={onFailure}
            />,
            box,
          )}
      </StageBox>
    </View>
  );
}

/**
 * A place the stage can stand in; the one `open` last holds it. A side panel
 * keeps its slot while it closes, and claims the stage again if it reopens.
 */
export function StageSlot({ open = true }: { open?: boolean }) {
  const box = use(StageBox);
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const here = slot.current;
    if (!open || here === null || box === null) return;
    here.append(box);
    return () => {
      if (box.parentElement === here) box.remove();
    };
  }, [box, open]);
  return <div ref={slot} />;
}

/** The prose keeps at least this width beside a stage, in rem: about 50 characters a line. */
const PROSE = 24;
/**
 * What stands beside the prose already: the navigation, the story's insets,
 * and the column of the portrait, which without one holds the cast and the
 * chat's pictures.
 */
const BESIDE = {
  phone: { rail: 0, insets: 2.5, column: 0 },
  tablet: { rail: 5, insets: 6.75, column: 9 },
  desktop: { rail: 13, insets: 8.75, column: 12.5 },
} as const;
/** The narrowest a stage beside the story gets. */
const NARROWEST = 16;
/** The docked Session (`--container-entries`). */
const SESSION = 27;

/**
 * The width a stage takes beside the story in rem: its share of the page, or
 * less so the prose keeps its own, and 0 where that leaves it too little. Worked out from the window rather than measured, so a
 * docking Session moves the figure once, not at some point of its slide.
 */
function useStageWidth(view: ChatView): number {
  const form = useFormFactor();
  const canDockNow = useCanDock();
  const docked = useUi((state) => state.sessionOpen) && canDockNow;
  return useSyncExternalStore(onResize, () => {
    if (view === "portrait") return 0;
    const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const page = window.innerWidth / root;
    const share = view === "both" ? Math.min(31, page * 0.25) : Math.min(38, page * 0.325);
    const { rail, insets, column } = BESIDE[form];
    const free = page - rail - insets - column - (docked ? SESSION : 0) - PROSE;
    if (free < NARROWEST) return 0;
    return Math.round(Math.min(free, Math.max(NARROWEST, share)) * 100) / 100;
  });
}

function onResize(tell: () => void): () => void {
  window.addEventListener("resize", tell);
  return () => window.removeEventListener("resize", tell);
}
