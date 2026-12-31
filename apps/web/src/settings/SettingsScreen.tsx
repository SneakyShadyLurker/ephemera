import {
  castModelOf,
  castReasoningOf,
  DEFAULT_CONTEXT_LIMIT,
  FIGURE_MOTIONS,
  FIGURE_VIEWS,
  figureModelOf,
  figureReasoningOf,
  MEMORY_LIMITS,
  memoryModelOf,
} from "@ephemera/core";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { useFormFactor } from "@/app/form-factor.ts";
import { NoticeCard, NoticeSlot } from "@/app/NoticeCard.tsx";
import { PalettePicker } from "@/app/PalettePicker.tsx";
import { SCROLL_GUTTERS, ScreenHeader, SETTINGS_FRAME } from "@/app/Screen.tsx";
import { ThemeSwitch } from "@/app/ThemeSwitch.tsx";
import {
  ChatIcon,
  FigureIcon,
  InfoIcon,
  MemoryIcon,
  NextIcon,
  SceneIcon,
  SettingsIcon,
  SunIcon,
} from "@/components/icons";
import { ModelSelect } from "@/components/model-select";
import { ReasoningSelect, useEffortChoice } from "@/components/reasoning-select";
import { Button } from "@/components/ui/button";
import { Infotip } from "@/components/ui/infotip";
import { NumberField } from "@/components/ui/number-field";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { SwitchField } from "@/components/ui/switch";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { cn } from "@/lib/cn";
import { formatCount, sentence } from "@/lib/text";
import { HELP, SECTION_HEADING } from "@/sheet/fields.ts";
import { useModelOptions } from "../api.ts";
import { useDrawable } from "../figure/drawable.ts";
import { usePaletteDraftOpen } from "../palettes/draft.ts";
import { PersonaOptions } from "../personas/PersonaSelect.tsx";
import { personasQuery } from "../personas/queries.ts";
import { PortraitLeaf } from "../portraits/Portrait.tsx";
import { useNotReached } from "../signin/hooks.ts";
import { ChatViewPicker } from "./ChatViewPicker.tsx";
import { ContextSize } from "./ContextSize.tsx";
import { useNumberDraft } from "./number-draft.ts";
import { Pictures } from "./Pictures.tsx";
import { PostProcessing } from "./PostProcessing.tsx";
import { ROW_SELECT, SettingGroup, SettingRow, WithUnit } from "./SettingRow.tsx";
import { REFUSED_SETTINGS_COPY } from "./save-history.ts";
import { SECTION_TEXT, SECTIONS, type Section, sectionSchema, shownSection } from "./sections.ts";
import {
  castPatch,
  MEMORY_MODEL,
  memoryPatch,
  REPLY_MODEL,
  retryFailedSettings,
  updateSettings,
  useFailedSettingsSave,
  useRefusedSettingsSave,
  useSetting,
  useSettings,
  useUpdateSettings,
} from "./settings.ts";
import { WindowNote } from "./WindowNote.tsx";
import { SectionLink, useSectionNavigation } from "./window-link.tsx";

const NO_DEFAULT = "none";

const SECTION_ICONS = {
  appearance: SunIcon,
  chat: ChatIcon,
  setup: SettingsIcon,
  memory: MemoryIcon,
  "3d": FigureIcon,
  pictures: SceneIcon,
  kept: InfoIcon,
} as const;

function SectionIcon({ section }: { section: Section }) {
  const Icon = SECTION_ICONS[section];
  return <Icon size={16} className="shrink-0 text-reed" />;
}

/**
 * Settings kept on the server, grouped by category (`sections.ts`): an index
 * beside one open category from tablet up; on phones a list of the
 * categories, each opening on a screen of its own with a back control.
 * Every category stays mounted while Settings is open, so an unfinished
 * palette or workflow import survives a switch. A failed or refused save is
 * reported above whichever category is open. `search.window` is a model a
 * link asked to set a context window for: Model setup opens on it.
 */
