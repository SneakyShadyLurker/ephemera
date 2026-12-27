import { Collapsible } from "@base-ui/react/collapsible";
import { offeredEfforts, type SceneWorkflow, type StoredSamplerPreset } from "@ephemera/core";
import { skipToken, type UseQueryResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, type RefObject, useId, useState } from "react";
import { canDock, useCanDock, useFocusAcrossLayout, useFormFactor } from "@/app/form-factor.ts";
import { InlineStatus, NoticeSlot } from "@/app/NoticeCard.tsx";
import { setSessionOpen, useUi } from "@/app/ui.ts";
import { CloseIcon, SamplerIcon } from "@/components/icons";
import { ModelSelect } from "@/components/model-select";
import { ReasoningSelect, useEffortChoice } from "@/components/reasoning-select";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DisclosureChevron, SUMMARY_LINE } from "@/components/ui/disclosure";
import {
  Drawer,
  DrawerCloseIcon,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  PANEL_TITLE,
} from "@/components/ui/drawer";
import {
  LEAF_TRIGGER,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  TRIGGER,
} from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { formatCount } from "@/lib/text";
import { useContextWindow, useModelInfo, useModelOptions } from "../api.ts";
import { charactersQuery } from "../characters/queries.ts";
import { WorkflowPicker, WorkflowSelect } from "../creator/WorkflowSelect.tsx";
import { PersonaSelect } from "../personas/PersonaSelect.tsx";
import {
  bindCharacter,
  boundPersona,
  personasQuery,
  refreshPersonas,
} from "../personas/queries.ts";
import { PortraitLeaf } from "../portraits/Portrait.tsx";
import {
  effortInPlace,
  type PresetKind,
  presetsQuery,
  REASONING_LABELS,
  samplerSummary,
} from "../presets/queries.ts";
import { useSetting, useSettings, useUpdateSettings } from "../settings/settings.ts";
import { WindowLink } from "../settings/window-link.tsx";
import { EXPLANATION, FIELD_LABEL } from "../sheet/fields.ts";
import { useNotReached } from "../signin/hooks.ts";
import { useChatCharacter, useChatPersona } from "./character.ts";
import {
  pictureQuery,
  sceneWorkflowQuery,
  setWorkflowOverride,
  useWorkflowOverride,
} from "./picture-workflow.ts";
import { setReasoningOverride, useReasoningOverride } from "./reasoning-override.ts";
import { useStartChat } from "./StartChat.tsx";

/** Session's sheet, below the docked width. */
export const SESSION_SHEET = "[data-session-sheet]";
/** Session docked beside the thread. */
const SESSION_DOCK = "[data-session-dock]";
const FIRST_CONTROL = 'a[href], button, [tabindex="0"], select, input, textarea';

/**
 * Session settings for this chat. Docked beside the thread on wide desktops,
 * a side sheet on tablets and narrower desktops, a bottom sheet on phones.
 */
