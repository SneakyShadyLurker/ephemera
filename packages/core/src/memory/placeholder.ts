/** The placeholder as an owner may type it too: any case, spaces inside the braces, or `<user>`. */
export const USER_MACRO = /\{\{\s*user\s*\}\}|<user>/gi;

/** Whether `text` names the persona by its placeholder. */
export const namesUser = (text: string): boolean => text.search(USER_MACRO) !== -1;

/** `text` with each placeholder as `name`; nothing else is filled. */
export const fillUserPlaceholder = (text: string, name: string): string =>
  text.replace(USER_MACRO, () => name);

/** The verbs of the third person that read wrong after "you". */
const YOUR_VERB: Readonly<Record<string, string>> = { was: "were", is: "are", has: "have" };
const SENTENCE_START = /[.!?…]["'”’)\]]*\s+$|\n\s*$/u;

/**
 * `text` with each placeholder as "you", where no persona is in play:
 * "{{user}}'s ship" is "your ship", "{{user}} was" is "you were". It opens a
 * sentence with a capital.
 */
export const addressUser = (text: string): string =>
  text.replace(
    /(?:\{\{\s*user\s*\}\}|<user>)(?:(['’]s)(?![\p{L}\p{N}])| (was|is|has)(?=n['’]t|[^\p{L}\p{N}]|$))?/giu,
    (_whole, owned: string | undefined, verb: string | undefined, at: number) => {
      const starts = at === 0 || SENTENCE_START.test(text.slice(Math.max(0, at - 6), at));
      const you = `${starts ? "Y" : "y"}ou${owned === undefined ? "" : "r"}`;
      return verb === undefined ? you : `${you} ${YOUR_VERB[verb.toLowerCase()]}`;
    },
  );