export function SettingsScreen({
  search,
  onWindowShown,
}: {
  search: { section?: Section | undefined; window?: string | undefined };
  onWindowShown: () => void;
}) {
  const phone = useFormFactor() === "phone";
  const shown = shownSection(search, phone);
  const { open: openSection, back } = useSectionNavigation();
  const fromList = useLocation({ select: (location) => location.state.settingsList === true });
  const scroller = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<Section, HTMLAnchorElement>());
  const left = useRef<Section | null>(shown);

  // Back on the phone's list, the category just left takes focus.
  useEffect(() => {
    const last = left.current;
    left.current = shown;
    if (shown === null && last !== null) rows.current.get(last)?.focus();
  }, [shown]);

  const open = (next: Section) => {
    openSection(next);
    scroller.current?.scrollTo({ top: 0 });
  };
  const category = shown === null ? null : SECTION_TEXT[shown];
  const hasPaletteDraft = usePaletteDraftOpen();
  const editingPalette = shown === "appearance" && hasPaletteDraft;
  const frame = cn(
    SETTINGS_FRAME,
    editingPalette &&
      "desktop:max-w-[calc(var(--container-index)+var(--gap-index)+var(--container-palette))]",
  );

  return (
    <main className="flex min-w-0 flex-1 flex-col [timeline-scope:--thread]">
      <ScreenHeader
        title={phone && category !== null ? category.label : "Settings"}
        storyTitle={false}
        back={
          phone && category !== null
            ? { label: "Settings", onBack: () => back(fromList), iconOnly: true }
            : undefined
        }
        frame={frame}
        gutters={SCROLL_GUTTERS}
      />
      <div
        ref={scroller}
        data-skip-target=""
        tabIndex={-1}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto outline-none [scroll-timeline:--thread]",
          SCROLL_GUTTERS,
        )}
      >
        <div className={cn(frame, "grid gap-6 pt-4 pb-16 tablet:gap-8 tablet:pt-8")}>
          <SaveAlerts />
          {phone && shown === null && (
            <nav aria-label="Settings categories">
              <ul className="grid divide-y divide-rush border-rush border-b">
                {SECTIONS.map((section) => (
                  <li key={section}>
                    <SectionLink
                      ref={(element) => {
                        if (element === null) rows.current.delete(section);
                        else rows.current.set(section, element);
                      }}
                      section={section}
                      className="press grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 py-4"
                    >
                      <SectionIcon section={section} />
                      <span className="grid gap-0.5">
                        <span className="font-medium text-ink text-lead">
                          {SECTION_TEXT[section].label}
                        </span>
                        <span className={HELP}>{SECTION_TEXT[section].purpose}</span>
                      </span>
                      <NextIcon size={16} className="text-reed" />
                    </SectionLink>
                  </li>
                ))}
              </ul>
            </nav>
          )}
          <Tabs
            orientation="vertical"
            value={shown}
            onValueChange={(next, details) => {
              const section = sectionSchema.safeParse(next);
              if (details.reason === "none" && section.success) open(section.data);
            }}
            className={cn(
              "tablet:grid tablet:grid-cols-[9rem_minmax(0,1fr)] tablet:items-start tablet:gap-x-8 desktop:grid-cols-[var(--container-index)_minmax(0,var(--container-measure))] desktop:gap-x-(--gap-index)",
              editingPalette &&
                "desktop:grid-cols-[var(--container-index)_minmax(0,var(--container-palette))]",
            )}
          >
            <TabsList
              aria-label="Settings categories"
              activateOnFocus={false}
              loopFocus
              className={cn("sticky top-6 self-start", phone && "hidden")}
            >
              {SECTIONS.map((section) => (
                <TabsTab key={section} value={section}>
                  <SectionIcon section={section} />
                  {SECTION_TEXT[section].label}
                </TabsTab>
              ))}
            </TabsList>
            <Panel
              section="appearance"
              phone={phone}
              note="Saved on this server, so a reload or another device keeps your choices."
            >
              <AppearanceSettings />
            </Panel>
            <Panel section="chat" phone={phone}>
              <ChatSettings />
            </Panel>
            <Panel section="setup" phone={phone}>
              <SettingGroup
                title="Context"
                lead={`How much of each model's window a prompt may use, ${formatCount(DEFAULT_CONTEXT_LIMIT)} tokens unless set here.`}
                about={
                  <p>
                    How much of a model's context window a prompt may use; the oldest history is
                    trimmed to fit. A model whose provider reports no window needs one set here
                    before replies can be sent; use the figure the provider documents.
                  </p>
                }
              >
                <ContextSize windowFor={search.window ?? null} onWindowShown={onWindowShown} />
              </SettingGroup>
              <SettingGroup
                title="Post-processing"
                lead="Off for every model unless set here."
                about={
                  <p>
                    Some models refuse system messages between turns, or need turns to alternate
                    strictly. Pick the lightest mode the model accepts; the line under each model
                    says what its mode changes.
                  </p>
                }
              >
                <PostProcessing />
              </SettingGroup>
            </Panel>
            <Panel
              section="memory"
              phone={phone}
              lead="Memory is on for every character; turn it off on a character's sheet."
            >
              <MemorySettings />
              <CastSettings />
            </Panel>
            <Panel section="3d" phone={phone}>
              <ViewerSettings />
              <FigureSettings />
            </Panel>
            <Panel section="pictures" phone={phone}>
              <Pictures />
            </Panel>
            <Panel section="kept" phone={phone}>
              <KeptSettings />
            </Panel>
          </Tabs>
        </div>
      </div>
    </main>
  );
}

