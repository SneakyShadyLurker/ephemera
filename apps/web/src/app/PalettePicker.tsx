import { Collapsible } from "@base-ui/react/collapsible";
import {
  builtInBase,
  CUSTOM_SLOTS,
  type CustomPalette,
  type CustomSlot,
  customPaletteId,
  customPaletteSlot,
  isCustomPalette,
  PALETTE_CHOICES,
  PALETTES,
  type PaletteChoice,
} from "@ephemera/core";
import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type ReactNode, useId, useRef, useState, ViewTransition } from "react";
import { EditIcon, PlusIcon } from "@/components/icons";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Radio, RadioGroup } from "@/components/ui/radio-group";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { oneOf } from "@/lib/one-of.ts";
import { readBuiltIn, SCHEME_CLASS } from "../palettes/derive.ts";
import {
  closeDraft,
  currentDraft,
  editSaved,
  startDraft,
  usePaletteDraftEditingSlot,
  usePaletteDraftName,
  usePaletteDraftNewSlot,
  usePaletteDraftSession,
} from "../palettes/draft.ts";
import { PaletteEditor } from "../palettes/PaletteEditor.tsx";
import { customPalettesQuery } from "../palettes/queries.ts";
import { BUILT_IN_NAMES } from "../palettes/roles.ts";
import { NoticeSlot } from "./NoticeCard.tsx";
import { useScheme, useTheme } from "./theme.tsx";

/**
 * Keeps arrow keys on a button inside a radio group: the group would take
 * them to move to, and choose, another palette.
 */
const keepArrows = (event: KeyboardEvent) => {
  if (event.key.startsWith("Arrow")) event.stopPropagation();
};

const isChoice = oneOf(PALETTE_CHOICES);

/** A palette's name on screen: a built-in's, or the player's own. */
function paletteName(id: PaletteChoice, customs: readonly CustomPalette[]): string {
  if (!isCustomPalette(id)) return BUILT_IN_NAMES[id];
  return customs.find((custom) => customPaletteId(custom.slot) === id)?.name ?? "Your palette";
}

/** A palette's two schemes: a built-in's as styles.css resolves them, or a saved one's. */
function paletteColours(id: PaletteChoice, customs: readonly CustomPalette[]) {
  const saved = customs.find((custom) => customPaletteId(custom.slot) === id);
  if (saved !== undefined) return { light: saved.light, dark: saved.dark };
  return readBuiltIn(builtInBase(id));
}

/**
 * A miniature of the palette's sky over water. Day and night show the
 * same landscape in the palette's surface, text, accent and highlights.
 * Each half scopes the palette's tokens
 * itself, beside its own `color-scheme`: the production build rewrites
 * `light-dark()` into variables that resolve where a token is declared, so
 * tokens declared on a shared parent would follow the window's scheme in
 * both halves. It reads the `-base` surfaces rather than the app's tinted ones.
 */
function Scheme({ palette, scheme }: { palette: PaletteChoice; scheme: "light" | "dark" }) {
  return (
    <div
      data-palette={palette}
      className={cn(SCHEME_CLASS[scheme], "grid min-w-0 place-items-center bg-(--canvas-base)")}
    >
      <svg
        viewBox="0 0 90 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
        className="size-full"
      >
        {scheme === "light" ? (
          <circle cx="31" cy="31" r="13" className="fill-dusk" />
        ) : (
          <path d="M66 16a14 14 0 1 0 9 23 14 14 0 0 1-9-23Z" className="fill-dusk" />
        )}
        <path d="M0 49 24 61 47 43 90 61V100H0Z" className="fill-(--surface-base)" />
        <path d="M0 49 24 61 47 43 90 61" className="fill-none stroke-reed" />
        <path d="M0 66H90M31 70H59M38 74H52" className="stroke-ink" strokeLinecap="round" />
        <circle cx="33" cy="88" r="3" className="fill-(--tone-rose)" />
        <circle cx="45" cy="88" r="3" className="fill-(--tone-sage)" />
        <circle cx="57" cy="88" r="3" className="fill-(--tone-iris)" />
      </svg>
    </div>
  );
}

/** A palette's day and night side by side, each in its own colours. */
function Swatch({ palette }: { palette: PaletteChoice }) {
  return (
    <div
      aria-hidden="true"
      className="grid aspect-[16/9] grid-cols-2 overflow-hidden rounded-lg border border-rush"
    >
      <Scheme palette={palette} scheme="light" />
      <Scheme palette={palette} scheme="dark" />
    </div>
  );
}

const TILE = "grid gap-2 rounded-xl border border-rush bg-surface p-1.5 pb-2";

