import { useEffect, useState } from "react";
import { SceneIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { pressScene, useScenePress } from "./Scene.tsx";
import type { ScenePassage } from "./scene-slice.ts";

/** A selection rests this long before the offer comes, so it never chases a drag. */
const REST_MS = 250;
/** Fewer characters are a word looked up or a slip, not a passage. */
const LEAST = 8;

interface Chosen extends ScenePassage {
  /** Where the passage stands: the offer hangs from its words and scrolls with their reply. */
  anchor: { getBoundingClientRect: () => DOMRect; contextElement: Element };
}

const proseOf = (node: Node): HTMLElement | null =>
  (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
    "[data-prose][data-message-id]",
  ) ?? null;

/** The passage the page's selection holds: words of one reply's own text; null for any other. */
function chosenPassage(): Chosen | null {
  const selection = document.getSelection();
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const prose = proseOf(range.startContainer);
  const messageId = prose?.dataset.messageId;
  if (messageId === undefined || proseOf(range.endContainer) !== prose) return null;
  const text = selection.toString().trim();
  if (prose === null || text.length < LEAST) return null;
  const words = range.cloneRange();
  return {
    messageId,
    text,
    anchor: { getBoundingClientRect: () => words.getBoundingClientRect(), contextElement: prose },
  };
}

/**
 * Words selected in a reply can be pictured: once the selection rests, one
 * press beside it asks for a picture of that passage (Scene.tsx), which
 * develops beside its reply. The selection and the keyboard stay where they
 * are until then; it is offered only while a picture can be asked for.
 */
export function PassagePicture() {
  const { offered, disabled } = useScenePress();
  const ready = offered && !disabled;
  const [chosen, setChosen] = useState<Chosen | null>(null);
  useEffect(() => {
    if (!ready) return;
    let rest = 0;
    const read = () => {
      clearTimeout(rest);
      rest = window.setTimeout(() => setChosen(chosenPassage()), REST_MS);
    };
    document.addEventListener("selectionchange", read);
    return () => {
      clearTimeout(rest);
      document.removeEventListener("selectionchange", read);
      setChosen(null);
    };
  }, [ready]);
  return (
    <Popover
      open={chosen !== null}
      onOpenChange={(open) => {
        if (!open) setChosen(null);
      }}
    >
      {chosen !== null && (
        <PopoverContent
          title="Selected passage"
          anchor={chosen.anchor}
          side="bottom"
          align="center"
          initialFocus={false}
          finalFocus={false}
          className="w-auto p-0"
        >
          <Button
            // Pressing must not move the selection it is about.
            onPointerDown={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              const { messageId, text } = chosen;
              setChosen(null);
              document.getSelection()?.removeAllRanges();
              // A keyboard press has no pointer detail; the picture's place then takes the focus.
              pressScene({ passage: { messageId, text } }, event.detail === 0);
            }}
            className="px-3"
          >
            <SceneIcon size={16} />
            Picture this passage
          </Button>
        </PopoverContent>
      )}
    </Popover>
  );
}