/**
 * A category's panel: its title (the header carries it on phones) and lead,
 * then its groups, then a `note` that stays secondary: guidance worth
 * knowing that no setting depends on.
 */
function Panel({
  section,
  phone,
  lead,
  note,
  children,
}: {
  section: Section;
  phone: boolean;
  lead?: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <TabsPanel value={section} keepMounted className="grid min-w-0 gap-8 tablet:col-start-2">
      {/* On phones the header names the category; with no lead, the head leaves the flow. */}
      <div className={cn("grid gap-1", phone && lead === undefined && "sr-only")}>
        <h2 className={cn("font-display text-ink text-title", phone && "sr-only")}>
          {SECTION_TEXT[section].label}
        </h2>
        {lead !== undefined && <p className={HELP}>{lead}</p>}
      </div>
      {children}
      {note !== undefined && <p className={cn(HELP, "-mt-4 tablet:-mt-6")}>{note}</p>}
    </TabsPanel>
  );
}

/** A failed save, with Try again, or a refused one: shown above every category. */
function SaveAlerts() {
  const failed = useFailedSettingsSave();
  const refused = useRefusedSettingsSave();
  const notReachedText = useNotReached();
  // Cleared, the alert folds away with its last words, inert at once.
  return (
    <NoticeSlot value={failed ? "failed" : refused ? "refused" : null}>
      {(alert) =>
        alert === "failed" ? (
          <NoticeCard
            placement="dock"
            role="alert"
            title="Not saved"
            body={`${sentence(notReachedText)}. This tab keeps your choice.`}
            actions={
              <Button variant="outline" onClick={() => void retryFailedSettings()}>
                Try again
              </Button>
            }
          />
        ) : (
          <NoticeCard
            placement="dock"
            role="alert"
            title="Not saved"
            body={REFUSED_SETTINGS_COPY}
          />
        )
      }
    </NoticeSlot>
  );
}

function AppearanceSettings() {
  const paletteLabel = useId();
  const viewLabel = useId();
  const viewHint = useId();
  const drawable = useDrawable(true);
  const atmosphere = useSetting((settings) => settings.atmosphere);
  return (
    <SettingGroup>
      <SettingRow
        label="Theme"
        control="choices"
        about={
          <p>
            Light, dark, or whichever your system is using right now. Match system follows the
            system as it changes through the day.
          </p>
        }
      >
        <ThemeSwitch labelled />
      </SettingRow>
      <SettingRow
        label="Palette"
        labelId={paletteLabel}
        hint="Each palette has a day and a night scheme; Theme picks between them."
        about={
          <p>
            Six palettes come built in. Your palettes holds up to three of your own: start one from
            any palette, change its colours, and Ephemera warns when text would be hard to read but
            never refuses a choice.
          </p>
        }
        control="panel"
      >
        <PalettePicker labelId={paletteLabel} />
      </SettingRow>
      <SettingRow
        label="Character in chat"
        labelId={viewLabel}
        hintId={viewHint}
        hint={
          drawable === false
            ? "This browser can’t draw 3D figures, so its chats show the portrait."
            : "How the character appears beside the story."
        }
        about={
          <p>
            The figure uses the pose and view set under 3D. It is drawn on your device, which loads
            about 18 MB for it the first time. A character without a figure keeps the portrait.
          </p>
        }
        control="panel"
      >
        <ChatViewPicker labelId={viewLabel} hintId={viewHint} />
      </SettingRow>
      <div className="py-3.5">
        <SwitchField
          trailing
          checked={atmosphere}
          onCheckedChange={(on) => updateSettings({ atmosphere: on })}
          label="Atmosphere"
          description="The chat's background leans faintly toward the character portrait's colour."
          about={
            <Infotip label="Atmosphere">
              <p>
                Creating a character with AI does the same with the portrait you pick. Off, the
                palette always shows exactly as chosen.
              </p>
            </Infotip>
          }
        />
      </div>
    </SettingGroup>
  );
}

