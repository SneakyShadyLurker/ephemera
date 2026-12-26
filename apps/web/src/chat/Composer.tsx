import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { InlineStatus } from "@/app/NoticeCard.tsx";
import { isSoftKeyboardOpen } from "@/app/soft-keyboard.ts";
import { uiStore, useUi } from "@/app/ui.ts";
import { InspectIcon, SendIcon, StopIcon, WriteForMeIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { isComposing } from "@/lib/keys.ts";
import { UPSTREAM_NOTE } from "@/lib/text";
import { useContextWindow } from "../api.ts";
import { currentSettings, useSetting, useSettings } from "../settings/settings.ts";
import { useSignedIn } from "../signin/hooks.ts";
import { signIn } from "../signin/signin.ts";
import { ChatChoices } from "./ChatChoices.tsx";
import { useChatCharacter, useChatPersona } from "./character.ts";
import { focusComposer } from "./composer-focus.ts";
import { SCRIPT_FRAME } from "./frame.ts";
import { retryGreeting } from "./greetings.ts";
import { focusModelNotice, MODEL_NOTICE_BODY, useModelBlocker } from "./ModelNotice.tsx";
import { registerNewChatFocus } from "./new-chat-focus.ts";
import { IMPERSONATION_REFUSAL, REFUSAL_NOTE } from "./refusal.ts";
import { chatStore, useChat } from "./session.ts";
import { awaitsGreeting, type ImpersonationNote, type MacroNotice } from "./store.ts";

/** Send and Stop crossfade in place. */
const SWAP = "grid fade-quick";

/** Stop stays inert this long after it replaces Send, so a double-click on Send cannot stop the reply. */
const STOP_GUARD_MS = 400;

/** The composer's field, for the chat keys and focus return; its label stays free to change. */
export const COMPOSER = "textarea[data-composer]";

const IMPERSONATION_NOTE: Record<NonNullable<ImpersonationNote>["status"], string> = {
  stopped: "Write for me stopped; the draft keeps what it wrote.",
  failed: "Write for me failed; nothing more was written.",
  length: "Write for me reached the output limit. The draft keeps what it wrote.",
};

/** Why nothing went out, or a reply's macros were not filled; the draft is always kept. Never the message itself. */
const MACRO_NOTICE: Record<MacroNotice, string> = {
  limit: "Not sent: its macros go past their limits. Your draft is kept.",
  empty: "Not sent: its macros leave nothing to send. Your draft is kept.",
  unavailable:
    "Not sent: the chosen character, persona, presets or model settings didn't load. Try again.",
  changed:
    "Not sent: the chat, or the chosen character, persona, presets or model settings, changed meanwhile. Try again.",
  window: `${REFUSAL_NOTE.context_window_unknown} Your draft is kept.`,
  output: "The reply's macros go past their limits: it is kept as the model wrote it, unfilled.",
};

export function Composer({ field }: { field: RefObject<HTMLTextAreaElement | null> }) {
  const settings = useSettings();
  const { model } = settings;
  // Without a model or a known window nothing can be sent; ModelNotice says why and offers the way out.
  const window = useContextWindow(model, settings);
  // Signed out, nothing can be generated until the session is back; the draft stays editable.
  const signedIn = useSignedIn();
  const sendable = model !== null && window !== null && signedIn;
  // While the notice above says why Send cannot work, the field and Send are described by it.
  const blocked = useModelBlocker().blocker !== null;
  const arrivalReady = !blocked && model !== null && window !== null && window !== "loading";
  const describedBy = blocked ? MODEL_NOTICE_BODY : undefined;
  const characterId = useSetting((current) => current.characterId);
  const { send } = chatStore.getState();
  /** Whether focus last left the field for Send, whose tap ends the typing. Never the element: it may be an edited turn. */
  const sendTookFocus = useRef(false);

  useLayoutEffect(
    () =>
      registerNewChatFocus((arrival) => {
        const node = field.current;
        const state = chatStore.getState();
        const current = currentSettings();
        const ui = uiStore.getState();
        const active = document.activeElement;
        if (
          !matchMedia("(pointer: fine)").matches ||
          state.epoch !== arrival.epoch ||
          current.characterId !== arrival.characterId ||
          characterId !== arrival.characterId ||
          current.model !== model ||
          signIn.store.getState().phase !== "active" ||
          !arrivalReady ||
          state.generating ||
          ui.navOpen ||
          ui.inspectorOpen ||
          ui.eventsOpen ||
          !node?.isConnected ||
          node.disabled ||
          !node.checkVisibility({ visibilityProperty: true }) ||
          node.closest('[inert], [hidden], [aria-hidden="true"]') ||
          (active !== null && active !== document.body && active.isConnected)
        )
          return;
        // Closing surfaces retain focus ownership until they unmount, including inert popups.
        const surfaces = document.querySelectorAll<HTMLElement>(
          ':modal, :popover-open, dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="drawer-popup"], [data-portrait-viewer]',
        );
        if ([...surfaces].some((surface) => surface.checkVisibility({ visibilityProperty: true })))
          return;
        node.focus({ preventScroll: true });
      }),
    [field, characterId, model, arrivalReady],
  );

  return (
    <form
      className={cn(
        SCRIPT_FRAME,
        "shrink-0 pb-[calc(0.75rem+var(--safe-bottom))] tablet:pb-[calc(1.25rem+var(--safe-bottom))] short:pb-[max(0.5rem,var(--safe-bottom))] sliver:pb-0",
      )}
      onSubmit={(event) => {
        event.preventDefault();
        const typing = document.activeElement === field.current || sendTookFocus.current;
        sendTookFocus.current = false;
        void send();
        // An on-screen keyboard leaves, so the reply has the screen to be read on, and Send never
        // raises one: on touch the field takes focus back only if it had it.
        if (isSoftKeyboardOpen()) field.current?.blur();
        else if (typing) field.current?.focus({ preventScroll: true });
        else focusComposer(field.current);
      }}
      onBlur={({ target, relatedTarget }) => {
        sendTookFocus.current =
          (target as EventTarget) === field.current &&
          relatedTarget instanceof HTMLButtonElement &&
          relatedTarget.type === "submit";
      }}
    >
      <div className="grid gap-1.5">
        <ComposerNotices />
        {/* An inset outline leaves the message row aligned with the story. */}
        <div className="writing-desk grid min-w-0 short:grid-cols-[fit-content(45%)_minmax(0,1fr)] rounded-xl bg-surface shadow-leaf outline-1 -outline-offset-1 outline-control-edge transition-[outline-color,box-shadow] duration-(--duration-tint-quick) ease-fade focus-within:shadow-focus focus-within:outline-dusk-line">
          <div className="flex min-w-0 items-end gap-1 p-2 sliver:py-0">
            <ComposerField field={field} blocked={blocked} describedBy={describedBy} />
            <ComposerActions field={field} sendable={sendable} describedBy={describedBy} />
          </div>
          <ChatChoices />
        </div>
      </div>
    </form>
  );
}

function ComposerNotices() {
  const generating = useChat((state) => state.generating);
  const impersonating = useChat((state) => state.generationMode === "impersonate");
  const impersonation = useChat((state) => state.impersonation);
  const macroNotice = useChat((state) => state.macroNotice);
  // Only while the chat still waits for the greeting: once it is under way the greeting is past.
  const greetingFailed = useChat((state) => state.greetingFailed && awaitsGreeting(state));
  const inspectorUnavailable = useUi((state) => state.inspectorUnavailable);
  const persona = useChatPersona();

  const status = impersonating
    ? `Writing ${persona ? `${persona.name}'s` : "your"} next message…`
    : impersonation === null
      ? null
      : impersonation.refusal !== undefined
        ? IMPERSONATION_REFUSAL[impersonation.refusal]
        : impersonation.upstream !== undefined && impersonation.status === "failed"
          ? impersonation.upstream === "upstream_busy" && impersonation.retryAfterS
            ? `Write for me failed. The model is busy. Try again in ${impersonation.retryAfterS}s.`
            : `Write for me failed. ${UPSTREAM_NOTE[impersonation.upstream]}`
          : IMPERSONATION_NOTE[impersonation.status];
  const notSent = macroNotice === null || generating ? null : MACRO_NOTICE[macroNotice];

  return (
    <>
      {status && (
        <InlineStatus
          as="p"
          key={status}
          role="status"
          className="flex items-center gap-2 pl-1 fade-quick"
        >
          <WriteForMeIcon size={16} className="shrink-0" />
          {status}
        </InlineStatus>
      )}
      {notSent && (
        <InlineStatus as="p" key={notSent} role="status" className="pl-1 fade-quick">
          {notSent}
        </InlineStatus>
      )}
      {greetingFailed && !generating && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-1 fade-quick">
          <InlineStatus as="p" role="status" className="min-w-0 flex-1">
            The greeting didn't load: the chosen character, persona or presets didn't load.
          </InlineStatus>
          <Button variant="outline" onClick={retryGreeting}>
            Try again
          </Button>
        </div>
      )}
      {inspectorUnavailable && (
        <InlineStatus as="p" role="status" className="flex items-center gap-2 pl-1 fade-quick">
          <InspectIcon size={16} className="shrink-0" />
          The prompt inspector didn't load; a reload brings it back and ends the chat.
        </InlineStatus>
      )}
    </>
  );
}

