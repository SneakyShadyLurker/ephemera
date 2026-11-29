import { type CharacterSummary, REWORK_LIMITS } from "@ephemera/core";
import {
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { useShallow } from "zustand/shallow";
import { isCoarsePointer } from "@/app/form-factor.ts";
import { ModelSelect } from "@/components/model-select";
import { Button } from "@/components/ui/button";
import { RadioSegment, RadioSegments } from "@/components/ui/radio-group";
import { cn } from "@/lib/cn";
import { isComposing } from "@/lib/keys.ts";
import { charLimit } from "@/lib/text";
import { filterCharacters, isFiltering } from "../../characters/filter.ts";
import { filtersOf, galleryStore, useGallery } from "../../characters/gallery-state.ts";
import { COLUMN } from "../../creator/Choose.tsx";
import { useModelChoice } from "../../creator/Describe.tsx";
import { ReasoningSelect, useEffortChoice } from "../../creator/ReasoningSelect.tsx";
import { DISPLAY_HEADING, FIELD_LABEL, REQUEST_FIELD, REQUEST_HELP } from "../../sheet/fields.ts";
import { characters } from "./copy.ts";
import { collectionStore, useCollection } from "./session.ts";
import { type CollectionScope, targetsOf } from "./store.ts";

const CONTROL_ROWS = "grid w-full grid-cols-[7rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2.5";

/**
 * The collection rework's composer: one request for every targeted card,
 * the model and its reasoning as the single-card composer has them, and,
 * while the gallery's search or tag filter narrows the list, whether the
 * run reads all characters or the ones shown.
 */
export function CollectionComposer({
  list,
  scroller,
}: {
  list: CharacterSummary[];
  scroller: RefObject<HTMLDivElement | null>;
}) {
  const request = useCollection((state) => state.request);
  const scope = useCollection((state) => state.scope);
  const { options, model, unavailable } = useModelChoice(useCollection((state) => state.model));
  const { efforts, effort } = useEffortChoice(
    model,
    useCollection((state) => state.reasoning),
  );
  const filter = useGallery(useShallow(filtersOf));
  const filtering = isFiltering(filter);
  const shown = filtering ? filterCharacters(list, filter).length : list.length;
  const count = targetsOf(list, filter, scope).length;
  const field = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  const helpId = useId();
  const reasonId = useId();
  const modelLabel = useId();
  const reasoningLabel = useId();
  const scopeLabel = useId();
  const ready = request.trim() !== "" && model !== null && count > 0;

  // biome-ignore lint/correctness/useExhaustiveDependencies: only on arrival.
  useLayoutEffect(() => {
    scroller.current?.scrollTo({ top: 0, behavior: "instant" });
    if (!isCoarsePointer()) field.current?.focus({ preventScroll: true });
  }, []);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!ready) return;
    collectionStore.getState().start({
      characters: list,
      // The gallery's filter as it stands now, which Shown follows.
      filter: filtersOf(galleryStore.getState()),
      model,
      reasoning: effort,
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !isComposing(event)) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <form
      aria-labelledby={`${fieldId}-heading`}
      onSubmit={submit}
      className={cn(COLUMN, "grid gap-5 pt-6 pb-16 tablet:pt-10")}
    >
      <h2 id={`${fieldId}-heading`} className={DISPLAY_HEADING}>
        <label htmlFor={fieldId}>What should change?</label>
      </h2>
      <textarea
        ref={field}
        id={fieldId}
        data-lamp-field=""
        value={request}
        rows={4}
        onChange={(event) => collectionStore.getState().setRequest(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Write every height in centimetres."
        {...charLimit(REWORK_LIMITS.requestLength, request)}
        autoComplete="off"
        translate="no"
        aria-describedby={unavailable === null ? helpId : `${helpId} ${reasonId}`}
        className={cn(REQUEST_FIELD, "max-h-[min(28rem,42dvh)] min-h-[calc(4*1.75rem+1.5rem)]")}
      />
      <div className="grid min-w-0 gap-2.5">
        <div className={CONTROL_ROWS}>
          <span id={modelLabel} className={FIELD_LABEL}>
            Model
          </span>
          <ModelSelect
            labelId={modelLabel}
            options={options}
            value={model}
            onChange={(chosen) => collectionStore.getState().setModel(chosen)}
          />
          <span id={reasoningLabel} className={FIELD_LABEL}>
            Reasoning
          </span>
          <ReasoningSelect
            labelId={reasoningLabel}
            efforts={efforts}
            effort={effort}
            onChange={(reasoning) => collectionStore.getState().setReasoning(reasoning)}
          />
          {filtering && (
            <>
              <span id={scopeLabel} className={FIELD_LABEL}>
                Characters
              </span>
              <RadioSegments<CollectionScope>
                aria-labelledby={scopeLabel}
                value={scope}
                onValueChange={(value) => collectionStore.getState().setScope(value)}
                className="w-full max-w-72 grid-cols-2"
              >
                <RadioSegment value="all">
                  <span>
                    All <span className="tabular-nums">{list.length}</span>
                  </span>
                </RadioSegment>
                <RadioSegment value="shown">
                  <span>
                    Shown <span className="tabular-nums">{shown}</span>
                  </span>
                </RadioSegment>
              </RadioSegments>
            </>
          )}
        </div>
        {unavailable !== null && (
          <p id={reasonId} className="text-ember text-note">
            {unavailable}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <p id={helpId} className={cn(REQUEST_HELP, "min-w-0 flex-1 basis-64")}>
          {characters(count)}, one model call each. Review the changes, then choose Apply to save.
        </p>
        <Button
          type="submit"
          variant="primary"
          disabled={!ready}
          className="ms-auto max-tablet:w-full"
        >
          Rework {characters(count)}
        </Button>
      </div>
    </form>
  );
}