/** Who a chat starts as and with which model, whose prompts win, and how reasoning shows. */
function ChatSettings() {
  const settings = useSettings();
  const updateSettings = useUpdateSettings();
  const personas = useQuery(personasQuery);
  const personaLabel = useId();
  const modelLabel = useId();
  const list = personas.data ?? [];
  const defaultPersona = list.find((persona) => persona.id === settings.defaultPersonaId);
  const modelOptions = useModelOptions(settings.model);

  return (
    <>
      <SettingGroup title="Starting a chat">
        <SettingRow
          label="Default persona"
          labelId={personaLabel}
          about={
            <p>
              The persona a new chat opens as, unless the character is tied to another one. Without
              a default, a new chat keeps whichever persona you used last.
            </p>
          }
        >
          <Select
            value={defaultPersona?.id ?? NO_DEFAULT}
            onValueChange={(value) =>
              updateSettings({
                defaultPersonaId: typeof value === "string" && value !== NO_DEFAULT ? value : null,
              })
            }
          >
            <SelectTrigger
              aria-labelledby={personaLabel}
              placeholder="No default persona"
              className={cn(ROW_SELECT, "h-11 touch:h-12", defaultPersona && "pl-1.5")}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2.5">
                {defaultPersona && (
                  <PortraitLeaf
                    owner="personas"
                    id={defaultPersona.id}
                    name={defaultPersona.name}
                    version={defaultPersona.portrait}
                    className="w-6"
                  />
                )}
                <span className="truncate">{defaultPersona?.name ?? "No default persona"}</span>
              </span>
            </SelectTrigger>
            <SelectContent label="Personas">
              <PersonaOptions none={NO_DEFAULT} noneLabel="No default persona" personas={list} />
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow
          label="Reply model"
          labelId={modelLabel}
          about={
            <p>
              The model that writes replies, and the one a reload comes back to. The Session panel
              can switch it for the chat in front of you, and a session or sampler preset that names
              a model switches it too.
            </p>
          }
          below={<WindowNote model={settings.model} />}
        >
          <ModelSelect
            labelId={modelLabel}
            options={modelOptions}
            value={settings.model}
            onChange={(model) => updateSettings({ model })}
            className={ROW_SELECT}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Reasoning">
        <div className="py-3.5">
          <SwitchField
            trailing
            checked={settings.reasoningOpen}
            onCheckedChange={(reasoningOpen) => updateSettings({ reasoningOpen })}
            label="Show reasoning open"
            description="A reply's reasoning starts open instead of folded."
            about={
              <Infotip label="Show reasoning open">
                <p>You can still open or fold the reasoning on each reply.</p>
              </Infotip>
            }
          />
        </div>
        <div className="py-3.5">
          <SwitchField
            trailing
            checked={settings.showHiddenReasoning}
            onCheckedChange={(showHiddenReasoning) => updateSettings({ showHiddenReasoning })}
            label="Time hidden reasoning"
            description="When a model keeps its reasoning to itself, say how long it thought."
            about={
              <Infotip label="Time hidden reasoning">
                <p>Only a duration is shown; the model's hidden words are never available.</p>
              </Infotip>
            }
          />
        </div>
      </SettingGroup>
    </>
  );
}

/**
 * How characters remember: the model and effort memory calls use, and the
 * sizes that pace them. Memory is on for every character and is turned off
 * per character, on its sheet.
 */