/** A choosable palette: its swatch, radio and name, the whole tile one label. */
function PaletteTile({
  value,
  name,
  editing = false,
  action,
}: {
  value: PaletteChoice;
  name: string;
  editing?: boolean;
  action?: ReactNode;
}) {
  return (
    <div className="relative min-w-0">
      <label
        className={cn(
          TILE,
          "press cursor-pointer hover:bg-surface-hover has-data-checked:border-dusk-line has-data-checked:shadow-[0_0_0_1px_var(--dusk-line)]",
          editing && "border-dashed border-dusk-line",
        )}
      >
        <Swatch palette={value} />
        <span
          className={cn(
            "flex min-w-0 items-center gap-2 px-1 text-ink text-ui",
            action !== undefined && (editing ? "pr-14 touch:min-h-11" : "pr-11 touch:min-h-11"),
          )}
        >
          <Radio value={value} />
          <span className="truncate">{name}</span>
        </span>
      </label>
      {action}
    </div>
  );
}

/**
 * Settings > Appearance > Palette, named by the row's label (`labelId`):
 * the six built-ins and, in a row that
 * opens below them, up to three of the player's own: one choice over two
 * radio groups in a 3x3 grid (2 columns on phones). Saved ones are edited in place; the
 * one New tile starts another from any palette. Opening an editor while
 * another has unsaved changes asks first.
 */
export function PalettePicker({ labelId }: { labelId: string }) {
  const { palette, setPalette } = useTheme();
  const scheme = useScheme();
  const list = useQuery(customPalettesQuery);
  const customs = list.data ?? [];
  const draftSession = usePaletteDraftSession();
  const newDraftSlot = usePaletteDraftNewSlot();
  const editingSlot = usePaletteDraftEditingSlot();
  const hasDraft = draftSession !== null;
  const [open, setOpen] = useState(() => isCustomPalette(palette));
  const [pending, setPending] = useState<(() => void) | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const ownLabelId = useId();
  const answerId = useId();

  /** Runs `act` at once, or after the player agrees to discard the draft's unsaved changes. */
  const guard = (act: () => void) => {
    if (currentDraft()?.dirty === true) setPending(() => act);
    else act();
  };
  const openEditor = (act: () => void) =>
    guard(() => {
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      act();
    });
  // Focus returns to what opened the editor, or, once that is gone (a New
  // tile that became the saved palette), to the row above the palettes.
  const closeEditor = () => {
    closeDraft();
    const back = opener.current?.isConnected ? opener.current : trigger.current;
    opener.current = null;
    back?.focus();
  };

  const saved = (slot: CustomSlot) => customs.find((custom) => custom.slot === slot);
  const freeSlot = CUSTOM_SLOTS.find((slot) => saved(slot) === undefined);
  const selected = isCustomPalette(palette) ? saved(customPaletteSlot(palette)) : undefined;
  const names = customs.map((custom) => custom.name);
  const answer =
    names.length === 0
      ? "None yet. Start one from any palette above."
      : selected !== undefined && !open
        ? `Using ${selected.name}.`
        : names.length === CUSTOM_SLOTS.length
          ? `${names.join(", ")}. All three slots are used.`
          : `${names.join(", ")}.`;

  const startFrom = (slot: CustomSlot, base: PaletteChoice) =>
    openEditor(() =>
      startDraft(slot, paletteName(base, customs), base, paletteColours(base, customs), scheme),
    );

  return (
    <div className="grid gap-2">
      {/* Only a change of theme crossfades. One for the sample's text as it loads would swallow what is typed or clicked meanwhile. */}
      <ViewTransition update={{ theme: "auto", default: "none" }}>
        {/*
          Two radio groups over one choice, in reading order: the built-ins, the
          row that opens the player's own, then those. The grid holds both, so
          they line up as one 3x3 (2 columns on phones).
        */}
        <Collapsible.Root
          open={open || hasDraft}
          onOpenChange={setOpen}
          className="grid grid-cols-2 gap-3 tablet:grid-cols-3"
        >
          <RadioGroup<PaletteChoice>
            aria-labelledby={labelId}
            value={palette}
            onValueChange={(next) => {
              if (isChoice(next) && next !== palette) setPalette(next);
            }}
            className="contents"
          >
            {PALETTES.map((value) => (
              <PaletteTile key={value} value={value} name={BUILT_IN_NAMES[value]} />
            ))}
          </RadioGroup>
          <Collapsible.Trigger
            ref={trigger}
            aria-describedby={answerId}
            className="col-span-full -mx-2 grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 rounded-md px-2 py-2.5 text-left row touch:min-h-14"
          >
            <span className="grid min-w-0 gap-0.5">
              <span id={ownLabelId} className="font-medium text-ink text-ui">
                Your palettes
              </span>
              <span id={answerId} className="text-pretty text-note text-reed">
                {answer}
              </span>
            </span>
            <DisclosureChevron className="mt-0.5 text-reed" />
          </Collapsible.Trigger>
          <Collapsible.Panel
            inert={!(open || hasDraft)}
            className="col-span-full -m-1 unfold grid grid-cols-subgrid"
          >
            <div className="col-span-full grid grid-cols-subgrid gap-3 p-1">
              <RadioGroup<PaletteChoice>
                aria-labelledby={ownLabelId}
                value={palette}
                onValueChange={(next) => {
                  if (isChoice(next) && next !== palette) setPalette(next);
                }}
                className="contents"
              >
                {CUSTOM_SLOTS.map((slot) => {
                  const custom = saved(slot);
                  if (newDraftSlot === slot) return <DraftTile key={slot} slot={slot} />;
                  if (custom !== undefined) {
                    const editing = editingSlot === slot;
                    return (
                      <PaletteTile
                        key={slot}
                        value={customPaletteId(slot)}
                        name={custom.name}
                        editing={editing}
                        action={
                          editing ? (
                            <span className="pointer-events-none absolute right-3 bottom-3 text-meta text-reed">
                              Editing
                            </span>
                          ) : (
                            <Tooltip label="Edit" side="top">
                              <Button
                                size="icon"
                                aria-label={`Edit ${custom.name}`}
                                className="absolute right-1 bottom-1 size-8 touch:size-11"
                                onKeyDown={keepArrows}
                                onClick={() => openEditor(() => editSaved(custom, scheme))}
                              >
                                <EditIcon size={16} />
                              </Button>
                            </Tooltip>
                          )
                        }
                      />
                    );
                  }
                  // The one way to a new palette, once the saved ones are known.
                  if (slot !== freeSlot || newDraftSlot !== null || !list.isSuccess) return null;
                  return (
                    <NewTile
                      key={slot}
                      customs={customs}
                      current={palette}
                      onChoose={(base) => startFrom(slot, base)}
                    />
                  );
                })}
              </RadioGroup>
            </div>
          </Collapsible.Panel>
        </Collapsible.Root>
      </ViewTransition>
      {/* Closed or saved, the editor folds away with its last contents, inert at once. */}
      <NoticeSlot value={draftSession}>
        {(session) => (
          <PaletteEditor
            key={session}
            customs={customs}
            onClose={closeEditor}
            coloursOf={(base) => paletteColours(base, customs)}
            nameOf={(base) => paletteName(base, customs)}
          />
        )}
      </NoticeSlot>
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(next) => !next && setPending(null)}
        title="Discard this palette?"
        description="Its changes are not saved. Discarding puts the palette back as it was."
        confirm="Discard"
        cancel="Keep editing"
        onConfirm={() => {
          const act = pending;
          setPending(null);
          closeDraft();
          act?.();
        }}
      />
    </div>
  );
}

