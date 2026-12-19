import type { ChatMessage } from "./store.ts";

const replyTopologyOf = new WeakMap<ChatMessage[], object>();

/**
 * A stable identity token for the ordered sequence of shown reply IDs in
 * `messages`. Stream patches that only update reply text or reasoning preserve
 * this token so Cast WeakMap caches stay warm across streamed chunks.
 */
export function replyTopology(messages: ChatMessage[]): object {
  let token = replyTopologyOf.get(messages);
  if (token === undefined) {
    token = {};
    replyTopologyOf.set(messages, token);
  }
  return token;
}

/** Propagates `from`'s topology token onto `to` when shown reply IDs did not change. */
export function preserveReplyTopology(from: ChatMessage[], to: ChatMessage[]): void {
  replyTopologyOf.set(to, replyTopology(from));
}
