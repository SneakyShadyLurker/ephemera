import { MEMORY_GREETING } from "@ephemera/core";
import { useRef, useState } from "react";
import { useFormFactor, useSlimPhone } from "@/app/form-factor.ts";
import {
  CastIcon,
  ChevronDownIcon,
  ContinueIcon,
  DeleteIcon,
  EditIcon,
  MemoryIcon,
  NextIcon,
  PreviousIcon,
  RegenerateIcon,
  SceneIcon,
} from "@/components/icons";
import { MoreButton } from "@/components/more-button.tsx";
import { Button } from "@/components/ui/button";
import {
  DRAWER_ROW,
  Drawer,
  DrawerCloseIcon,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { KeyHint } from "@/components/ui/key-hint";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { useSignedIn } from "../signin/hooks.ts";
import { openCast, useCastVisible } from "./cast-ui.ts";
import { useDeletionView } from "./deletion-view.tsx";
import { pressScene, SceneButton, useScenePress } from "./Scene.tsx";
import { appendAlternate, swipe } from "./Swipe.tsx";
import { chatStore, useChat } from "./session.ts";
import { type AssistantMessage, canGenerateAlternate, shownReply } from "./store.ts";

/** Compact icon buttons for message actions; 44px on touch. */
const ICON = "size-11";
/**
 * An action with its word where the row has room for all of them and the
 * alternates' pager, else its icon alone; so the first alternate moves none.
 */
const LABELLED = {
  button:
    "size-11 gap-1.5 p-0 text-note touch:p-0 @min-[27rem]/reply-actions:w-auto @min-[27rem]/reply-actions:px-1.5 touch:@min-[27rem]/reply-actions:px-1.5",
  icon: "@min-[27rem]/reply-actions:hidden",
  label: "sr-only @min-[27rem]/reply-actions:not-sr-only",
} as const;
/** The reply footer's occupied slot, also reserved while its controls wait for a reply. */
export const REPLY_ACTION_ROW = "@container/reply-actions flex h-11 items-center gap-1";

const edit = (id: string) => chatStore.getState().startEdit(id);
const remove = (id: string) => chatStore.getState().remove(id);
const removeFrom = (id: string) => chatStore.getState().removeFrom(id);
const removeAlternate = () => chatStore.getState().removeAlternate();

function IconAction({
  label,
  shortcut,
  onClick,
  disabled,
  focusableWhenDisabled,
  children,
}: {
  label: string;
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  focusableWhenDisabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tooltip label={label} {...(shortcut === undefined ? {} : { shortcut })}>
      <Button
        size="icon"
        aria-label={label}
        disabled={disabled}
        focusableWhenDisabled={focusableWhenDisabled}
        onClick={onClick}
        className={ICON}
      >
        {children}
      </Button>
    </Tooltip>
  );
}

/**
 * A message's menu: Edit, Delete and the rest. On the last reply it also
 * holds Replace and, with alternates, Delete this alternate. On the newest
 * message, while the cast has someone to list, Cast opens its record
 * surface at the roster, hung from this menu's button.
 */
function MoreMenu({
  id,
  label,
  busy = false,
  replace,
  alternates = false,
  picture = false,
  className = ICON,
}: {
  id: string;
  label: string;
  busy?: boolean;
  /** The last reply's Replace, and whether it can run now. */
  replace?: { disabled: boolean };
  alternates?: boolean;
  /** Picture this scene, where the row has no room for it. */
  picture?: boolean;
  className?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const view = useDeletionView();
  const deleting = (mutate: () => void) => (view ? view.remove(id, mutate) : mutate());
  // Cast takes focus to its own surface; the closing menu must not take it back.
  const toCast = useRef(false);
  const newest = useChat((state) => state.messages.at(-1)?.id === id);
  const cast = useCastVisible() && newest;
  const scene = useScenePress();
  return (
    <Menu
      onOpenChange={(open) => {
        if (open) toCast.current = false;
      }}
    >
      {/* On its plate everywhere, so every More in the chat reads as the same control. */}
      <MenuTrigger
        render={
          <MoreButton
            ref={trigger}
            aria-label={label}
            disabled={busy}
            className={className}
            data-edit-for={id}
          />
        }
      />
      <MenuContent label={label} finalFocus={() => !toCast.current}>
        <MenuItem onClick={() => edit(id)}>
          <EditIcon size={16} />
          Edit
        </MenuItem>
        {replace && (
          <MenuItem
            disabled={replace.disabled}
            aria-keyshortcuts="Control+Enter"
            onClick={() => void chatStore.getState().regenerate()}
          >
            <RegenerateIcon size={16} />
            <span className="flex-1">Replace this reply</span>
            <KeyHint className="text-meta text-reed">
              <span aria-hidden="true">Ctrl Enter</span>
            </KeyHint>
          </MenuItem>
        )}
        {picture && scene.offered && (
          <MenuItem disabled={scene.disabled} onClick={() => pressScene()}>
            <SceneIcon size={16} />
            Picture this scene
          </MenuItem>
        )}
        {cast && (
          <MenuItem
            onClick={() => {
              toCast.current = true;
              openCast(null, trigger.current);
            }}
          >
            <CastIcon size={16} />
            Cast
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem danger onClick={() => deleting(() => remove(id))}>
          <DeleteIcon size={16} />
          Delete
        </MenuItem>
        {alternates && (
          <MenuItem danger onClick={() => deleting(removeAlternate)}>
            <DeleteIcon size={16} />
            Delete this alternate
          </MenuItem>
        )}
        <MenuItem danger onClick={() => deleting(() => removeFrom(id))}>
          <DeleteIcon size={16} />
          Delete from here
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

/**
 * Kept out of sight while anything is written (the thread is busy) and on the
 * last reply, whose own row has them. Its reserved row also hides More
 * from layout so the phone hairline keeps its full width as writing ends.
 */
const QUIET_WHEN =
  "[[aria-busy=true]_&]:invisible [li:has(+li[data-reply-actions])_&]:hidden [li:has([data-reply-actions],[data-reply-actions-reserved])_&]:hidden";

/**
 * A turn's one More button. Tablet and desktop: just outside the story's
 * right edge, level with the first line, revealed by hover or focus within
 * the turn on fine pointers (and while its menu is open), always shown on
 * touch. Phones (`inPlate`): in the nameplate's row, at the end of the
 * character's hairline or beside the owner's name, so it sticks with the
 * name and a short turn is not followed by a row of its own. Its height
 * hangs outside the row, which keeps the name's line height.
 */
export function TurnActions({
  id,
  speaker,
  inPlate = false,
}: {
  id: string;
  speaker: string;
  inPlate?: boolean;
}) {
  return (
    <div
      className={cn(
        inPlate
          ? "-my-1.5 flex shrink-0 touch:-my-2.5"
          : "absolute top-0.5 -right-11 opacity-0 transition-opacity duration-(--duration-quick) ease-fade group-focus-within:opacity-100 group-hover:opacity-100 has-data-popup-open:opacity-100 touch:opacity-100",
        QUIET_WHEN,
      )}
    >
      <MoreMenu id={id} label={`More actions, ${speaker}`} className="size-9 touch:size-11" />
    </div>
  );
}

const Divider = ({ className }: { className?: string }) => (
  <span aria-hidden="true" className={cn("mr-1.5 h-4 w-px bg-rush", className)} />
);

/**
 * Under the last reply: New reply, Continue (when there is text to continue),
 * Picture this scene and More, which holds Replace, Edit and the deletes. The alternates' pager
 * follows those actions (previous, `2 / 4`, next) only once there are two.
 * One busy policy: nothing here starts while a generation runs.
 */
export function ReplyActions({ message }: { message: AssistantMessage }) {
  const busy = useChat((state) => state.generating);
  // Signed out, stepping still works; anything that generates waits for the session.
  const writable = useSignedIn();
  const continuing = useChat((state) => state.generationMode === "continue");
  const canGenerate = useChat(canGenerateAlternate);
  const reply = shownReply(message);
  const count = message.replies.length;
  const slim = useSlimPhone();
  const atLast = message.shown === count - 1;
  const canContinue =
    reply.text !== "" && reply.status !== "failed" && reply.finishReason !== "content-filter";
  // A reply that failed before any text is replaced in place: New reply would keep it as an empty alternate.
  const newReply =
    reply.status === "failed" && reply.text === "" ? null : (
      <Tooltip label="Write another reply">
        <Button
          variant="quiet"
          disabled={busy || !canGenerate || !writable}
          data-new-reply=""
          onClick={(event) => {
            const button = event.currentTarget;
            const keyboard = event.detail === 0 && document.activeElement === button;
            const turn = button.closest<HTMLElement>("[data-message]");
            const epoch = chatStore.getState().epoch;
            const route = location.href;
            let owned = keyboard;
            const relinquish = () => {
              owned = false;
            };
            const focusChanged = (event: FocusEvent) => {
              if (event.target !== button) relinquish();
            };
            if (keyboard) {
              document.addEventListener("focusin", focusChanged, true);
              document.addEventListener("pointerdown", relinquish, true);
              document.addEventListener("keydown", relinquish, true);
            }
            void appendAlternate().finally(() => {
              // The streaming placeholder unmounts this button. Wait for its replacement's commit.
              requestAnimationFrame(() => {
                document.removeEventListener("focusin", focusChanged, true);
                document.removeEventListener("pointerdown", relinquish, true);
                document.removeEventListener("keydown", relinquish, true);
                const active = document.activeElement;
                const state = chatStore.getState();
                if (
                  owned &&
                  turn?.isConnected &&
                  location.href === route &&
                  state.epoch === epoch &&
                  state.messages.at(-1)?.id === message.id &&
                  (active === null || active === document.body || !active.isConnected)
                ) {
                  turn.querySelector<HTMLButtonElement>("[data-new-reply]")?.focus({
                    preventScroll: true,
                  });
                }
              });
            });
          }}
          className={LABELLED.button}
        >
          <RegenerateIcon size={16} className={LABELLED.icon} />
          <span className={LABELLED.label}>New reply</span>
        </Button>
      </Tooltip>
    );
  const picture = (
    <SceneButton className={LABELLED.button} icon={LABELLED.icon} label={LABELLED.label} />
  );
  return (
    <div className={REPLY_ACTION_ROW}>
      {newReply}
      {continuing ? (
        <p
          className={cn(
            LABELLED.button,
            "flex shrink-0 items-center justify-center whitespace-nowrap text-reed",
          )}
        >
          <ContinueIcon size={16} className={LABELLED.icon} />
          <span className={LABELLED.label}>Continuing…</span>
        </p>
      ) : (
        canContinue && (
          <Tooltip label="Continue this reply" shortcut="Alt Enter">
            <Button
              variant="quiet"
              disabled={busy || !writable}
              onClick={() => void chatStore.getState().continueReply()}
              className={LABELLED.button}
            >
              <ContinueIcon size={16} className={LABELLED.icon} />
              <span className={LABELLED.label}>Continue</span>
            </Button>
          </Tooltip>
        )
      )}
      {!slim && picture}
      <MoreMenu
        id={message.id}
        label="More actions"
        busy={busy}
        replace={{ disabled: !canGenerate || !writable }}
        alternates={count > 1}
        picture={slim && count > 1}
      />
      {/* Last on the narrowest phones, where the pager then takes its place and nothing else moves. */}
      {slim && count === 1 && picture}
      {count > 1 && (
        <Divider className={cn("shrink-0", count >= 100 && "@max-[24rem]/reply-actions:hidden")} />
      )}
      {count > 1 ? (
        <fieldset className="flex shrink-0 items-center gap-0">
          <legend className="sr-only">Replies</legend>
          <IconAction
            label="Previous reply"
            onClick={() => void swipe(-1)}
            disabled={busy || message.shown === 0}
            focusableWhenDisabled
          >
            <PreviousIcon size={16} />
          </IconAction>
          <span
            className="grid shrink-0 text-center text-meta text-reed tabular-nums"
            style={{
              gridTemplateColumns: `${String(count).length}ch auto ${String(count).length}ch`,
            }}
          >
            <span aria-hidden="true">{message.shown + 1}</span>
            <span aria-hidden="true" className="whitespace-pre">
              {" / "}
            </span>
            <span aria-hidden="true">{count}</span>
            <span className="sr-only">
              Reply {message.shown + 1} of {count}
            </span>
          </span>
          <IconAction
            label="Next reply"
            onClick={() => void swipe(1)}
            disabled={busy || atLast}
            focusableWhenDisabled
          >
            <NextIcon size={16} />
          </IconAction>
        </fieldset>
      ) : null}
    </div>
  );
}

/**
 * What the picker calls a greeting: the story as the memory goes on with it
 * by that, the card's own by their place among themselves.
 */
export function greetingLabel(replies: AssistantMessage["replies"], shown: number): string {
  const continued = replies[0]?.greetingKey === MEMORY_GREETING;
  if (continued && shown === 0) return "Your story so far";
  const first = continued ? 1 : 0;
  const own = replies.length - first;
  return own === 1 ? "The card's greeting" : `Greeting ${shown + 1 - first} of ${own}`;
}

/** The first line or so of a greeting, for the picker. */
const opening = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Under the greeting while it is the whole chat: its alternates, stepped by
 * the arrows or picked by their opening lines (a menu; a sheet on phones),
 * and Picture this scene. Swiping stops at the last greeting.
 */
export function GreetingActions({ message }: { message: AssistantMessage }) {
  const phone = useFormFactor() === "phone";
  const busy = useChat((state) => state.generating);
  const count = message.replies.length;
  const label = greetingLabel(message.replies, message.shown);
  return (
    <div className="flex flex-wrap items-center gap-y-1 tablet:gap-x-2">
      {count > 1 && (
        <fieldset className="flex items-center tablet:gap-3">
          <legend className="sr-only">Greetings</legend>
          <IconAction
            label="Previous greeting"
            onClick={() => void swipe(-1)}
            disabled={busy || message.shown === 0}
            focusableWhenDisabled
          >
            <PreviousIcon size={16} />
          </IconAction>
          {phone ? (
            <GreetingSheet message={message} label={label} />
          ) : (
            <GreetingMenu message={message} label={label} />
          )}
          <IconAction
            label="Next greeting"
            onClick={() => void swipe(1)}
            disabled={busy || message.shown === count - 1}
            focusableWhenDisabled
          >
            <NextIcon size={16} />
          </IconAction>
        </fieldset>
      )}
      <div className="flex items-center gap-0.5">
        {count > 1 && <Divider />}
        <SceneButton
          className="h-11 px-2 text-note max-tablet:size-11 max-tablet:p-0 touch:px-2 max-tablet:touch:p-0"
          icon="tablet:hidden"
          label="max-tablet:sr-only"
        />
        <MoreMenu id={message.id} label="More actions" busy={busy} />
      </div>
    </div>
  );
}

/** A greeting's number among the card's own; the memory mark for the story it goes on with. */
function GreetingMark({ replies, index }: { replies: AssistantMessage["replies"]; index: number }) {
  const continued = replies[0]?.greetingKey === MEMORY_GREETING;
  return (
    <span className="pt-px text-note text-reed tabular-nums">
      {continued && index === 0 ? (
        <>
          <MemoryIcon size={16} className="mt-0.5" />
          <span className="sr-only">Your story so far: </span>
        </>
      ) : (
        index + (continued ? 0 : 1)
      )}
    </span>
  );
}

const PICKER_ROW =
  "grid min-h-11 grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-x-2 py-2 text-ui [&>span:last-child]:line-clamp-2";

function GreetingMenu({ message, label }: { message: AssistantMessage; label: string }) {
  return (
    <Menu>
      <MenuTrigger render={<Button size="text" variant="quiet" className="gap-1.5 tabular-nums" />}>
        {label}
        <ChevronDownIcon size={16} />
      </MenuTrigger>
      <MenuContent
        label="Greetings"
        align="start"
        className="max-h-[min(20rem,var(--available-height))]"
      >
        <MenuRadioGroup
          value={message.shown}
          onValueChange={(value) => chatStore.getState().pickGreeting(Number(value))}
        >
          {message.replies.map((reply, index) => (
            <MenuRadioItem
              key={reply.id}
              value={index}
              className="h-auto min-h-11 items-start py-2"
            >
              <span className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2">
                <GreetingMark replies={message.replies} index={index} />
                <span className="line-clamp-2">{opening(reply.text)}</span>
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

function GreetingSheet({ message, label }: { message: AssistantMessage; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Drawer open={open} onOpenChange={setOpen} swipeDirection="down" showSwipeHandle>
      <Button
        size="text"
        variant="quiet"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="gap-1.5 tabular-nums"
      >
        {label}
        <ChevronDownIcon size={16} />
      </Button>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>Greetings</DrawerTitle>
          <DrawerCloseIcon label="Close greetings" />
        </DrawerHeader>
        <ol
          aria-label="Greetings"
          className="grid overflow-y-auto px-2 pt-2 pb-[calc(1rem+env(safe-area-inset-bottom))]"
        >
          {message.replies.map((reply, index) => (
            <li key={reply.id}>
              <button
                type="button"
                aria-current={index === message.shown ? "true" : undefined}
                onClick={() => {
                  chatStore.getState().pickGreeting(index);
                  setOpen(false);
                }}
                className={cn(
                  DRAWER_ROW,
                  PICKER_ROW,
                  "px-2.5",
                  index === message.shown && "bg-surface-selected hover:bg-surface-selected",
                )}
              >
                <GreetingMark replies={message.replies} index={index} />
                <span className="text-ink">{opening(reply.text)}</span>
              </button>
            </li>
          ))}
        </ol>
      </DrawerContent>
    </Drawer>
  );
}