function MemorySettings() {
  const settings = useSettings();
  const updateSettings = useUpdateSettings();
  const modelLabel = useId();
  const effortLabel = useId();
  const { memoryModel, memoryReasoning } = settings;
  const save = (choice: Parameters<typeof memoryPatch>[0]) => updateSettings(memoryPatch(choice));
  const modelOptions = useModelOptions(memoryModel);
  // Efforts narrow to what the model memory calls go to offers.
  const { efforts, effort } = useEffortChoice(
    memoryModelOf(settings),
    memoryReasoning ?? "provider-default",
  );

  return (
    <SettingGroup>
      <div className="py-3.5">
        <SwitchField
          trailing
          checked={settings.memoryOpening}
          onCheckedChange={(opening) => save({ opening })}
          label="Open new chats where the story left off"
          description="A new chat opens on the memory's opening; the card's greeting is a swipe away."
          about={
            <Infotip label="Open new chats where the story left off">
              <p>
                With memory on, a character writes an opening for its next chat, picking up where
                the last one ended. On, a new chat starts there and the card's own greeting is one
                swipe away. Off, the card's greeting opens every chat; the memory's opening waits on
                the character's memory screen. On by default.
              </p>
            </Infotip>
          }
        />
      </div>
      <SettingRow
        label="Memory model"
        labelId={modelLabel}
        about={<p>The model that writes memories. Uses the reply model unless you pick another.</p>}
        below={<WindowNote model={memoryModel} />}
      >
        <ModelSelect
          labelId={modelLabel}
          options={modelOptions}
          lead={{ value: REPLY_MODEL, label: "The reply's model" }}
          value={memoryModel ?? REPLY_MODEL}
          onChange={(model) => save({ model })}
          className={ROW_SELECT}
        />
      </SettingRow>
      <SettingRow
        label="Memory reasoning effort"
        labelId={effortLabel}
        about={
          <p>
            How long the memory model thinks before it writes. Model default leaves that to the
            model; higher efforts take longer on every memory. Only efforts the chosen model offers
            are listed.
          </p>
        }
      >
        <ReasoningSelect
          labelId={effortLabel}
          efforts={efforts}
          effort={effort}
          onChange={(reasoning) => save({ reasoning })}
          className={ROW_SELECT}
        />
      </SettingRow>
      <MemorySize
        label="Remember every"
        unit="tokens"
        value={settings.memorySpanTokens}
        range={MEMORY_LIMITS.spanTokens}
        step={500}
        onChange={(spanTokens) => save({ spanTokens })}
        about="Writes a memory once this much new story has built up. Lower writes smaller memories more often; higher waits longer between them."
      />
      <MemorySize
        label="Keep recent turns"
        unit="turns"
        value={settings.memoryKeepTurns}
        range={MEMORY_LIMITS.keepTurns}
        step={1}
        onChange={(keepTurns) => save({ keepTurns })}
        about="The newest turns are never folded into a memory, so the scene in play reaches the model whole. Raise it when the model loses the thread of the last exchange; lower it to free room for memories."
      />
      <MemorySize
        label="Recap budget"
        unit="tokens"
        value={settings.memoryRecapTokens}
        range={MEMORY_LIMITS.recapTokens}
        step={500}
        onChange={(recapTokens) => save({ recapTokens })}
        onClear={() => save({ recapTokens: null })}
        about="How much of a chat's memories every prompt carries. Past the budget, the oldest memories merge into a chapter. Empty, Automatic uses the room memory has inside the model's context window; a number caps it."
      />
    </SettingGroup>
  );
}

/**
 * The model and effort of the cast keeper, which keeps track of who is in
 * the scene. Unset, both follow memory's.
 */