export function SessionPanel({ toggle }: { toggle: RefObject<HTMLButtonElement | null> }) {
  const open = useUi((state) => state.sessionOpen);
  const formFactor = useFormFactor();
  const docked = useCanDock();
  // Docking swaps the aside for a sheet, or back: focus inside Session stays inside it.
  useFocusAcrossLayout(docked, (lost) => {
    if (lost.closest(`${SESSION_DOCK}, ${SESSION_SHEET}`) === null) return null;
    const panel = document.querySelector<HTMLElement>(docked ? SESSION_DOCK : SESSION_SHEET);
    return panel?.querySelector<HTMLElement>(FIRST_CONTROL);
  });

  if (docked) {
    return (
      <Collapsible.Root open={open} className="contents">
        <Collapsible.Panel
          render={<aside />}
          aria-labelledby="session-title"
          data-session-dock=""
          data-leaving={open ? undefined : ""}
          inert={!open}
          className="dock-side shrink-0 overflow-clip"
        >
          <div className="flex h-full w-entries flex-col border-rush border-l bg-surface">
            <DrawerHeader>
              <h2 id="session-title" className={PANEL_TITLE}>
                Session
              </h2>
              <Button
                size="icon"
                aria-label="Close Session"
                onClick={() => {
                  setSessionOpen(false);
                  // The panel leaves with its button; focus returns to the toggle.
                  toggle.current?.focus();
                }}
              >
                <CloseIcon />
              </Button>
            </DrawerHeader>
            <SessionFields />
          </div>
        </Collapsible.Panel>
      </Collapsible.Root>
    );
  }

  const phone = formFactor === "phone";
  return (
    <Drawer
      open={open}
      onOpenChange={setSessionOpen}
      swipeDirection={phone ? "down" : "right"}
      showSwipeHandle={phone}
    >
      {/*
       * Gone because the window now docks Session, the sheet leaves focus to the dock
       * (`useFocusAcrossLayout`) instead of returning it to the toggle after it.
       */}
      <DrawerContent data-session-sheet="" finalFocus={() => !canDock()}>
        <DrawerHeader>
          <DrawerTitle>Session</DrawerTitle>
          <DrawerCloseIcon label="Close Session" />
        </DrawerHeader>
        <SessionFields />
      </DrawerContent>
    </Drawer>
  );
}

function SessionFields() {
  return (
    // One shrinkable column: a long name truncates in its trigger instead of widening the panel.
    <div className="grid grow grid-cols-[minmax(0,1fr)] content-start gap-5 overflow-y-auto bg-canvas px-5 pt-5 pb-[calc(1.25rem+var(--safe-bottom))]">
      <CharacterField />
      <PersonaField />
      <hr className="border-rush" />
      <SamplerPresetField />
      <ReasoningField />
      <PromptPresetField />
      <ModelField />
      <ImageModelField />
    </div>
  );
}

/**
 * A labelled Session field; the label names its control through
 * `aria-labelledby`. A `note` folds under its `summary` line.
 */
function Field({
  label,
  note,
  summary,
  status,
  children,
}: {
  label: string;
  note?: ReactNode;
  summary?: string;
  status?: ReactNode;
  children: (labelId: string) => ReactNode;
}) {
  const labelId = useId();
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <span id={labelId} className={FIELD_LABEL}>
        {label}
      </span>
      {children(labelId)}
      {status && <InlineStatus as="p">{status}</InlineStatus>}
      {note && (
        <details className="disclosure">
          <summary className={SUMMARY_LINE}>
            <DisclosureChevron />
            {summary}
          </summary>
          <p className={EXPLANATION}>{note}</p>
        </details>
      )}
    </div>
  );
}

/** Leaving for the gallery: a sheet over the chat closes, so it does not reopen over the next one. */
const leaveSession = () => {
  if (!canDock()) setSessionOpen(false);
};

/**
 * Who the chat is with, chosen in the gallery: the row shows the character
 * and opens the gallery, where each card's Chat starts a chat with it. No
 * character starts a chat without one, asking first as any switch does.
 */
function CharacterField() {
  const characters = useQuery(charactersQuery);
  const current = useChatCharacter();
  const { start, dialog } = useStartChat();
  const rowId = useId();
  // An empty library has nothing to switch to: the note points to where characters come from.
  const empty = characters.data?.length === 0;

  return (
    <Field label="Character">
      {(labelId) => (
        <>
          <Link
            to="/characters"
            onClick={leaveSession}
            aria-labelledby={`${labelId} ${rowId}`}
            className={cn(TRIGGER, current && LEAF_TRIGGER.trigger)}
          >
            <span id={rowId} className="flex min-w-0 flex-1 items-center gap-3">
              {current && (
                <PortraitLeaf
                  id={current.id}
                  name={current.name}
                  version={current.portrait}
                  className={LEAF_TRIGGER.leaf}
                />
              )}
              <span className={cn("min-w-0 flex-1 truncate", !current && "text-reed")}>
                {current?.name ?? "No character"}
              </span>{" "}
              <span className="shrink-0 pr-1 text-note text-reed">
                {current ? "Change" : "Choose"}
              </span>
            </span>
          </Link>
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <p className={EXPLANATION}>
              {empty ? (
                <>
                  No characters yet. Add one in{" "}
                  <Link
                    to="/characters"
                    onClick={leaveSession}
                    className={buttonVariants({ variant: "link", size: "inline" })}
                  >
                    Characters
                  </Link>
                  .
                </>
              ) : (
                "Switching starts a new chat."
              )}
            </p>
          </div>
          {current && (
            <div className="flex flex-wrap items-center gap-x-2">
              <Button size="text" className="-ml-2" onClick={() => start(null, "")}>
                Remove character
              </Button>
              <p className={EXPLANATION}>New chats start without a character</p>
            </div>
          )}
          {dialog}
        </>
      )}
    </Field>
  );
}

