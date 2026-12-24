import { MEMORY_GREETING } from "@ephemera/core";
import type { AssistantMessage, ChatMessage, Reply } from "./store.ts";

/** The alternate of a reply that is on screen. */
export const shownReply = (message: AssistantMessage): Reply =>
  message.replies[message.shown] ?? (message.replies[0] as Reply);

/** Whether a chat opens on the memory's opening, edited or not: the day after the last ended. */
export const continuesStory = (messages: readonly ChatMessage[]): boolean => {
  const [first] = messages;
  return (
    first?.role === "assistant" &&
    first.greeting &&
    shownReply(first).greetingKey === MEMORY_GREETING
  );
};
