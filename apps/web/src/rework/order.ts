import type { PlacedChange, TextKey } from "@ephemera/core";
import type { ReviewChange } from "./store.ts";

/*
 * The review's one order: the sheet's, top to bottom, then by place within a
 * field. Previous and Next walk it, and each change's label counts in it
 * ("Change 2 of 6 in Description"), so the two always agree.
 */

/** Where a text field sits on the sheet, among every field a change can name. */
const TEXT_RANK: Record<TextKey, number> = {
  name: 0,
  description: 2,
  firstMessage: 7,
  characterNote: 13,
  creatorNotes: 14,
};

/** An entry's parts as its row shows them: title, keywords, content. */
const PART_RANK = { name: 0, keys: 1, content: 2 } as const;

/** A field's place on the sheet compared without allocating rank tuples. */
function compareField(a: PlacedChange, b: PlacedChange): number {
  const fa = a.field;
  const fb = b.field;
  const a0 =
    fa.kind === "text"
      ? TEXT_RANK[fa.key]
      : fa.kind === "tags"
        ? 1
        : fa.kind === "entry"
          ? 5
          : fa.kind === "entry_new"
            ? 6
            : fa.kind === "alternate"
              ? 8
              : 9;
  const b0 =
    fb.kind === "text"
      ? TEXT_RANK[fb.key]
      : fb.kind === "tags"
        ? 1
        : fb.kind === "entry"
          ? 5
          : fb.kind === "entry_new"
            ? 6
            : fb.kind === "alternate"
              ? 8
              : 9;
  if (a0 !== b0) return a0 - b0;
  if (fa.kind === "entry" && fb.kind === "entry") {
    return fa.index - fb.index || PART_RANK[fa.part] - PART_RANK[fb.part];
  }
  if (fa.kind === "entry_new" && fb.kind === "entry_new") {
    return fa.number - fb.number || PART_RANK[fa.part] - PART_RANK[fb.part];
  }
  if (fa.kind === "alternate" && fb.kind === "alternate") {
    return fa.index - fb.index;
  }
  if (fa.kind === "alternate_new" && fb.kind === "alternate_new") {
    return a.at - b.at;
  }
  return 0;
}

function compare(a: PlacedChange, b: PlacedChange): number {
  return compareField(a, b) || a.start - b.start || a.at - b.at;
}

const orderCache = new WeakMap<readonly ReviewChange[], PlacedChange[]>();

/** The placed changes in sheet order; changes that could not be placed are not reviewed in place. */
export function reviewOrder(changes: readonly ReviewChange[]): PlacedChange[] {
  const known = orderCache.get(changes);
  if (known !== undefined) return known;
  const placed: PlacedChange[] = [];
  for (let i = 0; i < changes.length; i += 1) {
    const change = changes[i];
    if (change?.ok) placed.push(change.change);
  }
  placed.sort(compare);
  orderCache.set(changes, placed);
  return placed;
}
