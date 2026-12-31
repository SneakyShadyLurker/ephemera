import { formatLocationLine } from "@ephemera/core";
import { Component, lazy, type ReactNode, Suspense, useState } from "react";
import { useFormFactor } from "@/app/form-factor.ts";
import { InlineStatus, NoticeSlot } from "@/app/NoticeCard.tsx";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { modelBusyText, sentence, UPSTREAM_NOTE } from "@/lib/text";
import { useSetting } from "../settings/settings.ts";
import { WindowLink } from "../settings/window-link.tsx";
import { useSignedIn } from "../signin/hooks.ts";
import { speakerName, useChatCharacter, usePersona } from "./character.ts";
import { useStoryPortrait } from "./character-view.tsx";
import { EditField } from "./EditField.tsx";
import { loadMarkdown } from "./markdown-chunk.ts";
import { PhotoOffer } from "./PhotoOffer.tsx";
import { PictureColumn, Presence } from "./Presence.tsx";
import { Previously } from "./Previously.tsx";
import { HiddenReasoning, Reasoning } from "./Reasoning.tsx";
import { REFUSAL_NOTE, WINDOW_UNKNOWN } from "./refusal.ts";
import { SceneButton, useScenePress } from "./Scene.tsx";
import { SwipeFrame } from "./Swipe.tsx";
import { chatStore, useChat } from "./session.ts";
import { type AssistantMessage, type MessageStatus, type Reply, shownReply } from "./store.ts";
import { GreetingActions, REPLY_ACTION_ROW, ReplyActions, TurnActions } from "./TurnActions.tsx";

// The Markdown renderer loads apart from the page; the thread preloads it on mount.
const Markdown = lazy(() => loadMarkdown().then((module) => ({ default: module.Markdown })));

/**
 * If the renderer chunk fails to load or a message cannot be rendered, the
 * message still shows, as plain text, instead of taking down the chat.
 */
class PlainTextFallback extends Component<
  { text: string; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <PlainText text={this.props.text} /> : this.props.children;
  }
}

function PlainText({ text }: { text: string }) {
  return <p className="whitespace-pre-wrap">{text}</p>;
}

const STATUS_NOTE: Partial<Record<MessageStatus, string>> = {
  stopped: "Stopped.",
  waiting: "The reply hasn't started yet.",
};

/** A reply whose connection dropped while the server kept writing it (held-stream.ts). */
const RECONNECTING_NOTE = "Connection lost. Reconnecting.";

/**
 * A failed reply says what happened, apart from a stop: cut off once text
 * had arrived, and why (the rest could not be read, the provider answered
 * with an error, else the connection dropped); before any text, whether the
 * server was out of reach, the connection dropped, the reply could not be
 * read, or the provider answered with an error.
 */
const cutNote = (reply: Reply) =>
  reply.failure === "unreadable"
    ? "The reply was cut off: the rest could not be read."
    : reply.failure === "provider"
      ? "The reply was cut off: the model's provider answered with an error."
      : "The reply was cut off: the connection dropped.";

const failedNote = (reply: Reply) =>
  reply.text !== ""
    ? cutNote(reply)
    : reply.failure === "unreachable"
      ? "No reply: the server couldn't be reached."
      : reply.failure === "stream"
        ? "No reply: the connection dropped."
        : reply.failure === "unreadable"
          ? "No reply: the reply could not be read."
          : reply.failure === undefined
            ? "No reply."
            : "No reply: the model's provider answered with an error.";

/**
 * Who speaks, named at the start of each turn: the character in the
 * display face with a rule to the story's edge, the owner in
 * the interface sans, a quiet label over their slip. It stays at
 * the top of the view while its turn scrolls past. Assistive technology and
 * find-in-page hear the name once, with the qualifier and the colon.
 */
export function Nameplate({
  voice,
  name,
  qualifier = "",
  writing = false,
  actions,
  className,
}: {
  voice: "story" | "line";
  name: string;
  qualifier?: string;
  /** The reply is being written with no portrait in view: light passes along the hairline. */
  writing?: boolean;
  /** On phones, the turn's More: at the hairline's end, or beside the owner's name. */
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div data-speaker="" data-voice={voice} className={cn("nameplate", className)}>
      <p className="nameplate-name">
        {name}
        <span className="sr-only">{`${qualifier}: `}</span>
      </p>
      {voice === "story" && (
        <span aria-hidden="true" data-nameplate-rule="">
          <span data-nameplate-line="">{writing && <span className="lamplight-edge" />}</span>
        </span>
      )}
      {actions}
    </div>
  );
}

