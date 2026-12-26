import { isCoarsePointer } from "@/app/form-factor.ts";

/**
 * Hands focus to the message field once an action is done with it. Not on
 * touch, where it would raise the keyboard over the story nobody asked to
 * leave. True if the field took it.
 */
export function focusComposer(field: HTMLTextAreaElement | null): boolean {
  if (field === null || isCoarsePointer()) return false;
  field.focus({ preventScroll: true });
  return true;
}
