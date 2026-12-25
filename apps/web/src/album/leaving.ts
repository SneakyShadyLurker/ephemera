import type { RefObject } from "react";

/** What a picture's caption tells whoever would take it out of view. */
export interface CaptionHandle {
  /** Counts the edits made in this field; a field opened anew has a count of its own. */
  edits: RefObject<number>;
  unsaved: () => boolean;
  /** Saves what is not saved yet; false when that failed. */
  settle: () => Promise<boolean>;
}

/** One state of one field's words. */
const stateOf = ({ edits }: CaptionHandle) => ({ edits, count: edits.current });
type State = ReturnType<typeof stateOf>;
const same = (a: State | null, b: State) =>
  a !== null && a.edits === b.edits && a.count === b.count;

/**
 * Leaving a caption: by a turned page, the closed Details or the closed
 * viewer. Words that could not be saved hold the first attempt, which says
 * why where they are; a second one before the next edit, made once that was
 * said, leaves them. Every answer is about the field in view at that moment,
 * whose handle is in `caption`, not the one an attempt started from.
 */
export function createLeaving(caption: RefObject<CaptionHandle | null>) {
  /** The words that held the owner last. */
  let held: State | null = null;
  /** The attempt under way, which any made meanwhile joins. */
  let settling: Promise<boolean> | null = null;

  const attempt = async (): Promise<boolean> => {
    for (;;) {
      const tried = caption.current;
      if (tried === null || !tried.unsaved()) return true;
      const words = stateOf(tried);
      const again = same(held, words);
      const saved = await tried.settle();
      const now = caption.current;
      if (now === null) return true;
      const unchanged = same(words, stateOf(now));
      if (unchanged && (saved || again)) return true;
      // Words written during a save that succeeded are saved in their turn. Another field took
      // this one's place: what became of the old words is no warning about the new ones.
      if (saved || now.edits !== tried.edits) continue;
      held = stateOf(now);
      return false;
    }
  };

  return {
    caption,
    /** Whether nothing holds the caption now. */
    free: () => {
      const now = caption.current;
      return now === null || !now.unsaved() || same(held, stateOf(now));
    },
    /** Saves the caption and answers whether it may be left. */
    settled: (): Promise<boolean> => {
      settling ??= attempt().finally(() => {
        settling = null;
      });
      return settling;
    },
  };
}
