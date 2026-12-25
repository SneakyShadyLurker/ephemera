import { type CastEntry, type CharacterSummary, castKey, castPersonNotes } from "@ephemera/core";
import { type RefObject, useEffect, useRef, useState } from "react";
import { SceneIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { ArtCanvas } from "../creator/ArtCanvas.tsx";
import { useChatCharacter } from "./character.ts";
import { Picture, SceneStatus, useScene, useScenePress } from "./Scene.tsx";
import { Unshown } from "./ScenePictures.tsx";
import { useSceneBitmap } from "./scene-bitmap.ts";
import { chatStore, useChat } from "./session.ts";
import type { ChatState } from "./store.ts";

/*
 * Faces for the people of the cast: a portrait of someone, painted from what
 * the player knows of them and nothing else (`castPersonNotes`). It lives in
 * tab memory with the chat's other pictures and shows in their record, small
 * beside their name in the roster, and at the end of the album.
 */

/** Their portrait, and the newest try at one still without it. */
const portraitOf = (state: ChatState, entryId: string) => {
  const own = state.scenes.filter((item) => item.request.person?.entryId === entryId);
  return {
    art: own.findLast((item) => item.png !== undefined)?.id ?? null,
    trying: own.findLast((item) => item.png === undefined)?.id ?? null,
  };
};

/** Whether the card's own portrait is of them: the character it is named after, by any name they had. */
export const hasCardPortrait = (
  { anchor, aka }: Pick<CastEntry, "anchor" | "aka">,
  { name, portrait }: Pick<CharacterSummary, "name" | "portrait">,
): boolean =>
  portrait !== null && [anchor.name, ...aka].some((known) => castKey(known) === castKey(name));

/** In someone's record: their portrait, the way to one, or how it is coming along. */
export function PersonPicture({ entry }: { entry: CastEntry }) {
  // Someone known from the start can be pictured before the first line.
  const { offered, disabled, describedBy } = useScenePress({ story: false });
  const art = useChat((state) => portraitOf(state, entry.id).art);
  const trying = useChat((state) => portraitOf(state, entry.id).trying);
  const character = useChatCharacter();
  const { name } = entry.anchor;
  const pictured = character !== undefined && hasCardPortrait(entry, character);
  const notes = castPersonNotes(entry);
  if (pictured || (art === null && trying === null && (!offered || notes === ""))) return null;
  const press = (
    <Button
      variant={art === null ? "outline" : "quiet"}
      aria-describedby={describedBy}
      disabled={disabled || !offered || notes === ""}
      focusableWhenDisabled
      onClick={() => chatStore.getState().picturePerson({ entryId: entry.id, name, notes })}
      className="max-w-full"
    >
      <SceneIcon size={16} />
      <span className="truncate">{art === null ? `Picture ${name}` : "Picture again"}</span>
    </Button>
  );
  return (
    <div data-person-picture="" className="grid gap-2 pb-4">
      {art !== null && (
        <div className="flex items-end gap-3">
          <PersonArt id={art} />
          <div className="-ml-2 grid justify-items-start">
            {trying === null && press}
            <Button variant="quiet" onClick={() => chatStore.getState().hideScene(art)}>
              Remove picture
            </Button>
          </div>
        </div>
      )}
      {trying === null ? art === null && <div>{press}</div> : <PersonTry id={trying} />}
    </div>
  );
}

function PersonArt({ id }: { id: string }) {
  const place = useRef<HTMLDivElement>(null);
  const scene = useScene(id, useOnScreen(place));
  return scene === null ? null : (
    <div ref={place} className="relative isolate aspect-[2/3] w-28 rounded-lg bg-surface-hover">
      {scene.decoded.status === "failed" ? (
        <Unshown />
      ) : (
        <Picture scene={scene} className="rounded-lg" />
      )}
    </div>
  );
}

/** Whether a place shows at all: a record folded away or scrolled past keeps no art in memory. */
function useOnScreen(place: RefObject<HTMLElement | null>): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const element = place.current;
    if (element === null) return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      if (entry !== undefined) setShown(entry.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [place]);
  return shown;
}

function PersonTry({ id }: { id: string }) {
  const scene = useScene(id, false);
  return scene === null ? null : (
    <SceneStatus scene={scene} className="rounded-md bg-surface-hover px-3 py-1" />
  );
}

/** A face is at most 24 CSS pixels wide: enough for the densest screens. */
const FACE_WIDTH = 96;

/** Beside a name in the roster: their face, once they have a portrait. */
export function PersonFace({ entryId, className }: { entryId: string; className?: string }) {
  const png = useChat((state) => {
    const { art } = portraitOf(state, entryId);
    return art === null ? undefined : state.scenes.find((item) => item.id === art)?.png;
  });
  const decoded = useSceneBitmap(png, true, FACE_WIDTH);
  if (decoded.status !== "ready") return null;
  return (
    <span
      data-person-face=""
      className={cn("inline-block overflow-hidden rounded-full align-bottom", className)}
    >
      <ArtCanvas bitmap={decoded.bitmap} className="fade-quick" />
    </span>
  );
}
