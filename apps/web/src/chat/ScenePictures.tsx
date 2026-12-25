import { type ReactNode, type RefObject, useState } from "react";
import { useShallow } from "zustand/shallow";
import { AlbumLink } from "../album/AlbumLink.tsx";
import { ArtCanvas } from "../creator/ArtCanvas.tsx";
import { ViewerDialog, type ViewerSteps } from "../portraits/PortraitViewer.tsx";
import { useChatCharacter } from "./character.ts";
import { useKeeping } from "./keeping.ts";
import { useSceneBitmap } from "./scene-bitmap.ts";
import { captionOf } from "./scene-caption.ts";
import type { SceneItem } from "./scene-slice.ts";
import { useChat } from "./session.ts";
import type { ChatState } from "./store.ts";

/*
 * The chat's own pictures in order, in tab memory like the pictures
 * themselves: the viewer any of them opens steps through all of them, and
 * the header's Pictures in this chat opens it at its end. The character's
 * album (album/AlbumScreen.tsx) holds the kept ones of every chat.
 */

/** The finished pictures in the story's order, then the portraits of the cast. */
export function picturesOf({ scenes, messages }: Pick<ChatState, "scenes" | "messages">): string[] {
  const finished = scenes.filter((item) => item.png !== undefined);
  if (finished.length === 0) return [];
  const places = new Map(messages.map((message, index) => [message.id, index]));
  const place = ({ anchorId }: SceneItem) =>
    anchorId === null ? messages.length : (places.get(anchorId) ?? messages.length);
  // A stable sort: the pictures of one message keep the order they were asked for in.
  return finished.toSorted((a, b) => place(a) - place(b)).map((item) => item.id);
}

/** How many pictures the chat holds. */
export const usePictureCount = (): number => useChat((state) => picturesOf(state).length);

/** The viewer's place among them while it is open: the picture shown, its name and the steps beside it. */
function usePicturePlace(start: string | undefined) {
  const ids = useChat(useShallow(picturesOf));
  const [picked, setPicked] = useState(start);
  // A picture that left (hidden, its reply deleted) gives its place to the one the viewer opened at.
  const shown = [picked, start].find((id) => id !== undefined && ids.includes(id)) ?? ids.at(-1);
  const character = useChatCharacter();
  const label = useChat((state) => {
    const item = state.scenes.find((scene) => scene.id === shown);
    return item === undefined ? "" : captionOf(item, character?.name);
  });
  const at = shown === undefined ? -1 : ids.indexOf(shown);
  const steps: ViewerSteps | undefined =
    at === -1 ? undefined : { at, count: ids.length, onStep: (by) => setPicked(ids[at + by]) };
  const note = shown === undefined ? undefined : <AlbumNote id={shown} />;
  return { shown, label, steps, note, show: setPicked };
}

/** Whether the album has the picture too, once that is known; asked only while the viewer is open. */
function AlbumNote({ id }: { id: string }) {
  const item = useChat((state) => state.scenes.find((scene) => scene.id === id));
  const { keeping } = useKeeping(true);
  if (item === undefined) return null;
  const kept = keeping(item);
  if (kept === "kept") return <AlbumLink />;
  return kept === "apart" ? (
    <span className="shrink-0 pr-2 text-note text-reed">Not in the album</span>
  ) : null;
}

/** One of the pictures at the viewer's size, decoded while it is shown. */
function StepArt({ id, label }: { id: string; label: string }) {
  const png = useChat((state) => state.scenes.find((item) => item.id === id)?.png);
  const decoded = useSceneBitmap(png, true);
  if (decoded.status === "failed") return <Unshown />;
  return decoded.status === "ready" ? (
    <ArtCanvas bitmap={decoded.bitmap} label={label} className="absolute inset-0 fade-quick" />
  ) : null;
}

/** In a picture's place when the browser cannot draw it. */
export function Unshown() {
  return (
    <p
      role="status"
      className="absolute inset-0 grid place-content-center px-4 text-center text-note text-reed"
    >
      The picture could not be shown
    </p>
  );
}

/** What a picture's own viewer takes to step through the chat's others from it; `own` is the picture itself. */
export function usePictureSteps(id: string, own: ReactNode) {
  const { shown, label, steps, note, show } = usePicturePlace(id);
  return {
    art:
      shown === undefined || shown === id ? own : <StepArt key={shown} id={shown} label={label} />,
    ...(label === "" ? {} : { viewed: label }),
    steps,
    note,
    onOpen: () => show(id),
  };
}

/** The viewer opened from the header's menu, each time at the chat's last picture. */
export function PicturesViewer({
  open,
  onClose,
  returnTo,
}: {
  open: boolean;
  onClose: () => void;
  returnTo: RefObject<HTMLElement | null>;
}) {
  const { shown, label, steps, note, show } = usePicturePlace(undefined);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) show(undefined);
  }
  return (
    <ViewerDialog
      open={open && shown !== undefined}
      onClose={onClose}
      label={label}
      closeLabel="Close the pictures"
      steps={steps}
      note={note}
      finalFocus={returnTo}
    >
      {shown !== undefined && <StepArt key={shown} id={shown} label={label} />}
    </ViewerDialog>
  );
}