/** Owns the live `draft` subscription so keystrokes never re-render ChatChoices or buttons. */
function ComposerField({
  field,
  blocked,
  describedBy,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  blocked: boolean;
  describedBy: string | undefined;
}) {
  const draft = useChat((state) => state.draft);
  const generating = useChat((state) => state.generating);
  const impersonating = useChat((state) => state.generationMode === "impersonate");
  const character = useChatCharacter();
  const empty = useChat((state) => state.messages.length === 0);
  const [focused, setFocused] = useState(false);
  const { setDraft, send, stop, startEdit } = chatStore.getState();
  const lit = focused && !impersonating && draft !== "";

  // Toggle `data-composer-lit` only when focused-and-nonempty flips, avoiding
  // `:has(textarea:focus:not(:placeholder-shown))` ancestor invalidation on every keystroke.
  useLayoutEffect(() => {
    const node = field.current;
    const desk = node?.closest<HTMLElement>(".writing-desk");
    const main = node?.closest<HTMLElement>("main");
    desk?.toggleAttribute("data-composer-lit", lit);
    main?.toggleAttribute("data-composer-lit", lit);
    return () => {
      desk?.removeAttribute("data-composer-lit");
      main?.removeAttribute("data-composer-lit");
    };
  }, [field, lit]);

  // When Write for me finishes, the draft is the user's to edit: focus lands at its end.
  const wasImpersonating = useRef(false);
  useEffect(() => {
    if (wasImpersonating.current && !impersonating) {
      const node = field.current;
      if (focusComposer(node)) node?.setSelectionRange(node.value.length, node.value.length);
    }
    wasImpersonating.current = impersonating;
  }, [impersonating, field]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const composing = isComposing(event);
    // Ctrl, Cmd and Alt with Enter are the chat's shortcuts (regenerate, continue), not Send.
    const modified = event.ctrlKey || event.metaKey || event.altKey;
    if (event.key === "Enter" && !event.shiftKey && !modified && !composing) {
      // An on-screen keyboard has no Shift+Enter: its Return writes the new line, and Send sends.
      if (isSoftKeyboardOpen()) return;
      event.preventDefault();
      // Nothing can go out yet: Enter goes to the notice's way out instead of doing nothing.
      if (blocked && focusModelNotice()) return;
      void send();
    } else if (event.key === "Escape" && generating) {
      event.preventDefault();
      stop();
    } else if (
      event.key === "ArrowUp" &&
      draft === "" &&
      !generating &&
      !event.shiftKey &&
      !event.altKey &&
      !composing
    ) {
      // Chat keys: Up edits the last message, Ctrl+Up (Cmd+Up) your last one.
      const { messages } = chatStore.getState();
      const mine = event.ctrlKey || event.metaKey;
      const message = mine ? messages.findLast((other) => other.role === "user") : messages.at(-1);
      if (message === undefined) return;
      event.preventDefault();
      startEdit(message.id, "text", true);
    }
  };

  const placeholder = character
    ? `Write to ${character.name}`
    : empty
      ? "Write the first line"
      : "Write your reply";

  if (impersonating) {
    return (
      // Read-only while the model writes it, with the caret every stream carries.
      <div
        aria-live="off"
        className="caret-after max-h-[min(12rem,28dvh)] min-h-9 flex-1 self-center overflow-y-auto py-1.5 pl-2.5 text-ink text-turn whitespace-pre-wrap wrap-break-word touch:py-2.5"
      >
        <p>{draft}</p>
      </div>
    );
  }

  return (
    <textarea
      data-composer=""
      data-skip-target=""
      ref={field}
      aria-label="Message"
      aria-describedby={describedBy}
      placeholder={placeholder}
      value={draft}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={onKeyDown}
      autoComplete="off"
      rows={1}
      className={cn(
        "max-h-[min(12rem,28dvh)] min-h-9 min-w-0 flex-1 resize-none self-center bg-transparent py-1.5 pl-2.5 text-ink text-turn placeholder:text-reed focus-visible:outline-none touch:min-h-11 touch:py-2.5",
        // Empty, one line: long names in the placeholder never grow the composer.
        draft === "" ? "[field-sizing:fixed] placeholder:truncate" : "[field-sizing:content]",
      )}
    />
  );
}