/**
 * The owner's nameplate: a turn keeps the persona it was sent as, under the
 * name it had then, renamed or deleted since; without one, "You".
 */
function PersonaNameplate({
  personaId,
  name,
  actions,
}: {
  personaId: string | null | undefined;
  name?: string | undefined;
  actions?: ReactNode;
}) {
  const persona = usePersona(personaId);
  const speaker = speakerName(personaId, name, persona);
  return speaker === undefined ? (
    <Nameplate voice="line" name="You" actions={actions} />
  ) : (
    <Nameplate voice="line" name={speaker} qualifier=", your persona" actions={actions} />
  );
}

/** A turn folded into a memory, shown on request: one step back from the live story. */
const FOLDED = "opacity-60";

/** The opening moment: the greeting fades in just after the presence arrives. */
const GREET =
  "transition-opacity delay-(--delay-follow) duration-(--duration-panel-in) ease-fade starting:opacity-0";

/**
 * Prose, rendered inert; plain paragraphs until the renderer arrives or if it
 * fails. A reply with no text yet shows the still caret, and after six
 * seconds that it is still awaited; the nameplate above says whose.
 */
function Prose({ text, streaming }: { text: string; streaming: boolean }) {
  if (text === "") {
    return (
      streaming && (
        <p className="flex items-baseline gap-3">
          <span aria-hidden="true" className="caret" />
          <span className="still-waiting text-meta text-reed">Waiting for a reply</span>
        </p>
      )
    );
  }
  return (
    <PlainTextFallback text={text}>
      <Suspense fallback={<PlainText text={text} />}>
        <Markdown streaming={streaming}>{text}</Markdown>
      </Suspense>
    </PlainTextFallback>
  );
}

/**
 * One turn. It subscribes to its own message, read at its place in the
 * thread, so streaming re-renders only this turn and each change costs a
 * turn one lookup; the last reply's actions follow its prose inside the turn.
 */
export function Turn({
  id,
  index,
  enter,
  sending,
  last,
  folded = false,
  locked = false,
  presence = false,
}: {
  id: string;
  /** Its place in the thread's messages, as the thread last rendered it. */
  index: number;
  enter: boolean;
  sending: boolean;
  last: boolean;
  /** Folded into a memory and shown on request: dimmed. */
  folded?: boolean;
  /** Remembered or being remembered: read-only, so its actions are hidden. */
  locked?: boolean;
  /** The latest reply shown: its portrait, above the prose on phones or floated beside it. */
  presence?: boolean;
}) {
  // A place a deletion or Undo has just shifted holds another message until the thread
  // renders the new one in the same pass: read as nothing then, never as that message.
  const message = useChat((state) => {
    const at = state.messages[index];
    return at?.id === id ? at : undefined;
  });
  const editing = useChat((state) => state.editing?.id === id && state.editing.target === "text");
  // Only Send mounts a fresh pair while a reply starts. Keep its entrance through
  // a fast finish; an alternate or a retry reuses the already mounted turns.
  const [sent] = useState(enter && sending && !folded);
  // Phones keep a turn's More in its nameplate row, so a short turn is not buried in a row of controls.
  const phone = useFormFactor() === "phone";
  if (message === undefined) return null;
  const actions = !editing && !locked && (
    <TurnActions id={id} speaker="your message" inPlate={phone} />
  );
  return message.role === "user" ? (
    <li
      data-message=""
      data-role="user"
      data-status="complete"
      data-folded={folded ? "" : undefined}
      className={cn("group relative", sent ? "sent-line" : enter && "arrive", folded && FOLDED)}
    >
      <PersonaNameplate
        personaId={message.personaId}
        name={message.name}
        actions={phone ? actions : undefined}
      />
      <div
        data-prose=""
        data-voice="line"
        className={cn("prose-turn voice-line text-line", !editing && "slip")}
      >
        {editing ? (
          <EditField id={id} label="Edit your message" />
        ) : (
          <Prose text={message.text} streaming={false} />
        )}
      </div>
      {last && !editing && <PhotoOffer enter={enter} className="flex justify-end pt-3" />}
      {last && !editing && !locked && <LineActions />}
      {!phone && actions}
    </li>
  ) : (
    <ReplyTurn
      message={message}
      enter={enter}
      sent={sent}
      last={last}
      editing={editing}
      folded={folded}
      locked={locked}
      presence={presence}
      phone={phone}
    />
  );
}

