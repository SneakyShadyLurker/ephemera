import { fieldLabel, fieldText, type ReworkCard } from "@ephemera/core";
import { useEffect, useRef } from "react";
import { scrollBehavior } from "@/app/reduced-motion.ts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { NewAlternates, TrackedAlternate } from "../../characters/Greetings.tsx";
import { FIELD_LABEL } from "../../sheet/fields.ts";
import { Unplaceable } from "../Dock.tsx";
import { LorebookReview } from "../LorebookReview.tsx";
import { applyProblemText } from "../line.ts";
import { type ReviewItem, useReview } from "../ReviewField.tsx";
import { ReworkStoreContext, useRework, useReworkStore } from "../session.ts";
import { acceptedChanges } from "../store.ts";
import { TrackedTags } from "../TrackedTags.tsx";
import { TrackedText } from "../TrackedText.tsx";
import { useCollection } from "./session.ts";
import type { CollectionCard } from "./store.ts";

/*
 * One card's review in its row: the model's summary with the card-wide
 * decision, then each changed field as its name and the sheet's tracked
 * view, read and decided through the card's own store. Text nodes only.
 */

export function CardReview({ card }: { card: CollectionCard }) {
  if (card.store === null) return null;
  return (
    <ReworkStoreContext value={card.store}>
      <Review card={card} />
    </ReworkStoreContext>
  );
}

/** The changed parts of the card, in the sheet's order, each field once. */
type Part =
  | { kind: "text"; key: string; items: ReviewItem[] }
  | { kind: "tags"; items: ReviewItem[] }
  | { kind: "alternate"; index: number; items: ReviewItem[] }
  | { kind: "new_alternates"; items: ReviewItem[] }
  | { kind: "lorebook" };

function partsOf(items: ReviewItem[]): Part[] {
  const parts = new Map<string, Part>();
  for (const item of items) {
    const { field } = item.change;
    switch (field.kind) {
      case "text": {
        const part = parts.get(`text:${field.key}`);
        if (part?.kind === "text") part.items.push(item);
        else parts.set(`text:${field.key}`, { kind: "text", key: field.key, items: [item] });
        break;
      }
      case "tags": {
        const part = parts.get("tags");
        if (part?.kind === "tags") part.items.push(item);
        else parts.set("tags", { kind: "tags", items: [item] });
        break;
      }
      case "alternate": {
        const part = parts.get(`alternate:${field.index}`);
        if (part?.kind === "alternate") part.items.push(item);
        else
          parts.set(`alternate:${field.index}`, {
            kind: "alternate",
            index: field.index,
            items: [item],
          });
        break;
      }
      case "alternate_new": {
        const part = parts.get("new_alternates");
        if (part?.kind === "new_alternates") part.items.push(item);
        else parts.set("new_alternates", { kind: "new_alternates", items: [item] });
        break;
      }
      case "entry":
      case "entry_new":
        if (!parts.has("lorebook")) parts.set("lorebook", { kind: "lorebook" });
        break;
    }
  }
  return [...parts.values()];
}

function Review({ card }: { card: CollectionCard }) {
  const store = useReworkStore();
  const summary = useRework((state) => state.summary);
  const ended = useRework((state) => state.ended);
  const changes = useRework((state) => state.changes);
  const { base, items } = useReview();
  // Apply refused: the first failing card names its field and takes focus.
  const problem = useCollection((state) =>
    state.applyProblem?.ids[0] === card.id ? state.applyProblem : null,
  );
  const problemLine = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (problem === null) return;
    problemLine.current?.scrollIntoView({ block: "center", behavior: scrollBehavior() });
    problemLine.current?.focus({ preventScroll: true });
  }, [problem]);

  const placed = changes.filter((change) => change.ok).length;
  const accepted = acceptedChanges({ changes }).length;
  const label = card.caption === "" ? card.name : `${card.name}, ${card.caption}`;

  return (
    // biome-ignore lint/a11y/useSemanticElements: a card's review; a fieldset would carry form semantics.
    <div role="group" aria-label={label} className="grid min-w-0 gap-5 pt-3 pb-8">
      {problem !== null && (
        <p
          ref={problemLine}
          tabIndex={-1}
          className="text-pretty font-medium text-ember text-ui outline-none"
        >
          {applyProblemText(problem)}
        </p>
      )}
      {(summary !== null || (ended !== null && placed > 0)) && (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          {summary !== null && (
            <p className="min-w-0 flex-1 basis-64 text-pretty wrap-anywhere text-note text-reed">
              {summary}
            </p>
          )}
          {ended !== null && placed > 0 && (
            <Button
              size="text"
              className="-mr-2 ms-auto tablet:-mt-1.5"
              onClick={() => store.getState().decideAll(accepted > 0 ? "rejected" : "accepted")}
            >
              {accepted > 0 ? "Reject all changes" : "Restore all changes"}
            </Button>
          )}
        </div>
      )}
      {base !== null &&
        partsOf(items).map((part) => <PartReview key={keyOf(part)} base={base} part={part} />)}
      <Unplaceable changes={changes} base={base} allUnplaced={placed === 0} />
    </div>
  );
}

const keyOf = (part: Part): string => {
  switch (part.kind) {
    case "text":
      return `text:${part.key}`;
    case "alternate":
      return `alternate:${part.index}`;
    default:
      return part.kind;
  }
};

function PartReview({ base, part }: { base: ReworkCard; part: Part }) {
  switch (part.kind) {
    case "text": {
      const [first] = part.items;
      if (first === undefined) return null;
      const { field } = first.change;
      const label = fieldLabel(field, base);
      return (
        <div className="grid min-w-0 gap-1.5">
          <span className={FIELD_LABEL}>{label}</span>
          <TrackedText
            text={fieldText(base, field) ?? ""}
            items={part.items}
            label={label}
            face={field.kind === "text" && field.key === "name" ? "heading" : "turn"}
          />
        </div>
      );
    }
    case "tags":
      return (
        <div className="grid min-w-0 gap-1.5">
          <span aria-hidden="true" className={FIELD_LABEL}>
            Tags
          </span>
          <TrackedTags base={base} items={part.items} />
        </div>
      );
    case "alternate":
      return (
        <div className="-my-3 min-w-0">
          <TrackedAlternate
            label={`Alternate ${part.index + 1}`}
            text={base.alternateGreetings[part.index] ?? ""}
            items={part.items}
          />
        </div>
      );
    case "new_alternates":
      return (
        <div className={cn("-mb-3 min-w-0")}>
          <NewAlternates items={part.items} ruled />
        </div>
      );
    case "lorebook":
      return (
        <div className="grid min-w-0 gap-1.5">
          <span className={FIELD_LABEL}>Lorebook</span>
          <LorebookReview />
        </div>
      );
  }
}
