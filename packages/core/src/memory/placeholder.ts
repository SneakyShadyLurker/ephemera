/** The placeholder as an owner may type it too: any case, spaces inside the braces, or `<user>`. */
export const USER_MACRO = /\{\{\s*user\s*\}\}|<user>/gi;

/** `text` with each placeholder as `name`; nothing else is filled. */
export const fillUserPlaceholder = (text: string, name: string): string =>
  text.replace(USER_MACRO, () => name);

/** `text` with each placeholder as "you", where no persona is in play: "{{user}}'s ship" is "your ship". */
export const addressUser = (text: string): string =>
  text.replace(
    /(?:\{\{\s*user\s*\}\}|<user>)(['’]s(?![\p{L}\p{N}]))?/giu,
    (_whole, owned?: string) => (owned === undefined ? "you" : "your"),
  );
