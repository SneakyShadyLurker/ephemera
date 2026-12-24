import {
  CARD_FIELD_LABELS,
  CARD_LIMITS,
  type DescriptionSection,
  descriptionSections,
  fieldLines,
  replaceRange,
  type SectionMargins,
  sectionProse,
  textLength,
  withStoredLines,
} from "@ephemera/core";
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { RadioSegment, RadioSegments } from "@/components/ui/radio-group";
import { cn } from "@/lib/cn";
import { blockTitle, SUBJECT_PARTS } from "../creator/sections.ts";
import { ReviewField } from "../rework/ReviewField.tsx";
import { AuthoringField } from "../sheet/FieldFeedback.tsx";
import {
  FIELD,
  FIELD_LABEL,
  HELP,
  PROSE_FIELD,
  SHEET_GRID,
  STORY_SECTION_HEADING,
  sheetLabel,
} from "../sheet/fields.ts";

/*
 * The sheet's Description: one autosaved field with two faces. A description
 * made of the creator's blocks opens as titled prose, each section edited in
 * place; Text is the whole field with its tags. Both write the same string,
 * and a section's edit touches nothing outside its own prose
 * (core card/sections.ts).
 */

type View = "sections" | "text";

const FIELD_ID = "field-description";
const LABEL = CARD_FIELD_LABELS.description;

const PART_LABELS: ReadonlyMap<string, string> = new Map(SUBJECT_PARTS);

/** The sections of one subject, or a Scenario's, in the order they stand. */
interface Group {
  subject: string | null;
  sections: DescriptionSection[];
}

function groupsOf(sections: DescriptionSection[]): Group[] {
  const groups: Group[] = [];
  for (const section of sections) {
    const last = groups.at(-1);
    if (last !== undefined && last.subject === section.subject) last.sections.push(section);
    else groups.push({ subject: section.subject, sections: [section] });
  }
  return groups;
}