function CastSettings() {
  const settings = useSettings();
  const updateSettings = useUpdateSettings();
  const frequencyLabel = useId();
  const modelLabel = useId();
  const effortLabel = useId();
  const { castModel } = settings;
  const save = (choice: Parameters<typeof castPatch>[0]) => updateSettings(castPatch(choice));
  const modelOptions = useModelOptions(castModel);
  // Efforts narrow to what the model cast calls go to offers.
  const { efforts, effort } = useEffortChoice(
    castModelOf(settings),
    castReasoningOf(settings) ?? "provider-default",
  );

  return (
    <SettingGroup
      title="Cast"
      lead="A keeper tracks who is in the scene, how each person looks, what they wear and where they are."
    >
      <SettingRow
        label="Cast updates"
        labelId={frequencyLabel}
        about={
          <p>
            Every two replies saves calls after the greeting and first reply. The cast can lag by
            one reply. Off hides the cast and pauses automatic updates. Memory and your corrections
            stay intact. When you turn it back on, catching up on skipped replies can cost extra.
          </p>
        }
      >
        <Select
          value={settings.castFrequency}
          onValueChange={(castFrequency) => {
            if (castFrequency !== null) updateSettings({ castFrequency });
          }}
        >
          <SelectTrigger
            aria-labelledby={frequencyLabel}
            className={ROW_SELECT}
            placeholder="Every reply"
          >
            {settings.castFrequency === "every"
              ? "Every reply"
              : settings.castFrequency === "paired"
                ? "Every two replies"
                : "Off"}
          </SelectTrigger>
          <SelectContent label="Cast updates">
            <SelectItem value="every">Every reply</SelectItem>
            <SelectItem value="paired">Every two replies</SelectItem>
            <SelectItem value="off">Off</SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow
        label="Cast model"
        labelId={modelLabel}
        about={
          <p>
            Reads the cast sheet and tracks people in the scene. Uses the memory model unless you
            pick another.
          </p>
        }
        below={<WindowNote model={castModel} />}
      >
        <ModelSelect
          labelId={modelLabel}
          options={modelOptions}
          lead={{ value: MEMORY_MODEL, label: "Memory's model" }}
          value={castModel ?? MEMORY_MODEL}
          onChange={(model) => save({ model })}
          className={ROW_SELECT}
        />
      </SettingRow>
      <SettingRow
        label="Cast reasoning effort"
        labelId={effortLabel}
        about={
          <p>
            How long the cast model thinks before it updates the cast. Memory's effort unless set
            here.
          </p>
        }
      >
        <ReasoningSelect
          labelId={effortLabel}
          efforts={efforts}
          effort={effort}
          onChange={(reasoning) => save({ reasoning })}
          follow={{
            label: "Memory's effort",
            chosen: settings.castReasoning === null,
            onChoose: () => save({ reasoning: null }),
          }}
          className={ROW_SELECT}
        />
      </SettingRow>
    </SettingGroup>
  );
}

