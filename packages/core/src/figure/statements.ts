import { castKey, firstWordKey } from "../cast/key.ts";

/** Include only unique short names. Resolve the whole cast, even when a
 * single person is visible, to avoid assigning a namesake's actions. */
export function castOwners<T extends { id: string }>(
  entries: readonly T[],
  names: (entry: T) => readonly string[],
) {
  const owners = new Map<string, T | null>();
  for (const entry of entries) {
    for (const name of names(entry)) {
      for (const key of [castKey(name), firstWordKey(name)]) {
        if (key)
          owners.set(key, owners.has(key) && owners.get(key)?.id !== entry.id ? null : entry);
      }
    }
  }
  if (entries.length === 1 && entries[0]) owners.set("{{char}}", entries[0]);
  return owners;
}

/** Consume a person's full name before looking for the end of the sentence.
 * A period can belong to a title or initial as well as a decimal number. */
export function* namedStatements(text: string, names: readonly string[]) {
  const phrase = text
    .replace(/cm³/gi, "cc")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\S\n]+/g, " ");
  const key = phrase.toLowerCase();
  const ownerAt = (at: number) =>
    names.find(
      (name) => key.startsWith(name, at) && /^(?:\s|['’]s\b|:|,)/.test(key.slice(at + name.length)),
    );
  const boundary =
    /[;!?\n]|\.(?!\d)|, *(?:(?:and|while|but|whereas) +)?| +(?:and|while|but|whereas) +/gi;
  const otherPerson =
    /^(?!(?:now|currently|still|also|just|but|and)\b)[\p{L}'’ -]{1,60} (?:is|has|had|got|underwent|weighs?|gave|received|was|will) /iu;
  for (let at = 0; at < phrase.length; ) {
    while (at < phrase.length && /\s/.test(phrase[at] ?? "")) at++;
    const owner = ownerAt(at);
    const start = at + (owner?.length ?? 0);
    boundary.lastIndex = start;
    // A comma can continue the same thought ("pregnant, due in three
    // weeks"). Only split a list when the next part names another actor.
    let end = boundary.exec(phrase);
    while (end && !/^[;!?\n.]$/.test(end[0])) {
      if (ownerAt(boundary.lastIndex) || otherPerson.test(phrase.slice(boundary.lastIndex))) break;
      end = boundary.exec(phrase);
    }
    at = end ? boundary.lastIndex : phrase.length;
    if (owner) {
      const predicate = phrase.slice(start, end?.index).replace(/^(?:['’]s)?[,: ]*/i, "");
      yield { owner, predicate };
    }
  }
}