/** Subscribes only to boolean emptiness so typing past the first character skips button re-renders. */
function ComposerActions({
  field,
  sendable,
  describedBy,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  sendable: boolean;
  describedBy: string | undefined;
}) {
  const generating = useChat((state) => state.generating);
  const draftEmpty = useChat((state) => state.draft === "");
  // An empty draft goes too when the prompt preset sends its Send If Empty text instead.
  const canSend = useChat((state) => state.draft.trim() !== "") && sendable;
  const { stop, impersonate } = chatStore.getState();

  // When Stop leaves the slot while it has focus, focus goes back to the field, not the page.
  const slotHadFocus = useRef(false);
  useEffect(() => {
    if (!generating && slotHadFocus.current && document.activeElement === document.body) {
      focusComposer(field.current);
    }
  }, [generating, field]);

  const trackFocus = {
    onFocus: () => {
      slotHadFocus.current = true;
    },
    onBlur: () => {
      slotHadFocus.current = false;
    },
  };

  return (
    <>
      {!generating && (
        <Tooltip
          label={draftEmpty ? "Write for me" : "Write for me works on an empty draft"}
          side="top"
        >
          <Button
            size="icon"
            aria-label="Write for me"
            disabled={!sendable || !draftEmpty}
            onClick={() => void impersonate()}
          >
            <WriteForMeIcon />
          </Button>
        </Tooltip>
      )}
      {/* One slot: Send, or Stop while anything is written. */}
      <div className="grid w-20 shrink-0 *:col-start-1 *:row-start-1 *:*:w-full tablet:w-24">
        {generating ? (
          <span key="stop" className={SWAP}>
            <StopButton onStop={stop} {...trackFocus} />
          </span>
        ) : (
          <span key="send" className={SWAP}>
            <Button
              type="submit"
              variant="primary"
              className="gap-1.5 px-2 disabled:bg-surface-selected disabled:text-reed data-disabled:bg-surface-selected data-disabled:text-reed touch:px-2"
              disabled={!canSend}
              aria-describedby={describedBy}
              {...trackFocus}
            >
              Send
              <SendIcon size={16} />
            </Button>
          </span>
        )}
      </div>
    </>
  );
}

function StopButton({
  onStop,
  ...focusHandlers
}: {
  onStop: () => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), STOP_GUARD_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Button
      type="button"
      variant="outline"
      disabled={!armed}
      // Looks ready at once; only the first 400ms of clicks are ignored.
      className="gap-1.5 px-2 disabled:border-control-edge disabled:text-ink touch:px-2"
      onClick={onStop}
      {...focusHandlers}
    >
      <StopIcon size={16} />
      Stop
    </Button>
  );
}
