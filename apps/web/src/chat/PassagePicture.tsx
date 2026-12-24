import { useEffect, useState } from "react";
import { SceneIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { shownTurns } from "./messages.ts";
import { pressScene, useScenePress } from "./Scene.tsx";
import type { ScenePassage } from "./scene-slice.ts";
import { chatStore } from "./session.ts";
import { shownReply } from "./shown-reply.ts";

/** A selection rests this long before the offer comes, so it never chases a drag. */
const REST_MS = 250;
/** Fewer characters are a word looked up or a slip, not a passage. */
const LEAST = 8;

interface Chosen extends ScenePassage {
  /** Where the passage stands: the offer hangs from its words and scrolls with their reply. */
  anchor: { getBoundingClientRect: () => DOMRect; contextElement: Element };
}

const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement);

/** The passage the page's selection holds: words of one reply the story is told from; null for any other. */
function chosenPassage(): Chosen | null {
  const selection = document.getSelection();
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return null;
  const words = selection.getRangeAt(0).cloneRange();
  const prose = elementOf(words.commonAncestorContainer)?.closest<HTMLElement>(
    "[data-prose][data-message-id]",
  );
  const messageId = prose?.dataset.messageId;
  if (!prose || messageId === undefined) return null;
  // What the page says about a reply, such as why it ended, is no part of it.
  const notes = prose.querySelectorAll("[data-reply-note]");
  if ([...notes].some((note) => words.intersectsNode(note))) return null;
  const text = selection.toString().trim();
  if (text.length < LEAST) return null;
  const message = chatStore.getState().messages.find(({ id }) => id === messageId);
  if (message?.role !== "assistant" || shownTurns([message]).length === 0) return null;
  return {
    messageId,
    replyId: shownReply(message).id,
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
              // The selection may have moved on since the offer came. A tap can end it: then the
              // words the offer stood by are meant.
              const passage = document.getSelection()?.isCollapsed ? chosen : chosenPassage();
              setChosen(null);
              if (passage === null) return;
              const { messageId, replyId, text } = passage;
              document.getSelection()?.removeAllRanges();
              // A keyboard press has no pointer detail; the picture's place then takes the focus.
              pressScene({ passage: { messageId, replyId, text } }, event.detail === 0);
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