/** Under the owner's newest line while no reply follows it: a picture can still be asked for. */
function LineActions() {
  const generating = useChat((state) => state.generating);
  if (generating) return null;
  return (
    <div className="flex justify-end pt-1 font-sans empty:hidden">
      <SceneButton className="px-2 text-note" />
    </div>
  );
}

/** The reply footer also explains provider-ended partial replies. */
function ReplyNote({ reply, last }: { reply: Reply; last: boolean }) {
  const busy = useChat((state) => state.generating);
  // Only one reply is written at a time: the note is the streaming one's.
  const reconnecting = useChat((state) => state.reconnecting) && reply.status === "streaming";
  const writable = useSignedIn();
  const partial =
    reply.status !== "complete"
      ? undefined
      : reply.finishReason === "length"
        ? reply.text !== ""
          ? last
            ? "Cut off at the output limit. Continue writes on from here."
            : "Cut off at the output limit."
          : reply.reasoning !== "" || reply.hiddenMs !== undefined
            ? "The output limit ran out while the model was reasoning, before any reply."
            : "The output limit ran out before any reply."
        : reply.finishReason === "content-filter"
          ? reply.text !== ""
            ? "Stopped by the provider's content filter."
            : "The provider's content filter blocked this reply."
          : undefined;
  const provider = reply.failed ? reply.failedUpstream : reply.upstream;
  const providerNote =
    provider === undefined
      ? undefined
      : provider === "upstream_busy"
        ? sentence(modelBusyText()) +
          "." +
          (reply.retryAfterS ? ` Try again in ${reply.retryAfterS}s.` : "")
        : UPSTREAM_NOTE[provider];
  const note = reply.failed
    ? `${reply.failed === "continue" ? "Continue" : "Replace"} failed; the reply is as it was.` +
      (providerNote ? ` ${providerNote}` : "")
    : reply.refusal !== undefined
      ? REFUSAL_NOTE[reply.refusal]
      : providerNote !== undefined && reply.status === "failed"
        ? providerNote
        : reply.status === "failed"
          ? failedNote(reply)
          : reconnecting
            ? RECONNECTING_NOTE
            : (STATUS_NOTE[reply.status] ?? partial);
  const ember =
    reply.failed !== undefined ||
    reply.status === "failed" ||
    (note === partial && reply.finishReason === "content-filter");
  const windowRefusal = !reply.failed && reply.refusal === "context_window_unknown";
  // In a slot, so it folds away when a Continue or Replace clears it.
  return (
    <NoticeSlot data-reply-note="" value={note ? { note, ember, windowRefusal } : null}>
      {(shown) => (
        <InlineStatus
          tone={shown.ember ? "error" : "status"}
          className="pt-2 font-sans text-ui"
          actions={
            shown.ember && last ? (
              <Button
                variant="outline"
                size="text"
                disabled={busy || !writable}
                onClick={() =>
                  void (reply.failed === "continue"
                    ? chatStore.getState().continueReply()
                    : chatStore.getState().regenerate())
                }
              >
                Try again
              </Button>
            ) : undefined
          }
        >
          <span>{shown.windowRefusal ? <WindowRefusal /> : shown.note}</span>
        </InlineStatus>
      )}
    </NoticeSlot>
  );
}

/**
 * A reply refused for want of a context window. A reply does not record its
 * model, so the link opens Context without choosing one; the composer's
 * notice links the current model's window.
 */
function WindowRefusal() {
  return (
    <>
      Not sent: {WINDOW_UNKNOWN}. <WindowLink model={null}>Set one in Settings</WindowLink>, or
      choose another model.
    </>
  );
}