/**
 * Who the user is. Changing persona keeps the chat; each turn keeps the
 * persona it was sent as. "Always use with" binds the persona to the
 * character, taking it from another persona if needed.
 */
function PersonaField() {
  const queryClient = useQueryClient();
  const personas = useQuery(personasQuery);
  const persona = useChatPersona();
  const character = useChatCharacter();
  const [moved, setMoved] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const notReachedText = useNotReached();
  const list = personas.data ?? [];
  const bound = character ? boundPersona(personas.data, character.id) : null;

  const bind = async (checked: boolean) => {
    if (!character || !persona) return;
    const holder = list.find((other) => other.id === bound && other.id !== persona.id);
    const ok = await bindCharacter(character.id, checked ? persona.id : null);
    setFailed(!ok);
    if (!ok) return;
    setMoved(
      checked && holder
        ? `${character.name} now goes with ${persona.name}, no longer with ${holder.name}.`
        : null,
    );
    await refreshPersonas(queryClient);
  };

  return (
    <div className="grid gap-2">
      <Field
        label="Persona"
        note="Changing persona keeps the chat. Your next messages are cued as the new persona."
        summary="Keeps this chat"
      >
        {(labelId) => <PersonaSelect labelId={labelId} onChosen={() => setMoved(null)} />}
      </Field>
      {character && persona && (
        <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-ink text-ui touch:min-h-11">
          <Checkbox
            checked={bound === persona.id}
            onCheckedChange={(checked) => void bind(checked)}
          />
          <span>Always use with {character.name}</span>
        </label>
      )}
      {/* The grid's gap moves inside the slot, so it folds away with the line. */}
      <NoticeSlot
        className="-mt-2"
        value={
          failed
            ? ({ kind: "alert", text: `Not changed: ${notReachedText}.` } as const)
            : moved
              ? ({ kind: "status", text: moved } as const)
              : null
        }
      >
        {(notice) => (
          <p
            role={notice.kind}
            className={cn(
              "text-pretty pt-2 text-note",
              notice.kind === "alert" ? "text-ember" : "text-reed",
            )}
          >
            {notice.text}
          </p>
        )}
      </NoticeSlot>
    </div>
  );
}

/**
 * A preset select of the Session panel: the listed presets, the chosen one
 * (only a listed preset is shown as chosen; its id is never shown as a
 * name), its Edit link, and Try again while the first load failed.
 */
function PresetField<T extends { id: string; name: string }>({
  kind,
  label,
  note,
  summary,
  status,
  presets,
  chosen,
  onChoose,
  description,
}: {
  kind: PresetKind;
  label: string;
  note: string | undefined;
  summary: string;
  status?: ReactNode;
  presets: UseQueryResult<T[]>;
  chosen: T | undefined;
  onChoose: (preset: T) => void;
  description?: (preset: T) => string;
}) {
  return (
    <Field label={label} note={note} summary={summary} status={status}>
      {(labelId) => (
        <div className="flex items-center gap-1">
          <PresetSelect
            labelId={labelId}
            label={label}
            presets={presets}
            chosen={chosen}
            onChoose={onChoose}
            {...(description && { description })}
          />
          {chosen && (
            <Link
              to={kind === "sampler" ? "/presets/sampler/$id" : "/presets/prompt/$id"}
              params={{ id: chosen.id }}
              aria-label={`Edit ${chosen.name}`}
              className={buttonVariants({ className: "px-2.5" })}
            >
              Edit
            </Link>
          )}
          {presets.isError && presets.data === undefined && (
            <Button variant="outline" onClick={() => void presets.refetch()}>
              Try again
            </Button>
          )}
        </div>
      )}
    </Field>
  );
}