/** A palette being made, not saved yet: its live swatch, not choosable. */
function DraftTile({ slot }: { slot: CustomSlot }) {
  const name = usePaletteDraftName();
  return (
    <div className={cn(TILE, "border-dashed border-dusk-line")}>
      <Swatch palette={customPaletteId(slot)} />
      <span className="flex min-w-0 items-center gap-2 px-1 text-ink text-ui">
        <span className="truncate">{name.trim() || "New palette"}</span>
        <span className="ml-auto shrink-0 text-meta text-reed">Editing</span>
      </span>
    </div>
  );
}

/** The one place a new palette starts: a menu of every palette to start from. */
function NewTile({
  customs,
  current,
  onChoose,
}: {
  customs: readonly CustomPalette[];
  current: PaletteChoice;
  onChoose: (base: PaletteChoice) => void;
}) {
  const builtIns = PALETTES.map((id) => ({ id, name: BUILT_IN_NAMES[id] }));
  const own = customs.map((custom) => ({ id: customPaletteId(custom.slot), name: custom.name }));
  const item = ({ id, name }: { id: PaletteChoice; name: string }) => (
    <MenuItem key={id} onClick={() => onChoose(id)}>
      <span className="flex-1">{name}</span>
      {id === current && <span className="text-meta text-reed">In use</span>}
    </MenuItem>
  );
  return (
    <Menu>
      <MenuTrigger
        onKeyDown={keepArrows}
        className={cn(TILE, "press cursor-pointer text-left hover:bg-surface-hover")}
      >
        <span
          aria-hidden="true"
          className="grid aspect-[16/9] grid-cols-2 overflow-hidden rounded-lg border border-rush"
        >
          <span />
          <span className="border-rush border-l" />
        </span>
        <span className="flex items-center gap-2 px-1 text-ink text-ui">
          <PlusIcon size={16} className="text-reed" />
          New palette
        </span>
      </MenuTrigger>
      <MenuContent label="Start from" align="start">
        <p className="px-2.5 pt-1.5 pb-1 text-meta text-reed">Start from</p>
        {builtIns.map(item)}
        {own.length > 0 && <MenuSeparator />}
        {own.map(item)}
      </MenuContent>
    </Menu>
  );
}