function SectionField({
  label,
  headingId,
  text,
  limit,
  onChange,
}: {
  label: string;
  /** The subject's heading, when the card has several: it leads the field's name. */
  headingId: string | undefined;
  text: string;
  limit: number;
  /** The text typed and where its caret stands. */
  onChange: (typed: string, caret: number) => void;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  return (
    <div className="grid min-w-0 gap-1">
      <label id={labelId} htmlFor={id} className={cn(FIELD_LABEL, "justify-self-start")}>
        {label}
      </label>
      <AuthoringField
        id={id}
        aria-labelledby={headingId === undefined ? labelId : `${headingId} ${labelId}`}
        value={text}
        maxLength={limit}
        onChange={({ target }) => onChange(target.value, target.selectionEnd)}
        className={cn(PROSE_FIELD, "-mx-2 w-[calc(100%+1rem)] font-story text-turn")}
      />
    </div>
  );
}

/** The sections as titled prose, one group per subject. */
function SectionsView({
  value,
  sections,
  labelId,
  onChange,
}: {
  value: string;
  sections: DescriptionSection[];
  labelId: string;
  /** The whole description after an edit, and where the caret stands in it as a field shows it. */
  onChange: (value: string, caret: number) => void;
}) {
  const id = useId();
  /** The margins each edited section is shown with, so white space typed at its edges stays in it. */
  const [margins, setMargins] = useState<Record<string, SectionMargins>>({});
  const groups = groupsOf(sections);
  const whole = textLength(value);

  const field = (section: DescriptionSection, headingId: string | undefined) => {
    const key = `${section.subject ?? ""}/${section.part}`;
    const prose = sectionProse(value, section, margins[key]);
    const stored = value.slice(prose.start, prose.end);
    const text = fieldLines(stored);
    return (
      <SectionField
        key={key}
        label={PART_LABELS.get(section.part) ?? section.part}
        headingId={headingId}
        text={text}
        // What the rest of the description leaves of its limit.
        limit={Math.max(0, CARD_LIMITS.textLength - whole + textLength(text))}
        onChange={(typed, caret) => {
          setMargins((current) => ({ ...current, [key]: prose.margins }));
          onChange(
            replaceRange(
              value,
              prose,
              withStoredLines(stored, typed, CARD_LIMITS.textLength - whole + textLength(stored)),
            ),
            fieldLines(value.slice(0, prose.start)).length + caret,
          );
        }}
      />
    );
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset takes its name from a legend; this group's is the sheet label beside it.
    <div role="group" aria-labelledby={labelId} className="grid min-w-0 gap-6">
      {groups.map(({ subject, sections: own }) => {
        const headingId = groups.length > 1 && subject !== null ? `${id}-${subject}` : undefined;
        return (
          <div key={subject ?? ""} className="grid min-w-0 gap-2">
            {headingId !== undefined && subject !== null && (
              <h3
                id={headingId}
                className={cn(STORY_SECTION_HEADING, "wrap-break-word pb-1 font-normal")}
              >
                {blockTitle(subject)}
              </h3>
            )}
            {own.map((section) => field(section, headingId))}
          </div>
        );
      })}
    </div>
  );
}

export function DescriptionField({
  value,
  name,
  locked,
  onChange,
  children,
}: {
  value: string;
  /** The character's name in a sentence: "this character" while it has none. */
  name: string;
  /** An AI Rework works or is under review: the raw text shows, with its change marks. */
  locked: boolean;
  onChange: (value: string) => void;
  /** What follows the help line in the field's column. */
  children?: ReactNode;
}) {
  const labelId = useId();
  const raw = useRef<HTMLTextAreaElement>(null);
  /** The view chosen on this visit; until then a description with sections opens on them. */
  const [chosen, setChosen] = useState<View | null>(null);
  /** An edit in a section took the sections apart, so the whole text took its place. */
  const [apart, setApart] = useState(false);
  /** Where the caret goes in the raw field once it takes a section's place. */
  const caret = useRef<number | null>(null);
  const parsed = descriptionSections(value);
  const sections = locked || chosen === "text" ? null : parsed;
  const inSections = sections !== null;
  const switchable = parsed !== null && !locked;

  useLayoutEffect(() => {
    const at = caret.current;
    caret.current = null;
    if (inSections || at === null || raw.current === null) return;
    raw.current.setSelectionRange(at, at);
    raw.current.focus();
  }, [inSections]);

  const editSections = (next: string, at: number) => {
    if (descriptionSections(next) === null) {
      caret.current = at;
      setChosen("text");
      setApart(true);
    }
    onChange(next);
  };
  const editText = (next: string) => {
    if (descriptionSections(next) !== null) {
      // Sections that come to stand never take the field's place under the caret.
      setChosen("text");
      setApart(false);
    }
    onChange(next);
  };

  return (
    <section id="s-description" className={SHEET_GRID}>
      {inSections ? (
        <h2 id={labelId} className={sheetLabel("control")}>
          {LABEL}
        </h2>
      ) : (
        <label htmlFor={FIELD_ID} className={sheetLabel(switchable ? "control" : "field")}>
          {LABEL}
        </label>
      )}
      <div className="grid min-w-0 gap-2">
        {switchable && (
          <RadioSegments<View>
            aria-label="Show as"
            value={inSections ? "sections" : "text"}
            onValueChange={setChosen}
            className="mb-1 w-fit grid-cols-2"
          >
            <RadioSegment value="sections">Sections</RadioSegment>
            <RadioSegment value="text">Text</RadioSegment>
          </RadioSegments>
        )}
        <ReviewField field={{ kind: "text", key: "description" }} label={LABEL}>
          {sections !== null ? (
            <SectionsView
              value={value}
              sections={sections}
              labelId={labelId}
              onChange={editSections}
            />
          ) : (
            <AuthoringField
              ref={raw}
              id={FIELD_ID}
              value={value}
              maxLength={CARD_LIMITS.textLength}
              readOnly={locked}
              aria-readonly={locked || undefined}
              onChange={(event) => editText(event.target.value)}
              className={FIELD}
            />
          )}
        </ReviewField>
        {apart && parsed === null && !locked && (
          <p role="status" className={HELP}>
            A tag typed into a section changed the card's structure, so the whole text shows.
            Nothing was lost.
          </p>
        )}
        <p className={HELP}>Who {name} is.</p>
        {children}
      </div>
    </section>
  );
}