function ReplyTurn({
  message,
  enter,
  sent,
  last,
  editing,
  folded,
  locked,
  presence,
  phone,
}: {
  message: AssistantMessage;
  enter: boolean;
  sent: boolean;
  last: boolean;
  editing: boolean;
  folded: boolean;
  locked: boolean;
  presence: boolean;
  phone: boolean;
}) {
  // Entrance belongs to this turn's arrival, not to later portrait handoffs.
  // Retiring the previous reply must never change its rendered prose or attributes.
  const [arriving] = useState(enter && !sent && !presence);
  const chosen = useChatCharacter();
  const character = chosen?.name ?? "Model";
  // One light for the reply: the portrait's rim where the float shows one (Presence), else the hairline.
  const portrait = useStoryPortrait();
  const rim = !phone && portrait;
  const pictures = useScenePress().offered;
  const showHidden = useSetting((settings) => settings.showHiddenReasoning);
  const reply = shownReply(message);
  const streaming = reply.status === "streaming";
  const kind = message.greeting ? "greeting" : "reply";
  const actions = !editing && !locked && reply.status !== "waiting" && (
    <TurnActions id={message.id} speaker={`${character}'s ${kind}`} inPlate={phone} />
  );
  return (
    <li
      data-message=""
      data-role="assistant"
      data-status={reply.status}
      data-greeting={message.greeting ? "" : undefined}
      data-folded={folded ? "" : undefined}
      className={cn(
        "group relative",
        // The pending turn owns the portrait immediately, without an entrance
        // hiding the portrait and Cast again before the first streamed words.
        arriving && (message.greeting ? GREET : "arrive"),
        folded && FOLDED,
      )}
    >
      <Nameplate
        voice="story"
        name={character}
        className={cn(sent && "open-reply")}
        writing={streaming && !rim}
        actions={phone ? actions : undefined}
      />
      {/* Under the nameplate, so it sticks clear of the portrait; the reply's text wraps around it. */}
      {presence ? (
        <Presence
          placement={phone ? "band" : "float"}
          anchorId={message.id}
          streaming={streaming}
        />
      ) : (
        <PictureColumn anchorId={message.id} />
      )}
      {/*
       * The prose never runs past the story measure. Beside the portrait on desktop it keeps a
       * column of its own instead of running on under the portrait, which stays in view.
       */}
      <div className="prose-turn min-w-0 max-w-story text-story-phone tablet:text-story desktop:[:is([data-presence],[data-pictures])~&]:flow-root">
        {message.greeting && <Previously />}
        {editing ? (
          <EditField id={message.id} label={`Edit ${character}'s ${kind}`} story />
        ) : (
          <>
            <SwipeFrame
              replyId={reply.id}
              swipeable={last}
              streaming={streaming}
              ready={reply.text !== "" || !streaming}
            >
              {reply.reasoning !== "" ? (
                <Reasoning
                  key={reply.id}
                  reply={reply}
                  messageId={message.id}
                  editable={!locked && !folded}
                />
              ) : (
                showHidden &&
                reply.hiddenMs !== undefined && <HiddenReasoning ms={reply.hiddenMs} />
              )}
              <div
                data-prose=""
                data-message-id={message.id}
                data-voice="story"
                className="voice-story voice-scene"
              >
                <Prose text={formatLocationLine(reply.text)} streaming={streaming} />
                <ReplyNote reply={reply} last={last} />
              </div>
            </SwipeFrame>
            {last &&
              !locked &&
              reply.status !== "waiting" &&
              (!message.greeting || message.replies.length > 1 || pictures) && (
                // Below the prose end: the portrait and cast never push this row away.
                <div
                  data-reply-actions={streaming ? undefined : ""}
                  aria-hidden={streaming || undefined}
                  className={cn("-ml-2 pt-1 font-sans fade-quick", streaming && "invisible")}
                >
                  {streaming ? (
                    <div data-reply-actions-reserved="" className={REPLY_ACTION_ROW} />
                  ) : message.greeting ? (
                    <GreetingActions message={message} />
                  ) : (
                    <ReplyActions message={message} />
                  )}
                </div>
              )}
            {last && <PhotoOffer enter={enter} className="pt-2" />}
          </>
        )}
      </div>
      {!phone && actions}
    </li>
  );
}