function ViewerChoice<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint: string;
  value: T;
  options: readonly T[];
  onChange: (choice: T) => void;
}) {
  const labelId = useId();
  const hintId = useId();

  return (
    <SettingRow label={label} labelId={labelId} hint={hint} hintId={hintId}>
      <Select
        value={value}
        onValueChange={(choice) => {
          if (choice !== null) onChange(choice);
        }}
      >
        <SelectTrigger
          aria-labelledby={labelId}
          aria-describedby={hintId}
          className={ROW_SELECT}
          placeholder={label}
        >
          {sentence(value)}
        </SelectTrigger>
        <SelectContent label={label}>
          {options.map((choice) => (
            <SelectItem key={choice} value={choice}>
              {sentence(choice)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

function ViewerSettings() {
  const { figureMotion, figureView } = useSettings();
  const updateSettings = useUpdateSettings();

  return (
    <SettingGroup title="Viewer" lead="Changes you make in the viewer last only until you leave.">
      <ViewerChoice
        label="Default pose"
        hint="The opening animation for individuals and groups."
        value={figureMotion}
        options={FIGURE_MOTIONS}
        onChange={(figureMotion) => updateSettings({ figureMotion })}
      />
      <ViewerChoice
        label="Starting view"
        hint="Automatic uses each pose’s usual framing, including a front view for Standing."
        value={figureView ?? "automatic"}
        options={["automatic", ...FIGURE_VIEWS]}
        onChange={(view) => updateSettings({ figureView: view === "automatic" ? null : view })}
      />
    </SettingGroup>
  );
}

function FigureSettings() {
  const settings = useSettings();
  const updateSettings = useUpdateSettings();
  const modelLabel = useId();
  const effortLabel = useId();
  const modelOptions = useModelOptions(settings.figureModel);
  const { efforts, effort } = useEffortChoice(
    figureModelOf(settings),
    figureReasoningOf(settings) ?? "provider-default",
  );

  return (
    <SettingGroup
      title="Anatomy"
      lead="Use Refresh anatomy to read a saved figure’s measurements again with these settings."
    >
      <SettingRow
        label="Figure extraction model"
        labelId={modelLabel}
        about={
          <p>
            Uses the cast model unless you pick another. Your choice leaves the cast sheet and scene
            updates unchanged.
          </p>
        }
        below={<WindowNote model={settings.figureModel} />}
      >
        <ModelSelect
          labelId={modelLabel}
          options={modelOptions}
          lead={{ value: "", label: "Same as cast" }}
          value={settings.figureModel ?? ""}
          onChange={(model) => updateSettings({ figureModel: model || null })}
          className={ROW_SELECT}
        />
      </SettingRow>
      <SettingRow
        label="Figure reasoning effort"
        labelId={effortLabel}
        about={<p>How long the model thinks when reading a figure’s measurements and features.</p>}
      >
        <ReasoningSelect
          labelId={effortLabel}
          efforts={efforts}
          effort={effort}
          onChange={(figureReasoning) => updateSettings({ figureReasoning })}
          follow={{
            label: "Same as cast",
            chosen: settings.figureReasoning === null,
            onChoose: () => updateSettings({ figureReasoning: null }),
          }}
          className={ROW_SELECT}
        />
      </SettingRow>
    </SettingGroup>
  );
}

/**
 * One of memory's sizes, typed or stepped within its limits. With `onClear`
 * it may be left empty (`value` null), which shows as Automatic.
 */
function MemorySize({
  label,
  unit,
  value,
  range,
  step,
  onChange,
  onClear,
  about,
}: {
  label: string;
  unit: string;
  value: number | null;
  range: { min: number; max: number };
  step: number;
  onChange: (value: number) => void;
  onClear?: () => void;
  about: string;
}) {
  const hintId = useId();
  const draft = useNumberDraft(value, onChange, onClear);
  const limits = `From ${formatCount(range.min)} to ${formatCount(range.max)}.`;
  return (
    <SettingRow
      label={label}
      hint={onClear === undefined ? limits : `Empty is Automatic. ${limits}`}
      hintId={hintId}
      about={<p>{about}</p>}
    >
      <WithUnit unit={unit}>
        <NumberField
          {...draft}
          min={range.min}
          max={range.max}
          step={step}
          largeStep={step * 8}
          label={label}
          describedBy={hintId}
          className="w-40 touch:w-48"
          format={{ maximumFractionDigits: 0 }}
          {...(onClear === undefined ? {} : { placeholder: "Automatic" })}
        />
      </WithUnit>
    </SettingRow>
  );
}

/** What is kept, as two lists: each line's lead words in Ink. */
const KEPT: { title: string; lines: [lead: string, rest: string][] }[] = [
  {
    title: "On this server",
    lines: [
      ["Characters", ", with their portraits."],
      ["Personas and presets", "."],
      ["These settings", ", and the character and persona you chose last."],
      [
        "Each character's memories",
        ": its notebook, the next chat's opening and the scene memories written from its chats, until you forget them.",
      ],
      [
        "Each character's album",
        ": the finished pictures of its chats and the captions you write, until you delete them. An album is on until you turn it off; then no new pictures are kept, and the ones there stay.",
      ],
      ["Each character's cast sheet", ", read from its card alone."],
      ["Figure profiles", ", including measurements, adjustments and applied face matches."],
    ],
  },
  {
    title: "Not saved",
    lines: [
      ["Messages", ", drafts, replies and their reasoning."],
      ["The chat's cast", ", with your corrections."],
      ["The prompts written for pictures", ", and pictures painted while an album is off."],
    ],
  },
];

function KeptSettings() {
  return (
    <div className="grid gap-6">
      <div className="grid gap-8 tablet:grid-cols-2">
        {KEPT.map(({ title, lines }) => (
          <section key={title} className="grid content-start gap-3">
            <h3 className={SECTION_HEADING}>{title}</h3>
            <ul className={`grid gap-2 ${HELP}`}>
              {lines.map(([lead, rest]) => (
                <li key={lead}>
                  <span className="text-ink">{lead}</span>
                  {rest}
                </li>
              ))}
            </ul>
            {title === "Not saved" && (
              <p className="text-note text-ink">
                A reload, closing the tab or Clear ends the chat for good.
              </p>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
