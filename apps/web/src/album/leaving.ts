import type { RefObject } from "react";

/** What a picture's caption tells whoever would take it out of view. */
export interface CaptionHandle {
  /** The words in the field, with the picture they are written on. */
  draft: string;
  unsaved: () => boolean;
  /** Saves what is not saved yet; false when that failed. */
  settle: () => Promise<boolean>;
}

/**
 * Leaving a caption: by a turned page, the closed Details or the closed
 * viewer. Words that could not be saved hold the first attempt, which says
 * why where they are; a second one at the same words, made once that was
 * said, leaves them. Every answer is about the caption in view at that
 * moment, not the one an attempt started from; the field in view keeps its
 * handle in `caption`.
 */
export function createLeaving(caption: RefObject<CaptionHandle | null>) {
  /** The words that held the owner last. */
  let held: string | null = null;
  return {
    caption,
    /** Whether nothing holds the caption now. */
    free: () => {
      const now = caption.current;
      return now === null || !now.unsaved() || now.draft === held;
    },
    /** Saves the caption and answers whether it may be left. */
    settled: async () => {
      for (;;) {
        const tried = caption.current;
        if (tried === null || !tried.unsaved()) return true;
        const again = tried.draft === held;
        // Words written during a save are saved in their turn.
        if (await tried.settle()) continue;
        const now = caption.current;
        if (now === null || (again && now.draft === tried.draft)) return true;
        held = now.draft;
        return false;
      }
    },
  };
}
