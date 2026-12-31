const FENCE = "```";

/*
 * The text inside one enclosing code fence, or the text itself. Plain string
 * steps, since a pattern with a lazy middle between two runs of blank space
 * takes cubic time on a long blank run after an opening fence.
 */
function unfenced(text: string): string {
  if (text.length < 2 * FENCE.length || !text.startsWith(FENCE) || !text.endsWith(FENCE)) {
    return text;
  }
  const inner = text.slice(FENCE.length, -FENCE.length);
  return (inner.slice(0, 4).toLowerCase() === "json" ? inner.slice(4) : inner).trim();
}

/** Whether text holds a JSON object or list of words, even fenced, introduced or cut short. */
export const holdsJson = (text: string): boolean => /[{[]\s*"/.test(text);

/*
 * An image prompt a writer model returns as JSON. A writer now and then
 * wraps it in a code fence, or stops one brace short of closing a long
 * answer, so a second reading supplies that brace; the caller's schema
 * checks whatever parses. Undefined when neither reading is JSON.
 */
export function readJsonAnswer(raw: string): unknown {
  const text = unfenced(raw.trim());
  for (const candidate of [text, `${text}}`]) {
    try {
      return JSON.parse(candidate);
    } catch {}
  }
  return undefined;
}