/** The preset list itself, as a field (Session) or set in a line of words (beside the composer). */
function PresetSelect<T extends { id: string; name: string }>({
  labelId,
  label,
  presets,
  chosen,
  onChoose,
  look = "field",
  description,
}: {
  labelId: string;
  label: string;
  presets: UseQueryResult<T[]>;
  chosen: T | undefined;
  onChoose: (preset: T) => void;
  look?: "field" | "inline";
  description?: (preset: T) => string;
}) {
  const list = presets.data ?? [];
  return (
    <Select
      value={chosen?.id ?? null}
      items={Object.fromEntries(list.map((preset) => [preset.id, preset.name]))}
      onValueChange={(value) => {
        const preset = list.find((option) => option.id === value);
        if (preset) onChoose(preset);
      }}
    >
      <SelectTrigger
        aria-labelledby={labelId}
        look={look}
        leading={
          look === "inline" && (
            <SamplerIcon size={16} className="shrink-0 text-reed tablet:hidden" />
          )
        }
        caption={look === "inline" ? "Sampler" : undefined}
        captionId={look === "inline" ? labelId : undefined}
        placeholder={look === "inline" ? "None" : presetPlaceholder(presets)}
      />
      <SelectContent
        label={`${label}s`}
        {...(look === "inline" && { className: "w-[min(20rem,var(--available-width))]" })}
      >
        {list.map((preset) => (
          <SelectItem
            key={preset.id}
            value={preset.id}
            {...(description && {
              description: description(preset),
              descriptionClassName: "line-clamp-2 wrap-anywhere",
            })}
          >
            {preset.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * The chat's sampler preset and how choosing one is saved: a preset that
 * names a model switches the chat to it, and its reasoning replaces the
 * tab's override. Session and the composer's line both choose through it.
 */
function useSamplerChoice() {
  const presets = useQuery(presetsQuery("sampler"));
  const settings = useSettings();
  const updateSettings = useUpdateSettings();
  const chosen = presets.data?.find((preset) => preset.id === settings.samplerPresetId);
  // Choosing a preset applies it in full: its model, and its reasoning over the tab's.
  const choose = (preset: StoredSamplerPreset) => {
    setReasoningOverride(null);
    updateSettings({
      samplerPresetId: preset.id,
      ...(preset.values.model === null ? {} : { model: preset.values.model }),
    });
  };
  return { presets, chosen, choose };
}

/** The sampler preset set in a line of words, as the composer shows it; it chooses as Session does. */
export function SamplerPresetSelect({ labelId }: { labelId: string }) {
  const { presets, chosen, choose } = useSamplerChoice();
  return (
    <PresetSelect
      labelId={labelId}
      label="Sampler preset"
      presets={presets}
      chosen={chosen}
      onChoose={choose}
      look="inline"
      description={(preset) => samplerSummary(preset.values)}
    />
  );
}

/**
 * How replies are drawn. A preset that names a model switches the chat to it;
 * an effort the chat's model does not offer goes as the nearest lower one it
 * offers, else as its default, and this says so while the tab's Reasoning
 * follows the preset.
 */
function SamplerPresetField() {
  const { presets, chosen, choose } = useSamplerChoice();
  const settings = useSettings();
  const model = useModelInfo(settings.model);
  const override = useReasoningOverride();
  const named = chosen?.values.model ?? null;
  const effort = chosen?.values.reasoning;
  const overridden =
    chosen && named !== null && settings.model !== null && named !== settings.model;
  const unsupported =
    chosen &&
    override === null &&
    model !== undefined &&
    effort !== undefined &&
    !offeredEfforts(model).includes(effort);
  const status = (
    <>
      {overridden && `${chosen.name} names ${named}; this chat now uses ${settings.model}.`}
      {overridden && unsupported && " "}
      {unsupported &&
        `${chosen.name} asks for ${REASONING_LABELS[effort].toLowerCase()} reasoning; ${model.id} doesn't offer it, so ${effortInPlace(model, effort) ?? "none"} is sent.`}
    </>
  );
  return (
    <PresetField
      kind="sampler"
      label="Sampler preset"
      note={chosen ? samplerSummary(chosen.values, false) : undefined}
      summary="Reply settings"
      status={overridden || unsupported ? status : undefined}
      presets={presets}
      chosen={chosen}
      onChoose={choose}
      description={(preset) => samplerSummary(preset.values)}
    />
  );
}

/**
 * The reasoning effort of this tab's replies, over the sampler preset's:
 * never saved, so a reload, or choosing a sampler preset, follows the
 * preset again. An effort the chat's model does not offer goes as the nearest
 * lower one it offers, else as its default.
 */
function ReasoningField() {
  const settings = useSettings();
  const { chosen } = useSamplerChoice();
  const override = useReasoningOverride();
  const model = useModelInfo(settings.model);
  const { efforts, effort } = useEffortChoice(
    settings.model,
    override ?? chosen?.values.reasoning ?? "provider-default",
  );
  const unsupported =
    override !== null && model !== undefined && !offeredEfforts(model).includes(override);
  return (
    <Field
      label="Reasoning"
      note="Overrides the sampler preset's reasoning in this tab. A reload, or choosing a sampler preset, returns to the preset's."
      summary="Applies in this tab"
      status={
        unsupported
          ? `${model.id} doesn't offer ${REASONING_LABELS[override].toLowerCase()} reasoning, so ${effortInPlace(model, override) ?? "none"} is sent.`
          : undefined
      }
    >
      {(labelId) => (
        <ReasoningSelect
          labelId={labelId}
          efforts={efforts}
          effort={effort}
          onChange={setReasoningOverride}
          follow={{
            label: "Preset's effort",
            chosen: override === null,
            onChoose: () => setReasoningOverride(null),
          }}
          className="max-w-none tablet:w-full"
        />
      )}
    </Field>
  );
}

/** What a preset select says when no listed preset is chosen. */
const presetPlaceholder = (list: { isPending: boolean; isError: boolean; data?: unknown }) =>
  list.isPending
    ? "Loading presets…"
    : list.isError && list.data === undefined
      ? "Presets could not be loaded"
      : "Choose a preset";

function ModelField() {
  const settings = useSettings();
  const { model } = settings;
  const options = useModelOptions(model);
  const updateSettings = useUpdateSettings();
  const window = useContextWindow(model, settings);
  const windowNote =
    window === null
      ? ""
      : window === "loading"
        ? ""
        : window.limit === "owner"
          ? ` Context ${formatCount(window.tokens)} of ${formatCount(window.model)} tokens, limited in Settings.`
          : window.limit === "default"
            ? ` Context ${formatCount(window.tokens)} of ${formatCount(window.model)} tokens, the default limit; Settings can change it.`
            : ` Context window ${formatCount(window.tokens)} tokens${window.source === "owner" ? ", set by you" : ""}.`;

  return (
    <Field
      label="Model"
      status={
        window === null && model !== null ? (
          <>
            No known context window: <WindowLink model={model}>set one</WindowLink> to send.
          </>
        ) : undefined
      }
      note={`Used for every reply from now on, and kept after a reload.${windowNote}`}
      summary="Applies to future replies"
    >
      {(labelId) => (
        <ModelSelect
          labelId={labelId}
          options={options}
          value={model}
          onChange={(chosen) => updateSettings({ model: chosen })}
          className="max-w-none tablet:w-full"
        />
      )}
    </Field>
  );
}

/** Why pictures are painted with the workflow shown. */
const MATCH_NOTES: Record<NonNullable<SceneWorkflow["match"]>, string> = {
  chosen: "Chosen for this character in this tab.",
  workflow: "The portrait was painted with this workflow.",
  model: "The portrait's own workflow isn't available. This one paints with the same image model.",
  family: "The portrait's own workflow isn't available. This one is of the same model family.",
  default: "Nothing close to the portrait's workflow is available, so this is your default.",
};

/**
 * The workflow pictures are painted with; shown only with an image backend
 * set. A character whose portrait Ephemera painted follows that portrait, and
 * a choice here holds for it in this tab. Otherwise this is the setting
 * Describe's Workflow saves.
 */
function ImageModelField() {
  const backend = useSetting((settings) => settings.comfyuiBaseUrl) !== "";
  const saved = useSetting((settings) => settings.comfyuiWorkflow);
  const characterId = useSetting((settings) => settings.characterId);
  const characters = useQuery(charactersQuery);
  const character = characters.data?.find(({ id }) => id === characterId);
  // Only a portrait can say what it was painted with.
  const portrait = character?.portrait ?? null;
  const portrayed =
    backend && character !== undefined && portrait !== null
      ? { id: character.id, portrait }
      : undefined;
  const override = useWorkflowOverride(portrayed);
  const own = useQuery(
    portrayed === undefined
      ? { queryKey: ["scene-workflow", "none"], queryFn: skipToken }
      : sceneWorkflowQuery(portrayed, pictureQuery(override, saved)),
  );
  if (!backend) return null;
  const { data } = own;
  // Until the character and its portrait's record are known, a choice could land in Settings by mistake.
  if (characterId !== null && characters.data === undefined) {
    return (
      <Field
        label="Image model"
        status={characters.isError ? "Couldn't load the character." : undefined}
      >
        {(labelId) => (
          <WorkflowSelect
            labelId={labelId}
            disabled
            actionLabel={characters.isError ? "Not checked" : "Checking the portrait…"}
            className="max-w-none tablet:w-full"
          />
        )}
      </Field>
    );
  }
  if (portrayed !== undefined && data?.match !== null) {
    const following = data === undefined ? override === undefined : data.match !== "chosen";
    const held = data === undefined && following;
    return (
      <Field
        label="Image model"
        note="Paints this character's pictures. A choice here holds in this tab; a reload returns to the portrait's."
        summary="Applies to this character"
        status={
          data !== undefined
            ? MATCH_NOTES[data.match]
            : own.isError
              ? "Couldn't check what painted the portrait. Open Session again to retry."
              : undefined
        }
      >
        {(labelId) => (
          <WorkflowPicker
            labelId={labelId}
            value={data?.workflow ?? override?.workflow ?? saved}
            onChoose={(workflow) => setWorkflowOverride(portrayed, workflow)}
            follow={{
              label: "Same as the portrait",
              chosen: following,
              onChoose: () => setWorkflowOverride(portrayed, null),
            }}
            disabled={held}
            {...(held
              ? { actionLabel: own.isError ? "Not checked" : "Checking the portrait…" }
              : {})}
            className="max-w-none tablet:w-full"
          />
        )}
      </Field>
    );
  }
  return (
    <Field
      label="Image model"
      note="Paints scene pictures and new portraits from now on, and kept after a reload."
      summary="Applies to future pictures"
    >
      {(labelId) => <WorkflowSelect labelId={labelId} className="max-w-none tablet:w-full" />}
    </Field>
  );
}

/** What is sent, in which order: the preset that builds every prompt. */
function PromptPresetField() {
  const presets = useQuery(presetsQuery("prompt"));
  const settings = useSettings();
  const updateSettings = useUpdateSettings();
  return (
    <PresetField
      kind="prompt"
      label="Prompt preset"
      note="Builds the prompt of every reply from now on."
      summary="Builds each reply’s prompt"
      presets={presets}
      chosen={presets.data?.find((preset) => preset.id === settings.promptPresetId)}
      onChoose={(preset) => updateSettings({ promptPresetId: preset.id })}
    />
  );
}
