import { type PhotoKind, photoMention } from "@ephemera/core";
import { shownTurns } from "./messages.ts";
import { shownReply } from "./shown-reply.ts";
import type { ChatMessage, ChatState } from "./store.ts";

/*
 * When the chat's latest exchange talks about a photo, the thread offers to
 * develop it (PhotoOffer.tsx). Read from the messages in tab memory as they
 * are shown; nothing about it is kept or sent before the press.
 */

/** The photo a picture is asked for: what the chat calls it, and the exchange that talks about it. */
export interface ScenePhoto {
  kind: PhotoKind;
  /**
   * That exchange as it stood: the id of its reply (or of the user's line without one) and its
   * words, since an edit or Continue keeps the id and may tell of another photo. Chat content.
   */
  of: string;
}

/** By the messages array, which every change replaces, so a keystroke in the composer reads nothing again. */
const offers = new WeakMap<ChatMessage[], ScenePhoto | null>();

/** The photo the newest reply or the line it answers talks about. */
function mentioned(messages: ChatMessage[]): ScenePhoto | null {
  const last = messages.at(-1);
  if (last === undefined) return null;
  const before = messages.at(-2);
  // Deleting the line between two replies leaves them side by side; the older is no part of this.
  const exchange = last.role === "assistant" && before?.role === "user" ? [before, last] : [last];
  const words = shownTurns(exchange).map((turn) => turn.content);
  const kind = photoMention(words);
  if (kind === null) return null;
  const id = last.role === "user" ? last.id : shownReply(last).id;
  return { kind, of: [id, ...words].join("\n") };
}

/**
 * The photo to offer now: none while a reply is written, and none once a
 * picture of it is in the thread, which carries its own Paint it again.
 */
export function photoOffer(
  state: Pick<ChatState, "generating" | "messages" | "scenes">,
): ScenePhoto | null {
  if (state.generating) return null;
  let offer = offers.get(state.messages);
  if (offer === undefined) {
    offer = mentioned(state.messages);
    offers.set(state.messages, offer);
  }
  if (offer === null) return null;
  const { of } = offer;
  return state.scenes.some((item) => item.request.photo?.of === of) ? null : offer;
}
